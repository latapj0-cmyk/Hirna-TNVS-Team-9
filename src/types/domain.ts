import type { Database } from './database.ts'

export type Tables<Name extends keyof Database['public']['Tables']> = Database['public']['Tables'][Name]['Row']
export type Profile = Tables<'profiles'>
