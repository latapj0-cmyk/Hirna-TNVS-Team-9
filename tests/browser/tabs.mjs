// Real two-tab check of the demo records, run by hand because it needs an installed browser:
//   node tests/browser/tabs.mjs
// It serves the actual source with Vite in mock mode, opens two tabs in separate processes of a headless
// browser with a new profile, and calls the same backend the screens use. The browser can reach localhost
// only. Set BROWSER_EXE to use another Chromium browser than Edge.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Mock mode whatever the env files say. Variables set here take precedence over them.
Object.assign(process.env, { VITE_APP_MODE: 'mock', VITE_ENABLE_SUPABASE: 'false', VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' })
const root = fileURLToPath(new URL('../../', import.meta.url))
process.chdir(root)
const { createServer } = await import('vite')

const EXE = process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
if (!existsSync(EXE)) throw new Error(`No browser at ${EXE}. Set BROWSER_EXE.`)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// A blank page, so that only the calls below touch the records.
const blank = { name: 'blank-page', configureServer(server) {
  server.middlewares.use('/blank', (_, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>tab</title>') })
} }
const server = await createServer({ root, logLevel: 'error', plugins: [blank], server: { port: 0, host: 'localhost', hmr: false, watch: null } })
await server.listen()
const origin = server.resolvedUrls.local[0].replace(/\/$/, '')

const profile = mkdtempSync(join(tmpdir(), 'hirna-tabs-'))
// The browser picks a free port and writes it into this run's own profile, so no other browser can be reached by mistake.
let port, control
spawn(EXE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', 'about:blank'], { stdio: 'ignore' })

const requests = new Set()
/** Runs in every tab: the mock backend over the real localStorage and IndexedDB. */
const PREPARE = `(async () => {
  const [backend, storage, documents, seed] = await Promise.all(['mockBackend', 'storage', 'documentStore', 'seed'].map((name) => import('/src/app/backend/mock/' + name + '.ts')))
  const api = window.api = { ...backend, ...storage, ...documents, ...seed }
  api.docs = api.indexedDbDocuments()
  api.store = api.createRecordsStore(api.docs, localStorage)
  api.app = api.createMockBackend(localStorage, api.docs)
  api.r = api.app.records
  api.until = (at) => new Promise((done) => setTimeout(done, at - Date.now()))
  api.keys = () => new Promise((done) => { const open = indexedDB.open('hirna.demo'); open.onsuccess = () => {
    const all = open.result.transaction('documents').objectStore('documents').getAllKeys(); all.onsuccess = () => { open.result.close(); done(all.result) } } })
  api.settle = async (calls) => { const done = await Promise.allSettled(calls); return [done.filter((d) => d.status === 'fulfilled').length, done.filter((d) => d.status === 'rejected').map((d) => d.reason.code ?? String(d.reason))] }
  await api.app.auth.signIn('admin@demo.invalid', '')
})()`

async function newTab(before = '') {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done) => socket.addEventListener('open', done))
  let id = 0
  const waiting = new Map()
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Network.requestWillBeSent') requests.add(new URL(message.params.request.url).origin)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  const send = (method, params = {}) => new Promise((done, fail) => {
    id += 1
    waiting.set(id, (m) => (m.error ? fail(new Error(m.error.message)) : done(m.result)))
    socket.send(JSON.stringify({ id, method, params }))
  })
  const tab = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(async () => (${expression}))()`, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  tab.send = send
  tab.close = () => fetch(`http://127.0.0.1:${port}/json/close/${target.id}`)
  await send('Network.enable')
  await send('Page.enable')
  if (before) await send('Page.addScriptToEvaluateOnNewDocument', { source: before })
  await send('Page.navigate', { url: `${origin}/blank` })
  for (let i = 0; i < 40 && !(await tab(`location.pathname === '/blank' && document.readyState === 'complete'`).catch(() => false)); i += 1) await sleep(100)
  await tab(PREPARE)
  return tab
}

let failed = 0
async function check(name, run) {
  try {
    console.log(`PASS  ${name}${await run().then((detail) => (detail ? `\n        ${detail}` : ''))}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL  ${name}\n${error.stack}`)
  }
}
/** Starts the same or different work in both tabs at the same moment. */
const together = (tabs, work) => {
  const at = Date.now() + 400
  return Promise.all(tabs.map((tab, t) => tab(`api.until(${at}).then(async () => (${work(t)}))`)))
}
const wipe = (tab) => tab(`new Promise((done, fail) => { localStorage.removeItem('hirna.demo.records'); const r = indexedDB.deleteDatabase('hirna.demo'); r.onsuccess = () => done(); r.onerror = () => fail(r.error) })`)
/** Version 2 as the previous release saved it. */
const V2 = `(() => { const data = api.seedOperations(new Date()); for (const trip of data.trips) delete trip.driver_share_bps; data.drivers[0].notes = 'edited ₱'
  return JSON.stringify({ schemaVersion: 2, data }, null, 1) })()`

try {
  for (let i = 0; i < 80 && !control; i += 1) {
    await sleep(250)
    try { [port, control] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n') } catch { /* not up yet */ }
  }
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  console.log(version.Browser, origin)
  const tabs = [await newTab(), await newTab()]
  const [one, two] = tabs

  await check('the two tabs run in separate processes', async () => {
    const busy = one(`(() => { const end = Date.now() + 3000; while (Date.now() < end); return Date.now() })()`)
    await sleep(200)
    const answered = await two(`Date.now()`) // a shared process could not answer before the first tab is done
    assert.ok(answered < (await busy) - 1000)
  })

  await check('1,000 raw changes per tab: none lost', async () => {
    await together(tabs, () => `(async () => { for (let i = 0; i < 1000; i += 1) await api.store.update((r) => { r.drivers[0].notes = String(Number(r.drivers[0].notes ?? 0) + 1) }) })()`)
    const total = Number(await two(`(await api.store.read()).drivers[0].notes`))
    assert.equal(total, 2000)
    return `expected 2000, got ${total}`
  })

  await check('mixed driver, vehicle, booking, trip and rate work in both tabs: everything is kept', async () => {
    await wipe(one)
    // Test fixtures: 40 more eligible drivers (with empty wallets), compliant vehicles and cash bookings.
    await one(`api.store.update((r) => { for (let n = 0; n < 40; n += 1) {
      const at = new Date().toISOString()
      r.drivers.push({ ...structuredClone(r.drivers[12]), id: 'mix-driver-' + n, driver_code: 'MIX-D' + n, lto_license_number: null }); r.driverWallets.push(api.emptyWallet('mix-driver-' + n, at))
      r.vehicles.push({ ...structuredClone(r.vehicles[0]), id: 'mix-vehicle-' + n, vehicle_code: 'MIX-V' + n, plate_number: 'MIX ' + n })
      r.bookings.push({ ...r.bookings[3], id: 'mix-booking-' + n })
    } })`)
    const start = await one(`api.store.read()`)
    // Each tab: 20 full trips, 40 drivers created and 20 of them edited, 40 vehicles with maintenance, 20 rate changes, all interleaved.
    await together(tabs, (t) => `Promise.all([
      ...Array.from({ length: 20 }, async (_, i) => {
        const n = i * 2 + ${t}
        const id = await api.r.dispatch.assign('mix-booking-' + n, 'mix-driver-' + n, 'mix-vehicle-' + n)
        for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress']) await api.r.dispatch.advance(id, status)
        await api.r.dispatch.complete(id, 24700)
      }),
      ...Array.from({ length: 40 }, async (_, i) => {
        const input = { ...(await api.r.drivers.get('demo-driver-12')).full, driver_code: 'NEW-${t}-' + i, lto_license_number: null, status: 'pending' }
        const id = await api.r.drivers.create(input)
        if (i % 2) await api.r.drivers.update(id, { ...input, notes: 'edited' })
      }),
      ...Array.from({ length: 40 }, async (_, i) => {
        const id = await api.r.vehicles.create({ ...(await api.r.vehicles.get('demo-vehicle-1')).full, vehicle_code: 'NEW-${t}-' + i, plate_number: 'NEW ${t} ' + i })
        await api.r.vehicles.addMaintenance(id, { service_type: 'x', service_category: 'repair', performed_on: '2026-01-01', odometer_km: 1, next_service_due_km: null, evidence: 'x', notes: null })
      }),
      (async () => { for (let i = 0; i < 20; i += 1) await api.r.wallet.setRate('${t ? 'intercity' : 'parcel_delivery'}', 5000 + i) })(),
    ]).then(() => true)`)
    const end = await two(`api.store.read()`)
    const mixed = end.trips.slice(start.trips.length)
    assert.equal(mixed.length, 40)
    assert.equal(new Set(mixed.map((trip) => trip.booking_id)).size, 40)
    assert.ok(mixed.every((trip) => trip.status === 'completed' && trip.driver_share_bps === 8500))
    assert.equal(end.tripEvents.length - start.tripEvents.length, 240)
    const created = end.drivers.filter((d) => d.driver_code.startsWith('NEW-'))
    assert.deepEqual([created.length, created.filter((d) => d.notes === 'edited').length], [80, 40])
    assert.ok(created.every((d) => end.driverWallets.some((w) => w.driver_id === d.id && w.earned_payout_centavos === 0 && w.prepaid_load_centavos === 0)))
    const vehicles = end.vehicles.filter((v) => v.vehicle_code.startsWith('NEW-'))
    assert.deepEqual([vehicles.length, vehicles.filter((v) => v.maintenance.length === 1 + start.vehicles[0].maintenance.length).length], [80, 80])
    assert.ok(end.vehicles.filter((v) => v.id.startsWith('mix-')).every((v) => v.status === 'available' && v.current_odometer_km === 24700))
    for (const service of ['intercity', 'parcel_delivery']) assert.equal(end.fareSplitRules.filter((r) => r.service_type === service).length, 21)
    assert.deepEqual(end.walletTransactions, start.walletTransactions)
    return `40 trips with 240 events, 80 drivers with wallets (40 edited), 80 vehicles with maintenance, 40 rate changes: 560 changes, 0 lost; opening ledger unchanged`
  })

  await check('both tabs try the same thing at once: it happens exactly once', async () => {
    let wins = 0
    for (let round = 0; round < 20; round += 1) {
      await wipe(one)
      await one(`api.store.read().then(() => true)`)
      const assigned = await together(tabs, () => `api.settle([api.r.dispatch.assign('demo-booking-4', 'demo-driver-2', 'demo-vehicle-1')])`)
      const driverRace = await together(tabs, (t) => `api.settle([api.r.dispatch.assign('demo-booking-${t ? 5 : 10}', 'demo-driver-14', 'demo-vehicle-2')])`)
      const deleted = await together(tabs, () => `api.settle([api.r.drivers.remove('demo-driver-12')])`)
      const codes = await together(tabs, () => `api.settle([api.r.drivers.create({ ...(await api.r.drivers.get('demo-driver-11')).full, driver_code: 'SAME', lto_license_number: null })])`)
      await together(tabs, () => `api.r.dispatch.complete('demo-trip-3', 13000).then(() => true)`)
      for (const [result, code] of [[assigned, 'blocked'], [driverRace, 'blocked'], [deleted, 'not_found'], [codes, 'invalid']]) {
        assert.equal(result[0][0] + result[1][0], 1, JSON.stringify(result))
        assert.deepEqual(result.flatMap((r) => r[1]), [code])
      }
      const records = await one(`api.store.read()`)
      assert.equal(records.trips.length, 8)
      assert.equal(records.tripEvents.filter((e) => e.trip_id === 'demo-trip-3' && e.to_status === 'completed').length, 1)
      assert.equal(records.vehicles[5].odometer_logs.length, 1)
      wins += 1
    }
    return `${wins} of 20 rounds: one assignment per booking, driver and vehicle; one deletion; one driver code; one completion`
  })

  await check('version 2 in localStorage, opened by both tabs at once: one upgrade, exact backup, original unchanged', async () => {
    for (let round = 0; round < 20; round += 1) {
      await wipe(one)
      await one(`localStorage.setItem('hirna.demo.records', ${V2})`)
      const raw = await one(`localStorage.getItem('hirna.demo.records')`)
      for (let i = 0; i < 100 && (await two(`localStorage.getItem('hirna.demo.records')`)) !== raw; i += 1) await sleep(20)
      const [a, b] = await together(tabs, () => `api.store.read()`)
      assert.deepEqual(a, b)
      assert.deepEqual(await one(`api.keys()`), ['records', 'records.v2-1'])
      assert.equal(await two(`api.docs.read('records.v2-1')`), raw)
      assert.equal(await one(`localStorage.getItem('hirna.demo.records')`), raw)
      assert.equal(a.walletSetup.from_version, 2)
      assert.deepEqual([a.drivers[0].notes, a.walletTransactions.length, a.walletSetup.opening_balance_driver_ids.length], ['edited ₱', 46, 23])
    }
    return '20 of 20 rounds'
  })

  await check('a failure after the backup was written: no backup, no version 3, original intact, retry works', async () => {
    for (const failing of ['put', 'add', 'abort']) {
      await wipe(one)
      await one(`localStorage.setItem('hirna.demo.records', ${V2})`)
      const raw = await one(`localStorage.getItem('hirna.demo.records')`)
      // The browser itself refuses the version 3 save (put), the backup (add), or the finished transaction (abort).
      const error = await one(`(async () => {
        const P = IDBObjectStore.prototype, original = { put: P.put, add: P.add }
        if ('${failing}' === 'abort') P.put = function (...args) { const request = original.put.apply(this, args); request.onsuccess = () => this.transaction.abort(); return request }
        else P['${failing}'] = function () { throw new DOMException('full', 'QuotaExceededError') }
        try { await api.store.read(); return 'no error' } catch (e) { return e.code ?? e.name } finally { Object.assign(P, original) }
      })()`)
      assert.notEqual(error, 'no error')
      assert.deepEqual(await one(`api.keys()`), [], failing)
      assert.equal(await one(`localStorage.getItem('hirna.demo.records')`), raw)
      await one(`api.store.read().then(() => true)`)
      assert.equal(await one(`api.docs.read('records.v2-1')`), raw)
    }
    return 'refused at the version 3 save, at the backup, and at the end of the transaction'
  })

  await check('a tab closed in the middle of an upgrade or change leaves nothing half saved', async () => {
    for (let round = 0; round < 5; round += 1) {
      await wipe(one)
      await one(`localStorage.setItem('hirna.demo.records', ${V2})`)
      const victim = await newTab()
      // Everything is written, then the transaction is kept busy until the tab is gone.
      await victim(`(() => { const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (...args) { const request = put.apply(this, args); const spin = () => { this.get('x').onsuccess = spin }; spin(); window.written = true; return request }
        void api.store.read(); return true })()`)
      for (let i = 0; i < 50 && !(await victim(`!!window.written`)); i += 1) await sleep(20)
      await sleep(100)
      await victim.close()
      await sleep(300)
      assert.deepEqual(await one(`api.keys()`), [])
      assert.equal((await one(`api.store.read()`)).walletSetup.from_version, 2)
    }
    return '5 of 5 rounds, and the next tab upgraded normally'
  })

  await check('an existing backup cannot be replaced', async () => {
    const before = await one(`api.docs.read('records.v2-1')`)
    const error = await one(`api.docs.transact('records', (current) => ({ result: 1, save: 'x', backup: { key: 'records.v2-1', text: 'x' } })).then(() => 'saved', (e) => e.code)`)
    assert.equal(error, 'storage')
    assert.equal(await one(`api.docs.read('records.v2-1')`), before)
    assert.notEqual(await one(`api.docs.read('records')`), 'x')
  })

  await check('a full database: changes and reset are refused, saved records stay readable, and saving works again later', async () => {
    const before = await one(`api.docs.read('records')`)
    const keys = await one(`api.keys()`)
    // The browser keeps using its last free-space figure for a while, so wait until it refuses a write to a separate database.
    const browserAccepts = () => one(`new Promise((done) => { const open = indexedDB.open('quota-probe'); open.onupgradeneeded = () => open.result.createObjectStore('s'); open.onerror = () => done(false)
      open.onsuccess = () => { const t = open.result.transaction('s', 'readwrite'); t.objectStore('s').put('x'.repeat(100000), 1); t.oncomplete = () => { open.result.close(); done(true) }; t.onabort = () => { open.result.close(); done(false) } } })`)
    const waitFor = async (accepts) => { for (let i = 0; i < 120; i += 1) { if ((await browserAccepts()) === accepts) return; await sleep(1000) } throw new Error(`the browser never ${accepts ? 'accepted' : 'refused'} a write`) }
    const changes = `api.settle([api.r.vehicles.create({ ...(await api.r.vehicles.get('demo-vehicle-1')).full, vehicle_code: 'FULL', plate_number: 'FULL 1' }), api.r.wallet.setRate('city_ride', 8000), api.r.reset()])`
    await one.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 })
    await waitFor(false)
    const result = await one(changes)
    const readable = (await one(`api.r.drivers.list()`)).length
    const after = [await one(`api.docs.read('records')`), await one(`api.keys()`)]
    await one.send('Storage.overrideQuotaForOrigin', { origin })
    await waitFor(true)
    assert.deepEqual(result, [0, ['storage', 'storage', 'storage']])
    assert.equal(readable, 30)
    assert.deepEqual(after, [before, keys])
    assert.deepEqual(await one(changes), [3, []])
  })

  await check('no IndexedDB: every module refuses, and nothing is written to localStorage instead', async () => {
    for (const [name, broken] of [['missing', `Object.defineProperty(window, 'indexedDB', { value: undefined })`],
      ['refused', `Object.defineProperty(window, 'indexedDB', { get() { throw new DOMException('denied', 'SecurityError') } })`],
      ['open fails', `IDBFactory.prototype.open = function () { const r = new EventTarget(); r.error = new DOMException('x'); setTimeout(() => r.onerror?.(new Event('error'))); return r }`]]) {
      const tab = await newTab(broken)
      const before = await tab(`JSON.stringify(Object.entries(localStorage).sort())`)
      const [done, codes] = await tab(`api.settle([api.r.drivers.list(), api.r.vehicles.list(), api.r.dispatch.listTrips(), api.r.wallet.getOverview(), api.app.data.metrics.trips(),
        api.r.wallet.setRate('city_ride', 8000), api.r.dispatch.complete('demo-trip-3', 13000), api.r.reset()])`)
      assert.deepEqual([done, codes], [0, Array(8).fill('storage')], name)
      assert.equal(await tab(`JSON.stringify(Object.entries(localStorage).sort())`), before, name)
      await tab.close()
    }
  })

  await check('the pages contacted localhost only', async () => {
    assert.deepEqual([...requests].filter((url) => url !== 'null'), [origin])
  })
} finally {
  // Asked to close itself: the process started above may only have been a launcher that is already gone.
  if (control) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${control}`)
    await new Promise((done) => { socket.onopen = () => socket.send('{"id":1,"method":"Browser.close"}'); socket.onclose = done; socket.onerror = done })
  }
  await server.close()
  await sleep(1500)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* the browser may still hold a file; it is a temporary folder */ }
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
