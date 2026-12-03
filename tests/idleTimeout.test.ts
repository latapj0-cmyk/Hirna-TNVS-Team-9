import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { IDLE_TIMEOUT_MS, startIdleController } from '../src/app/idleController.ts'

const MINUTE = 60_000
const START = 1_000_000

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: START }))
afterEach(() => mock.timers.reset())

function setup(stored: number | null = null) {
  let value = stored
  const target = new EventTarget()
  const visibility = new EventTarget()
  const onTimeout = mock.fn()
  const stop = startIdleController({
    timeoutMs: IDLE_TIMEOUT_MS,
    target,
    visibility,
    store: { read: () => value, write: (at) => { value = at } },
    onTimeout,
  })
  return { target, visibility, onTimeout, stop, setStored: (at: number) => { value = at } }
}

test('expires once after 15 idle minutes', () => {
  const { onTimeout } = setup()
  mock.timers.tick(15 * MINUTE - 1)
  assert.equal(onTimeout.mock.callCount(), 0)
  mock.timers.tick(1)
  mock.timers.tick(30 * MINUTE)
  assert.equal(onTimeout.mock.callCount(), 1)
})

for (const name of ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll']) {
  test(`${name} resets the timer`, () => {
    const { target, onTimeout } = setup()
    mock.timers.tick(14 * MINUTE)
    target.dispatchEvent(new Event(name))
    mock.timers.tick(14 * MINUTE)
    assert.equal(onTimeout.mock.callCount(), 0)
    mock.timers.tick(MINUTE)
    assert.equal(onTimeout.mock.callCount(), 1)
  })
}

test('background events do not reset the timer', () => {
  const { target, onTimeout } = setup()
  mock.timers.tick(14 * MINUTE)
  target.dispatchEvent(new Event('message'))
  target.dispatchEvent(new Event('online'))
  mock.timers.tick(MINUTE)
  assert.equal(onTimeout.mock.callCount(), 1)
})

test('activity in another tab keeps the session alive', () => {
  const { onTimeout, setStored } = setup()
  mock.timers.tick(10 * MINUTE)
  setStored(Date.now())
  mock.timers.tick(10 * MINUTE)
  assert.equal(onTimeout.mock.callCount(), 0)
})

test('a stale stored session expires immediately', () => {
  const { onTimeout } = setup(START - IDLE_TIMEOUT_MS)
  assert.equal(onTimeout.mock.callCount(), 1)
})

test('input after sleeping past the deadline expires instead of reviving', () => {
  const { target, onTimeout } = setup()
  mock.timers.setTime(START + IDLE_TIMEOUT_MS + MINUTE) // clock moves, timers do not fire
  target.dispatchEvent(new Event('keydown'))
  assert.equal(onTimeout.mock.callCount(), 1)
})

test('returning to a hidden tab past the deadline expires', () => {
  const { visibility, onTimeout } = setup()
  mock.timers.setTime(START + IDLE_TIMEOUT_MS)
  visibility.dispatchEvent(new Event('visibilitychange'))
  assert.equal(onTimeout.mock.callCount(), 1)
})

test('cleanup removes the timer and listeners', () => {
  const { target, visibility, onTimeout, stop } = setup()
  stop()
  mock.timers.tick(30 * MINUTE)
  target.dispatchEvent(new Event('keydown'))
  visibility.dispatchEvent(new Event('visibilitychange'))
  assert.equal(onTimeout.mock.callCount(), 0)
})
