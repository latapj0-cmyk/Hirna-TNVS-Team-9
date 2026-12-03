// One database interface for the SQL tests: PGlite by default, or a real local PostgreSQL 17
// (embedded-postgres, one new database per call) when TEST_DB=pg17. Neither is the hosted project.
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'

export type TestDb = {
  exec: (sql: string) => Promise<void>
  query: <Row>(sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>
  close: () => Promise<void>
}

export const USING_PG17 = process.env.TEST_DB === 'pg17'

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer()
  probe.on('error', reject)
  probe.listen(0, () => {
    const address = probe.address()
    probe.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no port'))))
  })
})

let cluster: Promise<EmbeddedPostgres> | null = null
let directory = ''
let databases = 0
const open = new Set<pg.Client>()

async function startCluster() {
  pg.types.setTypeParser(pg.types.builtins.INT8, Number) // match PGlite for count(*)
  directory = mkdtempSync(join(tmpdir(), 'hirna-pg-'))
  const server = new EmbeddedPostgres({
    databaseDir: join(directory, 'data'), user: 'postgres', password: 'x', port: await freePort(), persistent: false,
    onLog: () => {}, onError: () => {},
  })
  await server.initialise()
  await server.start()
  const admin = server.getPgClient()
  await admin.connect()
  // Roles belong to the whole cluster, so they are created once and stripped from the per-database stubs.
  await admin.query('create role anon; create role authenticated; create role service_role bypassrls;')
  await admin.end()
  return server
}

if (USING_PG17) {
  after(async () => {
    if (!cluster) return
    const server = await cluster
    await Promise.all([...open].map((client) => client.end()))
    open.clear()
    await server.stop()
    rmSync(directory, { recursive: true, force: true })
  })
}

async function createPg17(): Promise<TestDb> {
  cluster ??= startCluster()
  const server = await cluster
  const name = `test_${++databases}`
  const admin = server.getPgClient()
  await admin.connect()
  await admin.query(`create database ${name}`)
  await admin.end()
  const client = server.getPgClient(name)
  await client.connect()
  open.add(client)
  const run = (sql: string, params?: unknown[]) => client.query(sql.replace(/create role \w+( bypassrls)?;/g, ''), params)
  return {
    exec: async (sql) => { await run(sql) },
    query: async <Row>(sql: string, params?: unknown[]) => {
      const result: unknown = await run(sql, params)
      const last = (Array.isArray(result) ? result.at(-1) : result) as { rows: Row[] }
      return { rows: last.rows }
    },
    close: async () => {
      if (open.delete(client)) await client.end()
    },
  }
}

export async function createDatabase(): Promise<TestDb> {
  if (USING_PG17) return createPg17()
  const db = new PGlite({ extensions: { pgcrypto } })
  return {
    exec: async (sql) => { await db.exec(sql) },
    query: <Row>(sql: string, params?: unknown[]) => db.query<Row>(sql, params),
    close: () => db.close(),
  }
}
