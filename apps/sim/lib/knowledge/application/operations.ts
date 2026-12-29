import type { OrganizationDelegatedPrincipal } from '@sim/auth/principal'
import type { PersonalApiKeyScope } from '@sim/db/personal-api-key-scopes'
import {
  type ApplicationOperation,
  assertOperationCapability,
} from '@/lib/core/application/operation'
import {
  defineOrganizationOperation,
  type OrganizationOperation,
} from '@/lib/core/application/organization-operation'
import {
  defineWorkspaceOperation,
  type WorkspaceOperation,
} from '@/lib/core/application/workspace-operation'
import { organizationSearchChatOperation } from '@/lib/knowledge/application/chat-operations'

export type ScopedKnowledgeOperation<O extends WorkspaceOperation = WorkspaceOperation> = O & {
  readonly organizationOperation: OrganizationOperation
}

/**
 * Services that may reach an operation's organization form, besides the organization Assistant:
 * Slack Search answers with search alone, and a workflow run searches and reads as its person.
 */
type OrganizationDelegatedServices = readonly OrganizationDelegatedPrincipal['serviceId'][]

interface KnowledgeOperationOptions {
  organizationDelegation?: 'allow' | 'deny'
  organizationDelegationAudience?: 'sim:knowledge' | 'sim:settings'
  organizationDelegatedServices?: OrganizationDelegatedServices
  /** The scopes a personal key reaches the organization form with; `search:read` for a search. */
  organizationPersonalApiKeyScopes?: readonly PersonalApiKeyScope[]
}

type AllowedKnowledgeDelegation = {
  organizationDelegation: 'allow'
  organizationDelegationAudience?: 'sim:knowledge' | 'sim:settings'
  organizationDelegatedServices?: OrganizationDelegatedServices
}
type DeniedKnowledgeDelegation = Pick<
  KnowledgeOperationOptions,
  'organizationPersonalApiKeyScopes'
> & { organizationDelegation?: 'deny' }
type ExplicitKnowledgeDelegation<O extends WorkspaceOperation> = ScopedKnowledgeOperation<O> & {
  readonly organizationDelegation: 'allow'
}
type OptionalKnowledgeDelegation<O extends WorkspaceOperation> = ScopedKnowledgeOperation<O> & {
  readonly organizationDelegation?: 'allow' | 'deny'
}

/** Binds organization policy to the same semantic operation declared for workspace access. */
function defineKnowledgeOperation<const O extends WorkspaceOperation>(
  operation: O,
  options: AllowedKnowledgeDelegation
): ExplicitKnowledgeDelegation<O>
function defineKnowledgeOperation<const O extends WorkspaceOperation>(
  operation: O,
  options?: DeniedKnowledgeDelegation
): ScopedKnowledgeOperation<O>
function defineKnowledgeOperation<const O extends WorkspaceOperation>(
  operation: O,
  options?: KnowledgeOperationOptions
): OptionalKnowledgeDelegation<O> {
  const supportsOrganizationDelegation =
    options?.organizationDelegation !== 'deny' &&
    (options?.organizationDelegation === 'allow' ||
      (operation.minimumRole === 'read' && operation.delegatedServices?.includes('copilot')))
  const organizationOperation = defineOrganizationOperation({
    id: operation.id,
    capability: operation.capability,
    minimumRole: operation.minimumRole === 'read' ? 'member' : 'admin',
    /** Setup operations may admit readers but still write; bearer clients need write consent. */
    oauthScope: operation.oauthScope ?? 'api:write',
    /** Searching an organization is its own key scope; searching a workspace is the General API. */
    ...(operation.oauthScope === 'search:read'
      ? { personalApiKeyScopes: options?.organizationPersonalApiKeyScopes ?? ['search:read'] }
      : {}),
    ...(supportsOrganizationDelegation
      ? ({
          principalKinds: [
            'session',
            'personal_api_key',
            'oauth_access_token',
            'organization_delegated',
          ],
          delegationAudience: options?.organizationDelegationAudience ?? 'sim:knowledge',
          delegatedServices: options?.organizationDelegatedServices ?? ['copilot'],
          /** Chat reaches the organization form through the same use case, under one declaration. */
          contentDelivery: operation.contentDelivery ?? 'none',
        } as const)
      : ({ principalKinds: ['session', 'personal_api_key', 'oauth_access_token'] } as const)),
  })
  return Object.freeze({ ...operation, organizationOperation, ...options })
}

const ALL_PRINCIPAL_POLICY = {
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'workspace_api_key',
    'delegated',
  ],
  delegatedServices: ['copilot'],
} as const

const ALL_PRINCIPAL_WITH_EXECUTOR_POLICY = {
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'workspace_api_key',
    'delegated',
  ],
  delegatedServices: ['copilot', 'executor'],
} as const

const HUMAN_AND_DELEGATED_PRINCIPAL_KINDS = [
  'session',
  'personal_api_key',
  'oauth_access_token',
  'delegated',
] as const

const HUMAN_AND_COPILOT_PRINCIPAL_POLICY = {
  principalKinds: HUMAN_AND_DELEGATED_PRINCIPAL_KINDS,
  delegatedServices: ['copilot'],
} as const

const HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY = {
  principalKinds: HUMAN_AND_DELEGATED_PRINCIPAL_KINDS,
  delegatedServices: ['copilot', 'executor'],
} as const

export const knowledgeOperations = {
  completeGitHubSetupOAuth: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.oauth.complete',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  startGitHubSetup: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.start',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  readGitHubSetup: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.read',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  cancelGitHubSetup: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.cancel',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  continueGitHubSetup: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.continue',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  selectGitHubSetup: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.select',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  completeGitHubSetup: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.setup.complete',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  listGitHubInstallations: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.installations.list',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  connectGitHubInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.github.installations.connect',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  prepareSlackInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.prepare',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  startSlackInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.oauth.start',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  connectCustomSlackInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.connect_custom',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  completeSlackInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.oauth.complete',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  listSlackInstallations: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.list',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    }),
    { organizationDelegation: 'allow', organizationDelegationAudience: 'sim:settings' }
  ),
  configureSlackInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.configure',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    }),
    { organizationDelegation: 'allow', organizationDelegationAudience: 'sim:settings' }
  ),
  removeSlackInstallation: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.slack.remove',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    }),
    { organizationDelegation: 'allow', organizationDelegationAudience: 'sim:settings' }
  ),
  /**
   * Lists the workspace's knowledge bases, active or archived.
   *
   * One operation covers both lifecycle scopes: the archived set is the same rows
   * under a different `deleted_at` predicate, and it is the only discovery read
   * that makes restore usable, so denying it to a principal that may archive and
   * restore leaves that principal able to recover only the ids it happened to
   * record itself.
   */
  list: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.list',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  read: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.read',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  /**
   * Streams a whole knowledge base out as one archive. A read-role principal
   * may export because nothing leaves that the reader could not already page
   * through, but the bulk shape is what `knowledge.export` lets a group withhold.
   */
  export: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.export',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.export',
      contentDelivery: 'sourced',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  /**
   * Brings a knowledge base into existence, which `knowledge.create` governs here
   * and on the bundle-import steps alone — a group may be allowed to query,
   * populate and organize the bases it already has without opening new ones.
   */
  create: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.create',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  update: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.update',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  delete: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  /**
   * Un-archives a soft-deleted knowledge base.
   *
   * Deliberately the same policy as {@link knowledgeOperations.delete}: an
   * operation's inverse must not be harder to reach than the operation, or a
   * principal can archive a knowledge base it is then unable to recover.
   */
  restore: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.restore',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  bulkMoveItems: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.bulk_move_items',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  bulkDeleteItems: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.bulk_delete_items',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  bulkDelete: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.bulk_delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  search: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search',
      oauthScope: 'search:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    }),
    {
      organizationDelegation: 'allow',
      organizationDelegatedServices: ['copilot', 'slack-search', 'executor'],
    }
  ),
  /**
   * The caller's own activity across their connected sources. It always reads the person the
   * principal represents, so a principal without one (a workspace API key, an actorless run) is
   * refused rather than read as anyone else.
   */
  listActivity: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.activity.list',
      oauthScope: 'search:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    }),
    { organizationDelegation: 'allow', organizationDelegatedServices: ['copilot', 'executor'] }
  ),
  listFolders: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.folders.list',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    }),
    /** Folder mentions resolve workspace folders; organization delegation stays disabled. */
    { organizationDelegation: 'deny' }
  ),
  createFolder: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.folders.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  relocateFolder: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.folders.relocate',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  deleteFolder: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.folders.delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  listDocuments: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.list',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    })
  ),
  readDocument: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.read',
      oauthScope: 'search:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    }),
    { organizationDelegation: 'allow', organizationDelegatedServices: ['copilot', 'executor'] }
  ),
  /**
   * The single-request upload path: the caller hands over file bytes, so the
   * document's provenance is whatever the caller chose. `knowledge.upload` is
   * what an organization withholds to admit documents only from the connectors
   * it sanctioned.
   */
  uploadDocument: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.upload',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.upload',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    })
  ),
  /**
   * A workspace file is as caller-chosen as an uploaded one, so it needs the same
   * `knowledge.upload`; otherwise uploading to Files first would get around it.
   */
  addWorkspaceFiles: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.add_workspace_files',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.upload',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  deleteDocument: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    })
  ),
  updateDocument: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.update',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  bulkDocuments: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.bulk',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  listChunks: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.chunks.list',
      oauthScope: 'search:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    })
  ),
  readChunk: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.chunks.read',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  createChunk: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.chunks.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  updateChunk: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.chunks.update',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  deleteChunk: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.chunks.delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  bulkChunks: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.chunks.bulk',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  /**
   * The tag vocabulary is required input for two operations a workspace API key
   * may already perform — filtering documents and search by tag display name —
   * so it carries the same policy as those sibling reads (`documents.list`,
   * `read`, `search`) rather than the stricter one the tag *writes* keep.
   */
  listTags: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.list',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_WITH_EXECUTOR_POLICY,
    })
  ),
  createTag: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  updateTag: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.update',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  deleteTag: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  readTagUsage: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.read_usage',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  readDetailedTagUsage: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.read_detailed_usage',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  readNextTagSlot: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.read_next_slot',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  /**
   * Bulk upsert of a knowledge base's tag vocabulary.
   *
   * Named for the knowledge base it writes, not the document a caller used to
   * address it through: the write targets `knowledge_base_tag_definitions` and
   * its audit entry has always been a `KNOWLEDGE_BASE` one.
   */
  saveDocumentTagDefinitions: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.bulk_save',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  /** Removal over that same vocabulary — unused definitions, or all of them. */
  deleteDocumentTagDefinitions: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.tags.cleanup',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  listConnectors: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.list',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  readConnector: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.read',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  createConnector: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  updateConnector: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.update',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  /**
   * Which people a connector crawls as is an admin decision: members mode
   * grants the connector every enrolled member's credential. Session only —
   * it is a settings action, not something an agent or key performs.
   */
  updateConnectorAccess: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.access.update',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  connectPersonalSearchIntegration: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.personal-integrations.connect',
      minimumRole: 'read',
      mutates: true,
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  listPersonalSearchIntegrations: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.personal-integrations.list',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      principalKinds: ['session', 'delegated'],
      delegatedServices: ['copilot'],
    })
  ),
  listSearchSources: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.sources.list',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      principalKinds: ['session', 'delegated'],
      delegatedServices: ['copilot'],
    })
  ),
  listSearchIntegrations: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.integrations.list',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    }),
    { organizationDelegation: 'allow' }
  ),
  readSearchIntegrationAccounts: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.integrations.accounts.read',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  approveSearchIntegration: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.integrations.approve',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    }),
    { organizationDelegation: 'allow' }
  ),
  /**
   * A workspace reader connecting their own account for a member crawl or a
   * mirrored-ACL identity. Enrollment never creates crawler access grants.
   */
  enrollConnectorMember: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.members.enroll',
      minimumRole: 'read',
      mutates: true,
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session'],
    })
  ),
  readSearchIndex: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.index.read',
      oauthScope: 'search:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    }),
    /** Connecting to Search MCP, whose tools divide between the two scopes. */
    { organizationPersonalApiKeyScopes: ['search:read', 'assistant:use'] }
  ),
  prepareSearchSource: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.search.sources.prepare',
      oauthScope: 'api:write',
      minimumRole: 'admin',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    }),
    { organizationDelegation: 'allow' }
  ),
  deleteConnector: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.delete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  restoreConnector: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.restore',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  syncConnector: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.sync',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_COPILOT_AND_EXECUTOR_PRINCIPAL_POLICY,
    })
  ),
  listConnectorDocuments: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.documents.list',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'sourced',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  updateConnectorDocuments: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.connectors.documents.update',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'deny',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...HUMAN_AND_COPILOT_PRINCIPAL_POLICY,
    })
  ),
  /**
   * The four session operations are one upload, split across requests only
   * because a large file cannot arrive in one. They carry the same capability
   * for that reason — including cancel, which would otherwise be the one open
   * door into a surface the group was denied.
   */
  uploadCreate: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.upload.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.upload',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  uploadParts: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.upload.parts',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.upload',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  uploadComplete: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.upload.complete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.upload',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  uploadCancel: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.documents.upload.cancel',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.upload',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  /**
   * A bundle import is one new knowledge base, split across requests because
   * the archive is uploaded before it is read. Every step carries
   * `knowledge.create` for the reason the upload steps share `knowledge.upload`:
   * a group denied new bases must find no open step, cancel included.
   */
  importCreate: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.imports.create',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.create',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  importParts: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.imports.parts',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.create',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  importComplete: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.imports.complete',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.create',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  importCancel: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.imports.cancel',
      oauthScope: 'api:write',
      minimumRole: 'write',
      workspaceApiKey: 'allow',
      capability: 'knowledge.create',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
  importRead: defineKnowledgeOperation(
    defineWorkspaceOperation({
      id: 'knowledge.imports.read',
      oauthScope: 'api:read',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      capability: 'knowledge.use',
      contentDelivery: 'none',
      ...ALL_PRINCIPAL_POLICY,
    })
  ),
} as const

/**
 * The session-scoped entry points, which resolve a knowledge base first and then
 * hand authorization to the workspace-scoped `knowledgeOperations` sibling that
 * matches. The capability rides on that sibling, so each of these declares
 * `'none'` — but declares it, rather than being minted from a bare object
 * literal as they were, which is the form that kept them out of
 * `check:permission-group-enforcement` entirely.
 */
function defineKnowledgeSessionOperation<const Id extends string>(
  operation: ApplicationOperation<Id>
): ApplicationOperation<Id> {
  assertOperationCapability(operation)
  return Object.freeze(operation)
}

export const searchSourceOperations = {
  startDiscovery: defineOrganizationOperation({
    id: 'knowledge.search.sources.discovery.start',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
  readDiscovery: defineOrganizationOperation({
    id: 'knowledge.search.sources.discovery.read',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
  create: defineOrganizationOperation({
    id: 'knowledge.search.sources.manage.create',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
  update: defineOrganizationOperation({
    id: 'knowledge.search.sources.manage.update',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
  delete: defineOrganizationOperation({
    id: 'knowledge.search.sources.manage.delete',
    oauthScope: 'api:write',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
  list: defineOrganizationOperation({
    id: 'knowledge.search.sources.manage.list',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
  read: defineOrganizationOperation({
    id: 'knowledge.search.sources.manage.read',
    oauthScope: 'api:read',
    minimumRole: 'admin',
    principalKinds: ['session', 'personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
  }),
} as const

export const searchSourcePermissionOperations = {
  read: defineOrganizationOperation({
    minimumRole: 'admin',
    principalKinds: ['personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
    id: 'knowledge.search.source_permissions.read',
    oauthScope: 'api:read',
  }),
  replace: defineOrganizationOperation({
    minimumRole: 'admin',
    principalKinds: ['personal_api_key', 'oauth_access_token'],
    capability: 'knowledge.use',
    id: 'knowledge.search.source_permissions.replace',
    oauthScope: 'api:write',
  }),
} as const

export const knowledgeSessionOperations = {
  // permission-group-exempt: delegates to knowledgeOperations.list, which carries knowledge.use
  list: defineKnowledgeSessionOperation({ id: 'knowledge.session.list', capability: 'none' }),
  // permission-group-exempt: delegates to knowledgeOperations.read, which carries knowledge.use
  read: defineKnowledgeSessionOperation({ id: 'knowledge.session.read', capability: 'none' }),
  // permission-group-exempt: delegates to knowledgeOperations.update, which carries knowledge.use
  update: defineKnowledgeSessionOperation({ id: 'knowledge.session.update', capability: 'none' }),
  // permission-group-exempt: delegates to knowledgeOperations.delete, which carries knowledge.use
  delete: defineKnowledgeSessionOperation({ id: 'knowledge.session.delete', capability: 'none' }),
  // permission-group-exempt: delegates to knowledgeOperations.restore, which carries knowledge.use
  restore: defineKnowledgeSessionOperation({ id: 'knowledge.session.restore', capability: 'none' }),
} as const

export type KnowledgeOperation = (typeof knowledgeOperations)[keyof typeof knowledgeOperations]

/**
 * The organization form of an operation above, for a route that serves only organizations. A registry
 * because `openapi/documents.test.ts` resolves a route's operation as `registry.member`. Its
 * capability is the one that operation declares.
 */
export const organizationForms = {
  search: knowledgeOperations.search.organizationOperation,
  chat: organizationSearchChatOperation,
} as const
