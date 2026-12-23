import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { type ApiKeyAccess, resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { db } from '@sim/db'
import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import { apiKey, user } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { listAvailablePersonalKeyScopes } from '@/lib/api-key/application/personal-key-scopes'
import { getApiKeyDisplayFormat } from '@/lib/api-key/auth'
import { readPersonalKeyScopes } from '@/lib/api-key/principal'
import { memberOrganizationMetadata } from '@/lib/auth/member-organization-metadata'
import { assertOperationCapability, type OperationUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { captureServerEvent } from '@/lib/posthog/server'
import type { UserAccountOperation } from '@/lib/users/application/operations'
import { authorizeAccountPreferences } from '@/lib/users/application/preferences-authorization'
import { personalKeysUsableInAnyWorkspace } from '@/lib/workspaces/application/personal-key-workspaces'

function definePersonalKeyOperation<const Id extends string>(id: Id) {
  const operation = {
    id,
    capability: 'none',
    principalKinds: Object.freeze(['session', 'delegated', 'organization_delegated'] as const),
    delegationAudience: 'sim:settings',
  } satisfies UserAccountOperation
  assertOperationCapability(operation)
  return Object.freeze(operation)
}

export const personalApiKeyOperations = {
  // permission-group-exempt: a person must be able to see their own credentials, whatever their group withholds; creating one is checked where it is created
  list: definePersonalKeyOperation('api_keys.personal.list'),
  // permission-group-exempt: a person must retain the ability to revoke their own credentials
  revoke: definePersonalKeyOperation('api_keys.personal.revoke'),
} as const

interface PersonalApiKeyMetadata {
  id: string
  name: string
  access: ApiKeyAccess
  scopes: PersonalApiKeyScope[] | null
  createdAt: Date
  lastUsed: Date | null
  expiresAt: Date | null
  displayKey: string
}

/** Lists metadata for the actual account subject, without exposing persisted key material. */
export const listPersonalApiKeys: OperationUseCase<
  typeof personalApiKeyOperations.list,
  Record<string, never>,
  {
    keys: PersonalApiKeyMetadata[]
    availableScopes: PersonalApiKeyScope[]
    generalApiUsable: boolean
  }
> = {
  operation: personalApiKeyOperations.list,
  async execute({ principal }) {
    const userId = await authorizeAccountPreferences(principal, personalApiKeyOperations.list)
    const [availableScopes, generalApiUsable, keys] = await Promise.all([
      listAvailablePersonalKeyScopes(userId),
      personalKeysUsableInAnyWorkspace(userId),
      db
        .select({
          id: apiKey.id,
          name: apiKey.name,
          access: apiKey.access,
          scopes: apiKey.scopes,
          key: apiKey.key,
          createdAt: apiKey.createdAt,
          lastUsed: apiKey.lastUsed,
          expiresAt: apiKey.expiresAt,
        })
        .from(apiKey)
        .where(and(eq(apiKey.userId, userId), eq(apiKey.type, 'personal')))
        .orderBy(apiKey.createdAt),
    ])
    return {
      availableScopes,
      generalApiUsable,
      keys: await Promise.all(
        keys.map(async ({ key, scopes, ...metadata }) => ({
          ...metadata,
          scopes: scopes && readPersonalKeyScopes({ access: metadata.access, scopes }),
          displayKey: await getApiKeyDisplayFormat(key),
        }))
      ),
    }
  },
}

/** Revokes only the account subject's personal key; workspace and foreign keys are concealed. */
export const revokePersonalApiKey: OperationUseCase<
  typeof personalApiKeyOperations.revoke,
  { keyId: string },
  { success: true }
> = {
  operation: personalApiKeyOperations.revoke,
  async execute({ principal, input, request }) {
    const userId = await authorizeAccountPreferences(principal, personalApiKeyOperations.revoke)
    const [actor] = await db
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
    const [deleted] = await db
      .delete(apiKey)
      .where(
        and(eq(apiKey.id, input.keyId), eq(apiKey.userId, userId), eq(apiKey.type, 'personal'))
      )
      .returning({ id: apiKey.id, name: apiKey.name })
    if (!deleted) throw new OrchestrationError('not_found', 'API key not found')
    const organization = await memberOrganizationMetadata(userId)
    const attribution = resolvePrincipalAuditAttribution(principal)
    recordAudit({
      workspaceId: null,
      actorId: attribution.actorId,
      actorName: attribution.actorId ? actor?.name : attribution.actorName,
      actorEmail: attribution.actorId ? actor?.email : undefined,
      action: AuditAction.PERSONAL_API_KEY_REVOKED,
      resourceType: AuditResourceType.API_KEY,
      resourceId: deleted.id,
      resourceName: deleted.name,
      description: `Revoked personal API key: ${deleted.name}`,
      metadata: {
        operation: personalApiKeyOperations.revoke.id,
        actor: attribution.actor,
        ...organization,
      },
      request,
    })
    captureServerEvent(userId, 'api_key_revoked', { key_name: deleted.name, scope: 'personal' })
    return { success: true }
  },
}
