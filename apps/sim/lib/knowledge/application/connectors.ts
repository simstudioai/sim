import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  document,
  knowledgeConnector,
  knowledgeConnectorMember,
  knowledgeConnectorMemberSyncLog,
  knowledgeConnectorSyncLog,
} from '@sim/db/schema'
import { toError } from '@sim/utils/errors'
import { toRecord } from '@sim/utils/object'
import { escapeLikePattern } from '@sim/utils/string'
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type { ConnectorDocumentFilter } from '@/lib/api/contracts/knowledge/connectors'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import { requireCurrentHumanRole } from '@/lib/core/application'
import { resolvePrincipalEnvironmentVariable } from '@/lib/core/application/environment-reference'
import { requireOrganizationMembership } from '@/lib/core/application/organization-authorization'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import {
  type ResourceScope,
  resourceScopeFields,
  resourceScopeFromOwner,
} from '@/lib/core/resource-scope'
import { redactKnownSensitiveValues } from '@/lib/core/security/redaction'
import { generateRequestId } from '@/lib/core/utils/request'
import { resolveCredentialTokenIdentity } from '@/lib/credentials/access'
import type { DbTransaction } from '@/lib/db/types'
import { parseExactEnvironmentReference } from '@/lib/environment/reference'
import { resolveEffectiveEnvironmentVariables } from '@/lib/environment/utils'
import { requireKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import { knowledgeAccessCondition } from '@/lib/knowledge/access/predicate'
import { admitKnowledgeDocuments } from '@/lib/knowledge/application/admit-knowledge-content'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import {
  resolveKnowledgeAttributedUserId,
  resolveKnowledgeBillingAttribution,
} from '@/lib/knowledge/application/billing'
import { requireConnectorCredential } from '@/lib/knowledge/application/connector-credential'
import {
  type ActiveKnowledgeResourceBaseContext,
  resolveActiveKnowledgeConnectorContext,
  resolveActiveKnowledgeResourceContext,
  resolveRestorableKnowledgeConnectorContext,
} from '@/lib/knowledge/application/contexts'
import { rethrowGitHubInstallationSourceError } from '@/lib/knowledge/application/github-installation-error'
import { prepareGitHubInstallationSource } from '@/lib/knowledge/application/github-installation-source'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  type ConnectorAccessMode,
  isConnectorAccessMode,
  mirrorsSourceAcls,
  supportsConnectorAccessMode,
} from '@/lib/knowledge/connectors/access-modes'
import {
  type ConnectorAccessToken,
  ConnectorAwsCredentialError,
  connectorTokenSecrets,
  resolveConnectorAccessToken,
  syncContextForToken,
} from '@/lib/knowledge/connectors/access-token'
import { requireConnectorCredentialService } from '@/lib/knowledge/connectors/credential-service'
import { requiresConnectorIndexing } from '@/lib/knowledge/connectors/indexing-policy'
import {
  provisionKnowledgeConnectorMembersBinding,
  resolveViewerConnectorMemberships,
  type ViewerConnectorMembership,
} from '@/lib/knowledge/connectors/member-provisioning'
import { assertConnectorMirrorsSourceAcls } from '@/lib/knowledge/connectors/mirrored-access'
import type {
  ConnectorPermissionConfig,
  PreparedConnectorPermissions,
} from '@/lib/knowledge/connectors/permission-config'
import {
  hasConnectorPermissionConfig,
  prepareConnectorPermissions,
  readConnectorPermissionSummaries,
  readConnectorPermissionSummary,
} from '@/lib/knowledge/connectors/permission-config.server'
import {
  resolveDetachedDocumentRetentionHours,
  restoreDetachedConnector,
} from '@/lib/knowledge/connectors/restorable'
import { MEMBER_OBSERVATION_STALE_AFTER_HOURS } from '@/lib/knowledge/connectors/sync-limits'
import { connectorIsLive, connectorIsRestorable } from '@/lib/knowledge/connectors/sync-lock'
import {
  DEFAULT_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE,
  MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_MUTATION_ITEMS,
  MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE,
  MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_SEARCH_LENGTH,
} from '@/lib/knowledge/constants'
import {
  isImageExtractionEnabled,
  SEMANTIC_IMAGE_MIME_TYPES,
} from '@/lib/knowledge/documents/image-extraction-policy'
import { stalledDocumentProcessingSelection } from '@/lib/knowledge/documents/processing-recovery-policy'
import {
  documentProcessingOutcomeSelection,
  failedDocumentCondition,
  skippedDocumentCondition,
} from '@/lib/knowledge/documents/processing-status'
import {
  type ResolvedMembersBinding,
  resolveKnowledgeConnectorMembersBinding,
} from '@/lib/knowledge/orchestration/connector-access'
import {
  getKnowledgeConnector,
  type KnowledgeConnectorRow,
  performCreateKnowledgeConnector,
  performDeleteKnowledgeConnector,
  performSyncKnowledgeConnector,
  performUpdateKnowledgeConnector,
  type SourceConfigRejection,
  withoutSecret,
} from '@/lib/knowledge/orchestration/connectors'
import type {
  KnowledgeOperationSource,
  KnowledgeOrchestrationResult,
} from '@/lib/knowledge/orchestration/shared'
import { credentialProviderMatchesService, type ServiceProviderIdentity } from '@/lib/oauth'
import { ServiceAccountTokenError } from '@/lib/oauth/credential-service'
import { CAPABILITY_RULES, refuseCapability } from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { isRefused } from '@/lib/permission-groups/exemption-use.server'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { getUserPermissionAccessForOrganization } from '@/lib/permission-groups/resolve.server'
import {
  connectorAuthModeLabel,
  connectorUsesCredential,
  getConnectorApiKeyConfig,
  isConnectorCredentialTypeAllowed,
} from '@/connectors/auth'
import { discoveryReference } from '@/connectors/gitlab/permission-config/discovery'
import { changesKeyDestination } from '@/connectors/key-destination'
import { getConnectorMeta } from '@/connectors/registry'
import type { ConnectorAuthConfig } from '@/connectors/types'
import { PER_MEMBER_LISTING_CONTEXT } from '@/connectors/utils'

interface KnowledgeConnectorApplicationInput {
  assertedWorkspaceId?: string
  assertedOrganizationId?: string
  source?: KnowledgeOperationSource
}

export interface ListKnowledgeConnectorsInput extends KnowledgeConnectorApplicationInput {
  knowledgeBaseId: string
  sortBy?: 'connectorType' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  /** `restorable` lists disconnected connectors whose documents can still be restored. */
  state?: 'live' | 'restorable'
  /** Resolve `keptDocumentRetentionHours` for the removal dialog; other callers skip the lookup. */
  withRemovalRetention?: boolean
}

export interface ReadKnowledgeConnectorInput extends KnowledgeConnectorApplicationInput {
  knowledgeBaseId: string
  connectorId: string
}

export interface CreateKnowledgeConnectorInput extends KnowledgeConnectorApplicationInput {
  knowledgeBaseId: string
  connectorType: string
  credentialId?: string
  apiKey?: string
  permissionConfig?: ConnectorPermissionConfig
  sourceConfig: Record<string, unknown>
  syncIntervalMinutes: number
  /**
   * How the connector derives document access; admin only for anything but
   * `workspace`. Defaults to `workspace`.
   */
  accessMode?: ConnectorAccessMode
  /** Trusted Search setup requests reuse an identical source within the locked insert transaction. */
  reuseSearchSource?: boolean
  resolveBillingAttribution?(workspaceId: string): Promise<BillingAttributionSnapshot>
}

export interface UpdateKnowledgeConnectorInput extends KnowledgeConnectorApplicationInput {
  connectorId: string
  updates: {
    apiKey?: string
    permissionConfig?: ConnectorPermissionConfig
    sourceConfig?: Record<string, unknown>
    syncIntervalMinutes?: number
    status?: 'active' | 'paused'
  }
  resolveBillingAttribution?(workspaceId: string): Promise<BillingAttributionSnapshot>
}

export interface DeleteKnowledgeConnectorInput extends KnowledgeConnectorApplicationInput {
  connectorId: string
  deleteDocuments?: boolean
}

export interface RestoreKnowledgeConnectorInput extends KnowledgeConnectorApplicationInput {
  connectorId: string
  knowledgeBaseId?: string
}

export interface SyncKnowledgeConnectorInput extends KnowledgeConnectorApplicationInput {
  connectorId: string
  rehydrate?: boolean
  resolveBillingAttribution?(workspaceId: string): Promise<BillingAttributionSnapshot>
}

export interface ListKnowledgeConnectorDocumentsInput extends ReadKnowledgeConnectorInput {
  filter?: ConnectorDocumentFilter
  search?: string
  failedOnly?: boolean
  includeExcluded?: boolean
  limit?: number
  offset?: number
}

export interface UpdateKnowledgeConnectorDocumentsInput extends ReadKnowledgeConnectorInput {
  operation: 'restore' | 'exclude'
  documentIds: string[]
}

const CONNECTOR_ALLOWLIST_RULE = CAPABILITY_RULES['knowledge.connectors']

/**
 * Refuses a connector the caller's permission group has not sanctioned.
 *
 * A connector pulls a whole external corpus into the workspace, so which source
 * a member may attach is a per-request decision — the authorization funnel
 * applies an operation's capability knowing only the principal, the workspace
 * and the operation, and never sees `connectorType`. Hence the assertion here,
 * ahead of the write, rather than a `capability` on `knowledge.connectors.create`.
 *
 * No-op when no permission group governs the caller, which is what keeps
 * non-enterprise and ungoverned organizations unaffected.
 *
 * A permission group is a membership of users, so an actorless caller — a
 * schedule, or a webhook with no external subject — resolves no group and
 * passes through, exactly as the authorization funnel treats one. Requiring a
 * subject here would turn every scheduled connector sync into a 500 rather than
 * a refusal anyone could act on.
 *
 * Refused through {@link refuseCapability} so the sentence reads exactly like
 * every other capability refusal. The error it throws is a
 * `ForbiddenOperationError` carrying this rule's own detail code, so the status
 * and error contract are the ones this already raised.
 */
export async function assertConnectorTypeAllowed(
  principal: Principal,
  scope: ResourceScope,
  connectorType: string
): Promise<void> {
  const userId = resolvePrincipalSubjectUserId(principal)
  if (!userId) return
  const grants = principalHoldsGrants(principal, userId)
  const access =
    scope.kind === 'organization'
      ? await getUserPermissionAccessForOrganization(scope.organizationId, grants ? userId : null)
      : await resolvePermissionGroupAccess(userId, scope.workspaceId, undefined, { grants })
  const refused = isRefused(access, 'knowledge.connectors', (config) =>
    CONNECTOR_ALLOWLIST_RULE.deniedBy(config, connectorType)
  )
  if (refused) refuseCapability('knowledge.connectors')
}

export function requireSuccessfulOutcome<T extends object>(
  outcome: KnowledgeOrchestrationResult<T>,
  fallback: string
): asserts outcome is { success: true } & T {
  if (outcome.success) return
  if (outcome.errorCode === 'internal') {
    throw new Error(fallback, { cause: new Error(outcome.error) })
  }
  throw new OrchestrationError(outcome.errorCode, outcome.error)
}

function connectorTarget(context: ActiveKnowledgeResourceBaseContext) {
  return {
    id: context.knowledgeBaseId,
    name: context.knowledgeBase.name,
    isSearchIndex: context.knowledgeBase.isSearchIndex,
    workspaceId: context.workspaceId ?? null,
    organizationId: context.organizationId ?? null,
  }
}

async function resolveAuthorizedConnectorCredentialIdentity(input: {
  principal: Principal
  requestId: string
  credentialId: string
  workspaceId?: string
  organizationId?: string
  actingUserId: string
  service?: ServiceProviderIdentity
  auth: ConnectorAuthConfig
  accessMode: string
}) {
  const credential = await requireConnectorCredential({
    ...input,
    scope: resourceScopeFromOwner(input),
  })
  if (
    input.service &&
    (!credential.providerId ||
      !credentialProviderMatchesService(credential.providerId, input.service))
  ) {
    throw new OrchestrationError(
      'validation',
      'Credential belongs to another service. Select a credential for the connector’s own provider.'
    )
  }
  const identity = await resolveCredentialTokenIdentity(
    input.credentialId,
    resourceScopeFromOwner(input)
  )
  if (identity && !isConnectorCredentialTypeAllowed(input.auth, input.accessMode, identity.kind)) {
    throw new OrchestrationError(
      'validation',
      'Administrator syncing requires a service account. Select one in source settings or use member accounts.'
    )
  }
  return identity
}

/**
 * The access token a connector syncs with, once the caller may use the
 * credential in this workspace. Pass `service` to also refuse a credential
 * of another provider.
 */
export async function resolveConnectorCredentialAccessToken(input: {
  principal: Principal
  credentialId: string
  workspaceId?: string
  organizationId?: string
  actingUserId: string
  requestId: string
  service?: ServiceProviderIdentity
  /** The connector the credential is being resolved for, so it mints exactly as a sync would. */
  auth: ConnectorAuthConfig
  accessMode: ConnectorAccessMode
  sourceConfig: Record<string, unknown>
}): Promise<ConnectorAccessToken | null> {
  const identity = await resolveAuthorizedConnectorCredentialIdentity(input)
  if (!identity) return null
  return resolveConnectorValidationAccessToken({
    auth: input.auth,
    accessMode: input.accessMode,
    connector: { credentialId: input.credentialId, encryptedApiKey: null },
    userId: identity.kind === 'oauth' ? identity.userId : input.actingUserId,
    requestId: input.requestId,
    scope: resourceScopeFromOwner(input),
    sourceConfig: input.sourceConfig,
  })
}

/** Exposes actionable credential refusals without returning raw provider payloads. */
function rethrowConnectorCredentialError(error: unknown): never {
  if (error instanceof ConnectorAwsCredentialError && !error.transient) {
    throw new OrchestrationError('validation', error.message)
  }
  if (error instanceof ServiceAccountTokenError && [400, 401, 403].includes(error.statusCode)) {
    let message: string
    switch (error.errorCode) {
      case 'unauthorized_client':
        message =
          "Google rejected service-account authorization (unauthorized_client). In Google Admin, authorize the JSON key's numeric client ID with the exact domain-wide delegation scopes in this connector's service-account setup section. Verify the delegated user's Workspace email and allow time for recent delegation changes to propagate."
        break
      case 'invalid_grant':
        message =
          "Google rejected the service-account grant (invalid_grant). Check that the JSON key is valid and the delegated user's primary Workspace email is correct."
        break
      case 'invalid_scope':
        message =
          "Google rejected the service-account scopes (invalid_scope). In Google Admin, authorize the exact domain-wide delegation scopes in this connector's service-account setup section."
        break
      case 'access_denied':
        message =
          'Google denied service-account access (access_denied). Ask your Workspace administrator to check API access policies and domain-wide delegation.'
        break
      default:
        throw error
    }
    throw new OrchestrationError('validation', message)
  }
  rethrowGitHubInstallationSourceError(error)
}

/** Applies setup error handling to initial tokens and later delegated user probes. */
async function resolveConnectorValidationAccessToken(
  params: Parameters<typeof resolveConnectorAccessToken>[0]
): Promise<ConnectorAccessToken | null> {
  const resolved = await resolveConnectorAccessToken(params).catch(rethrowConnectorCredentialError)
  const getDelegatedAccessToken = resolved?.getDelegatedAccessToken
  if (!resolved || !getDelegatedAccessToken) return resolved
  return {
    ...resolved,
    getDelegatedAccessToken: (subject, signal) =>
      (signal ? getDelegatedAccessToken(subject, signal) : getDelegatedAccessToken(subject)).catch(
        rethrowConnectorCredentialError
      ),
  }
}

export async function validateConnectorSourceConfig(input: {
  principal: Principal
  connector: KnowledgeConnectorRow
  sourceConfig: Record<string, unknown>
  workspaceId?: string
  organizationId?: string
  actingUserId: string
  requestId: string
  permissionChange?: PreparedConnectorPermissions
  isSearchIndex: boolean
}): Promise<SourceConfigRejection | null> {
  const accessMode = input.connector.accessMode
  if (!isConnectorAccessMode(accessMode)) {
    return { message: 'Unsupported connector access mode', errorCode: 'validation' }
  }
  const { CONNECTOR_REGISTRY } = await import('@/connectors/registry.server')
  const connectorConfig = CONNECTOR_REGISTRY[input.connector.connectorType]
  if (!connectorConfig) {
    return {
      message: `Unknown connector type: ${input.connector.connectorType}`,
      errorCode: 'validation',
    }
  }
  /**
   * A mirroring connector must keep naming whose eyes it crawls through: a
   * config edit that blanked the administrator would mint a token with no
   * subject and silently stop mirroring on the next run.
   */
  if (mirrorsSourceAcls(input.connector.accessMode)) {
    try {
      await assertConnectorMirrorsSourceAcls(
        connectorConfig,
        input.sourceConfig,
        resourceScopeFromOwner(input)
      )
    } catch (error) {
      if (error instanceof OrchestrationError) {
        return { message: error.message, errorCode: error.code }
      }
      throw error
    }
  }

  /**
   * The user the token resolves under: whoever owns the OAuth account behind
   * the credential, since token reads are scoped to `account.userId`. An API
   * key and a service account both ignore it.
   */
  let tokenUserId = input.actingUserId
  const apiKeyConfig = getConnectorApiKeyConfig(connectorConfig.auth)
  if (!connectorUsesCredential(connectorConfig.auth, input.connector)) {
    if (!input.connector.encryptedApiKey && !apiKeyConfig?.optional) {
      return {
        message: 'API key not found. Please reconfigure the connector.',
        errorCode: 'validation',
      }
    }
    if (
      input.connector.encryptedApiKey &&
      !input.permissionChange?.encryptedApiKey &&
      changesKeyDestination(
        apiKeyConfig?.keyDestination,
        input.connector.sourceConfig as Record<string, unknown>,
        input.sourceConfig
      )
    ) {
      return {
        message:
          'The saved key only works with the server it was added for. To use a different server, add it as a new source.',
        errorCode: 'validation',
      }
    }
  } else {
    if (!input.connector.credentialId) {
      return {
        message: 'OAuth credential not found. Please reconfigure the connector.',
        errorCode: 'validation',
      }
    }
    const identity = await resolveAuthorizedConnectorCredentialIdentity({
      principal: input.principal,
      requestId: input.requestId,
      credentialId: input.connector.credentialId,
      workspaceId: input.workspaceId,
      organizationId: input.organizationId,
      actingUserId: input.actingUserId,
      auth: connectorConfig.auth,
      accessMode: input.connector.accessMode,
    })
    if (!identity) {
      return {
        message: input.organizationId
          ? 'Credential is no longer usable in this organization. Please reconnect it.'
          : 'Credential is no longer usable in this workspace. Please reconnect it.',
        errorCode: 'validation',
      }
    }
    if (identity.kind === 'oauth') tokenUserId = identity.userId
  }

  const resolved = await resolveConnectorValidationAccessToken({
    auth: connectorConfig.auth,
    accessMode,
    connector: input.connector,
    userId: tokenUserId,
    requestId: input.requestId,
    scope: resourceScopeFromOwner(input),
    sourceConfig: input.sourceConfig,
  })
  if (!resolved) {
    return {
      message: 'Failed to refresh access token. Please reconnect your account.',
      errorCode: 'unauthorized',
    }
  }

  const validationContext = {
    ...syncContextForToken(resolved),
    isSearchIndex: input.isSearchIndex === true,
    mirrorsSourceAcls: mirrorsSourceAcls(input.connector.accessMode),
    ...(input.connector.accessMode === 'members' ? PER_MEMBER_LISTING_CONTEXT : {}),
  }
  if (validationContext.mirrorsSourceAcls) {
    if (input.permissionChange) {
      input.permissionChange.populateSyncContext(validationContext, input.connector.id)
    } else {
      await connectorConfig.permissionConfig?.populateSyncContext(
        input.connector.id,
        validationContext
      )
    }
  }
  const secrets = connectorTokenSecrets(resolved)
  const validation = await connectorConfig
    .validateConfig(resolved.accessToken, input.sourceConfig, validationContext)
    .catch((error: unknown) => {
      const sanitized = toError(error)
      sanitized.message = redactKnownSensitiveValues(sanitized.message, secrets)
      throw sanitized
    })
  return validation.valid
    ? null
    : {
        message: redactKnownSensitiveValues(
          validation.error || 'Invalid source configuration',
          secrets
        ),
        errorCode: 'validation',
      }
}

export const listKnowledgeConnectors = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listConnectors,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: ListKnowledgeConnectorsInput
  }) => resolveActiveKnowledgeResourceContext(input, principal),
  async execute({ principal, input, context }) {
    const sortOrder = input.sortOrder === 'asc' ? asc : desc
    const sortColumn =
      input.sortBy === 'connectorType'
        ? knowledgeConnector.connectorType
        : input.sortBy === 'updatedAt'
          ? knowledgeConnector.updatedAt
          : knowledgeConnector.createdAt
    const orderedQuery = db
      .select()
      .from(knowledgeConnector)
      .where(
        and(
          eq(knowledgeConnector.knowledgeBaseId, context.knowledgeBaseId),
          input.state === 'restorable' ? connectorIsRestorable() : connectorIsLive()
        )
      )
      .orderBy(sortOrder(sortColumn), sortOrder(knowledgeConnector.id))
    const offset = input.offset ?? 0
    const rows =
      input.limit === undefined
        ? await orderedQuery
        : await orderedQuery.limit(input.limit + 1).offset(offset)
    const hasMore = input.limit !== undefined && rows.length > input.limit
    const page = input.limit === undefined ? rows : rows.slice(0, input.limit)
    const permissionSummaries = await readConnectorPermissionSummaries(page)
    const viewerUserId = principal.kind === 'session' ? principal.userId : null
    const memberships =
      viewerUserId && (context.workspaceId || context.organizationId)
        ? await resolveViewerConnectorMemberships({
            userId: viewerUserId,
            workspaceId: context.workspaceId,
            organizationId: context.organizationId,
            connectors: page,
          })
        : new Map<string, ViewerConnectorMembership>()
    const keptDocumentRetentionHours =
      !input.withRemovalRetention || input.state === 'restorable' || page.length === 0
        ? null
        : await resolveDetachedDocumentRetentionHours({
            workspaceId: context.workspaceId ?? null,
            organizationId: context.organizationId ?? null,
          })
    return {
      connectors: page.map((row) => {
        const rest = withoutSecret(row)
        return {
          ...rest,
          permissionConfig: permissionSummaries.get(rest.id),
          viewerMembership: memberships.get(rest.id) ?? null,
          keptDocumentRetentionHours:
            rest.accessMode === 'workspace' ? keptDocumentRetentionHours : null,
        }
      }),
      hasMore,
      offset,
      limit: input.limit ?? page.length,
    }
  },
})

export const readKnowledgeConnector = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.readConnector,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: ReadKnowledgeConnectorInput
  }) => resolveActiveKnowledgeConnectorContext(input, principal),
  async execute({ principal, context }) {
    const connector = await getKnowledgeConnector(context.knowledgeBaseId, context.connectorId)
    if (!connector) throw new OrchestrationError('not_found', 'Connector not found')
    const dormantSearchIndexConnector = !requiresConnectorIndexing(
      context.knowledgeBase.isSearchIndex
    )
    const [syncLogs, memberSyncLogs, members] = await Promise.all([
      dormantSearchIndexConnector
        ? []
        : db
            .select()
            .from(knowledgeConnectorSyncLog)
            .where(eq(knowledgeConnectorSyncLog.connectorId, context.connectorId))
            .orderBy(desc(knowledgeConnectorSyncLog.startedAt))
            .limit(10),
      dormantSearchIndexConnector
        ? []
        : db
            .select()
            .from(knowledgeConnectorMemberSyncLog)
            .where(eq(knowledgeConnectorMemberSyncLog.connectorId, context.connectorId))
            .orderBy(desc(knowledgeConnectorMemberSyncLog.startedAt))
            .limit(10),
      !dormantSearchIndexConnector && connector.accessMode === 'members'
        ? summarizeConnectorMembers(context.connectorId, connector.syncIntervalMinutes)
        : { active: 0, suspended: 0, stale: 0 },
    ])
    const connectorData = withoutSecret(connector)
    const viewerUserId = principal.kind === 'session' ? principal.userId : null
    const memberships =
      viewerUserId && (context.workspaceId || context.organizationId)
        ? await resolveViewerConnectorMemberships({
            userId: viewerUserId,
            workspaceId: context.workspaceId,
            organizationId: context.organizationId,
            connectors: [connector],
          })
        : new Map<string, ViewerConnectorMembership>()
    return {
      connector: {
        ...connectorData,
        permissionConfig: await readConnectorPermissionSummary(
          connector.connectorType,
          connector.id
        ),
        viewerMembership: memberships.get(connector.id) ?? null,
        syncLogs,
        memberSyncLogs,
        members,
      },
    }
  },
})

/**
 * How many members a connector has in each state, for the settings surface.
 * Stale mirrors the scheduler's sweep window: an active member whose last
 * complete listing is older than `max(24 h, 2 × interval)`.
 */
async function summarizeConnectorMembers(
  connectorId: string,
  syncIntervalMinutes: number
): Promise<{ active: number; suspended: number; stale: number }> {
  const staleWindowMs = Math.max(
    MEMBER_OBSERVATION_STALE_AFTER_HOURS * 60 * 60 * 1000,
    2 * syncIntervalMinutes * 60 * 1000
  )
  const staleCutoff = new Date(Date.now() - staleWindowMs)
  const [row] = await db
    .select({
      active: sql<number>`count(*) FILTER (WHERE ${knowledgeConnectorMember.status} = 'active')::int`,
      suspended: sql<number>`count(*) FILTER (WHERE ${knowledgeConnectorMember.status} <> 'active')::int`,
      stale: sql<number>`count(*) FILTER (WHERE ${knowledgeConnectorMember.status} = 'active' AND ${or(
        isNull(knowledgeConnectorMember.lastCompleteListingAt),
        lt(knowledgeConnectorMember.lastCompleteListingAt, staleCutoff)
      )})::int`,
    })
    .from(knowledgeConnectorMember)
    .where(eq(knowledgeConnectorMember.connectorId, connectorId))
  return { active: row?.active ?? 0, suspended: row?.suspended ?? 0, stale: row?.stale ?? 0 }
}

/** Whole-value `$NAME`, the shell-style spelling of a secret reference that is never resolved. */
const SHELL_STYLE_SECRET_PATTERN = /^\$([A-Za-z_][A-Za-z0-9_]*)$/

/**
 * Rejects an API key spelled `$NAME` when the caller has a secret named `NAME`, so the literal
 * reference is not sent to the provider and stored as the key. A `$`-prefixed value that names no
 * secret passes through, since password-style keys (SFTP, ServiceNow) can legitimately look alike.
 */
async function rejectShellStyleSecretReference(
  apiKey: string,
  principal: Principal,
  workspaceId: string | undefined
): Promise<void> {
  const name = apiKey.trim().match(SHELL_STYLE_SECRET_PATTERN)?.[1]
  if (!name) return
  const userId = resolvePrincipalSubjectUserId(principal)
  if (!userId) return
  const variables = await resolveEffectiveEnvironmentVariables(userId, workspaceId, [name])
  if (!Object.hasOwn(variables, name)) return
  throw new OrchestrationError(
    'validation',
    `Secret references use {{${name}}}, not $${name}. Pass apiKey as "{{${name}}}" to use the secret.`
  )
}

/** Resolves a secret reference at setup time; the connector stores an encrypted token snapshot. */
export async function resolveConnectorApiKey(
  apiKey: string | undefined,
  principal: Principal,
  workspaceId: string | undefined
): Promise<string | undefined> {
  if (apiKey === undefined) return undefined
  const name = parseExactEnvironmentReference(apiKey.trim())
  if (!name) {
    await rejectShellStyleSecretReference(apiKey, principal, workspaceId)
    return apiKey
  }
  const value = await resolvePrincipalEnvironmentVariable(principal, workspaceId, name)
  if (!value) {
    throw new OrchestrationError('validation', `Secret "${name}" is unavailable or empty`)
  }
  return value
}

async function executeCreateKnowledgeConnector({
  principal,
  input,
  context,
  request,
}: {
  principal: Principal
  input: CreateKnowledgeConnectorInput
  context: ActiveKnowledgeResourceBaseContext
  request?: OrchestrationRequestContext
}) {
  const requestId = generateRequestId()
  const scope = resourceScopeFromOwner(context)
  const owner = resourceScopeFields(scope)
  const workspaceId = context.workspaceId
  const actingUserId = resolveKnowledgeAttributedUserId(principal, context)
  // permission-group-enforced: knowledge.connectors — needs the request's connector id, which the funnel never sees
  await assertConnectorTypeAllowed(principal, scope, input.connectorType)
  const connectorMeta = getConnectorMeta(input.connectorType)
  if (!connectorMeta) {
    throw new OrchestrationError('validation', `Unknown connector type: ${input.connectorType}`)
  }
  /** Defaults apply only here, at creation, so an existing connector never changes meaning. */
  const requestedSourceConfig = { ...connectorMeta.defaultSourceConfig, ...input.sourceConfig }
  if (!supportsConnectorAccessMode(connectorMeta, input.accessMode ?? 'workspace')) {
    throw new OrchestrationError(
      'validation',
      `${connectorMeta.name} requires source permission access.`
    )
  }
  if (
    input.apiKey &&
    (!getConnectorApiKeyConfig(connectorMeta.auth) || input.accessMode === 'members')
  ) {
    throw new OrchestrationError('validation', 'This connection method requires an OAuth account')
  }
  if (input.apiKey && input.credentialId) {
    throw new OrchestrationError('validation', 'Choose either an OAuth account or an API key')
  }
  /** A key connector's saved credential must be of its declared service, as on an access update. */
  const savedCredentialService =
    connectorMeta.auth.mode === 'apiKey' && connectorMeta.auth.savedCredential && input.credentialId
      ? requireConnectorCredentialService(connectorMeta)
      : undefined
  if (
    context.knowledgeBase.isSearchIndex &&
    (!connectorMeta.search || !input.accessMode || input.accessMode === 'workspace')
  ) {
    throw new OrchestrationError(
      'validation',
      'Search sources must support per-person access or source permissions'
    )
  }
  let membersBinding: ResolvedMembersBinding | undefined
  if (input.accessMode && input.accessMode !== 'workspace') {
    /**
     * Every mode but `workspace` decides whose data the workspace indexes —
     * members mode grants the connector every enrolled member's credential,
     * admin mode indexes a whole source through an administrator's eyes — so
     * both take the admin role, even though creating a connector does not.
     */
    const subjectUserId = resolvePrincipalSubjectUserId(principal)
    if (context.workspaceId === undefined && !context.organizationId) {
      throw new OrchestrationError(
        'validation',
        'Permission-scoped access needs a workspace knowledge base'
      )
    }
    if (!subjectUserId) {
      throw new OrchestrationError('forbidden', 'Permission-scoped access needs a signed-in admin')
    }
    if (context.organizationId)
      await requireOrganizationMembership(
        principal,
        context.organizationId,
        'admin',
        'knowledge.use'
      )
    else if (context.workspaceId) await requireCurrentHumanRole(subjectUserId, context, 'admin')

    if (input.accessMode === 'admin') {
      await assertConnectorMirrorsSourceAcls(connectorMeta, requestedSourceConfig, scope)
      if (connectorMeta.requiresMemberIdentity) {
        await requireKnowledgeMemberAccessAvailable(owner)
        await provisionKnowledgeConnectorMembersBinding({
          ...owner,
          connectorMeta,
          userId: subjectUserId,
        })
      }
    } else {
      membersBinding = await resolveKnowledgeConnectorMembersBinding({
        ...owner,
        connectorMeta,
        actingUserId: subjectUserId,
        sourceConfig: requestedSourceConfig,
      })
    }
  }
  const sourceConfig = await prepareGitHubInstallationSource({
    principal,
    requestId,
    workspaceId: context.workspaceId,
    connectorType: input.connectorType,
    credentialId: input.credentialId,
    organizationId: context.organizationId,
    isSearchIndex: context.knowledgeBase.isSearchIndex === true,
    accessMode: input.accessMode ?? 'workspace',
    actingUserId,
    sourceConfig: membersBinding?.sourceConfig ?? requestedSourceConfig,
  })
  if (membersBinding) membersBinding = { ...membersBinding, sourceConfig }
  const apiKey = await resolveConnectorApiKey(input.apiKey, principal, workspaceId)
  const permissionChange = input.permissionConfig
    ? await prepareConnectorPermissions(input.connectorType, {
        isSearchIndex: context.knowledgeBase.isSearchIndex === true,
        accessMode: input.accessMode ?? 'workspace',
        sourceConfig,
        permissionConfig: input.permissionConfig,
        discovery: discoveryReference(
          principal,
          {
            organizationId: context.organizationId,
            discoveryId: input.permissionConfig.discoveryId,
            expectedRevision: input.permissionConfig.expectedRevision,
          },
          'setup'
        ),
        apiKey,
      })
    : undefined
  const outcome = await performCreateKnowledgeConnector({
    knowledgeBase: connectorTarget(context),
    connectorType: input.connectorType,
    credentialId: input.credentialId,
    apiKey,
    permissionChange,
    /** Members mode stores the config with its listing caps cleared. */
    sourceConfig,
    syncIntervalMinutes: input.syncIntervalMinutes,
    membersBinding,
    accessMode: input.accessMode,
    reuseSearchSource: input.reuseSearchSource,
    resolveBillingAttribution: () =>
      (workspaceId ? input.resolveBillingAttribution?.(workspaceId) : undefined) ??
      resolveKnowledgeBillingAttribution(principal, context),
    resolveAccessToken: (credentialId) =>
      resolveConnectorCredentialAccessToken({
        principal,
        credentialId,
        ...owner,
        actingUserId,
        requestId,
        ...(savedCredentialService ? { service: savedCredentialService } : {}),
        auth: connectorMeta.auth,
        accessMode: input.accessMode ?? 'workspace',
        sourceConfig,
      }),
    userId: actingUserId,
    source: input.source ?? 'agent',
    requestId,
    request,
    recordSemanticAudit: false,
    recordProductAnalytics: false,
  })
  requireSuccessfulOutcome(outcome, 'Knowledge connector creation failed')
  return {
    connector: {
      ...outcome.connector,
      permissionConfig: await readConnectorPermissionSummary(
        outcome.connector.connectorType,
        outcome.connector.id
      ),
    },
    workspaceId,
    ...(outcome.reused ? { reused: true } : {}),
  }
}

export const createKnowledgeConnector = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.createConnector,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: CreateKnowledgeConnectorInput
  }) => resolveActiveKnowledgeResourceContext(input, principal),
  execute: (args) => executeCreateKnowledgeConnector(args),
  projectAudit: ({ input, context, result }) =>
    result.reused
      ? []
      : {
          action: AuditAction.CONNECTOR_CREATED,
          resourceType: AuditResourceType.CONNECTOR,
          resourceId: result.connector.id,
          resourceName: result.connector.connectorType,
          description: `Created ${result.connector.connectorType} connector for knowledge base "${context.knowledgeBase.name}"`,
          metadata: {
            source: input.source,
            knowledgeBaseId: context.knowledgeBaseId,
            knowledgeBaseName: context.knowledgeBase.name,
            connectorType: result.connector.connectorType,
            syncIntervalMinutes: result.connector.syncIntervalMinutes,
            authMode: connectorAuthModeLabel(
              getConnectorMeta(result.connector.connectorType)?.auth.mode ?? 'oauth',
              Boolean(result.connector.credentialId)
            ),
            accessMode: result.connector.accessMode,
          },
        },
})

/**
 * Deliberately not gated by `knowledge.connectors`: an update may change the
 * source config, sync interval or status, never the connector type. The
 * sanctioned-source decision was made when the connector was created, and
 * re-asserting it here would strand an existing connector — including the
 * ability to pause it — the moment an admin narrowed the allowlist.
 */
export const updateKnowledgeConnector = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.updateConnector,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: UpdateKnowledgeConnectorInput
  }) => resolveActiveKnowledgeConnectorContext(input, principal),
  async execute({ principal, input, context, request }) {
    const requestId = generateRequestId()
    const actingUserId = resolveKnowledgeAttributedUserId(principal, context)
    const { apiKey, permissionConfig, ...updates } = input.updates
    let permissionChange: PreparedConnectorPermissions | undefined
    let expectedUpdatedAt: Date | undefined
    if (
      permissionConfig ||
      apiKey !== undefined ||
      (updates.sourceConfig !== undefined &&
        (await hasConnectorPermissionConfig(context.connector.connectorType)))
    ) {
      if (permissionConfig || apiKey !== undefined) {
        const subjectUserId = resolvePrincipalSubjectUserId(principal)
        if (!subjectUserId)
          throw new OrchestrationError(
            'forbidden',
            'Permission settings require a signed-in administrator.'
          )
        if (context.organizationId)
          await requireOrganizationMembership(
            principal,
            context.organizationId,
            'admin',
            'knowledge.use'
          )
        else if (context.workspaceId) await requireCurrentHumanRole(subjectUserId, context, 'admin')
      }
      const connector = await getKnowledgeConnector(context.knowledgeBaseId, context.connectorId)
      if (!connector) throw new OrchestrationError('not_found', 'Connector not found')
      expectedUpdatedAt = connector.updatedAt
      permissionChange = await prepareConnectorPermissions(connector.connectorType, {
        isSearchIndex: context.knowledgeBase.isSearchIndex === true,
        accessMode: connector.accessMode,
        sourceConfig: updates.sourceConfig ?? (connector.sourceConfig as Record<string, unknown>),
        permissionConfig,
        apiKey: await resolveConnectorApiKey(apiKey, principal, context.workspaceId),
        existing: connector,
        discovery: discoveryReference(
          principal,
          {
            organizationId: context.organizationId,
            sourceId: connector.id,
            discoveryId: permissionConfig?.discoveryId,
            expectedRevision: permissionConfig?.expectedRevision,
          },
          'setup'
        ),
      })
      if (permissionChange && !permissionConfig && apiKey === undefined) {
        const subjectUserId = resolvePrincipalSubjectUserId(principal)
        if (!subjectUserId)
          throw new OrchestrationError(
            'forbidden',
            'Permission settings require a signed-in administrator.'
          )
        if (context.organizationId)
          await requireOrganizationMembership(
            principal,
            context.organizationId,
            'admin',
            'knowledge.use'
          )
        else if (context.workspaceId) await requireCurrentHumanRole(subjectUserId, context, 'admin')
      }
    }
    const outcome = await performUpdateKnowledgeConnector({
      knowledgeBase: connectorTarget(context),
      connectorId: context.connectorId,
      updates,
      permissionChange,
      expectedUpdatedAt,
      prepareSourceConfig: (connector, sourceConfig) =>
        prepareGitHubInstallationSource({
          principal,
          requestId,
          workspaceId: context.workspaceId,
          connectorType: connector.connectorType,
          credentialId: connector.credentialId,
          organizationId: context.organizationId,
          isSearchIndex: context.knowledgeBase.isSearchIndex === true,
          accessMode: connector.accessMode,
          actingUserId,
          sourceConfig,
          previousConfig: connector.sourceConfig as Record<string, unknown>,
        }),
      resolveBillingAttribution: () => {
        const workspaceId = context.workspaceId
        return (
          (workspaceId ? input.resolveBillingAttribution?.(workspaceId) : undefined) ??
          resolveKnowledgeBillingAttribution(principal, context)
        )
      },
      validateSourceConfig: (connector, sourceConfig) => {
        const owner = resourceScopeFields(resourceScopeFromOwner(context))
        return validateConnectorSourceConfig({
          isSearchIndex: context.knowledgeBase.isSearchIndex === true,
          principal,
          connector: permissionChange?.encryptedApiKey
            ? { ...connector, encryptedApiKey: permissionChange.encryptedApiKey }
            : connector,
          permissionChange,
          sourceConfig,
          ...owner,
          actingUserId,
          requestId,
        })
      },
      userId: actingUserId,
      source: input.source ?? 'agent',
      requestId,
      request,
      recordSemanticAudit: false,
    })
    requireSuccessfulOutcome(outcome, 'Knowledge connector update failed')
    return {
      connector: {
        ...outcome.connector,
        permissionConfig: await readConnectorPermissionSummary(
          outcome.connector.connectorType,
          outcome.connector.id
        ),
      },
    }
  },
  projectAudit: ({ input, context, result }) => ({
    action: AuditAction.CONNECTOR_UPDATED,
    resourceType: AuditResourceType.CONNECTOR,
    resourceId: result.connector.id,
    resourceName: result.connector.connectorType,
    description: `Updated connector for knowledge base "${context.knowledgeBase.name}"`,
    metadata: {
      source: input.source,
      knowledgeBaseId: context.knowledgeBaseId,
      knowledgeBaseName: context.knowledgeBase.name,
      connectorType: result.connector.connectorType,
      updatedFields: Object.keys(input.updates).filter(
        (key) => input.updates[key as keyof UpdateKnowledgeConnectorInput['updates']] !== undefined
      ),
      ...(input.updates.syncIntervalMinutes !== undefined && {
        syncIntervalMinutes: input.updates.syncIntervalMinutes,
      }),
      ...(input.updates.status !== undefined && { newStatus: input.updates.status }),
    },
  }),
})

export const deleteKnowledgeConnector = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.deleteConnector,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: DeleteKnowledgeConnectorInput
  }) => resolveActiveKnowledgeConnectorContext(input, principal),
  async execute({ principal, input, context, request }) {
    const outcome = await performDeleteKnowledgeConnector({
      knowledgeBase: connectorTarget(context),
      connectorId: context.connectorId,
      deleteDocuments: input.deleteDocuments,
      userId: resolveKnowledgeAttributedUserId(principal, context),
      source: input.source ?? 'agent',
      requestId: generateRequestId(),
      request,
      recordSemanticAudit: false,
      recordProductAnalytics: false,
    })
    requireSuccessfulOutcome(outcome, 'Knowledge connector deletion failed')
    return {
      knowledgeBaseId: context.knowledgeBaseId,
      workspaceId: context.workspaceId,
      connectorId: context.connectorId,
      connectorType: context.connector.connectorType,
      documentsDeleted: outcome.documentsDeleted,
      documentsKept: outcome.documentsKept,
      restorableUntil: outcome.restorableUntil,
    }
  },
  projectAudit: ({ input, context, result }) => ({
    action: AuditAction.CONNECTOR_DELETED,
    resourceType: AuditResourceType.CONNECTOR,
    resourceId: result.connectorId,
    resourceName: context.connector.connectorType,
    description: `Deleted connector from knowledge base "${context.knowledgeBase.name}"`,
    metadata: {
      source: input.source,
      knowledgeBaseId: context.knowledgeBaseId,
      knowledgeBaseName: context.knowledgeBase.name,
      connectorType: context.connector.connectorType,
      deleteDocuments: input.deleteDocuments ?? false,
      documentsDeleted: result.documentsDeleted,
      documentsKept: result.documentsKept,
      ...(result.restorableUntil ? { restorableUntil: result.restorableUntil.toISOString() } : {}),
    },
  }),
})

/**
 * Re-attaches a connector disconnected under a restore window, making its documents readable
 * again and syncing it on the scheduler's next pass. Gated by `knowledge.connectors` on the
 * persisted type like a manual sync, since restoring resumes pulling the external corpus.
 */
export const restoreKnowledgeConnector = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.restoreConnector,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: RestoreKnowledgeConnectorInput
  }) => resolveRestorableKnowledgeConnectorContext(input, principal),
  async execute({ principal, context }) {
    // permission-group-enforced: knowledge.connectors — needs the persisted connector type, which the funnel never sees
    await assertConnectorTypeAllowed(
      principal,
      resourceScopeFromOwner(context),
      context.connector.connectorType
    )
    const { restored, status } = await restoreDetachedConnector({
      knowledgeBaseId: context.knowledgeBaseId,
      connectorId: context.connectorId,
    })
    return {
      knowledgeBaseId: context.knowledgeBaseId,
      workspaceId: context.workspaceId,
      connectorId: context.connectorId,
      connectorType: context.connector.connectorType,
      restored,
      status,
    }
  },
  projectAudit: ({ input, context, result }) =>
    result.restored
      ? {
          action: AuditAction.CONNECTOR_RESTORED,
          resourceType: AuditResourceType.CONNECTOR,
          resourceId: result.connectorId,
          resourceName: context.connector.connectorType,
          description: `Restored connector on knowledge base "${context.knowledgeBase.name}"`,
          metadata: {
            source: input.source,
            knowledgeBaseId: context.knowledgeBaseId,
            knowledgeBaseName: context.knowledgeBase.name,
            connectorType: context.connector.connectorType,
          },
        }
      : [],
})

/**
 * Gated by `knowledge.connectors` on the *persisted* type, unlike
 * {@link updateKnowledgeConnector}: a manual sync is a fresh act by a person
 * pulling the external corpus in again, so an admin who has since removed the
 * source from the allowlist has withdrawn it. Pausing and deleting stay
 * available for the reason recorded on the update use case — nothing here
 * strands a connector, it only stops a member re-running the pull by hand.
 *
 * Only the manual path passes through this use case. The scheduled continuation
 * of an existing connector runs `executeSync` from the sync engine directly
 * (`background/knowledge-connector-sync.ts`) and is untouched, matching the
 * webhook precedent: passive continuation keeps running, a person re-initiating
 * it is gated. An actorless caller resolves no group and passes through, as
 * {@link assertConnectorTypeAllowed} documents.
 */
export const syncKnowledgeConnector = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.syncConnector,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: SyncKnowledgeConnectorInput
  }) => resolveActiveKnowledgeConnectorContext(input, principal),
  async execute({ principal, input, context, request }) {
    const workspaceId = context.workspaceId
    const scope = resourceScopeFromOwner(context)
    // permission-group-enforced: knowledge.connectors — needs the persisted connector type, which the funnel never sees
    await assertConnectorTypeAllowed(principal, scope, context.connector.connectorType)
    const outcome = await performSyncKnowledgeConnector({
      knowledgeBase: connectorTarget(context),
      connectorId: context.connectorId,
      resolveBillingAttribution: () =>
        (workspaceId ? input.resolveBillingAttribution?.(workspaceId) : undefined) ??
        resolveKnowledgeBillingAttribution(principal, context),
      rehydrate: input.rehydrate,
      userId: resolveKnowledgeAttributedUserId(principal, context),
      source: input.source ?? 'agent',
      requestId: generateRequestId(),
      request,
      recordSemanticAudit: false,
      recordProductAnalytics: false,
    })
    requireSuccessfulOutcome(outcome, 'Knowledge connector sync failed')
    return {
      knowledgeBaseId: context.knowledgeBaseId,
      workspaceId,
      ...(context.organizationId ? { organizationId: context.organizationId } : {}),
      connectorId: context.connectorId,
      connectorType: context.connector.connectorType,
    }
  },
  projectAudit: ({ input, context, result }) => ({
    action: AuditAction.CONNECTOR_SYNCED,
    resourceType: AuditResourceType.CONNECTOR,
    resourceId: result.connectorId,
    resourceName: context.connector.connectorType,
    description: `Triggered manual sync for connector on knowledge base "${context.knowledgeBase.name}"`,
    metadata: {
      source: input.source,
      knowledgeBaseId: context.knowledgeBaseId,
      knowledgeBaseName: context.knowledgeBase.name,
      connectorType: context.connector.connectorType,
      connectorStatus: context.connector.status,
      syncType: input.rehydrate ? 'manual-rehydrate' : 'manual',
    },
  }),
})

function connectorDocumentSelection(now: Date) {
  return {
    id: document.id,
    filename: document.filename,
    externalId: document.externalId,
    sourceUrl: document.sourceUrl,
    enabled: document.enabled,
    userExcluded: document.userExcluded,
    uploadedAt: document.uploadedAt,
    processingStatus: document.processingStatus,
    processingOutcome: documentProcessingOutcomeSelection(),
    processingStalled: stalledDocumentProcessingSelection(now),
    processingError: document.processingError,
  }
}

export const listKnowledgeConnectorDocuments = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listConnectorDocuments,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: ListKnowledgeConnectorDocumentsInput
  }) => resolveActiveKnowledgeConnectorContext(input, principal),
  async execute({ principal, input, context }) {
    const limit = input.limit ?? DEFAULT_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE
    const offset = input.offset ?? 0
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE
    ) {
      throw new OrchestrationError(
        'validation',
        `Connector document limit must be between 1 and ${MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_PAGE_SIZE}`
      )
    }
    if (!Number.isInteger(offset) || offset < 0) {
      throw new OrchestrationError(
        'validation',
        'Connector document offset must be a non-negative integer'
      )
    }
    const search = input.search?.trim()
    if (search && search.length > MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_SEARCH_LENGTH) {
      throw new OrchestrationError(
        'validation',
        `Connector document search must be at most ${MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_SEARCH_LENGTH} characters`
      )
    }
    const filter =
      input.filter ?? (input.failedOnly ? 'failed' : input.includeExcluded ? undefined : 'active')
    const scopeConditions = [
      eq(document.connectorId, context.connectorId),
      isNull(document.archivedAt),
      isNull(document.deletedAt),
      knowledgeAccessCondition(await context.access.get()),
    ] as const
    const searchCondition = search
      ? sql`${document.filename} ILIKE ${`%${escapeLikePattern(search)}%`} ESCAPE '\\'`
      : undefined
    const baseConditions = [...scopeConditions, searchCondition] as const
    const active = sql`${document.userExcluded} = false`
    const now = new Date()
    /** A stalled run reads as failed everywhere it is shown, so it is counted and filtered as one. */
    const failed = sql`(${failedDocumentCondition()} OR ${stalledDocumentProcessingSelection(now)})`
    /** One pass over the source's readable documents; excluded rows are scanned only when counted. */
    const [[counts], rows] = await Promise.all([
      db
        .select({
          active: sql<number>`count(*) FILTER (WHERE ${active})::int`,
          excluded: sql<number>`count(*) FILTER (WHERE ${document.userExcluded} = true)::int`,
          failed: sql<number>`count(*) FILTER (WHERE ${active} AND ${failed})::int`,
          skipped: sql<number>`count(*) FILTER (WHERE ${active} AND ${skippedDocumentCondition()})::int`,
        })
        .from(document)
        .where(
          and(
            ...baseConditions,
            input.filter || input.includeExcluded ? undefined : eq(document.userExcluded, false)
          )
        ),
      db
        .select(connectorDocumentSelection(now))
        .from(document)
        .where(
          and(
            ...baseConditions,
            filter ? eq(document.userExcluded, filter === 'excluded') : undefined,
            filter === 'failed' ? failed : undefined,
            filter === 'skipped' ? skippedDocumentCondition() : undefined
          )
        )
        .orderBy(asc(document.userExcluded), asc(document.filename), asc(document.id))
        .limit(limit + 1)
        .offset(offset),
    ])
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    const admitted = await admitKnowledgeDocuments(
      principal,
      page.map((row) => ({ id: row.id, value: row }))
    )
    return {
      documents: page.filter((row) => admitted.has(row.id)),
      counts: {
        active: counts?.active ?? 0,
        excluded: counts?.excluded ?? 0,
        failed: counts?.failed ?? 0,
        skipped: counts?.skipped ?? 0,
      },
      hasMore,
      offset,
      limit,
    }
  },
})

/**
 * An excluded image keeps its indexed text, and turning image attachments off
 * skips excluded rows so the exclusion survives turning them back on. Restoring
 * one while images are off would re-enable text the source no longer lists.
 *
 * Runs after the restore's document update in the same transaction, matching a
 * sync's lock order (documents, then a share lock on the connector). The share
 * lock holds off a concurrent change of the setting until the restore commits,
 * so that change queues removal of the restored image or this check sees it.
 */
async function assertImageRestoreAllowed(
  tx: DbTransaction,
  connector: { id: string; connectorType: string },
  restored: { mimeType: string }[]
) {
  const imageExtraction = getConnectorMeta(connector.connectorType)?.imageExtraction
  if (!imageExtraction || !restored.some((row) => SEMANTIC_IMAGE_MIME_TYPES.has(row.mimeType))) {
    return
  }
  const [stored] = await tx
    .select({ sourceConfig: knowledgeConnector.sourceConfig })
    .from(knowledgeConnector)
    .where(eq(knowledgeConnector.id, connector.id))
    .for('share')
  if (stored && !isImageExtractionEnabled(imageExtraction, toRecord(stored.sourceConfig))) {
    throw new OrchestrationError(
      'validation',
      'Turn on image attachments for this connector before restoring an image.'
    )
  }
}

export const updateKnowledgeConnectorDocuments = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.updateConnectorDocuments,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: UpdateKnowledgeConnectorDocumentsInput
  }) => resolveActiveKnowledgeConnectorContext(input, principal),
  async execute({ input, context }) {
    if (input.documentIds.length === 0) {
      throw new OrchestrationError('validation', 'At least one connector document is required')
    }
    if (input.documentIds.length > MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_MUTATION_ITEMS) {
      throw new OrchestrationError(
        'validation',
        `At most ${MAX_KNOWLEDGE_CONNECTOR_DOCUMENT_MUTATION_ITEMS} connector documents may be updated at once`
      )
    }
    const documentIds = [...new Set(input.documentIds)]
    const restoring = input.operation === 'restore'
    if (restoring && !requiresConnectorIndexing(context.knowledgeBase.isSearchIndex)) {
      throw new OrchestrationError('validation', 'This search index is inactive; use Sim Search.')
    }
    const access = await context.access.get()
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(document)
        .set({ userExcluded: !restoring, enabled: restoring })
        .where(
          and(
            eq(document.connectorId, context.connectorId),
            inArray(document.id, documentIds),
            eq(document.userExcluded, restoring),
            isNull(document.archivedAt),
            isNull(document.deletedAt),
            knowledgeAccessCondition(access)
          )
        )
        .returning({ id: document.id, mimeType: document.mimeType })
      if (restoring) await assertImageRestoreAllowed(tx, context.connector, rows)
      return rows
    })
    return {
      operation: input.operation,
      count: updated.length,
      documentIds: updated.map(({ id }) => id),
    }
  },
  projectAudit: ({ input, context, result }) => ({
    action:
      input.operation === 'restore'
        ? AuditAction.CONNECTOR_DOCUMENT_RESTORED
        : AuditAction.CONNECTOR_DOCUMENT_EXCLUDED,
    resourceType: AuditResourceType.CONNECTOR,
    resourceId: context.connectorId,
    description:
      input.operation === 'restore'
        ? `Restored ${result.count} excluded document(s) for knowledge base "${context.knowledgeBase.name}"`
        : `Excluded ${result.count} document(s) from knowledge base "${context.knowledgeBase.name}"`,
    metadata: {
      knowledgeBaseId: context.knowledgeBaseId,
      knowledgeBaseName: context.knowledgeBase.name,
      operation: input.operation,
      documentCount: result.count,
      documentIds: result.documentIds,
    },
  }),
})
