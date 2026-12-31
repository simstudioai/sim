import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { type Principal, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { account, credential } from '@sim/db/schema'
import { and, desc, eq, getTableColumns, notInArray, or } from 'drizzle-orm'
import type {
  CreateOrganizationCredentialBody,
  CreateOrganizationCredentialDraftBody,
  OrganizationCredentialsQuery,
  OrganizationOAuthCredentialsQuery,
  UpdateOrganizationCredentialBody,
} from '@/lib/api/contracts/organization-credentials'
import { authorizeOrganizationAttempt } from '@/lib/core/application/attempt-authorization'
import type { OperationUseCase } from '@/lib/core/application/operation'
import { requireOrganizationMembership } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { throwCredentialMutationFailure } from '@/lib/credentials/application/crud'
import {
  listCredentialProviderCatalog,
  requireAvailableOAuthCredentialProvider,
  requireAvailableServiceAccountCredentialProvider,
} from '@/lib/credentials/application/provider-catalog'
import { createConnectDraft, getActiveConnectDraft } from '@/lib/credentials/connect-draft'
import { resolveManagedOAuthToken } from '@/lib/credentials/managed-oauth'
import { updateCredentialRecord } from '@/lib/credentials/orchestration'
import { createCredentialRecord } from '@/lib/credentials/orchestration/credential-create'
import { getOrganizationCredential } from '@/lib/credentials/organization'
import { getOwnOrganizationManagedOAuthCredentials } from '@/lib/credentials/organization-managed'
import type { CredentialRow } from '@/lib/credentials/queries'
import {
  isPersonalOrganizationServiceAccount,
  PERSONAL_ORGANIZATION_SERVICE_ACCOUNT_PROVIDER_IDS,
} from '@/lib/credentials/service-account-provider-ids'
import {
  resolveCredentialTokenBundle,
  type ServiceAccountTokenResult,
} from '@/lib/oauth/credential-service'
import type { Credential, OAuthProvider } from '@/lib/oauth/types'
import { getServiceConfigByProviderId } from '@/lib/oauth/utils'

export const organizationCredentialOperations = {
  list: defineOrganizationOperation({
    id: 'organization_credentials.list',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'integrations.manage',
  }),
  create: defineOrganizationOperation({
    id: 'organization_credentials.create',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'integrations.manage',
  }),
  update: defineOrganizationOperation({
    id: 'organization_credentials.update',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'integrations.manage',
  }),
  saveDraft: defineOrganizationOperation({
    id: 'organization_credentials.drafts.save',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'integrations.manage',
  }),
  launch: defineOrganizationOperation({
    id: 'organization_credentials.connections.launch',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'integrations.manage',
  }),
  use: defineOrganizationOperation({
    id: 'organization_credentials.use',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'integrations.manage',
  }),
} as const

export const listOrganizationCredentials: OperationUseCase<
  typeof organizationCredentialOperations.list,
  OrganizationCredentialsQuery,
  { credentials: (CredentialRow & { scopes: string[] })[] }
> = {
  operation: organizationCredentialOperations.list,
  async execute({ principal, input }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationCredentialOperations.list,
      input
    )
    const catalog = await listCredentialProviderCatalog(principal, input)
    const rows = await db
      .select({ ...getTableColumns(credential), accountScope: account.scope })
      .from(credential)
      .leftJoin(account, eq(credential.accountId, account.id))
      .where(
        and(
          resourceScopeCondition(credential, {
            kind: 'organization',
            organizationId: input.organizationId,
          }),
          or(
            and(
              eq(credential.type, 'service_account'),
              or(
                eq(credential.createdBy, context.userId),
                notInArray(credential.providerId, [
                  ...PERSONAL_ORGANIZATION_SERVICE_ACCOUNT_PROVIDER_IDS,
                ])
              )
            ),
            and(eq(credential.type, 'oauth'), eq(credential.createdBy, context.userId))
          ),
          ...(input.type ? [eq(credential.type, input.type)] : []),
          ...(input.providerId ? [eq(credential.providerId, input.providerId)] : [])
        )
      )
      .orderBy(desc(credential.createdAt))
      .limit(1000)
    return {
      credentials: rows
        .filter((row) => {
          if (!row.providerId) return false
          return catalog.some(
            (entry) =>
              entry.available &&
              (entry.type === 'service_account'
                ? entry.providerId === row.providerId
                : entry.authorizationOptions.some((option) => option.providerId === row.providerId))
          )
        })
        .map(({ accountScope, ...row }) => ({
          ...row,
          scopes: row.type === 'oauth' ? (accountScope?.split(/[\s,]+/).filter(Boolean) ?? []) : [],
        })),
    }
  },
}

/** Browsing adds only the acting person's live enrollments; ordinary indexing choices remain separate. */
export const listOrganizationOAuthCredentials: OperationUseCase<
  typeof organizationCredentialOperations.list,
  OrganizationOAuthCredentialsQuery,
  { credentials: Credential[] }
> = {
  operation: organizationCredentialOperations.list,
  async execute({ principal, input }) {
    const userId = resolvePrincipalSubjectUserId(principal)
    if (userId === undefined) {
      throw new PrincipalKindAuthorizationError(
        principal.kind,
        organizationCredentialOperations.list.id
      )
    }
    const { credentials } = await listOrganizationCredentials.execute({
      principal,
      input: { organizationId: input.organizationId, providerId: input.providerId, type: 'oauth' },
    })
    const choices: Credential[] = credentials.map((row) => ({
      id: row.id,
      name: row.displayName,
      provider: row.providerId as OAuthProvider,
      type: 'oauth',
      scopes: row.scopes,
    }))
    if (input.purpose !== 'browsing') return { credentials: choices }
    const catalog = await listCredentialProviderCatalog(principal, input, 'managed_oauth')
    const managed = await getOwnOrganizationManagedOAuthCredentials({
      organizationId: input.organizationId,
      userId,
      providerId: input.providerId,
    })
    for (const row of managed) {
      if (
        !catalog.some(
          (entry) =>
            entry.available &&
            entry.type === 'oauth' &&
            entry.authorizationOptions.some((option) => option.providerId === row.providerId)
        )
      )
        continue
      choices.push({
        id: row.id,
        name: row.displayName,
        provider: row.providerId as OAuthProvider,
        type: 'managed_oauth',
        scopes: row.scopes,
      })
    }
    return { credentials: choices }
  },
}

export const createOrganizationCredential: OperationUseCase<
  typeof organizationCredentialOperations.create,
  CreateOrganizationCredentialBody,
  { credential: CredentialRow; created: boolean }
> = {
  operation: organizationCredentialOperations.create,
  async execute({ principal, input, request }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationCredentialOperations.create,
      input
    )
    if (
      input.type === 'service_account' &&
      isPersonalOrganizationServiceAccount(input.providerId)
    ) {
      throw new OrchestrationError(
        'validation',
        'Connect this account from your personal Search integrations'
      )
    }
    const catalog = await listCredentialProviderCatalog(principal, input)
    if (input.type === 'service_account')
      requireAvailableServiceAccountCredentialProvider(catalog, input.providerId ?? '')
    else {
      await requireOrganizationMembership(
        principal,
        input.organizationId,
        'admin',
        'credentials.personal'
      )
      requireAvailableOAuthCredentialProvider(catalog, input.providerId ?? '')
    }
    const result = await withResourceOutboundScope(context, () =>
      createCredentialRecord({ ...input, userId: context.userId }, { authorizeWorkspace: false })
    )
    if (!result.success) throwCredentialMutationFailure(result)
    if (!result.credential) throw new Error('Credential creation returned no credential')
    if (result.created)
      recordAudit({
        actorId: context.userId,
        action: AuditAction.CREDENTIAL_CREATED,
        resourceType: AuditResourceType.CREDENTIAL,
        resourceId: result.credential.id,
        resourceName: result.credential.displayName,
        description: `Created ${result.credential.type} credential "${result.credential.displayName}"`,
        metadata: {
          ...result.auditMetadata,
          organizationId: input.organizationId,
          providerId: result.credential.providerId,
        },
        request,
      })
    return { credential: result.credential, created: result.created === true }
  },
}

async function requireOrganizationConnectionTarget(
  principal: Principal,
  input: { organizationId: string; providerId: string; credentialId?: string },
  userId: string
) {
  if (!input.credentialId)
    await requireOrganizationMembership(
      principal,
      input.organizationId,
      'admin',
      'credentials.personal'
    )
  const catalog = await listCredentialProviderCatalog(principal, input)
  requireAvailableOAuthCredentialProvider(catalog, input.providerId)
  if (input.credentialId) {
    const row = await getOrganizationCredential(input.organizationId, input.credentialId)
    if (!row || row.type !== 'oauth' || row.createdBy !== userId)
      throw new OrchestrationError('not_found', 'OAuth credential not found')
    if (row.providerId !== input.providerId)
      throw new OrchestrationError('validation', 'OAuth provider does not match this credential')
  }
}

export const saveOrganizationCredentialDraft: OperationUseCase<
  typeof organizationCredentialOperations.saveDraft,
  CreateOrganizationCredentialDraftBody,
  { success: true; draftId: string }
> = {
  operation: organizationCredentialOperations.saveDraft,
  async execute({ principal, input }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationCredentialOperations.saveDraft,
      input
    )
    await requireOrganizationConnectionTarget(principal, input, context.userId)
    const draft = await createConnectDraft({ ...input, userId: context.userId })
    return { success: true, draftId: draft.id }
  },
}

export async function launchOrganizationCredentialConnection(
  principal: Principal,
  draftId: string
) {
  if (principal.kind !== 'session')
    throw new OrchestrationError('forbidden', 'Sign in to connect an account')
  const draft = await getActiveConnectDraft(draftId, principal.userId)
  if (!draft?.organizationId || draft.workspaceId)
    throw new OrchestrationError('not_found', 'OAuth connection link is invalid or expired')
  const context = await authorizeOrganizationAttempt(
    principal,
    organizationCredentialOperations.launch,
    { organizationId: draft.organizationId }
  )
  await requireOrganizationConnectionTarget(
    principal,
    {
      organizationId: draft.organizationId,
      providerId: draft.providerId,
      credentialId: draft.credentialId ?? undefined,
    },
    context.userId
  )
  return { draft }
}

/** Organization setup selectors use a canonical credential after current admin authorization. */
export async function authorizeOrganizationCredentialUse(input: {
  principal: Principal
  organizationId: string
  credentialId: string
  requestId: string
  requiredScopes?: string[]
  expectedProviderId?: string
  impersonateEmail?: string
  purpose?: 'browsing'
}) {
  const context = await authorizeOrganizationAttempt(
    input.principal,
    organizationCredentialOperations.use,
    input
  )
  const row = await getOrganizationCredential(input.organizationId, input.credentialId)
  if (
    !row ||
    row.revokedAt ||
    (row.type !== 'oauth' &&
      row.type !== 'service_account' &&
      !(row.type === 'managed_oauth' && input.purpose === 'browsing')) ||
    !row.providerId ||
    ((row.type === 'oauth' ||
      (row.type === 'service_account' && isPersonalOrganizationServiceAccount(row.providerId))) &&
      row.createdBy !== context.userId)
  ) {
    throw new OrchestrationError('not_found', 'Credential not found')
  }
  if (row.type === 'managed_oauth') {
    const owned = await getOwnOrganizationManagedOAuthCredentials({
      organizationId: input.organizationId,
      userId: context.userId,
      credentialId: row.id,
    })
    if (!owned.some((item) => item.id === row.id) || input.impersonateEmail) {
      throw new OrchestrationError('not_found', 'Credential not found')
    }
  }
  const catalog = await listCredentialProviderCatalog(
    input.principal,
    input,
    row.type === 'managed_oauth' ? 'managed_oauth' : 'oauth'
  )
  if (row.type === 'service_account')
    requireAvailableServiceAccountCredentialProvider(catalog, row.providerId)
  else requireAvailableOAuthCredentialProvider(catalog, row.providerId)
  if (
    input.expectedProviderId &&
    row.providerId !== input.expectedProviderId &&
    !(
      row.type === 'service_account' &&
      getServiceConfigByProviderId(input.expectedProviderId)?.serviceAccountProviderId ===
        row.providerId
    )
  ) {
    throw new OrchestrationError('validation', 'Credential provider does not match the source')
  }
  return { credential: row, userId: context.userId }
}

export async function resolveOrganizationCredentialTokenBundle(
  input: Parameters<typeof authorizeOrganizationCredentialUse>[0] & {
    /** The service the token is for, from the caller's server-side definition. */
    service?: string
  }
): Promise<ServiceAccountTokenResult | null> {
  const { credential: row, userId } = await authorizeOrganizationCredentialUse(input)
  if (row.type === 'managed_oauth') {
    return resolveManagedOAuthToken({
      organizationId: input.organizationId,
      credentialId: row.id,
      expectedProviderId: row.providerId!,
      requiredScopes: input.requiredScopes ?? [],
    })
  }
  return resolveCredentialTokenBundle(
    row.id,
    userId,
    input.requestId,
    input.requiredScopes,
    input.impersonateEmail,
    { privacyMode: 'selector', service: input.service }
  )
}

export const updateOrganizationCredential: OperationUseCase<
  typeof organizationCredentialOperations.update,
  UpdateOrganizationCredentialBody & { credentialId: string },
  { credential: CredentialRow }
> = {
  operation: organizationCredentialOperations.update,
  async execute({ principal, input, request }) {
    const context = await authorizeOrganizationAttempt(
      principal,
      organizationCredentialOperations.update,
      input
    )
    const row = await getOrganizationCredential(input.organizationId, input.credentialId)
    if (
      !row ||
      (row.type !== 'oauth' && row.type !== 'service_account') ||
      ((row.type === 'oauth' ||
        (row.type === 'service_account' && isPersonalOrganizationServiceAccount(row.providerId))) &&
        row.createdBy !== context.userId)
    )
      throw new OrchestrationError('not_found', 'Credential not found')
    if (row.type === 'service_account' && isPersonalOrganizationServiceAccount(row.providerId)) {
      throw new OrchestrationError(
        'validation',
        'Update this account from your personal Search integrations'
      )
    }
    const result = await withResourceOutboundScope(row, () =>
      updateCredentialRecord({ ...input, credential: row, actorUserId: context.userId })
    )
    if (!result.success) throwCredentialMutationFailure(result)
    const updated = await getOrganizationCredential(input.organizationId, input.credentialId)
    if (!updated) throw new OrchestrationError('not_found', 'Credential not found')
    recordAudit({
      actorId: context.userId,
      action: AuditAction.CREDENTIAL_UPDATED,
      resourceType: AuditResourceType.CREDENTIAL,
      resourceId: row.id,
      resourceName: updated.displayName,
      description: `Updated credential "${updated.displayName}"`,
      metadata: {
        ...result.auditMetadata,
        organizationId: input.organizationId,
        updatedFields: result.updatedFields,
      },
      request,
    })
    return { credential: updated }
  },
}
