// Records which database the SQL tests ran against.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDatabase, USING_PG17 } from './support/db.ts'

test('SQL test database version', async (t) => {
  const db = await createDatabase()
  try {
    const { rows } = await db.query<{ server_version: string }>('show server_version')
    t.diagnostic(`${USING_PG17 ? 'embedded PostgreSQL' : 'PGlite'} ${rows[0].server_version}`)
    if (USING_PG17) assert.match(rows[0].server_version, /^17\./, 'the live project runs PostgreSQL 17')
  } finally {
    await db.close()
  }
})
