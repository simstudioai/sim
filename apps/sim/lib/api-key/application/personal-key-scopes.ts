import {
  GENERAL_API_SCOPES,
  isGeneralApiScope,
  type PersonalApiKeyScope,
} from '@sim/db/personal-api-key-scopes'
import { getUserOrganization } from '@/lib/billing/organizations/membership'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import {
  capabilityDeniedBy,
  capabilityRefusal,
} from '@/lib/permission-groups/capability-assertions'
import { resolveSearchApiAccess } from '@/lib/permission-groups/resolve.server'

/**
 * The scopes `userId` may put on a new personal API key. The key form offers exactly these, and
 * creation refuses any other. Every request rechecks the same rules, so a key never outlives them.
 */
export async function listAvailablePersonalKeyScopes(
  userId: string
): Promise<PersonalApiKeyScope[]> {
  const general: PersonalApiKeyScope[] = [...GENERAL_API_SCOPES]
  const membership = await getUserOrganization(userId)
  if (!membership) return general
  const { organizationId } = membership
  const [{ config, granted }, searchAvailable] = await Promise.all([
    resolveSearchApiAccess(userId, organizationId),
    isKnowledgeMemberAccessAvailable({ organizationId }),
  ])
  // permission-group-enforced: api_keys.manage — a personal key belongs to no workspace, so the organization's default group decides
  const scopes = capabilityDeniedBy('api_keys.manage', config) ? [] : general
  if (!granted || !searchAvailable || capabilityDeniedBy('knowledge.use', config)) return scopes
  return capabilityDeniedBy('copilot.use', config)
    ? [...scopes, 'search:read']
    : [...scopes, 'search:read', 'assistant:use']
}

/** Why `userId` may not create a key with `scopes`, or null when they may. */
export async function personalKeyScopesRefusal(
  userId: string,
  scopes: readonly PersonalApiKeyScope[]
): Promise<string | null> {
  const available = await listAvailablePersonalKeyScopes(userId)
  const withheld = scopes.filter((scope) => !available.includes(scope))
  if (withheld.length === 0) return null
  return withheld.some(isGeneralApiScope)
    ? capabilityRefusal('api_keys.manage')
    : `You cannot create a key with ${withheld.join(' and ')}. Ask an organization admin for access.`
}
