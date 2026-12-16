import { db } from '@sim/db'
import { isGeneralApiScope, type PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import { apiKey } from '@sim/db/schema'
import { and, eq, notLike } from 'drizzle-orm'
import { DELEGATION_KEY_NAME_PREFIX } from '@/lib/api-key/reserved-names'
import { getUserOrganization } from '@/lib/billing/organizations/membership'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import {
  capabilityDeniedBy,
  capabilityRefusal,
} from '@/lib/permission-groups/capability-assertions'
import {
  getUserPermissionConfigForOrganization,
  isSearchApiGranted,
} from '@/lib/permission-groups/resolve.server'

/**
 * The scopes `userId` may put on a new personal API key: the General API unless their organization's
 * default group withholds API keys, and Search and the Assistant where their organization has Search,
 * has granted them the Search API, and allows each module. The key form offers exactly these, and
 * creation refuses any other. Every request rechecks the same rules, so a key never outlives them.
 */
export async function listAvailablePersonalKeyScopes(
  userId: string
): Promise<PersonalApiKeyScope[]> {
  const general: PersonalApiKeyScope[] = ['api:read', 'api:write']
  const membership = await getUserOrganization(userId)
  if (!membership) return general
  const { organizationId } = membership
  const [config, granted, searchAvailable] = await Promise.all([
    getUserPermissionConfigForOrganization(organizationId),
    isSearchApiGranted(userId, organizationId),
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

/**
 * Whether a person whose group withholds API keys still has personal keys to manage: the
 * organization granted them the Search API, so they may create one, or they hold one already, which
 * they can always see and delete.
 */
export async function managesOwnPersonalKeys(
  userId: string,
  organizationId: string
): Promise<boolean> {
  if (await isSearchApiGranted(userId, organizationId)) return true
  const [held] = await db
    .select({ id: apiKey.id })
    .from(apiKey)
    .where(
      and(
        eq(apiKey.userId, userId),
        eq(apiKey.type, 'personal'),
        notLike(apiKey.name, `${DELEGATION_KEY_NAME_PREFIX}%`)
      )
    )
    .limit(1)
  return Boolean(held)
}
