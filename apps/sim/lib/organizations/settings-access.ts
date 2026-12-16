import { cache } from 'react'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import type { OrganizationRole } from '@/lib/api/contracts/primitives'
import { getOrganizationMemberRole } from '@/lib/organizations/membership-read'
import {
  type OrganizationSettingsSection,
  organizationMemberSectionAccess,
} from '@/lib/settings/section-availability'

interface OrganizationSettingsAccess {
  isAdmin: boolean
  isMember: boolean
  role: OrganizationRole | null
}

/**
 * Resolves settings authority from membership in the organization named by the
 * route. Session active-organization state is intentionally not consulted.
 */
async function resolveOrganizationSettingsAccess(
  organizationId: string,
  userId: string
): Promise<OrganizationSettingsAccess> {
  const role = await getOrganizationMemberRole(organizationId, userId)
  return {
    role,
    isMember: role !== null,
    isAdmin: isOrgAdminRole(role),
  }
}

/**
 * Request-memoized organization authority for nested Server Components.
 * Non-React callers execute the resolver normally without cross-request state.
 */
export const getOrganizationSettingsAccess = cache(resolveOrganizationSettingsAccess)

/**
 * Checks whether a route-derived organization member may open a section.
 */
export async function canOpenOrganizationSettingsSection(
  organizationId: string,
  userId: string,
  section: OrganizationSettingsSection
): Promise<boolean> {
  const access = await getOrganizationSettingsAccess(organizationId, userId)
  return (
    access.isMember && organizationMemberSectionAccess(section, access.isAdmin) !== 'unavailable'
  )
}
