// Opening the demo database: the time limit, blocked upgrades, errors and connections that arrive too late. The
// database here is scripted, so that every order of callbacks can be produced. tests/browser/tabs.mjs uses a real one.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test as limitless } from 'node:test'
import { indexedDbDocuments, OPEN_TIMEOUT_MS } from '../src/app/backend/mock/documentStore.ts'
import { refuses } from './support/records.ts'

/** An open that never ends is the fault looked for here, so it has to fail a test and not stop the run. */
const test = (name: string, run: () => Promise<void>) => limitless(name, { timeout: 5_000 }, run)
/** Timers that were started and have neither run nor been cleared. A forgotten one changes no outcome, so it is counted. */
const pending = new Set<unknown>()
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] })
  pending.clear()
  const { setTimeout: start, clearTimeout: clear } = globalThis
  globalThis.setTimeout = ((run: () => void, delay: number) => {
    const timer = start(() => { pending.delete(timer); run() }, delay)
    pending.add(timer)
    return timer
  }) as typeof setTimeout
  globalThis.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => { pending.delete(timer); clear(timer) }) as typeof clearTimeout
})
afterEach(() => mock.timers.reset())

/** A connection that answers every read with its own name. */
function connection(name: string, stores = ['documents']) {
  const database = {
    closed: 0,
    onversionchange: null as (() => void) | null,
    onclose: null as (() => void) | null,
    objectStoreNames: { contains: (store: string) => stores.includes(store) },
    createObjectStore: (store: string) => { stores.push(store) },
    close: () => { database.closed += 1 },
    transaction: () => ({ objectStore: () => ({ get: () => {
      const request = { result: name, onsuccess: null as (() => void) | null }
      queueMicrotask(() => request.onsuccess?.())
      return request
    } }) }),
  }
  return database
}
type Connection = ReturnType<typeof connection>
type Handler = 'onupgradeneeded' | 'onblocked' | 'onerror' | 'onsuccess'

/** Records every open request; the test decides what becomes of it. */
function scripted() {
  const requests: ({ version: number; result?: Connection; error?: { name: string } } & Record<Handler, (() => void) | null>)[] = []
  const factory = { open: (_name: string, version: number) => {
    const request = { version, onupgradeneeded: null, onblocked: null, onerror: null, onsuccess: null }
    requests.push(request)
    return request
  } }
  const documents = indexedDbDocuments(() => factory as unknown as IDBFactory)
  const succeed = (index: number, database: Connection) => { requests[index].result = database; requests[index].onsuccess!() }
  const error = (index: number, name: string) => { requests[index].error = { name }; requests[index].onerror!() }
  return { requests, documents, succeed, error }
}
const says = (...words: RegExp[]) => (error: unknown) => refuses('storage')(error) && words.every((word) => word.test((error as Error).message))
const CLOSE_TABS = /Close or reload older Hirna tabs, then try again/
const HANDLERS: Handler[] = ['onupgradeneeded', 'onblocked', 'onerror', 'onsuccess']
const outcome = (promise: Promise<unknown>) => promise.then((value) => `got ${String(value)}`, (error: Error) => error.message)

test('a normal open is used for every later call, asks for version 3, and leaves no handler behind', async () => {
  const { requests, documents, succeed } = scripted()
  const reads = [documents.read('a'), documents.read('b')]
  const database = connection('first')
  succeed(0, database)
  assert.deepEqual(await Promise.all(reads), ['first', 'first'])
  assert.deepEqual([requests.length, requests[0].version], [1, 3])
  assert.deepEqual(HANDLERS.map((name) => requests[0][name]), [null, null, null, null])
  mock.timers.tick(OPEN_TIMEOUT_MS * 10)
  assert.equal(await documents.read('a'), 'first')
  assert.deepEqual([requests.length, database.closed], [1, 0])
})

test('the timer runs while an open is waiting, and is cleared by a success, a blocked upgrade and an error', async () => {
  for (const end of [
    (s: ReturnType<typeof scripted>) => s.succeed(0, connection('good')),
    (s: ReturnType<typeof scripted>) => s.requests[0].onblocked!(),
    (s: ReturnType<typeof scripted>) => s.error(0, 'UnknownError'),
    (s: ReturnType<typeof scripted>) => s.succeed(0, connection('empty', [])),
  ]) {
    const s = scripted()
    const read = outcome(s.documents.read('a'))
    assert.equal(pending.size, 1)
    end(s)
    assert.equal(pending.size, 0, String(end))
    await read
  }
})

test('a first open or an upgrade creates the store once, and keeps one that exists', async () => {
  for (const stores of [[], ['documents']]) {
    const { requests, documents, succeed } = scripted()
    const read = documents.read('a')
    const database = connection('new', stores)
    requests[0].result = database
    requests[0].onupgradeneeded!()
    succeed(0, database)
    assert.equal(await read, 'new')
    assert.deepEqual(stores, ['documents'])
  }
})

test('a blocked upgrade is reported at once, with what to do about it', async () => {
  const { requests, documents } = scripted()
  const read = documents.read('a')
  requests[0].onblocked!()
  await assert.rejects(read, says(/Another Hirna tab uses an older version/, CLOSE_TABS, /Nothing was changed/))
})

test('an open that gets no answer is reported at the time limit, not before', async () => {
  const { documents } = scripted()
  let ended = false
  const read = documents.read('a').finally(() => { ended = true })
  const expected = assert.rejects(read, says(/did not open in time/, /Another Hirna tab may be holding it open/, CLOSE_TABS, /Nothing was changed/))
  mock.timers.tick(OPEN_TIMEOUT_MS - 1)
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve()
  assert.equal(ended, false)
  mock.timers.tick(1)
  await expected
})

test('a change that cannot open the database in time never runs, not even when the connection arrives later', async () => {
  const { documents, succeed } = scripted()
  let ran = false
  const change = documents.transact('a', () => { ran = true; return { result: 1, save: 'x' } })
  const expected = assert.rejects(change, says(/did not open in time/))
  mock.timers.tick(OPEN_TIMEOUT_MS)
  await expected
  succeed(0, connection('late'))
  await new Promise(setImmediate)
  assert.equal(ran, false)
})

for (const [name, giveUp] of [
  ['the time limit', () => mock.timers.tick(OPEN_TIMEOUT_MS)],
  ['a blocked upgrade', (request: ReturnType<typeof scripted>['requests'][number]) => request.onblocked!()],
] as const) {
  test(`a connection that arrives after ${name} is closed once, not used, and changes no outcome`, async () => {
    const { requests, documents, succeed } = scripted()
    const read = outcome(documents.read('a'))
    giveUp(requests[0])
    const first = await read
    // The upgrade itself may still finish, so the store has to be created even then.
    const stores: string[] = []
    const late = connection('late', stores)
    requests[0].result = late
    requests[0].onupgradeneeded!()
    succeed(0, late)
    assert.deepEqual([stores, late.closed, late.onversionchange, late.onclose], [['documents'], 1, null, null])
    assert.deepEqual(HANDLERS.map((handler) => requests[0][handler]), [null, null, null, null])
    assert.equal(await read, first)
    assert.match(first, CLOSE_TABS)
  })
}

test('an error of the browser is reported at once; a newer database keeps its own message', async () => {
  for (const [name, code, words] of [['UnknownError', 'storage', /does not allow access/], ['VersionError', 'newer_version', /newer version of this app/]] as const) {
    const { documents, error, requests } = scripted()
    const read = documents.read('a')
    error(0, name)
    await assert.rejects(read, (cause: unknown) => refuses(code)(cause) && words.test((cause as Error).message))
    assert.deepEqual(HANDLERS.map((handler) => requests[0][handler]), [null, null, null, null])
  }
  const refused = indexedDbDocuments(() => { throw new Error('SecurityError') })
  await assert.rejects(refused.read('a'), says(/does not allow access/))
})

test('a connection without the store is closed and refused', async () => {
  const { documents, succeed } = scripted()
  const read = documents.read('a')
  const database = connection('empty', [])
  succeed(0, database)
  await assert.rejects(read, says(/does not allow access/))
  assert.equal(database.closed, 1)
})

test('only the first callback decides, whatever follows it', async () => {
  const later = [
    ['blocked', (s: ReturnType<typeof scripted>) => s.requests[0].onblocked?.()],
    ['time limit', () => mock.timers.tick(OPEN_TIMEOUT_MS)],
    ['error', (s: ReturnType<typeof scripted>) => { s.requests[0].error = { name: 'UnknownError' }; s.requests[0].onerror?.() }],
  ] as const
  const words = { blocked: /older version/, 'time limit': /in time/, error: /does not allow access/ }
  for (const [first, start] of later) {
    const s = scripted()
    const read = outcome(s.documents.read('a'))
    start(s)
    for (const [, follow] of later) follow(s)
    assert.match(await read, words[first], first)
  }
  // A success is not undone by anything either.
  const s = scripted()
  const read = outcome(s.documents.read('a'))
  const database = connection('good')
  s.succeed(0, database)
  for (const [, follow] of later) follow(s)
  assert.equal(await read, 'got good')
  assert.equal(database.closed, 0)
})

test('after the time limit a retry opens again, and the late connection of the first attempt does not disturb it', async () => {
  for (const lateFirst of [true, false]) {
    const { requests, documents, succeed } = scripted()
    const failed = outcome(documents.read('a'))
    mock.timers.tick(OPEN_TIMEOUT_MS)
    assert.match(await failed, /in time/)

    const retry = documents.read('a')
    assert.equal(requests.length, 2)
    const [late, good] = [connection('late'), connection('good')]
    for (const index of lateFirst ? [0, 1] : [1, 0]) succeed(index, index === 0 ? late : good)
    assert.equal(await retry, 'good')
    assert.equal(await documents.read('a'), 'good')
    assert.deepEqual([requests.length, late.closed, good.closed], [2, 1, 0])
  }
})

test('calls that wait for the same open fail together after one time limit, and a retry starts only one more', async () => {
  const { requests, documents, succeed } = scripted()
  const waiting = [1, 2, 3].map(() => outcome(documents.read('a')))
  mock.timers.tick(OPEN_TIMEOUT_MS)
  assert.equal(new Set(await Promise.all(waiting)).size, 1)
  const retries = [documents.read('a'), documents.read('a')]
  succeed(1, connection('good'))
  assert.deepEqual([await Promise.all(retries), requests.length], [['good', 'good'], 2])
})

test('the connection is let go when another tab upgrades the database, and opened again on the next call', async () => {
  const { requests, documents, succeed } = scripted()
  const read = documents.read('a')
  const database = connection('first')
  succeed(0, database)
  await read
  database.onversionchange!()
  assert.equal(database.closed, 1)
  const next = documents.read('a')
  succeed(1, connection('second'))
  assert.deepEqual([await next, requests.length], ['second', 2])
})
