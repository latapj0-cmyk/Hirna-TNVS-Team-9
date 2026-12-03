import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AuthContext, type Auth } from './authContext.ts'
import { useBackend } from './backend/backendContext.ts'
import { deriveAuthState, type ProfileResult } from './authState.ts'
import { clearTimeoutNotice } from './timeoutNotice.ts'
import { clearIdleActivity } from './useIdleTimeout.ts'

export function AuthProvider({ children }: { children: ReactNode }) {
  const { auth } = useBackend()
  // undefined = session not restored yet
  const [userId, setUserId] = useState<string | null | undefined>(undefined)
  const [result, setResult] = useState<ProfileResult | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => auth.subscribe((id) => {
    setUserId(id)
    if (!id) setResult(null)
  }), [auth])

  useEffect(() => {
    if (!userId) return
    let active = true
    void auth.loadProfile(userId).then(({ profile, error }) => {
      if (active) setResult({ userId, profile, error })
    })
    return () => { active = false }
  }, [auth, userId, attempt])

  const signIn = useCallback(async (email: string, password: string) => {
    clearIdleActivity()
    const error = await auth.signIn(email, password)
    if (error) return error
    clearTimeoutNotice()
    return null
  }, [auth])

  const signOut = useCallback(async () => {
    // Drop protected state immediately, even if the network is unavailable.
    setUserId(null)
    setResult(null)
    clearIdleActivity()
    await auth.signOut()
  }, [auth])

  const retryProfile = useCallback(() => {
    setResult(null)
    setAttempt((value) => value + 1)
  }, [])

  const state = useMemo(() => deriveAuthState(userId, result), [userId, result])

  const value = useMemo<Auth>(() => ({ state, signIn, signOut, retryProfile }), [state, signIn, signOut, retryProfile])

  return <AuthContext value={value}>{children}</AuthContext>
}
