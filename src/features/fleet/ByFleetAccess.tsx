import type { ReactNode } from 'react'
import { useProfile } from '../../app/authContext.ts'
import { can } from '../../lib/permissions/permissions.ts'

/** Roles with fleet access get the operational screen; the others who reach Fleet get the limited one. */
export function ByFleetAccess({ operational, service }: { operational: ReactNode; service: ReactNode }) {
  return can(useProfile().role, 'fleet.read') ? operational : service
}
