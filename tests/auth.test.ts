import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deriveAuthState } from '../src/app/authState.ts'
import type { Profile } from '../src/types/domain.ts'

const profile: Profile = {
  id: 'u1', full_name: 'Test', email: 't@example.com', role: 'operational_dispatcher', is_active: true,
  created_at: '', updated_at: '',
}

test('only an active profile belonging to the session user is ready', () => {
  const status = (...args: Parameters<typeof deriveAuthState>) => deriveAuthState(...args).status
  assert.equal(status(undefined, null), 'loading')
  assert.equal(status(null, { userId: 'u1', profile, error: null }), 'anonymous')
  assert.equal(status('u1', null), 'loading')
  assert.equal(status('u2', { userId: 'u1', profile, error: null }), 'loading')
  assert.equal(status('u1', { userId: 'u1', profile: null, error: 'boom' }), 'error')
  assert.equal(status('u1', { userId: 'u1', profile: null, error: null }), 'blocked')
  assert.equal(status('u1', { userId: 'u1', profile: { ...profile, is_active: false }, error: null }), 'blocked')
  assert.equal(status('u1', { userId: 'u1', profile, error: null }), 'ready')
})

test('browser code has no registration, passwordless, admin API or service key', () => {
  const root = new URL('../src/', import.meta.url)
  const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file))
  assert.ok(sources.length > 10)
  const forbidden = /\.signUp\b|signInWithOtp|verifyOtp|inviteUserByEmail|auth\.admin|SERVICE_ROLE|sb_secret_/
  for (const file of sources) {
    const text = readFileSync(new URL(file.replaceAll('\\', '/'), root), 'utf8')
    assert.doesNotMatch(text, forbidden, file)
  }
})
