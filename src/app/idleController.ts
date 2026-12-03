export const IDLE_TIMEOUT_MS = 15 * 60 * 1000

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll'] as const
const WRITE_THROTTLE_MS = 1000

export type IdleStore = { read: () => number | null; write: (at: number) => void }

export type IdleOptions = {
  timeoutMs: number
  /** Receives user input events (window in the browser). */
  target: EventTarget
  /** Emits visibilitychange so a sleeping or throttled tab is rechecked on return. */
  visibility?: EventTarget
  /** Shared across tabs and reloads. */
  store: IdleStore
  onTimeout: () => void
}

/** Only real user input counts as activity; network, polling and Realtime traffic never reach this. */
export function startIdleController({ timeoutMs, target, visibility, store, onTimeout }: IdleOptions): () => void {
  let local = store.read() ?? Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const lastActivity = () => Math.max(local, store.read() ?? 0)

  function stop() {
    stopped = true
    clearTimeout(timer)
    for (const name of ACTIVITY_EVENTS) target.removeEventListener(name, onActivity, true)
    visibility?.removeEventListener('visibilitychange', check)
  }

  function expire() {
    stop()
    onTimeout()
  }

  function check() {
    if (stopped) return
    clearTimeout(timer)
    const remaining = timeoutMs - (Date.now() - lastActivity())
    if (remaining <= 0) expire()
    else timer = setTimeout(check, remaining)
  }

  function onActivity() {
    if (stopped) return
    const now = Date.now()
    const idle = now - lastActivity()
    // Input after the deadline (for example waking a laptop) must not revive the session.
    if (idle >= timeoutMs) expire()
    else if (idle >= WRITE_THROTTLE_MS) {
      local = now
      store.write(now)
    }
  }

  for (const name of ACTIVITY_EVENTS) target.addEventListener(name, onActivity, { capture: true, passive: true })
  visibility?.addEventListener('visibilitychange', check)
  if (store.read() === null) store.write(local)
  check()

  return stop
}
