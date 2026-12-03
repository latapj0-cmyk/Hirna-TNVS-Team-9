import { createContext, use } from 'react'
import type { Profile } from '../types/domain.ts'
import type { AuthState } from './authState.ts'

export type Auth = {
  state: AuthState
  /** Resolves to an error message, or null on success. */
  signIn: (email: string, password: string) => Promise<string | null>
  signOut: () => Promise<void>
  retryProfile: () => void
}

export const AuthContext = createContext<Auth | null>(null)

export function useAuth(): Auth {
  const auth = use(AuthContext)
  if (!auth) throw new Error('useAuth must be used inside AuthProvider')
  return auth
}

export function useProfile(): Profile {
  const { state } = useAuth()
  if (state.status !== 'ready') throw new Error('useProfile requires an authenticated route')
  return state.profile
}
