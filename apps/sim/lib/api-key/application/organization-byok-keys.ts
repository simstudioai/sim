import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import {
  type Principal,
  requirePrincipalSubjectUserId,
  resolvePrincipalAuditAttribution,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, organizationBYOKKeys, workspaceBYOKKeys } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateShortId } from '@sim/utils/id'
import { and, asc, count, eq, sql } from 'drizzle-orm'
import {
  byokKeyOperations,
  type OrganizationByokOperation,
  type OrganizationByokPrincipal,
} from '@/lib/api-key/application/operations'
import { maskByokApiKey } from '@/lib/api-key/byok-display'
import {
  assertByokEndpointAllowed,
  keepStoredKeyForUpdate,
  maskStoredOrSubmittedKey,
} from '@/lib/api-key/byok-endpoint'
import { isOrganizationBYOKEntitled } from '@/lib/api-key/byok-entitlement'
import {
  byokKeyLimitMessage,
  isByokEndpointProvider,
  maxByokKeysForProvider,
} from '@/lib/api/contracts/byok-keys'
import {
  defineAuthorizedWorkspaceUseCase,
  ForbiddenOperationError,
  type OperationUseCase,
} from '@/lib/core/application'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import type { OrchestrationRequestContext } from '@/lib/core/orchestration/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import { captureServerEvent } from '@/lib/posthog/server'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import type { BYOKProviderId } from '@/tools/types'

const logger = createLogger('OrganizationBYOKKeys')

/** Bounds waits on the per-organization/provider transaction lock. */
const ORGANIZATION_BYOK_LOCK_TIMEOUT_MS = 5_000

interface OrganizationByokAuthorizationContext {
  organizationId: string
  actorUserId: string
}

interface AuthorizedOrganizationByokExecuteArgs<I extends { organizationId: string }> {
  principal: OrganizationByokPrincipal
  input: I
  context: OrganizationByokAuthorizationContext
  request?: OrchestrationRequestContext
}

interface AuthorizedOrganizationByokDefinition<
  O extends OrganizationByokOperation,
  I extends { organizationId: string },
  R,
> {
  operation: O
  execute(args: AuthorizedOrganizationByokExecuteArgs<I>): Promise<R>
}

function requireOrganizationByokPrincipal(
  principal: Principal,
  operation: OrganizationByokOperation
): asserts principal is OrganizationByokPrincipal {
  if (!operation.principalKinds.some((kind) => kind === principal.kind)) {
    throw new ForbiddenOperationError(
      'PRINCIPAL_KIND_NOT_PERMITTED',
      `Principal kind ${principal.kind} cannot perform operation ${operation.id}`
    )
  }
}

async function authorizeOrganizationByok(
  principal: Principal,
  operation: OrganizationByokOperation,
  organizationId: string
): Promise<{
  principal: OrganizationByokPrincipal
  context: OrganizationByokAuthorizationContext
}> {
  requireOrganizationByokPrincipal(principal, operation)

  const actorUserId = requirePrincipalSubjectUserId(principal)
  const membership =
    principal.kind === 'organization_delegated'
      ? await authorizeOrganizationOperation(principal, operation, { organizationId })
      : (
          await db
            .select({ role: member.role })
            .from(member)
            .where(and(eq(member.organizationId, organizationId), eq(member.userId, actorUserId)))
            .limit(1)
        )[0]

  if (!membership) {
    throw new ForbiddenOperationError(
      'ORGANIZATION_MEMBERSHIP_REQUIRED',
      'Not a member of the requested organization'
    )
  }
  if (!operation.organizationRoles.some((role) => role === membership.role)) {
    throw new ForbiddenOperationError(
      'ORGANIZATION_ADMIN_REQUIRED',
      'Organization admin or owner role required'
    )
  }
  if (operation.entitlement === 'required' && !(await isOrganizationBYOKEntitled(organizationId))) {
    throw new ForbiddenOperationError(
      'ORGANIZATION_PLAN_REQUIRED',
      'An active organization plan is required for organization BYOK'
    )
  }
  return { principal, context: { organizationId, actorUserId } }
}

function defineAuthorizedOrganizationByokUseCase<
  const O extends OrganizationByokOperation,
  I extends { organizationId: string },
  R,
>(definition: AuthorizedOrganizationByokDefinition<O, I, R>): OperationUseCase<O, I, R> {
  return {
    operation: definition.operation,
    async execute({ principal, input, request }) {
      const { operation } = definition
      const target = { workspaceId: null, organizationId: input.organizationId }
      const authorized = await withRefusalAudit({ principal, operation, target }, () =>
        authorizeOrganizationByok(principal, operation, input.organizationId)
      )
      return definition.execute({ ...authorized, input, request })
    },
  }
}

function providerIdFromStorage(providerId: string): BYOKProviderId {
  return providerId as BYOKProviderId
}

type OrganizationByokKeyRow = Pick<
  typeof organizationBYOKKeys.$inferSelect,
  | 'id'
  | 'providerId'
  | 'encryptedApiKey'
  | 'baseUrl'
  | 'name'
  | 'createdBy'
  | 'createdAt'
  | 'updatedAt'
>

export interface OrganizationByokKeyProjection {
  id: string
  providerId: BYOKProviderId
  name: string | null
  maskedKey: string
  baseUrl: string | null
  createdBy: string | null
  createdAt: Date
  updatedAt: Date
}

interface OrganizationByokKeyMutationProjection {
  id: string
  providerId: BYOKProviderId
  name: string | null
  maskedKey: string
  baseUrl: string | null
  createdAt?: Date
  updatedAt?: Date
}

async function projectOrganizationByokKey(
  organizationId: string,
  key: OrganizationByokKeyRow
): Promise<OrganizationByokKeyProjection> {
  let maskedKey = '••••••••'
  try {
    const { decrypted } = await decryptSecret(key.encryptedApiKey)
    maskedKey = maskByokApiKey(decrypted)
  } catch {
    logger.error('Failed to decrypt organization BYOK key for display', {
      organizationId,
      providerId: key.providerId,
      keyId: key.id,
    })
  }

  return {
    id: key.id,
    providerId: providerIdFromStorage(key.providerId),
    name: key.name,
    maskedKey,
    baseUrl: key.baseUrl,
    createdBy: key.createdBy,
    createdAt: key.createdAt,
    updatedAt: key.updatedAt,
  }
}

function recordOrganizationByokAudit(params: {
  organizationId: string
  actorUserId: string
  principal: Principal
  operationId: string
  action:
    | typeof AuditAction.BYOK_KEY_CREATED
    | typeof AuditAction.BYOK_KEY_UPDATED
    | typeof AuditAction.BYOK_KEY_DELETED
  providerId: BYOKProviderId
  keyId?: string
  deletedKeyIds?: string[]
  request?: OrchestrationRequestContext
}): void {
  const verb =
    params.action === AuditAction.BYOK_KEY_CREATED
      ? 'Added'
      : params.action === AuditAction.BYOK_KEY_UPDATED
        ? 'Updated'
        : 'Removed'
  recordAudit({
    workspaceId: null,
    actorId: params.actorUserId,
    action: params.action,
    resourceType: AuditResourceType.BYOK_KEY,
    resourceId: params.keyId,
    resourceName: params.providerId,
    description: `${verb} organization BYOK key for ${params.providerId}`,
    metadata: {
      organizationId: params.organizationId,
      scope: 'organization',
      providerId: params.providerId,
      ...(params.keyId ? { keyId: params.keyId } : {}),
      ...(params.deletedKeyIds ? { deletedKeyIds: params.deletedKeyIds } : {}),
      operation: params.operationId,
      actor: resolvePrincipalAuditAttribution(params.principal).actor,
    },
    request: params.request,
  })
}

export interface ListOrganizationByokKeysInput {
  organizationId: string
}

export const listOrganizationByokKeys = defineAuthorizedOrganizationByokUseCase({
  operation: byokKeyOperations.listOrganization,
  async execute({ context }: AuthorizedOrganizationByokExecuteArgs<ListOrganizationByokKeysInput>) {
    const [rows, entitled] = await Promise.all([
      db
        .select({
          id: organizationBYOKKeys.id,
          providerId: organizationBYOKKeys.providerId,
          encryptedApiKey: organizationBYOKKeys.encryptedApiKey,
          baseUrl: organizationBYOKKeys.baseUrl,
          name: organizationBYOKKeys.name,
          createdBy: organizationBYOKKeys.createdBy,
          createdAt: organizationBYOKKeys.createdAt,
          updatedAt: organizationBYOKKeys.updatedAt,
        })
        .from(organizationBYOKKeys)
        .where(eq(organizationBYOKKeys.organizationId, context.organizationId))
        .orderBy(
          asc(organizationBYOKKeys.providerId),
          asc(organizationBYOKKeys.createdAt),
          asc(organizationBYOKKeys.id)
        ),
      isOrganizationBYOKEntitled(context.organizationId),
    ])

    return {
      keys: await Promise.all(
        rows.map((row) => projectOrganizationByokKey(context.organizationId, row))
      ),
      entitled,
    }
  },
})

export interface SaveOrganizationByokKeyInput {
  organizationId: string
  providerId: BYOKProviderId
  /** Absent only for an endpoint provider: a new entry stores no key, an update keeps its key. */
  apiKey?: string
  /** Set only for an endpoint provider (the contract refuses it for any other). */
  baseUrl?: string
  keyId?: string
  name?: string
}

export const saveOrganizationByokKey = defineAuthorizedOrganizationByokUseCase({
  operation: byokKeyOperations.saveOrganization,
  async execute({
    input,
    context,
    principal,
    request,
  }: AuthorizedOrganizationByokExecuteArgs<SaveOrganizationByokKeyInput>) {
    const baseUrl = isByokEndpointProvider(input.providerId) ? (input.baseUrl ?? null) : null
    if (baseUrl) await assertByokEndpointAllowed(baseUrl)

    if (input.keyId) {
      const [existingKey] = await db
        .select({
          id: organizationBYOKKeys.id,
          name: organizationBYOKKeys.name,
          encryptedApiKey: organizationBYOKKeys.encryptedApiKey,
          baseUrl: organizationBYOKKeys.baseUrl,
        })
        .from(organizationBYOKKeys)
        .where(
          and(
            eq(organizationBYOKKeys.organizationId, context.organizationId),
            eq(organizationBYOKKeys.providerId, input.providerId),
            eq(organizationBYOKKeys.id, input.keyId)
          )
        )
        .limit(1)

      if (!existingKey) throw new OrchestrationError('not_found', 'BYOK key not found')

      const encryptedApiKey =
        input.apiKey === undefined
          ? await keepStoredKeyForUpdate({
              storedEncryptedApiKey: existingKey.encryptedApiKey,
              storedBaseUrl: existingKey.baseUrl,
              nextBaseUrl: baseUrl,
            })
          : (await encryptSecret(input.apiKey)).encrypted
      const updatedAt = new Date()
      const updatedName = input.name === undefined ? existingKey.name : input.name || null
      const [updatedKey] = await db
        .update(organizationBYOKKeys)
        .set({ encryptedApiKey, baseUrl, name: updatedName, updatedAt })
        .where(
          and(
            eq(organizationBYOKKeys.organizationId, context.organizationId),
            eq(organizationBYOKKeys.providerId, input.providerId),
            eq(organizationBYOKKeys.id, existingKey.id)
          )
        )
        .returning({ id: organizationBYOKKeys.id })

      if (!updatedKey) throw new OrchestrationError('not_found', 'BYOK key not found')

      recordOrganizationByokAudit({
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        principal,
        operationId: byokKeyOperations.saveOrganization.id,
        action: AuditAction.BYOK_KEY_UPDATED,
        providerId: input.providerId,
        keyId: updatedKey.id,
        request,
      })

      return {
        key: {
          id: updatedKey.id,
          providerId: input.providerId,
          name: updatedName,
          maskedKey: await maskStoredOrSubmittedKey(input.apiKey, encryptedApiKey),
          baseUrl,
          updatedAt,
        } satisfies OrganizationByokKeyMutationProjection,
      }
    }

    const newKey = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${`${ORGANIZATION_BYOK_LOCK_TIMEOUT_MS}ms`}, true)`
      )
      await acquireAdvisoryXactLock(
        tx,
        'organization_byok',
        `byok:organization:${context.organizationId}:${input.providerId}`
      )

      const [{ keyCount }] = await tx
        .select({ keyCount: count() })
        .from(organizationBYOKKeys)
        .where(
          and(
            eq(organizationBYOKKeys.organizationId, context.organizationId),
            eq(organizationBYOKKeys.providerId, input.providerId)
          )
        )

      if (keyCount >= maxByokKeysForProvider(input.providerId)) {
        throw new OrchestrationError(
          'validation',
          byokKeyLimitMessage('organization', input.providerId)
        )
      }

      const { encrypted } = await encryptSecret(input.apiKey ?? '')
      const now = new Date()
      const [inserted] = await tx
        .insert(organizationBYOKKeys)
        .values({
          id: generateShortId(),
          organizationId: context.organizationId,
          providerId: input.providerId,
          encryptedApiKey: encrypted,
          baseUrl,
          name: input.name || null,
          createdBy: context.actorUserId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({
          id: organizationBYOKKeys.id,
          providerId: organizationBYOKKeys.providerId,
          name: organizationBYOKKeys.name,
          createdAt: organizationBYOKKeys.createdAt,
          updatedAt: organizationBYOKKeys.updatedAt,
        })

      if (!inserted) throw new Error('Organization BYOK key insert returned no row')
      return inserted
    })

    recordOrganizationByokAudit({
      organizationId: context.organizationId,
      actorUserId: context.actorUserId,
      principal,
      operationId: byokKeyOperations.saveOrganization.id,
      action: AuditAction.BYOK_KEY_CREATED,
      providerId: input.providerId,
      keyId: newKey.id,
      request,
    })
    captureServerEvent(
      context.actorUserId,
      'organization_byok_key_added',
      { organization_id: context.organizationId, provider_id: input.providerId },
      {
        groups: { organization: context.organizationId },
        setOnce: { first_organization_byok_key_added_at: new Date().toISOString() },
      }
    )

    return {
      key: {
        id: newKey.id,
        providerId: providerIdFromStorage(newKey.providerId),
        name: newKey.name,
        maskedKey: maskByokApiKey(input.apiKey ?? ''),
        baseUrl,
        createdAt: newKey.createdAt,
        updatedAt: newKey.updatedAt,
      } satisfies OrganizationByokKeyMutationProjection,
    }
  },
})

export interface DeleteOrganizationByokKeyInput {
  organizationId: string
  providerId: BYOKProviderId
  keyId?: string
}

export const deleteOrganizationByokKey = defineAuthorizedOrganizationByokUseCase({
  operation: byokKeyOperations.deleteOrganization,
  async execute({
    input,
    context,
    principal,
    request,
  }: AuthorizedOrganizationByokExecuteArgs<DeleteOrganizationByokKeyInput>) {
    const providerScope = and(
      eq(organizationBYOKKeys.organizationId, context.organizationId),
      eq(organizationBYOKKeys.providerId, input.providerId)
    )
    const deletedKeys = await db
      .delete(organizationBYOKKeys)
      .where(
        input.keyId ? and(providerScope, eq(organizationBYOKKeys.id, input.keyId)) : providerScope
      )
      .returning({ id: organizationBYOKKeys.id })

    if (input.keyId && deletedKeys.length === 0) {
      throw new OrchestrationError('not_found', 'BYOK key not found')
    }

    recordOrganizationByokAudit({
      organizationId: context.organizationId,
      actorUserId: context.actorUserId,
      principal,
      operationId: byokKeyOperations.deleteOrganization.id,
      action: AuditAction.BYOK_KEY_DELETED,
      providerId: input.providerId,
      keyId: input.keyId,
      deletedKeyIds: deletedKeys.map((key) => key.id),
      request,
    })
    captureServerEvent(
      context.actorUserId,
      'organization_byok_key_removed',
      { organization_id: context.organizationId, provider_id: input.providerId },
      { groups: { organization: context.organizationId } }
    )

    return { success: true as const }
  },
})

export interface ReadInheritedByokStatusInput {
  workspaceId: string
}

export const readInheritedByokStatus = defineAuthorizedWorkspaceUseCase({
  operation: byokKeyOperations.readInheritedStatus,
  resolveContext: async ({ input }: { input: ReadInheritedByokStatusInput }) => {
    const context = await loadActiveWorkspaceApplicationContext(input.workspaceId)
    if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
    return context
  },
  authorizationOptions: { delegation: { audience: 'sim:settings', isWithinScope: () => true } },
  async execute({ context }) {
    const organizationId = context.workspaceOrganizationId
    if (!organizationId || !(await isOrganizationBYOKEntitled(organizationId))) {
      return { inheritedProviderIds: [] as BYOKProviderId[] }
    }

    const [workspaceProviders, organizationProviders] = await Promise.all([
      db
        .selectDistinct({ providerId: workspaceBYOKKeys.providerId })
        .from(workspaceBYOKKeys)
        .where(eq(workspaceBYOKKeys.workspaceId, context.workspaceId)),
      db
        .selectDistinct({ providerId: organizationBYOKKeys.providerId })
        .from(organizationBYOKKeys)
        .where(eq(organizationBYOKKeys.organizationId, organizationId))
        .orderBy(asc(organizationBYOKKeys.providerId)),
    ])
    const overriddenProviderIds = new Set(workspaceProviders.map((row) => row.providerId))

    return {
      inheritedProviderIds: organizationProviders
        .map((row) => providerIdFromStorage(row.providerId))
        .filter((providerId) => !overriddenProviderIds.has(providerId)),
    }
  },
})
