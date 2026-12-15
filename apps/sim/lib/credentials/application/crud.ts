import { AuditAction, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import {
  defineAuthorizedWorkspaceUseCase,
  type WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application'
import { getBlockVisibility } from '@/lib/core/config/block-visibility'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  canUseCredential,
  getCredentialActorContext,
  requireOrdinaryCredentialType,
} from '@/lib/credentials/access'
import {
  defineAuthorizedCredentialUseCase,
  requireCredentialAccess,
  requireManageableCredentialType,
} from '@/lib/credentials/application/authorized-credential-use-case'
import { resolveCredentialApplicationContext } from '@/lib/credentials/application/context'
import { credentialOperations } from '@/lib/credentials/application/operations'
import { requireWorkspacePersonalAccounts } from '@/lib/credentials/application/workspace-personal-accounts'
import { syncWorkspaceOAuthCredentialsForUser } from '@/lib/credentials/oauth'
import {
  createCredentialRecord,
  isProviderOutageCode,
  type PerformCreateCredentialParams,
  type PerformCredentialResult,
  type PerformUpdateCredentialParams,
  updateCredentialRecord,
} from '@/lib/credentials/orchestration'
import {
  createPersonalTokenCredential,
  updatePersonalTokenCredential,
} from '@/lib/credentials/personal-tokens'
import {
  type CredentialRow,
  findWorkspaceCredentialLookup,
  listVisibleWorkspaceCredentials,
  type VisibleWorkspaceCredential,
  type WorkspaceCredentialLookup,
} from '@/lib/credentials/queries'
import { getServiceAccountGatingBlockType } from '@/lib/credentials/service-account-provider-ids'
import type { KeylessCredentialRefusedError } from '@/lib/credentials/workload-identity/subject'
import { createIntegrationCredentialVisibility } from '@/lib/integrations/credential-visibility.server'
import { allowedIntegrationTypes } from '@/lib/integrations/principal-scope.server'
import { assertWorkspaceCapability } from '@/lib/permission-groups/capability-assertions'
import { captureServerEvent } from '@/lib/posthog/server'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

export class CredentialProviderOperationError extends OrchestrationError {
  constructor(
    message: string,
    readonly providerErrorCode: string,
    readonly providerUnavailable: boolean
  ) {
    super('validation', message)
    this.name = 'CredentialProviderOperationError'
  }
}

export function throwCredentialMutationFailure(result: {
  success: boolean
  error?: string
  errorCode?: PerformCredentialResult['errorCode']
  providerErrorCode?: string
  providerUnavailable?: boolean
  keylessRefusal?: KeylessCredentialRefusedError
}): never {
  if (result.keylessRefusal) throw result.keylessRefusal
  if (result.providerErrorCode) {
    throw new CredentialProviderOperationError(
      result.error ?? result.providerErrorCode,
      result.providerErrorCode,
      result.providerUnavailable === true || isProviderOutageCode(result.providerErrorCode)
    )
  }
  switch (result.errorCode) {
    case 'validation':
    case 'not_found':
    case 'conflict':
      throw new OrchestrationError(result.errorCode, result.error ?? 'Credential mutation failed')
    case 'forbidden':
      throw new OrchestrationError('forbidden', result.error ?? 'Credential mutation forbidden')
    default:
      throw new Error(result.error ?? 'Credential mutation failed')
  }
}

export interface ListInternalCredentialsInput {
  workspaceId: string
  type?: CredentialRow['type']
  providerId?: string
  credentialId?: string
}

export type ListInternalCredentialsResult =
  | { mode: 'list'; credentials: VisibleWorkspaceCredential[] }
  | { mode: 'lookup'; credential: WorkspaceCredentialLookup | null }

async function filterGatedServiceAccountCredentials(
  credentials: VisibleWorkspaceCredential[],
  viewer: { userId: string; organizationId: string | null }
): Promise<VisibleWorkspaceCredential[]> {
  const gatedProviderIds = new Set(
    credentials.flatMap(({ providerId }) => {
      if (!providerId || !getServiceAccountGatingBlockType(providerId)) return []
      return [providerId]
    })
  )
  if (gatedProviderIds.size === 0) return credentials

  const blockVisibility = await getBlockVisibility({
    userId: viewer.userId,
    ...(viewer.organizationId ? { orgId: viewer.organizationId } : {}),
  })
  const visibility = createIntegrationCredentialVisibility({
    allowedIntegrationTypes: null,
    blockVisibility,
  })

  return credentials.filter((credential) => {
    const { providerId } = credential
    if (!providerId || !gatedProviderIds.has(providerId)) return true
    if (credential.type !== 'service_account') {
      throw new Error(
        `Gated service-account provider ${providerId} has credential type ${credential.type}`
      )
    }
    return visibility.isCredentialVisible({ providerId, type: credential.type })
  })
}

export const listInternalCredentials = defineAuthorizedWorkspaceUseCase({
  operation: credentialOperations.listInternal,
  resolveContext: async ({ input }: { input: ListInternalCredentialsInput }) => {
    const context = await loadActiveWorkspaceApplicationContext(input.workspaceId)
    if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
    return context
  },
  authorizationOptions: {},
  async execute({ principal, input, context }): Promise<ListInternalCredentialsResult> {
    const userId = requirePrincipalSubjectUserId(principal)
    const workspaceAccess = await checkWorkspaceAccess(context.workspaceId, userId)
    const viewer = { userId, organizationId: context.workspaceOrganizationId }
    if (input.credentialId) {
      const found = await findWorkspaceCredentialLookup({
        workspaceId: context.workspaceId,
        credentialId: input.credentialId,
        userId,
      })
      if (!found) return { mode: 'lookup', credential: null }
      // Visibility is the list mode's own rule, so a credential hidden there reads as absent here.
      const page = await listVisibleWorkspaceCredentials({
        workspaceId: context.workspaceId,
        userId,
        workspaceAccess,
        ids: [found.id],
      })
      const [visible] = await filterGatedServiceAccountCredentials(page.data, viewer)
      return { mode: 'lookup', credential: visible ? found : null }
    }

    if (!input.type || input.type === 'oauth') {
      await syncWorkspaceOAuthCredentialsForUser({ workspaceId: context.workspaceId, userId })
    }
    const page = await listVisibleWorkspaceCredentials({
      workspaceId: context.workspaceId,
      userId,
      workspaceAccess,
      types: input.type ? [input.type] : undefined,
      providerId: input.providerId,
    })
    const credentials = await filterGatedServiceAccountCredentials(page.data, viewer)
    return { mode: 'list', credentials }
  },
})

export type CreateWorkspaceCredentialInput = Omit<
  PerformCreateCredentialParams,
  'userId' | 'actorName' | 'actorEmail' | 'request'
>

export interface CreateWorkspaceCredentialResult {
  credential: CredentialRow
  created: boolean
  role: 'admin' | 'member'
  status: 'active' | 'pending' | 'revoked'
  auditMetadata: Record<string, unknown>
}

/**
 * The credential types that belong to one person rather than to the workspace:
 * a personal environment secret, and an OAuth grant bound to the connecting
 * user's own linked account. `env_workspace`, `service_account` and
 * `managed_oauth` are workspace-shared and stay available.
 */
const PERSONAL_SCOPE_CREDENTIAL_TYPES: ReadonlySet<PerformCreateCredentialParams['type']> = new Set(
  ['env_personal', 'oauth', 'personal_token']
)

/** The workspace secret name a create stored a value under, or `null` when it stored none. */
function storedSecretKey(
  input: CreateWorkspaceCredentialInput,
  result: CreateWorkspaceCredentialResult
): string | null {
  if (!result.created || input.value === undefined) return null
  return result.credential.type === 'env_workspace' ? result.credential.envKey : null
}

export const createWorkspaceCredential = defineAuthorizedWorkspaceUseCase({
  operation: credentialOperations.create,
  resolveContext: async ({ input }: { input: CreateWorkspaceCredentialInput }) => {
    const context = await loadActiveWorkspaceApplicationContext(input.workspaceId)
    if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
    return context
  },
  authorizationOptions: {},
  async execute({ principal, input, context }): Promise<CreateWorkspaceCredentialResult> {
    const userId = requirePrincipalSubjectUserId(principal)
    /**
     * permission-group-enforced: credentials.personal — scope is the request's
     * `type`, not a property of the operation: the same `credentials.create`
     * makes a personal secret and a workspace-shared one. Declaring the
     * capability on the operation would refuse both, so it is asserted here
     * against the type actually being created.
     */
    if (PERSONAL_SCOPE_CREDENTIAL_TYPES.has(input.type)) {
      await assertWorkspaceCapability(
        userId,
        context.workspaceId,
        'credentials.personal',
        context.workspaceOrganizationId
      )
    }
    if (input.value !== undefined) {
      /**
       * permission-group-enforced: secrets.manage — a create that carries a workspace secret's
       * value writes the same stored values the Secrets tab manages, so it takes that tab's
       * capability on top of the operation's `integrations.manage`.
       */
      await assertWorkspaceCapability(
        userId,
        context.workspaceId,
        'secrets.manage',
        context.workspaceOrganizationId
      )
    }
    if (input.type === 'personal_token') {
      const [allowedIntegrations, blockVisibility] = await Promise.all([
        allowedIntegrationTypes(principal, context.workspaceId),
        getBlockVisibility({
          userId,
          ...(context.workspaceOrganizationId ? { orgId: context.workspaceOrganizationId } : {}),
        }),
      ])
      if (
        !createIntegrationCredentialVisibility({
          allowedIntegrationTypes: allowedIntegrations,
          blockVisibility,
        }).isCredentialVisible({ providerId: input.providerId ?? '', type: 'personal_token' })
      )
        throw new OrchestrationError('forbidden', 'GitLab is unavailable in this workspace')
    }
    const result =
      input.type === 'personal_token'
        ? await createPersonalTokenCredential({
            ...input,
            userId,
            accounts: await requireWorkspacePersonalAccounts(principal, context),
          })
        : await createCredentialRecord({ ...input, userId }, { authorizeWorkspace: false })
    if (!result.success) throwCredentialMutationFailure(result)
    if (!result.credential) throw new Error('Credential creation succeeded without a credential')
    const access = await getCredentialActorContext(result.credential.id, userId, {
      workspaceId: context.workspaceId,
    })
    if (!access.credential || !canUseCredential(access)) {
      throw new Error('Created credential is not visible to its creator')
    }
    const role = access.isAdmin ? 'admin' : access.member?.role
    const status = access.member?.status ?? (access.isAdmin ? 'active' : undefined)
    if (!role || !status) throw new Error('Created credential has no active actor membership')
    return {
      credential: access.credential,
      created: result.created === true,
      role,
      status,
      auditMetadata: result.auditMetadata ?? {},
    }
  },
  projectAudit: ({ input, context, result }) => {
    if (!result.created) return []
    const created: WorkspaceUseCaseAuditEntry = {
      action: AuditAction.CREDENTIAL_CREATED,
      resourceType: AuditResourceType.CREDENTIAL,
      resourceId: result.credential.id,
      resourceName: result.credential.displayName,
      description: `Created ${result.credential.type} credential "${result.credential.displayName}"`,
      metadata: {
        ...result.auditMetadata,
        credentialType: result.credential.type,
        providerId: result.credential.providerId,
      },
    }
    const envKey = storedSecretKey(input, result)
    if (!envKey) return created
    // The secret's value joined the workspace's environment, as a save from the Secrets tab does.
    return [
      created,
      {
        action: AuditAction.ENVIRONMENT_UPDATED,
        resourceType: AuditResourceType.ENVIRONMENT,
        resourceId: context.workspaceId,
        description: 'Updated 1 workspace environment variable(s)',
        metadata: { variableCount: 1, updatedKeys: [envKey] },
      },
    ]
  },
  afterSuccess: ({ principal, input, context, result }) => {
    if (!result.created) return
    if (storedSecretKey(input, result))
      captureServerEvent(requirePrincipalSubjectUserId(principal), 'environment_updated', {
        workspace_id: context.workspaceId,
        key_count: 1,
      })
    captureServerEvent(
      requirePrincipalSubjectUserId(principal),
      'credential_connected',
      {
        credential_type: requireOrdinaryCredentialType(result.credential.type),
        provider_id: result.credential.providerId ?? result.credential.type,
        workspace_id: context.workspaceId,
      },
      {
        groups: { workspace: context.workspaceId },
        setOnce: { first_credential_connected_at: new Date().toISOString() },
      }
    )
  },
})

export interface GetWorkspaceCredentialInput {
  credentialId: string
  assertedWorkspaceId?: string
}

export const getWorkspaceCredentialUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.read,
  resolveContext: ({ input }: { input: GetWorkspaceCredentialInput }) =>
    resolveCredentialApplicationContext(input),
  async execute({ context }) {
    return { credential: context.credential, access: requireCredentialAccess(context) }
  },
})

export type UpdateWorkspaceCredentialInput = Omit<
  PerformUpdateCredentialParams,
  'userId' | 'actorName' | 'actorEmail' | 'allowedTypes' | 'reason' | 'request'
> & {
  /**
   * Execution workspace asserted by the caller. Required for organization personal
   * tokens; workspace-owned credentials can resolve their own workspace when omitted.
   * A mismatched owner organization or workspace is concealed as a not-found.
   */
  assertedWorkspaceId?: string
}

export const updateWorkspaceCredentialUseCase = defineAuthorizedCredentialUseCase({
  operation: credentialOperations.update,
  resolveContext: ({ input }: { input: UpdateWorkspaceCredentialInput }) =>
    resolveCredentialApplicationContext(input),
  async execute({ principal, input, context }) {
    requireManageableCredentialType(principal, context.credential)
    const { assertedWorkspaceId, ...fields } = input
    if (context.credential.type === 'personal_token') {
      const allowedFields = new Set([
        'credentialId',
        'displayName',
        'description',
        'apiToken',
        'domain',
      ])
      if (
        Object.entries(fields).some(
          ([key, value]) => value !== undefined && !allowedFields.has(key)
        )
      )
        throw new OrchestrationError(
          'validation',
          'Personal tokens allow only token, name, and description updates'
        )
    }
    const result =
      context.credential.type === 'personal_token'
        ? await updatePersonalTokenCredential({ ...fields, credential: context.credential })
        : await updateCredentialRecord({
            ...fields,
            credential: context.credential,
            actorUserId: requirePrincipalSubjectUserId(principal),
          })
    if (!result.success) throwCredentialMutationFailure(result)
    const access = await getCredentialActorContext(
      context.credential.id,
      requirePrincipalSubjectUserId(principal),
      { workspaceId: context.workspaceId }
    )
    if (!access.credential || !access.isAdmin) {
      throw new Error('Updated credential is no longer visible to its administrator')
    }
    return {
      credential: access.credential,
      access,
      previousDisplayName: context.credential.displayName,
      updatedFields: result.updatedFields ?? [],
      auditMetadata: result.auditMetadata ?? {},
    }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.CREDENTIAL_UPDATED,
    resourceType: AuditResourceType.CREDENTIAL,
    resourceId: context.credential.id,
    resourceName: context.credential.displayName,
    description: `Updated ${context.credential.type} credential "${context.credential.displayName}"`,
    metadata: {
      ...result.auditMetadata,
      credentialType: context.credential.type,
      updatedFields: result.updatedFields,
    },
  }),
})
