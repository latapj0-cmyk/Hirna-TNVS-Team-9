import { useEffect, useEffectEvent } from 'react'
import { IDLE_TIMEOUT_MS, startIdleController } from './idleController.ts'

const KEY = 'hirna.lastActivityAt'

export const clearIdleActivity = (): void => localStorage.removeItem(KEY)

const store = {
  read: () => {
    const value = Number(localStorage.getItem(KEY))
    return value > 0 ? value : null
  },
  write: (at: number) => {
    // Full or blocked storage must not throw out of input handlers. The controller keeps its own copy,
    // so this tab still times out; only sharing the activity time with other tabs is lost.
    try { localStorage.setItem(KEY, String(at)) } catch { /* ignored, see above */ }
  },
}

/** Mount only inside the authenticated shell. */
export function useIdleTimeout(onTimeout: () => void): void {
  const handleTimeout = useEffectEvent(onTimeout)

  useEffect(
    () => startIdleController({
      timeoutMs: IDLE_TIMEOUT_MS,
      target: window,
      visibility: document,
      store,
      onTimeout: () => handleTimeout(),
    }),
    [],
  )
}
