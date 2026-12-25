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
} from '@/lib/permission-groups/capability-assertions'
import type { PersonSubject } from '@/lib/permission-groups/governed-subject'
import { resolvePersonalKeyAccess } from '@/lib/permission-groups/resolve.server'

/**
 * The scopes `subject` may put on a new personal API key. The key form offers exactly these, and
 * creation refuses any other, in settings and through `sim login` alike. Every request rechecks the
 * same rules, so a key never outlives them.
 */
export async function listAvailablePersonalKeyScopes(
  subject: PersonSubject
): Promise<PersonalApiKeyScope[]> {
  const general: PersonalApiKeyScope[] = [...GENERAL_API_SCOPES]
  const membership = await getUserOrganization(subject.userId)
  if (!membership) return general
  const { organizationId } = membership
  const { config, searchApiGranted, generalScopesGranted } = await resolvePersonalKeyAccess(
    subject,
    organizationId
  )
  // permission-group-enforced: api_keys.manage — a personal key belongs to no workspace, so the default group and grants that apply everywhere decide it ({@link resolvePersonalKeyAccess})
  const scopes = generalScopesGranted ? general : []
  if (
    !searchApiGranted ||
    capabilityDeniedBy('knowledge.use', config) ||
    !(await isKnowledgeMemberAccessAvailable({ organizationId }))
  ) {
    return scopes
  }
  return capabilityDeniedBy('copilot.use', config)
    ? [...scopes, 'search:read']
    : [...scopes, 'search:read', 'assistant:use']
}

/** Why `subject` may not create a key with `scopes`, or null when they may. */
export async function personalKeyScopesRefusal(
  subject: PersonSubject,
  scopes: readonly PersonalApiKeyScope[]
): Promise<string | null> {
  const available = await listAvailablePersonalKeyScopes(subject)
  const withheld = scopes.filter((scope) => !available.includes(scope))
  if (withheld.length === 0) return null
  return withheld.some(isGeneralApiScope)
    ? capabilityRefusal('api_keys.manage')
    : `You cannot create a key with ${withheld.join(' and ')}. Ask an organization admin for access.`
}

/** {@link personalKeyScopesRefusal} for the General API key `sim login` mints with `access`. */
export function generalPersonalKeyRefusal(
  subject: PersonSubject,
  access: 'read' | 'write'
): Promise<string | null> {
  return personalKeyScopesRefusal(subject, [generalApiScope(access)])
}
