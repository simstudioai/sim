import type { ComponentType } from 'react'

export const selectorContextKeys = [
  'oauthCredential',
  'serviceTokenId',
  'serviceToken',
  'organization',
  'category',
  'branch',
  'mcpServerId',
  'domain',
  'teamId',
  'hubId',
  'projectId',
  'knowledgeBaseId',
  'planId',
  'notebookId',
  'sectionId',
  'mimeType',
  'fileId',
  'siteId',
  'collectionId',
  'spreadsheetId',
  'driveId',
  'excludeWorkflowId',
  'baseId',
  'docId',
  'datasetId',
  'groupId',
  'serviceDeskId',
  'impersonateUserEmail',
  'boardId',
  'spaceId',
  'listSpaceId',
  'folderId',
  'awsAccessKeyId',
  'awsSecretAccessKey',
  'awsRegion',
  'logGroupName',
  'tableId',
  'jobId',
  'database',
  'schema',
  'orgId',
  'workspaceSlug',
  'ontology',
  'objectType',
  'customObjectTypeId',
  'pipelineId',
  'environmentType',
  'language',
  'host',
  'port',
  'secure',
  'username',
  'password',
] as const

export type SelectorContextKey = (typeof selectorContextKeys)[number]
export type SelectorContext = Partial<Record<SelectorContextKey, string>>

type SelectorClassification = 'local' | 'internal-server' | 'provider-server'
type SelectorScopeKind = 'workflow' | 'workspace' | 'organization'
type SelectorListMode = 'flat' | 'paginated'

export interface SelectorReadiness {
  all?: readonly SelectorContextKey[]
  any?: readonly SelectorContextKey[]
}

export interface SelectorManifestEntry {
  classification: SelectorClassification
  context: {
    allowed: readonly SelectorContextKey[]
    readiness?: SelectorReadiness
    sensitive?: readonly SelectorContextKey[]
    /** Active input aliases that project into a canonical wire-context field. */
    sourceFields?: Partial<Record<SelectorContextKey, readonly string[]>>
  }
  scopeKinds: readonly SelectorScopeKind[]
  listMode: SelectorListMode
  supportsSearch: boolean
  supportsDetail: boolean
  resolvesUnknownIds: boolean
  staleTime: number
}

export type SafeOptionMetaValue = string | number | boolean | null
export type SafeOptionMeta = Record<string, SafeOptionMetaValue>

export interface SafeSelectorOption {
  id: string
  label: string
  meta?: SafeOptionMeta
}

export interface SelectorOption extends SafeSelectorOption {
  icon?: ComponentType<{ className?: string }>
}

export interface SelectorPage {
  items: SelectorOption[]
  nextCursor?: string
}

export type SelectorScope =
  | { kind: 'organization'; organizationId: string }
  | {
      kind: 'workflow'
      workflowId: string
      workspaceId?: string
    }
  | {
      kind: 'workspace'
      workspaceId: string
    }

export type SelectorRequest =
  | {
      kind: 'list'
      search?: string
      cursor?: string
    }
  | {
      kind: 'detail'
      id: string
    }

export type SelectorExecutionResult =
  | {
      kind: 'list'
      items: SafeSelectorOption[]
      nextCursor?: string
      truncated?: boolean
    }
  | {
      kind: 'detail'
      item: SafeSelectorOption | null
    }

/**
 * One id's outcome in a batched detail lookup: its option (or `null` when absent), or a failure.
 * A failure carries `status: 429` when the provider rate-limited that id, so the caller can wait
 * before retrying it; every other failure stays opaque.
 */
export type SelectorDetailOutcome =
  | { id: string; item: SafeSelectorOption | null }
  | { id: string; failed: true; status?: 429 }

export interface SelectorDetailsResult {
  kind: 'details'
  results: SelectorDetailOutcome[]
}
