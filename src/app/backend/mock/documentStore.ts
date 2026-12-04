// Named text documents in IndexedDB. This is the only place demo records are kept: there is no fallback to
// localStorage, which cannot be read and written safely from two tabs. A read-write transaction is
// exclusive across every tab of the browser profile, and is saved completely or not at all.
import { RecordsError } from '../../../lib/records.ts'

const DATABASE = 'hirna.demo'
/**
 * Raised together with a records version that older builds must not touch. The browser refuses a database to any
 * build that asks for a lower version, so such a build can neither read, change nor reset the newer records.
 */
const DATABASE_VERSION = 3
const STORE = 'documents'
/**
 * How long opening may take. It normally takes milliseconds. Only another tab that was suspended or is busy, and so
 * neither lets go of an older version nor reports that it will not, can hold it up for good.
 */
export const OPEN_TIMEOUT_MS = 10_000

/** What one transaction saves. Leave `save` out to change nothing. */
export type Change<Result> = {
  result: Result
  save?: string
  /** Added under a new key. An existing key is never replaced: the whole transaction fails instead. */
  backup?: { key: string; text: string }
}

export type DocumentStore = {
  read: (key: string) => Promise<string | null>
  /**
   * Runs `work` on the stored text inside one read-write transaction and resolves after the commit. If `work`
   * throws or anything cannot be saved, nothing is. `work` must be synchronous: a transaction ends as soon as
   * the code waits for something else.
   */
  transact: <Result>(key: string, work: (current: string | null, keys: readonly string[]) => Change<Result>) => Promise<Result>
}

const unavailable = () => new RecordsError('storage',
  'This browser does not allow access to its database (IndexedDB), so demo records cannot be opened. Nothing is saved anywhere else instead.')
const newerDatabase = () => new RecordsError('newer_version',
  'The saved demo data comes from a newer version of this app. Update the app to open it. It cannot be changed or reset here.')
const olderTab = () => new RecordsError('storage',
  'Another Hirna tab uses an older version of this app and holds the database open. Close or reload older Hirna tabs, then try again. Nothing was changed.')
const tooSlow = () => new RecordsError('storage',
  'The database did not open in time. Another Hirna tab may be holding it open. Close or reload older Hirna tabs, then try again. Nothing was changed.')
const notSaved = () => new RecordsError('storage', 'The change was not saved: browser storage is full or blocked.')

/**
 * Ends once, with a connection or an error. The browser cannot be told to give up a request, so one that was reported
 * as failed may still succeed later. Its handlers stay until then: the store must exist after an upgrade, and a
 * connection that nobody waits for has to be closed, or it would hold up other tabs itself.
 */
function open(factory: () => IDBFactory, onLost: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest
    try { request = factory().open(DATABASE, DATABASE_VERSION) } catch { return reject(unavailable()) }
    let waiting = true
    /** True for the first outcome only. */
    const finish = () => {
      const first = waiting
      waiting = false
      clearTimeout(timer)
      return first
    }
    const fail = (error: RecordsError) => { if (finish()) reject(error) }
    /** The request is over, so nothing more can come of it. */
    const release = () => { request.onupgradeneeded = request.onblocked = request.onerror = request.onsuccess = null }
    const timer = setTimeout(() => fail(tooSlow()), OPEN_TIMEOUT_MS)

    // From an older version nothing is converted here: the documents stay, and storage.ts upgrades them.
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onblocked = () => fail(olderTab())
    request.onerror = () => {
      release()
      fail(request.error?.name === 'VersionError' ? newerDatabase() : unavailable())
    }
    request.onsuccess = () => {
      release()
      const database = request.result
      if (!waiting) return database.close() // too late: the failure was already reported
      if (!database.objectStoreNames.contains(STORE)) {
        database.close()
        return fail(unavailable())
      }
      finish()
      // Another tab is deleting or upgrading the database, or the browser closed it: open again next time.
      database.onversionchange = () => { database.close(); onLost() }
      database.onclose = onLost
      resolve(database)
    }
  })
}

const text = (value: unknown): string | null => (value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value))

/** `factory` is called on first use, because reading `window.indexedDB` can itself be refused. */
export function indexedDbDocuments(factory: () => IDBFactory = () => window.indexedDB): DocumentStore {
  let connection: Promise<IDBDatabase> | null = null
  const database = () => {
    connection ??= open(factory, () => { connection = null }).catch((error: unknown) => {
      connection = null // a later call tries again
      throw error
    })
    return connection
  }
  const begin = (db: IDBDatabase, mode: IDBTransactionMode) => {
    // `strict`: the commit is reported once the data is on disk, not merely handed to the system.
    try { return db.transaction(STORE, mode, { durability: 'strict' }) } catch { connection = null; throw unavailable() }
  }

  return {
    async read(key) {
      const transaction = begin(await database(), 'readonly')
      return new Promise((resolve, reject) => {
        const request = transaction.objectStore(STORE).get(key)
        request.onsuccess = () => resolve(text(request.result))
        transaction.onabort = () => reject(unavailable())
      })
    },
    async transact<Result>(key: string, work: (current: string | null, keys: readonly string[]) => Change<Result>) {
      const transaction = begin(await database(), 'readwrite')
      const store = transaction.objectStore(STORE)
      return new Promise<Result>((resolve, reject) => {
        // Set only once `work` has run, so a commit without it can never count as a success.
        let outcome: { result: Result } | null = null
        let failure: unknown = null
        const keys = store.getAllKeys()
        const current = store.get(key)
        // Requests finish in order, so the keys are there too.
        current.onsuccess = () => {
          try {
            const change = work(text(current.result), keys.result.map(String))
            if (change.backup) store.add(change.backup.text, change.backup.key)
            if (change.save !== undefined) store.put(change.save, key)
            outcome = { result: change.result }
          } catch (error) {
            failure = error
            transaction.abort()
          }
        }
        transaction.oncomplete = () => (outcome ? resolve(outcome.result) : reject(notSaved()))
        transaction.onabort = () => reject(failure ?? notSaved())
      })
    },
  }
}
