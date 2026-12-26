import { db } from '@sim/db'
import { account, credential, user } from '@sim/db/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { liveSearchProviderSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { fingerprint } from '@/lib/api/cursor-binding'
import {
  type ResourceOwner,
  type ResourceScope,
  resourceScopeFields,
  resourceScopeFromOwner,
} from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import type { PinnedConnectionPool } from '@/lib/core/security/input-validation.server'
import { ORGANIZATION_VIEWER_ACCOUNT_LIMIT } from '@/lib/credential-groups/limits'
import { filterWorkspaceAccountCredentials } from '@/lib/credentials/application/workspace-account-visibility'
import { resolveManagedOAuthToken } from '@/lib/credentials/managed-oauth'
import { getOwnOrganizationManagedOAuthCredentials } from '@/lib/credentials/organization-managed'
import { getPersonalOAuthCredentials } from '@/lib/credentials/personal'
import { flowHeaders, normalizeFlowOrigin } from '@/lib/flow/client'
import { resolveKnowledgeWorkspaceContext } from '@/lib/knowledge/application/contexts'
import { listCustomSearchAccounts } from '@/lib/knowledge/live/custom-source-session'
import {
  isAdminGitLabAccountId,
  listAdminGitLabAccounts,
  resolveAdminGitLabAccount,
} from '@/lib/knowledge/live/gitlab-admin'
import {
  createNativeClient,
  NativeRefusal,
  NativeSearchError,
  object,
  string,
} from '@/lib/knowledge/live/http'
import { listManagedMcpSearchAccounts } from '@/lib/knowledge/live/mcp-accounts'
import { type LiveAccount, matchesAccountId } from '@/lib/knowledge/live/types'
import { listOrganizationSearchApprovals } from '@/lib/knowledge/search/integration-policy'
import {
  LIVE_SEARCH_PROVIDER_CATALOG,
  liveSearchProviderForCredential,
  SAVED_MEMBER_SEARCH_PROVIDER_IDS,
  supportsLiveSearchMode,
} from '@/lib/knowledge/search/live-provider-catalog'
import { resolveCredentialTokenBundle } from '@/lib/oauth/credential-service'

/**
 * A workspace searches the person's workspace credentials; an organization searches only the
 * accounts its members connect on the integrations page (credential-group enrollments).
 */
async function listOAuthRows(scope: ResourceScope, userId: string) {
  if (scope.kind === 'workspace') return getPersonalOAuthCredentials(scope.workspaceId, userId)
  const managed = await getOwnOrganizationManagedOAuthCredentials({
    organizationId: scope.organizationId,
    userId,
  })
  return managed.map((row) => ({ ...row, type: 'managed_oauth' as const }))
}

/** Lists only credentials created by the acting person in the authorized resource scope. */
export async function listSavedSearchCredentials(scope: ResourceScope, userId: string) {
  const rows = await db
    .select({
      id: credential.id,
      providerId: credential.providerId,
      displayName: credential.displayName,
    })
    .from(credential)
    .where(
      and(
        resourceScopeCondition(credential, scope),
        eq(credential.type, 'service_account'),
        inArray(credential.providerId, SAVED_MEMBER_SEARCH_PROVIDER_IDS),
        eq(credential.createdBy, userId),
        isNull(credential.revokedAt)
      )
    )
    .limit(ORGANIZATION_VIEWER_ACCOUNT_LIMIT)
  return rows.map((row) => ({
    ...row,
    providerId: row.providerId ?? '',
    type: 'service_account' as const,
  }))
}

/** Each provider's approval in the organization behind `owner`; null when no organization decides. */
export async function loadSearchApprovals(
  owner: ResourceOwner
): Promise<ReadonlyMap<string, boolean> | null> {
  const scope = resourceScopeFromOwner(owner)
  const organizationId =
    scope.kind === 'organization'
      ? scope.organizationId
      : (await resolveKnowledgeWorkspaceContext({ workspaceId: scope.workspaceId }))
          .workspaceOrganizationId
  return organizationId ? listOrganizationSearchApprovals(organizationId) : null
}

/** Personal provider accounts and ACL-gated administrator-managed GitLab sources. */
export async function listLiveAccounts(
  owner: ResourceOwner,
  userId: string
): Promise<LiveAccount[]> {
  const scope = resourceScopeFromOwner(owner)
  /** A workspace's organization is known only after its context loads; an organization's is not. */
  const loadApprovals = (organizationId?: string | null) =>
    organizationId ? listOrganizationSearchApprovals(organizationId) : null
  const [oauth, saved, workspaceContext, organizationApprovals] = await Promise.all([
    listOAuthRows(scope, userId),
    listSavedSearchCredentials(scope, userId),
    scope.kind === 'workspace'
      ? resolveKnowledgeWorkspaceContext({ workspaceId: scope.workspaceId })
      : undefined,
    scope.kind === 'organization' ? loadApprovals(scope.organizationId) : null,
  ])
  const approvals =
    organizationApprovals ?? (await loadApprovals(workspaceContext?.workspaceOrganizationId))
  const denied = new Set(
    approvals
      ? liveSearchProviderSchema.options.filter((provider) => approvals.get(provider) !== true)
      : []
  )
  const candidates = [...oauth, ...saved].flatMap((row) => {
    const provider = liveSearchProviderForCredential(row.providerId)
    return provider && supportsLiveSearchMode(provider, 'member') && !denied.has(provider)
      ? [
          {
            id: row.id,
            provider,
            providerId: row.providerId,
            displayName: row.displayName,
            type: row.type,
            scopes: [] as string[],
          },
        ]
      : []
  })
  /**
   * Metadata for every candidate is fetched in one batch while visibility is decided, and read
   * only for visible ones; a fresh binding check still precedes token resolution. It is awaited
   * last, so a failure deciding visibility still wins.
   */
  const metadata = candidates.length
    ? (async () =>
        db
          .select({
            id: credential.id,
            grantedScopes: credential.grantedScopes,
            scope: account.scope,
            revokedAt: credential.revokedAt,
          })
          .from(credential)
          .leftJoin(account, eq(account.id, credential.accountId))
          .where(
            inArray(
              credential.id,
              candidates.map((row) => row.id)
            )
          ))()
    : undefined
  metadata?.catch(() => {})
  const [visible, mcp, admin, custom] = await Promise.all([
    workspaceContext ? filterWorkspaceAccountCredentials(workspaceContext, candidates) : candidates,
    listManagedMcpSearchAccounts(owner, userId, denied),
    denied.has('gitlab') ? [] : listAdminGitLabAccounts(owner, userId),
    /** Organization Search only: a workspace has no sources of its own. */
    scope.kind === 'organization' ? listCustomSearchAccounts(scope.organizationId, userId) : [],
  ])
  if (!metadata || visible.length === 0) return [...mcp, ...custom, ...admin]
  const byId = new Map((await metadata).map((row) => [row.id, row]))
  return [
    ...mcp,
    ...custom,
    ...admin,
    ...visible
      .filter((candidate) => !mcp.some((managed) => managed.provider === candidate.provider))
      .flatMap((candidate) => {
        const row = byId.get(candidate.id)
        return row && !row.revokedAt
          ? [
              {
                ...candidate,
                scopes: row.grantedScopes ?? row.scope?.split(/[ ,]+/).filter(Boolean) ?? [],
              },
            ]
          : []
      }),
  ]
}

/**
 * Re-lists the member's accounts so a reference from an earlier request is checked afresh. A
 * reference to a source now searched together with others resolves to the account searching it.
 */
export async function resolveLiveAccount(
  owner: ResourceOwner,
  userId: string,
  accountId: string,
  signal?: AbortSignal,
  /** The member's accounts as listed earlier in the same request, such as by a batch of reads. */
  listed?: Promise<LiveAccount[]>
) {
  const current = (await (listed ?? listLiveAccounts(owner, userId))).find((row) =>
    matchesAccountId(row, accountId)
  )
  if (!current)
    throw isAdminGitLabAccountId(accountId)
      ? new NativeRefusal(
          'source_not_listed',
          'This GitLab source is not available to your account.'
        )
      : new NativeSearchError('reconnect', 'This search connection is no longer available.')
  return resolveListedLiveAccount(owner, userId, current, signal)
}

export type ResolvedLiveAccount = Awaited<ReturnType<typeof resolveListedLiveAccount>>

/**
 * Resolves credentials for an account {@link listLiveAccounts} returned earlier in the same
 * request, which already performed the binding and revocation checks.
 */
export async function resolveListedLiveAccount(
  owner: ResourceOwner,
  userId: string,
  current: LiveAccount,
  signal?: AbortSignal,
  /** The search's connection pool, reused by the account's identity check; owned by the caller. */
  pool?: PinnedConnectionPool
) {
  if (current.type === 'admin_source') return resolveAdminGitLabAccount(owner, current)
  if (current.type === 'managed_mcp' || current.type === 'custom_mcp')
    return { account: current, accessToken: '', mcp: true }
  const scope = resourceScopeFromOwner(owner)
  if (current.type === 'managed_oauth') {
    const token = await resolveManagedOAuthToken({
      credentialId: current.id,
      ...resourceScopeFields(scope),
      expectedProviderId: current.providerId,
      requiredScopes: [],
    })
    return { account: current, accessToken: token.accessToken }
  }
  const token = await resolveCredentialTokenBundle(
    current.id,
    userId,
    'live-search',
    undefined,
    undefined,
    { signal }
  )
  if (!token) throw new NativeSearchError('reconnect', 'Reconnect your personal account.')
  const origin =
    current.provider === 'jama'
      ? token.instanceUrl
      : current.provider === 'flow'
        ? token.domain && normalizeFlowOrigin(token.domain)
        : LIVE_SEARCH_PROVIDER_CATALOG[current.provider].origin
  if (!origin)
    throw new NativeSearchError('reconnect', 'Reconnect this account to restore its API host.')
  const credentialHeaders =
    current.provider === 'flow'
      ? flowHeaders({
          accessToken: token.accessToken,
          providerWorkspaceId: token.providerWorkspaceId ?? '',
        })
      : undefined
  let connectionBinding: string | undefined
  if (current.type === 'service_account') {
    /** Cancels the provider identity read when the member lookup fails first. */
    const abandoned = new AbortController()
    const api = createNativeClient({
      origin,
      credentialHeaders,
      accessToken: token.accessToken,
      signal: AbortSignal.any([
        ...(signal ? [signal] : []),
        AbortSignal.timeout(10_000),
        abandoned.signal,
      ]),
      pool,
    })
    /** Read beside the member lookup and awaited after it, so a lookup failure still wins. */
    const identityRead = (async () =>
      object(
        await api.json(
          current.provider === 'jama'
            ? '/rest/v1/users/current'
            : current.provider === 'flow'
              ? '/users/me'
              : '/apis/v1/whoami'
        )
      ))()
    identityRead.catch(() => {})
    const [person] = await db
      .select({ email: user.email, verified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1)
      .catch((error: unknown) => {
        abandoned.abort()
        throw error
      })
    const response = await identityRead
    const identity = current.provider === 'jama' ? object(response.data) : response
    if (current.provider === 'jama' || current.provider === 'flow') {
      const subject = string(identity.id)
      if (!subject)
        throw new NativeSearchError('reconnect', 'The provider did not identify this account.')
      connectionBinding = fingerprint(
        JSON.stringify([current.provider, origin, token.providerWorkspaceId ?? '', subject])
      )
    }
    const identityEmail = current.provider === 'coda' ? identity.loginId : identity.email
    const inactive =
      current.provider === 'jama'
        ? identity.active !== true
        : current.provider === 'flow'
          ? identity.deactivated_at !== null || identity.is_bot === true
          : false
    if (
      !person?.verified ||
      inactive ||
      string(identityEmail).trim().toLowerCase() !== person.email.trim().toLowerCase()
    )
      throw new NativeSearchError(
        'reconnect',
        'Use credentials for your own provider account with the same email as your verified Sim account.'
      )
  }
  return {
    account: current,
    accessToken: token.accessToken,
    origin,
    credentialHeaders,
    connectionBinding,
  }
}
