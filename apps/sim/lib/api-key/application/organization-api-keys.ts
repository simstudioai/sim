import { AuditAction, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import { organizationApiKey } from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, desc, eq } from 'drizzle-orm'
import {
  type OrganizationApiKey,
  parseOrganizationApiKeyScopes,
} from '@/lib/api/contracts/api-keys'
import { organizationApiKeyOperations } from '@/lib/api-key/application/operations'
import { formatApiKeyForDisplay } from '@/lib/api-key/auth'
import { generateOrganizationApiKey, hashApiKey } from '@/lib/api-key/crypto'
import { resolveApiKeyExpiry } from '@/lib/api-key/orchestration'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'

type OrganizationApiKeyRow = typeof organizationApiKey.$inferSelect

function presentOrganizationApiKey(row: OrganizationApiKeyRow): OrganizationApiKey {
  return {
    id: row.id,
    name: row.name,
    displayKey: row.displayKey,
    scopes: parseOrganizationApiKeyScopes(row.scopes),
    lastUsed: row.lastUsed?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdBy: row.createdBy,
  }
}

export const listOrganizationApiKeys = defineAuthorizedOrganizationUseCase({
  operation: organizationApiKeyOperations.list,
  async execute({ input }: { input: { organizationId: string } }) {
    const rows = await db
      .select()
      .from(organizationApiKey)
      .where(eq(organizationApiKey.organizationId, input.organizationId))
      .orderBy(desc(organizationApiKey.createdAt))
    return rows.map(presentOrganizationApiKey)
  },
})

interface CreateOrganizationApiKeyInput {
  organizationId: string
  name: string
  scopes: OrganizationApiKeyScope[]
  expiresAt?: string | null
}

export const createOrganizationApiKey = defineAuthorizedOrganizationUseCase({
  operation: organizationApiKeyOperations.create,
  async authorizeResource({ input }: { input: CreateOrganizationApiKeyInput }) {
    if (
      !(await isOrganizationFeatureEntitled(input.organizationId, true, db, { onError: 'throw' }))
    ) {
      throw new ForbiddenOperationError(
        'ENTERPRISE_PLAN_REQUIRED',
        'Organization API keys are available on the Enterprise plan'
      )
    }
  },
  async execute({ principal, input }) {
    const expiry = resolveApiKeyExpiry(input.expiresAt)
    if (!expiry.ok) throw new OrchestrationError('validation', expiry.error)

    const key = generateOrganizationApiKey()
    const now = new Date()
    const row: OrganizationApiKeyRow = {
      id: generateId(),
      organizationId: input.organizationId,
      name: input.name,
      keyHash: hashApiKey(key),
      displayKey: formatApiKeyForDisplay(key),
      scopes: input.scopes,
      createdBy: requirePrincipalSubjectUserId(principal),
      lastUsed: null,
      expiresAt: expiry.expiresAt,
      createdAt: now,
      updatedAt: now,
    }
    try {
      await db.insert(organizationApiKey).values(row)
    } catch (error) {
      if (getPostgresErrorCode(error) === '23505') {
        throw new OrchestrationError(
          'conflict',
          `An API key named "${input.name}" already exists in this organization`
        )
      }
      throw error
    }
    return { ...presentOrganizationApiKey(row), key }
  },
  projectAudit: ({ result }) => ({
    workspaceId: null,
    action: AuditAction.ORGANIZATION_API_KEY_CREATED,
    resourceType: AuditResourceType.API_KEY,
    resourceId: result.id,
    resourceName: result.name,
    description: `Created organization API key "${result.name}"`,
    metadata: { scopes: result.scopes, expiresAt: result.expiresAt },
  }),
})

export const revokeOrganizationApiKey = defineAuthorizedOrganizationUseCase({
  operation: organizationApiKeyOperations.revoke,
  async execute({ input }: { input: { organizationId: string; keyId: string } }) {
    const [revoked] = await db
      .delete(organizationApiKey)
      .where(
        and(
          eq(organizationApiKey.id, input.keyId),
          eq(organizationApiKey.organizationId, input.organizationId)
        )
      )
      .returning({ id: organizationApiKey.id, name: organizationApiKey.name })
    if (!revoked) throw new OrchestrationError('not_found', 'API key not found')
    return revoked
  },
  projectAudit: ({ result }) => ({
    workspaceId: null,
    action: AuditAction.ORGANIZATION_API_KEY_REVOKED,
    resourceType: AuditResourceType.API_KEY,
    resourceId: result.id,
    resourceName: result.name,
    description: `Revoked organization API key "${result.name}"`,
  }),
})
