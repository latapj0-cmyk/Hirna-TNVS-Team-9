// Read-only check against the real project: `npm run test:live` (loads .env). Creates no accounts.
import assert from 'node:assert/strict'
import { test } from 'node:test'

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY

test('public signup is disabled and password sign-in is available', async () => {
  assert.ok(url && key, 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are required')
  const response = await fetch(`${url.replace(/\/$/, '')}/auth/v1/settings`, { headers: { apikey: key } })
  assert.equal(response.status, 200)
  const settings = (await response.json()) as { disable_signup?: boolean; external?: { email?: boolean; anonymous_users?: boolean } }
  assert.equal(settings.disable_signup, true)
  assert.equal(settings.external?.anonymous_users, false)
  assert.equal(settings.external?.email, true)
})
