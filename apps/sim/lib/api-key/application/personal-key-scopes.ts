import {
  GENERAL_API_SCOPES,
  generalApiScope,
  isGeneralApiScope,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import { getUserOrganization } from '@/lib/billing/organizations/membership'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import {
  capabilityDeniedBy,
  capabilityRefusal,
  isCapabilityRefused,
} from '@/lib/permission-groups/capability-assertions'
import { withNamedAttempt } from '@/lib/permission-groups/exemption-audit'
import {
  noteSearchApiExemption,
  type PermissionAccess,
} from '@/lib/permission-groups/exemption-use.server'
import { resolvePersonalKeyAccess } from '@/lib/permission-groups/resolve.server'

/**
 * The scopes `userId` may put on a new personal API key. The key form offers exactly these, and
 * creation refuses any other, in settings and through `sim login` alike. Every request rechecks the
 * same rules, so a key never outlives them.
 */
export async function listAvailablePersonalKeyScopes(
  userId: string
): Promise<PersonalApiKeyScope[]> {
  return (await resolvePersonalKeyScopes(userId)).scopes
}

/** The scopes of {@link listAvailablePersonalKeyScopes}, and the access that decided them, if any. */
async function resolvePersonalKeyScopes(
  userId: string
): Promise<{ scopes: PersonalApiKeyScope[]; access: PermissionAccess | null }> {
  const general: PersonalApiKeyScope[] = [...GENERAL_API_SCOPES]
  const membership = await getUserOrganization(userId)
  if (!membership) return { scopes: general, access: null }
  const { organizationId } = membership
  const access = await resolvePersonalKeyAccess(userId, organizationId)
  const { config, searchApiGranted, generalScopesGranted } = access
  // permission-group-enforced: api_keys.manage — a personal key belongs to no workspace, so the default group and grants that apply everywhere decide it ({@link resolvePersonalKeyAccess})
  const scopes = generalScopesGranted ? general : []
  if (
    searchApiGranted &&
    !capabilityDeniedBy('knowledge.use', config) &&
    (await isKnowledgeMemberAccessAvailable({ organizationId }))
  ) {
    scopes.push('search:read')
    if (!capabilityDeniedBy('copilot.use', config)) scopes.push('assistant:use')
  }
  return { scopes, access }
}

/**
 * Why `userId` may not create a key with `scopes`, or null when they may. What only an exemption
 * lets the key do is recorded as `attempt`.
 */
export async function personalKeyScopesRefusal(
  userId: string,
  scopes: readonly PersonalApiKeyScope[],
  attempt: string
): Promise<string | null> {
  const { scopes: available, access } = await resolvePersonalKeyScopes(userId)
  const withheld = scopes.filter((scope) => !available.includes(scope))
  if (withheld.length === 0) {
    if (access) withNamedAttempt(attempt, () => noteExemptScopes(access, scopes))
    return null
  }
  return withheld.some(isGeneralApiScope)
    ? capabilityRefusal('api_keys.manage')
    : `You cannot create a key with ${withheld.join(' and ')}. Ask an organization admin for access.`
}

/** Notes what the person's group would withhold from a key with `scopes`, were they not exempt. */
function noteExemptScopes(access: PermissionAccess, scopes: readonly PersonalApiKeyScope[]): void {
  if (scopes.some(isGeneralApiScope)) isCapabilityRefused('api_keys.manage', access)
  if (scopes.every(isGeneralApiScope)) return
  if (access.lifted) noteSearchApiExemption(access.lifted)
  isCapabilityRefused('knowledge.use', access)
  if (scopes.includes('assistant:use')) isCapabilityRefused('copilot.use', access)
}

/** {@link personalKeyScopesRefusal} for the General API key `sim login` mints with `access`. */
export function generalPersonalKeyRefusal(
  userId: string,
  access: 'read' | 'write',
  attempt: string
): Promise<string | null> {
  return personalKeyScopesRefusal(userId, [generalApiScope(access)], attempt)
}
