// Real two-tab check of the demo records, run by hand because it needs an installed browser:
//   node tests/browser/tabs.mjs
// It serves the actual source with Vite in mock mode, opens two tabs in separate processes of a headless
// browser with a new profile, and calls the same backend the screens use. The browser can reach localhost
// only. Set BROWSER_EXE to use another Chromium browser than Edge. Every wait has a limit, so a fault fails a check
// with a message and cannot stop the run.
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
/** The result of `promise`, or an error that says what did not happen in time. */
function within(seconds, what, promise) {
  let timer
  return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`No answer after ${seconds} s: ${what}`)), seconds * 1000) })])
    .finally(() => clearTimeout(timer))
}

// A blank page, so that only the calls below touch the records.
const blank = { name: 'blank-page', configureServer(server) {
  server.middlewares.use('/blank', (_, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>tab</title>') })
} }
/**
 * A test fixture. No reversal can take a balance below zero until payouts exist, and records with such a balance are refused.
 * So only for the screen, and only while this key is in localStorage, the wallet list gets that balance for demo-driver-2.
 */
const owing = { name: 'owing-driver', transform(code, id) {
  if (!id.split('?')[0].endsWith('/mock/mockBackend.ts')) return undefined
  const start = 'export function createMockBackend('
  if (code.split(start).length !== 2) throw new Error('The fixture no longer fits mockBackend.ts.')
  return code.replace(start, 'function realMockBackend(') + `
    export function createMockBackend(...given) {
      const backend = realMockBackend(...given), { wallet } = backend.records, { getOverview } = wallet
      wallet.getOverview = async () => { const data = await getOverview(), owed = localStorage.getItem('test.owed')
        if (owed) data.wallets.find((w) => w.driver_id === 'demo-driver-2').earned_payout_centavos = Number(owed)
        return data }
      return backend
    }`
} }
const server = await createServer({ root, logLevel: 'error', plugins: [blank, owing], server: { port: 0, host: 'localhost', hmr: false, watch: null } })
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
  /** Always ends: with the result, or with an error when the browser refuses the request or another tab keeps it blocked. */
  api.request = (what, request, upgrade) => new Promise((done, fail) => {
    let given = false
    request.onupgradeneeded = () => upgrade?.(request.result)
    request.onsuccess = () => { if (given) request.result?.close?.(); else done(request.result) }
    request.onerror = () => fail(new Error(what + ' failed: ' + request.error?.name))
    // A tab that is just letting go causes this too, so it counts only if it lasts.
    request.onblocked = () => setTimeout(() => { given = true; fail(new Error(what + ' is blocked: another tab still holds the database.')) }, 5000)
  })
  api.keys = async () => {
    const database = await api.request('Opening the database to list its keys', indexedDB.open('hirna.demo'))
    try { return await api.request('Listing the keys', database.transaction('documents').objectStore('documents').getAllKeys()) } finally { database.close() }
  }
  api.topUp = (change) => ({ request_id: crypto.randomUUID(), driver_id: 'demo-driver-6', amount_centavos: 50_000, external_reference: null, reason: 'Sample', seen_top_ups: 0, ...change })
  api.correction = (id, change) => ({ request_id: crypto.randomUUID(), top_up_id: id, direction: 'debit', amount_centavos: 10_000, issue_reference: 'A-1', reason: 'Sample', seen_corrections: 0, seen_reversals: 0, ...change })
  api.reversal = (trip, change) => ({ request_id: crypto.randomUUID(), settlement_id: 'settlement-' + trip, gross_reversed_centavos: 1_000, issue_reference: 'R-1', reason: 'Sample', seen_reversals: 0, seen_corrections: 0, ...change })
  /** A trip that is completed and paid for, and settled unless told otherwise. */
  api.paid = async (booking, driver, settle = true) => { const id = await api.ride(booking, driver); await api.r.wallet.simulatePayment(id); if (settle) await api.r.wallet.settle(id); return id }
  api.settle = async (calls) => { const done = await Promise.allSettled(calls); return [done.filter((d) => d.status === 'fulfilled').length, done.filter((d) => d.status === 'rejected').map((d) => d.reason.code ?? String(d.reason))] }
  api.ride = async (booking, driver = 'demo-driver-2', vehicle = 'demo-vehicle-1') => {
    const id = await api.r.dispatch.assign(booking, driver, vehicle)
    for (const status of ['driver_en_route', 'arrived', 'passenger_onboard', 'in_progress']) await api.r.dispatch.advance(id, status)
    await api.r.dispatch.complete(id, (await api.r.vehicles.get(vehicle)).full.current_odometer_km + 10)
    return id
  }
  /** A database as an older build creates it (version 1 for B1a, 2 for B1b, 3 for B2-A, 4 for B2-B), with this text as its document. */
  api.oldDatabase = async (text, version = 1) => {
    const database = await api.request('Creating an older database', indexedDB.open('hirna.demo', version), (created) => created.createObjectStore('documents').put(text, 'records'))
    database.close()
    return true
  }
  await api.app.auth.signIn('admin@demo.invalid', '')
})()`

async function newTab(before = '') {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(20_000) })).json()
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await within(20, 'connecting to a new tab', new Promise((done, fail) => { socket.addEventListener('open', done); socket.addEventListener('error', () => fail(new Error('The new tab refused the connection.'))) }))
  let id = 0
  const waiting = new Map()
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Network.requestWillBeSent') requests.add(new URL(message.params.request.url).origin)
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  })
  socket.addEventListener('close', () => { for (const answer of waiting.values()) answer({ error: { message: 'The tab closed before it answered.' } }) })
  const send = (method, params = {}, seconds = 30, what = method) => within(seconds, what, new Promise((done, fail) => {
    id += 1
    waiting.set(id, (m) => (m.error ? fail(new Error(m.error.message)) : done(m.result)))
    socket.send(JSON.stringify({ id, method, params }))
  }))
  /** Runs code in the tab. The limit is far above what any call needs, unless a check expects less. */
  const tab = async (expression, seconds = 60) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(async () => (${expression}))()`, awaitPromise: true, returnByValue: true },
      seconds, expression.replace(/\s+/g, ' ').slice(0, 160))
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
/** A normal run takes a few minutes. After this, checks that have not started count as failed. */
const deadline = Date.now() + 12 * 60_000
async function check(name, run) {
  try {
    if (Date.now() > deadline) throw new Error('Not run: the checks before it used up the 12 minutes of this run.')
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
const wipe = (tab) => tab(`(localStorage.removeItem('hirna.demo.records'), api.request('Deleting the database', indexedDB.deleteDatabase('hirna.demo')).then(() => true))`)
/** Version 3 as B1a saved it, with spacing the app would not write itself. */
const V3 = `(() => { const { tripSettlements, integrationEvents, walletTopUps, walletCorrections, settlementReversals, ...data } = api.seedRecords(new Date()); data.drivers[0].notes = 'edited ₱'
  return JSON.stringify({ schemaVersion: 3, data }, null, 1) })()`
/** Version 4 as B1b saved it, with a settled trip. */
const V4 = `(async () => { await api.store.read(); const id = await api.ride('demo-booking-10'); await api.r.wallet.simulatePayment(id); await api.r.wallet.settle(id)
  const { walletTopUps, walletCorrections, settlementReversals, ...data } = await api.store.read(); return JSON.stringify({ schemaVersion: 4, data }, null, 1) })()`
/** Version 5 as B2-A saved it, with a top-up. */
const V5 = `(async () => { await api.r.wallet.recordTopUp(api.topUp())
  const { walletCorrections, settlementReversals, ...data } = await api.store.read(); return JSON.stringify({ schemaVersion: 5, data }, null, 1) })()`
/** Version 6 as B2-B saved it, with a settled trip, a top-up and a correction. */
const V6 = `(async () => { await api.store.read(); await api.paid('demo-booking-10'); const { top_up_id } = await api.r.wallet.recordTopUp(api.topUp()); await api.r.wallet.recordCorrection(api.correction(top_up_id))
  const { settlementReversals, ...data } = await api.store.read(); return JSON.stringify({ schemaVersion: 6, data }, null, 1) })()`
/** The browser refuses the save (put) or backup (add), or the finished transaction is undone (abort), during this call. */
const refusing = (failing, call) => `(async () => {
  const P = IDBObjectStore.prototype, original = { put: P.put, add: P.add }
  if ('${failing}' === 'abort') P.put = function (...args) { const request = original.put.apply(this, args); request.onsuccess = () => this.transaction.abort(); return request }
  else P['${failing}'] = function () { throw new DOMException('full', 'QuotaExceededError') }
  try { await ${call}; return 'no error' } catch (e) { return e.code ?? e.name } finally { Object.assign(P, original) }
})()`
/** Closes a new tab after it has written everything for this call, but before the transaction could end. */
async function closeDuring(call) {
  const victim = await newTab()
  await victim(`(() => { const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) { const request = put.apply(this, args); const spin = () => { this.get('x').onsuccess = spin }; spin(); window.written = true; return request }
    void ${call}; return true })()`)
  for (let i = 0; i < 50 && !(await victim(`!!window.written`)); i += 1) await sleep(20)
  assert.equal(await victim(`!!window.written`), true)
  await sleep(100)
  await victim.close()
  await sleep(300)
}
/** What a settlement may change. */
const money = (records) => [records.walletTransactions.length, records.tripSettlements.length, records.integrationEvents.filter((e) => e.direction === 'outbound').length]
/** Version 1: no bookings, trip events or trip history fields, and the status of vehicle 4 from that time. */
const V1 = `(() => { const { drivers, vehicles, trips } = api.seedOperations(new Date()); drivers[0].notes = 'edited ₱'; vehicles[3].status = 'on_trip'
  return JSON.stringify({ schemaVersion: 1, data: { drivers, vehicles, trips: trips.map(({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label }) => ({ id, status, assigned_at, driver_id, vehicle_id, pickup_label, dropoff_label })) } }, null, 1) })()`
/** Version 2 as the release before B1a saved it. */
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

  await check('version 1 in localStorage, opened by both tabs at once: one upgrade to version 7, exact backup, no history made up, opening balances once, also after a failure and when reopened', async () => {
    const legacy = (tab) => tab(`localStorage.getItem('hirna.demo.records')`)
    for (let round = 0; round < 8; round += 1) {
      await wipe(one)
      await one(`localStorage.setItem('hirna.demo.records', ${V1})`)
      const raw = await legacy(one)
      const old = JSON.parse(raw)
      assert.deepEqual([old.schemaVersion, Object.keys(old.data), Object.keys(old.data.trips[0]).length], [1, ['drivers', 'vehicles', 'trips'], 7])
      for (let i = 0; i < 100 && (await legacy(two)) !== raw; i += 1) await sleep(20)
      const failing = ['put', 'add', 'abort', 'close'][round]
      if (failing) {
        if (failing === 'close') await closeDuring('api.store.read()')
        else assert.notEqual(await one(refusing(failing, 'api.store.read()')), 'no error')
        assert.deepEqual([await one(`api.keys()`), await legacy(two)], [[], raw], failing)
      }
      const [a, b] = await together(tabs, () => `api.store.read()`)
      assert.deepEqual(a, b)
      const saved = await two(`api.docs.read('records')`)
      assert.deepEqual([JSON.parse(saved).schemaVersion, await one(`api.keys()`)], [7, ['records', 'records.v1-1']])
      assert.deepEqual([await two(`api.docs.read('records.v1-1')`), await legacy(one)], [raw, raw])
      // What was there is the same, and what version 1 did not know stays empty.
      assert.deepEqual([a.drivers, a.vehicles], [old.data.drivers, old.data.vehicles])
      assert.deepEqual(a.trips, old.data.trips.map((trip) => ({ ...trip, booking_id: null, started_at: null, completed_at: null, start_odometer_km: null, end_odometer_km: null, driver_share_bps: null })))
      assert.deepEqual([a.tripEvents, a.tripSettlements, a.integrationEvents, a.walletTopUps, a.walletCorrections, a.settlementReversals], [[], [], [], [], [], []])
      assert.deepEqual(a.bookings.map((booking) => booking.id), [4, 5, 6, 7, 8, 9, 10].map((n) => `demo-booking-${n}`)) // those that never had a trip
      // Opening balances: eligible demo drivers only, ₱2,500 and ₱800, with ₱20 of load for driver 6, one entry each.
      const granted = [2, 3, 4, 5, 6, ...Array.from({ length: 18 }, (_, n) => n + 13)].map((n) => `demo-driver-${n}`)
      assert.deepEqual([a.walletSetup.source, a.walletSetup.from_version, a.walletSetup.backup_key, a.walletSetup.opening_balance_driver_ids], ['upgrade', 1, 'records.v1-1', granted])
      const opening = (id) => (granted.includes(id) ? [250_000, id === 'demo-driver-6' ? 2_000 : 80_000] : [0, 0])
      assert.deepEqual(a.driverWallets.map((w) => [w.driver_id, w.earned_payout_centavos, w.prepaid_load_centavos]), old.data.drivers.map(({ id }) => [id, ...opening(id)]))
      assert.deepEqual(a.walletTransactions.map((e) => [e.transaction_type, e.driver_id, e.wallet_kind, e.amount_centavos, e.trip_id]),
        granted.flatMap((id) => ['earned_payout', 'prepaid_load'].map((kind, n) => ['opening_balance', id, kind, opening(id)[n], null])))
      // Reopened: a page that starts again, in the same tab and in a new one, finds the upgraded records and leaves them alone.
      if (round > 1) continue
      const reopened = await newTab()
      for (let open = 0; open < 2; open += 1) {
        assert.deepEqual(await reopened(`api.store.read()`), a)
        assert.equal((await reopened(`api.r.wallet.getOverview()`)).ledger.length, 46)
        assert.deepEqual([await reopened(`api.docs.read('records')`), await reopened(`api.keys()`), await legacy(reopened)], [saved, ['records', 'records.v1-1'], raw])
        await reopened(`(window.beforeReload = true)`)
        await reopened.send('Page.reload')
        for (let i = 0; i < 100 && (await reopened(`window.beforeReload === true || document.readyState !== 'complete'`).catch(() => true)); i += 1) await sleep(50)
        assert.equal(await reopened(`typeof window.api`), 'undefined', 'the page was really loaded again')
        await reopened(PREPARE)
      }
      // A later change does not bring the opening balances again either.
      await reopened(`api.r.wallet.recordTopUp(api.topUp())`)
      const changed = await one(`api.store.read()`)
      assert.deepEqual([changed.walletTransactions.length, changed.walletTransactions.filter((e) => e.transaction_type === 'opening_balance').length, await one(`api.keys()`)], [47, 46, ['records', 'records.v1-1']])
      await reopened.close()
    }
    return '8 of 8 rounds, 4 of them after an upgrade that was refused, undone or cut off; reopened and reloaded in 2'
  })

  await check('a failure after the backup was written: no backup, no new version, original intact, retry works', async () => {
    for (const failing of ['put', 'add', 'abort']) {
      await wipe(one)
      await one(`localStorage.setItem('hirna.demo.records', ${V2})`)
      const raw = await one(`localStorage.getItem('hirna.demo.records')`)
      const error = await one(refusing(failing, 'api.store.read()'))
      assert.notEqual(error, 'no error')
      assert.deepEqual(await one(`api.keys()`), [], failing)
      assert.equal(await one(`localStorage.getItem('hirna.demo.records')`), raw)
      await one(`api.store.read().then(() => true)`)
      assert.equal(await one(`api.docs.read('records.v2-1')`), raw)
    }
    return 'refused at the save, at the backup, and at the end of the transaction'
  })

  await check('a tab closed in the middle of an upgrade or change leaves nothing half saved', async () => {
    for (let round = 0; round < 5; round += 1) {
      await wipe(one)
      await one(`localStorage.setItem('hirna.demo.records', ${V2})`)
      await closeDuring('api.store.read()')
      assert.deepEqual(await one(`api.keys()`), [])
      assert.equal((await one(`api.store.read()`)).walletSetup.from_version, 2)
    }
    return '5 of 5 rounds, and the next tab upgraded normally'
  })

  await check('both tabs simulate the same payment event, then settle the same trip: one event, one settlement, no error', async () => {
    for (let round = 0; round < 20; round += 1) {
      await wipe(one)
      const [booking, driver, vehicle, change] = round % 2 ? ['demo-booking-5', 'demo-driver-14', 'demo-vehicle-2', [250_000, 77_300]] : ['demo-booking-10', 'demo-driver-2', 'demo-vehicle-1', [273_800, 80_000]]
      const id = await one(`api.ride('${booking}', '${driver}', '${vehicle}')`)
      const before = money(await one(`api.store.read()`))
      const events = (await together(tabs, () => `Promise.all([1, 2, 3].map(() => api.r.wallet.simulatePayment('${id}')))`)).flat()
      assert.deepEqual([events.filter((e) => e.recorded).length, events.every((e) => e.state === 'ready_to_settle')], [1, true])
      assert.deepEqual(money(await two(`api.store.read()`)), before)
      const results = (await together(tabs, () => `Promise.all([1, 2, 3].map(() => api.r.wallet.settle('${id}')))`)).flat()
      assert.deepEqual([results.filter((r) => r.posted).length, results.every((r) => r.state === 'settled')], [1, true])
      const records = await two(`api.store.read()`)
      assert.deepEqual(money(records), before.map((n) => n + 1))
      const wallet = records.driverWallets.find((w) => w.driver_id === driver)
      assert.deepEqual([wallet.earned_payout_centavos, wallet.prepaid_load_centavos, records.integrationEvents.length], [...change, 2])
    }
    return '20 of 20 rounds, digital and cash in turn, 3 calls per tab: 1 event, 1 ledger entry, 1 settlement, 1 outbox event, balance changed once'
  })

  await check('one tab records the event while the other settles: settled completely or not at all', async () => {
    const seen = { settled: 0, awaiting_payment: 0 }
    for (let round = 0; round < 20; round += 1) {
      await wipe(one)
      const id = await one(`api.ride('demo-booking-10')`)
      const settling = round % 2
      const { posted, state } = (await together(tabs, (t) => (t === settling ? `api.r.wallet.settle('${id}')` : `api.r.wallet.simulatePayment('${id}')`)))[settling]
      const records = await one(`api.store.read()`)
      seen[state] += 1
      assert.equal(posted, state === 'settled')
      assert.deepEqual(money(records), posted ? [47, 1, 1] : [46, 0, 0])
      assert.equal(records.integrationEvents.filter((e) => e.direction === 'inbound').length, 1)
    }
    assert.equal(seen.settled + seen.awaiting_payment, 20)
    return `settle came second ${seen.settled} times and first ${seen.awaiting_payment} times; an event alone never settled a trip`
  })

  await check('two cash trips compete for one prepaid load: one settles, the other is blocked, the load is never negative', async () => {
    for (let round = 0; round < 20; round += 1) {
      await wipe(one)
      await one(`api.store.update((r) => { r.bookings[3].quoted_fare = 100; r.bookings[4].quoted_fare = 120 })`) // fees of ₱15 and ₱18 against ₱20
      const ids = [await one(`api.ride('demo-booking-4', 'demo-driver-6')`), await one(`api.ride('demo-booking-5', 'demo-driver-6')`)]
      for (const id of ids) assert.equal((await one(`api.r.wallet.simulatePayment('${id}')`)).state, 'ready_to_settle')
      const results = await together(tabs, (t) => `api.r.wallet.settle('${ids[t]}')`)
      assert.deepEqual(results.map((r) => r.state).sort(), ['insufficient_prepaid_load', 'settled'])
      const records = await two(`api.store.read()`)
      assert.equal(records.driverWallets.find((w) => w.driver_id === 'demo-driver-6').prepaid_load_centavos, results[0].posted ? 500 : 200)
      assert.deepEqual(money(records), [47, 1, 1])
    }
    return '20 of 20 rounds'
  })

  await check('20 trips of one driver, every one settled by both tabs at once: the exact total, no entry twice or lost', async () => {
    await wipe(one)
    await one(`api.store.update((r) => { for (let n = 0; n < 20; n += 1) r.bookings.push({ ...r.bookings[3], id: 'many-' + n }) })`)
    const ids = await one(`(async () => { const ids = []; for (let n = 0; n < 20; n += 1) ids.push(await api.ride('many-' + n)); return ids })()`)
    const results = (await together(tabs, (t) => `Promise.all(${JSON.stringify(t ? ids : ids.toReversed())}.map(async (id) => { await api.r.wallet.simulatePayment(id); return api.r.wallet.settle(id) }))`)).flat()
    assert.deepEqual([results.filter((r) => r.posted).length, results.every((r) => r.state === 'settled')], [20, true])
    const records = await two(`api.store.read()`)
    assert.deepEqual([money(records), records.integrationEvents.length], [[66, 20, 20], 40])
    assert.equal(records.driverWallets.find((w) => w.driver_id === 'demo-driver-2').prepaid_load_centavos, 80_000 - 20 * 2_400)
    return 'load ₱800 − 20 × ₱24 = ₱320, 20 ledger entries, 20 settlements, 20 outbox events'
  })

  await check('a refused save or a closed tab leaves event and settlement complete or absent, and a retry works once', async () => {
    const id = await (async () => { await wipe(one); return one(`api.ride('demo-booking-10')`) })()
    for (const call of [`api.r.wallet.simulatePayment('${id}')`, `api.r.wallet.settle('${id}')`]) {
      const before = await one(`api.docs.read('records')`)
      for (const failing of ['put', 'abort']) {
        assert.notEqual(await one(refusing(failing, call)), 'no error')
        assert.equal(await two(`api.docs.read('records')`), before, failing)
      }
      for (let round = 0; round < 3; round += 1) {
        await closeDuring(call)
        assert.equal(await one(`api.docs.read('records')`), before)
      }
      await one(call)
      assert.notEqual(await one(`api.docs.read('records')`), before)
    }
    const records = await one(`api.store.read()`)
    assert.deepEqual([money(records), records.driverWallets[1].earned_payout_centavos], [[47, 1, 1], 273_800])
    return 'for both steps: refused at the save, undone at the end, and tab closed 3 times'
  })

  await check('version 3 in a B1a database, opened by both tabs at once: one upgrade, exact backup, five empty lists added', async () => {
    for (let round = 0; round < 20; round += 1) {
      await wipe(one)
      const raw = await one(V3)
      await one(`api.oldDatabase(${JSON.stringify(raw)})`)
      const [a, b] = await together(tabs, () => `api.store.read()`)
      assert.deepEqual(a, b)
      assert.deepEqual(a, { ...JSON.parse(raw).data, tripSettlements: [], integrationEvents: [], walletTopUps: [], walletCorrections: [], settlementReversals: [] })
      assert.deepEqual(await one(`api.keys()`), ['records', 'records.v3-1'])
      assert.equal(await two(`api.docs.read('records.v3-1')`), raw)
      assert.equal(JSON.parse(await two(`api.docs.read('records')`)).schemaVersion, 7)
    }
    return '20 of 20 rounds'
  })

  await check('a version 3 upgrade that fails or is cut off: the version 3 document is unchanged, and a retry works', async () => {
    for (const failing of ['put', 'add', 'abort', 'close']) {
      await wipe(one)
      const raw = await one(V3)
      await one(`api.oldDatabase(${JSON.stringify(raw)})`)
      if (failing === 'close') await closeDuring('api.store.read()')
      else assert.notEqual(await one(refusing(failing, 'api.store.read()')), 'no error')
      assert.deepEqual([await one(`api.keys()`), await one(`api.docs.read('records')`)], [['records'], raw], failing)
      await one(`api.store.read().then(() => true)`)
      assert.equal(await one(`api.docs.read('records.v3-1')`), raw)
    }
    return 'refused at the save, at the backup, at the end of the transaction, and by closing the tab'
  })

  for (const [version, name, fixture, database, lists, contents] of [
    [4, 'B1b', V4, 2, { walletTopUps: [], walletCorrections: [], settlementReversals: [] }, [[47, 1, 1], undefined, undefined]],
    [5, 'B2-A', V5, 3, { walletCorrections: [], settlementReversals: [] }, [[47, 0, 0], 1, undefined]], [6, 'B2-B', V6, 4, { settlementReversals: [] }, [[49, 1, 2], 1, 1]],
  ]) {
    await check(`version ${version} in a ${name} database, opened by both tabs at once: one upgrade, exact backup, only empty lists added, also after a failure`, async () => {
      await wipe(one)
      const raw = await one(fixture)
      const data = JSON.parse(raw).data
      assert.deepEqual([money(data), data.walletTopUps?.length, data.walletCorrections?.length], contents)
      for (let round = 0; round < 10; round += 1) {
        await wipe(one)
        await one(`api.oldDatabase(${JSON.stringify(raw)}, ${database})`)
        const failing = ['put', 'add', 'abort', 'close'][round]
        if (failing) {
          if (failing === 'close') await closeDuring('api.store.read()')
          else assert.notEqual(await one(refusing(failing, 'api.store.read()')), 'no error')
          assert.deepEqual([await one(`api.keys()`), await one(`api.docs.read('records')`)], [['records'], raw], failing)
        }
        const [a, b] = await together(tabs, () => `api.store.read()`)
        assert.deepEqual([a, b], [{ ...data, ...lists }, { ...data, ...lists }])
        assert.deepEqual([await one(`api.keys()`), await two(`api.docs.read('records.v${version}-1')`), JSON.parse(await two(`api.docs.read('records')`)).schemaVersion], [['records', `records.v${version}-1`], raw, 7])
      }
      return '10 of 10 rounds, 4 of them after an upgrade that was refused, undone or cut off'
    })
  }

  await check('both tabs record the same top-up, then two that look alike, then one while the other settles: nothing twice, nothing lost', async () => {
    for (let round = 0; round < 15; round += 1) {
      await wipe(one)
      const trip = await one(`api.ride('demo-booking-4', 'demo-driver-6')`) // a fee of ₱24 against ₱20
      await one(`api.r.wallet.simulatePayment('${trip}')`)
      const request = JSON.stringify(await one(`api.topUp({ amount_centavos: 100 })`))
      const same = (await together(tabs, () => `Promise.all([1, 2, 3].map(() => api.r.wallet.recordTopUp(${request})))`)).flat()
      assert.deepEqual([same.filter((r) => r.posted).length, new Set(same.map((r) => r.top_up_id)).size], [1, 1])
      const alike = await together(tabs, () => `api.settle([api.r.wallet.recordTopUp(api.topUp({ amount_centavos: 100, seen_top_ups: 1 }))])`)
      assert.deepEqual(alike.sort((a, b) => b[0] - a[0]), [[1, []], [0, ['blocked']]])
      const results = await together(tabs, (t) => (t === round % 2 ? `api.r.wallet.settle('${trip}')` : `api.r.wallet.recordTopUp(api.topUp({ amount_centavos: 10_000, seen_top_ups: 2 }))`))
      const settled = results[round % 2].posted
      assert.equal(results[1 - (round % 2)].posted, true)
      const records = await two(`api.store.read()`)
      assert.deepEqual([records.walletTopUps.length, money(records)], [3, [49 + Number(settled), Number(settled), Number(settled)]])
      assert.equal(records.driverWallets.find((w) => w.driver_id === 'demo-driver-6').prepaid_load_centavos, 2_000 + 10_200 - (settled ? 2_400 : 0))
      assert.equal(records.integrationEvents.length, 1 + Number(settled)) // a top-up queues nothing for Team 5
    }
    return '15 of 15 rounds'
  })

  await check('both tabs enter one external reference for a driver: it is recorded once, also by a tab that has seen the other top-up', async () => {
    for (let round = 0; round < 15; round += 1) {
      await wipe(one)
      await one(`api.store.read()`)
      const references = ['OR 77', ' or  77 ']
      const call = (t, seen) => `api.settle([api.r.wallet.recordTopUp(api.topUp({ external_reference: '${references[t]}', seen_top_ups: ${seen} }))])`
      const first = await together(tabs, (t) => call(t, 0))
      assert.deepEqual(first.sort((a, b) => b[0] - a[0]), [[1, []], [0, ['invalid']]])
      assert.deepEqual(await together(tabs, (t) => call(t, 1)), [[0, ['invalid']], [0, ['invalid']]])
      const records = await two(`api.store.read()`)
      assert.deepEqual([records.walletTopUps.length, records.walletTransactions.length, records.driverWallets[5].prepaid_load_centavos], [1, 47, 52_000])
    }
    return '15 of 15 rounds'
  })

  await check('both tabs record the same correction, then one issue twice, then one while the other settles: nothing twice, nothing lost, the load never below zero', async () => {
    let settledFirst = 0
    for (let round = 0; round < 15; round += 1) {
      await wipe(one)
      const trip = await one(`api.ride('demo-booking-4', 'demo-driver-6')`) // a fee of ₱24 against ₱20
      await one(`api.r.wallet.simulatePayment('${trip}')`)
      const { top_up_id: id } = await one(`api.r.wallet.recordTopUp(api.topUp({ amount_centavos: 10_000 }))`)
      const { top_up_id: other } = await one(`api.r.wallet.recordTopUp(api.topUp({ amount_centavos: 10_000, seen_top_ups: 1 }))`) // ₱220
      const request = JSON.stringify(await one(`api.correction('${id}', { amount_centavos: 9_500 })`))
      const same = (await together(tabs, () => `Promise.all([1, 2, 3].map(() => api.r.wallet.recordCorrection(${request})))`)).flat()
      assert.deepEqual([same.filter((r) => r.posted).length, new Set(same.map((r) => r.correction_id)).size], [1, 1])
      // One issue, spelled differently and through two top-ups, of which each tab knows the latest state.
      const issue = await together(tabs, (t) => `api.settle([api.r.wallet.recordCorrection(api.correction('${other}', { issue_reference: '${['Case 2', ' case  2 '][t]}', amount_centavos: 5_000 }))])`)
      assert.deepEqual(issue.sort((a, b) => b[0] - a[0]), [[1, []], [0, ['invalid']]])
      assert.deepEqual(await two(`api.settle([api.r.wallet.recordCorrection(api.correction('${id}', { issue_reference: 'CASE 2', amount_centavos: 1, seen_corrections: 1 }))])`), [0, ['invalid']])
      // Different issues that both fit the limit and the load, but the second tab did not see the first one.
      const late = await together(tabs, (t) => `api.settle([api.r.wallet.recordCorrection(api.correction('${id}', { issue_reference: 'B-${t}', amount_centavos: 200, seen_corrections: 1 }))])`)
      assert.deepEqual(late.sort((a, b) => b[0] - a[0]), [[1, []], [0, ['blocked']]])
      // ₱73 is left. The correction takes ₱50 and the settlement ₱24, so only one of them fits.
      const call = (t) => (t === round % 2 ? `api.r.wallet.settle('${trip}').then((r) => r.posted)`
        : `api.r.wallet.recordCorrection(api.correction('${other}', { issue_reference: 'C', amount_centavos: 5_000, seen_corrections: 1 })).then((r) => r.posted, (e) => e.code)`)
      const results = await together(tabs, call)
      const settled = results[round % 2]
      settledFirst += Number(settled)
      assert.equal(results[1 - (round % 2)], settled ? 'blocked' : true)
      const records = await two(`api.store.read()`)
      const corrections = settled ? 3 : 4
      assert.deepEqual([records.walletCorrections.length, records.walletTransactions.length, records.integrationEvents.length, records.tripSettlements.length],
        [corrections, 48 + corrections + Number(settled), 1 + corrections + Number(settled), Number(settled)])
      assert.equal(records.driverWallets[5].prepaid_load_centavos, 7_300 - (settled ? 2_400 : 5_000))
    }
    return `15 of 15 rounds; the settlement came first ${settledFirst} times`
  })

  await check('a settlement and a correction wait for each other in two tabs, in both orders: the second one sees what the first one saved', async () => {
    /** The first tab holds its transaction until the second one has asked for its own, so the order is certain. */
    const inOrder = async (first, a, second, b) => {
      const start = (call) => `window.outcome = null; void ${call}.then((r) => r, (e) => ({ code: e.code, fields: Object.keys(e.fields) })).then((r) => { window.outcome = r })`
      await second(`api.store.read()`) // connected, so that it only has to wait for the transaction
      await first(`(() => { const P = IDBObjectStore.prototype, keys = P.getAllKeys; window.holding = window.released = false
        P.getAllKeys = function () { P.getAllKeys = keys; const request = keys.call(this)
          const spin = () => { this.get('x').onsuccess = () => { window.holding = true; if (!window.released) spin() } }
          spin(); return request }
        ${start(a)}; return true })()`)
      for (let i = 0; i < 100 && !(await first(`window.holding`)); i += 1) await sleep(20)
      await second(`(() => { const P = IDBDatabase.prototype, begin = P.transaction; window.asked = false
        P.transaction = function (...args) { P.transaction = begin; const transaction = begin.apply(this, args); window.asked = args[1]; return transaction }
        ${start(b)}; return true })()`)
      for (let i = 0; i < 100 && !(await second(`window.asked`)); i += 1) await sleep(20)
      await sleep(200)
      assert.deepEqual([await first(`[window.holding, window.outcome]`), await second(`[window.asked, window.outcome]`)], [[true, null], ['readwrite', null]], 'both are under way and neither is done')
      await first(`window.released = true`)
      const result = async (tab) => { for (let i = 0; i < 100 && !(await tab(`window.outcome`)); i += 1) await sleep(20); return tab(`window.outcome`) }
      return [await result(first), await result(second)]
    }
    const refused = { code: 'blocked', fields: ['amount'] }, waiting = { posted: false, state: 'insufficient_prepaid_load' }, settled = { posted: true, state: 'settled' }
    // A fee of ₱24. With ₱74 of load, only one of the fee and −₱54 fits; with ₱23, the fee fits only after +₱1.
    const cases = [
      { amount: 5_400, direction: 'debit', change: 5_400, order: 'settlement', results: [settled, refused], load: 5_000, counts: [1, 0] },
      { amount: 5_400, direction: 'debit', change: 5_400, order: 'correction', results: ['posted', waiting], load: 2_000, counts: [0, 1] },
      { amount: 300, direction: 'credit', change: 100, order: 'settlement', results: [waiting, 'posted'], load: 2_400, counts: [0, 1] },
      { amount: 300, direction: 'credit', change: 100, order: 'correction', results: ['posted', settled], load: 0, counts: [1, 1] },
    ]
    for (const { amount, direction, change, order, results, load, counts } of cases) {
      for (const [first, second] of [[one, two], [two, one]]) {
        const name = `${direction}, ${order} first`
        await wipe(one)
        const trip = await one(`api.ride('demo-booking-4', 'demo-driver-6')`)
        await one(`api.r.wallet.simulatePayment('${trip}')`)
        const { top_up_id: id } = await one(`api.r.wallet.recordTopUp(api.topUp({ amount_centavos: ${amount} }))`)
        const calls = [`api.r.wallet.settle('${trip}')`, `api.r.wallet.recordCorrection(api.correction('${id}', { direction: '${direction}', amount_centavos: ${change} }))`]
        if (order === 'correction') calls.reverse()
        const done = await inOrder(first, calls[0], second, calls[1])
        assert.deepEqual(done.map((r) => (r?.correction_id && r.posted ? 'posted' : r)), results, name)
        const records = await one(`api.store.read()`)
        const [settlements, corrections] = counts
        assert.deepEqual([records.driverWallets[5].prepaid_load_centavos, records.tripSettlements.length, records.walletCorrections.length, records.walletTransactions.length, records.integrationEvents.length],
          [load, settlements, corrections, 47 + settlements + corrections, 1 + settlements + corrections], name)
      }
    }
    return '8 of 8: settlement first and correction first, taking load away and adding it, with either tab first'
  })

  await check('a refused save or a closed tab leaves a top-up or a correction complete or absent, and the same request then works once', async () => {
    await wipe(one)
    await one(`api.store.read()`)
    const topUp = await one(`api.topUp()`)
    for (const [method, request] of [['recordTopUp', topUp], ['recordCorrection', await one(`api.correction('top-up-${topUp.request_id}')`)]]) {
      const call = `api.r.wallet.${method}(${JSON.stringify(request)})`
      const before = await one(`api.docs.read('records')`)
      for (const failing of ['put', 'abort', 'close']) {
        if (failing === 'close') await closeDuring(call)
        else assert.notEqual(await one(refusing(failing, call)), 'no error')
        assert.equal(await two(`api.docs.read('records')`), before, `${method} ${failing}`)
      }
      assert.deepEqual([(await one(call)).posted, (await two(call)).posted], [true, false])
    }
    const records = await one(`api.store.read()`)
    assert.deepEqual([records.walletTopUps.length, records.walletCorrections.length, records.walletTransactions.length, records.integrationEvents.length, records.driverWallets[5].prepaid_load_centavos], [1, 1, 48, 1, 42_000])
  })

  await check('both tabs record the same reversal, then 60% each, then a reversal and a correction: nothing twice, nothing lost, never more than was settled', async () => {
    const order = { reversal: 0, correction: 0 }
    for (let round = 0; round < 15; round += 1) {
      await wipe(one)
      const cash = round % 2 === 1
      const [gross, share, start] = cash ? [18_000, 15_300, [250_000, 77_300]] : [28_000, 23_800, [273_800, 80_000]]
      const trip = await one(`api.paid('${cash ? 'demo-booking-5' : 'demo-booking-10'}', 'demo-driver-2')`)
      const { top_up_id: topUp } = await one(`api.r.wallet.recordTopUp(api.topUp({ driver_id: 'demo-driver-2' }))`)
      const request = JSON.stringify(await one(`api.reversal('${trip}', { gross_reversed_centavos: ${gross / 10} })`))
      const same = (await together(tabs, () => `Promise.all([1, 2, 3].map(() => api.r.wallet.reverseSettlement(${request})))`)).flat()
      assert.deepEqual([same.filter((r) => r.posted).length, new Set(same.map((r) => r.reversal_id)).size], [1, 1])
      // 60% in each tab, both up to date. Then the one that came second looks again, and there is too little left.
      const most = (t, seen) => `api.r.wallet.reverseSettlement(api.reversal('${trip}', { gross_reversed_centavos: ${(gross * 6) / 10}, issue_reference: 'M-${t}', seen_reversals: ${seen} })).then((r) => r.posted, (e) => [e.code, Object.keys(e.fields)])`
      const both = await together(tabs, (t) => most(t, 1))
      const late = both.findIndex((result) => result !== true)
      assert.deepEqual([both[1 - late], both[late]], [true, ['blocked', []]])
      assert.deepEqual(await tabs[late](most(late, 2)), ['blocked', ['amount']])
      // One issue, spelled differently, as a reversal in one tab and a correction in the other. Then two issues.
      const amounts = { gross: (gross * 7) / 10, load: 0, corrections: 0 }
      for (const [reversed, corrected, code] of [['Case 9', ' case  9 ', 'invalid'], ['X', 'Y', 'blocked']]) {
        const records = await one(`api.store.read()`)
        const counts = `seen_reversals: ${records.settlementReversals.length}, seen_corrections: ${records.walletCorrections.length}`
        const results = await together(tabs, (t) => (t === round % 2
          ? `api.r.wallet.reverseSettlement(api.reversal('${trip}', { gross_reversed_centavos: 100, issue_reference: '${reversed}', ${counts} })).then((r) => r.posted, (e) => e.code)`
          : `api.r.wallet.recordCorrection(api.correction('${topUp}', { amount_centavos: 100, issue_reference: '${corrected}', ${counts} })).then((r) => r.posted, (e) => e.code)`))
        const first = results[round % 2] === true ? 'reversal' : 'correction'
        assert.deepEqual([...results].sort(), [true, code].sort(), JSON.stringify(results))
        order[first] += 1
        if (first === 'reversal') amounts.gross += 100
        else { amounts.load -= 100; amounts.corrections += 1 }
      }
      const records = await two(`api.store.read()`)
      const { driverWallets: [, wallet], settlementReversals: reversals, walletCorrections: corrections } = records
      const sum = (key) => reversals.reduce((total, row) => total + row[key], 0)
      const expected = Math.round((amounts.gross * share) / gross) // no half centavos with these amounts
      assert.deepEqual([sum('gross_reversed_centavos'), sum('driver_share_centavos'), sum('platform_fee_centavos'), corrections.length, reversals.length], [amounts.gross, expected, amounts.gross - expected, amounts.corrections, 4 - amounts.corrections])
      assert.deepEqual([wallet.earned_payout_centavos, wallet.prepaid_load_centavos],
        cash ? [start[0], start[1] + 50_000 + amounts.load + amounts.gross - expected] : [start[0] - expected, start[1] + 50_000 + amounts.load])
      assert.deepEqual([records.tripSettlements.length, records.integrationEvents.length, new Set(records.integrationEvents.map((event) => event.idempotency_key)).size], [1, 6, 6])
    }
    return `15 of 15 rounds, digital and cash in turn; of a reversal and a correction at once, the reversal came first ${order.reversal} times and the correction ${order.correction}`
  })

  await check('one tab reverses a cash trip while the other settles another one of the same driver: both are there, and the load is exact', async () => {
    for (let round = 0; round < 15; round += 1) {
      await wipe(one)
      const trip = await one(`api.paid('demo-booking-5', 'demo-driver-2')`) // ₱27 of ₱800
      const waiting = await one(`api.paid('demo-booking-4', 'demo-driver-2', false)`) // ₱24
      const results = await together(tabs, (t) => (t === round % 2 ? `api.r.wallet.settle('${waiting}')` : `api.r.wallet.reverseSettlement(api.reversal('${trip}', { gross_reversed_centavos: 18_000 }))`))
      assert.deepEqual(results.map((result) => result.posted), [true, true])
      const records = await two(`api.store.read()`)
      assert.deepEqual([records.driverWallets[1].earned_payout_centavos, records.driverWallets[1].prepaid_load_centavos, money(records), records.settlementReversals.length], [250_000, 77_600, [49, 2, 3], 1])
    }
    return '15 of 15 rounds'
  })

  await check('a refused save or a closed tab leaves a reversal complete or absent, and the same request then works once', async () => {
    for (const [booking, amount, after] of [['demo-booking-10', 28_000, [250_000, 80_000]], ['demo-booking-5', 18_000, [250_000, 80_000]]]) {
      await wipe(one)
      const trip = await one(`api.paid('${booking}', 'demo-driver-2')`)
      const call = `api.r.wallet.reverseSettlement(${JSON.stringify(await one(`api.reversal('${trip}', { gross_reversed_centavos: ${amount} })`))})`
      const before = await one(`api.docs.read('records')`)
      for (const failing of ['put', 'abort', 'close', 'close']) {
        if (failing === 'close') await closeDuring(call)
        else assert.notEqual(await one(refusing(failing, call)), 'no error')
        assert.equal(await two(`api.docs.read('records')`), before, failing)
      }
      assert.deepEqual([(await one(call)).posted, (await two(call)).posted], [true, false])
      const records = await one(`api.store.read()`)
      assert.deepEqual([[records.driverWallets[1].earned_payout_centavos, records.driverWallets[1].prepaid_load_centavos], money(records), records.settlementReversals.length], [after, [48, 1, 2], 1])
      assert.deepEqual(await two(`api.r.wallet.settle('${trip}')`), { posted: false, state: 'settled' })
    }
    return 'a digital and a cash trip, reversed in full: refused at the save, undone at the end, and tab closed twice'
  })

  await check('a client that asks for an older database version is refused by the browser and can touch nothing', async () => {
    const before = [await one(`api.docs.read('records')`), await one(`api.keys()`)]
    const open = (version) => `new Promise((done) => { const r = indexedDB.open('hirna.demo', ${version}); r.onerror = () => done(r.error.name); r.onblocked = () => done('blocked'); r.onsuccess = () => { r.result.close(); done('opened') } })`
    assert.deepEqual([await two(open(1)), await two(open(2)), await two(open(3)), await two(open(4)), await two(open(5))], [...Array(4).fill('VersionError'), 'opened'])
    assert.deepEqual([await one(`api.docs.read('records')`), await one(`api.keys()`)], before)
    // The same protection applies to this build when a later one has raised the version.
    await one(`api.request('Opening database version 6', indexedDB.open('hirna.demo', 6)).then((database) => { database.close(); return true })`)
    assert.deepEqual(await two(`api.settle([api.r.drivers.list(), api.r.wallet.setRate('city_ride', 8000), api.r.wallet.recordTopUp(api.topUp()), api.r.wallet.recordCorrection(api.correction('x')), api.r.wallet.reverseSettlement(api.reversal('x')), api.r.reset()])`), [0, Array(6).fill('newer_version')])
    await wipe(one)
  })

  await check('an older tab that does not let go of the database: reported, nothing changed, works once it is closed', async () => {
    const raw = await one(V3)
    await one(`api.oldDatabase(${JSON.stringify(raw)})`)
    await two(`api.request('Holding the database', indexedDB.open('hirna.demo', 1)).then((database) => { window.held = database; return true })`)
    try {
      // The app has to report this at once. Waiting for the other tab would never end.
      const error = await one(`api.store.read().then(() => 'read', (e) => e.message)`, 10)
      assert.match(error, /older version.*Close or reload older Hirna tabs/)
      assert.equal(await two(`api.request('Reading the held database', held.transaction('documents').objectStore('documents').get('records'))`), raw)
    } finally {
      await two(`held.close()`) // also after a failure, or every later check would be blocked
    }
    await sleep(300)
    assert.equal(await one(`api.store.read().then((r) => r.tripSettlements.length)`), 0)
    assert.equal(await one(`api.docs.read('records.v3-1')`), raw)
  })

  await check('a suspended older tab: the open ends at its time limit, a retry is safe, and no late connection is left behind', async () => {
    await wipe(one)
    const raw = await one(V3)
    await one(`api.oldDatabase(${JSON.stringify(raw)})`)
    await two(`api.request('Holding the database', indexedDB.open('hirna.demo', 1)).then((database) => { window.held = database; return true })`)
    // A frozen page handles no event, so the browser waits for it and reports neither success nor a blocked upgrade.
    await two.send('Page.setWebLifecycleState', { state: 'frozen' })
    let first, seconds
    try {
      const start = Date.now()
      first = await one(`api.store.read().then(() => 'read', (e) => e.message)`, 30)
      seconds = (Date.now() - start) / 1000
      assert.match(first, /did not open in time.*Close or reload older Hirna tabs/)
      assert.ok(seconds > 9 && seconds < 15, `${seconds} s`)
      // Tried again while the tab is still suspended, and again once it is gone.
      assert.match(await one(`api.store.update((r) => { r.drivers[0].notes = 'never' }).then(() => 'saved', (e) => e.message)`, 30), /did not open in time/)
    } finally {
      await two.send('Page.setWebLifecycleState', { state: 'active' })
      await two(`held.close()`)
    }
    assert.equal(await one(`api.store.read().then((r) => r.drivers[0].notes)`), 'edited ₱')
    assert.deepEqual([await one(`api.keys()`), await one(`api.docs.read('records.v3-1')`)], [['records', 'records.v3-1'], raw])
    // Two opens were given up and succeeded later. Had one stayed open, deleting the database would be blocked.
    await wipe(one)
    return `reported after ${seconds.toFixed(1)} s; both late connections were closed`
  })

  await check('confirmation dialogs: cancel works before a save, nothing closes them during one, and success and failure behave as before', async () => {
    await wipe(one)
    const id = await one(`api.ride('demo-booking-10')`)
    const tab = await newTab()
    await tab.send('Page.bringToFront')
    await tab.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const until = async (what, expression) => {
      for (let i = 0; i < 100; i += 1) { if (await tab(expression).catch(() => false)) return; await sleep(50) }
      throw new Error(`Never happened: ${what}. The page shows: ${await tab(`document.body.innerText.slice(0, 600)`)}`)
    }
    const visit = async (path) => {
      await tab.send('Page.navigate', { url: origin + path })
      await until(`${path} to load`, `location.pathname === '${path}' && !!document.querySelector('main table, main form')`)
      // Saves wait until they are released, and are undone if failing is set.
      await tab(`(() => { const put = IDBObjectStore.prototype.put
        window.held = 0; window.released = false; window.failing = false
        IDBObjectStore.prototype.put = function (...args) { const request = put.apply(this, args); window.held += 1; window.sent = args[0]
          const spin = () => { if (!window.released) this.get('x').onsuccess = spin; else if (window.failing) this.transaction.abort() }
          spin(); return request }
        window.button = (label, within = document) => [...within.querySelectorAll('button')].find((b) => b.textContent === label)
        window.dialog = () => document.querySelector('dialog'); return true })()`)
    }
    const click = (label, where = 'document') => until(`a button "${label}"`, `(() => { const b = button('${label}', ${where}); if (!b || b.disabled) return false; b.click(); return true })()`)
    const escape = async (times = 1) => {
      for (let i = 0; i < times; i += 1) for (const type of ['rawKeyDown', 'keyUp']) await tab.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await sleep(150)
    }
    const isOpen = () => tab(`!!dialog()?.open && dialog().matches(':modal')`)
    /** Everything a user can do to close the dialog, while the save is held. */
    const staysOpen = async (name) => {
      await until(`${name}: the save to start`, `window.held === 1`)
      assert.deepEqual(await tab(`[button('Cancel', dialog()).disabled, dialog().getAttribute('aria-busy'), /Saving…/.test(dialog().innerText), /cancelled/i.test(dialog().innerText)]`), [true, 'true', true, false], name)
      await escape(4)
      assert.equal(await isOpen(), true, `${name}: Escape`)
      const [x, y] = await tab(`(() => { const box = button('Cancel', dialog()).getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2] })()`)
      for (const point of [{ x, y }, { x: 5, y: 5 }]) for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      assert.equal(await isOpen(), true, `${name}: click on Cancel and beside the dialog`)
      // As in a browser that does not know the attribute which turns Escape off.
      await tab(`(dialog().removeAttribute('closedby'), true)`)
      await escape(4)
      assert.equal(await isOpen(), true, `${name}: Escape in an older browser`)
      assert.equal(await tab(`window.held`), 1, `${name}: saved once`)
    }
    const saved = () => one(`api.docs.read('records')`)

    const before = await saved()
    await visit('/wallet/settlements')
    const choose = async () => { await tab(`(document.querySelector('main tbody tr').click(), true)`) }
    await choose()
    await click('Simulate Payment Event')
    await until('the dialog', `!!dialog()?.open`)
    await escape()
    assert.equal(await tab(`dialog() === null`), true)
    await click('Simulate Payment Event')
    await click('Cancel', 'dialog()')
    await until('Cancel to close the dialog', `dialog() === null`)
    assert.deepEqual([await saved(), await tab(`window.held`)], [before, 0])

    // Success: closed only when the event is saved.
    await click('Simulate Payment Event')
    await click('Simulate event', 'dialog()')
    await staysOpen('payment event')
    await tab(`window.released = true`)
    await until('the success message', `dialog() === null && /simulated payment event is recorded/.test(document.body.innerText)`)
    assert.equal((await one(`api.store.read()`)).integrationEvents.length, 1)

    /** A failed save: the dialog stays, says why (and only there), and can be cancelled or tried again. */
    const failed = async (confirm) => {
      await tab(`window.released = true`)
      await until('the error in the dialog', `/The change was not saved/.test(dialog()?.querySelector('[role=alert]')?.innerText)`)
      assert.equal(await isOpen(), true)
      assert.deepEqual(await tab(`[button('Cancel', dialog()).disabled, button('${confirm}', dialog()).disabled, dialog().getAttribute('aria-busy'), /Saving…|cancelled/i.test(dialog().innerText), document.querySelectorAll('[role=alert]').length]`), [false, false, null, false, 1])
    }
    const noError = `document.querySelectorAll('[role=alert]').length`
    const arm = (failing) => tab(`(window.held = 0, window.released = false, window.failing = ${failing}, true)`)

    // Failure of a settlement: Cancel or Escape then close the dialog, or the same dialog tries again.
    const waiting = await saved()
    for (const close of [() => click('Cancel', 'dialog()'), () => escape()]) {
      await arm(true)
      await click('Settle trip (simulated)')
      assert.equal(await tab(noError), 0, 'no old error')
      await click('Settle (simulated)', 'dialog()')
      await staysOpen('failing settlement')
      await failed('Settle (simulated)')
      await close()
      await until('the dialog to close', `dialog() === null`)
      assert.deepEqual([await saved(), await tab(noError)], [waiting, 0])
    }
    await arm(true)
    await click('Settle trip (simulated)')
    await click('Settle (simulated)', 'dialog()')
    await staysOpen('failing settlement')
    await failed('Settle (simulated)')
    await arm(false)
    await click('Settle (simulated)', 'dialog()')
    await staysOpen('settlement retried')
    assert.equal(await tab(noError), 0, 'the error goes while trying again')
    await tab(`window.released = true`)
    await until('the settlement', `dialog() === null && /The simulated settlement is posted/.test(document.body.innerText)`)
    const done = await one(`api.store.read()`)
    assert.deepEqual([money(done), done.tripSettlements[0].trip_id], [[47, 1, 1], id])

    // A share rate: a failed save keeps the dialog, the error and what was typed; a retry saves it once.
    await visit('/wallet/rates')
    const rated = await saved()
    const typed = `[document.querySelector('main form input').value, document.querySelector('main form select').value]`
    await tab(`(() => { const select = document.querySelector('main form select')
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'airport_transfer')
      select.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('main form input').focus(); return true })()`)
    await tab.send('Input.insertText', { text: '87.5' })
    await arm(true)
    await click('Change rate')
    await click('Change rate', 'dialog()')
    await staysOpen('failing rate')
    await failed('Change rate')
    await click('Cancel', 'dialog()')
    await until('the dialog to close', `dialog() === null`)
    assert.deepEqual([await saved(), await tab(noError), await tab(typed)], [rated, 0, ['87.5', 'airport_transfer']])
    await arm(true)
    await click('Change rate')
    await click('Change rate', 'dialog()')
    await staysOpen('failing rate again')
    await failed('Change rate')
    assert.deepEqual(await tab(typed), ['87.5', 'airport_transfer'])
    await arm(false)
    await click('Change rate', 'dialog()')
    await staysOpen('rate retried')
    await tab(`window.released = true`)
    await until('the rate to be saved', `dialog() === null && /is now 87.5% for new assignments/.test(document.body.innerText)`)
    const rules = (await one(`api.store.read()`)).fareSplitRules.filter((r) => r.service_type === 'airport_transfer')
    assert.deepEqual([rules.length, rules.filter((r) => r.is_active).map((r) => r.driver_share_bps), await tab(typed), await tab(noError)], [2, [8750], ['', 'airport_transfer'], 0])

    // A top-up, typed and clicked. Every field reaches the summary, and a failure keeps what was typed.
    await visit('/wallet/top-ups')
    const unfunded = await saved()
    const label = (text) => `[...document.querySelectorAll('main form label')].find((l) => l.textContent.startsWith('${text}')).querySelector('input, select, textarea')`
    const type = async (text, value) => { await tab(`(${label(text)}.focus(), ${label(text)}.select?.(), true)`); await tab.send('Input.insertText', { text: value }) }
    const pick = (text, value) => tab(`(() => { const select = ${label(text)}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '${value}')
      select.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
    const chooseDriver = () => pick('Driver', 'demo-driver-11')
    const fields = (names = ['Driver', 'Amount', 'External', 'Reason']) => tab(`${JSON.stringify(names)}.map((text) => [...document.querySelectorAll('main form label')].find((l) => l.textContent.startsWith(text)).querySelector('input, select, textarea').value)`)
    await click('Review top-up')
    await until('the field errors', `['Choose a driver.', 'Enter an amount in pesos', 'Enter a reason.'].every((text) => document.querySelector('main form').innerText.includes(text))`)
    assert.equal(await tab(`dialog() === null`), true)
    await chooseDriver()
    await type('Reason', 'Sample load')
    for (const [amount, message] of [['0.99', 'The smallest top-up is ₱1.00.'], ['50,000.01', 'The largest top-up is ₱50,000.00.'], ['-5', 'Enter an amount in pesos']]) {
      await type('Amount', amount)
      await click('Review top-up')
      await until(message, `document.querySelector('main form').innerText.includes('${message}') && dialog() === null`)
    }
    await type('Amount', '1,234.56')
    await type('External', ' or  77 ')
    await arm(true)
    await click('Review top-up')
    await until('the summary', `!!dialog()?.open && ['DEMO-D011', 'Inactive', '₱1,234.56', 'or 77', 'Sample load', '₱0.00', 'no payment is received'].every((text) => dialog().innerText.includes(text))`)
    await click('Record top-up', 'dialog()')
    await staysOpen('failing top-up')
    await failed('Record top-up')
    await click('Cancel', 'dialog()')
    await until('the dialog to close', `dialog() === null`)
    assert.deepEqual([await saved(), await fields()], [unfunded, ['demo-driver-11', '1,234.56', ' or  77 ', 'Sample load']])
    await arm(false)
    await click('Review top-up')
    await until('the summary', `!!dialog()?.open`)
    assert.equal(await tab(noError), 0, 'no old error')
    await tab(`(() => { const b = button('Record top-up', dialog()); for (let n = 0; n < 5; n += 1) b.click(); return true })()`) // in one turn, before the button is disabled
    await staysOpen('top-up')
    await tab(`window.released = true`)
    await until('the top-up', `dialog() === null && /₱1,234.56 was added to the prepaid load of Demo Driver 11/.test(document.body.innerText) && document.querySelectorAll('main tbody tr').length === 1`)
    const topped = await one(`api.store.read()`)
    assert.deepEqual([topped.walletTopUps.map((t) => [t.driver_id, t.amount_centavos, t.external_reference, t.reason]), topped.driverWallets[10].prepaid_load_centavos, topped.drivers[10].status, await fields()],
      [[['demo-driver-11', 123_456, 'or 77', 'Sample load']], 123_456, 'inactive', ['', '', '', '']])
    // Another tab tops up the same driver meanwhile: this one is stopped once, shows the new one, and can then go on.
    await chooseDriver()
    await type('Amount', '10')
    await type('Reason', 'Second')
    await click('Review top-up')
    await until('the summary', `!!dialog()?.open`)
    await one(`api.r.wallet.recordTopUp(api.topUp({ driver_id: 'demo-driver-11', amount_centavos: 2_500, seen_top_ups: 1 }))`)
    await click('Record top-up', 'dialog()')
    await until('the warning', `/Another top-up was recorded for this driver/.test(dialog()?.querySelector('[role=alert]')?.innerText) && dialog().innerText.includes('₱25.00') && dialog().innerText.includes('₱1,259.56')`)
    await click('Record top-up', 'dialog()')
    await until('the second top-up', `dialog() === null && /₱10.00 was added/.test(document.body.innerText)`)
    // A reference that is used already is refused in the dialog and marked in the form.
    await chooseDriver()
    await type('Amount', '10')
    await type('Reason', 'Third')
    await type('External', 'OR 77')
    await click('Review top-up')
    await click('Record top-up', 'dialog()')
    await until('the refusal', `/already has a top-up with this reference/.test(dialog()?.querySelector('[role=alert]')?.innerText)`)
    await click('Cancel', 'dialog()')
    await until('the field error', `dialog() === null && /already has a top-up with this reference/.test(document.querySelector('main form').innerText)`)
    await click('Clear form')
    assert.deepEqual([await fields(), (await one(`api.store.read()`)).walletTopUps.length], [['', '', '', ''], 3])

    // A correction of the first of them, typed and clicked in the same way.
    const own = ['Correction', 'Correction amount', 'Issue', 'Correction reason']
    const uncorrected = await saved()
    await tab(`([...document.querySelectorAll('main tbody tr')].find((row) => row.innerText.includes('₱1,234.56')).click(), true)`)
    await click('Review correction')
    await until('the field errors', `['Choose whether', 'Enter an amount in pesos above zero', 'Enter a reference', 'Enter a reason.'].every((text) => document.querySelector('main form').innerText.includes(text))`)
    await pick('Correction', 'debit')
    await type('Issue', ' case  1 ')
    await type('Correction reason', 'Typed too much')
    await type('Correction amount', '1,234.57')
    await click('Review correction')
    await until('the limit', `document.querySelector('main form').innerText.includes('At most ₱1,234.56 more can be taken') && dialog() === null`)
    await type('Correction amount', '34.56')
    await arm(true)
    await click('Review correction')
    await until('the summary', `!!dialog()?.open && ['DEMO-D011', '₱1,234.56', 'None', '−₱34.56', '₱1,200.00', '₱1,269.56', '₱1,235.00', 'case 1', 'Typed too much', 'not sent'].every((text) => dialog().innerText.includes(text))`)
    await click('Record correction', 'dialog()')
    await staysOpen('failing correction')
    await failed('Record correction')
    const attempt = await tab(`JSON.parse(window.sent).data.walletCorrections[0].request_id`)
    await click('Cancel', 'dialog()')
    await until('the dialog to close', `dialog() === null`)
    assert.deepEqual([await saved(), await fields(own)], [uncorrected, ['debit', '34.56', ' case  1 ', 'Typed too much']])
    await click('Review correction')
    await until('the summary', `!!dialog()?.open`)
    assert.equal(await tab(noError), 0, 'no old error')
    await click('Cancel', 'dialog()')
    // Another top-up has its own form, and this one is kept meanwhile.
    await tab(`([...document.querySelectorAll('main tbody tr')].find((row) => row.innerText.includes('₱25.00')).click(), true)`)
    await until('the other form', `document.querySelector('main').innerText.includes('up to ₱25.00 can be taken away')`)
    assert.deepEqual(await fields(own), ['', '', '', ''])
    await tab(`([...document.querySelectorAll('main tbody tr')].find((row) => row.innerText.includes('₱1,234.56')).click(), true)`)
    await until('the first form', `document.querySelector('main').innerText.includes('up to ₱1,234.56 can be taken away')`)
    await arm(false)
    await click('Review correction')
    await until('the summary', `!!dialog()?.open`)
    await tab(`(() => { const b = button('Record correction', dialog()); for (let n = 0; n < 5; n += 1) b.click(); return true })()`)
    await staysOpen('correction')
    await tab(`window.released = true`)
    await until('the correction', `dialog() === null && /The correction of −₱34.56 is recorded/.test(document.body.innerText) && document.querySelectorAll('[aria-label="Recorded corrections"] li').length === 1 && document.querySelector('main tbody').innerText.includes('₱1,200.00')`)
    const corrected = await one(`api.store.read()`)
    assert.deepEqual([corrected.walletCorrections.map((c) => [c.direction, c.amount_centavos, c.issue_reference, c.reason]), corrected.driverWallets[10].prepaid_load_centavos, corrected.walletTopUps, await fields(own)],
      [[['debit', 3_456, 'case 1', 'Typed too much']], 123_500, JSON.parse(uncorrected).data.walletTopUps, ['', '', '', '']])
    assert.equal(corrected.walletCorrections[0].request_id, attempt, 'a retry is the same request')
    // Another tab corrects the same top-up meanwhile: this one is stopped once, shows the new state, and can then go on.
    await pick('Correction', 'credit')
    await type('Correction amount', '1')
    await type('Issue', 'Case 2')
    await type('Correction reason', 'Second')
    await click('Review correction')
    await until('the summary', `!!dialog()?.open`)
    await one(`api.r.wallet.recordCorrection(api.correction(${JSON.stringify(corrected.walletTopUps[0].id)}, { amount_centavos: 2_000, issue_reference: 'Other tab', seen_corrections: 1 }))`)
    await click('Record correction', 'dialog()')
    await until('the warning', `/Another correction of this top-up was recorded/.test(dialog()?.querySelector('[role=alert]')?.innerText) && dialog().innerText.includes('2, together −₱54.56') && dialog().innerText.includes('₱1,215.00')`)
    await click('Record correction', 'dialog()')
    await until('the second correction', `dialog() === null && /The correction of \\+₱1.00 is recorded/.test(document.body.innerText)`)
    // An issue that was corrected already is refused in the form. One that another tab uses meanwhile is refused in the dialog.
    await pick('Correction', 'credit')
    await type('Correction amount', '1')
    await type('Issue', 'CASE 1')
    await type('Correction reason', 'Third')
    await click('Review correction')
    const used = `/already has this issue reference/.test(document.querySelector('main form').innerText)`
    await until('the field error', `dialog() === null && ${used}`)
    await type('Issue', 'Case 4')
    await click('Review correction')
    await until('the summary', `!!dialog()?.open`)
    await one(`api.r.wallet.recordCorrection(api.correction(${JSON.stringify(corrected.walletTopUps[0].id)}, { amount_centavos: 1, issue_reference: 'case 4', seen_corrections: 3 }))`)
    await click('Record correction', 'dialog()')
    await until('the refusal', `/already has this issue reference/.test(dialog()?.querySelector('[role=alert]')?.innerText)`)
    await click('Cancel', 'dialog()')
    await until('the field error', `dialog() === null && ${used}`)
    await click('Clear correction')
    assert.deepEqual([await fields(own), (await one(`api.store.read()`)).walletCorrections.length], [['', '', '', ''], 4])

    // A reversal of the settled trip: ₱280.00, of which the driver got ₱238.00. The driver has ₱2,738.00.
    await visit('/wallet/settlements')
    await choose()
    const entered = ['Fare amount', 'Issue', 'Reversal reason']
    const unreversed = await saved()
    const formSays = (text) => `document.querySelector('main form').innerText.includes('${text}') && dialog() === null`
    const dialogSays = (...texts) => `!!dialog()?.open && ${JSON.stringify(texts)}.every((text) => dialog().innerText.includes(text))`
    await click('Review reversal')
    await until('the field errors', `['Enter an amount in pesos above zero', 'Enter a reference', 'Enter a reason.'].every((text) => document.querySelector('main form').innerText.includes(text)) && dialog() === null`)
    await type('Issue', ' dispute  1 ')
    await type('Reversal reason', 'Wrong route')
    await type('Fare amount', '280.01')
    await click('Review reversal')
    await until('the limit', formSays('At most ₱280.00 more of this settlement can be reversed.'))
    await click('Use full remaining amount')
    assert.deepEqual(await fields(entered), ['280.00', ' dispute  1 ', 'Wrong route'])
    await type('Fare amount', '100')
    await arm(true)
    await click('Review reversal')
    await until('the summary', dialogSays('DEMO-D002', 'Original fare, not changed', '₱280.00', 'Amount to reverse', '₱100.00', '₱85.00', '₱15.00', '₱2,738.00', '₱2,653.00 (−₱85.00)', '₱180.00', 'dispute 1', 'Wrong route',
      'Digital trip', 'The passenger is not refunded and no money moves.', 'queued in this demo and not sent', 'This cannot be undone.'))
    await click('Record reversal', 'dialog()')
    await staysOpen('failing reversal')
    await failed('Record reversal')
    const reversing = await tab(`JSON.parse(window.sent).data.settlementReversals[0].request_id`)
    await escape()
    await until('the dialog to close', `dialog() === null`)
    assert.deepEqual([await saved(), await fields(entered)], [unreversed, ['100', ' dispute  1 ', 'Wrong route']])
    await arm(false)
    await click('Review reversal')
    await until('the summary', `!!dialog()?.open`)
    assert.equal(await tab(noError), 0, 'no old error')
    await tab(`(() => { const b = button('Record reversal', dialog()); for (let n = 0; n < 5; n += 1) b.click(); return true })()`)
    await staysOpen('reversal')
    await tab(`window.released = true`)
    await until('the reversal', `dialog() === null && /₱100.00 of the fare is reversed/.test(document.body.innerText) && document.querySelectorAll('[aria-label="Recorded reversals"] li').length === 1
      && /Partly reversed/.test(document.querySelector('main tbody').innerText) && /Settled \\(simulated\\)/.test(document.querySelector('main tbody').innerText)`)
    const reversed = await one(`api.store.read()`)
    assert.deepEqual([reversed.settlementReversals.map((r) => [r.request_id, r.gross_reversed_centavos, r.issue_reference, r.reason]), reversed.driverWallets[1].earned_payout_centavos, await fields(entered)],
      [[[reversing, 10_000, 'dispute 1', 'Wrong route']], 265_300, ['', '', '']])
    // The same reference again is refused in the form.
    await type('Fare amount', '180')
    await type('Issue', 'DISPUTE 1')
    await type('Reversal reason', 'Second')
    await click('Review reversal')
    await until('the field error', formSays('already has this issue reference'))
    await type('Issue', 'Dispute 2')
    // Another tab reverses more meanwhile: this one is stopped, says what is left, and cannot go on with the old amount.
    await click('Review reversal')
    await until('the summary', dialogSays('₱2,500.00 (−₱153.00)', 'Corrections and reversals of this driver so far'))
    await one(`api.r.wallet.reverseSettlement(api.reversal('${id}', { gross_reversed_centavos: 3_333, issue_reference: 'Other tab', seen_reversals: 1 }))`)
    await click('Record reversal', 'dialog()')
    await until('the warning', `/Another reversal or correction of this driver was recorded/.test(dialog()?.querySelector('[role=alert]')?.innerText) && dialog().innerText.includes('At most ₱146.67 more of this settlement can be reversed.')`)
    await click('Record reversal', 'dialog()')
    await until('the refusal', `/At most ₱146.67 more/.test(dialog()?.querySelector('[role=alert]')?.innerText)`)
    await click('Cancel', 'dialog()')
    await until('the field error', formSays('At most ₱146.67 more'))
    assert.deepEqual([await fields(entered), (await one(`api.store.read()`)).settlementReversals.length], [['180', 'Dispute 2', 'Second'], 2])
    await click('Use full remaining amount')
    await click('Review reversal')
    await until('the summary', dialogSays('₱146.67', '₱124.67', '₱22.00', '₱2,624.67', '₱2,500.00 (−₱124.67)', '₱0.00'))
    await click('Record reversal', 'dialog()')
    await until('the whole reversal', `dialog() === null && /cannot be reversed or settled again/.test(document.body.innerText) && !document.querySelector('main form') && /Fully reversed/.test(document.querySelector('main tbody').innerText)`)
    assert.equal((await one(`api.store.read()`)).driverWallets[1].earned_payout_centavos, 250_000)

    // The wallet shows the original, the reversed and the net share, and no blocked payout.
    const openWallet = async () => { await visit('/wallet'); await tab(`([...document.querySelectorAll('main tbody tr')].find((row) => row.innerText.includes('DEMO-D002')).click(), true)`); await until('the wallet', `/Selected wallet/.test(document.body.innerText)`) }
    const shares = () => tab(`(() => { const card = [...document.querySelectorAll('dl')].find((list) => list.innerText.includes('Settled trips (simulated)')); return ['Share credited, digital trips', 'Reversed, digital trips', 'Net share, digital trips'].map((term) => [...card.querySelectorAll('dt')].find((dt) => dt.textContent === term).nextElementSibling.textContent) })()`)
    await openWallet()
    assert.deepEqual([await shares(), await tab(`/Payouts blocked/.test(document.querySelector('main').innerText)`)], [['₱238.00', '₱238.00', '₱0.00'], false])
    // With the fixture that lowers the balance: the amount, the status and the explanation.
    try {
      await tab(`(localStorage.setItem('test.owed', '-13800'), true)`)
      await openWallet()
      const shown = await tab(`document.querySelector('main').innerText`)
      assert.equal(shown.match(/Payouts blocked/g)?.length, 2, 'in the list and in the details')
      for (const text of [/-₱138\.00/, /Future earned credits first reduce this negative balance/, /Nothing is taken from the prepaid load/]) assert.match(shown, text)
    } finally { await tab(`(localStorage.removeItem('test.owed'), true)`) }

    // A reset that fails: this dialog stays open with the error, and can then be cancelled.
    await visit('/dispatch')
    const settled = await saved()
    await tab(`window.failing = true`)
    await click('Reset demo data')
    await click('Reset', 'dialog()')
    await staysOpen('failing reset')
    await tab(`window.released = true`)
    await until('the error in the dialog', `/The change was not saved/.test(dialog()?.querySelector('[role=alert]')?.innerText)`)
    assert.deepEqual([await isOpen(), await tab(`button('Cancel', dialog()).disabled || button('Reset', dialog()).disabled`), await saved()], [true, false, settled])
    await escape()
    assert.equal(await tab(`dialog() === null`), true)
    await tab.close()
    return 'real key presses and clicks, on the settlement monitor, the share rates, the top-ups, the corrections, the reversals and the demo data reset'
  })

  await check('an existing backup cannot be replaced', async () => {
    await wipe(one)
    await one(`localStorage.setItem('hirna.demo.records', ${V2})`)
    await one(`api.store.read().then(() => true)`)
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
    await within(15, 'closing the browser', new Promise((done) => { socket.onopen = () => socket.send('{"id":1,"method":"Browser.close"}'); socket.onclose = done; socket.onerror = done }))
      .catch((error) => { failed += 1; console.log(`FAIL  ${error.message}`) })
  }
  await within(15, 'stopping the server', server.close()).catch((error) => console.log(error.message))
  await sleep(1500)
  try { rmSync(profile, { recursive: true, force: true }) } catch { /* the browser may still hold a file; it is a temporary folder */ }
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
