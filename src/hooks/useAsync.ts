import { useCallback, useEffect, useEffectEvent, useState } from 'react'

type State<Value> = { request: string; key: string; data: Value | undefined; error: string | null }

/**
 * Runs `load` whenever `key` or `refreshToken` changes. Data is kept while refreshing the same key
 * and hidden when the key changes. `key` must identify everything `load` depends on.
 */
export function useAsync<Value>(key: string, load: () => Promise<Value>, refreshToken = 0) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State<Value> | null>(null)
  const request = `${key}|${refreshToken}|${attempt}`
  const run = useEffectEvent(load)

  useEffect(() => {
    let active = true
    run().then(
      (data) => { if (active) setState({ request, key, data, error: null }) },
      (cause: unknown) => {
        if (!active) return
        const error = cause instanceof Error && cause.message ? cause.message : 'Request failed'
        setState({ request, key, data: undefined, error })
      },
    )
    return () => { active = false }
  }, [request, key])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const loading = state?.request !== request
  return {
    data: state?.key === key ? state.data : undefined,
    error: loading ? null : state.error,
    loading,
    reload,
  }
}
