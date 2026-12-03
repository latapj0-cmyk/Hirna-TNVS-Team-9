import type { Profile } from '../types/domain.ts'

export type AuthState =
  | { status: 'loading' }
  | { status: 'anonymous' }
  | { status: 'ready'; profile: Profile }
  | { status: 'blocked' }
  | { status: 'error'; message: string }

export type ProfileResult = { userId: string; profile: Profile | null; error: string | null }

/** `userId` is undefined until the stored session has been restored, and null when signed out. */
export function deriveAuthState(userId: string | null | undefined, result: ProfileResult | null): AuthState {
  if (userId === undefined) return { status: 'loading' }
  if (userId === null) return { status: 'anonymous' }
  if (result?.userId !== userId) return { status: 'loading' }
  if (result.error) return { status: 'error', message: result.error }
  if (!result.profile?.is_active) return { status: 'blocked' }
  return { status: 'ready', profile: result.profile }
}
