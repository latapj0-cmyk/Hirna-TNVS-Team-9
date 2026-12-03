import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase/client.ts'
import { AuthContext, type Auth } from './authContext.ts'
import { deriveAuthState, type ProfileResult } from './authState.ts'
import { clearTimeoutNotice } from './timeoutNotice.ts'
import { clearIdleActivity } from './useIdleTimeout.ts'

export function AuthProvider({ children }: { children: ReactNode }) {
  // undefined = session not restored yet
  const [userId, setUserId] = useState<string | null | undefined>(undefined)
  const [result, setResult] = useState<ProfileResult | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    // Keep this callback synchronous: awaiting Supabase calls inside it can deadlock the auth lock.
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserId(session?.user.id ?? null)
      if (!session) setResult(null)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!userId) return
    let active = true
    void supabase.from('profiles').select('*').eq('id', userId).maybeSingle().then(({ data, error }) => {
      if (active) setResult({ userId, profile: data, error: error?.message ?? null })
    })
    return () => { active = false }
  }, [userId, attempt])

  const signIn = useCallback(async (email: string, password: string) => {
    clearIdleActivity()
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) return error.message
    clearTimeoutNotice()
    return null
  }, [])

  const signOut = useCallback(async () => {
    // Drop protected state immediately, even if the network is unavailable.
    setUserId(null)
    setResult(null)
    clearIdleActivity()
    // 'local' removes this device's session before contacting the server.
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    if (error) console.warn('Server sign-out failed:', error.message)
  }, [])

  const retryProfile = useCallback(() => {
    setResult(null)
    setAttempt((value) => value + 1)
  }, [])

  const state = useMemo(() => deriveAuthState(userId, result), [userId, result])

  const value = useMemo<Auth>(() => ({ state, signIn, signOut, retryProfile }), [state, signIn, signOut, retryProfile])

  return <AuthContext value={value}>{children}</AuthContext>
}
