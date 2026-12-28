/**
 * GENERATED FILE — DO NOT EDIT.
 *
 * Emitted from the Zod route contracts in
 * `apps/sim/lib/api/contracts/v2/**` by `scripts/generate-v2-cli-api.ts`.
 * Regenerate with `bun run generate:cli-api`; CI fails when this file is
 * stale, so edit the contract rather than this file.
 *
 * Contains only type declarations and one const table — no imports, so the
 * `packages/* must not import apps/*` boundary is preserved.
 */

/** `DELETE /api/v2/files/uploads/[uploadId]` */
export type AbortFileUploadParams = {
  uploadId: string
}

export type AbortFileUploadQuery = {
  workspaceId: string
}

export type AbortFileUploadHeaders = {
  'upload-token': string
}

type AbortFileUploadResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

type AbortFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: AbortFileUploadResponseRef0 | null
}

export type AbortFileUploadResponse = {
  data: AbortFileUploadResponseRef1
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]` */
export type AbortKnowledgeDocumentUploadParams = {
  knowledgeBaseId: string
  uploadId: string
}

export type AbortKnowledgeDocumentUploadQuery = {
  workspaceId: string
}

export type AbortKnowledgeDocumentUploadHeaders = {
  'upload-token': string
}

type AbortKnowledgeDocumentUploadResponseRef0 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
}

type AbortKnowledgeDocumentUploadResponseRef1 = {
  id: string
  knowledgeBaseId: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  document: AbortKnowledgeDocumentUploadResponseRef0 | null
}

export type AbortKnowledgeDocumentUploadResponse = {
  data: AbortKnowledgeDocumentUploadResponseRef1
}

/** `DELETE /api/v2/projects/[projectId]/files/uploads/[uploadId]` */
export type AbortProjectFileUploadParams = {
  projectId: string
  uploadId: string
}

export type AbortProjectFileUploadQuery = Record<string, never>

export type AbortProjectFileUploadHeaders = {
  'upload-token': string
}

type AbortProjectFileUploadResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

type AbortProjectFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: AbortProjectFileUploadResponseRef0 | null
}

export type AbortProjectFileUploadResponse = {
  data: AbortProjectFileUploadResponseRef1
}

/** `POST /api/v2/workflows/[workflowId]/versions/[version]/activate` */
export type ActivateWorkflowVersionParams = {
  version: number
  workflowId: string
}

export type ActivateWorkflowVersionQuery = Record<string, never>

export type ActivateWorkflowVersionBody = Record<string, never>

type ActivateWorkflowVersionResponseRef0 = {
  deploymentVersionId: string
  version: number
  deployedAt: string
}

type ActivateWorkflowVersionResponseRef1 = {
  id: string
  deploymentVersionId: string
  version: number
  action: 'deploy' | 'activate'
  status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
  isCurrent: boolean
  readiness: ActivateWorkflowVersionResponseRef2
  requestedAt: string
  activatedAt?: string | null
  error?: ActivateWorkflowVersionResponseRef3 | null
}

type ActivateWorkflowVersionResponseRef2 = {
  webhooks: 'pending' | 'ready' | 'not_applicable'
  schedules: 'pending' | 'ready' | 'not_applicable'
  mcp: 'pending' | 'ready' | 'not_applicable'
}

type ActivateWorkflowVersionResponseRef3 = {
  code: string
  message: string
  retryable: boolean
}

type ActivateWorkflowVersionResponseRef4 = ActivateWorkflowVersionResponseRef5

type ActivateWorkflowVersionResponseRef5 = {
  id: string
  isDeployed: boolean
  deployedAt: string | null
  warnings: Array<string>
  activeDeployment: ActivateWorkflowVersionResponseRef0 | null
  latestDeploymentAttempt: ActivateWorkflowVersionResponseRef1 | null
  version: number
}

export type ActivateWorkflowVersionResponse = {
  data: ActivateWorkflowVersionResponseRef4
}

/** `POST /api/v2/organizations/[organizationId]/access-grants/[grantId]/members` */
export type AddAccessGrantMembersParams = {
  organizationId: string
  grantId: string
}

export type AddAccessGrantMembersQuery = Record<string, never>

export type AddAccessGrantMembersBody = {
  members: Array<{
    userId: string
    endsAt?: string | null
  }>
}

type AddAccessGrantMembersResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
  members: Array<{
    userId: string
    name: string | null
    email: string
    endsAt: string | null
    addedBy: string | null
    createdAt: string
  }>
}

type AddAccessGrantMembersResponseRef1 = {
  grant: AddAccessGrantMembersResponseRef0
  addedUserIds: Array<string>
}

export type AddAccessGrantMembersResponse = {
  data: AddAccessGrantMembersResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/domains` */
export type AddOrganizationDomainParams = {
  organizationId: string
}

export type AddOrganizationDomainQuery = Record<string, never>

export type AddOrganizationDomainBody = {
  domain: string
}

export type AddOrganizationDomainResponse = {
  data: {
    id: string
    domain: string
    status: 'pending' | 'verified'
    verifiedAt: string | null
    challengeHost: string
    txtRecordValue: string | null
  }
}

/** `POST /api/v2/tables/[tableId]/columns` */
export type AddTableColumnParams = {
  tableId: string
}

export type AddTableColumnQuery = Record<string, never>

export type AddTableColumnBody = {
  workspaceId: string
  column: {
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required?: boolean
    unique?: boolean
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
    position?: number
  }
}

type AddTableColumnResponseRef0 = {
  columns: Array<{
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required: boolean
    unique: boolean
    workflowGroupId?: string
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }>
}

export type AddTableColumnResponse = {
  data: AddTableColumnResponseRef0
}

/** `POST /api/v2/tables/[tableId]/groups` */
export type AddWorkflowGroupParams = {
  tableId: string
}

export type AddWorkflowGroupQuery = Record<string, never>

export type AddWorkflowGroupBody = {
  workspaceId: string
  group: {
    id?: string
    workflowId?: string
    enrichmentId?: string
    name?: string
    type?: 'manual' | 'enrichment'
    dependencies?: {
      columns?: Array<string>
    }
    outputs: Array<{
      blockId?: string
      path?: string
      outputId?: string
      columnName: string
    }>
    inputMappings?: Array<{
      inputName: string
      columnName: string
    }>
    deploymentMode?: 'live' | 'deployed'
    autoRun?: boolean
  }
  outputColumns?: Array<{
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required?: boolean
    unique?: boolean
  }>
  autoRun?: boolean
}

type AddWorkflowGroupResponseRef0 = {
  id: string
  workflowId: string
  enrichmentId?: string
  name?: string
  type?: 'manual' | 'enrichment'
  dependencies?: {
    columns?: Array<string>
  }
  outputs: Array<{
    blockId: string
    path: string
    outputId?: string
    columnName: string
  }>
  inputMappings?: Array<{
    inputName: string
    columnName: string
  }>
  deploymentMode: 'live' | 'deployed'
  autoRun?: boolean
}

type AddWorkflowGroupResponseRef1 = {
  group: AddWorkflowGroupResponseRef0
  columns: Array<{
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required: boolean
    unique: boolean
    workflowGroupId?: string
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }>
}

export type AddWorkflowGroupResponse = {
  data: AddWorkflowGroupResponseRef1
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/documents/from-workspace-files` */
export type AddWorkspaceFilesToKnowledgeBaseParams = {
  knowledgeBaseId: string
}

export type AddWorkspaceFilesToKnowledgeBaseQuery = Record<string, never>

export type AddWorkspaceFilesToKnowledgeBaseBody = {
  workspaceId: string
  fileReferences: Array<string>
}

type AddWorkspaceFilesToKnowledgeBaseResponseRef0 = {
  documentId: string
  filename: string
  mimeType: string
  fileSize: number
}

type AddWorkspaceFilesToKnowledgeBaseResponseRef1 = {
  knowledgeBaseId: string
  added: Array<AddWorkspaceFilesToKnowledgeBaseResponseRef0>
  failed: Array<string>
}

export type AddWorkspaceFilesToKnowledgeBaseResponse = {
  data: AddWorkspaceFilesToKnowledgeBaseResponseRef1
}

/** `POST /api/v2/workflows/[workflowId]/operations` */
export type ApplyWorkflowOperationsParams = {
  workflowId: string
}

export type ApplyWorkflowOperationsQuery = {
  dry?: boolean
  dryRun?: boolean
}

type ApplyWorkflowOperationsBodyRef0 =
  | {
      operation_type: 'add'
      block_id: string
      params: {
        type: string
        name: string
        inputs?: {
          tools?: ApplyWorkflowOperationsBodyRef1
          [key: string]: unknown
        } & Record<string, unknown>
        [key: string]: unknown
      }
    }
  | {
      operation_type: 'edit'
      block_id: string
      params: {
        inputs?: {
          tools?: ApplyWorkflowOperationsBodyRef1
          [key: string]: unknown
        } & Record<string, unknown>
        [key: string]: unknown
      } & Record<string, unknown>
    }
  | {
      operation_type: 'delete'
      block_id: string
    }
  | {
      operation_type: 'insert_into_subflow'
      block_id: string
      params: {
        subflowId: string
        type: string
        name: string
        inputs?: {
          tools?: ApplyWorkflowOperationsBodyRef1
          [key: string]: unknown
        } & Record<string, unknown>
        [key: string]: unknown
      }
    }
  | {
      operation_type: 'extract_from_subflow'
      block_id: string
      params: {
        subflowId: string
        [key: string]: unknown
      }
    }

type ApplyWorkflowOperationsBodyRef1 = Array<ApplyWorkflowOperationsBodyRef2>

type ApplyWorkflowOperationsBodyRef2 =
  | ApplyWorkflowOperationsBodyRef3
  | ApplyWorkflowOperationsBodyRef4
  | ApplyWorkflowOperationsBodyRef5
  | ApplyWorkflowOperationsBodyRef6

type ApplyWorkflowOperationsBodyRef3 = {
  type: string
  operation?: string
  usageControl?: 'auto' | 'force' | 'none'
  usageControlExpression?: string
  params?: Record<string, unknown>
  [key: string]: unknown
}

type ApplyWorkflowOperationsBodyRef4 =
  | {
      type: 'custom-tool'
      customToolId: string
      usageControl?: 'auto' | 'force' | 'none'
      usageControlExpression?: string
      [key: string]: unknown
    }
  | {
      type: 'custom-tool'
      schema: {
        type?: 'function'
        function: {
          name: string
          description?: string
          parameters: Record<string, unknown>
          [key: string]: unknown
        }
        [key: string]: unknown
      }
      code: string
      usageControl?: 'auto' | 'force' | 'none'
      usageControlExpression?: string
      [key: string]: unknown
    }

type ApplyWorkflowOperationsBodyRef5 = {
  type: 'mcp'
  params: {
    serverId: string
    toolName: string
    [key: string]: unknown
  } & Record<string, unknown>
  usageControl?: 'auto' | 'force' | 'none'
  usageControlExpression?: string
  [key: string]: unknown
}

type ApplyWorkflowOperationsBodyRef6 = {
  type: 'mcp-server-advanced'
  operationPolicy?:
    | {
        mode: 'all'
      }
    | {
        mode: 'allow'
        operations: Array<string>
      }
    | {
        mode: 'deny'
        operations: Array<string>
      }
  params: {
    serverId: string
  }
  usageControl?: 'auto' | 'force' | 'none'
  usageControlExpression?: string
  [key: string]: unknown
}

export type ApplyWorkflowOperationsBody = {
  operations: Array<ApplyWorkflowOperationsBodyRef0>
  atomic?: boolean
  layout?: 'targeted' | 'none'
  setBlockEnabled?: Array<{
    block_id: string
    enabled: boolean
  }>
}

type ApplyWorkflowOperationsResponseRef0 = {
  type:
    | 'block_not_found'
    | 'invalid_block_type'
    | 'block_not_allowed'
    | 'model_not_allowed'
    | 'block_locked'
    | 'tool_not_allowed'
    | 'invalid_edge_target'
    | 'invalid_edge_source'
    | 'invalid_edge_scope'
    | 'invalid_source_handle'
    | 'invalid_target_handle'
    | 'edge_cycle'
    | 'invalid_subblock_field'
    | 'missing_required_params'
    | 'invalid_subflow_parent'
    | 'nested_subflow_not_allowed'
    | 'duplicate_block_name'
    | 'reserved_block_name'
    | 'retry_not_supported'
    | 'duplicate_trigger'
    | 'duplicate_single_instance_block'
    | 'disabled_ancestor'
  operationType: string
  blockId: string
  reason: string
  details?: Record<string, unknown>
}

type ApplyWorkflowOperationsResponseRef1 = {
  blockId: string
  blockType: string
  field: string
  error: string
}

type ApplyWorkflowOperationsResponseRef2 = {
  sources: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  sinks: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  orphanBlocks: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  emptyOutgoingPorts: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    handle: string
    label: string
  }>
  invalidBranchPorts: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    sourceHandle: string
    reason: string
  }>
  invalidConnectionTargets: Array<{
    sourceBlockId: string
    sourceBlockName: string | null
    sourceHandle: string | null
    targetBlockId: string
    reason: string
  }>
  fieldIssues: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    missingRequiredFields: Array<string>
    inactiveModeValues: Array<{
      canonicalId: string
      activeMemberId: string | null
      inactiveMemberId: string
      kind: 'credential' | 'resource' | 'other'
    }>
  }>
  unresolvedReferences: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    field: string
    value: string | Array<string>
    kind:
      | 'credential'
      | 'resource'
      | 'custom-tool'
      | 'mcp-tool'
      | 'skill'
      | 'block-output'
      | 'child-result'
    reason: string
  }>
  tableFieldIssues: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    field: string
    tableName: string
  }>
  manualRunIssue: {
    reason: 'no-trigger' | 'multiple-api-triggers' | 'trigger-not-connected'
    message: string
    blockId: string | null
    blockName: string | null
    blockType: string | null
  } | null
  notes: Array<string>
}

type ApplyWorkflowOperationsResponseRef3 = {
  id: string
  warnings: Array<string>
  needsRedeployment: boolean
  applied: number
  skipped: Array<ApplyWorkflowOperationsResponseRef0>
  deferred: Array<ApplyWorkflowOperationsResponseRef0>
  inputValidationErrors: Array<ApplyWorkflowOperationsResponseRef1>
  mintedBlockIds: Record<string, string>
  previewBlockIds?: Record<string, string>
  lint: ApplyWorkflowOperationsResponseRef2
  dry: boolean
  dryRun: boolean
}

export type ApplyWorkflowOperationsResponse = {
  data: ApplyWorkflowOperationsResponseRef3
}

/** `POST /api/v2/workflows/[workflowId]/source` */
export type ApplyWorkflowSourceParams = {
  workflowId: string
}

export type ApplyWorkflowSourceQuery = {
  dry?: boolean
  allowDelete?: boolean
  dryRun?: boolean
}

export type ApplyWorkflowSourceBody = {
  files: Record<string, string>
  lock: {
    version: 1
    blocks: Record<
      string,
      {
        id: string
        parent: string | null
        branches?: Record<string, string>
        items?: Record<
          string,
          Array<{
            name: string
            id: string
          }>
        >
        ident: string
        order: number
        layout?: {
          x: number
          y: number
          w?: number
          h?: number
          height?: number
          horizontalHandles?: boolean
          [key: string]: unknown
        }
        codeFile?: string
        [key: string]: unknown
      }
    >
    variables: Record<string, string>
    [key: string]: unknown
  }
  base: {
    version: 1
    workflowId: string
    workspaceId: string
    fingerprint: string
    catalogHash: string
    [key: string]: unknown
  }
  provenance?: {
    client: 'cli' | 'copilot' | 'canvas' | 'api'
    gitSha?: string
    repo?: string
  }
}

export type ApplyWorkflowSourceResponse = {
  data: {
    workflowId: string
    workspaceId: string
    dry: boolean
    dryRun: boolean
    applied: boolean
    wroteSourceMeta: boolean
    diff: {
      noop: boolean
      meta?: Array<'name' | 'description'>
      blocks: {
        added: Array<{
          id: string
          key: string
          type: string
        }>
        removed: Array<{
          id: string
          key: string
          type: string
        }>
        renamed: Array<{
          id: string
          from: string
          to: string
        }>
        modified: Array<{
          id: string
          key: string
          fields: Array<string>
          reparented?: boolean
        }>
      }
      edges: {
        added: number
        removed: number
      }
      variables: {
        added: Array<string>
        removed: Array<string>
        renamed: Array<{
          from: string
          to: string
        }>
        modified: Array<string>
      }
    }
    diagnostics: Array<{
      code:
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_LIMIT_EXCEEDED'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_STALE'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_NAME_TAKEN'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      blockKey?: string
      param?: string
      file?: string
      line?: number
      column?: number
      endLine?: number
      endColumn?: number
      frame?: string
      blockId?: string
      path?: string
    }>
    files: Record<string, string>
    lock: {
      version: 1
      blocks: Record<
        string,
        {
          id: string
          parent: string | null
          branches?: Record<string, string>
          items?: Record<
            string,
            Array<{
              name: string
              id: string
            }>
          >
          ident: string
          order: number
          layout?: {
            x: number
            y: number
            w?: number
            h?: number
            height?: number
            horizontalHandles?: boolean
            [key: string]: unknown
          }
          codeFile?: string
          [key: string]: unknown
        }
      >
      variables: Record<string, string>
      [key: string]: unknown
    }
    base: {
      version: 1
      workflowId: string
      workspaceId: string
      fingerprint: string
      catalogHash: string
      [key: string]: unknown
    }
    mintedIds: Record<string, string>
    notes: Array<string>
    deployedVersion: number | null
    needsRedeployment: boolean
  }
}

/** `PATCH /api/v2/workflows/[workflowId]/variables` */
export type ApplyWorkflowVariablesParams = {
  workflowId: string
}

export type ApplyWorkflowVariablesQuery = Record<string, never>

export type ApplyWorkflowVariablesBody = {
  operations: Array<
    | {
        operation: 'add'
        name: string
        type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'plain'
        value: unknown
      }
    | {
        operation: 'edit'
        name: string
        type?: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'plain'
        value: unknown
      }
    | {
        operation: 'delete'
        name: string
      }
  >
}

type ApplyWorkflowVariablesResponseRef0 = {
  id: string
  variableCount: number
  changed: boolean
}

export type ApplyWorkflowVariablesResponse = {
  data: ApplyWorkflowVariablesResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/source` */
export type ApplyWorkspaceSourceParams = {
  workspaceId: string
}

export type ApplyWorkspaceSourceQuery = {
  dry?: boolean
  dryRun?: boolean
}

export type ApplyWorkspaceSourceBody = {
  files: Record<string, string>
  blobs?: Array<{
    path: string
    sha256: string
    size: number
  }>
  base?: {
    version: 1
    workspaceId: string
    resources: Record<
      string,
      {
        id: string
        fingerprint?: string
        columns?: Record<
          string,
          {
            id: string
            options?: Record<string, string>
          }
        >
        blobs?: Record<
          string,
          {
            id: string
            rev: string
            sha256: string
          }
        >
        rows?: {
          fingerprint: string
          version: number
          [key: string]: unknown
        }
        [key: string]: unknown
      }
    >
    [key: string]: unknown
  }
  kinds: Array<
    | 'secret'
    | 'credential'
    | 'custom-tool'
    | 'skill'
    | 'mcp-server'
    | 'table'
    | 'knowledge-base'
    | 'file'
    | 'workflow'
    | 'deployment'
  >
  options?: {
    allowDelete?: boolean
    only?: Array<
      | 'secret'
      | 'credential'
      | 'custom-tool'
      | 'skill'
      | 'mcp-server'
      | 'table'
      | 'knowledge-base'
      | 'file'
      | 'workflow'
      | 'deployment'
    >
  }
  provenance?: {
    client: 'cli' | 'api'
    gitSha?: string
    repo?: string
  }
}

export type ApplyWorkspaceSourceResponse = {
  data: {
    workspaceId: string
    dry: boolean
    dryRun: boolean
    plan: Array<{
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      action: 'create' | 'update' | 'adopt' | 'delete' | 'noop'
      fields?: Array<string>
      destructive?: {
        what: string
        counts: Record<string, number>
      }
      id?: string
      held?: true
    }>
    refuses?: boolean
    applied: Array<{
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      action: 'create' | 'update' | 'adopt' | 'delete' | 'noop'
      fields?: Array<string>
      destructive?: {
        what: string
        counts: Record<string, number>
      }
      id?: string
      held?: true
    }>
    failed?: {
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      code:
        | 'E_DECL_SYNTAX'
        | 'E_DECL_HEADER'
        | 'E_DECL_IMPORT'
        | 'E_DECL_EXPORT'
        | 'E_DECL_UNSUPPORTED'
        | 'E_DECL_DUPLICATE_KEY'
        | 'E_DECL_SHAPE'
        | 'E_DECL_UNKNOWN_FIELD'
        | 'E_DECL_UNKNOWN_FILE'
        | 'W_PATH_NOT_SENT'
        | 'E_BLOB_MANIFEST'
        | 'E_BLOB_MISSING'
        | 'E_KEY_INVALID'
        | 'W_DECL_SUSPICIOUS_CHARACTER'
        | 'E_BASE_JSON'
        | 'E_BASE_VERSION'
        | 'E_BASE_SHAPE'
        | 'E_BASE_UNKNOWN_FIELD'
        | 'E_SECRET_NAME'
        | 'E_SECRET_MISSING'
        | 'W_SECRET_MISSING'
        | 'E_CREDENTIAL_MISSING'
        | 'E_CREDENTIAL_AMBIGUOUS'
        | 'W_CREDENTIAL_MISSING'
        | 'W_CREDENTIAL_AMBIGUOUS'
        | 'E_TABLE_COLUMN_NAME'
        | 'E_TABLE_DUPLICATE_COLUMN'
        | 'E_TABLE_TOO_MANY_COLUMNS'
        | 'E_TABLE_OPTIONS'
        | 'E_TABLE_TYPE_CONVERSION'
        | 'E_TABLE_FOLDER'
        | 'E_TABLE_ROWS'
        | 'I_TABLE_SEED_SKIPPED'
        | 'I_TABLE_ROWS_UNKEYED'
        | 'W_LIKELY_RENAME'
        | 'E_TOOL_SCHEMA'
        | 'E_TOOL_CODE'
        | 'E_TOOL_STORED_MISSING'
        | 'W_TOOL_LITERAL_SECRET'
        | 'E_SKILL_FRONTMATTER'
        | 'E_MCP_LITERAL_SECRET'
        | 'E_MCP_STORED_MISSING'
        | 'E_MCP_TOOL_UNKNOWN'
        | 'W_MCP_REPLACE'
        | 'W_MCP_TOOLS_UNCHECKED'
        | 'E_FILE_PATH'
        | 'E_FILE_PATH_COLLISION'
        | 'E_FILE_NAME'
        | 'E_FILE_TOO_LARGE'
        | 'E_FILE_CONTENT'
        | 'E_KB_EMBEDDING_IMMUTABLE'
        | 'E_KB_EMBEDDING_MODEL'
        | 'E_KB_DOC_AMBIGUOUS'
        | 'E_KB_DOC_NAME'
        | 'E_KB_DOC_EMPTY'
        | 'E_KB_CHUNKING'
        | 'E_KB_FOLDER'
        | 'W_KB_DOC_UNCHECKED'
        | 'W_KB_DOC_FAILED'
        | 'I_KB_REEMBED'
        | 'I_KB_CHUNKING'
        | 'I_KB_PROCESSING'
        | 'I_KB_DOCS_UNHASHED'
        | 'I_KB_UNMANAGED_DOCS'
        | 'I_KB_REPLACE_UNFINISHED'
        | 'E_DEPLOY_WORKFLOW'
        | 'E_DEPLOY_SECRET'
        | 'E_DEPLOY_CHAT_OUTPUT'
        | 'E_DEPLOY_CHAT_IDENTIFIER'
        | 'E_DEPLOY_PINNED_CHAT'
        | 'W_DEPLOYED_DRAFT_CHANGED'
        | 'W_DEPLOY_DRAFT_NOT_SOURCE'
        | 'E_DEPLOY_DRAFT_NOT_SOURCE_CHAT'
        | 'I_DEPLOY_DRAFT_NOT_LIVE'
        | 'E_APPLY_NO_BASE'
        | 'E_APPLY_FORBIDDEN'
        | 'E_APPLY_DELETE_NOT_ALLOWED'
        | 'E_APPLY_LOCKED'
        | 'E_APPLY_REFUSED'
        | 'E_APPLY_FAILED'
        | 'E_PLAN_TOO_LARGE'
        | 'E_PLAN_REF_DELETED'
        | 'E_PLAN_REF_HELD'
        | 'W_RESOURCE_IN_USE'
        | 'W_TABLE_COLUMN_RENAMED_IN_USE'
        | 'E_WORKFLOW_FILES_MISSING'
        | 'E_WORKFLOW_FOLDER_COPIED'
        | 'E_WORKFLOW_RENAMED_IN_USE'
        | 'W_UNDECLARED'
        | 'W_BASE_OTHER_WORKSPACE'
        | 'W_PROMOTE_TARGET_DELETED'
        | 'W_PROMOTE_DELETES_TARGET_ONLY'
        | 'W_SERVER_CHANGED'
        | 'W_SERVER_DELETED'
        | 'W_SERVER_MOVED'
        | 'I_KEY_REBOUND'
        | 'E_KEY_RENAMED'
        | 'E_APPLY_STALE'
        | 'E_LIMIT_EXCEEDED'
        | 'E_NAME_TAKEN'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      message: string
    }
    needBlobs: Array<string>
    applyId?: string
    files: Record<string, string>
    base: {
      version: 1
      workspaceId: string
      resources: Record<
        string,
        {
          id: string
          fingerprint?: string
          columns?: Record<
            string,
            {
              id: string
              options?: Record<string, string>
            }
          >
          blobs?: Record<
            string,
            {
              id: string
              rev: string
              sha256: string
            }
          >
          rows?: {
            fingerprint: string
            version: number
            [key: string]: unknown
          }
          [key: string]: unknown
        }
      >
      [key: string]: unknown
    }
    diagnostics: Array<{
      code:
        | 'E_DECL_SYNTAX'
        | 'E_DECL_HEADER'
        | 'E_DECL_IMPORT'
        | 'E_DECL_EXPORT'
        | 'E_DECL_UNSUPPORTED'
        | 'E_DECL_DUPLICATE_KEY'
        | 'E_DECL_SHAPE'
        | 'E_DECL_UNKNOWN_FIELD'
        | 'E_DECL_UNKNOWN_FILE'
        | 'W_PATH_NOT_SENT'
        | 'E_BLOB_MANIFEST'
        | 'E_BLOB_MISSING'
        | 'E_KEY_INVALID'
        | 'W_DECL_SUSPICIOUS_CHARACTER'
        | 'E_BASE_JSON'
        | 'E_BASE_VERSION'
        | 'E_BASE_SHAPE'
        | 'E_BASE_UNKNOWN_FIELD'
        | 'E_SECRET_NAME'
        | 'E_SECRET_MISSING'
        | 'W_SECRET_MISSING'
        | 'E_CREDENTIAL_MISSING'
        | 'E_CREDENTIAL_AMBIGUOUS'
        | 'W_CREDENTIAL_MISSING'
        | 'W_CREDENTIAL_AMBIGUOUS'
        | 'E_TABLE_COLUMN_NAME'
        | 'E_TABLE_DUPLICATE_COLUMN'
        | 'E_TABLE_TOO_MANY_COLUMNS'
        | 'E_TABLE_OPTIONS'
        | 'E_TABLE_TYPE_CONVERSION'
        | 'E_TABLE_FOLDER'
        | 'E_TABLE_ROWS'
        | 'I_TABLE_SEED_SKIPPED'
        | 'I_TABLE_ROWS_UNKEYED'
        | 'W_LIKELY_RENAME'
        | 'E_TOOL_SCHEMA'
        | 'E_TOOL_CODE'
        | 'E_TOOL_STORED_MISSING'
        | 'W_TOOL_LITERAL_SECRET'
        | 'E_SKILL_FRONTMATTER'
        | 'E_MCP_LITERAL_SECRET'
        | 'E_MCP_STORED_MISSING'
        | 'E_MCP_TOOL_UNKNOWN'
        | 'W_MCP_REPLACE'
        | 'W_MCP_TOOLS_UNCHECKED'
        | 'E_FILE_PATH'
        | 'E_FILE_PATH_COLLISION'
        | 'E_FILE_NAME'
        | 'E_FILE_TOO_LARGE'
        | 'E_FILE_CONTENT'
        | 'E_KB_EMBEDDING_IMMUTABLE'
        | 'E_KB_EMBEDDING_MODEL'
        | 'E_KB_DOC_AMBIGUOUS'
        | 'E_KB_DOC_NAME'
        | 'E_KB_DOC_EMPTY'
        | 'E_KB_CHUNKING'
        | 'E_KB_FOLDER'
        | 'W_KB_DOC_UNCHECKED'
        | 'W_KB_DOC_FAILED'
        | 'I_KB_REEMBED'
        | 'I_KB_CHUNKING'
        | 'I_KB_PROCESSING'
        | 'I_KB_DOCS_UNHASHED'
        | 'I_KB_UNMANAGED_DOCS'
        | 'I_KB_REPLACE_UNFINISHED'
        | 'E_DEPLOY_WORKFLOW'
        | 'E_DEPLOY_SECRET'
        | 'E_DEPLOY_CHAT_OUTPUT'
        | 'E_DEPLOY_CHAT_IDENTIFIER'
        | 'E_DEPLOY_PINNED_CHAT'
        | 'W_DEPLOYED_DRAFT_CHANGED'
        | 'W_DEPLOY_DRAFT_NOT_SOURCE'
        | 'E_DEPLOY_DRAFT_NOT_SOURCE_CHAT'
        | 'I_DEPLOY_DRAFT_NOT_LIVE'
        | 'E_APPLY_NO_BASE'
        | 'E_APPLY_FORBIDDEN'
        | 'E_APPLY_DELETE_NOT_ALLOWED'
        | 'E_APPLY_LOCKED'
        | 'E_APPLY_REFUSED'
        | 'E_APPLY_FAILED'
        | 'E_PLAN_TOO_LARGE'
        | 'E_PLAN_REF_DELETED'
        | 'E_PLAN_REF_HELD'
        | 'W_RESOURCE_IN_USE'
        | 'W_TABLE_COLUMN_RENAMED_IN_USE'
        | 'E_WORKFLOW_FILES_MISSING'
        | 'E_WORKFLOW_FOLDER_COPIED'
        | 'E_WORKFLOW_RENAMED_IN_USE'
        | 'W_UNDECLARED'
        | 'W_BASE_OTHER_WORKSPACE'
        | 'W_PROMOTE_TARGET_DELETED'
        | 'W_PROMOTE_DELETES_TARGET_ONLY'
        | 'W_SERVER_CHANGED'
        | 'W_SERVER_DELETED'
        | 'W_SERVER_MOVED'
        | 'I_KEY_REBOUND'
        | 'E_KEY_RENAMED'
        | 'E_APPLY_STALE'
        | 'E_LIMIT_EXCEEDED'
        | 'E_NAME_TAKEN'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      file?: string
      line?: number
      column?: number
      endLine?: number
      endColumn?: number
      frame?: string
      path?: string
      kind?: string
      key?: string
      blockKey?: string
      param?: string
    }>
  }
}

/** `POST /api/v2/projects/[projectId]/files/archive` */
export type ArchiveProjectFileItemsParams = {
  projectId: string
}

export type ArchiveProjectFileItemsQuery = Record<string, never>

export type ArchiveProjectFileItemsBody = {
  fileIds?: Array<string>
  folderIds?: Array<string>
}

export type ArchiveProjectFileItemsResponse = {
  data: {
    deletedItems: {
      files: number
      folders: number
    }
    affectedIds: {
      fileIds: Array<string>
      folderIds: Array<string>
    }
  }
}

/** `POST /api/v2/organizations/[organizationId]/assistant` */
export type AskOrganizationAssistantParams = {
  organizationId: string
}

export type AskOrganizationAssistantQuery = Record<string, never>

export type AskOrganizationAssistantBody = {
  startDate?: string
  endDate?: string
  sortBy?: 'relevance' | 'newest' | 'oldest'
  source?: string
  modifiedAfter?: string
  modifiedBefore?: string
  documentIds?: Array<string>
  query: string
  chatId?: string
  stream?: boolean
  saveChat?: boolean
}

export type AskOrganizationAssistantResponse = {
  data: {
    content: string
    citations: Array<{
      id: string
      title: string
      url: string
      documentId?: string
    }>
    chatId?: string
    conversationUrl?: string
  }
}

/** `POST /api/v2/files/bulk-delete` */
export type BulkDeleteFilesQuery = Record<string, never>

export type BulkDeleteFilesBody = {
  workspaceId: string
  fileIds: Array<string>
}

type BulkDeleteFilesResponseRef0 = {
  deletedItems: {
    files: number
  }
}

export type BulkDeleteFilesResponse = {
  data: BulkDeleteFilesResponseRef0
}

/** `POST /api/v2/tables/bulk-delete` */
export type BulkDeleteTablesQuery = Record<string, never>

type BulkDeleteTablesBodyRef0 = string

export type BulkDeleteTablesBody = {
  workspaceId: string
  tableIds?: Array<string>
  folderPaths?: Array<BulkDeleteTablesBodyRef0>
}

type BulkDeleteTablesResponseRef0 = {
  deleted: Array<{
    kind: 'table' | 'folder'
    id: string
    name: string
  }>
  skipped: Array<{
    kind: 'table' | 'folder'
    id: string
    name: string
  }>
  notFound: Array<{
    kind: 'table' | 'folder'
    id: string
  }>
  failed: Array<{
    kind: 'table' | 'folder'
    id: string
    name: string
    reason: string
  }>
  deletedItems: {
    tables: number
    folders: number
  }
}

export type BulkDeleteTablesResponse = {
  data: BulkDeleteTablesResponseRef0
}

/** `GET /api/v2/files/bulk-download` */
export type BulkDownloadFilesQuery = {
  workspaceId: string
  fileIds?: string
  folderPaths?: string
}

/** Non-JSON response (`binary`). */
export type BulkDownloadFilesResponse = never

/** `PUT /api/v2/knowledge/[knowledgeBaseId]/tags` */
export type BulkSaveKnowledgeTagDefinitionsParams = {
  knowledgeBaseId: string
}

export type BulkSaveKnowledgeTagDefinitionsQuery = Record<string, never>

type BulkSaveKnowledgeTagDefinitionsBodyRef0 = {
  tagSlot:
    | 'tag1'
    | 'tag2'
    | 'tag3'
    | 'tag4'
    | 'tag5'
    | 'tag6'
    | 'tag7'
    | 'number1'
    | 'number2'
    | 'number3'
    | 'number4'
    | 'number5'
    | 'date1'
    | 'date2'
    | 'boolean1'
    | 'boolean2'
    | 'boolean3'
  displayName: string
  fieldType: 'text' | 'number' | 'date' | 'boolean'
  originalDisplayName?: string
}

export type BulkSaveKnowledgeTagDefinitionsBody = {
  workspaceId: string
  definitions: Array<BulkSaveKnowledgeTagDefinitionsBodyRef0>
}

type BulkSaveKnowledgeTagDefinitionsResponseRef0 = {
  id: string
  displayName: string
  tagSlot: string
  fieldType: string
}

type BulkSaveKnowledgeTagDefinitionsResponseRef1 = {
  created: Array<BulkSaveKnowledgeTagDefinitionsResponseRef0>
  updated: Array<BulkSaveKnowledgeTagDefinitionsResponseRef0>
  errors: Array<string>
}

export type BulkSaveKnowledgeTagDefinitionsResponse = {
  data: BulkSaveKnowledgeTagDefinitionsResponseRef1
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks` */
export type BulkUpdateKnowledgeChunksParams = {
  documentId: string
  knowledgeBaseId: string
}

export type BulkUpdateKnowledgeChunksQuery = Record<string, never>

export type BulkUpdateKnowledgeChunksBody = {
  workspaceId: string
  operation: 'enable' | 'disable' | 'delete'
  chunkIds: Array<string>
}

type BulkUpdateKnowledgeChunksResponseRef0 = {
  operation: 'enable' | 'disable' | 'delete'
  processed: number
  errors: Array<string>
}

export type BulkUpdateKnowledgeChunksResponse = {
  data: BulkUpdateKnowledgeChunksResponseRef0
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/documents` */
export type BulkUpdateKnowledgeDocumentsParams = {
  knowledgeBaseId: string
}

export type BulkUpdateKnowledgeDocumentsQuery = Record<string, never>

export type BulkUpdateKnowledgeDocumentsBody = {
  workspaceId: string
  operation: 'enable' | 'disable'
  documentIds?: Array<string>
  selectAll?: true
  enabledFilter?: 'all' | 'enabled' | 'disabled'
}

type BulkUpdateKnowledgeDocumentsResponseRef0 = {
  operation: 'enable' | 'disable'
  updatedCount: number
  documentIds?: Array<string>
}

export type BulkUpdateKnowledgeDocumentsResponse = {
  data: BulkUpdateKnowledgeDocumentsResponseRef0
}

/** `POST /api/v2/tables/[tableId]/rows/bulk-update` */
export type BulkUpdateTableRowsParams = {
  tableId: string
}

export type BulkUpdateTableRowsQuery = Record<string, never>

type BulkUpdateTableRowsBodyRef0 = Record<string, unknown>

export type BulkUpdateTableRowsBody = {
  workspaceId: string
  updates: Array<{
    rowId: string
    data: BulkUpdateTableRowsBodyRef0
  }>
}

type BulkUpdateTableRowsResponseRef0 = {
  updatedCount: number
  updatedRowIds: Array<string>
}

export type BulkUpdateTableRowsResponse = {
  data: BulkUpdateTableRowsResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/call` */
export type CallCustomSearchSourceToolParams = {
  organizationId: string
  sourceId: string
}

export type CallCustomSearchSourceToolQuery = Record<string, never>

type CallCustomSearchSourceToolBodyRef0 =
  | string
  | number
  | boolean
  | null
  | Array<CallCustomSearchSourceToolBodyRef0>
  | { [key: string]: CallCustomSearchSourceToolBodyRef0 }

export type CallCustomSearchSourceToolBody = {
  tool: string
  arguments?: { [key: string]: CallCustomSearchSourceToolBodyRef0 }
}

export type CallCustomSearchSourceToolResponse = {
  data: {
    result: string
    truncated: boolean
  }
}

/** `DELETE /api/v2/knowledge/imports/[importId]` */
export type CancelKnowledgeImportParams = {
  importId: string
}

export type CancelKnowledgeImportQuery = {
  workspaceId: string
}

export type CancelKnowledgeImportHeaders = {
  'upload-token'?: string
}

type CancelKnowledgeImportResponseRef0 = {
  filename: string
  message: string
}

type CancelKnowledgeImportResponseRef1 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  knowledgeBaseId: string | null
  documentsTotal: number
  documentsImported: number
  documentsFailed: number
  vectorsReused: boolean
  failures: Array<CancelKnowledgeImportResponseRef0>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type CancelKnowledgeImportResponse = {
  data: CancelKnowledgeImportResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/access-requests/[requestId]/cancel` */
export type CancelOrganizationAccessRequestParams = {
  organizationId: string
  requestId: string
}

export type CancelOrganizationAccessRequestQuery = Record<string, never>

type CancelOrganizationAccessRequestResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type CancelOrganizationAccessRequestResponse = {
  data: CancelOrganizationAccessRequestResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/dispatches/[dispatchId]` */
export type CancelTableDispatchParams = {
  tableId: string
  dispatchId: string
}

export type CancelTableDispatchQuery = {
  workspaceId: string
}

type CancelTableDispatchResponseRef0 = {
  id: string
  tableId: string
  workspaceId: string
  status: 'pending' | 'dispatching' | 'complete' | 'canceled'
  mode: 'all' | 'incomplete' | 'new'
  scope: {
    groupIds: Array<string>
    rowIds?: Array<string>
    filtered?: boolean
    excludeRowIds?: Array<string>
  }
  limit: {
    type: 'rows'
    max: number
  } | null
  processedCount: number
  isManualRun: boolean
  requestedAt: string
  completedAt: string | null
  canceledAt: string | null
}

export type CancelTableDispatchResponse = {
  data: CancelTableDispatchResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/exports/[exportId]` */
export type CancelTableExportParams = {
  tableId: string
  exportId: string
}

export type CancelTableExportQuery = {
  workspaceId: string
}

type CancelTableExportResponseRef0 = {
  id: string
  tableId: string
  workspaceId: string
  format: 'csv' | 'json'
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type CancelTableExportResponse = {
  data: CancelTableExportResponseRef0
}

/** `DELETE /api/v2/tables/imports/[importId]` */
export type CancelTableImportParams = {
  importId: string
}

export type CancelTableImportQuery = {
  workspaceId: string
}

export type CancelTableImportHeaders = {
  'upload-token'?: string
}

type CancelTableImportResponseRef0 = {
  type: 'upload'
  name: string
  contentType: string
  size: number
}

type CancelTableImportResponseRef1 = {
  type: 'workspace_file'
  fileId: string
}

type CancelTableImportResponseRef2 = string

type CancelTableImportResponseRef3 = {
  code: string
  line: number | null
  message: string
}

type CancelTableImportResponseRef4 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  source: CancelTableImportResponseRef0 | CancelTableImportResponseRef1
  target:
    | {
        type: 'new'
        name: string
        folderPath?: CancelTableImportResponseRef2
      }
    | {
        type: 'existing'
        tableId: string
        mode: 'append' | 'replace'
      }
  tableId: string | null
  rowsProcessed: number
  rowsRejected: number
  cellsRejected: number
  rejectedSamples: Array<CancelTableImportResponseRef3>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type CancelTableImportResponse = {
  data: CancelTableImportResponseRef4
}

/** `POST /api/v2/tables/[tableId]/cancel-runs` */
export type CancelTableRunsParams = {
  tableId: string
}

export type CancelTableRunsQuery = Record<string, never>

type CancelTableRunsBodyRef0 =
  | {
      all: Array<
        | CancelTableRunsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | CancelTableRunsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type CancelTableRunsBody = {
  workspaceId: string
  scope: 'all' | 'row'
  rowId?: string
  filter?: CancelTableRunsBodyRef0
  excludeRowIds?: Array<string>
}

type CancelTableRunsResponseRef0 = {
  cancelled: number
}

export type CancelTableRunsResponse = {
  data: CancelTableRunsResponseRef0
}

/** `POST /api/v2/workflows/[workflowId]/runs/[runId]/cancel` */
export type CancelWorkflowRunParams = {
  workflowId: string
  runId: string
}

export type CancelWorkflowRunQuery = Record<string, never>

type CancelWorkflowRunResponseRef0 = {
  success: boolean
  runId: string
  redisAvailable: boolean
  durablyRecorded: boolean
  locallyAborted: boolean
  pausedCancelled: boolean
  reason?:
    | 'recorded'
    | 'already_cancelled'
    | 'already_completed'
    | 'already_failed'
    | 'redis_unavailable'
    | 'redis_write_failed'
    | 'paused_event_publish_failed'
    | 'paused_database_cancel_failed'
    | 'queue_cancelled'
    | 'active_resume_signal_failed'
    | 'cancellation_not_finalized'
}

export type CancelWorkflowRunResponse = {
  data: CancelWorkflowRunResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/access-requests/[requestId]/cancel` */
export type CancelWorkspaceAccessRequestParams = {
  workspaceId: string
  requestId: string
}

export type CancelWorkspaceAccessRequestQuery = Record<string, never>

type CancelWorkspaceAccessRequestResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type CancelWorkspaceAccessRequestResponse = {
  data: CancelWorkspaceAccessRequestResponseRef0
}

/** `POST /api/v2/chat` */
export type ChatQuery = Record<string, never>

export type ChatBody = {
  workspaceId: string
  message: string
  conversationId?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
}

export type ChatResponse = {
  data: {
    content: string
    conversationId: string
    model: string
    tokens?: {
      prompt?: number
      completion?: number
      total?: number
    }
    cost?: unknown
    toolCalls?: Array<Record<string, unknown>>
  }
}

/** `DELETE /api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit` */
export type ClearOrganizationWorkspaceBudgetParams = {
  organizationId: string
  workspaceId: string
}

export type ClearOrganizationWorkspaceBudgetQuery = Record<string, never>

type ClearOrganizationWorkspaceBudgetResponseRef0 = {
  creditLimit: number | null
  creditsUsed: number
  exhausted: boolean
  period: {
    start: string
    end: string
  }
  pendingRequestId: string | null
}

export type ClearOrganizationWorkspaceBudgetResponse = {
  data: ClearOrganizationWorkspaceBudgetResponseRef0
}

/** `GET /api/v2/workflows/[workflowId]/versions/compare` */
export type CompareWorkflowVersionsParams = {
  workflowId: string
}

export type CompareWorkflowVersionsQuery = {
  base: number
  target: number
}

type CompareWorkflowVersionsResponseRef0 = {
  workflowId: string
  base: number
  target: number
  diff: {
    addedBlocks: Array<{
      id: string
      type: string
      name?: string
    }>
    removedBlocks: Array<{
      id: string
      type: string
      name?: string
    }>
    modifiedBlocks: Array<{
      id: string
      type: string
      name?: string
      changes: Array<{
        field: string
        oldValue:
          | {
              kind: 'unset'
            }
          | {
              kind: 'redacted'
            }
          | {
              kind: 'value'
              value: unknown
            }
        newValue:
          | {
              kind: 'unset'
            }
          | {
              kind: 'redacted'
            }
          | {
              kind: 'value'
              value: unknown
            }
        scope: 'block' | 'subblock'
      }>
    }>
    edgeChanges: {
      added: number
      removed: number
      addedDetails: Array<{
        source: string
        target: string
        sourceHandle?: string
        targetHandle?: string
        sourceName: string
        targetName: string
      }>
      removedDetails: Array<{
        source: string
        target: string
        sourceHandle?: string
        targetHandle?: string
        sourceName: string
        targetName: string
      }>
    }
    loopChanges: {
      added: number
      removed: number
      modified: number
    }
    parallelChanges: {
      added: number
      removed: number
      modified: number
    }
    containerChanges: Array<{
      id: string
      kind: 'loop' | 'parallel'
      name?: string
      changes: Array<{
        field: string
        oldValue:
          | {
              kind: 'unset'
            }
          | {
              kind: 'redacted'
            }
          | {
              kind: 'value'
              value: unknown
            }
        newValue:
          | {
              kind: 'unset'
            }
          | {
              kind: 'redacted'
            }
          | {
              kind: 'value'
              value: unknown
            }
      }>
      nodesAdded: Array<string>
      nodesRemoved: Array<string>
    }>
    variableChanges: {
      added: number
      removed: number
      modified: number
      addedNames: Array<string>
      removedNames: Array<string>
      modifiedNames: Array<string>
    }
    hasChanges: boolean
  }
}

export type CompareWorkflowVersionsResponse = {
  data: CompareWorkflowVersionsResponseRef0
}

/** `POST /api/v2/files/uploads/[uploadId]/complete` */
export type CompleteFileUploadParams = {
  uploadId: string
}

export type CompleteFileUploadQuery = {
  workspaceId: string
}

export type CompleteFileUploadHeaders = {
  'upload-token': string
}

type CompleteFileUploadResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

type CompleteFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: CompleteFileUploadResponseRef0 | null
}

export type CompleteFileUploadResponse = {
  data: CompleteFileUploadResponseRef1
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/complete` */
export type CompleteKnowledgeDocumentUploadParams = {
  knowledgeBaseId: string
  uploadId: string
}

export type CompleteKnowledgeDocumentUploadQuery = {
  workspaceId: string
}

export type CompleteKnowledgeDocumentUploadHeaders = {
  'upload-token': string
}

type CompleteKnowledgeDocumentUploadResponseRef0 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
}

type CompleteKnowledgeDocumentUploadResponseRef1 = {
  id: string
  knowledgeBaseId: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  document: CompleteKnowledgeDocumentUploadResponseRef0 | null
}

export type CompleteKnowledgeDocumentUploadResponse = {
  data: CompleteKnowledgeDocumentUploadResponseRef1
}

/** `POST /api/v2/knowledge/imports/[importId]/complete` */
export type CompleteKnowledgeImportParams = {
  importId: string
}

export type CompleteKnowledgeImportQuery = {
  workspaceId: string
}

export type CompleteKnowledgeImportHeaders = {
  'upload-token': string
}

type CompleteKnowledgeImportResponseRef0 = {
  filename: string
  message: string
}

type CompleteKnowledgeImportResponseRef1 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  knowledgeBaseId: string | null
  documentsTotal: number
  documentsImported: number
  documentsFailed: number
  vectorsReused: boolean
  failures: Array<CompleteKnowledgeImportResponseRef0>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type CompleteKnowledgeImportResponse = {
  data: CompleteKnowledgeImportResponseRef1
}

/** `POST /api/v2/projects/[projectId]/files/uploads/[uploadId]/complete` */
export type CompleteProjectFileUploadParams = {
  projectId: string
  uploadId: string
}

export type CompleteProjectFileUploadQuery = Record<string, never>

export type CompleteProjectFileUploadHeaders = {
  'upload-token': string
}

type CompleteProjectFileUploadResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

type CompleteProjectFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: CompleteProjectFileUploadResponseRef0 | null
}

export type CompleteProjectFileUploadResponse = {
  data: CompleteProjectFileUploadResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/[importId]/complete` */
export type CompleteSourcePermissionImportParams = {
  organizationId: string
  sourceId: string
  importId: string
}

export type CompleteSourcePermissionImportQuery = Record<string, never>

export type CompleteSourcePermissionImportBody = {
  discoveryId?: string
}

export type CompleteSourcePermissionImportResponse = {
  data: {
    revision: number
  }
}

/** `POST /api/v2/tables/imports/[importId]/complete` */
export type CompleteTableImportParams = {
  importId: string
}

export type CompleteTableImportQuery = {
  workspaceId: string
}

export type CompleteTableImportHeaders = {
  'upload-token': string
}

type CompleteTableImportResponseRef0 = {
  type: 'upload'
  name: string
  contentType: string
  size: number
}

type CompleteTableImportResponseRef1 = {
  type: 'workspace_file'
  fileId: string
}

type CompleteTableImportResponseRef2 = string

type CompleteTableImportResponseRef3 = {
  code: string
  line: number | null
  message: string
}

type CompleteTableImportResponseRef4 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  source: CompleteTableImportResponseRef0 | CompleteTableImportResponseRef1
  target:
    | {
        type: 'new'
        name: string
        folderPath?: CompleteTableImportResponseRef2
      }
    | {
        type: 'existing'
        tableId: string
        mode: 'append' | 'replace'
      }
  tableId: string | null
  rowsProcessed: number
  rowsRejected: number
  cellsRejected: number
  rejectedSamples: Array<CompleteTableImportResponseRef3>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type CompleteTableImportResponse = {
  data: CompleteTableImportResponseRef4
}

/** `POST /api/v2/files/copy` */
export type CopyFileItemsQuery = Record<string, never>

export type CopyFileItemsBody = {
  source: {
    owner: {
      entityType: 'workspace' | 'project'
      entityId: string
    }
    fileIds?: Array<string>
    folderIds?: Array<string>
  }
  destination: {
    owner: {
      entityType: 'workspace' | 'project'
      entityId: string
    }
    folderId?: string | null
  }
}

export type CopyFileItemsResponse = {
  data: {
    files: Array<{
      id: string
      name: string
      size: number
      type: string
      width?: number | null
      height?: number | null
      uploadedBy: string
      folderId: string | null
      folderPath?: string | null
      deletedAt: string | null
      uploadedAt: string
      updatedAt: string
      contentUpdatedAt: string | null
      lastUsedAt?: string | null
      revision: string
      owner: {
        entityType: 'workspace' | 'project'
        entityId: string
      }
    }>
    folders: Array<{
      id: string
      userId: string
      name: string
      parentId: string | null
      path: string
      sortOrder: number
      deletedAt: string | null
      createdAt: string
      updatedAt: string
      owner: {
        entityType: 'workspace' | 'project'
        entityId: string
      }
    }>
  }
}

/** `POST /api/v2/organizations/[organizationId]/access-grants` */
export type CreateAccessGrantParams = {
  organizationId: string
}

export type CreateAccessGrantQuery = Record<string, never>

export type CreateAccessGrantBody = {
  name: string
  reason: string
  items: Array<string>
  appliesEverywhere?: boolean
  workspaceIds?: Array<string>
  endsAt?: string | null
  members?: Array<{
    userId: string
    endsAt?: string | null
  }>
  directoryGroupId?: string
}

type CreateAccessGrantResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
  members: Array<{
    userId: string
    name: string | null
    email: string
    endsAt: string | null
    addedBy: string | null
    createdAt: string
  }>
}

export type CreateAccessGrantResponse = {
  data: CreateAccessGrantResponseRef0
}

/** `POST /api/v2/credentials/connections` */
export type CreateCredentialConnectionQuery = Record<string, never>

export type CreateCredentialConnectionBody =
  | {
      workspaceId: string
      displayName: string
      providerId: 'quickbooks'
      oauthClientConfig: {
        clientId: string
        clientSecret: string
        environment: 'sandbox' | 'production'
        webhookVerifierToken: string
      }
    }
  | {
      workspaceId: string
      displayName: string
      providerId:
        | 'greenhouse'
        | 'github-repositories'
        | 'google-email'
        | 'google-drive'
        | 'google-docs'
        | 'google-sheets'
        | 'google-forms'
        | 'google-calendar'
        | 'google-contacts'
        | 'google-ads'
        | 'google-bigquery'
        | 'google-tasks'
        | 'google-vault'
        | 'google-groups'
        | 'google-chat'
        | 'google-meet'
        | 'google-workspace-admin'
        | 'vertex-ai'
        | 'microsoft-ad'
        | 'microsoft-dataverse'
        | 'microsoft-excel'
        | 'microsoft-intune'
        | 'microsoft-onenote'
        | 'microsoft-planner'
        | 'microsoft-powerbi'
        | 'microsoft-teams'
        | 'microsoft-word'
        | 'outlook'
        | 'onedrive'
        | 'sharepoint'
        | 'x'
        | 'tiktok'
        | 'confluence'
        | 'jira'
        | 'airtable'
        | 'bitbucket'
        | 'notion'
        | 'clickup'
        | 'linear'
        | 'manageengine-sdp'
        | 'monday'
        | 'box'
        | 'dropbox'
        | 'bamboohr'
        | 'shopify'
        | 'slack'
        | 'reddit'
        | 'wealthbox'
        | 'webflow'
        | 'trello'
        | 'asana'
        | 'attio'
        | 'calcom'
        | 'docusign'
        | 'pipedrive'
        | 'ramp'
        | 'helpscout'
        | 'autodesk'
        | 'hubspot'
        | 'apollo'
        | 'linkedin'
        | 'instagram'
        | 'salesforce'
        | 'salesforce-sandbox'
        | 'zoho-desk'
        | 'zoom'
        | 'wordpress'
        | 'spotify'
    }
  | {
      workspaceId: string
      credentialId: string
      oauthClientConfig?: {
        clientId: string
        clientSecret: string
        environment: 'sandbox' | 'production'
        webhookVerifierToken: string
      }
    }

type CreateCredentialConnectionResponseRef0 = {
  authorizationUrl: string
  draftId: string
  expiresAt: string
}

export type CreateCredentialConnectionResponse = {
  data: CreateCredentialConnectionResponseRef0
}

/** `POST /api/v2/credentials/workload-identity/subjects` */
export type CreateCredentialWorkloadIdentitySubjectQuery = Record<string, never>

export type CreateCredentialWorkloadIdentitySubjectBody = {
  workspaceId: string
  providerId:
    | 'aws-service-account'
    | 'databricks-service-account'
    | 'snowflake-service-account'
    | 'microsoft-app-service-account'
    | 'google-service-account'
  subject?: string
}

type CreateCredentialWorkloadIdentitySubjectResponseRef0 = {
  issuer: string
  audience?: string
  subject: string
  subjectProof: string
  expiresAt: string
  subjectIssuedAt: string
  subjectHeldUntil: string
  keylessConfig: {
    authType: string
    subject: string
    subjectProof: string
  }
  requiredConfigFields: Array<string>
  optionalConfigFields: Array<string>
}

export type CreateCredentialWorkloadIdentitySubjectResponse = {
  data: CreateCredentialWorkloadIdentitySubjectResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources` */
export type CreateCustomSearchSourceParams = {
  organizationId: string
}

export type CreateCustomSearchSourceQuery = Record<string, never>

export type CreateCustomSearchSourceBody = {
  name: string
  url: string
  authorizationServer: string
  headers?: Array<{
    name: string
    value: string | null
  }>
  oauthClientId?: string | null
  oauthClientSecret?: string | null
}

export type CreateCustomSearchSourceResponse = {
  data: {
    id: string
    name: string
    webUrl: string
  }
}

/** `POST /api/v2/custom-tools` */
export type CreateCustomToolQuery = Record<string, never>

export type CreateCustomToolBody = {
  workspaceId: string
  title: string
  schema: {
    type: 'function'
    function: {
      name: string
      description?: string
      parameters: {
        type: string
        properties: Record<string, unknown>
        required?: Array<string>
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  code: string
}

type CreateCustomToolResponseRef0 = {
  id: string
  title: string
  schema: {
    type: 'function'
    function: {
      name: string
      description?: string
      parameters: {
        type: string
        properties: Record<string, unknown>
        required?: Array<string>
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  code: string
  createdAt: string
  updatedAt: string
}

export type CreateCustomToolResponse = {
  data: CreateCustomToolResponseRef0
}

/** `POST /api/v2/files` */
export type CreateFileQuery = Record<string, never>

type CreateFileBodyRef0 = string

export type CreateFileBody = {
  workspaceId: string
  name: string
  contentType?: string
  folderPath?: CreateFileBodyRef0
  content?: string
  encoding?: 'utf-8' | 'base64'
}

type CreateFileResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  revision?: string
}

export type CreateFileResponse = {
  data: CreateFileResponseRef0
}

/** `POST /api/v2/files/folders` */
export type CreateFileFolderQuery = Record<string, never>

type CreateFileFolderBodyRef0 = string

export type CreateFileFolderBody = {
  workspaceId: string
  path: CreateFileFolderBodyRef0
}

type CreateFileFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type CreateFileFolderResponse = {
  data: CreateFileFolderResponseRef0
}

/** `POST /api/v2/files/uploads` */
export type CreateFileUploadQuery = Record<string, never>

type CreateFileUploadBodyRef0 = string

export type CreateFileUploadBody = {
  workspaceId: string
  name: string
  contentType: string
  size: number
  folderPath?: CreateFileUploadBodyRef0
}

type CreateFileUploadResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

type CreateFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: CreateFileUploadResponseRef0 | null
}

type CreateFileUploadResponseRef2 = {
  method: 'put'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateFileUploadResponseRef3 = {
  method: 'multipart'
  partSize: number
  partCount: number
}

type CreateFileUploadResponseRef4 = {
  session: CreateFileUploadResponseRef1
  uploadToken: string
  transfer: CreateFileUploadResponseRef2 | CreateFileUploadResponseRef3
}

export type CreateFileUploadResponse = {
  data: CreateFileUploadResponseRef4
}

/** `POST /api/v2/files/uploads/[uploadId]/parts` */
export type CreateFileUploadPartUrlsParams = {
  uploadId: string
}

export type CreateFileUploadPartUrlsQuery = {
  workspaceId: string
}

export type CreateFileUploadPartUrlsBody = {
  partNumbers: Array<number>
}

export type CreateFileUploadPartUrlsHeaders = {
  'upload-token': string
}

type CreateFileUploadPartUrlsResponseRef0 = {
  partNumber: number
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateFileUploadPartUrlsResponseRef1 = {
  parts: Array<CreateFileUploadPartUrlsResponseRef0>
}

export type CreateFileUploadPartUrlsResponse = {
  data: CreateFileUploadPartUrlsResponseRef1
}

/** `POST /api/v2/knowledge` */
export type CreateKnowledgeBaseQuery = Record<string, never>

type CreateKnowledgeBaseBodyRef0 = {
  maxSize?: number
  minSize?: number
  overlap?: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
}

type CreateKnowledgeBaseBodyRef1 = string

export type CreateKnowledgeBaseBody = {
  workspaceId: string
  name: string
  description?: string
  chunkingConfig?: CreateKnowledgeBaseBodyRef0
  folderPath?: CreateKnowledgeBaseBodyRef1
}

type CreateKnowledgeBaseResponseRef0 = {
  maxSize: number
  minSize: number
  overlap: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
  [key: string]: unknown
}

type CreateKnowledgeBaseResponseRef1 = {
  id: string
  name: string
  description: string | null
  tokenCount: number
  embeddingModel: string
  embeddingDimension: number
  chunkingConfig: CreateKnowledgeBaseResponseRef0
  docCount?: number
  connectorTypes?: Array<string>
  createdAt: string
  updatedAt: string
  webUrl: string
  ownerEmail: string
  folderPath: string
  deletedAt: string | null
}

export type CreateKnowledgeBaseResponse = {
  data: CreateKnowledgeBaseResponseRef1
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks` */
export type CreateKnowledgeChunkParams = {
  documentId: string
  knowledgeBaseId: string
}

export type CreateKnowledgeChunkQuery = Record<string, never>

export type CreateKnowledgeChunkBody = {
  workspaceId: string
  content: string
  enabled?: boolean
}

type CreateKnowledgeChunkResponseRef0 = {
  id: string
  chunkIndex: number
  content: string
  contentLength: number
  tokenCount: number
  enabled: boolean
  startOffset: number
  endOffset: number
  tag1: string | null
  tag2: string | null
  tag3: string | null
  tag4: string | null
  tag5: string | null
  tag6: string | null
  tag7: string | null
  createdAt: string
  updatedAt: string
}

export type CreateKnowledgeChunkResponse = {
  data: CreateKnowledgeChunkResponseRef0
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/connectors` */
export type CreateKnowledgeConnectorParams = {
  knowledgeBaseId: string
}

export type CreateKnowledgeConnectorQuery = Record<string, never>

export type CreateKnowledgeConnectorBody = {
  workspaceId: string
  connectorType: string
  credentialId?: string
  apiKey?: string
  sourceConfig: Record<string, unknown>
  syncIntervalMinutes?: number
}

type CreateKnowledgeConnectorResponseRef0 = {
  id: string
  knowledgeBaseId: string
  connectorType: string
  credentialId: string | null
  sourceConfig: Record<string, unknown>
  syncMode: string
  syncIntervalMinutes: number
  status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
  lastSyncAt: string | null
  lastSyncError: string | null
  lastSyncDocCount: number | null
  nextSyncAt: string | null
  consecutiveFailures: number
  restorableUntil: string | null
  createdAt: string
  updatedAt: string
}

export type CreateKnowledgeConnectorResponse = {
  data: CreateKnowledgeConnectorResponseRef0
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/documents/uploads` */
export type CreateKnowledgeDocumentUploadParams = {
  knowledgeBaseId: string
}

export type CreateKnowledgeDocumentUploadQuery = Record<string, never>

export type CreateKnowledgeDocumentUploadBody = {
  workspaceId: string
  name: string
  contentType: string
  size: number
  tag1?: string
  tag2?: string
  tag3?: string
  tag4?: string
  tag5?: string
  tag6?: string
  tag7?: string
  processingOptions?: {
    recipe?: 'default' | 'plain' | 'markdown' | 'code'
    lang?: string
  }
}

type CreateKnowledgeDocumentUploadResponseRef0 = {
  id: string
  knowledgeBaseId: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  document: CreateKnowledgeDocumentUploadResponseRef1 | null
}

type CreateKnowledgeDocumentUploadResponseRef1 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
}

type CreateKnowledgeDocumentUploadResponseRef2 =
  CreateKnowledgeDocumentUploadResponseRef3 | CreateKnowledgeDocumentUploadResponseRef4

type CreateKnowledgeDocumentUploadResponseRef3 = {
  method: 'put'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateKnowledgeDocumentUploadResponseRef4 = {
  method: 'multipart'
  partSize: number
  partCount: number
}

type CreateKnowledgeDocumentUploadResponseRef5 = {
  session: CreateKnowledgeDocumentUploadResponseRef0
  uploadToken: string
  transfer: CreateKnowledgeDocumentUploadResponseRef2
}

export type CreateKnowledgeDocumentUploadResponse = {
  data: CreateKnowledgeDocumentUploadResponseRef5
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/parts` */
export type CreateKnowledgeDocumentUploadPartUrlsParams = {
  knowledgeBaseId: string
  uploadId: string
}

export type CreateKnowledgeDocumentUploadPartUrlsQuery = {
  workspaceId: string
}

export type CreateKnowledgeDocumentUploadPartUrlsBody = {
  partNumbers: Array<number>
}

export type CreateKnowledgeDocumentUploadPartUrlsHeaders = {
  'upload-token': string
}

type CreateKnowledgeDocumentUploadPartUrlsResponseRef0 = {
  partNumber: number
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateKnowledgeDocumentUploadPartUrlsResponseRef1 = {
  parts: Array<CreateKnowledgeDocumentUploadPartUrlsResponseRef0>
}

export type CreateKnowledgeDocumentUploadPartUrlsResponse = {
  data: CreateKnowledgeDocumentUploadPartUrlsResponseRef1
}

/** `POST /api/v2/knowledge/folders` */
export type CreateKnowledgeFolderQuery = Record<string, never>

type CreateKnowledgeFolderBodyRef0 = string

export type CreateKnowledgeFolderBody = {
  workspaceId: string
  path: CreateKnowledgeFolderBodyRef0
}

type CreateKnowledgeFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type CreateKnowledgeFolderResponse = {
  data: CreateKnowledgeFolderResponseRef0
}

/** `POST /api/v2/knowledge/imports` */
export type CreateKnowledgeImportQuery = Record<string, never>

type CreateKnowledgeImportBodyRef0 = {
  type: 'upload'
  name: string
  contentType: string
  size: number
}

export type CreateKnowledgeImportBody = {
  workspaceId: string
  name?: string
  source: CreateKnowledgeImportBodyRef0
}

type CreateKnowledgeImportResponseRef0 = {
  filename: string
  message: string
}

type CreateKnowledgeImportResponseRef1 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  knowledgeBaseId: string | null
  documentsTotal: number
  documentsImported: number
  documentsFailed: number
  vectorsReused: boolean
  failures: Array<CreateKnowledgeImportResponseRef0>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

type CreateKnowledgeImportResponseRef2 = {
  method: 'put'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateKnowledgeImportResponseRef3 = {
  method: 'multipart'
  partSize: number
  partCount: number
}

type CreateKnowledgeImportResponseRef4 = {
  session: CreateKnowledgeImportResponseRef1
  uploadToken: string
  transfer: CreateKnowledgeImportResponseRef2 | CreateKnowledgeImportResponseRef3
}

export type CreateKnowledgeImportResponse = {
  data: CreateKnowledgeImportResponseRef4
}

/** `POST /api/v2/knowledge/imports/[importId]/parts` */
export type CreateKnowledgeImportPartUrlsParams = {
  importId: string
}

export type CreateKnowledgeImportPartUrlsQuery = {
  workspaceId: string
}

export type CreateKnowledgeImportPartUrlsBody = {
  partNumbers: Array<number>
}

export type CreateKnowledgeImportPartUrlsHeaders = {
  'upload-token': string
}

type CreateKnowledgeImportPartUrlsResponseRef0 = {
  partNumber: number
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateKnowledgeImportPartUrlsResponseRef1 = {
  parts: Array<CreateKnowledgeImportPartUrlsResponseRef0>
}

export type CreateKnowledgeImportPartUrlsResponse = {
  data: CreateKnowledgeImportPartUrlsResponseRef1
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/tags` */
export type CreateKnowledgeTagParams = {
  knowledgeBaseId: string
}

export type CreateKnowledgeTagQuery = Record<string, never>

export type CreateKnowledgeTagBody = {
  workspaceId: string
  displayName: string
  fieldType?: 'text' | 'number' | 'date' | 'boolean'
  tagSlot?:
    | 'tag1'
    | 'tag2'
    | 'tag3'
    | 'tag4'
    | 'tag5'
    | 'tag6'
    | 'tag7'
    | 'number1'
    | 'number2'
    | 'number3'
    | 'number4'
    | 'number5'
    | 'date1'
    | 'date2'
    | 'boolean1'
    | 'boolean2'
    | 'boolean3'
}

type CreateKnowledgeTagResponseRef0 = {
  id: string
  displayName: string
  tagSlot: string
  fieldType: string
}

export type CreateKnowledgeTagResponse = {
  data: CreateKnowledgeTagResponseRef0
}

/** `POST /api/v2/mcp-servers` */
export type CreateMcpServerQuery = Record<string, never>

export type CreateMcpServerBody = {
  workspaceId: string
  name: string
  description?: string
  transport?: 'streamable-http'
  url: string
  authType?: 'none' | 'headers' | 'oauth'
  headers?: Record<string, string>
  timeout?: number
  retries?: number
  enabled?: boolean
  oauthClientId?: string | null
  oauthClientSecret?: string | null
}

type CreateMcpServerResponseRef0 = {
  id: string
  name: string
  description?: string
  transport: 'streamable-http'
  authType?: 'none' | 'headers' | 'oauth'
  url?: string
  timeout?: number
  retries?: number
  enabled: boolean
  connectionStatus?: 'connected' | 'disconnected' | 'error'
  lastError?: string | null
  toolCount?: number
  lastToolsRefresh?: string
  lastConnected?: string
  createdAt: string
  updatedAt: string
  oauthClientId?: string
  hasHeaders: boolean
  headerNames: Array<string>
  hasOauthClientSecret: boolean
}

export type CreateMcpServerResponse = {
  data: CreateMcpServerResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/access-requests` */
export type CreateOrganizationAccessRequestParams = {
  organizationId: string
}

export type CreateOrganizationAccessRequestQuery = Record<string, never>

export type CreateOrganizationAccessRequestBody = {
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
  reason?: string
  requesterUserId?: string
  context?: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  }
}

type CreateOrganizationAccessRequestResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type CreateOrganizationAccessRequestResponse = {
  data: CreateOrganizationAccessRequestResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/invitations` */
export type CreateOrganizationInvitationParams = {
  organizationId: string
}

export type CreateOrganizationInvitationQuery = Record<string, never>

export type CreateOrganizationInvitationBody = {
  email: string
  role?: 'member' | 'admin'
  seatClass?: 'platform' | 'search'
}

type CreateOrganizationInvitationResponseRef0 = {
  id: string
  organizationId: string
  email: string
  role: 'member' | 'admin'
  seatClass: 'platform' | 'search'
  kind: 'organization' | 'workspace'
  membershipIntent: 'internal' | 'external'
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired'
  createdAt: string
  expiresAt: string
}

export type CreateOrganizationInvitationResponse = {
  data: CreateOrganizationInvitationResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/webhooks` */
export type CreateOrganizationWebhookParams = {
  organizationId: string
}

export type CreateOrganizationWebhookQuery = Record<string, never>

export type CreateOrganizationWebhookBody = {
  url: string
  eventTypes: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  description?: string
}

type CreateOrganizationWebhookResponseRef0 = {
  id: string
  url: string
  description: string | null
  eventTypes: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  enabled: boolean
  disabledReason: 'manual' | 'failing' | null
  disabledAt: string | null
  failingSince: string | null
  lastSuccessAt: string | null
  secretRotatedAt: string | null
  previousSecretExpiresAt: string | null
  createdAt: string
  updatedAt: string
  secret: string
}

export type CreateOrganizationWebhookResponse = {
  data: CreateOrganizationWebhookResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/workspaces` */
export type CreateOrganizationWorkspaceParams = {
  organizationId: string
}

export type CreateOrganizationWorkspaceQuery = Record<string, never>

export type CreateOrganizationWorkspaceBody = {
  name: string
  ownerUserId: string
  permissionGroupId?: string
  creditLimit?: number
  context?: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  }
}

type CreateOrganizationWorkspaceResponseRef0 = {
  id: string
  name: string
  ownerUserId: string
  permissionGroupId: string | null
  externalRef: string | null
  createdAt: string
}

export type CreateOrganizationWorkspaceResponse = {
  data: CreateOrganizationWorkspaceResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/permission-groups` */
export type CreatePermissionGroupParams = {
  organizationId: string
}

export type CreatePermissionGroupQuery = Record<string, never>

export type CreatePermissionGroupBody = {
  name: string
  description?: string
  config?: {
    allowedIntegrations?: Array<string> | null
    allowedModelProviders?: Array<string> | null
    deniedModels?: Array<string>
    deniedTools?: Array<string>
    hideTraceSpans?: boolean
    hideKnowledgeBaseTab?: boolean
    hideTablesTab?: boolean
    hideCopilot?: boolean
    hideIntegrationsTab?: boolean
    hideSecretsTab?: boolean
    hideApiKeysTab?: boolean
    hideInboxTab?: boolean
    hideFilesTab?: boolean
    disableMcpTools?: boolean
    disableCustomTools?: boolean
    disableSkills?: boolean
    disableInvitations?: boolean
    disablePublicApi?: boolean
    disablePublicFileSharing?: boolean
    allowedFileShareAuthTypes?: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi?: boolean
    hideDeployMcp?: boolean
    hideDeployChatbot?: boolean
    allowedChatDeployAuthTypes?: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys?: boolean
    disableLogExport?: boolean
    hideCostInfo?: boolean
    disableKnowledgeBaseCreation?: boolean
    disableKnowledgeBaseFileUpload?: boolean
    allowedKnowledgeConnectors?: Array<string> | null
    disableTableCreation?: boolean
    disableTableExport?: boolean
    disableBulkFileDownload?: boolean
    disablePersonalCredentials?: boolean
    disableWorkspaceCreation?: boolean
    hideOrgMemberDirectory?: boolean
    disableCliAccess?: boolean
    disableWebhookTriggers?: boolean
    disableToolAutoApproval?: boolean
    hideSandboxesTab?: boolean
    disableOAuthAppAccess?: boolean
    disableKnowledgeBaseExport?: boolean
    deniedPartialAccessProjectIssues?: Array<string>
    defaultAgentModel?: string | null
    deniedAccessRequests?: Array<string>
    disableComputerUse?: boolean
    allowedOAuthApps?: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors?: Array<'cohere' | 'falai'>
    invitationApproval?: 'none' | 'required'
    disableBrowserTelemetry?: boolean
    allowSearchApi?: boolean
    disableBrowserSavedLogins?: boolean
  }
  isDefault?: boolean
  workspaceIds?: Array<string>
}

type CreatePermissionGroupResponseRef0 = {
  id: string
  organizationId: string
  name: string
  description: string | null
  config: {
    allowedIntegrations: Array<string> | null
    allowedModelProviders: Array<string> | null
    deniedModels: Array<string>
    deniedTools: Array<string>
    hideTraceSpans: boolean
    hideKnowledgeBaseTab: boolean
    hideTablesTab: boolean
    hideCopilot: boolean
    hideIntegrationsTab: boolean
    hideSecretsTab: boolean
    hideApiKeysTab: boolean
    hideInboxTab: boolean
    hideFilesTab: boolean
    disableMcpTools: boolean
    disableCustomTools: boolean
    disableSkills: boolean
    disableInvitations: boolean
    disablePublicApi: boolean
    disablePublicFileSharing: boolean
    allowedFileShareAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi: boolean
    hideDeployMcp: boolean
    hideDeployChatbot: boolean
    allowedChatDeployAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys: boolean
    disableLogExport: boolean
    hideCostInfo: boolean
    disableKnowledgeBaseCreation: boolean
    disableKnowledgeBaseFileUpload: boolean
    allowedKnowledgeConnectors: Array<string> | null
    disableTableCreation: boolean
    disableTableExport: boolean
    disableBulkFileDownload: boolean
    disablePersonalCredentials: boolean
    disableWorkspaceCreation: boolean
    hideOrgMemberDirectory: boolean
    disableCliAccess: boolean
    disableWebhookTriggers: boolean
    disableToolAutoApproval: boolean
    hideSandboxesTab: boolean
    disableOAuthAppAccess: boolean
    disableKnowledgeBaseExport: boolean
    deniedPartialAccessProjectIssues: Array<string>
    defaultAgentModel: string | null
    deniedAccessRequests: Array<string>
    disableComputerUse: boolean
    allowedOAuthApps: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors: Array<'cohere' | 'falai'>
    invitationApproval: 'none' | 'required'
    disableBrowserTelemetry: boolean
    allowSearchApi: boolean
    disableBrowserSavedLogins: boolean
  }
  isDefault: boolean
  workspaceIds: Array<string>
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type CreatePermissionGroupResponse = {
  data: CreatePermissionGroupResponseRef0
}

/** `POST /api/v2/projects/[projectId]/files` */
export type CreateProjectFileParams = {
  projectId: string
}

export type CreateProjectFileQuery = Record<string, never>

type CreateProjectFileBodyRef0 = string

export type CreateProjectFileBody = {
  name: string
  contentType?: string
  content?: string
  encoding?: 'utf-8' | 'base64'
  folderPath?: CreateProjectFileBodyRef0
}

type CreateProjectFileResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

export type CreateProjectFileResponse = {
  data: CreateProjectFileResponseRef0
}

/** `POST /api/v2/projects/[projectId]/files/folders` */
export type CreateProjectFileFolderParams = {
  projectId: string
}

export type CreateProjectFileFolderQuery = Record<string, never>

export type CreateProjectFileFolderBody = {
  name: string
  parentId?: string | null
}

export type CreateProjectFileFolderResponse = {
  data: {
    id: string
    userId: string
    name: string
    parentId: string | null
    path: string
    sortOrder: number
    deletedAt: string | null
    createdAt: string
    updatedAt: string
    owner: {
      entityType: 'project'
      entityId: string
    }
  }
}

/** `POST /api/v2/projects/[projectId]/files/uploads` */
export type CreateProjectFileUploadParams = {
  projectId: string
}

export type CreateProjectFileUploadQuery = Record<string, never>

type CreateProjectFileUploadBodyRef0 = string

export type CreateProjectFileUploadBody = {
  name: string
  contentType: string
  size: number
  folderPath?: CreateProjectFileUploadBodyRef0
  folderId?: string | null
}

type CreateProjectFileUploadResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

type CreateProjectFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: CreateProjectFileUploadResponseRef0 | null
}

type CreateProjectFileUploadResponseRef2 = {
  method: 'put'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateProjectFileUploadResponseRef3 = {
  method: 'multipart'
  partSize: number
  partCount: number
}

type CreateProjectFileUploadResponseRef4 = {
  session: CreateProjectFileUploadResponseRef1
  uploadToken: string
  transfer: CreateProjectFileUploadResponseRef2 | CreateProjectFileUploadResponseRef3
}

export type CreateProjectFileUploadResponse = {
  data: CreateProjectFileUploadResponseRef4
}

/** `POST /api/v2/sandboxes` */
export type CreateSandboxQuery = Record<string, never>

export type CreateSandboxBody = {
  workspaceId: string
  name: string
  language: 'javascript' | 'python'
  dependencies?: Array<string>
  cliTools?: Array<
    | 'google-cloud-cli@577.0.0-r1'
    | 'aws-cli@2.36.15-r1'
    | 'azure-cli@2.89.0-r1'
    | 'doctl@1.166.0-r1'
    | 'github-cli@2.97.0-r1'
    | 'gitlab-cli@1.111.0-r1'
    | 'kubectl@1.36.3-r1'
    | 'helm@4.2.3-r1'
    | 'kustomize@5.8.1-r1'
    | 'argocd@3.4.6-r1'
    | 'terraform@1.15.8-r1'
    | 'pulumi@3.255.0-r1'
    | 'supabase-cli@2.111.0-r1'
    | 'firebase-cli@15.25.1-r1'
    | 'flyctl@0.4.78-r1'
    | 'railway-cli@5.30.4-r1'
    | 'stripe-cli@1.45.0-r1'
    | 'duckdb@1.5.5-r1'
    | 'rclone@1.75.0-r1'
    | 'restic@0.19.1-r1'
    | 'minio-mc@RELEASE.2025-08-13T08-35-41Z-r1'
    | 'mongosh@2.9.2-r1'
    | 'sops@3.13.3-r1'
    | 'age@1.3.1-r1'
  >
  systemPackages?: Array<string>
}

type CreateSandboxResponseRef0 = {
  id: string
  name: string
  language: 'javascript' | 'python'
  dependencies: Array<string>
  cliTools: Array<
    | 'google-cloud-cli@577.0.0-r1'
    | 'aws-cli@2.36.15-r1'
    | 'azure-cli@2.89.0-r1'
    | 'doctl@1.166.0-r1'
    | 'github-cli@2.97.0-r1'
    | 'gitlab-cli@1.111.0-r1'
    | 'kubectl@1.36.3-r1'
    | 'helm@4.2.3-r1'
    | 'kustomize@5.8.1-r1'
    | 'argocd@3.4.6-r1'
    | 'terraform@1.15.8-r1'
    | 'pulumi@3.255.0-r1'
    | 'supabase-cli@2.111.0-r1'
    | 'firebase-cli@15.25.1-r1'
    | 'flyctl@0.4.78-r1'
    | 'railway-cli@5.30.4-r1'
    | 'stripe-cli@1.45.0-r1'
    | 'duckdb@1.5.5-r1'
    | 'rclone@1.75.0-r1'
    | 'restic@0.19.1-r1'
    | 'minio-mc@RELEASE.2025-08-13T08-35-41Z-r1'
    | 'mongosh@2.9.2-r1'
    | 'sops@3.13.3-r1'
    | 'age@1.3.1-r1'
  >
  systemPackages: Array<string>
  buildStatus: 'pending' | 'building' | 'ready' | 'failed' | null
  errorCode: string | null
  errorMessage: string | null
  errorDetail: string | null
  builtAt: string | null
  createdAt: string
  updatedAt: string
}

export type CreateSandboxResponse = {
  data: CreateSandboxResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/sources` */
export type CreateSearchSourceParams = {
  organizationId: string
}

export type CreateSearchSourceQuery = Record<string, never>

export type CreateSearchSourceBody = {
  connectorType: string
  credentialId?: string
  apiKey?: string
  sourceConfig: Record<string, unknown>
  accessMode?: 'admin' | 'members'
  permissionConfig?: {
    provider: 'gitlab'
    mode: 'administrator' | 'csv'
    discoveryId?: string
    expectedRevision?: number
    userMapping?: {
      filename: string
      content: string
    }
    projectPermissions?: {
      filename: string
      content: string
    }
  }
}

export type CreateSearchSourceResponse = {
  data: {
    id: string
    connectorType: string
    credentialId: string | null
    sourceConfig: Record<string, unknown>
    status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
    createdAt: string
    updatedAt: string
    accessMode: 'admin' | 'members'
    approved: boolean
    permissionConfig: {
      provider: 'gitlab'
      mode: 'administrator' | 'csv'
      revision: number
      userMapping: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
      projectPermissions: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
    } | null
  }
}

/** `POST /api/v2/credentials` */
export type CreateServiceAccountCredentialQuery = Record<string, never>

export type CreateServiceAccountCredentialBody = {
  workspaceId: string
  type: 'service_account'
  providerId: string
  displayName?: string
  description?: string
  id?: string
  credentials: string
}

type CreateServiceAccountCredentialResponseRef0 = {
  id: string
  type: 'oauth' | 'service_account'
  displayName: string
  description: string | null
  providerId: string | null
  accountId: string | null
  hasServiceAccountKey: boolean
  expiresAt?: string
  needsReconnect?: boolean
  missingScopes?: Array<string>
  role: 'admin' | 'member'
  createdAt: string
  updatedAt: string
}

export type CreateServiceAccountCredentialResponse = {
  data: CreateServiceAccountCredentialResponseRef0
}

/** `POST /api/v2/skills` */
export type CreateSkillQuery = Record<string, never>

export type CreateSkillBody = {
  workspaceId: string
  name: string
  description: string
  content: string
}

type CreateSkillResponseRef0 = {
  id: string
  name: string
  description: string
  readOnly: boolean
  createdAt: string
  updatedAt: string
  content: string
}

export type CreateSkillResponse = {
  data: CreateSkillResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports` */
export type CreateSourcePermissionImportParams = {
  organizationId: string
  sourceId: string
}

export type CreateSourcePermissionImportQuery = Record<string, never>

export type CreateSourcePermissionImportBody = {
  provider: 'gitlab'
  expectedRevision: number
  userMapping: {
    filename: string
    parts: number
    rowCount: number
  }
  projectPermissions: {
    filename: string
    parts: number
    rowCount: number
    format?: 'project-readers'
  }
  discoveryId?: string
}

export type CreateSourcePermissionImportResponse = {
  data: {
    id: string
    expiresAt: string
  }
}

/** `POST /api/v2/tables` */
export type CreateTableQuery = Record<string, never>

type CreateTableBodyRef0 = string

export type CreateTableBody = {
  name: string
  description?: string
  workspaceId: string
  schema: {
    columns: Array<{
      id?: string
      name: string
      type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
      required?: boolean
      unique?: boolean
      options?: Array<{
        id: string
        name: string
      }>
      multiple?: boolean
      currencyCode?: string
    }>
  }
  folderPath?: CreateTableBodyRef0
}

type CreateTableResponseRef0 = {
  id: string | null
  type: 'import' | 'delete' | 'export' | 'backfill' | 'update' | null
  status: 'running' | 'ready' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
}

type CreateTableResponseRef1 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  ownerEmail: string
  schema: {
    columns: Array<{
      id?: string
      name: string
      type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
      required: boolean
      unique: boolean
      workflowGroupId?: string
      options?: Array<{
        id: string
        name: string
      }>
      multiple?: boolean
      currencyCode?: string
    }>
  }
  rowCount: number
  maxRows: number
  folderPath: string
  locks: {
    schemaLocked: boolean
    insertLocked: boolean
    updateLocked: boolean
    deleteLocked: boolean
  }
  job: CreateTableResponseRef0 | null
  createdAt: string
  updatedAt: string
}

export type CreateTableResponse = {
  data: CreateTableResponseRef1
}

/** `POST /api/v2/tables/[tableId]/dispatches` */
export type CreateTableDispatchParams = {
  tableId: string
}

export type CreateTableDispatchQuery = Record<string, never>

type CreateTableDispatchBodyRef0 =
  | {
      all: Array<
        | CreateTableDispatchBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | CreateTableDispatchBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type CreateTableDispatchBody = {
  workspaceId: string
  groupIds: Array<string>
  runMode?: 'all' | 'incomplete'
  rowIds?: Array<string>
  filter?: CreateTableDispatchBodyRef0
  excludeRowIds?: Array<string>
  limit?: {
    type: 'rows'
    max: number
  }
}

type CreateTableDispatchResponseRef0 = {
  dispatchId: string | null
}

export type CreateTableDispatchResponse = {
  data: CreateTableDispatchResponseRef0
}

/** `POST /api/v2/tables/[tableId]/exports` */
export type CreateTableExportParams = {
  tableId: string
}

export type CreateTableExportQuery = Record<string, never>

export type CreateTableExportBody = {
  workspaceId: string
  format?: 'csv' | 'json'
}

type CreateTableExportResponseRef0 = {
  id: string
  tableId: string
  workspaceId: string
  format: 'csv' | 'json'
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type CreateTableExportResponse = {
  data: CreateTableExportResponseRef0
}

/** `POST /api/v2/tables/folders` */
export type CreateTableFolderQuery = Record<string, never>

type CreateTableFolderBodyRef0 = string

export type CreateTableFolderBody = {
  workspaceId: string
  path: CreateTableFolderBodyRef0
}

type CreateTableFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type CreateTableFolderResponse = {
  data: CreateTableFolderResponseRef0
}

/** `POST /api/v2/tables/imports` */
export type CreateTableImportQuery = Record<string, never>

type CreateTableImportBodyRef0 = {
  type: 'upload'
  name: string
  contentType: string
  size: number
}

type CreateTableImportBodyRef1 = {
  type: 'workspace_file'
  fileId: string
}

type CreateTableImportBodyRef2 = string

export type CreateTableImportBody = {
  workspaceId: string
  source: CreateTableImportBodyRef0 | CreateTableImportBodyRef1
  target:
    | {
        type: 'new'
        name: string
        folderPath?: CreateTableImportBodyRef2
      }
    | {
        type: 'existing'
        tableId: string
        mode: 'append' | 'replace'
      }
  mapping?: Record<string, string | null>
  createColumns?: Array<string>
  timezone?: string
}

type CreateTableImportResponseRef0 = {
  type: 'upload'
  name: string
  contentType: string
  size: number
}

type CreateTableImportResponseRef1 = string

type CreateTableImportResponseRef2 = {
  code: string
  line: number | null
  message: string
}

type CreateTableImportResponseRef3 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  source: CreateTableImportResponseRef0
  target:
    | {
        type: 'new'
        name: string
        folderPath?: CreateTableImportResponseRef1
      }
    | {
        type: 'existing'
        tableId: string
        mode: 'append' | 'replace'
      }
  tableId: string | null
  rowsProcessed: number
  rowsRejected: number
  cellsRejected: number
  rejectedSamples: Array<CreateTableImportResponseRef2>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

type CreateTableImportResponseRef4 = {
  method: 'put'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateTableImportResponseRef5 = {
  method: 'multipart'
  partSize: number
  partCount: number
}

type CreateTableImportResponseRef6 = {
  type: 'workspace_file'
  fileId: string
}

type CreateTableImportResponseRef7 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  source: CreateTableImportResponseRef6
  target:
    | {
        type: 'new'
        name: string
        folderPath?: CreateTableImportResponseRef1
      }
    | {
        type: 'existing'
        tableId: string
        mode: 'append' | 'replace'
      }
  tableId: string | null
  rowsProcessed: number
  rowsRejected: number
  cellsRejected: number
  rejectedSamples: Array<CreateTableImportResponseRef2>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

type CreateTableImportResponseRef8 =
  | {
      session: CreateTableImportResponseRef3
      uploadToken: string
      transfer: CreateTableImportResponseRef4 | CreateTableImportResponseRef5
    }
  | {
      session: CreateTableImportResponseRef7
      uploadToken: null
      transfer: null
    }

export type CreateTableImportResponse = {
  data: CreateTableImportResponseRef8
}

/** `POST /api/v2/tables/imports/[importId]/parts` */
export type CreateTableImportPartUrlsParams = {
  importId: string
}

export type CreateTableImportPartUrlsQuery = {
  workspaceId: string
}

export type CreateTableImportPartUrlsBody = {
  partNumbers: Array<number>
}

export type CreateTableImportPartUrlsHeaders = {
  'upload-token': string
}

type CreateTableImportPartUrlsResponseRef0 = {
  partNumber: number
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type CreateTableImportPartUrlsResponseRef1 = {
  parts: Array<CreateTableImportPartUrlsResponseRef0>
}

export type CreateTableImportPartUrlsResponse = {
  data: CreateTableImportPartUrlsResponseRef1
}

/** `POST /api/v2/tables/[tableId]/rows` */
export type CreateTableRowsParams = {
  tableId: string
}

export type CreateTableRowsQuery = Record<string, never>

type CreateTableRowsBodyRef0 = Record<string, unknown>

export type CreateTableRowsBody =
  | {
      workspaceId: string
      rows: Array<CreateTableRowsBodyRef0>
    }
  | {
      workspaceId: string
      data: CreateTableRowsBodyRef0
      afterRowId?: string
      beforeRowId?: string
    }

type CreateTableRowsResponseRef0 = {
  data: CreateTableRowsResponseRef3
}

type CreateTableRowsResponseRef1 = Record<string, unknown>

type CreateTableRowsResponseRef2 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

type CreateTableRowsResponseRef3 = {
  id: string
  data: CreateTableRowsResponseRef1
  runState?: { [key: string]: CreateTableRowsResponseRef2 }
  createdAt: string
  updatedAt: string
}

type CreateTableRowsResponseRef4 = {
  data: CreateTableRowsResponseRef5
}

type CreateTableRowsResponseRef5 = {
  rows: Array<CreateTableRowsResponseRef3>
  insertedCount: number
}

export type CreateTableRowsResponse = CreateTableRowsResponseRef0 | CreateTableRowsResponseRef4

/** `POST /api/v2/tables/[tableId]/views` */
export type CreateTableViewParams = {
  tableId: string
}

export type CreateTableViewQuery = Record<string, never>

type CreateTableViewBodyRef0 =
  | {
      all: Array<
        | CreateTableViewBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | CreateTableViewBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type CreateTableViewBody = {
  workspaceId: string
  name: string
  config: {
    columnWidths?: Record<string, number>
    columnOrder?: Array<string>
    pinnedColumns?: Array<string>
    hiddenColumns?: Array<string>
    filter?: CreateTableViewBodyRef0 | null
    sort?: Array<{
      field: string
      direction: 'asc' | 'desc'
    }> | null
  }
}

type CreateTableViewResponseRef0 = {
  columnWidths?: Record<string, number>
  columnOrder?: Array<string>
  pinnedColumns?: Array<string>
  hiddenColumns?: Array<string>
  filter?: unknown | null
  sort?: Array<{
    field: string
    direction: 'asc' | 'desc'
  }> | null
}

type CreateTableViewResponseRef1 = {
  id: string
  tableId: string
  name: string
  config: CreateTableViewResponseRef0
  isDefault: boolean
  createdByEmail: string | null
  createdAt: string
  updatedAt: string
}

export type CreateTableViewResponse = {
  data: CreateTableViewResponseRef1
}

/** `POST /api/v2/workflows` */
export type CreateWorkflowQuery = Record<string, never>

type CreateWorkflowBodyRef0 = string

export type CreateWorkflowBody = {
  workspaceId: string
  name: string
  description?: string | null
  folderPath?: CreateWorkflowBodyRef0
}

type CreateWorkflowResponseRef0 = {
  id: string
  type: string
  name: string
}

type CreateWorkflowResponseRef1 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  folderPath: string
  workspaceId: string
  isDeployed: boolean
  deployedAt: string | null
  runCount: number
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
  blocks: Array<CreateWorkflowResponseRef0>
}

export type CreateWorkflowResponse = {
  data: CreateWorkflowResponseRef1
}

/** `POST /api/v2/workflows/folders` */
export type CreateWorkflowFolderQuery = Record<string, never>

type CreateWorkflowFolderBodyRef0 = string

export type CreateWorkflowFolderBody = {
  workspaceId: string
  path: CreateWorkflowFolderBodyRef0
}

type CreateWorkflowFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
  locked: boolean
}

export type CreateWorkflowFolderResponse = {
  data: CreateWorkflowFolderResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/workflows/source` */
export type CreateWorkflowFromSourceParams = {
  workspaceId: string
}

export type CreateWorkflowFromSourceQuery = {
  dry?: boolean
  dryRun?: boolean
}

type CreateWorkflowFromSourceBodyRef0 = string

export type CreateWorkflowFromSourceBody = {
  files: Record<string, string>
  name?: string
  description?: string | null
  folderPath?: CreateWorkflowFromSourceBodyRef0
  provenance?: {
    client: 'cli' | 'copilot' | 'canvas' | 'api'
    gitSha?: string
    repo?: string
  }
}

export type CreateWorkflowFromSourceResponse = {
  data: {
    workflowId: string
    workspaceId: string
    dry: boolean
    dryRun: boolean
    applied: boolean
    wroteSourceMeta: boolean
    diff: {
      noop: boolean
      meta?: Array<'name' | 'description'>
      blocks: {
        added: Array<{
          id: string
          key: string
          type: string
        }>
        removed: Array<{
          id: string
          key: string
          type: string
        }>
        renamed: Array<{
          id: string
          from: string
          to: string
        }>
        modified: Array<{
          id: string
          key: string
          fields: Array<string>
          reparented?: boolean
        }>
      }
      edges: {
        added: number
        removed: number
      }
      variables: {
        added: Array<string>
        removed: Array<string>
        renamed: Array<{
          from: string
          to: string
        }>
        modified: Array<string>
      }
    }
    diagnostics: Array<{
      code:
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_LIMIT_EXCEEDED'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_STALE'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_NAME_TAKEN'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      blockKey?: string
      param?: string
      file?: string
      line?: number
      column?: number
      endLine?: number
      endColumn?: number
      frame?: string
      blockId?: string
      path?: string
    }>
    files: Record<string, string>
    lock: {
      version: 1
      blocks: Record<
        string,
        {
          id: string
          parent: string | null
          branches?: Record<string, string>
          items?: Record<
            string,
            Array<{
              name: string
              id: string
            }>
          >
          ident: string
          order: number
          layout?: {
            x: number
            y: number
            w?: number
            h?: number
            height?: number
            horizontalHandles?: boolean
            [key: string]: unknown
          }
          codeFile?: string
          [key: string]: unknown
        }
      >
      variables: Record<string, string>
      [key: string]: unknown
    }
    base: {
      version: 1
      workflowId: string
      workspaceId: string
      fingerprint: string
      catalogHash: string
      [key: string]: unknown
    }
    mintedIds: Record<string, string>
    notes: Array<string>
    deployedVersion: number | null
    needsRedeployment: boolean
  }
}

/** `POST /api/v2/workflow-mcp-servers` */
export type CreateWorkflowMcpServerQuery = Record<string, never>

export type CreateWorkflowMcpServerBody = {
  workspaceId: string
  name: string
  description?: string
  isPublic?: boolean
  workflowIds?: Array<string>
}

type CreateWorkflowMcpServerResponseRef0 = {
  id: string
  name: string
  description: string | null
  isPublic: boolean
  mcpServerUrl: string
  createdAt: string
  updatedAt: string
}

export type CreateWorkflowMcpServerResponse = {
  data: CreateWorkflowMcpServerResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/access-requests` */
export type CreateWorkspaceAccessRequestParams = {
  workspaceId: string
}

export type CreateWorkspaceAccessRequestQuery = Record<string, never>

export type CreateWorkspaceAccessRequestBody = {
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
  reason?: string
  requesterUserId?: string
  context?: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  }
}

type CreateWorkspaceAccessRequestResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type CreateWorkspaceAccessRequestResponse = {
  data: CreateWorkspaceAccessRequestResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/invitations` */
export type CreateWorkspaceInvitationsParams = {
  workspaceId: string
}

export type CreateWorkspaceInvitationsQuery = Record<string, never>

export type CreateWorkspaceInvitationsBody = {
  emails: Array<string>
  permission?: 'admin' | 'write' | 'read'
  membership?: 'member' | 'admin' | 'external'
}

type CreateWorkspaceInvitationsResponseRef0 = {
  success: boolean
  successful: Array<string>
  added: Array<string>
  failed: Array<{
    email: string
    error: string
  }>
  invitations: Array<{
    id: string
    email: string
    workspaceIds: Array<string>
    permission: 'admin' | 'write' | 'read'
    membershipIntent: 'internal' | 'external'
    instantAdd?: boolean
    outcome?: 'added' | 'updated' | 'unchanged'
  }>
  requested: Array<{
    email: string
    workspaceId: string
    requestId: string
    alreadyPending: boolean
  }>
}

export type CreateWorkspaceInvitationsResponse = {
  data: CreateWorkspaceInvitationsResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/access-grants/[grantId]` */
export type DeleteAccessGrantParams = {
  organizationId: string
  grantId: string
}

export type DeleteAccessGrantQuery = Record<string, never>

type DeleteAccessGrantResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteAccessGrantResponse = {
  data: DeleteAccessGrantResponseRef0
}

/** `DELETE /api/v2/credentials/[credentialId]` */
export type DeleteCredentialParams = {
  credentialId: string
}

export type DeleteCredentialQuery = {
  workspaceId: string
}

type DeleteCredentialResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteCredentialResponse = {
  data: DeleteCredentialResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]` */
export type DeleteCustomSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type DeleteCustomSearchSourceQuery = Record<string, never>

export type DeleteCustomSearchSourceResponse = {
  data: {
    id: string
    deleted: true
  }
}

/** `DELETE /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup` */
export type DeleteCustomSearchSourceSetupParams = {
  organizationId: string
  sourceId: string
}

export type DeleteCustomSearchSourceSetupQuery = {
  expectedRevision: number
}

export type DeleteCustomSearchSourceSetupResponse = {
  data: {
    id: string
    deleted: true
  }
}

/** `DELETE /api/v2/custom-tools/[customToolId]` */
export type DeleteCustomToolParams = {
  customToolId: string
}

export type DeleteCustomToolQuery = {
  workspaceId: string
}

type DeleteCustomToolResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteCustomToolResponse = {
  data: DeleteCustomToolResponseRef0
}

/** `DELETE /api/v2/files/[fileId]` */
export type DeleteFileParams = {
  fileId: string
}

export type DeleteFileQuery = {
  workspaceId: string
}

type DeleteFileResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteFileResponse = {
  data: DeleteFileResponseRef0
}

/** `DELETE /api/v2/files/folders` */
type DeleteFileFolderQueryRef0 = string

export type DeleteFileFolderQuery = {
  workspaceId: string
  path: DeleteFileFolderQueryRef0
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type DeleteFileFolderResponseRef0 = {
  path: string
  deleted: true
  deletedItems: {
    folders: number
    files: number
  }
}

export type DeleteFileFolderResponse = {
  data: DeleteFileFolderResponseRef0
}

/** `DELETE /api/v2/files/[fileId]/versions/[version]` */
export type DeleteFileVersionParams = {
  fileId: string
  version: number
}

export type DeleteFileVersionQuery = {
  workspaceId: string
}

type DeleteFileVersionResponseRef0 = {
  fileId: string
  version: number
  deleted: true
}

export type DeleteFileVersionResponse = {
  data: DeleteFileVersionResponseRef0
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]` */
export type DeleteKnowledgeBaseParams = {
  knowledgeBaseId: string
}

export type DeleteKnowledgeBaseQuery = {
  workspaceId: string
}

type DeleteKnowledgeBaseResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteKnowledgeBaseResponse = {
  data: DeleteKnowledgeBaseResponseRef0
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]` */
export type DeleteKnowledgeChunkParams = {
  documentId: string
  chunkId: string
  knowledgeBaseId: string
}

export type DeleteKnowledgeChunkQuery = {
  workspaceId: string
}

type DeleteKnowledgeChunkResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteKnowledgeChunkResponse = {
  data: DeleteKnowledgeChunkResponseRef0
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]` */
export type DeleteKnowledgeConnectorParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type DeleteKnowledgeConnectorQuery = {
  workspaceId: string
  deleteDocuments?: boolean
}

type DeleteKnowledgeConnectorResponseRef0 = {
  id: string
  deleted: true
  documentsDeleted: number
  documentsKept: number
  restorableUntil: string | null
}

export type DeleteKnowledgeConnectorResponse = {
  data: DeleteKnowledgeConnectorResponseRef0
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]` */
export type DeleteKnowledgeDocumentParams = {
  documentId: string
  knowledgeBaseId: string
}

export type DeleteKnowledgeDocumentQuery = {
  workspaceId: string
}

type DeleteKnowledgeDocumentResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteKnowledgeDocumentResponse = {
  data: DeleteKnowledgeDocumentResponseRef0
}

/** `DELETE /api/v2/knowledge/folders` */
type DeleteKnowledgeFolderQueryRef0 = string

export type DeleteKnowledgeFolderQuery = {
  workspaceId: string
  path: DeleteKnowledgeFolderQueryRef0
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type DeleteKnowledgeFolderResponseRef0 = {
  path: string
  deleted: true
  deletedItems: {
    folders: number
    knowledgeBases: number
  }
}

export type DeleteKnowledgeFolderResponse = {
  data: DeleteKnowledgeFolderResponseRef0
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]/tags/[tagId]` */
export type DeleteKnowledgeTagParams = {
  tagId: string
  knowledgeBaseId: string
}

export type DeleteKnowledgeTagQuery = {
  workspaceId: string
}

type DeleteKnowledgeTagResponseRef0 = {
  id: string
  tagSlot: string
  displayName: string
  deleted: true
}

export type DeleteKnowledgeTagResponse = {
  data: DeleteKnowledgeTagResponseRef0
}

/** `DELETE /api/v2/knowledge/[knowledgeBaseId]/tags` */
export type DeleteKnowledgeTagDefinitionsParams = {
  knowledgeBaseId: string
}

export type DeleteKnowledgeTagDefinitionsQuery = {
  workspaceId: string
  unused?: boolean
}

type DeleteKnowledgeTagDefinitionsResponseRef0 = {
  unused: boolean
  count: number
}

export type DeleteKnowledgeTagDefinitionsResponse = {
  data: DeleteKnowledgeTagDefinitionsResponseRef0
}

/** `DELETE /api/v2/mcp-servers/[mcpServerId]` */
export type DeleteMcpServerParams = {
  mcpServerId: string
}

export type DeleteMcpServerQuery = {
  workspaceId: string
}

type DeleteMcpServerResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteMcpServerResponse = {
  data: DeleteMcpServerResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/webhooks/[webhookId]` */
export type DeleteOrganizationWebhookParams = {
  organizationId: string
  webhookId: string
}

export type DeleteOrganizationWebhookQuery = Record<string, never>

export type DeleteOrganizationWebhookResponse = {
  data: {
    id: string
    deleted: true
  }
}

/** `DELETE /api/v2/organizations/[organizationId]/permission-groups/[groupId]` */
export type DeletePermissionGroupParams = {
  organizationId: string
  groupId: string
}

export type DeletePermissionGroupQuery = Record<string, never>

type DeletePermissionGroupResponseRef0 = {
  id: string
  deleted: true
}

export type DeletePermissionGroupResponse = {
  data: DeletePermissionGroupResponseRef0
}

/** `DELETE /api/v2/projects/[projectId]/files/[fileId]/versions/[version]` */
export type DeleteProjectFileVersionParams = {
  projectId: string
  fileId: string
  version: number
}

export type DeleteProjectFileVersionQuery = Record<string, never>

export type DeleteProjectFileVersionResponse = {
  data: {
    fileId: string
    version: number
    deleted: true
  }
}

/** `DELETE /api/v2/sandboxes/[sandboxId]` */
export type DeleteSandboxParams = {
  sandboxId: string
}

export type DeleteSandboxQuery = {
  workspaceId: string
}

type DeleteSandboxResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteSandboxResponse = {
  data: DeleteSandboxResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/search/sources/[sourceId]` */
export type DeleteSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type DeleteSearchSourceQuery = Record<string, never>

export type DeleteSearchSourceResponse = {
  data: {
    id: string
    deleted: true
  }
}

/** `DELETE /api/v2/secrets/[name]` */
export type DeleteSecretParams = {
  name: string
}

export type DeleteSecretQuery = {
  workspaceId: string
  scope: 'workspace' | 'personal'
}

type DeleteSecretResponseRef0 = {
  name: string
  scope: 'workspace' | 'personal'
  deleted: true
}

export type DeleteSecretResponse = {
  data: DeleteSecretResponseRef0
}

/** `DELETE /api/v2/skills/[skillId]` */
export type DeleteSkillParams = {
  skillId: string
}

export type DeleteSkillQuery = {
  workspaceId: string
}

type DeleteSkillResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteSkillResponse = {
  data: DeleteSkillResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/sso/providers/[providerId]` */
export type DeleteSsoProviderParams = {
  organizationId: string
  providerId: string
}

export type DeleteSsoProviderQuery = Record<string, never>

export type DeleteSsoProviderResponse = {
  data: {
    providerId: string
    deleted: true
  }
}

/** `DELETE /api/v2/tables/[tableId]` */
export type DeleteTableParams = {
  tableId: string
}

export type DeleteTableQuery = {
  workspaceId: string
}

type DeleteTableResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteTableResponse = {
  data: DeleteTableResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/columns` */
export type DeleteTableColumnParams = {
  tableId: string
}

export type DeleteTableColumnQuery = Record<string, never>

export type DeleteTableColumnBody = {
  workspaceId: string
  columnName: string
}

type DeleteTableColumnResponseRef0 = {
  columns: Array<{
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required: boolean
    unique: boolean
    workflowGroupId?: string
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }>
}

export type DeleteTableColumnResponse = {
  data: DeleteTableColumnResponseRef0
}

/** `DELETE /api/v2/tables/folders` */
type DeleteTableFolderQueryRef0 = string

export type DeleteTableFolderQuery = {
  workspaceId: string
  path: DeleteTableFolderQueryRef0
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type DeleteTableFolderResponseRef0 = {
  path: string
  deleted: true
  deletedItems: {
    folders: number
    tables: number
  }
}

export type DeleteTableFolderResponse = {
  data: DeleteTableFolderResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/rows/[rowId]` */
export type DeleteTableRowParams = {
  tableId: string
  rowId: string
}

export type DeleteTableRowQuery = {
  workspaceId: string
}

type DeleteTableRowResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteTableRowResponse = {
  data: DeleteTableRowResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/rows` */
export type DeleteTableRowsParams = {
  tableId: string
}

export type DeleteTableRowsQuery = Record<string, never>

type DeleteTableRowsBodyRef0 =
  | {
      all: Array<
        | DeleteTableRowsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | DeleteTableRowsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type DeleteTableRowsBody = {
  workspaceId: string
  filter?: DeleteTableRowsBodyRef0
  limit?: number
  rowIds?: Array<string>
}

type DeleteTableRowsResponseRef0 = {
  deletedCount: number
  deletedRowIds: Array<string>
  requestedCount?: number
  missingRowIds?: Array<string>
}

export type DeleteTableRowsResponse = {
  data: DeleteTableRowsResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/views/[viewId]` */
export type DeleteTableViewParams = {
  tableId: string
  viewId: string
}

export type DeleteTableViewQuery = {
  workspaceId: string
}

type DeleteTableViewResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteTableViewResponse = {
  data: DeleteTableViewResponseRef0
}

/** `DELETE /api/v2/workflows/[workflowId]` */
export type DeleteWorkflowParams = {
  workflowId: string
}

export type DeleteWorkflowQuery = Record<string, never>

type DeleteWorkflowResponseRef0 = {
  id: string
  deleted: true
  archived: true
}

export type DeleteWorkflowResponse = {
  data: DeleteWorkflowResponseRef0
}

/** `DELETE /api/v2/workflows/[workflowId]/deployments/chat` */
export type DeleteWorkflowChatDeploymentParams = {
  workflowId: string
}

export type DeleteWorkflowChatDeploymentQuery = Record<string, never>

type DeleteWorkflowChatDeploymentResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteWorkflowChatDeploymentResponse = {
  data: DeleteWorkflowChatDeploymentResponseRef0
}

/** `DELETE /api/v2/workflows/folders` */
type DeleteWorkflowFolderQueryRef0 = string

export type DeleteWorkflowFolderQuery = {
  workspaceId: string
  path: DeleteWorkflowFolderQueryRef0
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type DeleteWorkflowFolderResponseRef0 = {
  path: string
  deleted: true
  deletedItems: {
    folders: number
    workflows: number
  }
}

export type DeleteWorkflowFolderResponse = {
  data: DeleteWorkflowFolderResponseRef0
}

/** `DELETE /api/v2/tables/[tableId]/groups` */
export type DeleteWorkflowGroupParams = {
  tableId: string
}

export type DeleteWorkflowGroupQuery = Record<string, never>

export type DeleteWorkflowGroupBody = {
  workspaceId: string
  groupId: string
}

type DeleteWorkflowGroupResponseRef0 = {
  id: string
  deleted: true
  columns: Array<{
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required: boolean
    unique: boolean
    workflowGroupId?: string
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }>
}

export type DeleteWorkflowGroupResponse = {
  data: DeleteWorkflowGroupResponseRef0
}

/** `DELETE /api/v2/workflow-mcp-servers/[serverId]` */
export type DeleteWorkflowMcpServerParams = {
  serverId: string
}

export type DeleteWorkflowMcpServerQuery = Record<string, never>

type DeleteWorkflowMcpServerResponseRef0 = {
  id: string
  deleted: true
}

export type DeleteWorkflowMcpServerResponse = {
  data: DeleteWorkflowMcpServerResponseRef0
}

/** `POST /api/v2/workflows/[workflowId]/deploy` */
export type DeployWorkflowParams = {
  workflowId: string
}

export type DeployWorkflowQuery = Record<string, never>

export type DeployWorkflowBody = {
  name?: string
  description?: string | null
  expectedDraftFingerprint?: string
}

type DeployWorkflowResponseRef0 = {
  deploymentVersionId: string
  version: number
  deployedAt: string
}

type DeployWorkflowResponseRef1 = {
  id: string
  deploymentVersionId: string
  version: number
  action: 'deploy' | 'activate'
  status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
  isCurrent: boolean
  readiness: DeployWorkflowResponseRef2
  requestedAt: string
  activatedAt?: string | null
  error?: DeployWorkflowResponseRef3 | null
}

type DeployWorkflowResponseRef2 = {
  webhooks: 'pending' | 'ready' | 'not_applicable'
  schedules: 'pending' | 'ready' | 'not_applicable'
  mcp: 'pending' | 'ready' | 'not_applicable'
}

type DeployWorkflowResponseRef3 = {
  code: string
  message: string
  retryable: boolean
}

type DeployWorkflowResponseRef4 = {
  sources: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  sinks: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  orphanBlocks: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  emptyOutgoingPorts: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    handle: string
    label: string
  }>
  invalidBranchPorts: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    sourceHandle: string
    reason: string
  }>
  invalidConnectionTargets: Array<{
    sourceBlockId: string
    sourceBlockName: string | null
    sourceHandle: string | null
    targetBlockId: string
    reason: string
  }>
  fieldIssues: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    missingRequiredFields: Array<string>
    inactiveModeValues: Array<{
      canonicalId: string
      activeMemberId: string | null
      inactiveMemberId: string
      kind: 'credential' | 'resource' | 'other'
    }>
  }>
  unresolvedReferences: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    field: string
    value: string | Array<string>
    kind:
      | 'credential'
      | 'resource'
      | 'custom-tool'
      | 'mcp-tool'
      | 'skill'
      | 'block-output'
      | 'child-result'
    reason: string
  }>
  tableFieldIssues: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    field: string
    tableName: string
  }>
  manualRunIssue: {
    reason: 'no-trigger' | 'multiple-api-triggers' | 'trigger-not-connected'
    message: string
    blockId: string | null
    blockName: string | null
    blockType: string | null
  } | null
  notes: Array<string>
}

type DeployWorkflowResponseRef5 = {
  id: string
  isDeployed: boolean
  deployedAt: string | null
  warnings: Array<string>
  activeDeployment: DeployWorkflowResponseRef0 | null
  latestDeploymentAttempt: DeployWorkflowResponseRef1 | null
  version?: number
  lint: DeployWorkflowResponseRef4 | null
}

export type DeployWorkflowResponse = {
  data: DeployWorkflowResponseRef5
}

/** `POST /api/v2/workflow-mcp-servers/[serverId]/tools` */
export type DeployWorkflowMcpToolParams = {
  serverId: string
}

export type DeployWorkflowMcpToolQuery = Record<string, never>

export type DeployWorkflowMcpToolBody = {
  workflowId: string
  toolName?: string
  toolDescription?: string
  parameterDescriptions?: Array<{
    name: string
    description: string
  }>
}

type DeployWorkflowMcpToolResponseRef0 = {
  id: string
  serverId: string
  workflowId: string
  toolName: string
  toolDescription: string | null
  mcpServerUrl: string
  apiEndpoint: string
  updated: boolean
  createdAt: string
  updatedAt: string
}

export type DeployWorkflowMcpToolResponse = {
  data: DeployWorkflowMcpToolResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/describe` */
export type DescribeCustomSearchSourceToolsParams = {
  organizationId: string
  sourceId: string
}

export type DescribeCustomSearchSourceToolsQuery = Record<string, never>

export type DescribeCustomSearchSourceToolsBody = {
  names?: Array<string>
}

export type DescribeCustomSearchSourceToolsResponse = {
  data: {
    tools: Array<{
      name: string
      description: string
      inputSchema?: Record<string, unknown>
      outputSchema?: Record<string, unknown>
    }>
  }
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/disable` */
export type DisableCustomSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type DisableCustomSearchSourceQuery = Record<string, never>

export type DisableCustomSearchSourceResponse = {
  data: {
    id: string
    status: 'on' | 'off'
  }
}

/** `GET /api/v2/organizations/[organizationId]/access-requests/discovery` */
export type DiscoverOrganizationAccessRequestsParams = {
  organizationId: string
}

export type DiscoverOrganizationAccessRequestsQuery = {
  search?: string
  targetKind?:
    | 'feature'
    | 'integration'
    | 'provider'
    | 'model'
    | 'tool'
    | 'knowledge_connector'
    | 'file_share_auth'
    | 'chat_deploy_auth'
    | 'usage_limit'
    | 'workspace_usage_limit'
  state?: 'allowed' | 'requestable' | 'unavailable'
  forUserId?: string
  sortBy?: 'label'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type DiscoverOrganizationAccessRequestsResponseRef0 = {
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
  label: string
  state: 'allowed' | 'requestable' | 'unavailable'
  reason: string | null
  pendingRequestId: string | null
  pendingRequestByAnother: boolean
}

export type DiscoverOrganizationAccessRequestsResponse = {
  data: Array<DiscoverOrganizationAccessRequestsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/access-requests/discovery` */
export type DiscoverWorkspaceAccessRequestsParams = {
  workspaceId: string
}

export type DiscoverWorkspaceAccessRequestsQuery = {
  search?: string
  targetKind?:
    | 'feature'
    | 'integration'
    | 'provider'
    | 'model'
    | 'tool'
    | 'knowledge_connector'
    | 'file_share_auth'
    | 'chat_deploy_auth'
    | 'usage_limit'
    | 'workspace_usage_limit'
  state?: 'allowed' | 'requestable' | 'unavailable'
  forUserId?: string
  sortBy?: 'label'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type DiscoverWorkspaceAccessRequestsResponseRef0 = {
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
  label: string
  state: 'allowed' | 'requestable' | 'unavailable'
  reason: string | null
  pendingRequestId: string | null
  pendingRequestByAnother: boolean
}

export type DiscoverWorkspaceAccessRequestsResponse = {
  data: Array<DiscoverWorkspaceAccessRequestsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/files/[fileId]` */
export type DownloadFileParams = {
  fileId: string
}

export type DownloadFileQuery = {
  workspaceId: string
}

/** Non-JSON response (`binary`). */
export type DownloadFileResponse = never

/** `GET /api/v2/files/[fileId]/versions/[version]/content` */
export type DownloadFileVersionParams = {
  fileId: string
  version: number
}

export type DownloadFileVersionQuery = {
  workspaceId: string
}

/** Non-JSON response (`binary`). */
export type DownloadFileVersionResponse = never

/** `GET /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/content` */
export type DownloadKnowledgeDocumentParams = {
  documentId: string
  knowledgeBaseId: string
}

export type DownloadKnowledgeDocumentQuery = {
  workspaceId: string
}

/** Non-JSON response (`binary`). */
export type DownloadKnowledgeDocumentResponse = never

/** `GET /api/v2/projects/[projectId]/files/bulk-download` */
export type DownloadProjectFileItemsParams = {
  projectId: string
}

export type DownloadProjectFileItemsQuery = {
  fileIds?: string
  folderIds?: string
}

/** Non-JSON response (`binary`). */
export type DownloadProjectFileItemsResponse = never

/** `GET /api/v2/workflows/[workflowId]/runs/[runId]/files/[fileId]` */
export type DownloadRunFileParams = {
  workflowId: string
  runId: string
  fileId: string
}

export type DownloadRunFileQuery = Record<string, never>

/** Non-JSON response (`binary`). */
export type DownloadRunFileResponse = never

/** `POST /api/v2/workflows/[workflowId]/duplicate` */
export type DuplicateWorkflowParams = {
  workflowId: string
}

export type DuplicateWorkflowQuery = Record<string, never>

type DuplicateWorkflowBodyRef0 = string

export type DuplicateWorkflowBody = {
  name?: string
  folderPath?: DuplicateWorkflowBodyRef0
}

type DuplicateWorkflowResponseRef0 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  folderPath: string
  workspaceId: string
  isDeployed: boolean
  deployedAt: string | null
  runCount: number
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
}

export type DuplicateWorkflowResponse = {
  data: DuplicateWorkflowResponseRef0
}

/** `PATCH /api/v2/files/[fileId]/content` */
export type EditFileContentParams = {
  fileId: string
}

export type EditFileContentQuery = Record<string, never>

export type EditFileContentBody = {
  workspaceId: string
  edit:
    | {
        mode: 'search_replace'
        search: string
        content: string
        replaceAll?: boolean
      }
    | {
        mode: 'replace_between'
        beforeAnchor: string
        afterAnchor: string
        content: string
        occurrence?: number
      }
    | {
        mode: 'insert_after'
        anchor: string
        content: string
        occurrence?: number
      }
    | {
        mode: 'delete_between'
        startAnchor: string
        endAnchor: string
        occurrence?: number
      }
  expectedRevision?: string
}

type EditFileContentResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

type EditFileContentResponseRef1 = {
  file: EditFileContentResponseRef0
  lineCount: number
  revision?: string
}

export type EditFileContentResponse = {
  data: EditFileContentResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/enable` */
export type EnableCustomSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type EnableCustomSearchSourceQuery = Record<string, never>

export type EnableCustomSearchSourceResponse = {
  data: {
    id: string
    status: 'on' | 'off'
  }
}

/** `POST /api/v2/tools/[toolId]/execute` */
export type ExecuteToolParams = {
  toolId: string
}

export type ExecuteToolQuery = Record<string, never>

export type ExecuteToolBody = {
  workspaceId: string
  input?: Record<string, unknown>
  credentialId?: string
  timeoutSeconds?: number
}

type ExecuteToolResponseRef0 = {
  toolId: string
  status: 'succeeded' | 'failed'
  output: unknown
  error: {
    message: string
  } | null
}

export type ExecuteToolResponse = {
  data: ExecuteToolResponseRef0
}

/** `POST /api/v2/workflows/[workflowId]/execute` */
export type ExecuteWorkflowParams = {
  workflowId: string
}

export type ExecuteWorkflowQuery = Record<string, never>

export type ExecuteWorkflowBody = {
  input?: Record<string, unknown>
  run?:
    | {
        source: 'deployment'
        version?: number
      }
    | {
        source: 'draft' | 'manual'
        entry?:
          | {
              type: 'trigger'
              blockId?: string
              sample?: boolean
              useMockPayload?: boolean
            }
          | {
              type: 'block'
              blockId: string
              sourceRunId: string
            }
        stopAfterBlockId?: string
        dry?: boolean
        allow?: Array<string>
        mocks?: Record<string, Record<string, unknown>>
        mocksFrom?: {
          runId: string
          blocks: Array<string>
        }
      }
  async?: boolean
  executionTimeoutSeconds?: number
  waitTimeoutSeconds?: number
  stream?: boolean
  selectedOutputs?: Array<string>
  includeThinking?: boolean
  includeToolCalls?: boolean
  includeFileBase64?: boolean
  base64MaxBytes?: number
}

export type ExecuteWorkflowHeaders = {
  'x-run-id'?: string
  'x-sim-via'?: string
}

type ExecuteWorkflowResponseRef0 = {
  message: string
  code:
    | 'TIMEOUT'
    | 'CANCELLED'
    | 'USAGE_LIMIT_EXCEEDED'
    | 'INVALID_INPUT'
    | 'BLOCK_EXECUTION_FAILED'
    | 'CHILD_WORKFLOW_FAILED'
    | 'EXECUTION_FAILED'
  blockId?: string
  blockName?: string
  blockType?: string
  rerunFromBlockId?: string
}

type ExecuteWorkflowResponseRef1 = {
  stubbed: Array<{
    workflowId: string
    blockId: string | null
    block: string | null
    tool: string | null
    request: Record<string, unknown> | null
    returned: Record<string, unknown>
    mcp?: {
      server: string
      tool: string
    }
    reason?: 'placeholder' | 'mcp-read-only'
  }>
  allowed: Array<{
    workflowId: string
    blockId: string | null
    block: string | null
    tool: string | null
    mcp?: {
      server: string
      tool: string
    }
  }>
  unchecked: Array<{
    workflowId: string
    blockId: string | null
    block: string | null
    reason: string
  }>
  omitted: {
    stubbed: number
    allowed: number
    unchecked: number
  }
  unreached?: Array<{
    workflowId: string
    blockId: string
    block: string
    kind: 'allow' | 'mock'
  }>
  mockFields?: Array<{
    workflowId: string
    blockId: string
    block: string
    undeclared?: Array<string>
    dropped?: Array<string>
  }>
}

type ExecuteWorkflowResponseRef2 = {
  allow: Array<string>
  mocks: Array<string>
  mocksFrom?: {
    runId: string
    blocks: Array<string>
  }
}

type ExecuteWorkflowResponseRef3 = {
  code: 'organization_search_not_connected'
  message: string
  connectUrl?: string
}

type ExecuteWorkflowResponseRef4 = {
  runId: string
  workflowId: string
  status: 'completed' | 'failed' | 'paused' | 'cancelled'
  output: unknown
  blockOutputs: Record<string, unknown> | null
  error: ExecuteWorkflowResponseRef0 | null
  startedAt?: string
  endedAt?: string
  durationMs?: number
  executionTimeoutSeconds: number | null
  paused: {
    runId: string
    points: Array<{
      contextId: string
      kind: 'human' | 'time'
      status: 'paused' | 'queued' | 'resuming' | 'resumed' | 'failed'
    }>
  } | null
  sideEffects?: ExecuteWorkflowResponseRef1
  overrides?: ExecuteWorkflowResponseRef2
  notices?: Array<ExecuteWorkflowResponseRef3>
}

type ExecuteWorkflowResponseRef5 = {
  runId: string
  statusUrl: string
  executionTimeoutSeconds: number | null
}

export type ExecuteWorkflowResponse =
  | {
      data: ExecuteWorkflowResponseRef4
    }
  | {
      data: ExecuteWorkflowResponseRef5
    }

/** `GET /api/v2/knowledge/[knowledgeBaseId]/export` */
export type ExportKnowledgeBaseParams = {
  knowledgeBaseId: string
}

export type ExportKnowledgeBaseQuery = {
  workspaceId: string
  vectors?: boolean
}

/** Non-JSON response (`binary`). */
export type ExportKnowledgeBaseResponse = never

/** `POST /api/v2/projects/[projectId]/files/[fileId]/export` */
export type ExportProjectFileSnapshotParams = {
  projectId: string
  fileId: string
}

export type ExportProjectFileSnapshotQuery = Record<string, never>

export type ExportProjectFileSnapshotBody = {
  content: string
}

/** Non-JSON response (`binary`). */
export type ExportProjectFileSnapshotResponse = never

/** `GET /api/v2/workflows/[workflowId]/export` */
export type ExportWorkflowParams = {
  workflowId: string
}

export type ExportWorkflowQuery = {
  includeReferences?: boolean
  includeWorkspaceBindings?: boolean
}

type ExportWorkflowResponseRef0 = {
  version: '1.0'
  exportedAt: string
  workflow: {
    id: string
    name: string
    description: string | null
    workspaceId: string | null
    folderPath: string
  }
  state: Record<string, unknown>
  referenceManifest?: {
    version: 1
    references: Array<{
      kind:
        | 'credential'
        | 'env-var'
        | 'knowledge-base'
        | 'knowledge-document'
        | 'table'
        | 'file'
        | 'file-folder'
        | 'mcp-server'
        | 'custom-tool'
        | 'custom-block'
        | 'skill'
        | 'sandbox'
        | 'workflow'
      sourceId: string
      required: boolean
      occurrences: Array<{
        blockId: string
        subBlockKey: string
        valuePath: Array<string | number>
        positions?: Array<number>
        encoding: 'scalar' | 'array' | 'csv' | 'files' | 'environment'
      }>
    }>
  }
}

export type ExportWorkflowResponse = {
  data: ExportWorkflowResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/source/blobs/missing` */
export type FindMissingWorkspaceSourceBlobsParams = {
  workspaceId: string
}

export type FindMissingWorkspaceSourceBlobsQuery = Record<string, never>

export type FindMissingWorkspaceSourceBlobsBody = {
  blobs: Array<{
    sha256: string
    size: number
  }>
}

export type FindMissingWorkspaceSourceBlobsResponse = {
  data: {
    workspaceId: string
    missing: Array<string>
  }
}

/** `POST /api/v2/workspaces/[workspaceId]/fork` */
export type ForkWorkspaceParams = {
  workspaceId: string
}

export type ForkWorkspaceQuery = Record<string, never>

export type ForkWorkspaceBody = {
  name?: string
  copy?: {
    files?: Array<string>
    tables?: Array<string>
    knowledgeBases?: Array<string>
    customTools?: Array<string>
    skills?: Array<string>
    mcpServers?: Array<string>
    workflowMcpServers?: Array<string>
  }
  requestId: string
  previewFingerprint: string
}

type ForkWorkspaceResponseRef0 = {
  operationId: string
  requestId: string
  workspaceId: string
  kind: 'workflow_import' | 'workspace_fork' | 'workspace_push' | 'workspace_pull'
  applied: true
  status:
    'processing' | 'completed' | 'completed_with_warnings' | 'requires_configuration' | 'failed'
  resourceIds: Array<string>
  issues: Array<{
    code: string
    message: string
    workflowId?: string
    blockId?: string
    subBlockKey?: string
  }>
  idMap?: Record<string, string>
  deploymentOperationIds?: Array<string>
  deployments?: Array<{
    operationId: string
    workflowId: string
    version: number
    status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
    ready: boolean
    pendingComponents: Array<string>
  }>
  triggerUrlChanges?: Array<{
    workflowName: string
    path: string
  }>
  backgroundWorkId?: string
  copyProgress?: {
    status: 'pending' | 'completed' | 'failed'
    copied: number
    failed: number
  }
}

export type ForkWorkspaceResponse = {
  data: ForkWorkspaceResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/access-grants/[grantId]` */
export type GetAccessGrantParams = {
  organizationId: string
  grantId: string
}

export type GetAccessGrantQuery = Record<string, never>

type GetAccessGrantResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
  members: Array<{
    userId: string
    name: string | null
    email: string
    endsAt: string | null
    addedBy: string | null
    createdAt: string
  }>
}

export type GetAccessGrantResponse = {
  data: GetAccessGrantResponseRef0
}

/** `GET /api/v2/audit-logs/[auditLogId]` */
export type GetAuditLogParams = {
  auditLogId: string
}

export type GetAuditLogQuery = {
  organizationId?: string
}

type GetAuditLogResponseRef0 = {
  id: string
  workspaceId: string | null
  actorId: string | null
  actorName: string | null
  actorEmail: string | null
  action: string
  outcome: 'success' | 'failure' | 'denied'
  resourceType: string
  resourceId: string | null
  resourceName: string | null
  description: string | null
  metadata: unknown
  ipAddress: string | null
  userAgent: string | null
  surface: string | null
  createdAt: string
}

export type GetAuditLogResponse = {
  data: GetAuditLogResponseRef0
}

/** `GET /api/v2/billing/status` */
export type GetBillingStatusQuery = {
  workspaceId?: string
}

type GetBillingStatusResponseRef0 = {
  workspaceId: string | null
  period: {
    start: string
    end: string
  }
  plan: string
  status: 'active' | 'limit_exceeded' | 'billing_blocked'
  credits: {
    used: number
    limit: number
    remaining: number
  } | null
  storage: {
    usedBytes: number
    limitBytes: number
    percentUsed: number
  } | null
  limits: {
    maxSyncExecutionTimeoutSeconds: number | null
    maxAsyncExecutionTimeoutSeconds: number | null
    maxConcurrentExecutions: number | null
  }
}

export type GetBillingStatusResponse = {
  data: GetBillingStatusResponseRef0
}

/** `GET /api/v2/blocks/[blockId]` */
export type GetBlockParams = {
  blockId: string
}

export type GetBlockQuery = {
  workspaceId: string
}

type GetBlockResponseRef0 = {
  id: string
  type: string
  valueType?: 'string' | 'number' | 'boolean' | 'json' | 'array' | 'file'
  title?: string
  required?: boolean
  requiredWhen?: GetBlockResponseRef1
  description?: string
  placeholder?: string
  mode?: string
  hidden?: boolean
  reactiveCondition?: {
    watchFields: Array<string>
    requiredType: 'oauth' | 'service_account'
  }
  condition?: GetBlockResponseRef1
  options?: Array<{
    id: string
    label?: string
    reactiveCondition?: {
      watchFields: Array<string>
      requiredType: 'oauth' | 'service_account'
    }
    hasIcon?: boolean
    hosted?: boolean
  }>
  min?: number
  max?: number
  step?: number
  integer?: boolean
  rows?: number
  password?: boolean
  multiSelect?: boolean
  language?: string
  generationType?: string
  serviceId?: string
  requiredScopes?: Array<string>
  mimeType?: string
  acceptedTypes?: string
  multiple?: boolean
  maxSize?: number
  connectionDroppable?: boolean
  columns?: Array<string>
  dependsOn?:
    | Array<string>
    | {
        all?: Array<string>
        any?: Array<string>
      }
  canonicalParamId?: string
  defaultValue?: string | number | boolean | Record<string, unknown> | Array<unknown>
  hasComputedDefault?: boolean
}

type GetBlockResponseRef1 = {
  field: string
  value: string | number | boolean | Array<string | number | boolean>
  not?: boolean
  and?: {
    field: string
    value?: string | number | boolean | Array<string | number | boolean>
    not?: boolean
  }
}

type GetBlockResponseRef2 = {
  type: string
  required?: boolean
  visibility?: string
  description?: string
  default?: unknown
  items?: unknown
  schema?: unknown
}

type GetBlockResponseRef3 = {
  type: string
  description?: string
  optional?: boolean
  nullable?: boolean
  properties?: Record<string, unknown>
  items?: {
    type: string
    description?: string
    properties?: Record<string, unknown>
  }
  fileConfig?: {
    mimeType?: string
    extension?: string
  }
}

type GetBlockResponseRef4 = {
  id: string
  name: string
  description: string
  version?: string
  effect: 'read' | 'write'
  hostedApiKey: 'always' | 'conditional' | 'none'
  oauth?: {
    required: boolean
    provider: string
    requiredScopes?: Array<string>
  }
  params: { [key: string]: GetBlockResponseRef5 }
  outputs: { [key: string]: GetBlockResponseRef3 }
}

type GetBlockResponseRef5 = {
  type: string
  required?: boolean
  visibility?: string
  description?: string
  default?: unknown
  items?: unknown
}

type GetBlockResponseRef6 = {
  id: string
  name: string
  description: string
  longDescription?: string
  category: string
  integrationType?: string
  source: 'builtin' | 'custom'
  authMode?: string
  triggerAllowed: boolean
  triggerCapable: boolean
  triggerIds: Array<string>
  toolIds: Array<string>
  operationIds: Array<string>
  preview: boolean
  sunset?: {
    status: 'legacy' | 'deprecated'
    replacedBy?: string
  }
  docsLink?: string
  tags: Array<string>
  bestPractices?: string
  effect?: 'read' | 'write'
  inputSchema: Array<GetBlockResponseRef0>
  operationInputSchema: Record<string, Array<GetBlockResponseRef0>>
  inputDefinitions: Record<
    string,
    {
      type: string
      description?: string
      schema?: unknown
    }
  >
  operations: Record<
    string,
    {
      toolId?: string
      toolName?: string
      effect?: 'read' | 'write'
      description?: string
      inputs: { [key: string]: GetBlockResponseRef2 }
      outputs: { [key: string]: GetBlockResponseRef3 }
      inputSchema: Array<GetBlockResponseRef0>
    }
  >
  tools: Array<GetBlockResponseRef4>
  triggers: Array<{
    id: string
    outputs: Record<
      string,
      {
        type: string
        description?: string
        properties?: Record<string, unknown>
        items?: {
          type: string
          description?: string
          properties?: Record<string, unknown>
        }
      }
    >
    configFields: Record<
      string,
      {
        type: string
        required: boolean
        title?: string
        description?: string
        placeholder?: string
        default?: unknown
        options?: Array<{
          id: string
          label: string
          reactiveCondition?: {
            watchFields: Array<string>
            requiredType: 'oauth' | 'service_account'
          }
        }>
        reactiveCondition?: {
          watchFields: Array<string>
          requiredType: 'oauth' | 'service_account'
        }
        condition?: GetBlockResponseRef1
      }
    >
  }>
  outputs: Record<
    string,
    {
      type: string
      description?: string
      properties?: Record<string, unknown>
      items?: {
        type: string
        description?: string
        properties?: Record<string, unknown>
      }
    }
  >
}

export type GetBlockResponse = {
  data: GetBlockResponseRef6
}

/** `GET /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]` */
export type GetCustomSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type GetCustomSearchSourceQuery = Record<string, never>

export type GetCustomSearchSourceResponse = {
  data: {
    id: string
    name: string
    status: 'setup' | 'on' | 'off'
    account: {
      displayName: string
      status: 'active' | 'needs_reauth'
    } | null
    webUrl: string
    url: string
    authorizationServer: string
    headerNames: Array<string>
    oauthClientId: string | null
    hasOauthClientSecret: boolean
    redirectUrl: string
    configVersion: number
    tools: Array<{
      name: string
      description: string
      version: string | null
      suggestedEffect: 'read' | 'write'
      effect: 'read' | 'write' | null
    }>
  }
}

/** `GET /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup` */
export type GetCustomSearchSourceSetupParams = {
  organizationId: string
  sourceId: string
}

export type GetCustomSearchSourceSetupQuery = Record<string, never>

type GetCustomSearchSourceSetupResponseRef0 =
  | string
  | number
  | boolean
  | null
  | Array<GetCustomSearchSourceSetupResponseRef0>
  | { [key: string]: GetCustomSearchSourceSetupResponseRef0 }

export type GetCustomSearchSourceSetupResponse = {
  data: {
    state: 'none' | 'working' | 'broken'
    brokenReason: 'input_rejected' | 'result_fields_missing' | 'tool_unavailable' | null
    revision: number
    setup: {
      linkHosts: Array<string>
      recordTypes: Array<{
        name: string
        searches: Array<{
          tool: string
          arguments: { [key: string]: GetCustomSearchSourceSetupResponseRef0 }
          results?: {
            hits: string
            title: string
            url: string
            snippet?: string
            author?: string
            modifiedAt?: string
            startsAt?: string
            nextCursor?: string
            keepOnly?: {
              field: string
              equals: string | number | boolean
            }
          }
          ranked: boolean
        }>
        list?: {
          tool: string
          arguments: { [key: string]: GetCustomSearchSourceSetupResponseRef0 }
          results?: {
            hits: string
            title: string
            url: string
            snippet?: string
            author?: string
            modifiedAt?: string
            startsAt?: string
            nextCursor?: string
            keepOnly?: {
              field: string
              equals: string | number | boolean
            }
          }
        }
        results: {
          hits: string
          title: string
          url: string
          snippet?: string
          author?: string
          modifiedAt?: string
          startsAt?: string
          nextCursor?: string
          keepOnly?: {
            field: string
            equals: string | number | boolean
          }
        }
        read: {
          tool: string
          arguments: { [key: string]: GetCustomSearchSourceSetupResponseRef0 }
          title: string
          url: string
          modifiedAt?: string
          startsAt?: string
          content?: Array<string>
        }
      }>
    } | null
    preset: {
      linkHosts: Array<string>
      recordTypes: Array<{
        name: string
        searches: Array<{
          tool: string
          arguments: { [key: string]: GetCustomSearchSourceSetupResponseRef0 }
          results?: {
            hits: string
            title: string
            url: string
            snippet?: string
            author?: string
            modifiedAt?: string
            startsAt?: string
            nextCursor?: string
            keepOnly?: {
              field: string
              equals: string | number | boolean
            }
          }
          ranked: boolean
        }>
        list?: {
          tool: string
          arguments: { [key: string]: GetCustomSearchSourceSetupResponseRef0 }
          results?: {
            hits: string
            title: string
            url: string
            snippet?: string
            author?: string
            modifiedAt?: string
            startsAt?: string
            nextCursor?: string
            keepOnly?: {
              field: string
              equals: string | number | boolean
            }
          }
        }
        results: {
          hits: string
          title: string
          url: string
          snippet?: string
          author?: string
          modifiedAt?: string
          startsAt?: string
          nextCursor?: string
          keepOnly?: {
            field: string
            equals: string | number | boolean
          }
        }
        read: {
          tool: string
          arguments: { [key: string]: GetCustomSearchSourceSetupResponseRef0 }
          title: string
          url: string
          modifiedAt?: string
          startsAt?: string
          content?: Array<string>
        }
      }>
    } | null
  }
}

/** `GET /api/v2/custom-tools/[customToolId]` */
export type GetCustomToolParams = {
  customToolId: string
}

export type GetCustomToolQuery = {
  workspaceId: string
}

type GetCustomToolResponseRef0 = {
  id: string
  title: string
  schema: {
    type: 'function'
    function: {
      name: string
      description?: string
      parameters: {
        type: string
        properties: Record<string, unknown>
        required?: Array<string>
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  code: string
  createdAt: string
  updatedAt: string
}

export type GetCustomToolResponse = {
  data: GetCustomToolResponseRef0
}

/** `GET /api/v2/files/[fileId]/metadata` */
export type GetFileParams = {
  fileId: string
}

export type GetFileQuery = {
  workspaceId: string
  scope?: 'active' | 'archived'
}

type GetFileResponseRef0 = {
  id: string
  token: string
  url: string
  isActive: boolean
  resourceType: 'file' | 'folder'
  resourceId: string
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
}

type GetFileResponseRef1 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  share: GetFileResponseRef0 | null
  revision?: string
  currentVersion: number
}

export type GetFileResponse = {
  data: GetFileResponseRef1
}

/** `GET /api/v2/files/[fileId]/share` */
export type GetFileShareParams = {
  fileId: string
}

export type GetFileShareQuery = {
  workspaceId: string
}

type GetFileShareResponseRef0 = {
  id: string
  token: string
  url: string
  isActive: boolean
  resourceType: 'file' | 'folder'
  resourceId: string
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
}

export type GetFileShareResponse = {
  data: GetFileShareResponseRef0 | null
}

/** `GET /api/v2/files/uploads/[uploadId]` */
export type GetFileUploadParams = {
  uploadId: string
}

export type GetFileUploadQuery = {
  workspaceId: string
}

export type GetFileUploadHeaders = {
  'upload-token': string
}

type GetFileUploadResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

type GetFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: GetFileUploadResponseRef0 | null
}

export type GetFileUploadResponse = {
  data: GetFileUploadResponseRef1
}

/** `GET /api/v2/files/[fileId]/versions/[version]` */
export type GetFileVersionParams = {
  fileId: string
  version: number
}

export type GetFileVersionQuery = {
  workspaceId: string
}

type GetFileVersionResponseRef0 = {
  fileId: string
  version: number
  isCurrent: boolean
  size: number
  contentType: string
  source: 'upload' | 'user' | 'api' | 'copilot' | 'workflow' | 'collab' | 'revert' | 'unknown'
  authors: Array<{
    id: string
    email: string | null
  }>
  restoredFromVersion: number | null
  createdAt: string
  updatedAt: string
  supersededAt: string | null
}

export type GetFileVersionResponse = {
  data: GetFileVersionResponseRef0
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]` */
export type GetKnowledgeBaseParams = {
  knowledgeBaseId: string
}

export type GetKnowledgeBaseQuery = {
  workspaceId: string
}

type GetKnowledgeBaseResponseRef0 = {
  maxSize: number
  minSize: number
  overlap: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
  [key: string]: unknown
}

type GetKnowledgeBaseResponseRef1 = {
  id: string
  name: string
  description: string | null
  tokenCount: number
  embeddingModel: string
  embeddingDimension: number
  chunkingConfig: GetKnowledgeBaseResponseRef0
  docCount?: number
  connectorTypes?: Array<string>
  createdAt: string
  updatedAt: string
  webUrl: string
  ownerEmail: string
  folderPath: string
  deletedAt: string | null
}

export type GetKnowledgeBaseResponse = {
  data: GetKnowledgeBaseResponseRef1
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]` */
export type GetKnowledgeChunkParams = {
  documentId: string
  chunkId: string
  knowledgeBaseId: string
}

export type GetKnowledgeChunkQuery = {
  workspaceId: string
}

type GetKnowledgeChunkResponseRef0 = {
  id: string
  chunkIndex: number
  content: string
  contentLength: number
  tokenCount: number
  enabled: boolean
  startOffset: number
  endOffset: number
  tag1: string | null
  tag2: string | null
  tag3: string | null
  tag4: string | null
  tag5: string | null
  tag6: string | null
  tag7: string | null
  createdAt: string
  updatedAt: string
}

export type GetKnowledgeChunkResponse = {
  data: GetKnowledgeChunkResponseRef0
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]` */
export type GetKnowledgeConnectorParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type GetKnowledgeConnectorQuery = {
  workspaceId: string
}

type GetKnowledgeConnectorResponseRef0 = {
  id: string
  connectorId: string
  status: string
  startedAt: string
  completedAt: string | null
  docsAdded: number
  docsUpdated: number
  docsDeleted: number
  docsUnchanged: number
  docsSkipped: number
  docsFailed: number
  errorMessage: string | null
}

type GetKnowledgeConnectorResponseRef1 = {
  id: string
  knowledgeBaseId: string
  connectorType: string
  credentialId: string | null
  sourceConfig: Record<string, unknown>
  syncMode: string
  syncIntervalMinutes: number
  status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
  lastSyncAt: string | null
  lastSyncError: string | null
  lastSyncDocCount: number | null
  nextSyncAt: string | null
  consecutiveFailures: number
  restorableUntil: string | null
  createdAt: string
  updatedAt: string
  syncLogs: Array<GetKnowledgeConnectorResponseRef0>
}

export type GetKnowledgeConnectorResponse = {
  data: GetKnowledgeConnectorResponseRef1
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]` */
export type GetKnowledgeDocumentParams = {
  documentId: string
  knowledgeBaseId: string
}

export type GetKnowledgeDocumentQuery = {
  workspaceId: string
}

type GetKnowledgeDocumentResponseRef0 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
  tags: Record<string, string | number | boolean | null>
  processingError: string | null
  processingStartedAt: string | null
  processingCompletedAt: string | null
  connectorId: string | null
  connectorType: string | null
  sourceUrl: string | null
}

export type GetKnowledgeDocumentResponse = {
  data: GetKnowledgeDocumentResponseRef0
}

/** `GET /api/v2/knowledge/imports/[importId]` */
export type GetKnowledgeImportParams = {
  importId: string
}

export type GetKnowledgeImportQuery = {
  workspaceId: string
}

export type GetKnowledgeImportHeaders = {
  'upload-token'?: string
}

type GetKnowledgeImportResponseRef0 = {
  filename: string
  message: string
}

type GetKnowledgeImportResponseRef1 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  knowledgeBaseId: string | null
  documentsTotal: number
  documentsImported: number
  documentsFailed: number
  vectorsReused: boolean
  failures: Array<GetKnowledgeImportResponseRef0>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type GetKnowledgeImportResponse = {
  data: GetKnowledgeImportResponseRef1
}

/** `GET /api/v2/logs/[runId]` */
export type GetLogParams = {
  runId: string
}

export type GetLogQuery = {
  includeWorkflowState?: boolean
}

type GetLogResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  downloadPath: string
}

type GetLogResponseRef1 = {
  id: string
  name: string
  type: string
  duration?: number
  durationMs?: number
  startTime?: string
  endTime?: string
  status?: string
  errorHandled?: boolean
  errorType?: string
  errorMessage?: string
  blockId?: string
  childDeploymentVersionId?: string
  input?: unknown
  output?: unknown
  tokens?:
    | number
    | {
        total?: number
        input?: number
        output?: number
      }
  cost?: {
    total?: number
    input?: number
    output?: number
    toolCost?: number
  }
  relativeStartMs?: number
  contentWithheld?: true
  toolCalls?: Array<{
    id?: string
    name?: string
    arguments?: unknown
    result?: unknown
    error?: string
    startTime?: string
    endTime?: string
    duration?: number
    [key: string]: unknown
  }>
  children?: Array<GetLogResponseRef1>
  [key: string]: unknown
}

type GetLogResponseRef2 = {
  runId: string
  workflowId: string | null
  deploymentVersionId: string | null
  status: 'pending' | 'running' | 'paused' | 'redacting' | 'completed' | 'failed' | 'cancelled'
  level: string
  trigger: string
  startedAt: string
  endedAt: string | null
  totalDurationMs: number | null
  failure: {
    blockId: string
    blockName: string
    blockType: string
    error: string | null
    errorMessage: string | null
  } | null
  files: Array<GetLogResponseRef0> | null
  executedByEmail: string | null
  workflow: {
    id: string | null
    name: string
    description: string | null
    folderPath: string | null
    ownerEmail: string | null
    workspaceId: string | null
    createdAt: string | null
    updatedAt: string | null
    deleted: boolean
  }
  workflowState: Record<string, unknown> | null
  traceSpans: Array<GetLogResponseRef1>
  finalOutput: unknown | null
  cost: {
    total: number
    items: Array<{
      category: 'fixed' | 'model' | 'tool'
      description: string
      cost: number
      inputTokens?: number
      outputTokens?: number
    }> | null
  } | null
  workflowInput: unknown | null
  createdAt: string
}

export type GetLogResponse = {
  data: GetLogResponseRef2
}

/** `GET /api/v2/logs/stats` */
export type GetLogStatsQuery = {
  workspaceId: string
  workflowIds?: string
  folderPaths?: string
  triggers?: string
  level?: 'info' | 'error'
  includeHandledErrors?: boolean
  startDate?: string
  endDate?: string
  segmentCount?: number
  includeEmpty?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type GetLogStatsResponseRef0 = {
  workflowId: string
  workflowName: string
  segments: Array<GetLogStatsResponseRef1>
  totalExecutions: number
  totalSuccessful: number
  overallSuccessRate: number
}

type GetLogStatsResponseRef1 = {
  timestamp: string
  totalExecutions: number
  successfulExecutions: number
  avgDurationMs: number
}

type GetLogStatsResponseRef2 = {
  workflows: Array<GetLogStatsResponseRef0>
  workflowsTruncated: boolean
  aggregateSegments: Array<GetLogStatsResponseRef1>
  totalRuns: number
  totalErrors: number
  handledErrorRuns?: number
  avgLatency: number
  timeBounds: {
    start: string
    end: string
  }
  segmentMs: number
}

export type GetLogStatsResponse = {
  data: GetLogStatsResponseRef2
}

/** `GET /api/v2/mcp-servers/[mcpServerId]` */
export type GetMcpServerParams = {
  mcpServerId: string
}

export type GetMcpServerQuery = {
  workspaceId: string
}

type GetMcpServerResponseRef0 = {
  id: string
  name: string
  description?: string
  transport: 'streamable-http'
  authType?: 'none' | 'headers' | 'oauth'
  url?: string
  timeout?: number
  retries?: number
  enabled: boolean
  connectionStatus?: 'connected' | 'disconnected' | 'error'
  lastError?: string | null
  toolCount?: number
  lastToolsRefresh?: string
  lastConnected?: string
  createdAt: string
  updatedAt: string
  oauthClientId?: string
  hasHeaders: boolean
  headerNames: Array<string>
  hasOauthClientSecret: boolean
}

export type GetMcpServerResponse = {
  data: GetMcpServerResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/meetings/[meetingId]` */
export type GetMeetingParams = {
  organizationId: string
  meetingId: string
}

export type GetMeetingQuery = Record<string, never>

type GetMeetingResponseRef0 = {
  id: string
  title: string
  status: 'recording' | 'paused' | 'processing' | 'ready' | 'failed'
  startedAt: string
  endedAt: string | null
  owner: {
    id: string
    name: string
  }
  gist: string | null
  timezone: string
  attendees: Array<{
    email: string
    name: string | null
  }>
  summary: string | null
  notes: string | null
  transcriptAvailable: boolean
  transcriptUnavailableReason: 'imported' | 'sharing_off' | 'retention' | null
  transcriptEndsAtMs: number | null
}

export type GetMeetingResponse = {
  data: GetMeetingResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/members/[userId]/effective-access` */
export type GetMemberEffectiveAccessParams = {
  organizationId: string
  userId: string
}

export type GetMemberEffectiveAccessQuery = {
  workspaceId?: string
}

type GetMemberEffectiveAccessResponseRef0 = {
  userId: string
  member: {
    name: string | null
    email: string
  }
  workspaceId: string | null
  group: {
    permissionGroupId: string
    groupName: string
    isDefaultGroup: boolean
  } | null
  settings: Array<{
    key:
      | 'allowedIntegrations'
      | 'allowedModelProviders'
      | 'deniedModels'
      | 'deniedTools'
      | 'hideTraceSpans'
      | 'hideKnowledgeBaseTab'
      | 'hideTablesTab'
      | 'hideCopilot'
      | 'hideIntegrationsTab'
      | 'hideSecretsTab'
      | 'hideApiKeysTab'
      | 'hideInboxTab'
      | 'hideFilesTab'
      | 'disableMcpTools'
      | 'disableCustomTools'
      | 'disableSkills'
      | 'disableInvitations'
      | 'disablePublicApi'
      | 'disablePublicFileSharing'
      | 'allowedFileShareAuthTypes'
      | 'hideDeployApi'
      | 'hideDeployMcp'
      | 'hideDeployChatbot'
      | 'allowedChatDeployAuthTypes'
      | 'disablePersonalApiKeys'
      | 'disableLogExport'
      | 'hideCostInfo'
      | 'disableKnowledgeBaseCreation'
      | 'disableKnowledgeBaseFileUpload'
      | 'allowedKnowledgeConnectors'
      | 'disableTableCreation'
      | 'disableTableExport'
      | 'disableBulkFileDownload'
      | 'disablePersonalCredentials'
      | 'disableWorkspaceCreation'
      | 'hideOrgMemberDirectory'
      | 'disableCliAccess'
      | 'disableWebhookTriggers'
      | 'disableToolAutoApproval'
      | 'hideSandboxesTab'
      | 'disableOAuthAppAccess'
      | 'disableKnowledgeBaseExport'
      | 'deniedPartialAccessProjectIssues'
      | 'defaultAgentModel'
      | 'deniedAccessRequests'
      | 'disableComputerUse'
      | 'allowedOAuthApps'
      | 'disableMeetingRecording'
      | 'deniedModelVendors'
      | 'invitationApproval'
      | 'disableBrowserTelemetry'
      | 'allowSearchApi'
      | 'disableBrowserSavedLogins'
    value: boolean | Array<string> | string | null
    source: 'group' | 'grant' | 'none'
    grants: Array<{
      grantId: string
      grantName: string
      reason: string
      endsAt: string | null
      itemKeys: Array<string>
    }>
  }>
  grants: Array<{
    grantId: string
    grantName: string
    reason: string
    endsAt: string | null
    personal: boolean
    items: Array<{
      key: string
      outcome:
        | 'lifted'
        | 'already_allowed'
        | 'unavailable'
        | 'parent_unavailable'
        | 'unknown_item'
        | 'deployment_restricted'
    }>
  }>
}

export type GetMemberEffectiveAccessResponse = {
  data: GetMemberEffectiveAccessResponseRef0
}

/** `GET /api/v2/meta` */
export type GetMetaQuery = Record<string, never>

type GetMetaResponseRef0 = {
  v2Enabled: boolean
  keyType: 'personal' | 'workspace' | 'oauth_access_token'
  expiresAt: string | null
  scopes: Array<'api:read' | 'api:write' | 'search:read' | 'assistant:use'>
  keyId: string | null
  userId: string | null
  workspaceId: string | null
  links: {
    openapi: string
    docs: string
    mcp: string
  }
}

export type GetMetaResponse = {
  data: GetMetaResponseRef0
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/tags/next-slot` */
export type GetNextKnowledgeTagSlotParams = {
  knowledgeBaseId: string
}

export type GetNextKnowledgeTagSlotQuery = {
  workspaceId: string
  fieldType: 'text' | 'number' | 'date' | 'boolean'
}

type GetNextKnowledgeTagSlotResponseRef0 = {
  nextAvailableSlot: string | null
  fieldType: string
  usedSlots: Array<string>
  totalSlots: number
  availableSlots: number
}

export type GetNextKnowledgeTagSlotResponse = {
  data: GetNextKnowledgeTagSlotResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]` */
export type GetOrganizationParams = {
  organizationId: string
}

export type GetOrganizationQuery = Record<string, never>

type GetOrganizationResponseRef0 = {
  id: string
  name: string
  slug: string
  logo: string | null
  role: 'owner' | 'admin' | 'member'
  createdAt: string
}

export type GetOrganizationResponse = {
  data: GetOrganizationResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/access-requests/settings` */
export type GetOrganizationAccessRequestSettingsParams = {
  organizationId: string
}

export type GetOrganizationAccessRequestSettingsQuery = Record<string, never>

type GetOrganizationAccessRequestSettingsResponseRef0 = {
  allowRequests: boolean
}

export type GetOrganizationAccessRequestSettingsResponse = {
  data: GetOrganizationAccessRequestSettingsResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/usage-limits/default` */
export type GetOrganizationDefaultMemberUsageLimitParams = {
  organizationId: string
}

export type GetOrganizationDefaultMemberUsageLimitQuery = Record<string, never>

type GetOrganizationDefaultMemberUsageLimitResponseRef0 = {
  creditLimit: number | null
}

export type GetOrganizationDefaultMemberUsageLimitResponse = {
  data: GetOrganizationDefaultMemberUsageLimitResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/invitations/[invitationId]` */
export type GetOrganizationInvitationParams = {
  organizationId: string
  invitationId: string
}

export type GetOrganizationInvitationQuery = Record<string, never>

type GetOrganizationInvitationResponseRef0 = {
  id: string
  organizationId: string
  email: string
  role: 'member' | 'admin'
  seatClass: 'platform' | 'search'
  kind: 'organization' | 'workspace'
  membershipIntent: 'internal' | 'external'
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired'
  createdAt: string
  expiresAt: string
}

export type GetOrganizationInvitationResponse = {
  data: GetOrganizationInvitationResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/members/[userId]/usage-limit` */
export type GetOrganizationMemberUsageLimitParams = {
  organizationId: string
  userId: string
}

export type GetOrganizationMemberUsageLimitQuery = Record<string, never>

type GetOrganizationMemberUsageLimitResponseRef0 = {
  creditsUsed: number
  creditLimit: number | null
  limitSource: 'member' | 'organization_default' | 'none'
  memberCreditLimit: number | null
  defaultCreditLimit: number | null
  isOrganizationOwner: boolean
  billingInterval: 'month' | 'year'
}

export type GetOrganizationMemberUsageLimitResponse = {
  data: GetOrganizationMemberUsageLimitResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/usage/search-requests` */
export type GetOrganizationSearchRequestsParams = {
  organizationId: string
}

export type GetOrganizationSearchRequestsQuery = {
  preset?: 'current-period' | 'previous-period' | '7d' | '30d' | 'custom'
  startDate?: string
  endDate?: string
  timezone?: string
  groupBy?: 'member' | 'type' | 'surface' | 'outcome'
  limit?: number
}

type GetOrganizationSearchRequestsResponseRef0 = {
  groupBy: 'member' | 'type' | 'surface' | 'outcome'
  window: {
    start: string
    end: string
  }
  rows: Array<{
    id: string | null
    label: string
    requests: number
    succeeded: number
    pending: number
    cost: string
  }>
  truncated: boolean
}

export type GetOrganizationSearchRequestsResponse = {
  data: GetOrganizationSearchRequestsResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/usage/breakdown` */
export type GetOrganizationUsageBreakdownParams = {
  organizationId: string
}

export type GetOrganizationUsageBreakdownQuery = {
  preset?: 'current-period' | 'previous-period' | '7d' | '30d' | 'custom'
  startDate?: string
  endDate?: string
  timezone?: string
  workspaceId?: string
  dimension: 'member' | 'workspace' | 'workflow' | 'model' | 'byok' | 'source'
  limit?: number
}

type GetOrganizationUsageBreakdownResponseRef0 = {
  dimension: 'member' | 'workspace' | 'workflow' | 'model' | 'byok' | 'source'
  rows: Array<{
    id: string
    label: string
    credits: number
    events: number
    share: number
    providerId?: string
    tokens?: number
  }>
  other: {
    credits: number
    events: number
    rowCount: number
    tokens: number
  }
  totalCredits: number
}

export type GetOrganizationUsageBreakdownResponse = {
  data: GetOrganizationUsageBreakdownResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/usage/summary` */
export type GetOrganizationUsageSummaryParams = {
  organizationId: string
}

export type GetOrganizationUsageSummaryQuery = {
  preset?: 'current-period' | 'previous-period' | '7d' | '30d' | 'custom'
  startDate?: string
  endDate?: string
  timezone?: string
  workspaceId?: string
}

type GetOrganizationUsageSummaryResponseRef0 = {
  window: {
    start: string
    end: string
    source: 'reporting' | 'stripe' | 'default' | 'range'
  }
  bucket: 'day' | 'week' | 'month'
  totals: {
    credits: number
  }
  previousTotals: {
    credits: number
  } | null
  series: Array<{
    timestamp: string
    credits: number
    events: number
  }>
}

export type GetOrganizationUsageSummaryResponse = {
  data: GetOrganizationUsageSummaryResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/webhooks/[webhookId]` */
export type GetOrganizationWebhookParams = {
  organizationId: string
  webhookId: string
}

export type GetOrganizationWebhookQuery = Record<string, never>

type GetOrganizationWebhookResponseRef0 = {
  id: string
  url: string
  description: string | null
  eventTypes: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  enabled: boolean
  disabledReason: 'manual' | 'failing' | null
  disabledAt: string | null
  failingSince: string | null
  lastSuccessAt: string | null
  secretRotatedAt: string | null
  previousSecretExpiresAt: string | null
  createdAt: string
  updatedAt: string
}

export type GetOrganizationWebhookResponse = {
  data: GetOrganizationWebhookResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit` */
export type GetOrganizationWorkspaceBudgetParams = {
  organizationId: string
  workspaceId: string
}

export type GetOrganizationWorkspaceBudgetQuery = Record<string, never>

type GetOrganizationWorkspaceBudgetResponseRef0 = {
  creditLimit: number | null
  creditsUsed: number
  exhausted: boolean
  period: {
    start: string
    end: string
  }
  pendingRequestId: string | null
}

export type GetOrganizationWorkspaceBudgetResponse = {
  data: GetOrganizationWorkspaceBudgetResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/permission-groups/[groupId]` */
export type GetPermissionGroupParams = {
  organizationId: string
  groupId: string
}

export type GetPermissionGroupQuery = Record<string, never>

type GetPermissionGroupResponseRef0 = {
  id: string
  organizationId: string
  name: string
  description: string | null
  config: {
    allowedIntegrations: Array<string> | null
    allowedModelProviders: Array<string> | null
    deniedModels: Array<string>
    deniedTools: Array<string>
    hideTraceSpans: boolean
    hideKnowledgeBaseTab: boolean
    hideTablesTab: boolean
    hideCopilot: boolean
    hideIntegrationsTab: boolean
    hideSecretsTab: boolean
    hideApiKeysTab: boolean
    hideInboxTab: boolean
    hideFilesTab: boolean
    disableMcpTools: boolean
    disableCustomTools: boolean
    disableSkills: boolean
    disableInvitations: boolean
    disablePublicApi: boolean
    disablePublicFileSharing: boolean
    allowedFileShareAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi: boolean
    hideDeployMcp: boolean
    hideDeployChatbot: boolean
    allowedChatDeployAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys: boolean
    disableLogExport: boolean
    hideCostInfo: boolean
    disableKnowledgeBaseCreation: boolean
    disableKnowledgeBaseFileUpload: boolean
    allowedKnowledgeConnectors: Array<string> | null
    disableTableCreation: boolean
    disableTableExport: boolean
    disableBulkFileDownload: boolean
    disablePersonalCredentials: boolean
    disableWorkspaceCreation: boolean
    hideOrgMemberDirectory: boolean
    disableCliAccess: boolean
    disableWebhookTriggers: boolean
    disableToolAutoApproval: boolean
    hideSandboxesTab: boolean
    disableOAuthAppAccess: boolean
    disableKnowledgeBaseExport: boolean
    deniedPartialAccessProjectIssues: Array<string>
    defaultAgentModel: string | null
    deniedAccessRequests: Array<string>
    disableComputerUse: boolean
    allowedOAuthApps: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors: Array<'cohere' | 'falai'>
    invitationApproval: 'none' | 'required'
    disableBrowserTelemetry: boolean
    allowSearchApi: boolean
    disableBrowserSavedLogins: boolean
  }
  isDefault: boolean
  workspaceIds: Array<string>
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type GetPermissionGroupResponse = {
  data: GetPermissionGroupResponseRef0
}

/** `GET /api/v2/projects/[projectId]/files/[fileId]/metadata` */
export type GetProjectFileMetadataParams = {
  projectId: string
  fileId: string
}

export type GetProjectFileMetadataQuery = Record<string, never>

type GetProjectFileMetadataResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

export type GetProjectFileMetadataResponse = {
  data: GetProjectFileMetadataResponseRef0
}

/** `GET /api/v2/projects/[projectId]/files/[fileId]/share` */
export type GetProjectFileShareParams = {
  projectId: string
  fileId: string
}

export type GetProjectFileShareQuery = Record<string, never>

type GetProjectFileShareResponseRef0 = {
  id: string
  token: string
  url: string
  isActive: boolean
  resourceType: 'file' | 'folder'
  resourceId: string
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
}

export type GetProjectFileShareResponse = {
  data: GetProjectFileShareResponseRef0 | null
}

/** `GET /api/v2/projects/[projectId]/files/uploads/[uploadId]` */
export type GetProjectFileUploadParams = {
  projectId: string
  uploadId: string
}

export type GetProjectFileUploadQuery = Record<string, never>

export type GetProjectFileUploadHeaders = {
  'upload-token': string
}

type GetProjectFileUploadResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

type GetProjectFileUploadResponseRef1 = {
  id: string
  status:
    | 'uploading'
    | 'completing'
    | 'finalizing'
    | 'completed'
    | 'failed'
    | 'aborting'
    | 'aborted'
    | 'expired'
  name: string
  contentType: string
  size: number
  expiresAt: string
  error: string | null
  file: GetProjectFileUploadResponseRef0 | null
}

export type GetProjectFileUploadResponse = {
  data: GetProjectFileUploadResponseRef1
}

/** `POST /api/v2/projects/[projectId]/files/uploads/[uploadId]/parts` */
export type GetProjectFileUploadPartUrlsParams = {
  projectId: string
  uploadId: string
}

export type GetProjectFileUploadPartUrlsQuery = Record<string, never>

export type GetProjectFileUploadPartUrlsBody = {
  partNumbers: Array<number>
}

export type GetProjectFileUploadPartUrlsHeaders = {
  'upload-token': string
}

type GetProjectFileUploadPartUrlsResponseRef0 = {
  partNumber: number
  url: string
  headers: Record<string, string>
  expiresAt: string
}

type GetProjectFileUploadPartUrlsResponseRef1 = {
  parts: Array<GetProjectFileUploadPartUrlsResponseRef0>
}

export type GetProjectFileUploadPartUrlsResponse = {
  data: GetProjectFileUploadPartUrlsResponseRef1
}

/** `GET /api/v2/projects/[projectId]/files/[fileId]/versions/[version]` */
export type GetProjectFileVersionParams = {
  projectId: string
  fileId: string
  version: number
}

export type GetProjectFileVersionQuery = Record<string, never>

type GetProjectFileVersionResponseRef0 = GetProjectFileVersionResponseRef1

type GetProjectFileVersionResponseRef1 = {
  fileId: string
  version: number
  isCurrent: boolean
  size: number
  contentType: string
  source: 'upload' | 'user' | 'api' | 'copilot' | 'workflow' | 'collab' | 'revert' | 'unknown'
  authors: Array<{
    id: string
    email: string | null
  }>
  restoredFromVersion: number | null
  createdAt: string
  updatedAt: string
  supersededAt: string | null
}

export type GetProjectFileVersionResponse = {
  data: GetProjectFileVersionResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report` */
export type GetRetiredWorkspaceReportParams = {
  organizationId: string
  workspaceId: string
}

export type GetRetiredWorkspaceReportQuery = Record<string, never>

type GetRetiredWorkspaceReportResponseRef0 = {
  workspaceId: string
  name: string
  memberUserId: string | null
  retiredAt: string
  deletesAt: string | null
  deletedAt: string | null
  counts: {
    workflow: {
      pending: number
      moved: number
      deleted: number
    }
    schedule: {
      pending: number
      moved: number
      deleted: number
    }
    deployment: {
      pending: number
      moved: number
      deleted: number
    }
    knowledge_base: {
      pending: number
      moved: number
      deleted: number
    }
    table: {
      pending: number
      moved: number
      deleted: number
    }
    file: {
      pending: number
      moved: number
      deleted: number
    }
  }
}

export type GetRetiredWorkspaceReportResponse = {
  data: GetRetiredWorkspaceReportResponseRef0
}

/** `GET /api/v2/tables/[tableId]/rows/[rowId]/enrichment/[groupId]` */
export type GetRowEnrichmentParams = {
  tableId: string
  rowId: string
  groupId: string
}

export type GetRowEnrichmentQuery = {
  workspaceId: string
}

type GetRowEnrichmentResponseRef0 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

type GetRowEnrichmentResponseRef1 = Record<string, unknown>

type GetRowEnrichmentResponseRef2 = {
  startedAt: string | null
  completedAt: string | null
  durationMs: number
  totalCost: number
  matchedProvider: string | null
  aborted: boolean
  providers: Array<GetRowEnrichmentResponseRef3>
}

type GetRowEnrichmentResponseRef3 = {
  id: string
  label: string
  toolId: string
  status: string
  cost: number
  durationMs: number
  error: string | null
}

type GetRowEnrichmentResponseRef4 = {
  groupId: string
  runState: GetRowEnrichmentResponseRef0 | null
  outputs: GetRowEnrichmentResponseRef1
  cascade: GetRowEnrichmentResponseRef2 | null
}

export type GetRowEnrichmentResponse = {
  data: GetRowEnrichmentResponseRef4
}

/** `GET /api/v2/sandboxes/[sandboxId]` */
export type GetSandboxParams = {
  sandboxId: string
}

export type GetSandboxQuery = {
  workspaceId: string
}

type GetSandboxResponseRef0 = {
  id: string
  name: string
  language: 'javascript' | 'python'
  dependencies: Array<string>
  cliTools: Array<
    | 'google-cloud-cli@577.0.0-r1'
    | 'aws-cli@2.36.15-r1'
    | 'azure-cli@2.89.0-r1'
    | 'doctl@1.166.0-r1'
    | 'github-cli@2.97.0-r1'
    | 'gitlab-cli@1.111.0-r1'
    | 'kubectl@1.36.3-r1'
    | 'helm@4.2.3-r1'
    | 'kustomize@5.8.1-r1'
    | 'argocd@3.4.6-r1'
    | 'terraform@1.15.8-r1'
    | 'pulumi@3.255.0-r1'
    | 'supabase-cli@2.111.0-r1'
    | 'firebase-cli@15.25.1-r1'
    | 'flyctl@0.4.78-r1'
    | 'railway-cli@5.30.4-r1'
    | 'stripe-cli@1.45.0-r1'
    | 'duckdb@1.5.5-r1'
    | 'rclone@1.75.0-r1'
    | 'restic@0.19.1-r1'
    | 'minio-mc@RELEASE.2025-08-13T08-35-41Z-r1'
    | 'mongosh@2.9.2-r1'
    | 'sops@3.13.3-r1'
    | 'age@1.3.1-r1'
  >
  systemPackages: Array<string>
  buildStatus: 'pending' | 'building' | 'ready' | 'failed' | null
  errorCode: string | null
  errorMessage: string | null
  errorDetail: string | null
  builtAt: string | null
  createdAt: string
  updatedAt: string
}

export type GetSandboxResponse = {
  data: GetSandboxResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/search/sources/[sourceId]` */
export type GetSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type GetSearchSourceQuery = Record<string, never>

export type GetSearchSourceResponse = {
  data: {
    id: string
    connectorType: string
    credentialId: string | null
    sourceConfig: Record<string, unknown>
    status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
    createdAt: string
    updatedAt: string
    accessMode: 'admin' | 'members'
    approved: boolean
    permissionConfig: {
      provider: 'gitlab'
      mode: 'administrator' | 'csv'
      revision: number
      userMapping: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
      projectPermissions: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
    } | null
  }
}

/** `GET /api/v2/organizations/[organizationId]/search/sources/discoveries/[discoveryId]` */
export type GetSearchSourceDiscoveryParams = {
  organizationId: string
  discoveryId: string
}

export type GetSearchSourceDiscoveryQuery = Record<string, never>

export type GetSearchSourceDiscoveryResponse = {
  data: {
    discoveryId?: string
    status: 'pending' | 'ready' | 'failed'
    projects: number
    total?: number
    error?: string
  }
}

/** `GET /api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions` */
export type GetSearchSourcePermissionsParams = {
  organizationId: string
  sourceId: string
}

export type GetSearchSourcePermissionsQuery = Record<string, never>

type GetSearchSourcePermissionsResponseRef0 = {
  revision: number
}

export type GetSearchSourcePermissionsResponse = {
  data: GetSearchSourcePermissionsResponseRef0
}

/** `POST /api/v2/selectors/get` */
export type GetSelectorQuery = Record<string, never>

export type GetSelectorBody = {
  workspaceId: string
  selectorKey:
    | 'airtable.bases'
    | 'airtable.tables'
    | 'asana.workspaces'
    | 'attio.lists'
    | 'attio.objects'
    | 'autodesk.folders'
    | 'autodesk.hubs'
    | 'autodesk.issueTypes'
    | 'autodesk.projects'
    | 'bigquery.datasets'
    | 'bigquery.tables'
    | 'bitbucket.workspaces'
    | 'bitbucket.repositories'
    | 'calcom.eventTypes'
    | 'calcom.schedules'
    | 'clickup.workspaces'
    | 'clickup.spaces'
    | 'clickup.folders'
    | 'clickup.lists'
    | 'coda.docs'
    | 'coda.pages'
    | 'coda.tables'
    | 'coda.columns'
    | 'coda.rows'
    | 'coda.formulas'
    | 'coda.controls'
    | 'coda.folders'
    | 'coda.permissions'
    | 'confluence.spaces'
    | 'confluence.spacesById'
    | 'confluence.pages'
    | 'google.tasks.lists'
    | 'gauge.organizations'
    | 'gauge.categories'
    | 'gauge.topics'
    | 'gauge.prompts'
    | 'gauge.tags'
    | 'gauge.answers'
    | 'fivetran.groups'
    | 'fivetran.connections'
    | 'gmail.labels'
    | 'google.calendar'
    | 'google.drive'
    | 'google.sheets'
    | 'harmonic.savedSearches'
    | 'jama.projects'
    | 'jama.itemTypes'
    | 'qualys.jobs'
    | 'foundry.ontologies'
    | 'foundry.objectTypes'
    | 'foundry.actionTypes'
    | 'foundry.queryTypes'
    | 'foundry.linkTypes'
    | 'flow.projects'
    | 'flow.categories'
    | 'flow.branches'
    | 'helpscout.mailboxes'
    | 'helpscout.assignees'
    | 'hubspot.lists'
    | 'hubspot.owners'
    | 'hubspot.pipelines'
    | 'hubspot.pipelineStages'
    | 'hubspot.properties'
    | 'jsm.requestTypes'
    | 'jsm.serviceDesks'
    | 'microsoft.planner.plans'
    | 'notion.databases'
    | 'notion.pages'
    | 'netsuite.recordTypes'
    | 'netsuite.asyncTasks'
    | 'pipedrive.pipelines'
    | 'sharepoint.drives'
    | 'sharepoint.lists'
    | 'trello.boards'
    | 'zoho_desk.organizations'
    | 'zoho_desk.departments'
    | 'zoho_desk.agents'
    | 'zoom.meetings'
    | 'slack.channels'
    | 'snowflake.databases'
    | 'snowflake.schemas'
    | 'snowflake.tables'
    | 'snowflake.warehouses'
    | 'snowflake.roles'
    | 'snowflake.fileFormats'
    | 'snowflake.procedures'
    | 'slack.users'
    | 'outlook.folders'
    | 'outlook.calendars'
    | 'microsoft.teams'
    | 'microsoft.chats'
    | 'microsoft.channels'
    | 'microsoft.onenote.notebooks'
    | 'microsoft.onenote.sections'
    | 'microsoft.onenote.pages'
    | 'microsoft.planner'
    | 'onedrive.files'
    | 'onedrive.folders'
    | 'sharepoint.sites'
    | 'microsoft.excel'
    | 'microsoft.excel.drives'
    | 'microsoft.excel.sheets'
    | 'microsoft.word'
    | 'wealthbox.contacts'
    | 'jira.issues'
    | 'jira.projects'
    | 'jira.projectKeys'
    | 'linear.projects'
    | 'linear.teams'
    | 'monday.boards'
    | 'monday.groups'
    | 'webflow.sites'
    | 'webflow.collections'
    | 'webflow.items'
    | 'planetscale.databases'
    | 'powerbi.workspaces'
    | 'powerbi.datasets'
    | 'powerbi.reports'
    | 'planetscale.branches'
    | 'planetscale.backups'
    | 'planetscale.deployRequests'
    | 'planetscale.savedDatabases'
    | 'planetscale.savedBranches'
    | 'planetscale.savedBackups'
    | 'planetscale.savedDeployRequests'
    | 'cloudwatch.logGroups'
    | 'cloudwatch.logStreams'
    | 'cloudwatch.savedLogGroups'
    | 'cloudwatch.savedLogStreams'
    | 'imap.mailboxes'
    | 'mcp.tools'
    | 'managedAgent.agents'
    | 'managedAgent.environments'
    | 'managedAgent.vaults'
    | 'managedAgent.memoryStores'
    | 'knowledge.documents'
    | 'sim.workflows'
    | 'table.columns'
    | 'table.outputColumns'
    | 'workspace.secretNames'
    | 'workspace.sandboxes'
    | 'providers.ollamaEmbeddingModels'
    | 'providers.openrouterEmbeddingModels'
  context?: Record<string, string>
  id: string
}

type GetSelectorResponseRef0 = {
  id: string
  label: string
  meta?: Record<string, string | number | boolean | null>
}

export type GetSelectorResponse = {
  data: GetSelectorResponseRef0 | null
}

/** `GET /api/v2/skills/[skillId]` */
export type GetSkillParams = {
  skillId: string
}

export type GetSkillQuery = {
  workspaceId: string
}

type GetSkillResponseRef0 = {
  id: string
  name: string
  description: string
  readOnly: boolean
  createdAt: string
  updatedAt: string
  content: string
}

export type GetSkillResponse = {
  data: GetSkillResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/workflows/source/catalog` */
export type GetSourceCatalogParams = {
  workspaceId: string
}

export type GetSourceCatalogQuery = {
  workflowId?: string
}

export type GetSourceCatalogHeaders = {
  'if-none-match'?: string
}

export type GetSourceCatalogResponse = {
  data: {
    catalogVersion: 1
    hash: string
    sdkMajor: number
    blocks: Record<
      string,
      {
        type: string
        name: string
        category: 'blocks' | 'tools' | 'triggers'
        addable?: false
        lifecycle?: {
          hidden?: true
          preview?: true
          sunset?: {
            status: 'legacy' | 'deprecated'
            replacedBy?: string
          }
        }
        triggerAllowed?: boolean
        triggers?: {
          enabled: boolean
          available: Array<string>
        }
        singleInstance?: boolean
        agentTool?: true
        subBlocks: Array<
          | {
              id: string
              type: string
              title?: string
              mode?: 'basic' | 'advanced' | 'both' | 'trigger' | 'trigger-advanced'
              canonicalParamId?: string
              surface?: 'action' | 'trigger'
              condition?:
                | {
                    field: string
                    value:
                      | string
                      | number
                      | boolean
                      | Array<string | number | boolean>
                      | {
                          list: number
                        }
                    not?: boolean
                    and?: {
                      field: string
                      value?:
                        | string
                        | number
                        | boolean
                        | Array<string | number | boolean>
                        | {
                            list: number
                          }
                      not?: boolean
                    }
                  }
                | {
                    opaque: true
                  }
              visibleFor?: Record<string, boolean>
              visibleWhen?: Record<
                string,
                {
                  field: string
                  value:
                    | string
                    | number
                    | boolean
                    | Array<string | number | boolean>
                    | {
                        list: number
                      }
                  not?: boolean
                  and?: {
                    field: string
                    value?:
                      | string
                      | number
                      | boolean
                      | Array<string | number | boolean>
                      | {
                          list: number
                        }
                    not?: boolean
                  }
                }
              >
              visibleForModel?: Record<string, boolean>
              required?:
                | boolean
                | {
                    field: string
                    value:
                      | string
                      | number
                      | boolean
                      | Array<string | number | boolean>
                      | {
                          list: number
                        }
                    not?: boolean
                    and?: {
                      field: string
                      value?:
                        | string
                        | number
                        | boolean
                        | Array<string | number | boolean>
                        | {
                            list: number
                          }
                      not?: boolean
                    }
                  }
                | {
                    opaque: true
                  }
              requiredForModel?: Record<string, boolean>
              dependsOn?: {
                all: Array<string>
                any: Array<string>
              }
              defaultValue?: unknown
              valueDefault?:
                | {
                    computed: true
                    initial?: unknown
                  }
                | {
                    constant: unknown
                  }
              options?:
                | Array<{
                    id: string
                    label?: string
                  }>
                | {
                    dynamic: true
                  }
                | {
                    opaque: true
                  }
              optionsVary?: true
              hidden?: boolean
              readOnly?: boolean
              password?: boolean
              hideFromCopilot?: boolean
              context?: 'tool-input'
              paramVisibility?: string
              emptyIsValid?: boolean
              language?: string
              multiple?: boolean
              min?: number
              max?: number
              step?: number
              integer?: boolean
              columns?: Array<string>
              selectorKey?: string
              serviceId?: string
              credentialProviders?: Array<string>
              valueKind:
                | 'string'
                | 'number'
                | 'boolean'
                | 'array'
                | 'object'
                | 'json'
                | 'code'
                | 'branches'
                | 'tools'
                | 'resource'
                | 'picked'
                | 'upload'
                | 'none'
              resourceKind?: string
              storage: 'native' | 'json-string'
              structured?:
                'tools' | 'branches' | 'tableRows' | 'inputFormat' | 'variables' | 'skills'
              acceptsNumber?: boolean
              neverDecoded?: boolean
              tableFilter?: boolean
              valueShape?: 'number' | 'boolean' | 'json'
            }
          | {
              shared: number
            }
          | {
              trigger: string
              start: number
              count: number
            }
        >
        tools: {
          access: Array<string>
          selector: 'single' | 'operation' | 'opaque'
        }
        outputs?: Record<
          string,
          {
            type: string
            description?: string
            condition?: unknown
            hiddenFromDisplay?: boolean
            mayBeText?: true
            properties?: Record<string, unknown>
            sharedProperties?: number
            items?: unknown
          }
        >
        sharedOutputs?: number
        operationOutputs?: Record<
          string,
          {
            names: Array<string>
            nullable?: Array<string>
          }
        >
        effect?: 'read' | 'write'
        operationEffects?: Record<string, 'read' | 'write'>
        dynamicOutputs?: {
          source: 'responseFormat' | 'inputFormat' | 'humanForm' | 'tableRows'
          param: string
        }
        errorOutputs?: Array<string>
        graph: {
          canBeTarget: boolean
          errorPort: boolean
          container: 'loop' | 'parallel' | null
          annotationOnly: boolean
          branches?: {
            subBlockId: string
            kind: 'condition' | 'router'
          }
        }
        paramAliases?: {
          action?: Record<string, string>
          trigger?: Record<string, string>
        }
        custom?: {
          sourceWorkflowId?: string
        }
      }
    >
    triggers: Record<
      string,
      {
        id: string
        provider: string
        name: string
        polling?: boolean
        webhook?: boolean
        subBlocks: Array<
          | {
              id: string
              type: string
              title?: string
              mode?: 'basic' | 'advanced' | 'both' | 'trigger' | 'trigger-advanced'
              canonicalParamId?: string
              surface?: 'action' | 'trigger'
              condition?:
                | {
                    field: string
                    value:
                      | string
                      | number
                      | boolean
                      | Array<string | number | boolean>
                      | {
                          list: number
                        }
                    not?: boolean
                    and?: {
                      field: string
                      value?:
                        | string
                        | number
                        | boolean
                        | Array<string | number | boolean>
                        | {
                            list: number
                          }
                      not?: boolean
                    }
                  }
                | {
                    opaque: true
                  }
              visibleFor?: Record<string, boolean>
              visibleWhen?: Record<
                string,
                {
                  field: string
                  value:
                    | string
                    | number
                    | boolean
                    | Array<string | number | boolean>
                    | {
                        list: number
                      }
                  not?: boolean
                  and?: {
                    field: string
                    value?:
                      | string
                      | number
                      | boolean
                      | Array<string | number | boolean>
                      | {
                          list: number
                        }
                    not?: boolean
                  }
                }
              >
              visibleForModel?: Record<string, boolean>
              required?:
                | boolean
                | {
                    field: string
                    value:
                      | string
                      | number
                      | boolean
                      | Array<string | number | boolean>
                      | {
                          list: number
                        }
                    not?: boolean
                    and?: {
                      field: string
                      value?:
                        | string
                        | number
                        | boolean
                        | Array<string | number | boolean>
                        | {
                            list: number
                          }
                      not?: boolean
                    }
                  }
                | {
                    opaque: true
                  }
              requiredForModel?: Record<string, boolean>
              dependsOn?: {
                all: Array<string>
                any: Array<string>
              }
              defaultValue?: unknown
              valueDefault?:
                | {
                    computed: true
                    initial?: unknown
                  }
                | {
                    constant: unknown
                  }
              options?:
                | Array<{
                    id: string
                    label?: string
                  }>
                | {
                    dynamic: true
                  }
                | {
                    opaque: true
                  }
              optionsVary?: true
              hidden?: boolean
              readOnly?: boolean
              password?: boolean
              hideFromCopilot?: boolean
              context?: 'tool-input'
              paramVisibility?: string
              emptyIsValid?: boolean
              language?: string
              multiple?: boolean
              min?: number
              max?: number
              step?: number
              integer?: boolean
              columns?: Array<string>
              selectorKey?: string
              serviceId?: string
              credentialProviders?: Array<string>
              valueKind:
                | 'string'
                | 'number'
                | 'boolean'
                | 'array'
                | 'object'
                | 'json'
                | 'code'
                | 'branches'
                | 'tools'
                | 'resource'
                | 'picked'
                | 'upload'
                | 'none'
              resourceKind?: string
              storage: 'native' | 'json-string'
              structured?:
                'tools' | 'branches' | 'tableRows' | 'inputFormat' | 'variables' | 'skills'
              acceptsNumber?: boolean
              neverDecoded?: boolean
              tableFilter?: boolean
              valueShape?: 'number' | 'boolean' | 'json'
            }
          | {
              shared: number
            }
        >
        outputs?: Record<
          string,
          {
            type: string
            description?: string
            condition?: unknown
            hiddenFromDisplay?: boolean
            mayBeText?: true
            properties?: Record<string, unknown>
            sharedProperties?: number
            items?: unknown
          }
        >
        sharedOutputs?: number
      }
    >
    builders: Record<
      string,
      {
        type: string
        operation?: string
        triggerMode?: boolean
        fixed?: Record<string, string>
      }
    >
    subBlocks?: Array<{
      id: string
      type: string
      title?: string
      mode?: 'basic' | 'advanced' | 'both' | 'trigger' | 'trigger-advanced'
      canonicalParamId?: string
      surface?: 'action' | 'trigger'
      condition?:
        | {
            field: string
            value:
              | string
              | number
              | boolean
              | Array<string | number | boolean>
              | {
                  list: number
                }
            not?: boolean
            and?: {
              field: string
              value?:
                | string
                | number
                | boolean
                | Array<string | number | boolean>
                | {
                    list: number
                  }
              not?: boolean
            }
          }
        | {
            opaque: true
          }
      visibleFor?: Record<string, boolean>
      visibleWhen?: Record<
        string,
        {
          field: string
          value:
            | string
            | number
            | boolean
            | Array<string | number | boolean>
            | {
                list: number
              }
          not?: boolean
          and?: {
            field: string
            value?:
              | string
              | number
              | boolean
              | Array<string | number | boolean>
              | {
                  list: number
                }
            not?: boolean
          }
        }
      >
      visibleForModel?: Record<string, boolean>
      required?:
        | boolean
        | {
            field: string
            value:
              | string
              | number
              | boolean
              | Array<string | number | boolean>
              | {
                  list: number
                }
            not?: boolean
            and?: {
              field: string
              value?:
                | string
                | number
                | boolean
                | Array<string | number | boolean>
                | {
                    list: number
                  }
              not?: boolean
            }
          }
        | {
            opaque: true
          }
      requiredForModel?: Record<string, boolean>
      dependsOn?: {
        all: Array<string>
        any: Array<string>
      }
      defaultValue?: unknown
      valueDefault?:
        | {
            computed: true
            initial?: unknown
          }
        | {
            constant: unknown
          }
      options?:
        | Array<{
            id: string
            label?: string
          }>
        | {
            dynamic: true
          }
        | {
            opaque: true
          }
      optionsVary?: true
      hidden?: boolean
      readOnly?: boolean
      password?: boolean
      hideFromCopilot?: boolean
      context?: 'tool-input'
      paramVisibility?: string
      emptyIsValid?: boolean
      language?: string
      multiple?: boolean
      min?: number
      max?: number
      step?: number
      integer?: boolean
      columns?: Array<string>
      selectorKey?: string
      serviceId?: string
      credentialProviders?: Array<string>
      valueKind:
        | 'string'
        | 'number'
        | 'boolean'
        | 'array'
        | 'object'
        | 'json'
        | 'code'
        | 'branches'
        | 'tools'
        | 'resource'
        | 'picked'
        | 'upload'
        | 'none'
      resourceKind?: string
      storage: 'native' | 'json-string'
      structured?: 'tools' | 'branches' | 'tableRows' | 'inputFormat' | 'variables' | 'skills'
      acceptsNumber?: boolean
      neverDecoded?: boolean
      tableFilter?: boolean
      valueShape?: 'number' | 'boolean' | 'json'
    }>
    lists?: Array<Array<string | number | boolean>>
    outputs?: Array<
      Record<
        string,
        {
          type: string
          description?: string
          condition?: unknown
          hiddenFromDisplay?: boolean
          mayBeText?: true
          properties?: Record<string, unknown>
          sharedProperties?: number
          items?: unknown
        }
      >
    >
    scope?: {
      organizationId: string
    }
  }
}

/** `GET /api/v2/workspaces/[workspaceId]/workflows/source/resources` */
export type GetSourceResourcesParams = {
  workspaceId: string
}

export type GetSourceResourcesQuery = Record<string, never>

export type GetSourceResourcesResponse = {
  data: {
    workspaceId: string
    tables: Array<{
      key: string
      id: string
      name: string
      columns: Array<{
        name: string
        type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
        options?: Array<string>
        multiple?: boolean
        required?: boolean
      }>
    }>
    knowledgeBases: Array<{
      key: string
      id: string
      name: string
    }>
    credentials: Array<{
      key: string
      id: string
      name: string
      provider: string
    }>
    workflows: Array<{
      key: string
      id: string
      name: string
      inputs: Array<{
        name: string
        type: string
      }>
    }>
    skills: Array<{
      key: string
      id: string
      name: string
    }>
    customTools: Array<{
      key: string
      id: string
      name: string
    }>
    mcpServers: Array<{
      key: string
      id: string
      name: string
      tools?: Array<string>
    }>
    files: Array<string>
    env: Array<string>
    truncated: boolean
  }
}

/** `GET /api/v2/organizations/[organizationId]/sso/policy` */
export type GetSsoPolicyParams = {
  organizationId: string
}

export type GetSsoPolicyQuery = Record<string, never>

export type GetSsoPolicyResponse = {
  data: {
    requireSso: boolean
    hasVerifiedProvider: boolean
    isEnforced: boolean
  }
}

/** `GET /api/v2/organizations/[organizationId]/sso/providers/[providerId]` */
export type GetSsoProviderParams = {
  organizationId: string
  providerId: string
}

export type GetSsoProviderQuery = Record<string, never>

export type GetSsoProviderResponse = {
  data: {
    id: string
    providerId: string
    providerType: 'oidc' | 'saml'
    domain: string
    domainKey: string
    issuer: string
    oidcConfig: string | null
    samlConfig: string | null
    jitProvisioningEnabled: boolean
    jitSeatClass: 'platform' | 'search'
    domainVerified: boolean
    isPrimary: boolean
  }
}

/** `GET /api/v2/tables/[tableId]` */
export type GetTableParams = {
  tableId: string
}

export type GetTableQuery = {
  workspaceId: string
}

type GetTableResponseRef0 = {
  id: string | null
  type: 'import' | 'delete' | 'export' | 'backfill' | 'update' | null
  status: 'running' | 'ready' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
}

type GetTableResponseRef1 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  ownerEmail: string
  schema: {
    columns: Array<{
      id?: string
      name: string
      type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
      required: boolean
      unique: boolean
      workflowGroupId?: string
      options?: Array<{
        id: string
        name: string
      }>
      multiple?: boolean
      currencyCode?: string
    }>
  }
  rowCount: number
  maxRows: number
  folderPath: string
  locks: {
    schemaLocked: boolean
    insertLocked: boolean
    updateLocked: boolean
    deleteLocked: boolean
  }
  job: GetTableResponseRef0 | null
  createdAt: string
  updatedAt: string
}

export type GetTableResponse = {
  data: GetTableResponseRef1
}

/** `GET /api/v2/tables/[tableId]/dispatches/[dispatchId]` */
export type GetTableDispatchParams = {
  tableId: string
  dispatchId: string
}

export type GetTableDispatchQuery = {
  workspaceId: string
}

type GetTableDispatchResponseRef0 = {
  id: string
  tableId: string
  workspaceId: string
  status: 'pending' | 'dispatching' | 'complete' | 'canceled'
  mode: 'all' | 'incomplete' | 'new'
  scope: {
    groupIds: Array<string>
    rowIds?: Array<string>
    filtered?: boolean
    excludeRowIds?: Array<string>
  }
  limit: {
    type: 'rows'
    max: number
  } | null
  processedCount: number
  isManualRun: boolean
  requestedAt: string
  completedAt: string | null
  canceledAt: string | null
}

export type GetTableDispatchResponse = {
  data: GetTableDispatchResponseRef0
}

/** `GET /api/v2/tables/[tableId]/exports/[exportId]` */
export type GetTableExportParams = {
  tableId: string
  exportId: string
}

export type GetTableExportQuery = {
  workspaceId: string
}

type GetTableExportResponseRef0 = {
  id: string
  tableId: string
  workspaceId: string
  format: 'csv' | 'json'
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type GetTableExportResponse = {
  data: GetTableExportResponseRef0
}

/** `GET /api/v2/tables/imports/[importId]` */
export type GetTableImportParams = {
  importId: string
}

export type GetTableImportQuery = {
  workspaceId: string
}

export type GetTableImportHeaders = {
  'upload-token'?: string
}

type GetTableImportResponseRef0 = {
  type: 'upload'
  name: string
  contentType: string
  size: number
}

type GetTableImportResponseRef1 = {
  type: 'workspace_file'
  fileId: string
}

type GetTableImportResponseRef2 = string

type GetTableImportResponseRef3 = {
  code: string
  line: number | null
  message: string
}

type GetTableImportResponseRef4 = {
  id: string
  workspaceId: string
  status: 'uploading' | 'processing' | 'completed' | 'failed' | 'canceled' | 'expired'
  source: GetTableImportResponseRef0 | GetTableImportResponseRef1
  target:
    | {
        type: 'new'
        name: string
        folderPath?: GetTableImportResponseRef2
      }
    | {
        type: 'existing'
        tableId: string
        mode: 'append' | 'replace'
      }
  tableId: string | null
  rowsProcessed: number
  rowsRejected: number
  cellsRejected: number
  rejectedSamples: Array<GetTableImportResponseRef3>
  error: string | null
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type GetTableImportResponse = {
  data: GetTableImportResponseRef4
}

/** `GET /api/v2/tables/[tableId]/rows/[rowId]` */
export type GetTableRowParams = {
  tableId: string
  rowId: string
}

export type GetTableRowQuery = {
  workspaceId: string
  includeRunState?: boolean
}

type GetTableRowResponseRef0 = Record<string, unknown>

type GetTableRowResponseRef1 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

type GetTableRowResponseRef2 = {
  id: string
  data: GetTableRowResponseRef0
  runState?: { [key: string]: GetTableRowResponseRef1 }
  createdAt: string
  updatedAt: string
}

export type GetTableRowResponse = {
  data: GetTableRowResponseRef2
}

/** `GET /api/v2/tables/[tableId]/views/[viewId]` */
export type GetTableViewParams = {
  tableId: string
  viewId: string
}

export type GetTableViewQuery = {
  workspaceId: string
}

type GetTableViewResponseRef0 = {
  columnWidths?: Record<string, number>
  columnOrder?: Array<string>
  pinnedColumns?: Array<string>
  hiddenColumns?: Array<string>
  filter?: unknown | null
  sort?: Array<{
    field: string
    direction: 'asc' | 'desc'
  }> | null
}

type GetTableViewResponseRef1 = {
  id: string
  tableId: string
  name: string
  config: GetTableViewResponseRef0
  isDefault: boolean
  createdByEmail: string | null
  createdAt: string
  updatedAt: string
}

export type GetTableViewResponse = {
  data: GetTableViewResponseRef1
}

/** `GET /api/v2/tools/[toolId]` */
export type GetToolParams = {
  toolId: string
}

export type GetToolQuery = {
  workspaceId: string
}

type GetToolResponseRef0 = {
  type: string
  required?: boolean
  visibility?: string
  description?: string
  default?: unknown
  items?: unknown
}

type GetToolResponseRef1 = {
  type: string
  description?: string
  optional?: boolean
  nullable?: boolean
  properties?: Record<string, unknown>
  items?: {
    type: string
    description?: string
    properties?: Record<string, unknown>
  }
  fileConfig?: {
    mimeType?: string
    extension?: string
  }
}

type GetToolResponseRef2 = {
  id: string
  name: string
  description: string
  version?: string
  effect: 'read' | 'write'
  hostedApiKey: 'always' | 'conditional' | 'none'
  oauth?: {
    required: boolean
    provider: string
    requiredScopes?: Array<string>
  }
  params: { [key: string]: GetToolResponseRef0 }
  outputs: { [key: string]: GetToolResponseRef1 }
}

export type GetToolResponse = {
  data: GetToolResponseRef2
}

/** `GET /api/v2/workflows/[workflowId]` */
export type GetWorkflowParams = {
  workflowId: string
}

export type GetWorkflowQuery = Record<string, never>

type GetWorkflowResponseRef0 = {
  name: string
  type: string
  description?: string
}

type GetWorkflowResponseRef1 = {
  type: string
  properties?: Record<string, unknown>
  required?: Array<string>
  [key: string]: unknown
}

type GetWorkflowResponseRef2 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  folderPath: string
  workspaceId: string
  isDeployed: boolean
  deployedAt: string | null
  runCount: number
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
  variables: Record<string, unknown>
  inputs: Array<GetWorkflowResponseRef0>
  inputSchema: GetWorkflowResponseRef1 | null
}

export type GetWorkflowResponse = {
  data: GetWorkflowResponseRef2
}

/** `GET /api/v2/workflows/[workflowId]/deployments/chat` */
export type GetWorkflowChatDeploymentParams = {
  workflowId: string
}

export type GetWorkflowChatDeploymentQuery = Record<string, never>

type GetWorkflowChatDeploymentResponseRef0 = {
  primaryColor?: string
  welcomeMessage?: string
  imageUrl?: string
}

type GetWorkflowChatDeploymentResponseRef1 = {
  workflowId?: string
  blockId: string
  path: string
}

type GetWorkflowChatDeploymentResponseRef2 = {
  id: string
  workflowId: string
  workspaceId: string
  identifier: string
  url: string
  title: string
  description: string
  isActive: boolean
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
  customizations: GetWorkflowChatDeploymentResponseRef0
  outputConfigs: Array<GetWorkflowChatDeploymentResponseRef1>
  includeThinking: boolean
  includeToolCalls: boolean
  createdAt: string
  updatedAt: string
}

export type GetWorkflowChatDeploymentResponse = {
  data: GetWorkflowChatDeploymentResponseRef2
}

/** `GET /api/v2/workflows/[workflowId]/deployment` */
export type GetWorkflowDeploymentParams = {
  workflowId: string
}

export type GetWorkflowDeploymentQuery = Record<string, never>

type GetWorkflowDeploymentResponseRef0 = {
  deploymentVersionId: string
  version: number
  deployedAt: string
}

type GetWorkflowDeploymentResponseRef1 = {
  id: string
  deploymentVersionId: string
  version: number
  action: 'deploy' | 'activate'
  status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
  isCurrent: boolean
  readiness: GetWorkflowDeploymentResponseRef2
  requestedAt: string
  activatedAt?: string | null
  error?: GetWorkflowDeploymentResponseRef3 | null
}

type GetWorkflowDeploymentResponseRef2 = {
  webhooks: 'pending' | 'ready' | 'not_applicable'
  schedules: 'pending' | 'ready' | 'not_applicable'
  mcp: 'pending' | 'ready' | 'not_applicable'
}

type GetWorkflowDeploymentResponseRef3 = {
  code: string
  message: string
  retryable: boolean
}

type GetWorkflowDeploymentResponseRef4 = {
  blockId: string | null
  provider: string | null
  url: string
}

type GetWorkflowDeploymentResponseRef5 = {
  id: string
  isDeployed: boolean
  deployedAt: string | null
  warnings: Array<string>
  activeDeployment: GetWorkflowDeploymentResponseRef0 | null
  latestDeploymentAttempt: GetWorkflowDeploymentResponseRef1 | null
  needsRedeployment: boolean
  isPublicApi: boolean
  webhooks: Array<GetWorkflowDeploymentResponseRef4>
}

export type GetWorkflowDeploymentResponse = {
  data: GetWorkflowDeploymentResponseRef5
}

/** `GET /api/v2/workflow-mcp-servers/[serverId]` */
export type GetWorkflowMcpServerParams = {
  serverId: string
}

export type GetWorkflowMcpServerQuery = Record<string, never>

type GetWorkflowMcpServerResponseRef0 = {
  id: string
  name: string
  description: string | null
  isPublic: boolean
  mcpServerUrl: string
  createdAt: string
  updatedAt: string
}

export type GetWorkflowMcpServerResponse = {
  data: GetWorkflowMcpServerResponseRef0
}

/** `GET /api/v2/workflows/[workflowId]/outline` */
export type GetWorkflowOutlineParams = {
  workflowId: string
}

export type GetWorkflowOutlineQuery = Record<string, never>

type GetWorkflowOutlineResponseRef0 = {
  type: string
  name: string
  enabled: boolean
  inputs?: Record<string, unknown>
  connections?: Record<string, string | Array<string>>
  nestedNodes?: Record<string, unknown>
  advancedMode?: boolean
  errorEnabled?: boolean
  retry?: {
    enabled: boolean
    maxTries: number
    waitBetweenTriesMs: number
  }
  triggerMode?: boolean
}

type GetWorkflowOutlineResponseRef1 = {
  blocks: { [key: string]: GetWorkflowOutlineResponseRef0 }
}

export type GetWorkflowOutlineResponse = {
  data: GetWorkflowOutlineResponseRef1
}

/** `GET /api/v2/workflows/[workflowId]/runs/[runId]` */
export type GetWorkflowRunParams = {
  workflowId: string
  runId: string
}

export type GetWorkflowRunQuery = {
  includeOutput?: boolean
  selectedOutputs?: string
  includeFileBase64?: boolean
  base64MaxBytes?: number
}

type GetWorkflowRunResponseRef0 = {
  contextId: string
  blockId: string
  blockName: string | null
  kind: 'human' | 'time'
  status: 'paused' | 'queued' | 'resuming' | 'resumed' | 'failed'
  registeredAt: string | null
  resumeAt: string | null
  parallel: {
    parallelId: string
    branchIndex: number
    branchTotal: number | null
  } | null
  loop: {
    loopId: string
    iteration: number
  } | null
  inputFields: Array<GetWorkflowRunResponseRef1> | null
  display: unknown | null
  queuePosition: number | null
}

type GetWorkflowRunResponseRef1 = {
  name: string
  label: string
  type: string
  description?: string
  placeholder?: string
  required: boolean
  options?: Array<unknown>
}

type GetWorkflowRunResponseRef2 = {
  message: string
  code:
    | 'TIMEOUT'
    | 'CANCELLED'
    | 'USAGE_LIMIT_EXCEEDED'
    | 'INVALID_INPUT'
    | 'BLOCK_EXECUTION_FAILED'
    | 'CHILD_WORKFLOW_FAILED'
    | 'EXECUTION_FAILED'
  blockId?: string
  blockName?: string
  blockType?: string
  rerunFromBlockId?: string
}

type GetWorkflowRunResponseRef3 = {
  code: 'organization_search_not_connected'
  message: string
  connectUrl?: string
}

type GetWorkflowRunResponseRef4 = {
  id: string
  name: string
  size: number
  type: string
  downloadPath: string
  base64: string | null
}

type GetWorkflowRunResponseRef5 = {
  allow: Array<string>
  mocks: Array<string>
  mocksFrom?: {
    runId: string
    blocks: Array<string>
  }
}

type GetWorkflowRunResponseRef6 = {
  runId: string
  workflowId: string
  status:
    'pending' | 'running' | 'paused' | 'redacting' | 'completed' | 'failed' | 'cancelled' | 'queued'
  trigger: string | null
  startedAt: string | null
  endedAt: string | null
  durationMs: number | null
  version: number | null
  paused: {
    contextId: string | null
    pausedAt: string
    resumeAt: string | null
    pauseKind: 'time' | 'human' | null
    blockedOnBlockId: string | null
    automaticResumeWaitingReason: string | null
    pausePointCount: number
    resumedCount: number
    runId: string
    points: Array<GetWorkflowRunResponseRef0>
  } | null
  cost: {
    total: number
  } | null
  error: GetWorkflowRunResponseRef2 | null
  notices?: Array<GetWorkflowRunResponseRef3>
  output: unknown | null
  blockOutputs: Record<string, unknown> | null
  files: Array<GetWorkflowRunResponseRef4> | null
  overrides: GetWorkflowRunResponseRef5 | null
}

export type GetWorkflowRunResponse = {
  data: GetWorkflowRunResponseRef6
}

/** `GET /api/v2/workflows/[workflowId]/source` */
export type GetWorkflowSourceParams = {
  workflowId: string
}

export type GetWorkflowSourceQuery = {
  functionCode?: 'inline' | 'files'
}

export type GetWorkflowSourceResponse = {
  data: {
    workflowId: string
    workspaceId: string
    files: Record<string, string>
    lock: {
      version: 1
      blocks: Record<
        string,
        {
          id: string
          parent: string | null
          branches?: Record<string, string>
          items?: Record<
            string,
            Array<{
              name: string
              id: string
            }>
          >
          ident: string
          order: number
          layout?: {
            x: number
            y: number
            w?: number
            h?: number
            height?: number
            horizontalHandles?: boolean
            [key: string]: unknown
          }
          codeFile?: string
          [key: string]: unknown
        }
      >
      variables: Record<string, string>
      [key: string]: unknown
    }
    base: {
      version: 1
      workflowId: string
      workspaceId: string
      fingerprint: string
      catalogHash: string
      [key: string]: unknown
    }
    canonicalHash: string
    sdkMajor: number
    blockTypes: Array<string>
    diagnostics: Array<{
      code:
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_LIMIT_EXCEEDED'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_STALE'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_NAME_TAKEN'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      blockKey?: string
      param?: string
    }>
  }
}

/** `GET /api/v2/workflows/[workflowId]/state` */
export type GetWorkflowStateParams = {
  workflowId: string
}

export type GetWorkflowStateQuery = Record<string, never>

type GetWorkflowStateResponseRef0 = {
  id: string
  type: string
  name: string
  position: {
    x: number
    y: number
  }
  subBlocks: Record<
    string,
    {
      id: string
      type: string
      value: unknown
    }
  >
  outputs: Record<string, unknown>
  enabled: boolean
  horizontalHandles?: boolean
  height?: number
  advancedMode?: boolean
  errorEnabled?: boolean
  retry?: {
    enabled: boolean
    maxTries: number
    waitBetweenTriesMs: number
  }
  triggerMode?: boolean
  data?: {
    parentId?: string
    extent?: 'parent'
    width?: number
    height?: number
    collection?: unknown
    count?: number
    loopType?: 'for' | 'forEach' | 'while' | 'doWhile'
    whileCondition?: string
    doWhileCondition?: string
    parallelType?: 'collection' | 'count'
    batchSize?: number
    type?: string
    canonicalModes?: Record<string, 'basic' | 'advanced'>
  }
  locked?: boolean
}

type GetWorkflowStateResponseRef1 = {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
  type?: string
}

type GetWorkflowStateResponseRef2 = {
  id: string
  nodes: Array<string>
  iterations: number
  loopType: 'for' | 'forEach' | 'while' | 'doWhile'
  forEachItems?: Array<unknown> | Record<string, unknown> | string
  whileCondition?: string
  doWhileCondition?: string
  enabled?: boolean
  locked?: boolean
}

type GetWorkflowStateResponseRef3 = {
  id: string
  nodes: Array<string>
  distribution?: Array<unknown> | Record<string, unknown> | string
  count?: number
  parallelType?: 'count' | 'collection'
  batchSize?: number
  enabled?: boolean
  locked?: boolean
}

type GetWorkflowStateResponseRef4 = {
  id: string
  name: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'plain'
  value: unknown
}

type GetWorkflowStateResponseRef5 = {
  blocks: { [key: string]: GetWorkflowStateResponseRef0 }
  edges: Array<GetWorkflowStateResponseRef1>
  loops: { [key: string]: GetWorkflowStateResponseRef2 }
  parallels: { [key: string]: GetWorkflowStateResponseRef3 }
  variables: { [key: string]: GetWorkflowStateResponseRef4 }
}

export type GetWorkflowStateResponse = {
  data: GetWorkflowStateResponseRef5
}

/** `GET /api/v2/workflows/[workflowId]/versions/[version]` */
export type GetWorkflowVersionParams = {
  version: number
  workflowId: string
}

export type GetWorkflowVersionQuery = Record<string, never>

type GetWorkflowVersionResponseRef0 = Record<string, unknown>

type GetWorkflowVersionResponseRef1 = {
  id: string
  version: number
  name: string | null
  description: string | null
  isActive: boolean
  createdAt: string
  state: GetWorkflowVersionResponseRef0
}

export type GetWorkflowVersionResponse = {
  data: GetWorkflowVersionResponseRef1
}

/** `GET /api/v2/workspaces/[workspaceId]` */
export type GetWorkspaceParams = {
  workspaceId: string
}

export type GetWorkspaceQuery = Record<string, never>

type GetWorkspaceResponseRef0 = {
  id: string
  name: string
  color: string
  logoUrl: string | null
  memberCount: number
  createdAt: string
  updatedAt: string
}

export type GetWorkspaceResponse = {
  data: GetWorkspaceResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/usage-limit` */
export type GetWorkspaceBudgetParams = {
  workspaceId: string
}

export type GetWorkspaceBudgetQuery = Record<string, never>

type GetWorkspaceBudgetResponseRef0 = {
  creditLimit: number | null
  creditsUsed: number
  exhausted: boolean
  period: {
    start: string
    end: string
  }
  pendingRequestId: string | null
}

export type GetWorkspaceBudgetResponse = {
  data: GetWorkspaceBudgetResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/fork/availability` */
export type GetWorkspaceForkAvailabilityParams = {
  workspaceId: string
}

export type GetWorkspaceForkAvailabilityQuery = Record<string, never>

type GetWorkspaceForkAvailabilityResponseRef0 = {
  available: boolean
}

export type GetWorkspaceForkAvailabilityResponse = {
  data: GetWorkspaceForkAvailabilityResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/fork/lineage` */
export type GetWorkspaceForkLineageParams = {
  workspaceId: string
}

export type GetWorkspaceForkLineageQuery = Record<string, never>

type GetWorkspaceForkLineageResponseRef0 = {
  current: {
    id: string
    name: string
    organizationId: string | null
  }
  parent: {
    id: string
    name: string
    organizationId: string | null
  } | null
}

export type GetWorkspaceForkLineageResponse = {
  data: GetWorkspaceForkLineageResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/fork/mappings` */
export type GetWorkspaceForkMappingsParams = {
  workspaceId: string
}

export type GetWorkspaceForkMappingsQuery = {
  otherWorkspaceId: string
  direction: 'push' | 'pull'
  limit?: number
  cursor?: string
  sortBy?: 'id'
  sortOrder?: 'asc'
}

type GetWorkspaceForkMappingsResponseRef0 = {
  resourceType:
    | 'oauth_credential'
    | 'service_account_credential'
    | 'env_var'
    | 'table'
    | 'knowledge_base'
    | 'file'
    | 'file_folder'
    | 'mcp_server'
    | 'custom_block'
    | 'custom_tool'
    | 'skill'
    | 'sandbox'
  sourceId: string
  targetId: string | null
  id: string
}

export type GetWorkspaceForkMappingsResponse = {
  data: Array<GetWorkspaceForkMappingsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/operations/[operationId]` */
export type GetWorkspaceOperationParams = {
  workspaceId: string
  operationId: string
}

export type GetWorkspaceOperationQuery = Record<string, never>

type GetWorkspaceOperationResponseRef0 = {
  operationId: string
  requestId: string
  workspaceId: string
  kind: 'workflow_import' | 'workspace_fork' | 'workspace_push' | 'workspace_pull'
  applied: true
  status:
    'processing' | 'completed' | 'completed_with_warnings' | 'requires_configuration' | 'failed'
  resourceIds: Array<string>
  issues: Array<{
    code: string
    message: string
    workflowId?: string
    blockId?: string
    subBlockKey?: string
  }>
  idMap?: Record<string, string>
  deploymentOperationIds?: Array<string>
  deployments?: Array<{
    operationId: string
    workflowId: string
    version: number
    status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
    ready: boolean
    pendingComponents: Array<string>
  }>
  triggerUrlChanges?: Array<{
    workflowName: string
    path: string
  }>
  backgroundWorkId?: string
  copyProgress?: {
    status: 'pending' | 'completed' | 'failed'
    copied: number
    failed: number
  }
}

export type GetWorkspaceOperationResponse = {
  data: GetWorkspaceOperationResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/permission-config` */
export type GetWorkspacePermissionConfigParams = {
  workspaceId: string
}

export type GetWorkspacePermissionConfigQuery = Record<string, never>

type GetWorkspacePermissionConfigResponseRef0 = {
  permissionGroupId: string | null
  groupName: string | null
  config: {
    allowedIntegrations: Array<string> | null
    allowedModelProviders: Array<string> | null
    deniedModels: Array<string>
    deniedTools: Array<string>
    hideTraceSpans: boolean
    hideKnowledgeBaseTab: boolean
    hideTablesTab: boolean
    hideCopilot: boolean
    hideIntegrationsTab: boolean
    hideSecretsTab: boolean
    hideApiKeysTab: boolean
    hideInboxTab: boolean
    hideFilesTab: boolean
    disableMcpTools: boolean
    disableCustomTools: boolean
    disableSkills: boolean
    disableInvitations: boolean
    disablePublicApi: boolean
    disablePublicFileSharing: boolean
    allowedFileShareAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi: boolean
    hideDeployMcp: boolean
    hideDeployChatbot: boolean
    allowedChatDeployAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys: boolean
    disableLogExport: boolean
    hideCostInfo: boolean
    disableKnowledgeBaseCreation: boolean
    disableKnowledgeBaseFileUpload: boolean
    allowedKnowledgeConnectors: Array<string> | null
    disableTableCreation: boolean
    disableTableExport: boolean
    disableBulkFileDownload: boolean
    disablePersonalCredentials: boolean
    disableWorkspaceCreation: boolean
    hideOrgMemberDirectory: boolean
    disableCliAccess: boolean
    disableWebhookTriggers: boolean
    disableToolAutoApproval: boolean
    hideSandboxesTab: boolean
    disableOAuthAppAccess: boolean
    disableKnowledgeBaseExport: boolean
    deniedPartialAccessProjectIssues: Array<string>
    defaultAgentModel: string | null
    deniedAccessRequests: Array<string>
    disableComputerUse: boolean
    allowedOAuthApps: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors: Array<'cohere' | 'falai'>
    invitationApproval: 'none' | 'required'
    disableBrowserTelemetry: boolean
    allowSearchApi: boolean
    disableBrowserSavedLogins: boolean
  } | null
  entitled: boolean
  organizationId: string | null
  isOrgAdmin: boolean
  managesPersonalApiKeys?: boolean
  invitationApproval?: 'none' | 'required' | 'unavailable'
}

export type GetWorkspacePermissionConfigResponse = {
  data: GetWorkspacePermissionConfigResponseRef0
}

/** `GET /api/v2/workspaces/[workspaceId]/source` */
export type GetWorkspaceSourceParams = {
  workspaceId: string
}

export type GetWorkspaceSourceQuery = {
  kinds?: string
}

export type GetWorkspaceSourceResponse = {
  data: {
    workspaceId: string
    kinds: Array<
      | 'secret'
      | 'credential'
      | 'custom-tool'
      | 'skill'
      | 'mcp-server'
      | 'table'
      | 'knowledge-base'
      | 'file'
      | 'workflow'
      | 'deployment'
    >
    files: Record<string, string>
    blobs: Array<{
      path: string
      sha256?: string
      size: number
      id: string
      href: string
      rev?: string
    }>
    base: {
      version: 1
      workspaceId: string
      resources: Record<
        string,
        {
          id: string
          fingerprint?: string
          columns?: Record<
            string,
            {
              id: string
              options?: Record<string, string>
            }
          >
          blobs?: Record<
            string,
            {
              id: string
              rev: string
              sha256: string
            }
          >
          rows?: {
            fingerprint: string
            version: number
            [key: string]: unknown
          }
          [key: string]: unknown
        }
      >
      [key: string]: unknown
    }
    skipped: Array<{
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      reason: string
    }>
    diagnostics: Array<{
      code:
        | 'E_DECL_SYNTAX'
        | 'E_DECL_HEADER'
        | 'E_DECL_IMPORT'
        | 'E_DECL_EXPORT'
        | 'E_DECL_UNSUPPORTED'
        | 'E_DECL_DUPLICATE_KEY'
        | 'E_DECL_SHAPE'
        | 'E_DECL_UNKNOWN_FIELD'
        | 'E_DECL_UNKNOWN_FILE'
        | 'W_PATH_NOT_SENT'
        | 'E_BLOB_MANIFEST'
        | 'E_BLOB_MISSING'
        | 'E_KEY_INVALID'
        | 'W_DECL_SUSPICIOUS_CHARACTER'
        | 'E_BASE_JSON'
        | 'E_BASE_VERSION'
        | 'E_BASE_SHAPE'
        | 'E_BASE_UNKNOWN_FIELD'
        | 'E_SECRET_NAME'
        | 'E_SECRET_MISSING'
        | 'W_SECRET_MISSING'
        | 'E_CREDENTIAL_MISSING'
        | 'E_CREDENTIAL_AMBIGUOUS'
        | 'W_CREDENTIAL_MISSING'
        | 'W_CREDENTIAL_AMBIGUOUS'
        | 'E_TABLE_COLUMN_NAME'
        | 'E_TABLE_DUPLICATE_COLUMN'
        | 'E_TABLE_TOO_MANY_COLUMNS'
        | 'E_TABLE_OPTIONS'
        | 'E_TABLE_TYPE_CONVERSION'
        | 'E_TABLE_FOLDER'
        | 'E_TABLE_ROWS'
        | 'I_TABLE_SEED_SKIPPED'
        | 'I_TABLE_ROWS_UNKEYED'
        | 'W_LIKELY_RENAME'
        | 'E_TOOL_SCHEMA'
        | 'E_TOOL_CODE'
        | 'E_TOOL_STORED_MISSING'
        | 'W_TOOL_LITERAL_SECRET'
        | 'E_SKILL_FRONTMATTER'
        | 'E_MCP_LITERAL_SECRET'
        | 'E_MCP_STORED_MISSING'
        | 'E_MCP_TOOL_UNKNOWN'
        | 'W_MCP_REPLACE'
        | 'W_MCP_TOOLS_UNCHECKED'
        | 'E_FILE_PATH'
        | 'E_FILE_PATH_COLLISION'
        | 'E_FILE_NAME'
        | 'E_FILE_TOO_LARGE'
        | 'E_FILE_CONTENT'
        | 'E_KB_EMBEDDING_IMMUTABLE'
        | 'E_KB_EMBEDDING_MODEL'
        | 'E_KB_DOC_AMBIGUOUS'
        | 'E_KB_DOC_NAME'
        | 'E_KB_DOC_EMPTY'
        | 'E_KB_CHUNKING'
        | 'E_KB_FOLDER'
        | 'W_KB_DOC_UNCHECKED'
        | 'W_KB_DOC_FAILED'
        | 'I_KB_REEMBED'
        | 'I_KB_CHUNKING'
        | 'I_KB_PROCESSING'
        | 'I_KB_DOCS_UNHASHED'
        | 'I_KB_UNMANAGED_DOCS'
        | 'I_KB_REPLACE_UNFINISHED'
        | 'E_DEPLOY_WORKFLOW'
        | 'E_DEPLOY_SECRET'
        | 'E_DEPLOY_CHAT_OUTPUT'
        | 'E_DEPLOY_CHAT_IDENTIFIER'
        | 'E_DEPLOY_PINNED_CHAT'
        | 'W_DEPLOYED_DRAFT_CHANGED'
        | 'W_DEPLOY_DRAFT_NOT_SOURCE'
        | 'E_DEPLOY_DRAFT_NOT_SOURCE_CHAT'
        | 'I_DEPLOY_DRAFT_NOT_LIVE'
        | 'E_APPLY_NO_BASE'
        | 'E_APPLY_FORBIDDEN'
        | 'E_APPLY_DELETE_NOT_ALLOWED'
        | 'E_APPLY_LOCKED'
        | 'E_APPLY_REFUSED'
        | 'E_APPLY_FAILED'
        | 'E_PLAN_TOO_LARGE'
        | 'E_PLAN_REF_DELETED'
        | 'E_PLAN_REF_HELD'
        | 'W_RESOURCE_IN_USE'
        | 'W_TABLE_COLUMN_RENAMED_IN_USE'
        | 'E_WORKFLOW_FILES_MISSING'
        | 'E_WORKFLOW_FOLDER_COPIED'
        | 'E_WORKFLOW_RENAMED_IN_USE'
        | 'W_UNDECLARED'
        | 'W_BASE_OTHER_WORKSPACE'
        | 'W_PROMOTE_TARGET_DELETED'
        | 'W_PROMOTE_DELETES_TARGET_ONLY'
        | 'W_SERVER_CHANGED'
        | 'W_SERVER_DELETED'
        | 'W_SERVER_MOVED'
        | 'I_KEY_REBOUND'
        | 'E_KEY_RENAMED'
        | 'E_APPLY_STALE'
        | 'E_LIMIT_EXCEEDED'
        | 'E_NAME_TAKEN'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      file?: string
      line?: number
      column?: number
      endLine?: number
      endColumn?: number
      frame?: string
      path?: string
      kind?: string
      key?: string
      blockKey?: string
      param?: string
    }>
  }
}

/** `POST /api/v2/skills/[skillId]/editors` */
export type GrantSkillEditorParams = {
  skillId: string
}

export type GrantSkillEditorQuery = Record<string, never>

export type GrantSkillEditorBody = {
  workspaceId: string
  email: string
}

type GrantSkillEditorResponseRef0 = {
  email: string
  name: string | null
  image: string | null
  isWorkspaceAdmin: boolean
}

export type GrantSkillEditorResponse = {
  data: GrantSkillEditorResponseRef0
}

/** `POST /api/v2/workflows/import` */
export type ImportWorkflowQuery = Record<string, never>

type ImportWorkflowBodyRef0 = string

export type ImportWorkflowBody = {
  workspaceId: string
  workflow: string | Record<string, unknown>
  folderPath?: ImportWorkflowBodyRef0
  name?: string
  description?: string
  mappings?: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
      | 'workflow'
    sourceId: string
    targetId: string | null
  }>
  bindings?: Array<{
    blockId: string
    subBlockKey: string
    valuePath?: Array<string | number>
    positions?: Array<number>
    encoding?: 'scalar' | 'array' | 'csv' | 'files' | 'environment'
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
      | 'workflow'
    targetId: string | null
  }>
  dependentValues?: Array<{
    blockId: string
    subBlockKey: string
    value: string
  }>
  requestId?: string
  previewFingerprint?: string
}

type ImportWorkflowResponseRef0 = {
  id: string
  type: string
  name: string
}

type ImportWorkflowResponseRef1 = {
  id: string
  name: string
  description: string | null
  workspaceId: string
  folderPath: string
  createdAt: string
  updatedAt: string
  blocks?: Array<ImportWorkflowResponseRef0>
  warnings: Array<string>
  operationId?: string
  requestId?: string
  kind?: 'workflow_import' | 'workspace_fork' | 'workspace_push' | 'workspace_pull'
  applied?: true
  status?:
    'processing' | 'completed' | 'completed_with_warnings' | 'requires_configuration' | 'failed'
  resourceIds?: Array<string>
  issues?: Array<{
    code: string
    message: string
    workflowId?: string
    blockId?: string
    subBlockKey?: string
  }>
  idMap?: Record<string, string>
  deploymentOperationIds?: Array<string>
  deployments?: Array<{
    operationId: string
    workflowId: string
    version: number
    status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
    ready: boolean
    pendingComponents: Array<string>
  }>
  triggerUrlChanges?: Array<{
    workflowName: string
    path: string
  }>
  backgroundWorkId?: string
  copyProgress?: {
    status: 'pending' | 'completed' | 'failed'
    copied: number
    failed: number
  }
}

export type ImportWorkflowResponse = {
  data: ImportWorkflowResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/inspect` */
export type InspectCustomSearchSourceParams = {
  organizationId: string
}

export type InspectCustomSearchSourceQuery = Record<string, never>

export type InspectCustomSearchSourceBody = {
  url: string
}

export type InspectCustomSearchSourceResponse = {
  data: {
    url: string
    authorizationServer: string
    requiresClient: boolean
    redirectUrl: string
  }
}

/** `GET /api/v2/organizations/[organizationId]/access-grants` */
export type ListAccessGrantsParams = {
  organizationId: string
}

export type ListAccessGrantsQuery = {
  personalUserId?: string
}

type ListAccessGrantsResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
}

export type ListAccessGrantsResponse = {
  data: Array<ListAccessGrantsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/access-grants/holders` */
export type ListAccessItemHoldersParams = {
  organizationId: string
}

export type ListAccessItemHoldersQuery = {
  item: string
  workspaceId?: string
  memberLimit?: number
}

type ListAccessItemHoldersResponseRef0 = {
  item: string
  groups: Array<{
    permissionGroupId: string
    groupName: string
    state: 'allowed' | 'requestable' | 'unavailable'
    isDefaultGroup: boolean
  }>
  grants: Array<{
    grantId: string
    grantName: string
    reason: string
    endsAt: string | null
    appliesEverywhere: boolean
    workspaceIds: Array<string>
    includedForKey: string | null
    members: Array<{
      userId: string
      name: string | null
      email: string
      endsAt: string | null
    }>
    memberCount: number
    directoryGroup: {
      scimGroupId: string
      displayName: string
      memberCount: number
    } | null
  }>
  personalGrantsTruncated: boolean
}

export type ListAccessItemHoldersResponse = {
  data: ListAccessItemHoldersResponseRef0
}

/** `GET /api/v2/audit-logs` */
export type ListAuditLogsQuery = {
  action?: string
  resourceType?: string
  resourceId?: string
  workspaceId?: string
  startDate?: string
  endDate?: string
  includeDeparted?: boolean
  limit?: number
  cursor?: string
  organizationId?: string
  actorEmail?: string
}

type ListAuditLogsResponseRef0 = {
  id: string
  workspaceId: string | null
  actorId: string | null
  actorName: string | null
  actorEmail: string | null
  action: string
  outcome: 'success' | 'failure' | 'denied'
  resourceType: string
  resourceId: string | null
  resourceName: string | null
  description: string | null
  metadata: unknown
  ipAddress: string | null
  userAgent: string | null
  surface: string | null
  createdAt: string
}

export type ListAuditLogsResponse = {
  data: Array<ListAuditLogsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/billing/logs` */
export type ListBillingLogsQuery = {
  source?:
    | 'workflow'
    | 'wand'
    | 'sim-chat'
    | 'mcp_copilot'
    | 'mothership_block'
    | 'knowledge-base'
    | 'voice-input'
    | 'enrichment'
    | 'voice-output'
    | 'api-tool'
  workspaceId?: string
  period?: '1d' | '7d' | '30d' | 'all' | 'custom'
  startDate?: string
  endDate?: string
  limit?: number
  cursor?: string
}

type ListBillingLogsResponseRef0 = {
  id: string
  createdAt: string
  source:
    | 'workflow'
    | 'wand'
    | 'sim-chat'
    | 'mcp_copilot'
    | 'mothership_block'
    | 'knowledge-base'
    | 'voice-input'
    | 'enrichment'
    | 'voice-output'
    | 'api-tool'
  workspaceId: string | null
  workflow: {
    id: string
    name: string | null
  } | null
  runId: string | null
  creditCost: number
}

export type ListBillingLogsResponse = {
  data: Array<ListBillingLogsResponseRef0>
  nextCursor: string | null
  scope: 'user' | 'workspace'
}

/** `GET /api/v2/blocks` */
export type ListBlocksQuery = {
  workspaceId: string
  search?: string
  category?: 'blocks' | 'tools' | 'triggers'
  capability?: 'trigger'
  source?: 'builtin' | 'custom'
  includeSunset?: boolean
  sortBy?: 'id' | 'name' | 'category'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListBlocksResponseRef0 = {
  id: string
  name: string
  description: string
  longDescription?: string
  category: string
  integrationType?: string
  source: 'builtin' | 'custom'
  authMode?: string
  triggerAllowed: boolean
  triggerCapable: boolean
  triggerIds: Array<string>
  toolIds: Array<string>
  operationIds: Array<string>
  preview: boolean
  sunset?: {
    status: 'legacy' | 'deprecated'
    replacedBy?: string
  }
  docsLink?: string
  tags: Array<string>
}

export type ListBlocksResponse = {
  data: Array<ListBlocksResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/chat-deployments` */
export type ListChatDeploymentsQuery = {
  workspaceId: string
  workflowId?: string
  isActive?: boolean
  sortBy?: 'identifier' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListChatDeploymentsResponseRef0 = {
  id: string
  workflowId: string
  workspaceId: string
  identifier: string
  url: string
  title: string
  description: string
  isActive: boolean
  authType: 'public' | 'password' | 'email' | 'sso'
  outputConfigs: Array<ListChatDeploymentsResponseRef1>
  includeThinking: boolean
  includeToolCalls: boolean
  createdAt: string
  updatedAt: string
}

type ListChatDeploymentsResponseRef1 = {
  workflowId?: string
  blockId: string
  path: string
}

export type ListChatDeploymentsResponse = {
  data: Array<ListChatDeploymentsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/connector-types` */
export type ListConnectorTypesQuery = {
  workspaceId: string
  search?: string
  detail?: 'summary' | 'full'
  limit?: number
  cursor?: string
}

type ListConnectorTypesResponseRef0 = {
  connectorType: string
  name: string
  description: string
  version: string
  auth:
    | {
        mode: 'oauth'
        provider: string
        requiredScopes?: Array<string>
      }
    | {
        mode: 'apiKey'
        label?: string
        placeholder?: string
        optional: boolean
        savedCredential?: {
          provider: string
          label: string
        }
      }
  configFields: Array<ListConnectorTypesResponseRef1>
  supportsIncrementalSync: boolean
  tagDefinitions: Array<{
    id: string
    displayName: string
    fieldType: 'text' | 'number' | 'date' | 'boolean'
  }>
}

type ListConnectorTypesResponseRef1 = {
  id: string
  title: string
  type: 'short-input' | 'dropdown' | 'selector'
  placeholder?: string
  required?: boolean
  description?: string
  options?: Array<{
    id: string
    label: string
  }>
  selectorKey?: string
  mimeType?: string
  dependsOn?:
    | Array<string>
    | {
        all?: Array<string>
        any?: Array<string>
      }
  mode?: 'basic' | 'advanced'
  canonicalParamId?: string
  multi?: boolean
  apiKeyOnly?: boolean
}

type ListConnectorTypesResponseRef2 = {
  connectorType: string
  name: string
  description: string
  auth: {
    mode: 'oauth' | 'apiKey'
  }
}

export type ListConnectorTypesResponse = {
  data: Array<ListConnectorTypesResponseRef0 | ListConnectorTypesResponseRef2>
  nextCursor: string | null
}

/** `GET /api/v2/credentials/[credentialId]/members` */
export type ListCredentialMembersParams = {
  credentialId: string
}

export type ListCredentialMembersQuery = {
  workspaceId: string
  limit?: number
  cursor?: string
  sortBy?: 'email' | 'name'
  sortOrder?: 'asc' | 'desc'
}

export type ListCredentialMembersResponse = {
  data: Array<{
    id: string
    userId: string
    role: 'admin' | 'member'
    status: 'active' | 'pending' | 'revoked'
    joinedAt: string | null
    userName: string | null
    userEmail: string | null
    userImage: string | null
    roleSource: 'explicit' | 'workspace-admin'
  }>
  nextCursor: string | null
}

/** `GET /api/v2/credentials/providers` */
export type ListCredentialProvidersQuery = {
  workspaceId: string
  search?: string
}

type ListCredentialProvidersResponseRef0 =
  | {
      type: 'oauth'
      serviceId: string
      name: string
      description: string
      providerFamily: string
      available: boolean
      supportsReconnect: boolean
      authorizationOptions: Array<{
        providerId: string
        label: string
      }>
      fields: Array<{
        id: string
        label: string
        placeholder: string
        required: boolean
        secret: boolean
        multiline: boolean
        requiredForAuthMethods?: Array<string>
        options?: Array<{
          value: string
          label: string
        }>
        defaultValue?: string
        hint?: string
      }>
    }
  | {
      type: 'service_account'
      serviceId: string
      name: string
      description: string
      providerFamily: string
      available: boolean
      providerId: string
      docsUrl: string
      helpText?: string
      requiresClientGeneratedCredentialId: boolean
      fields: Array<{
        id: string
        label: string
        placeholder: string
        required: boolean
        secret: boolean
        multiline: boolean
        requiredForAuthMethods?: Array<string>
        options?: Array<{
          value: string
          label: string
        }>
        defaultValue?: string
        hint?: string
      }>
      keyless?: {
        authType: string
        requiredConfigFields: Array<string>
        optionalConfigFields: Array<string>
      }
    }

export type ListCredentialProvidersResponse = {
  data: Array<ListCredentialProvidersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/credentials` */
export type ListCredentialsQuery = {
  workspaceId: string
  type?: 'oauth' | 'service_account'
  providerId?: string
  search?: string
  sortBy?: 'displayName' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListCredentialsResponseRef0 = {
  id: string
  type: 'oauth' | 'service_account'
  displayName: string
  description: string | null
  providerId: string | null
  accountId: string | null
  hasServiceAccountKey: boolean
  expiresAt?: string
  needsReconnect?: boolean
  missingScopes?: Array<string>
  role: 'admin' | 'member'
  createdAt: string
  updatedAt: string
}

export type ListCredentialsResponse = {
  data: Array<ListCredentialsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/search/custom-sources` */
export type ListCustomSearchSourcesParams = {
  organizationId: string
}

export type ListCustomSearchSourcesQuery = Record<string, never>

export type ListCustomSearchSourcesResponse = {
  data: Array<{
    id: string
    name: string
    status: 'setup' | 'on' | 'off'
    account: {
      displayName: string
      status: 'active' | 'needs_reauth'
    } | null
    webUrl: string
  }>
  nextCursor: string | null
}

/** `GET /api/v2/custom-tools` */
export type ListCustomToolsQuery = {
  workspaceId: string
  search?: string
  sortBy?: 'title' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListCustomToolsResponseRef0 = {
  id: string
  title: string
  schema: {
    type: 'function'
    function: {
      name: string
      description?: string
      parameters: {
        type: string
        properties: Record<string, unknown>
        required?: Array<string>
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  code: string
  createdAt: string
  updatedAt: string
}

export type ListCustomToolsResponse = {
  data: Array<ListCustomToolsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/files/folders` */
type ListFileFoldersQueryRef0 = string

export type ListFileFoldersQuery = {
  workspaceId: string
  parentPath?: ListFileFoldersQueryRef0
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  scope?: 'active' | 'archived'
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
  depth?: number
}

type ListFileFoldersResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type ListFileFoldersResponse = {
  data: Array<ListFileFoldersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/files` */
type ListFilesQueryRef0 = string

export type ListFilesQuery = {
  workspaceId: string
  folderPath?: ListFilesQueryRef0
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
  scope?: 'active' | 'archived'
  search?: string
  sortBy?: 'name' | 'size' | 'uploadedAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListFilesResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

export type ListFilesResponse = {
  data: Array<ListFilesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/files/[fileId]/versions` */
export type ListFileVersionsParams = {
  fileId: string
}

export type ListFileVersionsQuery = {
  workspaceId: string
  sortBy?: 'version'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListFileVersionsResponseRef0 = {
  fileId: string
  version: number
  isCurrent: boolean
  size: number
  contentType: string
  source: 'upload' | 'user' | 'api' | 'copilot' | 'workflow' | 'collab' | 'revert' | 'unknown'
  authors: Array<{
    id: string
    email: string | null
  }>
  restoredFromVersion: number | null
  createdAt: string
  updatedAt: string
  supersededAt: string | null
}

export type ListFileVersionsResponse = {
  data: Array<ListFileVersionsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge` */
type ListKnowledgeBasesQueryRef0 = string

export type ListKnowledgeBasesQuery = {
  workspaceId: string
  scope?: 'active' | 'archived'
  folderPath?: ListKnowledgeBasesQueryRef0
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListKnowledgeBasesResponseRef0 = {
  id: string
  name: string
  description: string | null
  tokenCount: number
  embeddingModel: string
  embeddingDimension: number
  chunkingConfig: ListKnowledgeBasesResponseRef1
  docCount?: number
  connectorTypes?: Array<string>
  createdAt: string
  updatedAt: string
  webUrl: string
  ownerEmail: string
  folderPath: string
  deletedAt: string | null
}

type ListKnowledgeBasesResponseRef1 = {
  maxSize: number
  minSize: number
  overlap: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
  [key: string]: unknown
}

export type ListKnowledgeBasesResponse = {
  data: Array<ListKnowledgeBasesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks` */
export type ListKnowledgeChunksParams = {
  documentId: string
  knowledgeBaseId: string
}

export type ListKnowledgeChunksQuery = {
  workspaceId: string
  search?: string
  enabled?: 'true' | 'false' | 'all'
  sortBy?: 'chunkIndex' | 'tokenCount' | 'enabled'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListKnowledgeChunksResponseRef0 = {
  id: string
  chunkIndex: number
  content: string
  contentLength: number
  tokenCount: number
  enabled: boolean
  startOffset: number
  endOffset: number
  tag1: string | null
  tag2: string | null
  tag3: string | null
  tag4: string | null
  tag5: string | null
  tag6: string | null
  tag7: string | null
  createdAt: string
  updatedAt: string
}

export type ListKnowledgeChunksResponse = {
  data: Array<ListKnowledgeChunksResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/documents` */
export type ListKnowledgeConnectorDocumentsParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type ListKnowledgeConnectorDocumentsQuery = {
  workspaceId: string
  includeExcluded?: boolean
  limit?: number
  cursor?: string
}

type ListKnowledgeConnectorDocumentsResponseRef0 = {
  id: string
  filename: string
  externalId: string | null
  sourceUrl: string | null
  enabled: boolean
  userExcluded: boolean
  createdAt: string
  processingStatus: string
}

export type ListKnowledgeConnectorDocumentsResponse = {
  data: Array<ListKnowledgeConnectorDocumentsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/connectors` */
export type ListKnowledgeConnectorsParams = {
  knowledgeBaseId: string
}

export type ListKnowledgeConnectorsQuery = {
  workspaceId: string
  state?: 'live' | 'restorable'
  sortBy?: 'connectorType' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListKnowledgeConnectorsResponseRef0 = {
  id: string
  knowledgeBaseId: string
  connectorType: string
  credentialId: string | null
  sourceConfig: Record<string, unknown>
  syncMode: string
  syncIntervalMinutes: number
  status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
  lastSyncAt: string | null
  lastSyncError: string | null
  lastSyncDocCount: number | null
  nextSyncAt: string | null
  consecutiveFailures: number
  restorableUntil: string | null
  createdAt: string
  updatedAt: string
}

export type ListKnowledgeConnectorsResponse = {
  data: Array<ListKnowledgeConnectorsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/documents` */
export type ListKnowledgeDocumentsParams = {
  knowledgeBaseId: string
}

export type ListKnowledgeDocumentsQuery = {
  workspaceId: string
  limit?: number
  search?: string
  enabledFilter?: 'all' | 'enabled' | 'disabled'
  sortBy?:
    | 'filename'
    | 'fileSize'
    | 'tokenCount'
    | 'chunkCount'
    | 'uploadedAt'
    | 'processingStatus'
    | 'enabled'
  sortOrder?: 'asc' | 'desc'
  cursor?: string
  tagFilters?: string
}

type ListKnowledgeDocumentsResponseRef0 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
  tags: Record<string, string | number | boolean | null>
}

export type ListKnowledgeDocumentsResponse = {
  data: Array<ListKnowledgeDocumentsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/folders` */
type ListKnowledgeFoldersQueryRef0 = string

export type ListKnowledgeFoldersQuery = {
  workspaceId: string
  parentPath?: ListKnowledgeFoldersQueryRef0
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
}

type ListKnowledgeFoldersResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type ListKnowledgeFoldersResponse = {
  data: Array<ListKnowledgeFoldersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/tags` */
export type ListKnowledgeTagsParams = {
  knowledgeBaseId: string
}

export type ListKnowledgeTagsQuery = {
  workspaceId: string
}

type ListKnowledgeTagsResponseRef0 = {
  id: string
  displayName: string
  tagSlot: string
  fieldType: string
}

export type ListKnowledgeTagsResponse = {
  data: Array<ListKnowledgeTagsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/knowledge/[knowledgeBaseId]/tags/usage` */
export type ListKnowledgeTagUsageParams = {
  knowledgeBaseId: string
}

export type ListKnowledgeTagUsageQuery = {
  workspaceId: string
}

type ListKnowledgeTagUsageResponseRef0 = {
  id: string
  tagSlot: string
  displayName: string
  fieldType: string
  documentCount: number
  chunkCount: number
}

export type ListKnowledgeTagUsageResponse = {
  data: Array<ListKnowledgeTagUsageResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/logs` */
export type ListLogsQuery = {
  workspaceId: string
  workflowIds?: string
  triggers?: string
  level?: 'info' | 'error'
  startDate?: string
  endDate?: string
  minDurationMs?: number
  maxDurationMs?: number
  minCost?: number
  maxCost?: number
  model?: string
  details?: 'basic' | 'full'
  includeTraceSpans?: boolean
  includeFinalOutput?: boolean
  limit?: number
  cursor?: string
  includeHandledErrors?: boolean
  status?: string
  workflowName?: string
  includeJobRuns?: boolean
  runId?: string
  sortBy?: 'startedAt' | 'durationMs' | 'cost' | 'status'
  sortOrder?: 'asc' | 'desc'
  folderPaths?: string
}

type ListLogsResponseRef0 = {
  kind: 'workflow' | 'job'
  runId: string
  workflowId: string | null
  deploymentVersionId: string | null
  status: 'pending' | 'running' | 'paused' | 'redacting' | 'completed' | 'failed' | 'cancelled'
  level: string
  trigger: string
  startedAt: string
  endedAt: string | null
  totalDurationMs: number | null
  cost: {
    total: number
  } | null
  files: Array<ListLogsResponseRef1> | null
  hasHandledErrors: boolean
  workflow?: {
    id: string | null
    name: string
    description: string | null
    deleted: boolean
  }
  finalOutput?: unknown
  traceSpans?: Array<ListLogsResponseRef2>
}

type ListLogsResponseRef1 = {
  id: string
  name: string
  size: number
  type: string
  downloadPath: string
}

type ListLogsResponseRef2 = {
  id: string
  name: string
  type: string
  duration?: number
  durationMs?: number
  startTime?: string
  endTime?: string
  status?: string
  errorHandled?: boolean
  errorType?: string
  errorMessage?: string
  blockId?: string
  childDeploymentVersionId?: string
  input?: unknown
  output?: unknown
  tokens?:
    | number
    | {
        total?: number
        input?: number
        output?: number
      }
  cost?: {
    total?: number
    input?: number
    output?: number
    toolCost?: number
  }
  relativeStartMs?: number
  contentWithheld?: true
  toolCalls?: Array<{
    id?: string
    name?: string
    arguments?: unknown
    result?: unknown
    error?: string
    startTime?: string
    endTime?: string
    duration?: number
    [key: string]: unknown
  }>
  children?: Array<ListLogsResponseRef2>
  [key: string]: unknown
}

export type ListLogsResponse = {
  data: Array<ListLogsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/mcp-servers` */
export type ListMcpServersQuery = {
  workspaceId: string
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListMcpServersResponseRef0 = {
  id: string
  name: string
  description?: string
  transport: 'streamable-http'
  authType?: 'none' | 'headers' | 'oauth'
  url?: string
  timeout?: number
  retries?: number
  enabled: boolean
  connectionStatus?: 'connected' | 'disconnected' | 'error'
  lastError?: string | null
  toolCount?: number
  lastToolsRefresh?: string
  lastConnected?: string
  createdAt: string
  updatedAt: string
  oauthClientId?: string
  hasHeaders: boolean
  headerNames: Array<string>
  hasOauthClientSecret: boolean
}

export type ListMcpServersResponse = {
  data: Array<ListMcpServersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/mcp-servers/[mcpServerId]/tools` */
export type ListMcpServerToolsParams = {
  mcpServerId: string
}

export type ListMcpServerToolsQuery = {
  workspaceId: string
  refresh?: boolean
}

type ListMcpServerToolsResponseRef0 = {
  name: string
  description?: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: Array<string>
    [key: string]: unknown
  }
  outputSchema?: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: Array<string>
    [key: string]: unknown
  }
  serverId: string
  serverName: string
}

export type ListMcpServerToolsResponse = {
  data: Array<ListMcpServerToolsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/meetings` */
export type ListMeetingsParams = {
  organizationId: string
}

export type ListMeetingsQuery = {
  view?: 'all' | 'mine' | 'shared'
  sortBy?: 'startedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListMeetingsResponseRef0 = {
  id: string
  title: string
  status: 'recording' | 'paused' | 'processing' | 'ready' | 'failed'
  startedAt: string
  endedAt: string | null
  owner: {
    id: string
    name: string
  }
  gist: string | null
}

export type ListMeetingsResponse = {
  data: Array<ListMeetingsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/access-requests/mine` */
export type ListMyOrganizationAccessRequestsParams = {
  organizationId: string
}

export type ListMyOrganizationAccessRequestsQuery = {
  status?: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  sortBy?: 'createdAt' | 'targetLabel'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListMyOrganizationAccessRequestsResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type ListMyOrganizationAccessRequestsResponse = {
  data: Array<ListMyOrganizationAccessRequestsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/access-requests` */
export type ListMyWorkspaceAccessRequestsParams = {
  workspaceId: string
}

export type ListMyWorkspaceAccessRequestsQuery = {
  status?: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  sortBy?: 'createdAt' | 'targetLabel'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListMyWorkspaceAccessRequestsResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type ListMyWorkspaceAccessRequestsResponse = {
  data: Array<ListMyWorkspaceAccessRequestsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/access-requests` */
export type ListOrganizationAccessRequestsParams = {
  organizationId: string
}

export type ListOrganizationAccessRequestsQuery = {
  status?: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  sortBy?: 'createdAt' | 'targetLabel'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
  search?: string
}

type ListOrganizationAccessRequestsResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type ListOrganizationAccessRequestsResponse = {
  data: Array<ListOrganizationAccessRequestsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/domains` */
export type ListOrganizationDomainsParams = {
  organizationId: string
}

export type ListOrganizationDomainsQuery = {
  limit?: number
  cursor?: string
  sortBy?: 'domain'
  sortOrder?: 'asc' | 'desc'
}

export type ListOrganizationDomainsResponse = {
  data: Array<{
    id: string
    domain: string
    status: 'pending' | 'verified'
    verifiedAt: string | null
    challengeHost: string
    txtRecordValue: string | null
  }>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/invitations` */
export type ListOrganizationInvitationsParams = {
  organizationId: string
}

export type ListOrganizationInvitationsQuery = {
  search?: string
  status?: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired'
  sortBy?: 'email' | 'createdAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListOrganizationInvitationsResponseRef0 = {
  id: string
  organizationId: string
  email: string
  role: 'member' | 'admin'
  seatClass: 'platform' | 'search'
  kind: 'organization' | 'workspace'
  membershipIntent: 'internal' | 'external'
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired'
  createdAt: string
  expiresAt: string
}

export type ListOrganizationInvitationsResponse = {
  data: Array<ListOrganizationInvitationsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/invitations/[invitationId]/workspaces` */
export type ListOrganizationInvitationWorkspacesParams = {
  organizationId: string
  invitationId: string
}

export type ListOrganizationInvitationWorkspacesQuery = {
  search?: string
  sortBy?: 'name' | 'id'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListOrganizationInvitationWorkspacesResponseRef0 = {
  id: string
  name: string
  permission: 'admin' | 'write' | 'read'
  archivedAt: string | null
}

export type ListOrganizationInvitationWorkspacesResponse = {
  data: Array<ListOrganizationInvitationWorkspacesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/members` */
export type ListOrganizationMembersParams = {
  organizationId: string
}

export type ListOrganizationMembersQuery = {
  search?: string
  sortBy?: 'name' | 'email' | 'joinedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListOrganizationMembersResponseRef0 = {
  userId: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'member'
  seatClass: 'platform' | 'search'
  joinedAt: string
}

export type ListOrganizationMembersResponse = {
  data: Array<ListOrganizationMembersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations` */
export type ListOrganizationsQuery = {
  search?: string
  sortBy?: 'name' | 'createdAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListOrganizationsResponseRef0 = {
  id: string
  name: string
  slug: string
  logo: string | null
  role: 'owner' | 'admin' | 'member'
  createdAt: string
}

export type ListOrganizationsResponse = {
  data: Array<ListOrganizationsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/usage/events` */
export type ListOrganizationUsageEventsParams = {
  organizationId: string
}

export type ListOrganizationUsageEventsQuery = {
  preset?: 'current-period' | 'previous-period' | '7d' | '30d' | 'custom'
  startDate?: string
  endDate?: string
  timezone?: string
  source?:
    | 'workflow'
    | 'wand'
    | 'sim-chat'
    | 'mcp_copilot'
    | 'mothership_block'
    | 'knowledge-base'
    | 'voice-input'
    | 'enrichment'
    | 'voice-output'
    | 'api-tool'
  limit?: number
  cursor?: string
  sortBy?: 'createdAt'
  sortOrder?: 'asc' | 'desc'
}

type ListOrganizationUsageEventsResponseRef0 = {
  id: string
  createdAt: string
  source:
    | 'workflow'
    | 'wand'
    | 'sim-chat'
    | 'mcp_copilot'
    | 'mothership_block'
    | 'knowledge-base'
    | 'voice-input'
    | 'enrichment'
    | 'voice-output'
    | 'api-tool'
  description: string
  workflowName: string | null
  credits: number
  hasCost: boolean
}

export type ListOrganizationUsageEventsResponse = {
  data: Array<ListOrganizationUsageEventsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries` */
export type ListOrganizationWebhookDeliveriesParams = {
  organizationId: string
  webhookId: string
}

export type ListOrganizationWebhookDeliveriesQuery = {
  status?: 'pending' | 'succeeded' | 'failed' | 'cancelled'
  sortBy?: 'createdAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListOrganizationWebhookDeliveriesResponseRef0 = {
  id: string
  eventId: string
  eventType:
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  status: 'pending' | 'succeeded' | 'failed' | 'cancelled'
  attempts: number
  nextAttemptAt: string | null
  expiresAt: string
  lastAttemptAt: string | null
  lastResponseStatus: number | null
  lastError: string | null
  completedAt: string | null
  redeliveryOfId: string | null
  createdAt: string
}

export type ListOrganizationWebhookDeliveriesResponse = {
  data: Array<ListOrganizationWebhookDeliveriesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/webhooks` */
export type ListOrganizationWebhooksParams = {
  organizationId: string
}

export type ListOrganizationWebhooksQuery = Record<string, never>

type ListOrganizationWebhooksResponseRef0 = {
  id: string
  url: string
  description: string | null
  eventTypes: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  enabled: boolean
  disabledReason: 'manual' | 'failing' | null
  disabledAt: string | null
  failingSince: string | null
  lastSuccessAt: string | null
  secretRotatedAt: string | null
  previousSecretExpiresAt: string | null
  createdAt: string
  updatedAt: string
}

export type ListOrganizationWebhooksResponse = {
  data: Array<ListOrganizationWebhooksResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/workspaces` */
export type ListOrganizationWorkspacesParams = {
  organizationId: string
}

export type ListOrganizationWorkspacesQuery = {
  search?: string
  sortBy?: 'name' | 'id'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
  kind?: 'team' | 'member' | 'managed'
  status?: 'active' | 'retired'
  memberUserId?: string
}

type ListOrganizationWorkspacesResponseRef0 = {
  id: string
  name: string
  kind: 'team' | 'member' | 'managed'
  retiredAt: string | null
  member: {
    userId: string
    name: string
    email: string
  } | null
}

export type ListOrganizationWorkspacesResponse = {
  data: Array<ListOrganizationWorkspacesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workflows/runs/paused` */
export type ListPausedRunsQuery = {
  workspaceId: string
  includeOutput?: boolean
  limit?: number
  cursor?: string
  sortBy?: 'pausedAt'
  sortOrder?: 'asc' | 'desc'
}

type ListPausedRunsResponseRef0 = {
  runId: string
  workflowId: string
  workflowName: string
  pausedAt: string
  points: Array<ListPausedRunsResponseRef1>
}

type ListPausedRunsResponseRef1 = {
  contextId: string
  blockId: string
  blockName: string | null
  kind: 'human' | 'time'
  status: 'paused' | 'queued' | 'resuming' | 'resumed' | 'failed'
  registeredAt: string | null
  resumeAt: string | null
  parallel: {
    parallelId: string
    branchIndex: number
    branchTotal: number | null
  } | null
  loop: {
    loopId: string
    iteration: number
  } | null
  inputFields: Array<ListPausedRunsResponseRef2> | null
  display: unknown | null
  queuePosition: number | null
}

type ListPausedRunsResponseRef2 = {
  name: string
  label: string
  type: string
  description?: string
  placeholder?: string
  required: boolean
  options?: Array<unknown>
}

export type ListPausedRunsResponse = {
  data: Array<ListPausedRunsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/permission-groups` */
export type ListPermissionGroupsParams = {
  organizationId: string
}

export type ListPermissionGroupsQuery = {
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListPermissionGroupsResponseRef0 = {
  id: string
  organizationId: string
  name: string
  description: string | null
  config: {
    allowedIntegrations: Array<string> | null
    allowedModelProviders: Array<string> | null
    deniedModels: Array<string>
    deniedTools: Array<string>
    hideTraceSpans: boolean
    hideKnowledgeBaseTab: boolean
    hideTablesTab: boolean
    hideCopilot: boolean
    hideIntegrationsTab: boolean
    hideSecretsTab: boolean
    hideApiKeysTab: boolean
    hideInboxTab: boolean
    hideFilesTab: boolean
    disableMcpTools: boolean
    disableCustomTools: boolean
    disableSkills: boolean
    disableInvitations: boolean
    disablePublicApi: boolean
    disablePublicFileSharing: boolean
    allowedFileShareAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi: boolean
    hideDeployMcp: boolean
    hideDeployChatbot: boolean
    allowedChatDeployAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys: boolean
    disableLogExport: boolean
    hideCostInfo: boolean
    disableKnowledgeBaseCreation: boolean
    disableKnowledgeBaseFileUpload: boolean
    allowedKnowledgeConnectors: Array<string> | null
    disableTableCreation: boolean
    disableTableExport: boolean
    disableBulkFileDownload: boolean
    disablePersonalCredentials: boolean
    disableWorkspaceCreation: boolean
    hideOrgMemberDirectory: boolean
    disableCliAccess: boolean
    disableWebhookTriggers: boolean
    disableToolAutoApproval: boolean
    hideSandboxesTab: boolean
    disableOAuthAppAccess: boolean
    disableKnowledgeBaseExport: boolean
    deniedPartialAccessProjectIssues: Array<string>
    defaultAgentModel: string | null
    deniedAccessRequests: Array<string>
    disableComputerUse: boolean
    allowedOAuthApps: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors: Array<'cohere' | 'falai'>
    invitationApproval: 'none' | 'required'
    disableBrowserTelemetry: boolean
    allowSearchApi: boolean
    disableBrowserSavedLogins: boolean
  }
  isDefault: boolean
  workspaceIds: Array<string>
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type ListPermissionGroupsResponse = {
  data: Array<ListPermissionGroupsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/projects/[projectId]/files/folders` */
export type ListProjectFileFoldersParams = {
  projectId: string
}

export type ListProjectFileFoldersQuery = {
  scope?: 'active' | 'archived' | 'all'
}

export type ListProjectFileFoldersResponse = {
  data: Array<{
    id: string
    userId: string
    name: string
    parentId: string | null
    path: string
    sortOrder: number
    deletedAt: string | null
    createdAt: string
    updatedAt: string
    owner: {
      entityType: 'project'
      entityId: string
    }
  }>
  nextCursor: string | null
}

/** `GET /api/v2/projects/[projectId]/files` */
export type ListProjectFilesParams = {
  projectId: string
}

type ListProjectFilesQueryRef0 = string

export type ListProjectFilesQuery = {
  folderPath?: ListProjectFilesQueryRef0
  recursive?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
  scope?: 'active' | 'archived'
  search?: string
  sortBy?: 'name' | 'size' | 'uploadedAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListProjectFilesResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

export type ListProjectFilesResponse = {
  data: Array<ListProjectFilesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/projects/[projectId]/files/[fileId]/versions` */
export type ListProjectFileVersionsParams = {
  projectId: string
  fileId: string
}

export type ListProjectFileVersionsQuery = {
  sortBy?: 'version'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListProjectFileVersionsResponseRef0 = ListProjectFileVersionsResponseRef1

type ListProjectFileVersionsResponseRef1 = {
  fileId: string
  version: number
  isCurrent: boolean
  size: number
  contentType: string
  source: 'upload' | 'user' | 'api' | 'copilot' | 'workflow' | 'collab' | 'revert' | 'unknown'
  authors: Array<{
    id: string
    email: string | null
  }>
  restoredFromVersion: number | null
  createdAt: string
  updatedAt: string
  supersededAt: string | null
}

export type ListProjectFileVersionsResponse = {
  data: Array<ListProjectFileVersionsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/items` */
export type ListRetiredWorkspaceItemsParams = {
  organizationId: string
  workspaceId: string
}

export type ListRetiredWorkspaceItemsQuery = {
  kind: 'workflow' | 'schedule' | 'deployment' | 'knowledge_base' | 'table' | 'file'
  sortBy?: 'name'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListRetiredWorkspaceItemsResponseRef0 =
  | {
      kind: 'workflow'
      id: string
      name: string
      status: 'pending' | 'moved' | 'deleted'
      movedTo: {
        workspaceId: string
        name: string
      } | null
      createdAt: string
      lastUsedAt: string | null
      usage: 'used' | 'never_used' | 'not_tracked'
      deletesAt: string | null
      isDeployed: boolean
      deployedAt: string | null
      runCount: number
    }
  | {
      kind: 'schedule'
      id: string
      name: string
      status: 'pending' | 'moved' | 'deleted'
      movedTo: {
        workspaceId: string
        name: string
      } | null
      createdAt: string
      lastUsedAt: string | null
      usage: 'used' | 'never_used' | 'not_tracked'
      deletesAt: string | null
      workflowId: string
      cronExpression: string | null
      timezone: string
      scheduleStatus: 'active' | 'disabled' | 'completed'
      nextRunAt: string | null
    }
  | {
      kind: 'deployment'
      id: string
      name: string
      status: 'pending' | 'moved' | 'deleted'
      movedTo: {
        workspaceId: string
        name: string
      } | null
      createdAt: string
      lastUsedAt: string | null
      usage: 'used' | 'never_used' | 'not_tracked'
      deletesAt: string | null
      deploymentType: 'api' | 'chat' | 'webhook' | 'mcp_server'
      workflowId: string | null
      identifier: string | null
      isPublic: boolean
      isActive: boolean
    }
  | {
      kind: 'knowledge_base'
      id: string
      name: string
      status: 'pending' | 'moved' | 'deleted'
      movedTo: {
        workspaceId: string
        name: string
      } | null
      createdAt: string
      lastUsedAt: string | null
      usage: 'used' | 'never_used' | 'not_tracked'
      deletesAt: string | null
      documentCount: number
      tokenCount: number
    }
  | {
      kind: 'table'
      id: string
      name: string
      status: 'pending' | 'moved' | 'deleted'
      movedTo: {
        workspaceId: string
        name: string
      } | null
      createdAt: string
      lastUsedAt: string | null
      usage: 'used' | 'never_used' | 'not_tracked'
      deletesAt: string | null
      rowCount: number
      startsWorkflows: boolean
    }
  | {
      kind: 'file'
      id: string
      name: string
      status: 'pending' | 'moved' | 'deleted'
      movedTo: {
        workspaceId: string
        name: string
      } | null
      createdAt: string
      lastUsedAt: string | null
      usage: 'used' | 'never_used' | 'not_tracked'
      deletesAt: string | null
      sizeBytes: number | null
      contentType: string
    }

export type ListRetiredWorkspaceItemsResponse = {
  data: Array<ListRetiredWorkspaceItemsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/sandboxes` */
export type ListSandboxesQuery = {
  workspaceId: string
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListSandboxesResponseRef0 = {
  id: string
  name: string
  language: 'javascript' | 'python'
  dependencies: Array<string>
  cliTools: Array<
    | 'google-cloud-cli@577.0.0-r1'
    | 'aws-cli@2.36.15-r1'
    | 'azure-cli@2.89.0-r1'
    | 'doctl@1.166.0-r1'
    | 'github-cli@2.97.0-r1'
    | 'gitlab-cli@1.111.0-r1'
    | 'kubectl@1.36.3-r1'
    | 'helm@4.2.3-r1'
    | 'kustomize@5.8.1-r1'
    | 'argocd@3.4.6-r1'
    | 'terraform@1.15.8-r1'
    | 'pulumi@3.255.0-r1'
    | 'supabase-cli@2.111.0-r1'
    | 'firebase-cli@15.25.1-r1'
    | 'flyctl@0.4.78-r1'
    | 'railway-cli@5.30.4-r1'
    | 'stripe-cli@1.45.0-r1'
    | 'duckdb@1.5.5-r1'
    | 'rclone@1.75.0-r1'
    | 'restic@0.19.1-r1'
    | 'minio-mc@RELEASE.2025-08-13T08-35-41Z-r1'
    | 'mongosh@2.9.2-r1'
    | 'sops@3.13.3-r1'
    | 'age@1.3.1-r1'
  >
  systemPackages: Array<string>
  buildStatus: 'pending' | 'building' | 'ready' | 'failed' | null
  errorCode: string | null
  errorMessage: string | null
  errorDetail: string | null
  builtAt: string | null
  createdAt: string
  updatedAt: string
}

export type ListSandboxesResponse = {
  data: Array<ListSandboxesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/search/integrations` */
export type ListSearchIntegrationsParams = {
  organizationId: string
}

export type ListSearchIntegrationsQuery = Record<string, never>

export type ListSearchIntegrationsResponse = {
  data: Array<{
    connectorType: string
    enabled: boolean
    accessMode: 'member' | 'service_account' | null
    sourceId: string | null
    available: boolean
    serviceAccountReady: boolean
  }>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/search/sources` */
export type ListSearchSourcesParams = {
  organizationId: string
}

export type ListSearchSourcesQuery = {
  sortBy?: 'connectorType' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

export type ListSearchSourcesResponse = {
  data: Array<{
    id: string
    connectorType: string
    credentialId: string | null
    sourceConfig: Record<string, unknown>
    status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
    createdAt: string
    updatedAt: string
    accessMode: 'admin' | 'members'
    approved: boolean
    permissionConfig: {
      provider: 'gitlab'
      mode: 'administrator' | 'csv'
      revision: number
      userMapping: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
      projectPermissions: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
    } | null
  }>
  nextCursor: string | null
}

/** `GET /api/v2/secrets` */
export type ListSecretsQuery = {
  workspaceId: string
  scope?: 'workspace' | 'personal'
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListSecretsResponseRef0 = {
  name: string
  scope: 'workspace' | 'personal'
  description: string | null
  unredacted: boolean
  role: 'admin' | 'member'
  createdAt: string
  updatedAt: string
  value?: string
}

export type ListSecretsResponse = {
  data: Array<ListSecretsResponseRef0>
  nextCursor: string | null
}

/** `POST /api/v2/selectors/list` */
export type ListSelectorQuery = Record<string, never>

export type ListSelectorBody = {
  workspaceId: string
  selectorKey:
    | 'airtable.bases'
    | 'airtable.tables'
    | 'asana.workspaces'
    | 'attio.lists'
    | 'attio.objects'
    | 'autodesk.folders'
    | 'autodesk.hubs'
    | 'autodesk.issueTypes'
    | 'autodesk.projects'
    | 'bigquery.datasets'
    | 'bigquery.tables'
    | 'bitbucket.workspaces'
    | 'bitbucket.repositories'
    | 'calcom.eventTypes'
    | 'calcom.schedules'
    | 'clickup.workspaces'
    | 'clickup.spaces'
    | 'clickup.folders'
    | 'clickup.lists'
    | 'coda.docs'
    | 'coda.pages'
    | 'coda.tables'
    | 'coda.columns'
    | 'coda.rows'
    | 'coda.formulas'
    | 'coda.controls'
    | 'coda.folders'
    | 'coda.permissions'
    | 'confluence.spaces'
    | 'confluence.spacesById'
    | 'confluence.pages'
    | 'google.tasks.lists'
    | 'gauge.organizations'
    | 'gauge.categories'
    | 'gauge.topics'
    | 'gauge.prompts'
    | 'gauge.tags'
    | 'gauge.answers'
    | 'fivetran.groups'
    | 'fivetran.connections'
    | 'gmail.labels'
    | 'google.calendar'
    | 'google.drive'
    | 'google.sheets'
    | 'harmonic.savedSearches'
    | 'jama.projects'
    | 'jama.itemTypes'
    | 'qualys.jobs'
    | 'foundry.ontologies'
    | 'foundry.objectTypes'
    | 'foundry.actionTypes'
    | 'foundry.queryTypes'
    | 'foundry.linkTypes'
    | 'flow.projects'
    | 'flow.categories'
    | 'flow.branches'
    | 'helpscout.mailboxes'
    | 'helpscout.assignees'
    | 'hubspot.lists'
    | 'hubspot.owners'
    | 'hubspot.pipelines'
    | 'hubspot.pipelineStages'
    | 'hubspot.properties'
    | 'jsm.requestTypes'
    | 'jsm.serviceDesks'
    | 'microsoft.planner.plans'
    | 'notion.databases'
    | 'notion.pages'
    | 'netsuite.recordTypes'
    | 'netsuite.asyncTasks'
    | 'pipedrive.pipelines'
    | 'sharepoint.drives'
    | 'sharepoint.lists'
    | 'trello.boards'
    | 'zoho_desk.organizations'
    | 'zoho_desk.departments'
    | 'zoho_desk.agents'
    | 'zoom.meetings'
    | 'slack.channels'
    | 'snowflake.databases'
    | 'snowflake.schemas'
    | 'snowflake.tables'
    | 'snowflake.warehouses'
    | 'snowflake.roles'
    | 'snowflake.fileFormats'
    | 'snowflake.procedures'
    | 'slack.users'
    | 'outlook.folders'
    | 'outlook.calendars'
    | 'microsoft.teams'
    | 'microsoft.chats'
    | 'microsoft.channels'
    | 'microsoft.onenote.notebooks'
    | 'microsoft.onenote.sections'
    | 'microsoft.onenote.pages'
    | 'microsoft.planner'
    | 'onedrive.files'
    | 'onedrive.folders'
    | 'sharepoint.sites'
    | 'microsoft.excel'
    | 'microsoft.excel.drives'
    | 'microsoft.excel.sheets'
    | 'microsoft.word'
    | 'wealthbox.contacts'
    | 'jira.issues'
    | 'jira.projects'
    | 'jira.projectKeys'
    | 'linear.projects'
    | 'linear.teams'
    | 'monday.boards'
    | 'monday.groups'
    | 'webflow.sites'
    | 'webflow.collections'
    | 'webflow.items'
    | 'planetscale.databases'
    | 'powerbi.workspaces'
    | 'powerbi.datasets'
    | 'powerbi.reports'
    | 'planetscale.branches'
    | 'planetscale.backups'
    | 'planetscale.deployRequests'
    | 'planetscale.savedDatabases'
    | 'planetscale.savedBranches'
    | 'planetscale.savedBackups'
    | 'planetscale.savedDeployRequests'
    | 'cloudwatch.logGroups'
    | 'cloudwatch.logStreams'
    | 'cloudwatch.savedLogGroups'
    | 'cloudwatch.savedLogStreams'
    | 'imap.mailboxes'
    | 'mcp.tools'
    | 'managedAgent.agents'
    | 'managedAgent.environments'
    | 'managedAgent.vaults'
    | 'managedAgent.memoryStores'
    | 'knowledge.documents'
    | 'sim.workflows'
    | 'table.columns'
    | 'table.outputColumns'
    | 'workspace.secretNames'
    | 'workspace.sandboxes'
    | 'providers.ollamaEmbeddingModels'
    | 'providers.openrouterEmbeddingModels'
  context?: Record<string, string>
  search?: string
  cursor?: string
  limit?: number
}

type ListSelectorResponseRef0 = {
  id: string
  label: string
  meta?: Record<string, string | number | boolean | null>
}

export type ListSelectorResponse = {
  data: Array<ListSelectorResponseRef0>
  nextCursor: string | null
  truncated: boolean
}

/** `GET /api/v2/skills/[skillId]/editors` */
export type ListSkillEditorsParams = {
  skillId: string
}

export type ListSkillEditorsQuery = {
  workspaceId: string
  sortBy?: 'email' | 'name'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListSkillEditorsResponseRef0 = {
  email: string
  name: string | null
  image: string | null
  isWorkspaceAdmin: boolean
}

export type ListSkillEditorsResponse = {
  data: Array<ListSkillEditorsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/skills` */
export type ListSkillsQuery = {
  workspaceId: string
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListSkillsResponseRef0 = {
  id: string
  name: string
  description: string
  readOnly: boolean
  createdAt: string
  updatedAt: string
}

export type ListSkillsResponse = {
  data: Array<ListSkillsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/organizations/[organizationId]/sso/providers` */
export type ListSsoProvidersParams = {
  organizationId: string
}

export type ListSsoProvidersQuery = {
  limit?: number
  cursor?: string
  sortBy?: 'providerId' | 'domain'
  sortOrder?: 'asc' | 'desc'
}

export type ListSsoProvidersResponse = {
  data: Array<{
    id: string
    providerId: string
    providerType: 'oidc' | 'saml'
    domain: string
    domainKey: string
    issuer: string
    oidcConfig: string | null
    samlConfig: string | null
    jitProvisioningEnabled: boolean
    jitSeatClass: 'platform' | 'search'
    domainVerified: boolean
    isPrimary: boolean
  }>
  nextCursor: string | null
}

/** `GET /api/v2/tables/[tableId]/dispatches` */
export type ListTableDispatchesParams = {
  tableId: string
}

export type ListTableDispatchesQuery = {
  workspaceId: string
}

type ListTableDispatchesResponseRef0 = {
  id: string
  tableId: string
  workspaceId: string
  status: 'pending' | 'dispatching' | 'complete' | 'canceled'
  mode: 'all' | 'incomplete' | 'new'
  scope: {
    groupIds: Array<string>
    rowIds?: Array<string>
    filtered?: boolean
    excludeRowIds?: Array<string>
  }
  limit: {
    type: 'rows'
    max: number
  } | null
  processedCount: number
  isManualRun: boolean
  requestedAt: string
  completedAt: string | null
  canceledAt: string | null
}

export type ListTableDispatchesResponse = {
  data: Array<ListTableDispatchesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/tables/folders` */
type ListTableFoldersQueryRef0 = string

export type ListTableFoldersQuery = {
  workspaceId: string
  parentPath?: ListTableFoldersQueryRef0
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
}

type ListTableFoldersResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type ListTableFoldersResponse = {
  data: Array<ListTableFoldersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/tables/[tableId]/rows` */
export type ListTableRowsParams = {
  tableId: string
}

export type ListTableRowsQuery = {
  workspaceId: string
  limit?: number
  cursor?: string
  includeRunState?: boolean
}

type ListTableRowsResponseRef0 = {
  id: string
  data: ListTableRowsResponseRef1
  runState?: { [key: string]: ListTableRowsResponseRef2 }
  createdAt: string
  updatedAt: string
}

type ListTableRowsResponseRef1 = Record<string, unknown>

type ListTableRowsResponseRef2 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

export type ListTableRowsResponse = {
  data: Array<ListTableRowsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/tables` */
type ListTablesQueryRef0 = string

export type ListTablesQuery = {
  workspaceId: string
  scope?: 'active' | 'archived'
  folderPath?: ListTablesQueryRef0
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListTablesResponseRef0 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  ownerEmail: string
  schema: {
    columns: Array<{
      id?: string
      name: string
      type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
      required: boolean
      unique: boolean
      workflowGroupId?: string
      options?: Array<{
        id: string
        name: string
      }>
      multiple?: boolean
      currencyCode?: string
    }>
  }
  rowCount: number
  maxRows: number
  folderPath: string
  locks: {
    schemaLocked: boolean
    insertLocked: boolean
    updateLocked: boolean
    deleteLocked: boolean
  }
  job: ListTablesResponseRef1 | null
  createdAt: string
  updatedAt: string
}

type ListTablesResponseRef1 = {
  id: string | null
  type: 'import' | 'delete' | 'export' | 'backfill' | 'update' | null
  status: 'running' | 'ready' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
}

export type ListTablesResponse = {
  data: Array<ListTablesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/tables/[tableId]/views` */
export type ListTableViewsParams = {
  tableId: string
}

export type ListTableViewsQuery = {
  workspaceId: string
}

type ListTableViewsResponseRef0 = {
  id: string
  tableId: string
  name: string
  config: ListTableViewsResponseRef1
  isDefault: boolean
  createdByEmail: string | null
  createdAt: string
  updatedAt: string
}

type ListTableViewsResponseRef1 = {
  columnWidths?: Record<string, number>
  columnOrder?: Array<string>
  pinnedColumns?: Array<string>
  hiddenColumns?: Array<string>
  filter?: unknown | null
  sort?: Array<{
    field: string
    direction: 'asc' | 'desc'
  }> | null
}

export type ListTableViewsResponse = {
  data: Array<ListTableViewsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/tools` */
export type ListToolsQuery = {
  workspaceId: string
  search?: string
  hostedApiKey?: 'always' | 'conditional' | 'none'
  oauthProvider?: string
  sortBy?: 'id' | 'name'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListToolsResponseRef0 = {
  id: string
  name: string
  description: string
  version?: string
  effect: 'read' | 'write'
  hostedApiKey: 'always' | 'conditional' | 'none'
  oauth?: {
    required: boolean
    provider: string
    requiredScopes?: Array<string>
  }
}

export type ListToolsResponse = {
  data: Array<ListToolsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workflows/folders` */
type ListWorkflowFoldersQueryRef0 = string

export type ListWorkflowFoldersQuery = {
  workspaceId: string
  parentPath?: ListWorkflowFoldersQueryRef0
  search?: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
}

type ListWorkflowFoldersResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
  locked: boolean
}

export type ListWorkflowFoldersResponse = {
  data: Array<ListWorkflowFoldersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/tables/[tableId]/groups` */
export type ListWorkflowGroupsParams = {
  tableId: string
}

export type ListWorkflowGroupsQuery = {
  workspaceId: string
}

type ListWorkflowGroupsResponseRef0 = {
  id: string
  workflowId: string
  enrichmentId?: string
  name?: string
  type?: 'manual' | 'enrichment'
  dependencies?: {
    columns?: Array<string>
  }
  outputs: Array<{
    blockId: string
    path: string
    outputId?: string
    columnName: string
  }>
  inputMappings?: Array<{
    inputName: string
    columnName: string
  }>
  deploymentMode: 'live' | 'deployed'
  autoRun?: boolean
}

export type ListWorkflowGroupsResponse = {
  data: Array<ListWorkflowGroupsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workflow-mcp-servers` */
export type ListWorkflowMcpServersQuery = {
  workspaceId: string
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListWorkflowMcpServersResponseRef0 = {
  id: string
  name: string
  description: string | null
  isPublic: boolean
  mcpServerUrl: string
  createdAt: string
  updatedAt: string
  toolCount: number
  toolNames: Array<string>
}

export type ListWorkflowMcpServersResponse = {
  data: Array<ListWorkflowMcpServersResponseRef0>
  nextCursor: string | null
  toolNamesTruncated: boolean
}

/** `GET /api/v2/workflow-mcp-servers/[serverId]/tools` */
export type ListWorkflowMcpToolsParams = {
  serverId: string
}

export type ListWorkflowMcpToolsQuery = Record<string, never>

type ListWorkflowMcpToolsResponseRef0 = {
  id: string
  serverId: string
  workflowId: string
  toolName: string
  toolDescription: string | null
  mcpServerUrl: string
  apiEndpoint: string
  createdAt: string
  updatedAt: string
  status: 'active' | 'inactive'
}

export type ListWorkflowMcpToolsResponse = {
  data: Array<ListWorkflowMcpToolsResponseRef0>
  nextCursor: string | null
  truncated: boolean
}

/** `GET /api/v2/workflows/[workflowId]/runs` */
export type ListWorkflowRunsParams = {
  workflowId: string
}

export type ListWorkflowRunsQuery = {
  status?: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled' | 'paused'
  trigger?: string
  startDate?: string
  endDate?: string
  limit?: number
  cursor?: string
  order?: 'asc' | 'desc'
}

type ListWorkflowRunsResponseRef0 = {
  runId: string
  workflowId: string
  status: 'pending' | 'running' | 'paused' | 'redacting' | 'completed' | 'failed' | 'cancelled'
  trigger: string
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  cost: {
    total: number
  } | null
}

export type ListWorkflowRunsResponse = {
  data: Array<ListWorkflowRunsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workflows` */
type ListWorkflowsQueryRef0 = string

export type ListWorkflowsQuery = {
  workspaceId: string
  scope?: 'active' | 'archived'
  folderPath?: ListWorkflowsQueryRef0
  deployedOnly?: boolean
  limit?: number
  cursor?: string
  search?: string
  sortBy?: 'position' | 'name' | 'createdAt' | 'updatedAt' | 'runCount'
  sortOrder?: 'asc' | 'desc'
}

type ListWorkflowsResponseRef0 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  folderPath: string
  workspaceId: string
  isDeployed: boolean
  deployedAt: string | null
  runCount: number
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
}

export type ListWorkflowsResponse = {
  data: Array<ListWorkflowsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workflows/[workflowId]/triggers` */
export type ListWorkflowTriggersParams = {
  workflowId: string
}

export type ListWorkflowTriggersQuery = Record<string, never>

type ListWorkflowTriggersResponseRef0 = {
  blockId: string
  kind: 'schedule' | 'polling' | 'event' | 'webhook'
  provider: string | null
  enabled: boolean
  status: 'active' | 'disabled' | 'completed'
  disabledReason:
    | 'consecutive_failures'
    | 'authentication_error'
    | 'authorization_error'
    | 'workflow_not_found'
    | 'invalid_schedule'
    | 'paid_plan_required'
    | null
  failedCount: number
  lastFailedAt: string | null
  nextRunAt: string | null
  lastRanAt: string | null
  cronExpression: string | null
  timezone: string | null
  url: string | null
}

export type ListWorkflowTriggersResponse = {
  data: Array<ListWorkflowTriggersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workflows/[workflowId]/versions` */
export type ListWorkflowVersionsParams = {
  workflowId: string
}

export type ListWorkflowVersionsQuery = {
  limit?: number
  cursor?: string
}

type ListWorkflowVersionsResponseRef0 = {
  id: string
  version: number
  name?: string | null
  description?: string | null
  isActive: boolean
  createdAt: string
  deployedBy?: string | null
  latestOperationStatus?: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded' | null
}

export type ListWorkflowVersionsResponse = {
  data: Array<ListWorkflowVersionsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/fork/children` */
export type ListWorkspaceForkChildrenParams = {
  workspaceId: string
}

export type ListWorkspaceForkChildrenQuery = {
  limit?: number
  cursor?: string
  sortBy?: 'createdAt'
  sortOrder?: 'desc'
}

type ListWorkspaceForkChildrenResponseRef0 = {
  id: string
  name: string
  organizationId: string | null
  createdAt: string
}

export type ListWorkspaceForkChildrenResponse = {
  data: Array<ListWorkspaceForkChildrenResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/fork/resources` */
export type ListWorkspaceForkResourcesParams = {
  workspaceId: string
}

export type ListWorkspaceForkResourcesQuery = {
  limit?: number
  cursor?: string
  kind:
    | 'files'
    | 'tables'
    | 'knowledgeBases'
    | 'customTools'
    | 'skills'
    | 'mcpServers'
    | 'workflowMcpServers'
  sortBy?: 'id'
  sortOrder?: 'asc'
}

type ListWorkspaceForkResourcesResponseRef0 = {
  id: string
  label: string
  folderId?: string | null
  folderName?: string | null
}

export type ListWorkspaceForkResourcesResponse = {
  data: Array<ListWorkspaceForkResourcesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/members` */
export type ListWorkspaceMembersParams = {
  workspaceId: string
}

export type ListWorkspaceMembersQuery = {
  limit?: number
  cursor?: string
}

type ListWorkspaceMembersResponseRef0 = {
  userId: string
  email: string
  name: string
  image: string | null
  role: 'admin' | 'write' | 'read'
  isExternal: boolean
  joinedAt: string
}

export type ListWorkspaceMembersResponse = {
  data: Array<ListWorkspaceMembersResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces/[workspaceId]/operations` */
export type ListWorkspaceOperationsParams = {
  workspaceId: string
}

export type ListWorkspaceOperationsQuery = {
  limit?: number
  cursor?: string
  requestId?: string
}

type ListWorkspaceOperationsResponseRef0 = {
  operationId: string
  requestId: string
  workspaceId: string
  kind: 'workflow_import' | 'workspace_fork' | 'workspace_push' | 'workspace_pull'
  applied: true
  status:
    'processing' | 'completed' | 'completed_with_warnings' | 'requires_configuration' | 'failed'
  resourceIds: Array<string>
  issues: Array<{
    code: string
    message: string
    workflowId?: string
    blockId?: string
    subBlockKey?: string
  }>
  idMap?: Record<string, string>
  deploymentOperationIds?: Array<string>
  deployments?: Array<{
    operationId: string
    workflowId: string
    version: number
    status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
    ready: boolean
    pendingComponents: Array<string>
  }>
  triggerUrlChanges?: Array<{
    workflowName: string
    path: string
  }>
  backgroundWorkId?: string
  copyProgress?: {
    status: 'pending' | 'completed' | 'failed'
    copied: number
    failed: number
  }
}

export type ListWorkspaceOperationsResponse = {
  data: Array<ListWorkspaceOperationsResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/workspaces` */
export type ListWorkspacesQuery = {
  sortBy?: 'name' | 'createdAt' | 'updatedAt'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  cursor?: string
}

type ListWorkspacesResponseRef0 = {
  id: string
  name: string
  color: string
  logoUrl: string | null
  memberCount: number
  createdAt: string
  updatedAt: string
}

export type ListWorkspacesResponse = {
  data: Array<ListWorkspacesResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/schedules` */
export type ListWorkspaceSchedulesQuery = {
  workspaceId: string
  limit?: number
  cursor?: string
  sortBy?: 'createdAt'
  sortOrder?: 'asc' | 'desc'
}

type ListWorkspaceSchedulesResponseRef0 = {
  blockId: string
  enabled: boolean
  status: 'active' | 'disabled' | 'completed'
  disabledReason:
    | 'consecutive_failures'
    | 'authentication_error'
    | 'authorization_error'
    | 'workflow_not_found'
    | 'invalid_schedule'
    | 'paid_plan_required'
    | null
  failedCount: number
  lastFailedAt: string | null
  nextRunAt: string | null
  lastRanAt: string | null
  cronExpression: string | null
  workflowId: string
  workflowName: string
  timezone: string
}

export type ListWorkspaceSchedulesResponse = {
  data: Array<ListWorkspaceSchedulesResponseRef0>
  nextCursor: string | null
}

/** `POST /api/v2/files/move` */
export type MoveFileItemsQuery = Record<string, never>

type MoveFileItemsBodyRef0 = string

export type MoveFileItemsBody = {
  workspaceId: string
  fileIds: Array<string>
  targetFolderPath?: MoveFileItemsBodyRef0
}

type MoveFileItemsResponseRef0 = {
  movedItems: {
    files: number
  }
}

export type MoveFileItemsResponse = {
  data: MoveFileItemsResponseRef0
}

/** `POST /api/v2/projects/[projectId]/files/move` */
export type MoveProjectFileItemsParams = {
  projectId: string
}

export type MoveProjectFileItemsQuery = Record<string, never>

type MoveProjectFileItemsBodyRef0 = string

export type MoveProjectFileItemsBody = {
  fileIds?: Array<string>
  folderIds?: Array<string>
  targetFolderPath?: MoveProjectFileItemsBodyRef0
}

export type MoveProjectFileItemsResponse = {
  data: {
    movedFiles: number
    movedFolders: number
    movedFileIds: Array<string>
    movedFolderIds: Array<string>
  }
}

/** `POST /api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/move` */
export type MoveRetiredWorkspaceItemsParams = {
  organizationId: string
  workspaceId: string
}

export type MoveRetiredWorkspaceItemsQuery = Record<string, never>

export type MoveRetiredWorkspaceItemsBody = {
  targetWorkspaceId: string
  items: Array<{
    kind: 'workflow' | 'knowledge_base' | 'table' | 'file'
    id: string
  }>
  clearCredentials?: boolean
}

type MoveRetiredWorkspaceItemsResponseRef0 = {
  workspaceId: string
  targetWorkspaceId: string
  items: Array<{
    kind: 'workflow' | 'knowledge_base' | 'table' | 'file'
    id: string
    name: string
    clearedCredentials: Array<{
      id: string
      name: string
    }>
  }>
}

export type MoveRetiredWorkspaceItemsResponse = {
  data: MoveRetiredWorkspaceItemsResponseRef0
}

/** `POST /api/v2/tables/move` */
export type MoveTablesQuery = Record<string, never>

type MoveTablesBodyRef0 = string

export type MoveTablesBody = {
  workspaceId: string
  tableIds?: Array<string>
  folderPaths?: Array<MoveTablesBodyRef0>
  targetFolderPath?: MoveTablesBodyRef0
}

type MoveTablesResponseRef0 = {
  moved: Array<{
    kind: 'table' | 'folder'
    id: string
    name: string
  }>
  skipped: Array<{
    kind: 'table' | 'folder'
    id: string
    name: string
  }>
  notFound: Array<{
    kind: 'table' | 'folder'
    id: string
  }>
  failed: Array<{
    kind: 'table' | 'folder'
    id: string
    name: string
    reason: string
  }>
}

export type MoveTablesResponse = {
  data: MoveTablesResponseRef0
}

/** `POST /api/v2/workflows/move` */
export type MoveWorkflowsQuery = Record<string, never>

type MoveWorkflowsBodyRef0 = string

export type MoveWorkflowsBody = {
  workspaceId: string
  workflowIds: Array<string>
  folderPath: MoveWorkflowsBodyRef0
}

type MoveWorkflowsResponseRef0 = {
  moved: Array<string>
  failed: Array<string>
  folderPath: string
}

export type MoveWorkflowsResponse = {
  data: MoveWorkflowsResponseRef0
}

/** `POST /api/v2/workflows/[workflowId]/source/plan` */
export type PlanWorkflowSourceParams = {
  workflowId: string
}

export type PlanWorkflowSourceQuery = {
  allowDelete?: boolean
}

export type PlanWorkflowSourceBody = {
  files: Record<string, string>
  lock: {
    version: 1
    blocks: Record<
      string,
      {
        id: string
        parent: string | null
        branches?: Record<string, string>
        items?: Record<
          string,
          Array<{
            name: string
            id: string
          }>
        >
        ident: string
        order: number
        layout?: {
          x: number
          y: number
          w?: number
          h?: number
          height?: number
          horizontalHandles?: boolean
          [key: string]: unknown
        }
        codeFile?: string
        [key: string]: unknown
      }
    >
    variables: Record<string, string>
    [key: string]: unknown
  }
  base: {
    version: 1
    workflowId: string
    workspaceId: string
    fingerprint: string
    catalogHash: string
    [key: string]: unknown
  }
}

export type PlanWorkflowSourceResponse = {
  data: {
    workflowId: string
    workspaceId: string
    dry: boolean
    dryRun: boolean
    applied: boolean
    wroteSourceMeta: boolean
    diff: {
      noop: boolean
      meta?: Array<'name' | 'description'>
      blocks: {
        added: Array<{
          id: string
          key: string
          type: string
        }>
        removed: Array<{
          id: string
          key: string
          type: string
        }>
        renamed: Array<{
          id: string
          from: string
          to: string
        }>
        modified: Array<{
          id: string
          key: string
          fields: Array<string>
          reparented?: boolean
        }>
      }
      edges: {
        added: number
        removed: number
      }
      variables: {
        added: Array<string>
        removed: Array<string>
        renamed: Array<{
          from: string
          to: string
        }>
        modified: Array<string>
      }
    }
    diagnostics: Array<{
      code:
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_LIMIT_EXCEEDED'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_STALE'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_NAME_TAKEN'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      blockKey?: string
      param?: string
      file?: string
      line?: number
      column?: number
      endLine?: number
      endColumn?: number
      frame?: string
      blockId?: string
      path?: string
    }>
    files: Record<string, string>
    lock: {
      version: 1
      blocks: Record<
        string,
        {
          id: string
          parent: string | null
          branches?: Record<string, string>
          items?: Record<
            string,
            Array<{
              name: string
              id: string
            }>
          >
          ident: string
          order: number
          layout?: {
            x: number
            y: number
            w?: number
            h?: number
            height?: number
            horizontalHandles?: boolean
            [key: string]: unknown
          }
          codeFile?: string
          [key: string]: unknown
        }
      >
      variables: Record<string, string>
      [key: string]: unknown
    }
    base: {
      version: 1
      workflowId: string
      workspaceId: string
      fingerprint: string
      catalogHash: string
      [key: string]: unknown
    }
    mintedIds: Record<string, string>
    notes: Array<string>
    deployedVersion: number | null
    needsRedeployment: boolean
  }
}

/** `POST /api/v2/workspaces/[workspaceId]/source/plan` */
export type PlanWorkspaceSourceParams = {
  workspaceId: string
}

export type PlanWorkspaceSourceQuery = Record<string, never>

export type PlanWorkspaceSourceBody = {
  files: Record<string, string>
  blobs?: Array<{
    path: string
    sha256: string
    size: number
  }>
  base?: {
    version: 1
    workspaceId: string
    resources: Record<
      string,
      {
        id: string
        fingerprint?: string
        columns?: Record<
          string,
          {
            id: string
            options?: Record<string, string>
          }
        >
        blobs?: Record<
          string,
          {
            id: string
            rev: string
            sha256: string
          }
        >
        rows?: {
          fingerprint: string
          version: number
          [key: string]: unknown
        }
        [key: string]: unknown
      }
    >
    [key: string]: unknown
  }
  kinds: Array<
    | 'secret'
    | 'credential'
    | 'custom-tool'
    | 'skill'
    | 'mcp-server'
    | 'table'
    | 'knowledge-base'
    | 'file'
    | 'workflow'
    | 'deployment'
  >
  options?: {
    allowDelete?: boolean
    only?: Array<
      | 'secret'
      | 'credential'
      | 'custom-tool'
      | 'skill'
      | 'mcp-server'
      | 'table'
      | 'knowledge-base'
      | 'file'
      | 'workflow'
      | 'deployment'
    >
  }
}

export type PlanWorkspaceSourceResponse = {
  data: {
    workspaceId: string
    dry: boolean
    dryRun: boolean
    plan: Array<{
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      action: 'create' | 'update' | 'adopt' | 'delete' | 'noop'
      fields?: Array<string>
      destructive?: {
        what: string
        counts: Record<string, number>
      }
      id?: string
      held?: true
    }>
    refuses?: boolean
    applied: Array<{
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      action: 'create' | 'update' | 'adopt' | 'delete' | 'noop'
      fields?: Array<string>
      destructive?: {
        what: string
        counts: Record<string, number>
      }
      id?: string
      held?: true
    }>
    failed?: {
      kind:
        | 'secret'
        | 'credential'
        | 'custom-tool'
        | 'skill'
        | 'mcp-server'
        | 'table'
        | 'knowledge-base'
        | 'file'
        | 'workflow'
        | 'deployment'
      key: string
      code:
        | 'E_DECL_SYNTAX'
        | 'E_DECL_HEADER'
        | 'E_DECL_IMPORT'
        | 'E_DECL_EXPORT'
        | 'E_DECL_UNSUPPORTED'
        | 'E_DECL_DUPLICATE_KEY'
        | 'E_DECL_SHAPE'
        | 'E_DECL_UNKNOWN_FIELD'
        | 'E_DECL_UNKNOWN_FILE'
        | 'W_PATH_NOT_SENT'
        | 'E_BLOB_MANIFEST'
        | 'E_BLOB_MISSING'
        | 'E_KEY_INVALID'
        | 'W_DECL_SUSPICIOUS_CHARACTER'
        | 'E_BASE_JSON'
        | 'E_BASE_VERSION'
        | 'E_BASE_SHAPE'
        | 'E_BASE_UNKNOWN_FIELD'
        | 'E_SECRET_NAME'
        | 'E_SECRET_MISSING'
        | 'W_SECRET_MISSING'
        | 'E_CREDENTIAL_MISSING'
        | 'E_CREDENTIAL_AMBIGUOUS'
        | 'W_CREDENTIAL_MISSING'
        | 'W_CREDENTIAL_AMBIGUOUS'
        | 'E_TABLE_COLUMN_NAME'
        | 'E_TABLE_DUPLICATE_COLUMN'
        | 'E_TABLE_TOO_MANY_COLUMNS'
        | 'E_TABLE_OPTIONS'
        | 'E_TABLE_TYPE_CONVERSION'
        | 'E_TABLE_FOLDER'
        | 'E_TABLE_ROWS'
        | 'I_TABLE_SEED_SKIPPED'
        | 'I_TABLE_ROWS_UNKEYED'
        | 'W_LIKELY_RENAME'
        | 'E_TOOL_SCHEMA'
        | 'E_TOOL_CODE'
        | 'E_TOOL_STORED_MISSING'
        | 'W_TOOL_LITERAL_SECRET'
        | 'E_SKILL_FRONTMATTER'
        | 'E_MCP_LITERAL_SECRET'
        | 'E_MCP_STORED_MISSING'
        | 'E_MCP_TOOL_UNKNOWN'
        | 'W_MCP_REPLACE'
        | 'W_MCP_TOOLS_UNCHECKED'
        | 'E_FILE_PATH'
        | 'E_FILE_PATH_COLLISION'
        | 'E_FILE_NAME'
        | 'E_FILE_TOO_LARGE'
        | 'E_FILE_CONTENT'
        | 'E_KB_EMBEDDING_IMMUTABLE'
        | 'E_KB_EMBEDDING_MODEL'
        | 'E_KB_DOC_AMBIGUOUS'
        | 'E_KB_DOC_NAME'
        | 'E_KB_DOC_EMPTY'
        | 'E_KB_CHUNKING'
        | 'E_KB_FOLDER'
        | 'W_KB_DOC_UNCHECKED'
        | 'W_KB_DOC_FAILED'
        | 'I_KB_REEMBED'
        | 'I_KB_CHUNKING'
        | 'I_KB_PROCESSING'
        | 'I_KB_DOCS_UNHASHED'
        | 'I_KB_UNMANAGED_DOCS'
        | 'I_KB_REPLACE_UNFINISHED'
        | 'E_DEPLOY_WORKFLOW'
        | 'E_DEPLOY_SECRET'
        | 'E_DEPLOY_CHAT_OUTPUT'
        | 'E_DEPLOY_CHAT_IDENTIFIER'
        | 'E_DEPLOY_PINNED_CHAT'
        | 'W_DEPLOYED_DRAFT_CHANGED'
        | 'W_DEPLOY_DRAFT_NOT_SOURCE'
        | 'E_DEPLOY_DRAFT_NOT_SOURCE_CHAT'
        | 'I_DEPLOY_DRAFT_NOT_LIVE'
        | 'E_APPLY_NO_BASE'
        | 'E_APPLY_FORBIDDEN'
        | 'E_APPLY_DELETE_NOT_ALLOWED'
        | 'E_APPLY_LOCKED'
        | 'E_APPLY_REFUSED'
        | 'E_APPLY_FAILED'
        | 'E_PLAN_TOO_LARGE'
        | 'E_PLAN_REF_DELETED'
        | 'E_PLAN_REF_HELD'
        | 'W_RESOURCE_IN_USE'
        | 'W_TABLE_COLUMN_RENAMED_IN_USE'
        | 'E_WORKFLOW_FILES_MISSING'
        | 'E_WORKFLOW_FOLDER_COPIED'
        | 'E_WORKFLOW_RENAMED_IN_USE'
        | 'W_UNDECLARED'
        | 'W_BASE_OTHER_WORKSPACE'
        | 'W_PROMOTE_TARGET_DELETED'
        | 'W_PROMOTE_DELETES_TARGET_ONLY'
        | 'W_SERVER_CHANGED'
        | 'W_SERVER_DELETED'
        | 'W_SERVER_MOVED'
        | 'I_KEY_REBOUND'
        | 'E_KEY_RENAMED'
        | 'E_APPLY_STALE'
        | 'E_LIMIT_EXCEEDED'
        | 'E_NAME_TAKEN'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      message: string
    }
    needBlobs: Array<string>
    applyId?: string
    files: Record<string, string>
    base: {
      version: 1
      workspaceId: string
      resources: Record<
        string,
        {
          id: string
          fingerprint?: string
          columns?: Record<
            string,
            {
              id: string
              options?: Record<string, string>
            }
          >
          blobs?: Record<
            string,
            {
              id: string
              rev: string
              sha256: string
            }
          >
          rows?: {
            fingerprint: string
            version: number
            [key: string]: unknown
          }
          [key: string]: unknown
        }
      >
      [key: string]: unknown
    }
    diagnostics: Array<{
      code:
        | 'E_DECL_SYNTAX'
        | 'E_DECL_HEADER'
        | 'E_DECL_IMPORT'
        | 'E_DECL_EXPORT'
        | 'E_DECL_UNSUPPORTED'
        | 'E_DECL_DUPLICATE_KEY'
        | 'E_DECL_SHAPE'
        | 'E_DECL_UNKNOWN_FIELD'
        | 'E_DECL_UNKNOWN_FILE'
        | 'W_PATH_NOT_SENT'
        | 'E_BLOB_MANIFEST'
        | 'E_BLOB_MISSING'
        | 'E_KEY_INVALID'
        | 'W_DECL_SUSPICIOUS_CHARACTER'
        | 'E_BASE_JSON'
        | 'E_BASE_VERSION'
        | 'E_BASE_SHAPE'
        | 'E_BASE_UNKNOWN_FIELD'
        | 'E_SECRET_NAME'
        | 'E_SECRET_MISSING'
        | 'W_SECRET_MISSING'
        | 'E_CREDENTIAL_MISSING'
        | 'E_CREDENTIAL_AMBIGUOUS'
        | 'W_CREDENTIAL_MISSING'
        | 'W_CREDENTIAL_AMBIGUOUS'
        | 'E_TABLE_COLUMN_NAME'
        | 'E_TABLE_DUPLICATE_COLUMN'
        | 'E_TABLE_TOO_MANY_COLUMNS'
        | 'E_TABLE_OPTIONS'
        | 'E_TABLE_TYPE_CONVERSION'
        | 'E_TABLE_FOLDER'
        | 'E_TABLE_ROWS'
        | 'I_TABLE_SEED_SKIPPED'
        | 'I_TABLE_ROWS_UNKEYED'
        | 'W_LIKELY_RENAME'
        | 'E_TOOL_SCHEMA'
        | 'E_TOOL_CODE'
        | 'E_TOOL_STORED_MISSING'
        | 'W_TOOL_LITERAL_SECRET'
        | 'E_SKILL_FRONTMATTER'
        | 'E_MCP_LITERAL_SECRET'
        | 'E_MCP_STORED_MISSING'
        | 'E_MCP_TOOL_UNKNOWN'
        | 'W_MCP_REPLACE'
        | 'W_MCP_TOOLS_UNCHECKED'
        | 'E_FILE_PATH'
        | 'E_FILE_PATH_COLLISION'
        | 'E_FILE_NAME'
        | 'E_FILE_TOO_LARGE'
        | 'E_FILE_CONTENT'
        | 'E_KB_EMBEDDING_IMMUTABLE'
        | 'E_KB_EMBEDDING_MODEL'
        | 'E_KB_DOC_AMBIGUOUS'
        | 'E_KB_DOC_NAME'
        | 'E_KB_DOC_EMPTY'
        | 'E_KB_CHUNKING'
        | 'E_KB_FOLDER'
        | 'W_KB_DOC_UNCHECKED'
        | 'W_KB_DOC_FAILED'
        | 'I_KB_REEMBED'
        | 'I_KB_CHUNKING'
        | 'I_KB_PROCESSING'
        | 'I_KB_DOCS_UNHASHED'
        | 'I_KB_UNMANAGED_DOCS'
        | 'I_KB_REPLACE_UNFINISHED'
        | 'E_DEPLOY_WORKFLOW'
        | 'E_DEPLOY_SECRET'
        | 'E_DEPLOY_CHAT_OUTPUT'
        | 'E_DEPLOY_CHAT_IDENTIFIER'
        | 'E_DEPLOY_PINNED_CHAT'
        | 'W_DEPLOYED_DRAFT_CHANGED'
        | 'W_DEPLOY_DRAFT_NOT_SOURCE'
        | 'E_DEPLOY_DRAFT_NOT_SOURCE_CHAT'
        | 'I_DEPLOY_DRAFT_NOT_LIVE'
        | 'E_APPLY_NO_BASE'
        | 'E_APPLY_FORBIDDEN'
        | 'E_APPLY_DELETE_NOT_ALLOWED'
        | 'E_APPLY_LOCKED'
        | 'E_APPLY_REFUSED'
        | 'E_APPLY_FAILED'
        | 'E_PLAN_TOO_LARGE'
        | 'E_PLAN_REF_DELETED'
        | 'E_PLAN_REF_HELD'
        | 'W_RESOURCE_IN_USE'
        | 'W_TABLE_COLUMN_RENAMED_IN_USE'
        | 'E_WORKFLOW_FILES_MISSING'
        | 'E_WORKFLOW_FOLDER_COPIED'
        | 'E_WORKFLOW_RENAMED_IN_USE'
        | 'W_UNDECLARED'
        | 'W_BASE_OTHER_WORKSPACE'
        | 'W_PROMOTE_TARGET_DELETED'
        | 'W_PROMOTE_DELETES_TARGET_ONLY'
        | 'W_SERVER_CHANGED'
        | 'W_SERVER_DELETED'
        | 'W_SERVER_MOVED'
        | 'I_KEY_REBOUND'
        | 'E_KEY_RENAMED'
        | 'E_APPLY_STALE'
        | 'E_LIMIT_EXCEEDED'
        | 'E_NAME_TAKEN'
        | 'I_FINDINGS_TRUNCATED'
        | 'E_SYNTAX'
        | 'E_SDK_HEADER'
        | 'E_SDK_MAJOR'
        | 'E_UNSUPPORTED_SYNTAX'
        | 'E_WORKFLOW_EXPORT'
        | 'E_INVALID_CHARACTER'
        | 'E_NUMBER_NOT_FINITE'
        | 'W_NUMBER_PRECISION'
        | 'E_TOO_MANY_ERRORS'
        | 'E_DUPLICATE_NAME'
        | 'E_RESERVED_NAME'
        | 'E_KEY_OVERRIDE'
        | 'E_EMPTY_NAME'
        | 'E_LOOKALIKE_NAME'
        | 'W_LOOKALIKE_NAME'
        | 'W_SUSPICIOUS_CHARACTER'
        | 'E_NAME_NOT_LITERAL'
        | 'E_UNKNOWN_IDENTIFIER'
        | 'E_OUT_OF_SCOPE'
        | 'E_UNKNOWN_VARIABLE'
        | 'E_DUPLICATE_VARIABLE'
        | 'E_VARIABLE_NAME_MISMATCH'
        | 'E_INVALID_ENV_NAME'
        | 'W_ENV_UNKNOWN'
        | 'W_CHILD_INPUT_UNKNOWN'
        | 'W_CHILD_NO_START'
        | 'W_CHILD_RESULT_PATH'
        | 'E_UNKNOWN_SUBFLOW_PROPERTY'
        | 'W_FORWARD_REF'
        | 'W_REF_NOT_NORMALIZED'
        | 'E_REF_UNREPRESENTABLE'
        | 'W_REF_OUT_OF_SCOPE'
        | 'E_EDGE_SCOPE'
        | 'E_EDGE_NOTE'
        | 'E_TARGET_TRIGGER'
        | 'E_NO_DEFAULT_OUTPUT'
        | 'E_DUPLICATE_EDGE'
        | 'E_ERROR_PORT_UNSUPPORTED'
        | 'W_ERROR_PORT_STORED'
        | 'E_UNKNOWN_BRANCH'
        | 'E_DUPLICATE_BRANCH_KEY'
        | 'E_BRANCH_KEY_COLLIDES'
        | 'E_BRANCH_ELSE_LAST'
        | 'W_RAW_HANDLE'
        | 'W_SUBFLOW_HANDLE_SCOPE'
        | 'E_EDGE_CYCLE'
        | 'W_EDGE_CYCLE'
        | 'W_BRANCH_UNWIRED'
        | 'W_BODY_UNWIRED'
        | 'W_GUARDRAILS_UNHANDLED'
        | 'E_UNKNOWN_BUILDER'
        | 'E_UNKNOWN_PARAM'
        | 'E_FIXED_PARAM'
        | 'W_FIELD_NOT_APPLICABLE'
        | 'W_REQUIRED_MISSING'
        | 'W_UNKNOWN_OPTION'
        | 'E_UNKNOWN_OPERATION'
        | 'W_UNKNOWN_MODEL'
        | 'W_LEGACY_BLOCK_TYPE'
        | 'W_UNKNOWN_BLOCK_TYPE'
        | 'W_TYPE_NOT_ADDABLE'
        | 'I_SCHEDULE_UTC'
        | 'E_STORED_VALUE_MISSING'
        | 'W_VALUE_KIND'
        | 'W_OUT_OF_RANGE'
        | 'W_TABLE_FILTER_SHAPE'
        | 'W_LITERAL_SECRET'
        | 'W_SUBFLOW_COUNT'
        | 'W_UNKNOWN_OUTPUT_PATH'
        | 'W_OUTPUT_PATH_UNDECLARED'
        | 'W_JSON_REF_UNTYPED'
        | 'W_LOOP_CONDITION_SYNTAX'
        | 'E_CODE_FILE_MISSING'
        | 'E_CODE_FILE_PATH'
        | 'W_CODE_FILE_INLINED'
        | 'W_CODE_FILE_REF_SYNTAX'
        | 'W_CODE_FILE_REF_QUOTED'
        | 'W_UNRESOLVED_REF'
        | 'W_FORWARD_REF_LITERALIZED'
        | 'W_COMMENT_MOVED'
        | 'W_COMMENT_DROPPED'
        | 'E_LOCK_JSON'
        | 'E_LOCK_VERSION'
        | 'E_LOCK_SHAPE'
        | 'E_LOCK_UNKNOWN_FIELD'
        | 'E_LOCK_KEY'
        | 'E_LOCK_IDENT'
        | 'E_LOCK_DUPLICATE_IDENT'
        | 'E_LOCK_DUPLICATE_ID'
        | 'E_LOCK_PARENT'
        | 'E_LOCK_BRANCH'
        | 'E_LOCK_CODE_FILE_PATH'
        | 'E_SOURCE_META_JSON'
        | 'E_SOURCE_META_VERSION'
        | 'E_SOURCE_META_SHAPE'
        | 'E_SOURCE_META_UNKNOWN_FIELD'
        | 'E_SOURCE_META_IDENT'
        | 'E_SOURCE_META_DUPLICATE_IDENT'
        | 'E_SOURCE_META_ANCHOR'
        | 'E_CANON_LEGACY_NAME_COLLISION'
        | 'W_CANON_RESERVED_NAME'
        | 'W_CANON_DANGLING_EDGE'
        | 'W_CANON_EDGE_DROPPED'
        | 'W_CANON_DANGLING_PARENT'
        | 'W_CANON_RAW_HANDLE'
        | 'W_CANON_UNKNOWN_BLOCK_TYPE'
        | 'W_CANON_UNRESOLVED_ID'
        | 'W_CANON_TITLE_OVERRIDE'
        | 'W_CANON_SUBFLOW_REPAIRED'
        | 'W_CANON_SUBBLOCK_TYPE_DRIFT'
        | 'W_CANON_UNDECODABLE_JSON'
        | 'E_MAT_DUPLICATE_LOCK_ID'
        | 'E_MAT_UNKNOWN_RESOURCE'
        | 'E_MAT_UNKNOWN_VARIABLE'
        | 'W_MAT_DELETED_SINCE_PULL'
        | 'W_MAT_INFERRED_RENAME'
        | 'W_MAT_RETYPE_RECREATED'
        | 'W_MAT_LOCK_ID_CLAIMED'
        | 'I_MAT_NEEDS_LAYOUT'
        | 'E_APPLY_WORKFLOW_MISMATCH'
        | 'E_APPLY_LOCKED_BLOCK'
        | 'E_APPLY_TYPE_NOT_ADDABLE'
        | 'E_APPLY_INVALID_STATE'
        | 'E_APPLY_BLOCK_NOT_FOUND'
        | 'E_APPLY_INVALID_BLOCK_TYPE'
        | 'E_APPLY_BLOCK_NOT_ALLOWED'
        | 'E_APPLY_MODEL_NOT_ALLOWED'
        | 'E_APPLY_TOOL_NOT_ALLOWED'
        | 'E_APPLY_INVALID_EDGE_SOURCE'
        | 'E_APPLY_INVALID_EDGE_SCOPE'
        | 'E_APPLY_INVALID_SOURCE_HANDLE'
        | 'E_APPLY_INVALID_TARGET_HANDLE'
        | 'E_APPLY_INVALID_SUBBLOCK_FIELD'
        | 'E_APPLY_MISSING_REQUIRED_PARAMS'
        | 'E_APPLY_RETRY_NOT_SUPPORTED'
        | 'E_APPLY_DUPLICATE_TRIGGER'
        | 'E_APPLY_DUPLICATE_SINGLE_INSTANCE_BLOCK'
        | 'E_APPLY_DISABLED_ANCESTOR'
        | 'E_APPLY_CREDENTIAL_UNREACHABLE'
        | 'W_APPLY_CREDENTIAL_KEPT'
        | 'E_APPLY_SANDBOX_PLAN_REQUIRED'
        | 'W_APPLY_HOSTED_KEY_DROPPED'
        | 'W_APPLY_VALUE_NORMALIZED'
        | 'W_APPLY_TYPE_CHANGED'
        | 'W_APPLY_TRIGGER_REMOVED'
        | 'W_APPLY_CATALOG_MOVED'
        | 'W_APPLY_PROBABLE_RENAME'
        | 'E_APPLY_LINT'
        | 'E_APPLY_UNRESOLVED_REF'
        | 'E_APPLY_REF_OUT_OF_SCOPE'
        | 'E_APPLY_CODE_FILE_REF_SYNTAX'
        | 'E_APPLY_LOOP_CONDITION_SYNTAX'
        | 'W_APPLY_LINT'
        | 'W_TABLE_UNKNOWN_COLUMN'
        | 'E_APPLY_INVALID_SCHEDULE'
        | 'E_APPLY_BLOCK_DELETE'
        | 'E_APPLY_VARIABLE_DELETE'
        | 'E_WORKFLOW_META_INVALID'
        | 'E_TYPE'
        | 'W_TYPES_UNCHECKED'
      severity: 'error' | 'warning' | 'info'
      message: string
      hint?: string
      file?: string
      line?: number
      column?: number
      endLine?: number
      endColumn?: number
      frame?: string
      path?: string
      kind?: string
      key?: string
      blockKey?: string
      param?: string
    }>
  }
}

/** `POST /api/v2/organizations/[organizationId]/search/sources/prepare` */
export type PrepareSearchSourcesParams = {
  organizationId: string
}

export type PrepareSearchSourcesQuery = Record<string, never>

export type PrepareSearchSourcesBody = {
  connectorType: string
  accessMode?: 'admin' | 'members'
}

export type PrepareSearchSourcesResponse = {
  data: {
    ready: true
  }
}

/** `GET /api/v2/organizations/[organizationId]/access-requests/[requestId]/preview` */
export type PreviewOrganizationAccessRequestParams = {
  organizationId: string
  requestId: string
}

export type PreviewOrganizationAccessRequestQuery = {
  outcome?: 'grant' | 'policy'
}

type PreviewOrganizationAccessRequestResponseRef0 = {
  newLimitCredits: number | null
  request: {
    id: string
    organizationId: string
    workspaceId: string | null
    target:
      | {
          kind: 'feature'
          configKey:
            | 'hideTraceSpans'
            | 'hideKnowledgeBaseTab'
            | 'hideTablesTab'
            | 'hideCopilot'
            | 'hideIntegrationsTab'
            | 'hideSecretsTab'
            | 'hideApiKeysTab'
            | 'hideInboxTab'
            | 'hideFilesTab'
            | 'disableMcpTools'
            | 'disableCustomTools'
            | 'disableSkills'
            | 'disableInvitations'
            | 'disablePublicApi'
            | 'disablePublicFileSharing'
            | 'hideDeployApi'
            | 'hideDeployMcp'
            | 'hideDeployChatbot'
            | 'disablePersonalApiKeys'
            | 'disableLogExport'
            | 'hideCostInfo'
            | 'disableKnowledgeBaseCreation'
            | 'disableKnowledgeBaseFileUpload'
            | 'disableTableCreation'
            | 'disableTableExport'
            | 'disableBulkFileDownload'
            | 'disablePersonalCredentials'
            | 'disableWorkspaceCreation'
            | 'hideOrgMemberDirectory'
            | 'disableCliAccess'
            | 'disableWebhookTriggers'
            | 'disableToolAutoApproval'
            | 'hideSandboxesTab'
            | 'disableOAuthAppAccess'
            | 'disableKnowledgeBaseExport'
            | 'disableComputerUse'
            | 'disableBrowserTelemetry'
            | 'disableBrowserSavedLogins'
        }
      | {
          kind: 'integration'
          id: string
        }
      | {
          kind: 'provider'
          id: string
        }
      | {
          kind: 'model'
          id: string
        }
      | {
          kind: 'tool'
          id: string
        }
      | {
          kind: 'knowledge_connector'
          id: string
        }
      | {
          kind: 'file_share_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'chat_deploy_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'usage_limit'
          id: 'member'
        }
      | {
          kind: 'workspace_usage_limit'
          id: 'workspace'
        }
      | {
          kind: 'workspace_membership'
          id: 'member'
          permission: 'admin' | 'write' | 'read'
        }
    targetLabel: string
    reason: string
    status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
    decisionReason: string | null
    createdAt: string
    decidedAt: string | null
    groupName: string | null
    requester: {
      id: string
      name: string | null
      email: string
    }
    filedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    decidedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    context: {
      externalRef?: string
      reason?: string
      approvedBy?: string
      evidence?: Array<string>
    } | null
  }
  changes: Array<{
    configKey:
      | 'allowedIntegrations'
      | 'allowedModelProviders'
      | 'deniedModels'
      | 'deniedTools'
      | 'hideTraceSpans'
      | 'hideKnowledgeBaseTab'
      | 'hideTablesTab'
      | 'hideCopilot'
      | 'hideIntegrationsTab'
      | 'hideSecretsTab'
      | 'hideApiKeysTab'
      | 'hideInboxTab'
      | 'hideFilesTab'
      | 'disableMcpTools'
      | 'disableCustomTools'
      | 'disableSkills'
      | 'disableInvitations'
      | 'disablePublicApi'
      | 'disablePublicFileSharing'
      | 'allowedFileShareAuthTypes'
      | 'hideDeployApi'
      | 'hideDeployMcp'
      | 'hideDeployChatbot'
      | 'allowedChatDeployAuthTypes'
      | 'disablePersonalApiKeys'
      | 'disableLogExport'
      | 'hideCostInfo'
      | 'disableKnowledgeBaseCreation'
      | 'disableKnowledgeBaseFileUpload'
      | 'allowedKnowledgeConnectors'
      | 'disableTableCreation'
      | 'disableTableExport'
      | 'disableBulkFileDownload'
      | 'disablePersonalCredentials'
      | 'disableWorkspaceCreation'
      | 'hideOrgMemberDirectory'
      | 'disableCliAccess'
      | 'disableWebhookTriggers'
      | 'disableToolAutoApproval'
      | 'hideSandboxesTab'
      | 'disableOAuthAppAccess'
      | 'disableKnowledgeBaseExport'
      | 'deniedPartialAccessProjectIssues'
      | 'disableComputerUse'
      | 'allowedOAuthApps'
      | 'deniedModelVendors'
      | 'disableBrowserTelemetry'
      | 'disableBrowserSavedLogins'
    label: string
    before: boolean | Array<string> | null
    after: boolean | Array<string> | null
  }>
  impact: {
    memberCount: number
    workspaceCount: number
    workspaceNames: Array<string>
    truncated: boolean
  }
  fingerprint: string
  canApply: boolean
  unavailableReason: string | null
  resolutionKind: 'permission'
  group: {
    id: string
    name: string
  } | null
  currentLimitCredits: null
  outcome: 'grant' | 'policy'
  grant: {
    id: string
    name: string
    change?: 'created' | 'items_added'
    items?: Array<string>
  } | null
  grantPlaces: {
    appliesEverywhere: boolean
    workspaceIds: Array<string>
  } | null
  grantItems: Array<{
    key: string
    label: string
    includedForKey: string | null
  }> | null
  alreadyAvailable: boolean
}

type PreviewOrganizationAccessRequestResponseRef1 = {
  newLimitCredits: number | null
  request: {
    id: string
    organizationId: string
    workspaceId: string | null
    target:
      | {
          kind: 'feature'
          configKey:
            | 'hideTraceSpans'
            | 'hideKnowledgeBaseTab'
            | 'hideTablesTab'
            | 'hideCopilot'
            | 'hideIntegrationsTab'
            | 'hideSecretsTab'
            | 'hideApiKeysTab'
            | 'hideInboxTab'
            | 'hideFilesTab'
            | 'disableMcpTools'
            | 'disableCustomTools'
            | 'disableSkills'
            | 'disableInvitations'
            | 'disablePublicApi'
            | 'disablePublicFileSharing'
            | 'hideDeployApi'
            | 'hideDeployMcp'
            | 'hideDeployChatbot'
            | 'disablePersonalApiKeys'
            | 'disableLogExport'
            | 'hideCostInfo'
            | 'disableKnowledgeBaseCreation'
            | 'disableKnowledgeBaseFileUpload'
            | 'disableTableCreation'
            | 'disableTableExport'
            | 'disableBulkFileDownload'
            | 'disablePersonalCredentials'
            | 'disableWorkspaceCreation'
            | 'hideOrgMemberDirectory'
            | 'disableCliAccess'
            | 'disableWebhookTriggers'
            | 'disableToolAutoApproval'
            | 'hideSandboxesTab'
            | 'disableOAuthAppAccess'
            | 'disableKnowledgeBaseExport'
            | 'disableComputerUse'
            | 'disableBrowserTelemetry'
            | 'disableBrowserSavedLogins'
        }
      | {
          kind: 'integration'
          id: string
        }
      | {
          kind: 'provider'
          id: string
        }
      | {
          kind: 'model'
          id: string
        }
      | {
          kind: 'tool'
          id: string
        }
      | {
          kind: 'knowledge_connector'
          id: string
        }
      | {
          kind: 'file_share_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'chat_deploy_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'usage_limit'
          id: 'member'
        }
      | {
          kind: 'workspace_usage_limit'
          id: 'workspace'
        }
      | {
          kind: 'workspace_membership'
          id: 'member'
          permission: 'admin' | 'write' | 'read'
        }
    targetLabel: string
    reason: string
    status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
    decisionReason: string | null
    createdAt: string
    decidedAt: string | null
    groupName: string | null
    requester: {
      id: string
      name: string | null
      email: string
    }
    filedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    decidedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    context: {
      externalRef?: string
      reason?: string
      approvedBy?: string
      evidence?: Array<string>
    } | null
  }
  changes: Array<{
    configKey:
      | 'allowedIntegrations'
      | 'allowedModelProviders'
      | 'deniedModels'
      | 'deniedTools'
      | 'hideTraceSpans'
      | 'hideKnowledgeBaseTab'
      | 'hideTablesTab'
      | 'hideCopilot'
      | 'hideIntegrationsTab'
      | 'hideSecretsTab'
      | 'hideApiKeysTab'
      | 'hideInboxTab'
      | 'hideFilesTab'
      | 'disableMcpTools'
      | 'disableCustomTools'
      | 'disableSkills'
      | 'disableInvitations'
      | 'disablePublicApi'
      | 'disablePublicFileSharing'
      | 'allowedFileShareAuthTypes'
      | 'hideDeployApi'
      | 'hideDeployMcp'
      | 'hideDeployChatbot'
      | 'allowedChatDeployAuthTypes'
      | 'disablePersonalApiKeys'
      | 'disableLogExport'
      | 'hideCostInfo'
      | 'disableKnowledgeBaseCreation'
      | 'disableKnowledgeBaseFileUpload'
      | 'allowedKnowledgeConnectors'
      | 'disableTableCreation'
      | 'disableTableExport'
      | 'disableBulkFileDownload'
      | 'disablePersonalCredentials'
      | 'disableWorkspaceCreation'
      | 'hideOrgMemberDirectory'
      | 'disableCliAccess'
      | 'disableWebhookTriggers'
      | 'disableToolAutoApproval'
      | 'hideSandboxesTab'
      | 'disableOAuthAppAccess'
      | 'disableKnowledgeBaseExport'
      | 'deniedPartialAccessProjectIssues'
      | 'disableComputerUse'
      | 'allowedOAuthApps'
      | 'deniedModelVendors'
      | 'disableBrowserTelemetry'
      | 'disableBrowserSavedLogins'
    label: string
    before: boolean | Array<string> | null
    after: boolean | Array<string> | null
  }>
  impact: {
    memberCount: number
    workspaceCount: number
    workspaceNames: Array<string>
    truncated: boolean
  }
  fingerprint: string
  canApply: boolean
  unavailableReason: string | null
  resolutionKind: 'usage_limit'
  group: null
  currentLimitCredits: number | null
}

type PreviewOrganizationAccessRequestResponseRef2 = {
  newLimitCredits: number | null
  request: {
    id: string
    organizationId: string
    workspaceId: string | null
    target:
      | {
          kind: 'feature'
          configKey:
            | 'hideTraceSpans'
            | 'hideKnowledgeBaseTab'
            | 'hideTablesTab'
            | 'hideCopilot'
            | 'hideIntegrationsTab'
            | 'hideSecretsTab'
            | 'hideApiKeysTab'
            | 'hideInboxTab'
            | 'hideFilesTab'
            | 'disableMcpTools'
            | 'disableCustomTools'
            | 'disableSkills'
            | 'disableInvitations'
            | 'disablePublicApi'
            | 'disablePublicFileSharing'
            | 'hideDeployApi'
            | 'hideDeployMcp'
            | 'hideDeployChatbot'
            | 'disablePersonalApiKeys'
            | 'disableLogExport'
            | 'hideCostInfo'
            | 'disableKnowledgeBaseCreation'
            | 'disableKnowledgeBaseFileUpload'
            | 'disableTableCreation'
            | 'disableTableExport'
            | 'disableBulkFileDownload'
            | 'disablePersonalCredentials'
            | 'disableWorkspaceCreation'
            | 'hideOrgMemberDirectory'
            | 'disableCliAccess'
            | 'disableWebhookTriggers'
            | 'disableToolAutoApproval'
            | 'hideSandboxesTab'
            | 'disableOAuthAppAccess'
            | 'disableKnowledgeBaseExport'
            | 'disableComputerUse'
            | 'disableBrowserTelemetry'
            | 'disableBrowserSavedLogins'
        }
      | {
          kind: 'integration'
          id: string
        }
      | {
          kind: 'provider'
          id: string
        }
      | {
          kind: 'model'
          id: string
        }
      | {
          kind: 'tool'
          id: string
        }
      | {
          kind: 'knowledge_connector'
          id: string
        }
      | {
          kind: 'file_share_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'chat_deploy_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'usage_limit'
          id: 'member'
        }
      | {
          kind: 'workspace_usage_limit'
          id: 'workspace'
        }
      | {
          kind: 'workspace_membership'
          id: 'member'
          permission: 'admin' | 'write' | 'read'
        }
    targetLabel: string
    reason: string
    status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
    decisionReason: string | null
    createdAt: string
    decidedAt: string | null
    groupName: string | null
    requester: {
      id: string
      name: string | null
      email: string
    }
    filedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    decidedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    context: {
      externalRef?: string
      reason?: string
      approvedBy?: string
      evidence?: Array<string>
    } | null
  }
  changes: Array<{
    configKey:
      | 'allowedIntegrations'
      | 'allowedModelProviders'
      | 'deniedModels'
      | 'deniedTools'
      | 'hideTraceSpans'
      | 'hideKnowledgeBaseTab'
      | 'hideTablesTab'
      | 'hideCopilot'
      | 'hideIntegrationsTab'
      | 'hideSecretsTab'
      | 'hideApiKeysTab'
      | 'hideInboxTab'
      | 'hideFilesTab'
      | 'disableMcpTools'
      | 'disableCustomTools'
      | 'disableSkills'
      | 'disableInvitations'
      | 'disablePublicApi'
      | 'disablePublicFileSharing'
      | 'allowedFileShareAuthTypes'
      | 'hideDeployApi'
      | 'hideDeployMcp'
      | 'hideDeployChatbot'
      | 'allowedChatDeployAuthTypes'
      | 'disablePersonalApiKeys'
      | 'disableLogExport'
      | 'hideCostInfo'
      | 'disableKnowledgeBaseCreation'
      | 'disableKnowledgeBaseFileUpload'
      | 'allowedKnowledgeConnectors'
      | 'disableTableCreation'
      | 'disableTableExport'
      | 'disableBulkFileDownload'
      | 'disablePersonalCredentials'
      | 'disableWorkspaceCreation'
      | 'hideOrgMemberDirectory'
      | 'disableCliAccess'
      | 'disableWebhookTriggers'
      | 'disableToolAutoApproval'
      | 'hideSandboxesTab'
      | 'disableOAuthAppAccess'
      | 'disableKnowledgeBaseExport'
      | 'deniedPartialAccessProjectIssues'
      | 'disableComputerUse'
      | 'allowedOAuthApps'
      | 'deniedModelVendors'
      | 'disableBrowserTelemetry'
      | 'disableBrowserSavedLogins'
    label: string
    before: boolean | Array<string> | null
    after: boolean | Array<string> | null
  }>
  impact: {
    memberCount: number
    workspaceCount: number
    workspaceNames: Array<string>
    truncated: boolean
  }
  fingerprint: string
  canApply: boolean
  unavailableReason: string | null
  resolutionKind: 'workspace_membership'
  group: null
  currentLimitCredits: null
  membership: {
    workspace: {
      id: string
      name: string
    }
    requestedPermission: 'admin' | 'write' | 'read'
    currentPermission: 'admin' | 'write' | 'read' | null
    appliedPermission: 'admin' | 'write' | 'read' | null
  }
}

type PreviewOrganizationAccessRequestResponseRef3 = {
  newLimitCredits: number | null
  request: {
    id: string
    organizationId: string
    workspaceId: string | null
    target:
      | {
          kind: 'feature'
          configKey:
            | 'hideTraceSpans'
            | 'hideKnowledgeBaseTab'
            | 'hideTablesTab'
            | 'hideCopilot'
            | 'hideIntegrationsTab'
            | 'hideSecretsTab'
            | 'hideApiKeysTab'
            | 'hideInboxTab'
            | 'hideFilesTab'
            | 'disableMcpTools'
            | 'disableCustomTools'
            | 'disableSkills'
            | 'disableInvitations'
            | 'disablePublicApi'
            | 'disablePublicFileSharing'
            | 'hideDeployApi'
            | 'hideDeployMcp'
            | 'hideDeployChatbot'
            | 'disablePersonalApiKeys'
            | 'disableLogExport'
            | 'hideCostInfo'
            | 'disableKnowledgeBaseCreation'
            | 'disableKnowledgeBaseFileUpload'
            | 'disableTableCreation'
            | 'disableTableExport'
            | 'disableBulkFileDownload'
            | 'disablePersonalCredentials'
            | 'disableWorkspaceCreation'
            | 'hideOrgMemberDirectory'
            | 'disableCliAccess'
            | 'disableWebhookTriggers'
            | 'disableToolAutoApproval'
            | 'hideSandboxesTab'
            | 'disableOAuthAppAccess'
            | 'disableKnowledgeBaseExport'
            | 'disableComputerUse'
            | 'disableBrowserTelemetry'
            | 'disableBrowserSavedLogins'
        }
      | {
          kind: 'integration'
          id: string
        }
      | {
          kind: 'provider'
          id: string
        }
      | {
          kind: 'model'
          id: string
        }
      | {
          kind: 'tool'
          id: string
        }
      | {
          kind: 'knowledge_connector'
          id: string
        }
      | {
          kind: 'file_share_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'chat_deploy_auth'
          id: 'public' | 'password' | 'email' | 'sso'
        }
      | {
          kind: 'usage_limit'
          id: 'member'
        }
      | {
          kind: 'workspace_usage_limit'
          id: 'workspace'
        }
      | {
          kind: 'workspace_membership'
          id: 'member'
          permission: 'admin' | 'write' | 'read'
        }
    targetLabel: string
    reason: string
    status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
    decisionReason: string | null
    createdAt: string
    decidedAt: string | null
    groupName: string | null
    requester: {
      id: string
      name: string | null
      email: string
    }
    filedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    decidedBy: {
      kind: 'user' | 'organization_api_key'
      id: string | null
      name: string
    } | null
    context: {
      externalRef?: string
      reason?: string
      approvedBy?: string
      evidence?: Array<string>
    } | null
  }
  changes: Array<{
    configKey:
      | 'allowedIntegrations'
      | 'allowedModelProviders'
      | 'deniedModels'
      | 'deniedTools'
      | 'hideTraceSpans'
      | 'hideKnowledgeBaseTab'
      | 'hideTablesTab'
      | 'hideCopilot'
      | 'hideIntegrationsTab'
      | 'hideSecretsTab'
      | 'hideApiKeysTab'
      | 'hideInboxTab'
      | 'hideFilesTab'
      | 'disableMcpTools'
      | 'disableCustomTools'
      | 'disableSkills'
      | 'disableInvitations'
      | 'disablePublicApi'
      | 'disablePublicFileSharing'
      | 'allowedFileShareAuthTypes'
      | 'hideDeployApi'
      | 'hideDeployMcp'
      | 'hideDeployChatbot'
      | 'allowedChatDeployAuthTypes'
      | 'disablePersonalApiKeys'
      | 'disableLogExport'
      | 'hideCostInfo'
      | 'disableKnowledgeBaseCreation'
      | 'disableKnowledgeBaseFileUpload'
      | 'allowedKnowledgeConnectors'
      | 'disableTableCreation'
      | 'disableTableExport'
      | 'disableBulkFileDownload'
      | 'disablePersonalCredentials'
      | 'disableWorkspaceCreation'
      | 'hideOrgMemberDirectory'
      | 'disableCliAccess'
      | 'disableWebhookTriggers'
      | 'disableToolAutoApproval'
      | 'hideSandboxesTab'
      | 'disableOAuthAppAccess'
      | 'disableKnowledgeBaseExport'
      | 'deniedPartialAccessProjectIssues'
      | 'disableComputerUse'
      | 'allowedOAuthApps'
      | 'deniedModelVendors'
      | 'disableBrowserTelemetry'
      | 'disableBrowserSavedLogins'
    label: string
    before: boolean | Array<string> | null
    after: boolean | Array<string> | null
  }>
  impact: {
    memberCount: number
    workspaceCount: number
    workspaceNames: Array<string>
    truncated: boolean
  }
  fingerprint: string
  canApply: boolean
  unavailableReason: string | null
  resolutionKind: 'workspace_usage_limit'
  group: null
  currentLimitCredits: null
  workspaceBudget: {
    workspace: {
      id: string
      name: string
    }
    currentLimitCredits: number | null
    creditsUsed: number
    appliedLimitCredits: number | null
  }
}

export type PreviewOrganizationAccessRequestResponse = {
  data:
    | PreviewOrganizationAccessRequestResponseRef0
    | PreviewOrganizationAccessRequestResponseRef1
    | PreviewOrganizationAccessRequestResponseRef2
    | PreviewOrganizationAccessRequestResponseRef3
}

/** `POST /api/v2/workflows/import/preview` */
export type PreviewWorkflowImportQuery = Record<string, never>

type PreviewWorkflowImportBodyRef0 = string

export type PreviewWorkflowImportBody = {
  workspaceId: string
  workflow: string | Record<string, unknown>
  folderPath?: PreviewWorkflowImportBodyRef0
  name?: string
  description?: string
  mappings?: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
      | 'workflow'
    sourceId: string
    targetId: string | null
  }>
  bindings?: Array<{
    blockId: string
    subBlockKey: string
    valuePath?: Array<string | number>
    positions?: Array<number>
    encoding?: 'scalar' | 'array' | 'csv' | 'files' | 'environment'
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
      | 'workflow'
    targetId: string | null
  }>
  dependentValues?: Array<{
    blockId: string
    subBlockKey: string
    value: string
  }>
}

type PreviewWorkflowImportResponseRef0 = {
  previewFingerprint: string
  ready: boolean
  bindings: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
      | 'workflow'
    sourceId: string
    targetId: string | null
    required: boolean
    occurrence: {
      blockId: string
      subBlockKey: string
      valuePath: Array<string | number>
      positions?: Array<number>
      encoding: 'scalar' | 'array' | 'csv' | 'files' | 'environment'
    }
  }>
  unresolvedBindings: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
      | 'workflow'
    sourceId: string
    targetId: string | null
    required: boolean
    occurrence: {
      blockId: string
      subBlockKey: string
      valuePath: Array<string | number>
      positions?: Array<number>
      encoding: 'scalar' | 'array' | 'csv' | 'files' | 'environment'
    }
  }>
  configuration: Array<{
    blockId: string
    subBlockKey: string
    title: string
    required: boolean
    configured: boolean
    multiSelect?: boolean
    selectorKey?: string
    context: Record<string, string>
    requiresAuthentication: boolean
  }>
  unresolvedConfiguration: Array<{
    blockId: string
    subBlockKey: string
    title: string
    required: boolean
    configured: boolean
    multiSelect?: boolean
    selectorKey?: string
    context: Record<string, string>
    requiresAuthentication: boolean
  }>
  discovery: Array<{
    kind: string
    command: string
    humanAuthorizationMayBeRequired: boolean
  }>
}

export type PreviewWorkflowImportResponse = {
  data: PreviewWorkflowImportResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/preview` */
export type PreviewWorkspaceForkParams = {
  workspaceId: string
}

export type PreviewWorkspaceForkQuery = Record<string, never>

export type PreviewWorkspaceForkBody = {
  name?: string
  copy?: {
    files?: Array<string>
    tables?: Array<string>
    knowledgeBases?: Array<string>
    customTools?: Array<string>
    skills?: Array<string>
    mcpServers?: Array<string>
    workflowMcpServers?: Array<string>
  }
}

type PreviewWorkspaceForkResponseRef0 = {
  previewFingerprint: string
  sourceWorkspaceId: string
  workflows: Array<{
    sourceWorkflowId: string
    name: string
  }>
  selectedResourceCount: number
  draftOnly: true
}

export type PreviewWorkspaceForkResponse = {
  data: PreviewWorkspaceForkResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/pull/preview` */
export type PreviewWorkspacePullParams = {
  workspaceId: string
}

export type PreviewWorkspacePullQuery = Record<string, never>

export type PreviewWorkspacePullBody = {
  otherWorkspaceId: string
  mappings?: Array<{
    resourceType:
      | 'oauth_credential'
      | 'service_account_credential'
      | 'env_var'
      | 'table'
      | 'knowledge_base'
      | 'file'
      | 'file_folder'
      | 'mcp_server'
      | 'custom_block'
      | 'custom_tool'
      | 'skill'
      | 'sandbox'
    sourceId: string
    targetId: string | null
  }>
  dependentValues?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    value: string
  }>
  copyResources?: {
    knowledgeBases?: Array<string>
    tables?: Array<string>
    customTools?: Array<string>
    skills?: Array<string>
    files?: Array<string>
    mcpServers?: Array<string>
  }
  dropReferences?: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
    sourceId: string
  }>
  triggerMappings?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    adoptPath: string | null
  }>
}

type PreviewWorkspacePullResponseRef0 = {
  previewFingerprint: string
  sourceWorkspaceId: string
  targetWorkspaceId: string
  ready: boolean
  workflows: Array<{
    action: 'create' | 'replace' | 'archive'
    sourceWorkflowId?: string
    targetWorkflowId?: string
    name: string
    comparison?:
      | {
          status: 'available'
          base: {
            id: string
            version: number
          }
          target: {
            id: string
            version: number
          }
        }
      | {
          status: 'unavailable'
          reason: 'new_workflow' | 'no_baseline' | 'missing_baseline'
          target: {
            id: string
            version: number
          }
        }
  }>
  unresolvedBindings: Array<{
    kind: string
    sourceId: string
    blockName?: string
    reason?: string
  }>
  configuration: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    title: string
    required: boolean
    currentValue: string
    multiSelect?: boolean
    selectorKey?: string
    discoveryWorkspaceId: string
    context: Record<string, string>
    parentKind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
    parentSourceId: string
    parentContextKey?: string
  }>
  excludedTargets: Array<{
    id: string
    name: string
  }>
  triggerSlots: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    blockName: string
    workflowName: string
    ownPath: string | null
    adoptablePaths: Array<string>
    defaultAdoptPath: string | null
  }>
  triggerUrlChanges: Array<{
    workflowName: string
    path: string
  }>
}

export type PreviewWorkspacePullResponse = {
  data: PreviewWorkspacePullResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/push/preview` */
export type PreviewWorkspacePushParams = {
  workspaceId: string
}

export type PreviewWorkspacePushQuery = Record<string, never>

export type PreviewWorkspacePushBody = {
  otherWorkspaceId: string
  mappings?: Array<{
    resourceType:
      | 'oauth_credential'
      | 'service_account_credential'
      | 'env_var'
      | 'table'
      | 'knowledge_base'
      | 'file'
      | 'file_folder'
      | 'mcp_server'
      | 'custom_block'
      | 'custom_tool'
      | 'skill'
      | 'sandbox'
    sourceId: string
    targetId: string | null
  }>
  dependentValues?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    value: string
  }>
  copyResources?: {
    knowledgeBases?: Array<string>
    tables?: Array<string>
    customTools?: Array<string>
    skills?: Array<string>
    files?: Array<string>
    mcpServers?: Array<string>
  }
  dropReferences?: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
    sourceId: string
  }>
  triggerMappings?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    adoptPath: string | null
  }>
}

type PreviewWorkspacePushResponseRef0 = {
  previewFingerprint: string
  sourceWorkspaceId: string
  targetWorkspaceId: string
  ready: boolean
  workflows: Array<{
    action: 'create' | 'replace' | 'archive'
    sourceWorkflowId?: string
    targetWorkflowId?: string
    name: string
    comparison?:
      | {
          status: 'available'
          base: {
            id: string
            version: number
          }
          target: {
            id: string
            version: number
          }
        }
      | {
          status: 'unavailable'
          reason: 'new_workflow' | 'no_baseline' | 'missing_baseline'
          target: {
            id: string
            version: number
          }
        }
  }>
  unresolvedBindings: Array<{
    kind: string
    sourceId: string
    blockName?: string
    reason?: string
  }>
  configuration: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    title: string
    required: boolean
    currentValue: string
    multiSelect?: boolean
    selectorKey?: string
    discoveryWorkspaceId: string
    context: Record<string, string>
    parentKind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
    parentSourceId: string
    parentContextKey?: string
  }>
  excludedTargets: Array<{
    id: string
    name: string
  }>
  triggerSlots: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    blockName: string
    workflowName: string
    ownPath: string | null
    adoptablePaths: Array<string>
    defaultAdoptPath: string | null
  }>
  triggerUrlChanges: Array<{
    workflowName: string
    path: string
  }>
}

export type PreviewWorkspacePushResponse = {
  data: PreviewWorkspacePushResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/pull` */
export type PullWorkspaceParams = {
  workspaceId: string
}

export type PullWorkspaceQuery = Record<string, never>

export type PullWorkspaceBody = {
  otherWorkspaceId: string
  mappings?: Array<{
    resourceType:
      | 'oauth_credential'
      | 'service_account_credential'
      | 'env_var'
      | 'table'
      | 'knowledge_base'
      | 'file'
      | 'file_folder'
      | 'mcp_server'
      | 'custom_block'
      | 'custom_tool'
      | 'skill'
      | 'sandbox'
    sourceId: string
    targetId: string | null
  }>
  dependentValues?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    value: string
  }>
  copyResources?: {
    knowledgeBases?: Array<string>
    tables?: Array<string>
    customTools?: Array<string>
    skills?: Array<string>
    files?: Array<string>
    mcpServers?: Array<string>
  }
  dropReferences?: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
    sourceId: string
  }>
  triggerMappings?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    adoptPath: string | null
  }>
  requestId: string
  previewFingerprint: string
  confirm: true
}

type PullWorkspaceResponseRef0 = {
  operationId: string
  requestId: string
  workspaceId: string
  kind: 'workflow_import' | 'workspace_fork' | 'workspace_push' | 'workspace_pull'
  applied: true
  status:
    'processing' | 'completed' | 'completed_with_warnings' | 'requires_configuration' | 'failed'
  resourceIds: Array<string>
  issues: Array<{
    code: string
    message: string
    workflowId?: string
    blockId?: string
    subBlockKey?: string
  }>
  idMap?: Record<string, string>
  deploymentOperationIds?: Array<string>
  deployments?: Array<{
    operationId: string
    workflowId: string
    version: number
    status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
    ready: boolean
    pendingComponents: Array<string>
  }>
  triggerUrlChanges?: Array<{
    workflowName: string
    path: string
  }>
  backgroundWorkId?: string
  copyProgress?: {
    status: 'pending' | 'completed' | 'failed'
    copied: number
    failed: number
  }
}

export type PullWorkspaceResponse = {
  data: PullWorkspaceResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/push` */
export type PushWorkspaceParams = {
  workspaceId: string
}

export type PushWorkspaceQuery = Record<string, never>

export type PushWorkspaceBody = {
  otherWorkspaceId: string
  mappings?: Array<{
    resourceType:
      | 'oauth_credential'
      | 'service_account_credential'
      | 'env_var'
      | 'table'
      | 'knowledge_base'
      | 'file'
      | 'file_folder'
      | 'mcp_server'
      | 'custom_block'
      | 'custom_tool'
      | 'skill'
      | 'sandbox'
    sourceId: string
    targetId: string | null
  }>
  dependentValues?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    value: string
  }>
  copyResources?: {
    knowledgeBases?: Array<string>
    tables?: Array<string>
    customTools?: Array<string>
    skills?: Array<string>
    files?: Array<string>
    mcpServers?: Array<string>
  }
  dropReferences?: Array<{
    kind:
      | 'credential'
      | 'env-var'
      | 'knowledge-base'
      | 'knowledge-document'
      | 'table'
      | 'file'
      | 'file-folder'
      | 'mcp-server'
      | 'custom-tool'
      | 'custom-block'
      | 'skill'
      | 'sandbox'
    sourceId: string
  }>
  triggerMappings?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    adoptPath: string | null
  }>
  requestId: string
  previewFingerprint: string
  confirm: true
}

type PushWorkspaceResponseRef0 = {
  operationId: string
  requestId: string
  workspaceId: string
  kind: 'workflow_import' | 'workspace_fork' | 'workspace_push' | 'workspace_pull'
  applied: true
  status:
    'processing' | 'completed' | 'completed_with_warnings' | 'requires_configuration' | 'failed'
  resourceIds: Array<string>
  issues: Array<{
    code: string
    message: string
    workflowId?: string
    blockId?: string
    subBlockKey?: string
  }>
  idMap?: Record<string, string>
  deploymentOperationIds?: Array<string>
  deployments?: Array<{
    operationId: string
    workflowId: string
    version: number
    status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
    ready: boolean
    pendingComponents: Array<string>
  }>
  triggerUrlChanges?: Array<{
    workflowName: string
    path: string
  }>
  backgroundWorkId?: string
  copyProgress?: {
    status: 'pending' | 'completed' | 'failed'
    copied: number
    failed: number
  }
}

export type PushWorkspaceResponse = {
  data: PushWorkspaceResponseRef0
}

/** `PUT /api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/[importId]/parts/[partNumber]` */
export type PutSourcePermissionImportPartParams = {
  organizationId: string
  sourceId: string
  importId: string
  partNumber: number
}

export type PutSourcePermissionImportPartQuery = Record<string, never>

export type PutSourcePermissionImportPartBody = {
  field: 'userMapping' | 'projectPermissions'
  content: string
}

export type PutSourcePermissionImportPartResponse = {
  data: {
    nextPart: number
  }
}

/** `POST /api/v2/tables/[tableId]/query` */
export type QueryRowsParams = {
  tableId: string
}

export type QueryRowsQuery = Record<string, never>

type QueryRowsBodyRef0 =
  | {
      all: Array<
        | QueryRowsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | QueryRowsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type QueryRowsBody = {
  workspaceId: string
  predicate?: QueryRowsBodyRef0
  sort?: Array<{
    field: string
    direction: 'asc' | 'desc'
  }>
  limit?: number
  cursor?: string
  includeRunState?: boolean
}

type QueryRowsResponseRef0 = {
  id: string
  data: QueryRowsResponseRef1
  runState?: { [key: string]: QueryRowsResponseRef2 }
  createdAt: string
  updatedAt: string
}

type QueryRowsResponseRef1 = Record<string, unknown>

type QueryRowsResponseRef2 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

export type QueryRowsResponse = {
  data: Array<QueryRowsResponseRef0>
  nextCursor: string | null
}

/** `POST /api/v2/tables/[tableId]/query/count` */
export type QueryRowsCountParams = {
  tableId: string
}

export type QueryRowsCountQuery = Record<string, never>

type QueryRowsCountBodyRef0 =
  | {
      all: Array<
        | QueryRowsCountBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | QueryRowsCountBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type QueryRowsCountBody = {
  workspaceId: string
  predicate?: QueryRowsCountBodyRef0
}

type QueryRowsCountResponseRef0 = {
  totalCount: number
}

export type QueryRowsCountResponse = {
  data: QueryRowsCountResponseRef0
}

/** `GET /api/v2/files/[fileId]/text` */
export type ReadFileTextParams = {
  fileId: string
}

export type ReadFileTextQuery = {
  workspaceId: string
  maxBytes?: number
  offset?: number
  limit?: number
}

type ReadFileTextResponseRef0 = {
  fileId: string
  name: string
  path: string
  type: string
  text: string
  truncated: boolean
  degraded: boolean
  degradedReason: string | null
  charCount: number
  byteCount: number
  lineRange?: {
    offset: number
    lineCount: number
    totalLines: number
    totalLinesExact: boolean
  }
}

export type ReadFileTextResponse = {
  data: ReadFileTextResponseRef0
}

/** `GET /api/v2/files/[fileId]/versions/[version]/text` */
export type ReadFileVersionTextParams = {
  fileId: string
  version: number
}

export type ReadFileVersionTextQuery = {
  workspaceId: string
  maxBytes?: number
  offset?: number
  limit?: number
}

type ReadFileVersionTextResponseRef0 = {
  fileId: string
  name: string
  path: string
  type: string
  text: string
  truncated: boolean
  degraded: boolean
  degradedReason: string | null
  charCount: number
  byteCount: number
  lineRange?: {
    offset: number
    lineCount: number
    totalLines: number
    totalLinesExact: boolean
  }
  version: number
}

export type ReadFileVersionTextResponse = {
  data: ReadFileVersionTextResponseRef0
}

/** `GET /api/v2/organizations/[organizationId]/meetings/[meetingId]/transcript` */
export type ReadMeetingTranscriptParams = {
  organizationId: string
  meetingId: string
}

export type ReadMeetingTranscriptQuery = {
  limit?: number
  cursor?: string
}

type ReadMeetingTranscriptResponseRef0 = {
  lineNumber: number
  kind: 'speech' | 'gap'
  source: 'owner_microphone' | 'others'
  speakerLabel: string | null
  speakerName: string | null
  text: string
  startMs: number
  endMs: number
}

export type ReadMeetingTranscriptResponse = {
  data: Array<ReadMeetingTranscriptResponseRef0>
  nextCursor: string | null
}

/** `GET /api/v2/projects/[projectId]/files/[fileId]/content` */
export type ReadProjectFileContentParams = {
  projectId: string
  fileId: string
}

export type ReadProjectFileContentQuery = Record<string, never>

/** Non-JSON response (`binary`). */
export type ReadProjectFileContentResponse = never

/** `GET /api/v2/projects/[projectId]/files/[fileId]/versions/[version]/content` */
export type ReadProjectFileVersionContentParams = {
  projectId: string
  fileId: string
  version: number
}

export type ReadProjectFileVersionContentQuery = Record<string, never>

/** Non-JSON response (`binary`). */
export type ReadProjectFileVersionContentResponse = never

/** `POST /api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries/[deliveryId]/redeliver` */
export type RedeliverOrganizationWebhookParams = {
  organizationId: string
  webhookId: string
  deliveryId: string
}

export type RedeliverOrganizationWebhookQuery = Record<string, never>

export type RedeliverOrganizationWebhookBody = Record<string, never>

type RedeliverOrganizationWebhookResponseRef0 = {
  id: string
  eventId: string
  eventType:
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  status: 'pending' | 'succeeded' | 'failed' | 'cancelled'
  attempts: number
  nextAttemptAt: string | null
  expiresAt: string
  lastAttemptAt: string | null
  lastResponseStatus: number | null
  lastError: string | null
  completedAt: string | null
  redeliveryOfId: string | null
  createdAt: string
}

export type RedeliverOrganizationWebhookResponse = {
  data: RedeliverOrganizationWebhookResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/refresh` */
export type RefreshCustomSearchSourceToolsParams = {
  organizationId: string
  sourceId: string
}

export type RefreshCustomSearchSourceToolsQuery = Record<string, never>

export type RefreshCustomSearchSourceToolsResponse = {
  data: {
    id: string
    refreshed: true
  }
}

/** `PATCH /api/v2/files/folders` */
export type RelocateFileFolderQuery = Record<string, never>

type RelocateFileFolderBodyRef0 = string

type RelocateFileFolderBodyRef1 = string

export type RelocateFileFolderBody = {
  workspaceId: string
  path: RelocateFileFolderBodyRef0
  destinationPath: RelocateFileFolderBodyRef1
}

type RelocateFileFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type RelocateFileFolderResponse = {
  data: RelocateFileFolderResponseRef0
}

/** `PATCH /api/v2/knowledge/folders` */
export type RelocateKnowledgeFolderQuery = Record<string, never>

type RelocateKnowledgeFolderBodyRef0 = string

type RelocateKnowledgeFolderBodyRef1 = string

export type RelocateKnowledgeFolderBody = {
  workspaceId: string
  path: RelocateKnowledgeFolderBodyRef0
  destinationPath: RelocateKnowledgeFolderBodyRef1
}

type RelocateKnowledgeFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type RelocateKnowledgeFolderResponse = {
  data: RelocateKnowledgeFolderResponseRef0
}

/** `PATCH /api/v2/tables/folders` */
export type RelocateTableFolderQuery = Record<string, never>

type RelocateTableFolderBodyRef0 = string

type RelocateTableFolderBodyRef1 = string

export type RelocateTableFolderBody = {
  workspaceId: string
  path: RelocateTableFolderBodyRef0
  destinationPath: RelocateTableFolderBodyRef1
}

type RelocateTableFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

export type RelocateTableFolderResponse = {
  data: RelocateTableFolderResponseRef0
}

/** `PATCH /api/v2/workflows/folders` */
export type RelocateWorkflowFolderQuery = Record<string, never>

type RelocateWorkflowFolderBodyRef0 = string

type RelocateWorkflowFolderBodyRef1 = string

export type RelocateWorkflowFolderBody = {
  workspaceId: string
  path: RelocateWorkflowFolderBodyRef0
  destinationPath: RelocateWorkflowFolderBodyRef1
}

type RelocateWorkflowFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
  locked: boolean
}

export type RelocateWorkflowFolderResponse = {
  data: RelocateWorkflowFolderResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/access-grants/[grantId]/members/[userId]` */
export type RemoveAccessGrantMemberParams = {
  organizationId: string
  grantId: string
  userId: string
}

export type RemoveAccessGrantMemberQuery = Record<string, never>

type RemoveAccessGrantMemberResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
  members: Array<{
    userId: string
    name: string | null
    email: string
    endsAt: string | null
    addedBy: string | null
    createdAt: string
  }>
}

export type RemoveAccessGrantMemberResponse = {
  data: RemoveAccessGrantMemberResponseRef0
}

/** `DELETE /api/v2/credentials/[credentialId]/members/[userId]` */
export type RemoveCredentialMemberParams = {
  credentialId: string
  userId: string
}

export type RemoveCredentialMemberQuery = {
  workspaceId: string
}

export type RemoveCredentialMemberResponse = {
  data: {
    userId: string
    revoked: true
  }
}

/** `DELETE /api/v2/organizations/[organizationId]/domains/[domainId]` */
export type RemoveOrganizationDomainParams = {
  organizationId: string
  domainId: string
}

export type RemoveOrganizationDomainQuery = Record<string, never>

export type RemoveOrganizationDomainResponse = {
  data: {
    id: string
    deleted: true
  }
}

/** `DELETE /api/v2/organizations/[organizationId]/members/[userId]` */
export type RemoveOrganizationMemberParams = {
  organizationId: string
  userId: string
}

export type RemoveOrganizationMemberQuery = Record<string, never>

type RemoveOrganizationMemberResponseRef0 = {
  userId: string
  deleted: true
}

export type RemoveOrganizationMemberResponse = {
  data: RemoveOrganizationMemberResponseRef0
}

/** `DELETE /api/v2/workspaces/[workspaceId]/members/[userId]` */
export type RemoveWorkspaceMemberParams = {
  workspaceId: string
  userId: string
}

export type RemoveWorkspaceMemberQuery = Record<string, never>

export type RemoveWorkspaceMemberBody = {
  context?: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  }
}

type RemoveWorkspaceMemberResponseRef0 = {
  userId: string
  deleted: true
  organizationMembershipRemoved: boolean
}

export type RemoveWorkspaceMemberResponse = {
  data: RemoveWorkspaceMemberResponseRef0
}

/** `PATCH /api/v2/files/[fileId]` */
export type RenameFileParams = {
  fileId: string
}

export type RenameFileQuery = Record<string, never>

export type RenameFileBody = {
  workspaceId: string
  name: string
}

type RenameFileResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

export type RenameFileResponse = {
  data: RenameFileResponseRef0
}

/** `PATCH /api/v2/projects/[projectId]/files/[fileId]` */
export type RenameProjectFileParams = {
  projectId: string
  fileId: string
}

export type RenameProjectFileQuery = Record<string, never>

export type RenameProjectFileBody = {
  name: string
}

type RenameProjectFileResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

export type RenameProjectFileResponse = {
  data: RenameProjectFileResponseRef0
}

/** `PUT /api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions` */
export type ReplaceSearchSourcePermissionsParams = {
  organizationId: string
  sourceId: string
}

export type ReplaceSearchSourcePermissionsQuery = Record<string, never>

export type ReplaceSearchSourcePermissionsBody = {
  discoveryId?: string
  expectedRevision: number
  permissions: {
    provider: 'gitlab'
    userMapping: {
      filename: string
      content: string
    }
    projectPermissions: {
      filename: string
      content: string
    }
  }
}

type ReplaceSearchSourcePermissionsResponseRef0 = {
  revision: number
}

export type ReplaceSearchSourcePermissionsResponse = {
  data: ReplaceSearchSourcePermissionsResponseRef0
}

/** `PUT /api/v2/workflows/[workflowId]/deployments/chat` */
export type ReplaceWorkflowChatDeploymentParams = {
  workflowId: string
}

export type ReplaceWorkflowChatDeploymentQuery = Record<string, never>

type ReplaceWorkflowChatDeploymentBodyRef0 = {
  primaryColor?: string
  welcomeMessage?: string
  imageUrl?: string
}

type ReplaceWorkflowChatDeploymentBodyRef1 = {
  workflowId?: string
  blockId: string
  path: string
}

export type ReplaceWorkflowChatDeploymentBody = {
  identifier: string
  title: string
  description?: string
  customizations?: ReplaceWorkflowChatDeploymentBodyRef0
  authType?: 'public' | 'password' | 'email' | 'sso'
  password?: string
  allowedEmails?: Array<string>
  outputConfigs?: Array<ReplaceWorkflowChatDeploymentBodyRef1>
  includeThinking?: boolean
  includeToolCalls?: boolean
}

type ReplaceWorkflowChatDeploymentResponseRef0 = {
  primaryColor?: string
  welcomeMessage?: string
  imageUrl?: string
}

type ReplaceWorkflowChatDeploymentResponseRef1 = {
  workflowId?: string
  blockId: string
  path: string
}

type ReplaceWorkflowChatDeploymentResponseRef2 = {
  id: string
  workflowId: string
  workspaceId: string
  identifier: string
  url: string
  title: string
  description: string
  isActive: boolean
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
  customizations: ReplaceWorkflowChatDeploymentResponseRef0
  outputConfigs: Array<ReplaceWorkflowChatDeploymentResponseRef1>
  includeThinking: boolean
  includeToolCalls: boolean
  createdAt: string
  updatedAt: string
}

export type ReplaceWorkflowChatDeploymentResponse = {
  data: ReplaceWorkflowChatDeploymentResponseRef2
}

/** `PUT /api/v2/workflows/[workflowId]/state` */
export type ReplaceWorkflowStateParams = {
  workflowId: string
}

export type ReplaceWorkflowStateQuery = {
  dry?: boolean
  dryRun?: boolean
}

type ReplaceWorkflowStateBodyRef0 = {
  id: string
  type: string
  name: string
  position: {
    x: number
    y: number
  }
  subBlocks: Record<
    string,
    {
      id: string
      type: string
      value: unknown
    }
  >
  outputs: Record<string, unknown>
  enabled: boolean
  horizontalHandles?: boolean
  height?: number
  advancedMode?: boolean
  errorEnabled?: boolean
  retry?: {
    enabled: boolean
    maxTries: number
    waitBetweenTriesMs: number
  }
  triggerMode?: boolean
  data?: {
    parentId?: string
    extent?: 'parent'
    width?: number
    height?: number
    collection?: unknown
    count?: number
    loopType?: 'for' | 'forEach' | 'while' | 'doWhile'
    whileCondition?: string
    doWhileCondition?: string
    parallelType?: 'collection' | 'count'
    batchSize?: number
    type?: string
    canonicalModes?: Record<string, 'basic' | 'advanced'>
  }
  locked?: boolean
}

type ReplaceWorkflowStateBodyRef1 = {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
  type?: string
}

type ReplaceWorkflowStateBodyRef2 = {
  id: string
  nodes: Array<string>
  iterations: number
  loopType: 'for' | 'forEach' | 'while' | 'doWhile'
  forEachItems?: Array<unknown> | Record<string, unknown> | string
  whileCondition?: string
  doWhileCondition?: string
  enabled?: boolean
  locked?: boolean
}

type ReplaceWorkflowStateBodyRef3 = {
  id: string
  nodes: Array<string>
  distribution?: Array<unknown> | Record<string, unknown> | string
  count?: number
  parallelType?: 'count' | 'collection'
  batchSize?: number
  enabled?: boolean
  locked?: boolean
}

type ReplaceWorkflowStateBodyRef4 = {
  id: string
  name: string
  type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'plain'
  value: unknown
}

export type ReplaceWorkflowStateBody = {
  blocks: { [key: string]: ReplaceWorkflowStateBodyRef0 }
  edges: Array<ReplaceWorkflowStateBodyRef1>
  loops?: { [key: string]: ReplaceWorkflowStateBodyRef2 }
  parallels?: { [key: string]: ReplaceWorkflowStateBodyRef3 }
  variables?: { [key: string]: ReplaceWorkflowStateBodyRef4 }
}

type ReplaceWorkflowStateResponseRef0 = {
  sources: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  sinks: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  orphanBlocks: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
  }>
  emptyOutgoingPorts: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    handle: string
    label: string
  }>
  invalidBranchPorts: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    sourceHandle: string
    reason: string
  }>
  invalidConnectionTargets: Array<{
    sourceBlockId: string
    sourceBlockName: string | null
    sourceHandle: string | null
    targetBlockId: string
    reason: string
  }>
  fieldIssues: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    missingRequiredFields: Array<string>
    inactiveModeValues: Array<{
      canonicalId: string
      activeMemberId: string | null
      inactiveMemberId: string
      kind: 'credential' | 'resource' | 'other'
    }>
  }>
  unresolvedReferences: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    field: string
    value: string | Array<string>
    kind:
      | 'credential'
      | 'resource'
      | 'custom-tool'
      | 'mcp-tool'
      | 'skill'
      | 'block-output'
      | 'child-result'
    reason: string
  }>
  tableFieldIssues: Array<{
    blockId: string
    blockName: string | null
    blockType: string | null
    field: string
    tableName: string
  }>
  manualRunIssue: {
    reason: 'no-trigger' | 'multiple-api-triggers' | 'trigger-not-connected'
    message: string
    blockId: string | null
    blockName: string | null
    blockType: string | null
  } | null
  notes: Array<string>
}

type ReplaceWorkflowStateResponseRef1 = {
  id: string
  warnings: Array<string>
  needsRedeployment: boolean
  lint: ReplaceWorkflowStateResponseRef0
  dry: boolean
  dryRun: boolean
}

export type ReplaceWorkflowStateResponse = {
  data: ReplaceWorkflowStateResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/invitations/[invitationId]/resend` */
export type ResendOrganizationInvitationParams = {
  organizationId: string
  invitationId: string
}

export type ResendOrganizationInvitationQuery = Record<string, never>

export type ResendOrganizationInvitationBody = Record<string, never>

type ResendOrganizationInvitationResponseRef0 = {
  id: string
  organizationId: string
  email: string
  role: 'member' | 'admin'
  seatClass: 'platform' | 'search'
  kind: 'organization' | 'workspace'
  membershipIntent: 'internal' | 'external'
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired'
  createdAt: string
  expiresAt: string
}

export type ResendOrganizationInvitationResponse = {
  data: ResendOrganizationInvitationResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/access-requests/[requestId]/resolve` */
export type ResolveOrganizationAccessRequestParams = {
  organizationId: string
  requestId: string
}

export type ResolveOrganizationAccessRequestQuery = Record<string, never>

export type ResolveOrganizationAccessRequestBody =
  | {
      action: 'apply'
      expectedFingerprint: string
      newLimitCredits?: number
      permission?: 'admin' | 'write' | 'read'
      newWorkspaceLimitCredits?: number
      outcome?: 'grant' | 'policy'
      endsAt?: string
    }
  | {
      action: 'decline'
      reason: string
    }

type ResolveOrganizationAccessRequestResponseRef0 = {
  id: string
  organizationId: string
  workspaceId: string | null
  target:
    | {
        kind: 'feature'
        configKey:
          | 'hideTraceSpans'
          | 'hideKnowledgeBaseTab'
          | 'hideTablesTab'
          | 'hideCopilot'
          | 'hideIntegrationsTab'
          | 'hideSecretsTab'
          | 'hideApiKeysTab'
          | 'hideInboxTab'
          | 'hideFilesTab'
          | 'disableMcpTools'
          | 'disableCustomTools'
          | 'disableSkills'
          | 'disableInvitations'
          | 'disablePublicApi'
          | 'disablePublicFileSharing'
          | 'hideDeployApi'
          | 'hideDeployMcp'
          | 'hideDeployChatbot'
          | 'disablePersonalApiKeys'
          | 'disableLogExport'
          | 'hideCostInfo'
          | 'disableKnowledgeBaseCreation'
          | 'disableKnowledgeBaseFileUpload'
          | 'disableTableCreation'
          | 'disableTableExport'
          | 'disableBulkFileDownload'
          | 'disablePersonalCredentials'
          | 'disableWorkspaceCreation'
          | 'hideOrgMemberDirectory'
          | 'disableCliAccess'
          | 'disableWebhookTriggers'
          | 'disableToolAutoApproval'
          | 'hideSandboxesTab'
          | 'disableOAuthAppAccess'
          | 'disableKnowledgeBaseExport'
          | 'disableComputerUse'
          | 'disableBrowserTelemetry'
          | 'disableBrowserSavedLogins'
      }
    | {
        kind: 'integration'
        id: string
      }
    | {
        kind: 'provider'
        id: string
      }
    | {
        kind: 'model'
        id: string
      }
    | {
        kind: 'tool'
        id: string
      }
    | {
        kind: 'knowledge_connector'
        id: string
      }
    | {
        kind: 'file_share_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'chat_deploy_auth'
        id: 'public' | 'password' | 'email' | 'sso'
      }
    | {
        kind: 'usage_limit'
        id: 'member'
      }
    | {
        kind: 'workspace_usage_limit'
        id: 'workspace'
      }
    | {
        kind: 'workspace_membership'
        id: 'member'
        permission: 'admin' | 'write' | 'read'
      }
  targetLabel: string
  reason: string
  status: 'pending' | 'fulfilled' | 'declined' | 'cancelled' | 'closed'
  decisionReason: string | null
  createdAt: string
  decidedAt: string | null
  groupName: string | null
  requester: {
    id: string
    name: string | null
    email: string
  }
  filedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  decidedBy: {
    kind: 'user' | 'organization_api_key'
    id: string | null
    name: string
  } | null
  context: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  } | null
}

export type ResolveOrganizationAccessRequestResponse = {
  data: ResolveOrganizationAccessRequestResponseRef0
}

/** `POST /api/v2/files/[fileId]/restore` */
export type RestoreFileParams = {
  fileId: string
}

export type RestoreFileQuery = Record<string, never>

export type RestoreFileBody = {
  workspaceId: string
}

type RestoreFileResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

export type RestoreFileResponse = {
  data: RestoreFileResponseRef0
}

/** `POST /api/v2/files/folders/restore` */
export type RestoreFileFolderQuery = Record<string, never>

type RestoreFileFolderBodyRef0 = string

export type RestoreFileFolderBody = {
  workspaceId: string
  path: RestoreFileFolderBodyRef0
}

type RestoreFileFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

type RestoreFileFolderResponseRef1 = {
  folder: RestoreFileFolderResponseRef0
  restoredItems: {
    files: number
    folders: number
  }
}

export type RestoreFileFolderResponse = {
  data: RestoreFileFolderResponseRef1
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/restore` */
export type RestoreKnowledgeBaseParams = {
  knowledgeBaseId: string
}

export type RestoreKnowledgeBaseQuery = Record<string, never>

export type RestoreKnowledgeBaseBody = {
  workspaceId: string
}

type RestoreKnowledgeBaseResponseRef0 = {
  maxSize: number
  minSize: number
  overlap: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
  [key: string]: unknown
}

type RestoreKnowledgeBaseResponseRef1 = {
  id: string
  name: string
  description: string | null
  tokenCount: number
  embeddingModel: string
  embeddingDimension: number
  chunkingConfig: RestoreKnowledgeBaseResponseRef0
  docCount?: number
  connectorTypes?: Array<string>
  createdAt: string
  updatedAt: string
  webUrl: string
  ownerEmail: string
  folderPath: string
  deletedAt: string | null
}

export type RestoreKnowledgeBaseResponse = {
  data: RestoreKnowledgeBaseResponseRef1
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/restore` */
export type RestoreKnowledgeConnectorParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type RestoreKnowledgeConnectorQuery = Record<string, never>

export type RestoreKnowledgeConnectorBody = {
  workspaceId: string
}

type RestoreKnowledgeConnectorResponseRef0 = {
  id: string
  restored: true
  status: string
}

export type RestoreKnowledgeConnectorResponse = {
  data: RestoreKnowledgeConnectorResponseRef0
}

/** `POST /api/v2/projects/[projectId]/files/[fileId]/restore` */
export type RestoreProjectFileParams = {
  projectId: string
  fileId: string
}

export type RestoreProjectFileQuery = Record<string, never>

export type RestoreProjectFileBody = Record<string, never>

type RestoreProjectFileResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

export type RestoreProjectFileResponse = {
  data: RestoreProjectFileResponseRef0
}

/** `POST /api/v2/projects/[projectId]/files/folders/[folderId]/restore` */
export type RestoreProjectFileFolderParams = {
  projectId: string
  folderId: string
}

export type RestoreProjectFileFolderQuery = Record<string, never>

export type RestoreProjectFileFolderBody = Record<string, never>

export type RestoreProjectFileFolderResponse = {
  data: {
    folder: {
      id: string
      userId: string
      name: string
      parentId: string | null
      path: string
      sortOrder: number
      deletedAt: string | null
      createdAt: string
      updatedAt: string
      owner: {
        entityType: 'project'
        entityId: string
      }
    }
    restoredItems: {
      files: number
      folders: number
    }
  }
}

/** `POST /api/v2/tables/[tableId]/restore` */
export type RestoreTableParams = {
  tableId: string
}

export type RestoreTableQuery = Record<string, never>

export type RestoreTableBody = {
  workspaceId: string
}

type RestoreTableResponseRef0 = {
  id: string | null
  type: 'import' | 'delete' | 'export' | 'backfill' | 'update' | null
  status: 'running' | 'ready' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
}

type RestoreTableResponseRef1 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  ownerEmail: string
  schema: {
    columns: Array<{
      id?: string
      name: string
      type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
      required: boolean
      unique: boolean
      workflowGroupId?: string
      options?: Array<{
        id: string
        name: string
      }>
      multiple?: boolean
      currencyCode?: string
    }>
  }
  rowCount: number
  maxRows: number
  folderPath: string
  locks: {
    schemaLocked: boolean
    insertLocked: boolean
    updateLocked: boolean
    deleteLocked: boolean
  }
  job: RestoreTableResponseRef0 | null
  createdAt: string
  updatedAt: string
}

export type RestoreTableResponse = {
  data: RestoreTableResponseRef1
}

/** `POST /api/v2/tables/folders/restore` */
export type RestoreTableFolderQuery = Record<string, never>

type RestoreTableFolderBodyRef0 = string

export type RestoreTableFolderBody = {
  workspaceId: string
  path: RestoreTableFolderBodyRef0
}

type RestoreTableFolderResponseRef0 = {
  name: string
  path: string
  parentPath: string
  createdAt: string
  updatedAt: string
}

type RestoreTableFolderResponseRef1 = {
  folder: RestoreTableFolderResponseRef0
  restoredItems: {
    folders: number
    tables: number
  }
}

export type RestoreTableFolderResponse = {
  data: RestoreTableFolderResponseRef1
}

/** `POST /api/v2/workflows/[workflowId]/restore` */
export type RestoreWorkflowParams = {
  workflowId: string
}

export type RestoreWorkflowQuery = Record<string, never>

type RestoreWorkflowResponseRef0 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  folderPath: string
  workspaceId: string
  isDeployed: boolean
  deployedAt: string | null
  runCount: number
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
}

export type RestoreWorkflowResponse = {
  data: RestoreWorkflowResponseRef0
}

/** `POST /api/v2/workflows/[workflowId]/runs/[runId]/resume` */
export type ResumeWorkflowParams = {
  workflowId: string
  runId: string
}

export type ResumeWorkflowQuery = Record<string, never>

export type ResumeWorkflowBody = {
  contextId: string
  input?: unknown
}

type ResumeWorkflowResponseRef0 = {
  runId: string
  workflowId: string
  status: 'completed' | 'failed' | 'paused' | 'cancelled'
  output: unknown
  blockOutputs: Record<string, unknown> | null
  error: {
    message: string
    code:
      | 'TIMEOUT'
      | 'CANCELLED'
      | 'USAGE_LIMIT_EXCEEDED'
      | 'INVALID_INPUT'
      | 'BLOCK_EXECUTION_FAILED'
      | 'CHILD_WORKFLOW_FAILED'
      | 'EXECUTION_FAILED'
    blockId?: string
    blockName?: string
    blockType?: string
  } | null
  startedAt?: string
  endedAt?: string
  durationMs?: number
  paused: {
    runId: string
    points: Array<{
      contextId: string
      kind: 'human' | 'time'
      status: 'paused' | 'queued' | 'resuming' | 'resumed' | 'failed'
    }>
  } | null
}

type ResumeWorkflowResponseRef1 = {
  runId: string
  statusUrl: string
  queuePosition?: number
}

export type ResumeWorkflowResponse =
  | {
      data: ResumeWorkflowResponseRef0
    }
  | {
      data: ResumeWorkflowResponseRef1
    }

/** `POST /api/v2/files/[fileId]/versions/[version]/revert` */
export type RevertFileVersionParams = {
  fileId: string
  version: number
}

export type RevertFileVersionQuery = Record<string, never>

export type RevertFileVersionBody = {
  workspaceId: string
  expectedCurrentVersion?: number
  expectedRevision?: string
}

type RevertFileVersionResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
}

type RevertFileVersionResponseRef1 = {
  fileId: string
  version: number
  isCurrent: boolean
  size: number
  contentType: string
  source: 'upload' | 'user' | 'api' | 'copilot' | 'workflow' | 'collab' | 'revert' | 'unknown'
  authors: Array<{
    id: string
    email: string | null
  }>
  restoredFromVersion: number | null
  createdAt: string
  updatedAt: string
  supersededAt: string | null
}

type RevertFileVersionResponseRef2 = {
  reverted: boolean
  file: RevertFileVersionResponseRef0
  version: RevertFileVersionResponseRef1
  revision?: string
}

export type RevertFileVersionResponse = {
  data: RevertFileVersionResponseRef2
}

/** `POST /api/v2/projects/[projectId]/files/[fileId]/versions/[version]/revert` */
export type RevertProjectFileVersionParams = {
  projectId: string
  fileId: string
  version: number
}

export type RevertProjectFileVersionQuery = Record<string, never>

export type RevertProjectFileVersionBody = {
  expectedCurrentVersion?: number
  expectedRevision?: string
}

type RevertProjectFileVersionResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

type RevertProjectFileVersionResponseRef1 = RevertProjectFileVersionResponseRef2

type RevertProjectFileVersionResponseRef2 = {
  fileId: string
  version: number
  isCurrent: boolean
  size: number
  contentType: string
  source: 'upload' | 'user' | 'api' | 'copilot' | 'workflow' | 'collab' | 'revert' | 'unknown'
  authors: Array<{
    id: string
    email: string | null
  }>
  restoredFromVersion: number | null
  createdAt: string
  updatedAt: string
  supersededAt: string | null
}

export type RevertProjectFileVersionResponse = {
  data: {
    reverted: boolean
    file: RevertProjectFileVersionResponseRef0
    version: RevertProjectFileVersionResponseRef1
    revision?: string
  }
}

/** `POST /api/v2/workflows/[workflowId]/versions/[version]/revert` */
export type RevertWorkflowVersionParams = {
  version: number | 'active'
  workflowId: string
}

export type RevertWorkflowVersionQuery = Record<string, never>

export type RevertWorkflowVersionBody = Record<string, never>

type RevertWorkflowVersionResponseRef0 = {
  id: string
  version: number | 'active'
  lastSaved: number
}

export type RevertWorkflowVersionResponse = {
  data: RevertWorkflowVersionResponseRef0
}

/** `DELETE /api/v2/organizations/[organizationId]/invitations/[invitationId]` */
export type RevokeOrganizationInvitationParams = {
  organizationId: string
  invitationId: string
}

export type RevokeOrganizationInvitationQuery = Record<string, never>

type RevokeOrganizationInvitationResponseRef0 = {
  id: string
  status: 'cancelled'
}

export type RevokeOrganizationInvitationResponse = {
  data: RevokeOrganizationInvitationResponseRef0
}

/** `DELETE /api/v2/skills/[skillId]/editors` */
export type RevokeSkillEditorParams = {
  skillId: string
}

export type RevokeSkillEditorQuery = {
  workspaceId: string
  email: string
}

type RevokeSkillEditorResponseRef0 = {
  email: string
  revoked: true
}

export type RevokeSkillEditorResponse = {
  data: RevokeSkillEditorResponseRef0
}

/** `POST /api/v2/workflows/[workflowId]/rollback` */
export type RollbackWorkflowParams = {
  workflowId: string
}

export type RollbackWorkflowQuery = Record<string, never>

export type RollbackWorkflowBody = {
  version?: number
}

type RollbackWorkflowResponseRef0 = {
  deploymentVersionId: string
  version: number
  deployedAt: string
}

type RollbackWorkflowResponseRef1 = {
  id: string
  deploymentVersionId: string
  version: number
  action: 'deploy' | 'activate'
  status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
  isCurrent: boolean
  readiness: RollbackWorkflowResponseRef2
  requestedAt: string
  activatedAt?: string | null
  error?: RollbackWorkflowResponseRef3 | null
}

type RollbackWorkflowResponseRef2 = {
  webhooks: 'pending' | 'ready' | 'not_applicable'
  schedules: 'pending' | 'ready' | 'not_applicable'
  mcp: 'pending' | 'ready' | 'not_applicable'
}

type RollbackWorkflowResponseRef3 = {
  code: string
  message: string
  retryable: boolean
}

type RollbackWorkflowResponseRef4 = {
  id: string
  isDeployed: boolean
  deployedAt: string | null
  warnings: Array<string>
  activeDeployment: RollbackWorkflowResponseRef0 | null
  latestDeploymentAttempt: RollbackWorkflowResponseRef1 | null
  version: number
}

export type RollbackWorkflowResponse = {
  data: RollbackWorkflowResponseRef4
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/rollback` */
export type RollbackWorkspaceForkParams = {
  workspaceId: string
}

export type RollbackWorkspaceForkQuery = Record<string, never>

export type RollbackWorkspaceForkBody = {
  otherWorkspaceId: string
}

type RollbackWorkspaceForkResponseRef0 = {
  restored: number
  archived: number
  unarchived: number
  skipped: number
  pendingActivations: Array<string>
}

export type RollbackWorkspaceForkResponse = {
  data: RollbackWorkspaceForkResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/webhooks/[webhookId]/rotate-secret` */
export type RotateOrganizationWebhookSecretParams = {
  organizationId: string
  webhookId: string
}

export type RotateOrganizationWebhookSecretQuery = Record<string, never>

export type RotateOrganizationWebhookSecretBody = {
  expirePreviousNow?: boolean
}

type RotateOrganizationWebhookSecretResponseRef0 = {
  id: string
  url: string
  description: string | null
  eventTypes: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  enabled: boolean
  disabledReason: 'manual' | 'failing' | null
  disabledAt: string | null
  failingSince: string | null
  lastSuccessAt: string | null
  secretRotatedAt: string | null
  previousSecretExpiresAt: string | null
  createdAt: string
  updatedAt: string
  secret: string
}

export type RotateOrganizationWebhookSecretResponse = {
  data: RotateOrganizationWebhookSecretResponseRef0
}

/** `POST /api/v2/tables/[tableId]/rows/[rowId]/enrichment/[groupId]` */
export type RunRowEnrichmentParams = {
  tableId: string
  rowId: string
  groupId: string
}

export type RunRowEnrichmentQuery = Record<string, never>

export type RunRowEnrichmentBody = {
  workspaceId: string
}

type RunRowEnrichmentResponseRef0 = {
  dispatchId: string | null
}

export type RunRowEnrichmentResponse = {
  data: RunRowEnrichmentResponseRef0
}

/** `PUT /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup` */
export type SaveCustomSearchSourceSetupParams = {
  organizationId: string
  sourceId: string
}

export type SaveCustomSearchSourceSetupQuery = Record<string, never>

type SaveCustomSearchSourceSetupBodyRef0 =
  | string
  | number
  | boolean
  | null
  | Array<SaveCustomSearchSourceSetupBodyRef0>
  | { [key: string]: SaveCustomSearchSourceSetupBodyRef0 }

export type SaveCustomSearchSourceSetupBody = {
  setup: {
    linkHosts: Array<string>
    recordTypes: Array<{
      name: string
      searches: Array<{
        tool: string
        arguments: { [key: string]: SaveCustomSearchSourceSetupBodyRef0 }
        results?: {
          hits: string
          title: string
          url: string
          snippet?: string
          author?: string
          modifiedAt?: string
          startsAt?: string
          nextCursor?: string
          keepOnly?: {
            field: string
            equals: string | number | boolean
          }
        }
        ranked?: boolean
      }>
      list?: {
        tool: string
        arguments: { [key: string]: SaveCustomSearchSourceSetupBodyRef0 }
        results?: {
          hits: string
          title: string
          url: string
          snippet?: string
          author?: string
          modifiedAt?: string
          startsAt?: string
          nextCursor?: string
          keepOnly?: {
            field: string
            equals: string | number | boolean
          }
        }
      }
      results: {
        hits: string
        title: string
        url: string
        snippet?: string
        author?: string
        modifiedAt?: string
        startsAt?: string
        nextCursor?: string
        keepOnly?: {
          field: string
          equals: string | number | boolean
        }
      }
      read: {
        tool: string
        arguments: { [key: string]: SaveCustomSearchSourceSetupBodyRef0 }
        title: string
        url: string
        modifiedAt?: string
        startsAt?: string
        content?: Array<string>
      }
    }>
  }
  queries: Array<string>
  expectedRevision: number
}

export type SaveCustomSearchSourceSetupResponse = {
  data: {
    saved: boolean
    revision: number
    trial: {
      passes: boolean
      recordTypes: Array<{
        name: string
        passes: boolean
        searches: Array<{
          status: 'passed' | 'failed' | 'empty' | 'unconfirmed'
          message?: string
          query?: string
          samples: Array<{
            title: string
            url: string
            text: string
            modifiedAt?: string
            startsAt?: string
            author?: string
          }>
        }>
        list?: {
          status: 'passed' | 'failed' | 'empty' | 'unconfirmed'
          message?: string
          query?: string
          samples: Array<{
            title: string
            url: string
            text: string
            modifiedAt?: string
            startsAt?: string
            author?: string
          }>
        }
        read: {
          status: 'passed' | 'failed' | 'empty' | 'unconfirmed'
          message?: string
          query?: string
          samples: Array<{
            title: string
            url: string
            text: string
            modifiedAt?: string
            startsAt?: string
            author?: string
          }>
        }
      }>
    }
  }
}

/** `POST /api/v2/organizations/[organizationId]/sso/providers` */
export type SaveSsoProviderParams = {
  organizationId: string
}

export type SaveSsoProviderQuery = Record<string, never>

export type SaveSsoProviderBody =
  | {
      providerType: 'oidc'
      providerId: string
      issuer: string
      domain: string
      jitProvisioningEnabled?: boolean
      jitSeatClass?: 'platform' | 'search'
      mapping?: {
        id?: string
        email?: string
        name?: string
        image?: string
      }
      clientId: string
      clientSecret: string
      scopes?: Array<string>
      pkce?: boolean
      authorizationEndpoint?: string
      tokenEndpoint?: string
      userInfoEndpoint?: string
      skipUserInfoEndpoint?: boolean
      jwksEndpoint?: string
    }
  | {
      providerType: 'saml'
      providerId: string
      issuer: string
      domain: string
      jitProvisioningEnabled?: boolean
      jitSeatClass?: 'platform' | 'search'
      mapping?: {
        id?: string
        email?: string
        name?: string
        image?: string
      }
      entryPoint: string
      cert: string
      callbackUrl?: string
      audience?: string
      wantAssertionsSigned?: boolean
      signatureAlgorithm?: string
      digestAlgorithm?: string
      identifierFormat?: string
      idpMetadata?: string
    }

export type SaveSsoProviderResponse = {
  data: {
    providerId: string
    providerType: 'oidc' | 'saml'
    created: boolean
  }
}

/** `GET /api/v2/files/search` */
export type SearchFileContentQuery = {
  workspaceId: string
  query: string
  mode?: 'exact' | 'regex'
  maxResults?: number
  folderPaths?: string
  includeSubfolders?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type SearchFileContentResponseRef0 = {
  results: Array<{
    fileId: string
    lineNumber: number
    text: string
  }>
  count: number
  truncated: boolean
  complete: boolean
  indexStatus: {
    readyFiles: number
    pendingFiles: number
    failedFiles: number
    skippedFiles: number
    partialFiles: number
  }
}

export type SearchFileContentResponse = {
  data: SearchFileContentResponseRef0
}

/** `POST /api/v2/knowledge/search` */
export type SearchKnowledgeQuery = Record<string, never>

type SearchKnowledgeBodyRef0 = {
  tagName: string
  fieldType?: 'text' | 'number' | 'date' | 'boolean'
  operator?:
    | 'eq'
    | 'neq'
    | 'contains'
    | 'not_contains'
    | 'starts_with'
    | 'ends_with'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'between'
  value: string | number | boolean
  valueTo?: string | number
}

export type SearchKnowledgeBody = {
  workspaceId: string
  knowledgeBaseIds: string | Array<string>
  query?: string
  topK?: number
  tagFilters?: Array<SearchKnowledgeBodyRef0>
  searchMode?: 'vector' | 'hybrid' | null
  rerankerEnabled?: boolean
  rerankerModel?: 'rerank-v4.0-pro' | 'rerank-v4.0-fast' | 'rerank-v3.5'
  rerankerInputCount?: number
}

type SearchKnowledgeResponseRef0 = {
  knowledgeBaseId: string
  documentId: string
  documentName: string | null
  sourceUrl: string | null
  content: string
  chunkIndex: number
  metadata: Record<string, unknown>
  similarity: number
  rankScore: number
  rank: number
  rerankerScore?: number
}

type SearchKnowledgeResponseRef1 = {
  results: Array<SearchKnowledgeResponseRef0>
  query: string
  knowledgeBaseIds: Array<string>
  topK: number
  totalResults: number
  rerankerStatus: 'not_requested' | 'skipped' | 'unavailable' | 'applied'
}

export type SearchKnowledgeResponse = {
  data: SearchKnowledgeResponseRef1
}

/** `POST /api/v2/organizations/[organizationId]/search` */
export type SearchOrganizationParams = {
  organizationId: string
}

export type SearchOrganizationQuery = Record<string, never>

export type SearchOrganizationBody = {
  startDate?: string
  endDate?: string
  sortBy?: 'relevance' | 'newest' | 'oldest'
  source?: string
  modifiedAfter?: string
  modifiedBefore?: string
  documentIds?: Array<string>
  nativeQueries?: Array<{
    provider:
      | 'google_drive'
      | 'gmail'
      | 'google_meet'
      | 'zoom'
      | 'google_calendar'
      | 'slack'
      | 'jira'
      | 'confluence'
      | 'github'
      | 'jama'
      | 'flow'
      | 'gitlab'
      | 'linear'
      | 'airtable'
      | 'lucid'
      | 'hex'
      | 'hubspot'
      | 'fireflies'
      | 'granola'
      | 'notion'
      | 'coda'
      | string
    query: string
    accountId?: string
    kind?:
      | 'issues'
      | 'code'
      | 'repositories'
      | 'commits'
      | 'merge_requests'
      | 'wiki'
      | 'contacts'
      | 'companies'
      | 'deals'
      | 'tickets'
      | 'lucidchart'
      | 'lucidspark'
      | 'transcript'
      | 'smart_notes'
      | 'meeting'
      | string
    project?: string
    browse?: 'folder' | 'private' | 'shared' | 'favorites' | 'recent'
    cursor?: string
    termClauses?: Array<string>
    modifiers?: string
    keywordOnly?: boolean
  }>
  query?: string
  involving?: string
  topK?: number
}

export type SearchOrganizationResponse = {
  data: {
    results: Array<{
      documentId: string
      title: string | null
      citationUrl: string | null
      content?: string
      author?: string
      connectorType: string | null
      sourceDate: string | null
      sourceModifiedAt?: string | null
      sourceContainerName?: string
      sourceContainerUrl?: string
      queryIndexes?: Array<number>
    }>
    retrieval: {
      status: 'complete' | 'partial'
      timedOutLegs?: Array<string>
      reason?: 'no_connected_sources'
      connectUrl?: string
    }
    live?: {
      notes?: Record<string, string>
      accounts: Array<{
        accountId?: string
        displayName?: string
        provider: string
        status: string
        message?: string
        queryIndex?: number
        nextCursor?: string
        retryAfterSeconds?: number
        folders?: Array<{
          id: string
          name: string
        }>
        connect?: {
          providerId: string
          url: string
        }
        moreBelow?: true
        dateOrderPartial?: true
        notSearchedByDeadline?: true
        notSearchedOverLimit?: true
        notFilteredByPerson?: true
      }>
      guidance: string
    }
  }
}

/** `GET /api/v2/projects/[projectId]/files/search` */
export type SearchProjectFileContentParams = {
  projectId: string
}

export type SearchProjectFileContentQuery = {
  query: string
  mode?: 'exact' | 'regex'
  maxResults?: number
  folderPaths?: string
  includeSubfolders?:
    'true' | '1' | 'yes' | 'on' | 'y' | 'enabled' | 'false' | '0' | 'no' | 'off' | 'n' | 'disabled'
}

type SearchProjectFileContentResponseRef0 = {
  results: Array<{
    fileId: string
    lineNumber: number
    text: string
  }>
  count: number
  truncated: boolean
  complete: boolean
  indexStatus: {
    readyFiles: number
    pendingFiles: number
    failedFiles: number
    skippedFiles: number
    partialFiles: number
  }
}

export type SearchProjectFileContentResponse = {
  data: SearchProjectFileContentResponseRef0
}

/** `POST /api/v2/tables/[tableId]/rows/search` */
export type SearchTableRowsParams = {
  tableId: string
}

export type SearchTableRowsQuery = Record<string, never>

type SearchTableRowsBodyRef0 =
  | {
      all: Array<
        | SearchTableRowsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | SearchTableRowsBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type SearchTableRowsBody = {
  workspaceId: string
  q: string
  predicate?: SearchTableRowsBodyRef0
  sort?: Array<{
    field: string
    direction: 'asc' | 'desc'
  }>
}

type SearchTableRowsResponseRef0 = {
  ordinal: number
  rowId: string
  column: string
}

type SearchTableRowsResponseRef1 = {
  matches: Array<SearchTableRowsResponseRef0>
  truncated: boolean
}

export type SearchTableRowsResponse = {
  data: SearchTableRowsResponseRef1
}

/** `PUT /api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit` */
export type SetOrganizationWorkspaceBudgetParams = {
  organizationId: string
  workspaceId: string
}

export type SetOrganizationWorkspaceBudgetQuery = Record<string, never>

export type SetOrganizationWorkspaceBudgetBody = {
  creditLimit: number
}

type SetOrganizationWorkspaceBudgetResponseRef0 = {
  creditLimit: number | null
  creditsUsed: number
  exhausted: boolean
  period: {
    start: string
    end: string
  }
  pendingRequestId: string | null
}

export type SetOrganizationWorkspaceBudgetResponse = {
  data: SetOrganizationWorkspaceBudgetResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/sso/providers/[providerId]/primary` */
export type SetPrimarySsoProviderParams = {
  organizationId: string
  providerId: string
}

export type SetPrimarySsoProviderQuery = Record<string, never>

export type SetPrimarySsoProviderBody = Record<string, never>

export type SetPrimarySsoProviderResponse = {
  data: {
    providerId: string
    domain: string
  }
}

/** `PUT /api/v2/secrets/[name]` */
export type SetSecretParams = {
  name: string
}

export type SetSecretQuery = Record<string, never>

export type SetSecretBody = {
  workspaceId: string
  scope: 'workspace' | 'personal'
  value?: string
  description?: string | null
  unredacted?: boolean
}

type SetSecretResponseRef0 = {
  name: string
  scope: 'workspace' | 'personal'
  description: string | null
  unredacted: boolean
  role: 'admin' | 'member'
  createdAt: string
  updatedAt: string
}

export type SetSecretResponse = {
  data: SetSecretResponseRef0
}

/** `PUT /api/v2/workspaces/[workspaceId]/members/[userId]` */
export type SetWorkspaceMemberParams = {
  workspaceId: string
  userId: string
}

export type SetWorkspaceMemberQuery = Record<string, never>

export type SetWorkspaceMemberBody = {
  role: 'admin' | 'write' | 'read'
  context?: {
    externalRef?: string
    reason?: string
    approvedBy?: string
    evidence?: Array<string>
  }
}

type SetWorkspaceMemberResponseRef0 = {
  userId: string
  email: string
  name: string
  image: string | null
  role: 'admin' | 'write' | 'read'
  isExternal: boolean
  joinedAt: string
}

export type SetWorkspaceMemberResponse = {
  data: SetWorkspaceMemberResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/source/blobs` */
export type StageWorkspaceSourceBlobsParams = {
  workspaceId: string
}

export type StageWorkspaceSourceBlobsQuery = Record<string, never>

export type StageWorkspaceSourceBlobsResponse = {
  data: {
    workspaceId: string
    staged: Array<{
      sha256: string
      size: number
    }>
  }
}

/** `POST /api/v2/organizations/[organizationId]/search/sources/discoveries` */
export type StartSearchSourceDiscoveryParams = {
  organizationId: string
}

export type StartSearchSourceDiscoveryQuery = Record<string, never>

export type StartSearchSourceDiscoveryBody = {
  sourceId?: string
  expectedRevision?: number
  importId?: string
  setup?: {
    mode: 'administrator' | 'csv'
    apiKey?: string
    sourceConfig: {
      host: string
      group: string
      includeSubgroups?: 'true' | 'false'
    }
  }
}

export type StartSearchSourceDiscoveryResponse = {
  data: {
    discoveryId?: string
    status: 'pending' | 'ready' | 'failed'
    projects: number
    total?: number
    error?: string
  }
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/sync` */
export type SyncKnowledgeConnectorParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type SyncKnowledgeConnectorQuery = Record<string, never>

export type SyncKnowledgeConnectorBody = {
  workspaceId: string
  rehydrate?: boolean
}

type SyncKnowledgeConnectorResponseRef0 = {
  id: string
  syncTriggered: true
}

export type SyncKnowledgeConnectorResponse = {
  data: SyncKnowledgeConnectorResponseRef0
}

/** `GET /api/v2/tables/[tableId]/exports/[exportId]/download` */
export type TableExportDownloadParams = {
  tableId: string
  exportId: string
}

export type TableExportDownloadQuery = {
  workspaceId: string
}

type TableExportDownloadResponseRef0 = {
  url: string
  fileName: string
  expiresAt: string
}

export type TableExportDownloadResponse = {
  data: TableExportDownloadResponseRef0
}

/** `POST /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup/try` */
export type TryCustomSearchSourceSetupParams = {
  organizationId: string
  sourceId: string
}

export type TryCustomSearchSourceSetupQuery = Record<string, never>

type TryCustomSearchSourceSetupBodyRef0 =
  | string
  | number
  | boolean
  | null
  | Array<TryCustomSearchSourceSetupBodyRef0>
  | { [key: string]: TryCustomSearchSourceSetupBodyRef0 }

export type TryCustomSearchSourceSetupBody = {
  setup?: {
    linkHosts: Array<string>
    recordTypes: Array<{
      name: string
      searches: Array<{
        tool: string
        arguments: { [key: string]: TryCustomSearchSourceSetupBodyRef0 }
        results?: {
          hits: string
          title: string
          url: string
          snippet?: string
          author?: string
          modifiedAt?: string
          startsAt?: string
          nextCursor?: string
          keepOnly?: {
            field: string
            equals: string | number | boolean
          }
        }
        ranked?: boolean
      }>
      list?: {
        tool: string
        arguments: { [key: string]: TryCustomSearchSourceSetupBodyRef0 }
        results?: {
          hits: string
          title: string
          url: string
          snippet?: string
          author?: string
          modifiedAt?: string
          startsAt?: string
          nextCursor?: string
          keepOnly?: {
            field: string
            equals: string | number | boolean
          }
        }
      }
      results: {
        hits: string
        title: string
        url: string
        snippet?: string
        author?: string
        modifiedAt?: string
        startsAt?: string
        nextCursor?: string
        keepOnly?: {
          field: string
          equals: string | number | boolean
        }
      }
      read: {
        tool: string
        arguments: { [key: string]: TryCustomSearchSourceSetupBodyRef0 }
        title: string
        url: string
        modifiedAt?: string
        startsAt?: string
        content?: Array<string>
      }
    }>
  }
  queries: Array<string>
}

export type TryCustomSearchSourceSetupResponse = {
  data: {
    passes: boolean
    recordTypes: Array<{
      name: string
      passes: boolean
      searches: Array<{
        status: 'passed' | 'failed' | 'empty' | 'unconfirmed'
        message?: string
        query?: string
        samples: Array<{
          title: string
          url: string
          text: string
          modifiedAt?: string
          startsAt?: string
          author?: string
        }>
      }>
      list?: {
        status: 'passed' | 'failed' | 'empty' | 'unconfirmed'
        message?: string
        query?: string
        samples: Array<{
          title: string
          url: string
          text: string
          modifiedAt?: string
          startsAt?: string
          author?: string
        }>
      }
      read: {
        status: 'passed' | 'failed' | 'empty' | 'unconfirmed'
        message?: string
        query?: string
        samples: Array<{
          title: string
          url: string
          text: string
          modifiedAt?: string
          startsAt?: string
          author?: string
        }>
      }
    }>
  }
}

/** `DELETE /api/v2/workflows/[workflowId]/deploy` */
export type UndeployWorkflowParams = {
  workflowId: string
}

export type UndeployWorkflowQuery = Record<string, never>

type UndeployWorkflowResponseRef0 = {
  deploymentVersionId: string
  version: number
  deployedAt: string
}

type UndeployWorkflowResponseRef1 = {
  id: string
  deploymentVersionId: string
  version: number
  action: 'deploy' | 'activate'
  status: 'preparing' | 'activating' | 'active' | 'failed' | 'superseded'
  isCurrent: boolean
  readiness: UndeployWorkflowResponseRef2
  requestedAt: string
  activatedAt?: string | null
  error?: UndeployWorkflowResponseRef3 | null
}

type UndeployWorkflowResponseRef2 = {
  webhooks: 'pending' | 'ready' | 'not_applicable'
  schedules: 'pending' | 'ready' | 'not_applicable'
  mcp: 'pending' | 'ready' | 'not_applicable'
}

type UndeployWorkflowResponseRef3 = {
  code: string
  message: string
  retryable: boolean
}

type UndeployWorkflowResponseRef4 = {
  serverId: string
  toolName: string
}

type UndeployWorkflowResponseRef5 = {
  id: string
  isDeployed: boolean
  deployedAt: string | null
  warnings: Array<string>
  activeDeployment: UndeployWorkflowResponseRef0 | null
  latestDeploymentAttempt: UndeployWorkflowResponseRef1 | null
  archivedMcpTools: Array<UndeployWorkflowResponseRef4>
}

export type UndeployWorkflowResponse = {
  data: UndeployWorkflowResponseRef5
}

/** `DELETE /api/v2/workflow-mcp-servers/[serverId]/tools/[workflowId]` */
export type UndeployWorkflowMcpToolParams = {
  serverId: string
  workflowId: string
}

export type UndeployWorkflowMcpToolQuery = Record<string, never>

type UndeployWorkflowMcpToolResponseRef0 = {
  id: string
  serverId: string
  workflowId: string
  deleted: true
}

export type UndeployWorkflowMcpToolResponse = {
  data: UndeployWorkflowMcpToolResponseRef0
}

/** `POST /api/v2/workspaces/[workspaceId]/fork/unlink` */
export type UnlinkWorkspaceForkParams = {
  workspaceId: string
}

export type UnlinkWorkspaceForkQuery = Record<string, never>

export type UnlinkWorkspaceForkBody = {
  otherWorkspaceId: string
}

type UnlinkWorkspaceForkResponseRef0 = {
  unlinked: boolean
}

export type UnlinkWorkspaceForkResponse = {
  data: UnlinkWorkspaceForkResponseRef0
}

/** `POST /api/v2/files/[fileId]/unzip` */
export type UnzipFileParams = {
  fileId: string
}

export type UnzipFileQuery = Record<string, never>

export type UnzipFileBody = {
  workspaceId: string
}

type UnzipFileResponseRef0 = {
  folderPath: string
  extractedFileCount: number
  skippedFileCount: number
}

export type UnzipFileResponse = {
  data: UnzipFileResponseRef0
}

/** `POST /api/v2/projects/[projectId]/files/[fileId]/unzip` */
export type UnzipProjectFileParams = {
  projectId: string
  fileId: string
}

export type UnzipProjectFileQuery = Record<string, never>

type UnzipProjectFileResponseRef0 = UnzipProjectFileResponseRef1

type UnzipProjectFileResponseRef1 = {
  folderPath: string
  extractedFileCount: number
  skippedFileCount: number
}

export type UnzipProjectFileResponse = {
  data: UnzipProjectFileResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/access-grants/[grantId]` */
export type UpdateAccessGrantParams = {
  organizationId: string
  grantId: string
}

export type UpdateAccessGrantQuery = Record<string, never>

export type UpdateAccessGrantBody = {
  name?: string
  reason?: string
  items?: Array<string>
  appliesEverywhere?: boolean
  workspaceIds?: Array<string>
  endsAt?: string | null
  directoryGroupId?: string | null
}

type UpdateAccessGrantResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
  members: Array<{
    userId: string
    name: string | null
    email: string
    endsAt: string | null
    addedBy: string | null
    createdAt: string
  }>
}

export type UpdateAccessGrantResponse = {
  data: UpdateAccessGrantResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/access-grants/[grantId]/members/[userId]` */
export type UpdateAccessGrantMemberParams = {
  organizationId: string
  grantId: string
  userId: string
}

export type UpdateAccessGrantMemberQuery = Record<string, never>

export type UpdateAccessGrantMemberBody = {
  endsAt: string | null
}

type UpdateAccessGrantMemberResponseRef0 = {
  id: string
  organizationId: string
  name: string
  reason: string
  endsAt: string | null
  personalUserId: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  items: Array<{
    key: string
    includedForKey: string | null
    parentKeys: Array<string>
  }>
  appliesEverywhere: boolean
  workspaceIds: Array<string>
  memberCount: number
  directoryGroup: {
    scimGroupId: string
    displayName: string
    memberCount: number
  } | null
  members: Array<{
    userId: string
    name: string | null
    email: string
    endsAt: string | null
    addedBy: string | null
    createdAt: string
  }>
}

export type UpdateAccessGrantMemberResponse = {
  data: UpdateAccessGrantMemberResponseRef0
}

/** `PATCH /api/v2/credentials/[credentialId]` */
export type UpdateCredentialParams = {
  credentialId: string
}

export type UpdateCredentialQuery = {
  workspaceId: string
}

export type UpdateCredentialBody = {
  displayName?: string
  description?: string | null
  serviceAccountJson?: string
  apiToken?: string
  domain?: string
  providerWorkspaceId?: string
  atlassianProduct?: 'jira' | 'confluence'
  signingSecret?: string
  botToken?: string
  clientId?: string
  clientSecret?: string
  certificateId?: string
  orgId?: string
  dataCenter?: string
  scope?: string
  authMethod?: string
  privateKey?: string
  username?: string
  tenancyOcid?: string
  userOcid?: string
  fingerprint?: string
  privateKeyPassphrase?: string
  region?: string
}

type UpdateCredentialResponseRef0 = {
  id: string
  type: 'oauth' | 'service_account'
  displayName: string
  description: string | null
  providerId: string | null
  accountId: string | null
  hasServiceAccountKey: boolean
  expiresAt?: string
  needsReconnect?: boolean
  missingScopes?: Array<string>
  role: 'admin' | 'member'
  createdAt: string
  updatedAt: string
}

export type UpdateCredentialResponse = {
  data: UpdateCredentialResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]` */
export type UpdateCustomSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type UpdateCustomSearchSourceQuery = Record<string, never>

export type UpdateCustomSearchSourceBody = {
  configVersion: number
  name?: string
  url?: string
  authorizationServer?: string
  headers?: Array<{
    name: string
    value: string | null
  }>
  oauthClientId?: string | null
  oauthClientSecret?: string | null
}

export type UpdateCustomSearchSourceResponse = {
  data: {
    id: string
    reconnect: boolean
  }
}

/** `PATCH /api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools` */
export type UpdateCustomSearchSourceToolsParams = {
  organizationId: string
  sourceId: string
}

export type UpdateCustomSearchSourceToolsQuery = Record<string, never>

export type UpdateCustomSearchSourceToolsBody = {
  tools: Array<
    | {
        name: string
        effect: 'read' | 'write'
        version: string
      }
    | {
        name: string
        effect: null
      }
  >
}

export type UpdateCustomSearchSourceToolsResponse = {
  data: {
    id: string
    changed: number
  }
}

/** `PATCH /api/v2/custom-tools/[customToolId]` */
export type UpdateCustomToolParams = {
  customToolId: string
}

export type UpdateCustomToolQuery = Record<string, never>

export type UpdateCustomToolBody = {
  workspaceId: string
  title?: string
  schema?: {
    type: 'function'
    function: {
      name: string
      description?: string
      parameters: {
        type: string
        properties: Record<string, unknown>
        required?: Array<string>
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  code?: string
}

type UpdateCustomToolResponseRef0 = {
  id: string
  title: string
  schema: {
    type: 'function'
    function: {
      name: string
      description?: string
      parameters: {
        type: string
        properties: Record<string, unknown>
        required?: Array<string>
        [key: string]: unknown
      }
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  code: string
  createdAt: string
  updatedAt: string
}

export type UpdateCustomToolResponse = {
  data: UpdateCustomToolResponseRef0
}

/** `PUT /api/v2/files/[fileId]/content` */
export type UpdateFileContentParams = {
  fileId: string
}

export type UpdateFileContentQuery = Record<string, never>

export type UpdateFileContentBody = {
  workspaceId: string
  content: string
  encoding?: 'utf-8' | 'base64'
  expectedRevision?: string
}

type UpdateFileContentResponseRef0 = {
  id: string
  webUrl: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedByEmail: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  revision?: string
}

export type UpdateFileContentResponse = {
  data: UpdateFileContentResponseRef0
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]` */
export type UpdateKnowledgeBaseParams = {
  knowledgeBaseId: string
}

export type UpdateKnowledgeBaseQuery = Record<string, never>

type UpdateKnowledgeBaseBodyRef0 = {
  maxSize?: number
  minSize?: number
  overlap?: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
}

type UpdateKnowledgeBaseBodyRef1 = string

export type UpdateKnowledgeBaseBody = {
  workspaceId: string
  name?: string
  description?: string
  chunkingConfig?: UpdateKnowledgeBaseBodyRef0
  folderPath?: UpdateKnowledgeBaseBodyRef1
}

type UpdateKnowledgeBaseResponseRef0 = {
  maxSize: number
  minSize: number
  overlap: number
  strategy?: 'auto' | 'text' | 'regex' | 'recursive' | 'sentence' | 'token'
  strategyOptions?: {
    pattern?: string
    separators?: Array<string>
    recipe?: 'plain' | 'markdown' | 'code'
    strictBoundaries?: boolean
  }
  [key: string]: unknown
}

type UpdateKnowledgeBaseResponseRef1 = {
  id: string
  name: string
  description: string | null
  tokenCount: number
  embeddingModel: string
  embeddingDimension: number
  chunkingConfig: UpdateKnowledgeBaseResponseRef0
  docCount?: number
  connectorTypes?: Array<string>
  createdAt: string
  updatedAt: string
  webUrl: string
  ownerEmail: string
  folderPath: string
  deletedAt: string | null
}

export type UpdateKnowledgeBaseResponse = {
  data: UpdateKnowledgeBaseResponseRef1
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]` */
export type UpdateKnowledgeChunkParams = {
  documentId: string
  chunkId: string
  knowledgeBaseId: string
}

export type UpdateKnowledgeChunkQuery = Record<string, never>

export type UpdateKnowledgeChunkBody = {
  workspaceId: string
  content?: string
  enabled?: boolean
}

type UpdateKnowledgeChunkResponseRef0 = {
  id: string
  chunkIndex: number
  content: string
  contentLength: number
  tokenCount: number
  enabled: boolean
  startOffset: number
  endOffset: number
  tag1: string | null
  tag2: string | null
  tag3: string | null
  tag4: string | null
  tag5: string | null
  tag6: string | null
  tag7: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateKnowledgeChunkResponse = {
  data: UpdateKnowledgeChunkResponseRef0
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]` */
export type UpdateKnowledgeConnectorParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type UpdateKnowledgeConnectorQuery = Record<string, never>

export type UpdateKnowledgeConnectorBody = {
  workspaceId: string
  sourceConfig?: Record<string, unknown>
  syncIntervalMinutes?: number
  status?: 'active' | 'paused'
}

type UpdateKnowledgeConnectorResponseRef0 = {
  id: string
  knowledgeBaseId: string
  connectorType: string
  credentialId: string | null
  sourceConfig: Record<string, unknown>
  syncMode: string
  syncIntervalMinutes: number
  status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
  lastSyncAt: string | null
  lastSyncError: string | null
  lastSyncDocCount: number | null
  nextSyncAt: string | null
  consecutiveFailures: number
  restorableUntil: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateKnowledgeConnectorResponse = {
  data: UpdateKnowledgeConnectorResponseRef0
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/documents` */
export type UpdateKnowledgeConnectorDocumentsParams = {
  connectorId: string
  knowledgeBaseId: string
}

export type UpdateKnowledgeConnectorDocumentsQuery = Record<string, never>

export type UpdateKnowledgeConnectorDocumentsBody = {
  workspaceId: string
  operation: 'restore' | 'exclude'
  documentIds: Array<string>
}

type UpdateKnowledgeConnectorDocumentsResponseRef0 = {
  operation: 'restore' | 'exclude'
  updatedCount: number
  documentIds: Array<string>
}

export type UpdateKnowledgeConnectorDocumentsResponse = {
  data: UpdateKnowledgeConnectorDocumentsResponseRef0
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]` */
export type UpdateKnowledgeDocumentParams = {
  documentId: string
  knowledgeBaseId: string
}

export type UpdateKnowledgeDocumentQuery = Record<string, never>

export type UpdateKnowledgeDocumentBody = {
  workspaceId: string
  filename?: string
  enabled?: boolean
  tag1?: string
  tag2?: string
  tag3?: string
  tag4?: string
  tag5?: string
  tag6?: string
  tag7?: string
  number1?: number
  number2?: number
  number3?: number
  number4?: number
  number5?: number
  date1?: string
  date2?: string
  boolean1?: boolean
  boolean2?: boolean
  boolean3?: boolean
  retryProcessing?: true
}

type UpdateKnowledgeDocumentResponseRef0 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
  tags: Record<string, string | number | boolean | null>
}

type UpdateKnowledgeDocumentResponseRef1 = {
  id: string
  queued: true
  processingStatus: string
  message: string
}

export type UpdateKnowledgeDocumentResponse = {
  data: UpdateKnowledgeDocumentResponseRef0 | UpdateKnowledgeDocumentResponseRef1
}

/** `PATCH /api/v2/knowledge/[knowledgeBaseId]/tags/[tagId]` */
export type UpdateKnowledgeTagParams = {
  tagId: string
  knowledgeBaseId: string
}

export type UpdateKnowledgeTagQuery = Record<string, never>

export type UpdateKnowledgeTagBody = {
  workspaceId: string
  displayName?: string
  fieldType?: 'text' | 'number' | 'date' | 'boolean'
}

type UpdateKnowledgeTagResponseRef0 = {
  id: string
  displayName: string
  tagSlot: string
  fieldType: string
}

export type UpdateKnowledgeTagResponse = {
  data: UpdateKnowledgeTagResponseRef0
}

/** `PATCH /api/v2/mcp-servers/[mcpServerId]` */
export type UpdateMcpServerParams = {
  mcpServerId: string
}

export type UpdateMcpServerQuery = Record<string, never>

export type UpdateMcpServerBody = {
  workspaceId: string
  name?: string
  description?: string
  transport?: 'streamable-http'
  url?: string
  authType?: 'none' | 'headers' | 'oauth'
  headers?: Record<string, string>
  timeout?: number
  retries?: number
  enabled?: boolean
  oauthClientId?: string | null
  oauthClientSecret?: string | null
}

type UpdateMcpServerResponseRef0 = {
  id: string
  name: string
  description?: string
  transport: 'streamable-http'
  authType?: 'none' | 'headers' | 'oauth'
  url?: string
  timeout?: number
  retries?: number
  enabled: boolean
  connectionStatus?: 'connected' | 'disconnected' | 'error'
  lastError?: string | null
  toolCount?: number
  lastToolsRefresh?: string
  lastConnected?: string
  createdAt: string
  updatedAt: string
  oauthClientId?: string
  hasHeaders: boolean
  headerNames: Array<string>
  hasOauthClientSecret: boolean
}

export type UpdateMcpServerResponse = {
  data: UpdateMcpServerResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/access-requests/settings` */
export type UpdateOrganizationAccessRequestSettingsParams = {
  organizationId: string
}

export type UpdateOrganizationAccessRequestSettingsQuery = Record<string, never>

export type UpdateOrganizationAccessRequestSettingsBody = {
  allowRequests: boolean
}

type UpdateOrganizationAccessRequestSettingsResponseRef0 = {
  allowRequests: boolean
}

export type UpdateOrganizationAccessRequestSettingsResponse = {
  data: UpdateOrganizationAccessRequestSettingsResponseRef0
}

/** `PUT /api/v2/organizations/[organizationId]/usage-limits/default` */
export type UpdateOrganizationDefaultMemberUsageLimitParams = {
  organizationId: string
}

export type UpdateOrganizationDefaultMemberUsageLimitQuery = Record<string, never>

export type UpdateOrganizationDefaultMemberUsageLimitBody = {
  creditLimit: number | null
}

type UpdateOrganizationDefaultMemberUsageLimitResponseRef0 = {
  creditLimit: number | null
}

export type UpdateOrganizationDefaultMemberUsageLimitResponse = {
  data: UpdateOrganizationDefaultMemberUsageLimitResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/members/[userId]` */
export type UpdateOrganizationMemberParams = {
  organizationId: string
  userId: string
}

export type UpdateOrganizationMemberQuery = Record<string, never>

export type UpdateOrganizationMemberBody = {
  role?: 'member' | 'admin'
  seatClass?: 'platform' | 'search'
}

type UpdateOrganizationMemberResponseRef0 = {
  userId: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'member'
  seatClass: 'platform' | 'search'
  joinedAt: string
}

export type UpdateOrganizationMemberResponse = {
  data: UpdateOrganizationMemberResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/members/[userId]/usage-limit` */
export type UpdateOrganizationMemberUsageLimitParams = {
  organizationId: string
  userId: string
}

export type UpdateOrganizationMemberUsageLimitQuery = Record<string, never>

export type UpdateOrganizationMemberUsageLimitBody = {
  creditLimit: number | 'unlimited' | null
}

type UpdateOrganizationMemberUsageLimitResponseRef0 = {
  creditLimit: number | 'unlimited' | null
}

export type UpdateOrganizationMemberUsageLimitResponse = {
  data: UpdateOrganizationMemberUsageLimitResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/webhooks/[webhookId]` */
export type UpdateOrganizationWebhookParams = {
  organizationId: string
  webhookId: string
}

export type UpdateOrganizationWebhookQuery = Record<string, never>

export type UpdateOrganizationWebhookBody = {
  url?: string
  eventTypes?: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  description?: string | null
  enabled?: boolean
}

type UpdateOrganizationWebhookResponseRef0 = {
  id: string
  url: string
  description: string | null
  eventTypes: Array<
    | 'access_grant.created'
    | 'access_grant.updated'
    | 'access_grant.deleted'
    | 'access_grant.member.added'
    | 'access_grant.member.removed'
    | 'access_request.created'
    | 'access_request.resolved'
    | 'workspace.member.added'
    | 'workspace.member.removed'
    | 'workspace.retired'
    | 'workspace.retired_items.deleted'
  >
  enabled: boolean
  disabledReason: 'manual' | 'failing' | null
  disabledAt: string | null
  failingSince: string | null
  lastSuccessAt: string | null
  secretRotatedAt: string | null
  previousSecretExpiresAt: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateOrganizationWebhookResponse = {
  data: UpdateOrganizationWebhookResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/permission-groups/[groupId]` */
export type UpdatePermissionGroupParams = {
  organizationId: string
  groupId: string
}

export type UpdatePermissionGroupQuery = Record<string, never>

export type UpdatePermissionGroupBody = {
  name?: string
  description?: string | null
  config?: {
    allowedIntegrations?: Array<string> | null
    allowedModelProviders?: Array<string> | null
    deniedModels?: Array<string>
    deniedTools?: Array<string>
    hideTraceSpans?: boolean
    hideKnowledgeBaseTab?: boolean
    hideTablesTab?: boolean
    hideCopilot?: boolean
    hideIntegrationsTab?: boolean
    hideSecretsTab?: boolean
    hideApiKeysTab?: boolean
    hideInboxTab?: boolean
    hideFilesTab?: boolean
    disableMcpTools?: boolean
    disableCustomTools?: boolean
    disableSkills?: boolean
    disableInvitations?: boolean
    disablePublicApi?: boolean
    disablePublicFileSharing?: boolean
    allowedFileShareAuthTypes?: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi?: boolean
    hideDeployMcp?: boolean
    hideDeployChatbot?: boolean
    allowedChatDeployAuthTypes?: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys?: boolean
    disableLogExport?: boolean
    hideCostInfo?: boolean
    disableKnowledgeBaseCreation?: boolean
    disableKnowledgeBaseFileUpload?: boolean
    allowedKnowledgeConnectors?: Array<string> | null
    disableTableCreation?: boolean
    disableTableExport?: boolean
    disableBulkFileDownload?: boolean
    disablePersonalCredentials?: boolean
    disableWorkspaceCreation?: boolean
    hideOrgMemberDirectory?: boolean
    disableCliAccess?: boolean
    disableWebhookTriggers?: boolean
    disableToolAutoApproval?: boolean
    hideSandboxesTab?: boolean
    disableOAuthAppAccess?: boolean
    disableKnowledgeBaseExport?: boolean
    deniedPartialAccessProjectIssues?: Array<string>
    defaultAgentModel?: string | null
    deniedAccessRequests?: Array<string>
    disableComputerUse?: boolean
    allowedOAuthApps?: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors?: Array<'cohere' | 'falai'>
    invitationApproval?: 'none' | 'required'
    disableBrowserTelemetry?: boolean
    allowSearchApi?: boolean
    disableBrowserSavedLogins?: boolean
  }
  isDefault?: boolean
  workspaceIds?: Array<string>
}

type UpdatePermissionGroupResponseRef0 = {
  id: string
  organizationId: string
  name: string
  description: string | null
  config: {
    allowedIntegrations: Array<string> | null
    allowedModelProviders: Array<string> | null
    deniedModels: Array<string>
    deniedTools: Array<string>
    hideTraceSpans: boolean
    hideKnowledgeBaseTab: boolean
    hideTablesTab: boolean
    hideCopilot: boolean
    hideIntegrationsTab: boolean
    hideSecretsTab: boolean
    hideApiKeysTab: boolean
    hideInboxTab: boolean
    hideFilesTab: boolean
    disableMcpTools: boolean
    disableCustomTools: boolean
    disableSkills: boolean
    disableInvitations: boolean
    disablePublicApi: boolean
    disablePublicFileSharing: boolean
    allowedFileShareAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    hideDeployApi: boolean
    hideDeployMcp: boolean
    hideDeployChatbot: boolean
    allowedChatDeployAuthTypes: Array<'public' | 'password' | 'email' | 'sso'> | null
    disablePersonalApiKeys: boolean
    disableLogExport: boolean
    hideCostInfo: boolean
    disableKnowledgeBaseCreation: boolean
    disableKnowledgeBaseFileUpload: boolean
    allowedKnowledgeConnectors: Array<string> | null
    disableTableCreation: boolean
    disableTableExport: boolean
    disableBulkFileDownload: boolean
    disablePersonalCredentials: boolean
    disableWorkspaceCreation: boolean
    hideOrgMemberDirectory: boolean
    disableCliAccess: boolean
    disableWebhookTriggers: boolean
    disableToolAutoApproval: boolean
    hideSandboxesTab: boolean
    disableOAuthAppAccess: boolean
    disableKnowledgeBaseExport: boolean
    deniedPartialAccessProjectIssues: Array<string>
    defaultAgentModel: string | null
    deniedAccessRequests: Array<string>
    disableComputerUse: boolean
    allowedOAuthApps: Array<
      | 'claude'
      | 'chatgpt'
      | 'gemini'
      | 'perplexity'
      | 'mistral'
      | 'devin'
      | 'notion'
      | 'antigravity'
      | 'replit'
      | 'lovable'
      | 'dust'
      | 'v0'
      | 'make'
      | 'command-line'
      | 'cursor'
      | 'vscode'
      | 'grok'
      | 'claude-code'
      | 'codex'
      | 'sim-cli'
      | 'gemini-cli'
      | 'copilot-cli'
      | 'opencode'
      | 'kiro-cli'
      | 'devin-cli'
      | 'command-line-other'
      | string
    > | null
    deniedModelVendors: Array<'cohere' | 'falai'>
    invitationApproval: 'none' | 'required'
    disableBrowserTelemetry: boolean
    allowSearchApi: boolean
    disableBrowserSavedLogins: boolean
  }
  isDefault: boolean
  workspaceIds: Array<string>
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type UpdatePermissionGroupResponse = {
  data: UpdatePermissionGroupResponseRef0
}

/** `PUT /api/v2/projects/[projectId]/files/[fileId]/content` */
export type UpdateProjectFileContentParams = {
  projectId: string
  fileId: string
}

export type UpdateProjectFileContentQuery = Record<string, never>

export type UpdateProjectFileContentBody = {
  content: string
  encoding?: 'utf-8' | 'base64'
  expectedRevision?: string
}

type UpdateProjectFileContentResponseRef0 = {
  id: string
  name: string
  size: number
  type: string
  key: string
  folderPath: string
  uploadedAt: string
  updatedAt: string
  lastUsedAt: string | null
  deletedAt: string | null
  owner: {
    entityType: 'project'
    entityId: string
  }
  uploadedBy: string
  revision?: string
}

export type UpdateProjectFileContentResponse = {
  data: UpdateProjectFileContentResponseRef0
}

/** `PATCH /api/v2/projects/[projectId]/files/folders/[folderId]` */
export type UpdateProjectFileFolderParams = {
  projectId: string
  folderId: string
}

export type UpdateProjectFileFolderQuery = Record<string, never>

export type UpdateProjectFileFolderBody = {
  name?: string
  parentId?: string | null
  sortOrder?: number
}

export type UpdateProjectFileFolderResponse = {
  data: {
    id: string
    userId: string
    name: string
    parentId: string | null
    path: string
    sortOrder: number
    deletedAt: string | null
    createdAt: string
    updatedAt: string
    owner: {
      entityType: 'project'
      entityId: string
    }
  }
}

/** `PATCH /api/v2/projects/[projectId]/files/[fileId]/share` */
export type UpdateProjectFileShareParams = {
  projectId: string
  fileId: string
}

export type UpdateProjectFileShareQuery = Record<string, never>

export type UpdateProjectFileShareBody = {
  isActive: boolean
  authType?: 'public' | 'password' | 'email' | 'sso'
  password?: string
  allowedEmails?: Array<string>
}

type UpdateProjectFileShareResponseRef0 = {
  id: string
  token: string
  url: string
  isActive: boolean
  resourceType: 'file' | 'folder'
  resourceId: string
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
}

export type UpdateProjectFileShareResponse = {
  data: UpdateProjectFileShareResponseRef0
}

/** `PATCH /api/v2/tables/[tableId]/rows` */
export type UpdateRowsByFilterParams = {
  tableId: string
}

export type UpdateRowsByFilterQuery = Record<string, never>

type UpdateRowsByFilterBodyRef0 =
  | {
      all: Array<
        | UpdateRowsByFilterBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | UpdateRowsByFilterBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

type UpdateRowsByFilterBodyRef1 = Record<string, unknown>

export type UpdateRowsByFilterBody = {
  workspaceId: string
  filter: UpdateRowsByFilterBodyRef0
  data: UpdateRowsByFilterBodyRef1
  limit?: number
}

type UpdateRowsByFilterResponseRef0 = {
  updatedCount: number
  updatedRowIds: Array<string>
}

export type UpdateRowsByFilterResponse = {
  data: UpdateRowsByFilterResponseRef0
}

/** `PATCH /api/v2/sandboxes/[sandboxId]` */
export type UpdateSandboxParams = {
  sandboxId: string
}

export type UpdateSandboxQuery = Record<string, never>

export type UpdateSandboxBody = {
  workspaceId: string
  name?: string
  language?: 'javascript' | 'python'
  dependencies?: Array<string>
  cliTools?: Array<
    | 'google-cloud-cli@577.0.0-r1'
    | 'aws-cli@2.36.15-r1'
    | 'azure-cli@2.89.0-r1'
    | 'doctl@1.166.0-r1'
    | 'github-cli@2.97.0-r1'
    | 'gitlab-cli@1.111.0-r1'
    | 'kubectl@1.36.3-r1'
    | 'helm@4.2.3-r1'
    | 'kustomize@5.8.1-r1'
    | 'argocd@3.4.6-r1'
    | 'terraform@1.15.8-r1'
    | 'pulumi@3.255.0-r1'
    | 'supabase-cli@2.111.0-r1'
    | 'firebase-cli@15.25.1-r1'
    | 'flyctl@0.4.78-r1'
    | 'railway-cli@5.30.4-r1'
    | 'stripe-cli@1.45.0-r1'
    | 'duckdb@1.5.5-r1'
    | 'rclone@1.75.0-r1'
    | 'restic@0.19.1-r1'
    | 'minio-mc@RELEASE.2025-08-13T08-35-41Z-r1'
    | 'mongosh@2.9.2-r1'
    | 'sops@3.13.3-r1'
    | 'age@1.3.1-r1'
  >
  systemPackages?: Array<string>
}

type UpdateSandboxResponseRef0 = {
  id: string
  name: string
  language: 'javascript' | 'python'
  dependencies: Array<string>
  cliTools: Array<
    | 'google-cloud-cli@577.0.0-r1'
    | 'aws-cli@2.36.15-r1'
    | 'azure-cli@2.89.0-r1'
    | 'doctl@1.166.0-r1'
    | 'github-cli@2.97.0-r1'
    | 'gitlab-cli@1.111.0-r1'
    | 'kubectl@1.36.3-r1'
    | 'helm@4.2.3-r1'
    | 'kustomize@5.8.1-r1'
    | 'argocd@3.4.6-r1'
    | 'terraform@1.15.8-r1'
    | 'pulumi@3.255.0-r1'
    | 'supabase-cli@2.111.0-r1'
    | 'firebase-cli@15.25.1-r1'
    | 'flyctl@0.4.78-r1'
    | 'railway-cli@5.30.4-r1'
    | 'stripe-cli@1.45.0-r1'
    | 'duckdb@1.5.5-r1'
    | 'rclone@1.75.0-r1'
    | 'restic@0.19.1-r1'
    | 'minio-mc@RELEASE.2025-08-13T08-35-41Z-r1'
    | 'mongosh@2.9.2-r1'
    | 'sops@3.13.3-r1'
    | 'age@1.3.1-r1'
  >
  systemPackages: Array<string>
  buildStatus: 'pending' | 'building' | 'ready' | 'failed' | null
  errorCode: string | null
  errorMessage: string | null
  errorDetail: string | null
  builtAt: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateSandboxResponse = {
  data: UpdateSandboxResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/search/integrations/[connectorType]` */
export type UpdateSearchIntegrationParams = {
  organizationId: string
  connectorType: string
}

export type UpdateSearchIntegrationQuery = Record<string, never>

export type UpdateSearchIntegrationBody = {
  enabled: boolean
  accessMode?: 'member' | 'service_account'
  sourceId?: string
}

export type UpdateSearchIntegrationResponse = {
  data: {
    connectorType: string
    enabled: boolean
  }
}

/** `PATCH /api/v2/organizations/[organizationId]/search/sources/[sourceId]` */
export type UpdateSearchSourceParams = {
  organizationId: string
  sourceId: string
}

export type UpdateSearchSourceQuery = Record<string, never>

export type UpdateSearchSourceBody = {
  apiKey?: string
  sourceConfig?: Record<string, unknown>
  permissionConfig?: {
    provider: 'gitlab'
    mode: 'administrator' | 'csv'
    discoveryId?: string
    expectedRevision?: number
    userMapping?: {
      filename: string
      content: string
    }
    projectPermissions?: {
      filename: string
      content: string
    }
  }
  status?: 'active' | 'paused'
}

export type UpdateSearchSourceResponse = {
  data: {
    id: string
    connectorType: string
    credentialId: string | null
    sourceConfig: Record<string, unknown>
    status: 'active' | 'paused' | 'pending' | 'syncing' | 'error' | 'disabled'
    createdAt: string
    updatedAt: string
    accessMode: 'admin' | 'members'
    approved: boolean
    permissionConfig: {
      provider: 'gitlab'
      mode: 'administrator' | 'csv'
      revision: number
      userMapping: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
      projectPermissions: {
        filename: string
        uploadedAt: string
        rowCount: number
      } | null
    } | null
  }
}

/** `PATCH /api/v2/skills/[skillId]` */
export type UpdateSkillParams = {
  skillId: string
}

export type UpdateSkillQuery = Record<string, never>

export type UpdateSkillBody = {
  workspaceId: string
  name?: string
  description?: string
  content?: string
}

type UpdateSkillResponseRef0 = {
  id: string
  name: string
  description: string
  readOnly: boolean
  createdAt: string
  updatedAt: string
  content: string
}

export type UpdateSkillResponse = {
  data: UpdateSkillResponseRef0
}

/** `PATCH /api/v2/organizations/[organizationId]/sso/policy` */
export type UpdateSsoPolicyParams = {
  organizationId: string
}

export type UpdateSsoPolicyQuery = Record<string, never>

export type UpdateSsoPolicyBody = {
  requireSso: boolean
}

export type UpdateSsoPolicyResponse = {
  data: {
    requireSso: boolean
    hasVerifiedProvider: boolean
    isEnforced: boolean
  }
}

/** `PATCH /api/v2/tables/[tableId]` */
export type UpdateTableParams = {
  tableId: string
}

export type UpdateTableQuery = Record<string, never>

type UpdateTableBodyRef0 = string

export type UpdateTableBody = {
  workspaceId: string
  name?: string
  description?: string | null
  folderPath?: UpdateTableBodyRef0
}

type UpdateTableResponseRef0 = {
  id: string | null
  type: 'import' | 'delete' | 'export' | 'backfill' | 'update' | null
  status: 'running' | 'ready' | 'failed' | 'canceled'
  rowsProcessed: number
  error: string | null
}

type UpdateTableResponseRef1 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  ownerEmail: string
  schema: {
    columns: Array<{
      id?: string
      name: string
      type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
      required: boolean
      unique: boolean
      workflowGroupId?: string
      options?: Array<{
        id: string
        name: string
      }>
      multiple?: boolean
      currencyCode?: string
    }>
  }
  rowCount: number
  maxRows: number
  folderPath: string
  locks: {
    schemaLocked: boolean
    insertLocked: boolean
    updateLocked: boolean
    deleteLocked: boolean
  }
  job: UpdateTableResponseRef0 | null
  createdAt: string
  updatedAt: string
}

export type UpdateTableResponse = {
  data: UpdateTableResponseRef1
}

/** `PATCH /api/v2/tables/[tableId]/columns` */
export type UpdateTableColumnParams = {
  tableId: string
}

export type UpdateTableColumnQuery = Record<string, never>

export type UpdateTableColumnBody = {
  workspaceId: string
  columnName: string
  updates: {
    name?: string
    type?: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required?: boolean
    unique?: boolean
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }
}

type UpdateTableColumnResponseRef0 = {
  workflowId: string
  workflowName: string
  blockId: string
  blockName: string
  fields: Array<'filter' | 'order' | 'data'>
}

type UpdateTableColumnResponseRef1 = {
  columns: Array<{
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required: boolean
    unique: boolean
    workflowGroupId?: string
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }>
  unmigrated: Array<UpdateTableColumnResponseRef0>
}

export type UpdateTableColumnResponse = {
  data: UpdateTableColumnResponseRef1
}

/** `PATCH /api/v2/tables/[tableId]/rows/[rowId]` */
export type UpdateTableRowParams = {
  tableId: string
  rowId: string
}

export type UpdateTableRowQuery = Record<string, never>

type UpdateTableRowBodyRef0 = Record<string, unknown>

export type UpdateTableRowBody = {
  workspaceId: string
  data: UpdateTableRowBodyRef0
}

type UpdateTableRowResponseRef0 = Record<string, unknown>

type UpdateTableRowResponseRef1 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

type UpdateTableRowResponseRef2 = {
  id: string
  data: UpdateTableRowResponseRef0
  runState?: { [key: string]: UpdateTableRowResponseRef1 }
  createdAt: string
  updatedAt: string
}

export type UpdateTableRowResponse = {
  data: UpdateTableRowResponseRef2
}

/** `PATCH /api/v2/tables/[tableId]/views/[viewId]` */
export type UpdateTableViewParams = {
  tableId: string
  viewId: string
}

export type UpdateTableViewQuery = Record<string, never>

type UpdateTableViewBodyRef0 =
  | {
      all: Array<
        | UpdateTableViewBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      any: Array<
        | UpdateTableViewBodyRef0
        | {
            field: string
            op:
              | 'eq'
              | 'ne'
              | 'gt'
              | 'gte'
              | 'lt'
              | 'lte'
              | 'in'
              | 'nin'
              | 'contains'
              | 'ncontains'
              | 'startsWith'
              | 'endsWith'
              | 'like'
              | 'ilike'
              | 'nlike'
              | 'nilike'
              | 'isEmpty'
              | 'isNotEmpty'
              | 'isNull'
              | 'isNotNull'
            value?: unknown
          }
      >
    }
  | {
      field: string
      op:
        | 'eq'
        | 'ne'
        | 'gt'
        | 'gte'
        | 'lt'
        | 'lte'
        | 'in'
        | 'nin'
        | 'contains'
        | 'ncontains'
        | 'startsWith'
        | 'endsWith'
        | 'like'
        | 'ilike'
        | 'nlike'
        | 'nilike'
        | 'isEmpty'
        | 'isNotEmpty'
        | 'isNull'
        | 'isNotNull'
      value?: unknown
    }

export type UpdateTableViewBody = {
  workspaceId: string
  name?: string
  config?: {
    columnWidths?: Record<string, number>
    columnOrder?: Array<string>
    pinnedColumns?: Array<string>
    hiddenColumns?: Array<string>
    filter?: UpdateTableViewBodyRef0 | null
    sort?: Array<{
      field: string
      direction: 'asc' | 'desc'
    }> | null
  }
  configPatch?: {
    columnWidths?: Record<string, number>
    columnOrder?: Array<string>
    pinnedColumns?: Array<string>
    hiddenColumns?: Array<string>
    filter?: UpdateTableViewBodyRef0 | null
    sort?: Array<{
      field: string
      direction: 'asc' | 'desc'
    }> | null
  }
  isDefault?: boolean
}

type UpdateTableViewResponseRef0 = {
  columnWidths?: Record<string, number>
  columnOrder?: Array<string>
  pinnedColumns?: Array<string>
  hiddenColumns?: Array<string>
  filter?: unknown | null
  sort?: Array<{
    field: string
    direction: 'asc' | 'desc'
  }> | null
}

type UpdateTableViewResponseRef1 = {
  id: string
  tableId: string
  name: string
  config: UpdateTableViewResponseRef0
  isDefault: boolean
  createdByEmail: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateTableViewResponse = {
  data: UpdateTableViewResponseRef1
}

/** `PATCH /api/v2/workflows/[workflowId]` */
export type UpdateWorkflowParams = {
  workflowId: string
}

export type UpdateWorkflowQuery = Record<string, never>

type UpdateWorkflowBodyRef0 = string

export type UpdateWorkflowBody = {
  name?: string
  description?: string | null
  folderPath?: UpdateWorkflowBodyRef0
}

type UpdateWorkflowResponseRef0 = {
  id: string
  webUrl: string
  name: string
  description: string | null
  folderPath: string
  workspaceId: string
  isDeployed: boolean
  deployedAt: string | null
  runCount: number
  lastRunAt: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateWorkflowResponse = {
  data: UpdateWorkflowResponseRef0
}

/** `PATCH /api/v2/tables/[tableId]/groups` */
export type UpdateWorkflowGroupParams = {
  tableId: string
}

export type UpdateWorkflowGroupQuery = Record<string, never>

export type UpdateWorkflowGroupBody = {
  workspaceId: string
  groupId: string
  workflowId?: string
  name?: string
  dependencies?: {
    columns?: Array<string>
  }
  outputs?: Array<{
    blockId?: string
    path?: string
    outputId?: string
    columnName: string
  }>
  newOutputColumns?: Array<{
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required?: boolean
    unique?: boolean
  }>
  mappingUpdates?: Array<{
    columnName: string
    blockId: string
    path: string
    newName?: string
  }>
  inputMappings?: Array<{
    inputName: string
    columnName: string
  }>
  deploymentMode?: 'live' | 'deployed'
  type?: 'manual' | 'enrichment'
  autoRun?: boolean
}

type UpdateWorkflowGroupResponseRef0 = {
  id: string
  workflowId: string
  enrichmentId?: string
  name?: string
  type?: 'manual' | 'enrichment'
  dependencies?: {
    columns?: Array<string>
  }
  outputs: Array<{
    blockId: string
    path: string
    outputId?: string
    columnName: string
  }>
  inputMappings?: Array<{
    inputName: string
    columnName: string
  }>
  deploymentMode: 'live' | 'deployed'
  autoRun?: boolean
}

type UpdateWorkflowGroupResponseRef1 = {
  group: UpdateWorkflowGroupResponseRef0
  columns: Array<{
    id?: string
    name: string
    type: 'string' | 'number' | 'currency' | 'boolean' | 'date' | 'ttl' | 'json' | 'select'
    required: boolean
    unique: boolean
    workflowGroupId?: string
    options?: Array<{
      id: string
      name: string
    }>
    multiple?: boolean
    currencyCode?: string
  }>
}

export type UpdateWorkflowGroupResponse = {
  data: UpdateWorkflowGroupResponseRef1
}

/** `PATCH /api/v2/workflow-mcp-servers/[serverId]` */
export type UpdateWorkflowMcpServerParams = {
  serverId: string
}

export type UpdateWorkflowMcpServerQuery = Record<string, never>

export type UpdateWorkflowMcpServerBody = {
  name?: string
  description?: string | null
  isPublic?: boolean
}

type UpdateWorkflowMcpServerResponseRef0 = {
  id: string
  name: string
  description: string | null
  isPublic: boolean
  mcpServerUrl: string
  createdAt: string
  updatedAt: string
}

export type UpdateWorkflowMcpServerResponse = {
  data: UpdateWorkflowMcpServerResponseRef0
}

/** `PATCH /api/v2/workflows/[workflowId]/deployment` */
export type UpdateWorkflowPublicApiParams = {
  workflowId: string
}

export type UpdateWorkflowPublicApiQuery = Record<string, never>

export type UpdateWorkflowPublicApiBody = {
  isPublicApi: boolean
}

type UpdateWorkflowPublicApiResponseRef0 = {
  id: string
  isPublicApi: boolean
}

export type UpdateWorkflowPublicApiResponse = {
  data: UpdateWorkflowPublicApiResponseRef0
}

/** `PATCH /api/v2/workflows/[workflowId]/triggers/[blockId]` */
export type UpdateWorkflowTriggerParams = {
  workflowId: string
  blockId: string
}

export type UpdateWorkflowTriggerQuery = Record<string, never>

export type UpdateWorkflowTriggerBody = {
  enabled: boolean
}

type UpdateWorkflowTriggerResponseRef0 = {
  blockId: string
  kind: 'schedule' | 'polling' | 'event' | 'webhook'
  provider: string | null
  enabled: boolean
  status: 'active' | 'disabled' | 'completed'
  disabledReason:
    | 'consecutive_failures'
    | 'authentication_error'
    | 'authorization_error'
    | 'workflow_not_found'
    | 'invalid_schedule'
    | 'paid_plan_required'
    | null
  failedCount: number
  lastFailedAt: string | null
  nextRunAt: string | null
  lastRanAt: string | null
  cronExpression: string | null
  timezone: string | null
  url: string | null
}

export type UpdateWorkflowTriggerResponse = {
  data: UpdateWorkflowTriggerResponseRef0
}

/** `PATCH /api/v2/workflows/[workflowId]/versions/[version]` */
export type UpdateWorkflowVersionParams = {
  version: number
  workflowId: string
}

export type UpdateWorkflowVersionQuery = Record<string, never>

export type UpdateWorkflowVersionBody = {
  name?: string
  description?: string | null
}

type UpdateWorkflowVersionResponseRef0 = {
  version: number
  name: string | null
  description: string | null
}

export type UpdateWorkflowVersionResponse = {
  data: UpdateWorkflowVersionResponseRef0
}

/** `PATCH /api/v2/workspaces/[workspaceId]` */
export type UpdateWorkspaceParams = {
  workspaceId: string
}

export type UpdateWorkspaceQuery = Record<string, never>

export type UpdateWorkspaceBody = {
  name?: string
  logoUrl?: string | null
}

type UpdateWorkspaceResponseRef0 = {
  id: string
  name: string
  color: string
  logoUrl: string | null
  memberCount: number
  createdAt: string
  updatedAt: string
}

export type UpdateWorkspaceResponse = {
  data: UpdateWorkspaceResponseRef0
}

/** `PUT /api/v2/workspaces/[workspaceId]/fork/exclusions` */
export type UpdateWorkspaceForkExclusionsParams = {
  workspaceId: string
}

export type UpdateWorkspaceForkExclusionsQuery = Record<string, never>

export type UpdateWorkspaceForkExclusionsBody = {
  workflowIds: Array<string>
  forkSyncExcluded: boolean
}

type UpdateWorkspaceForkExclusionsResponseRef0 = {
  updated: number
}

export type UpdateWorkspaceForkExclusionsResponse = {
  data: UpdateWorkspaceForkExclusionsResponseRef0
}

/** `PUT /api/v2/workspaces/[workspaceId]/fork/mappings` */
export type UpdateWorkspaceForkMappingsParams = {
  workspaceId: string
}

export type UpdateWorkspaceForkMappingsQuery = Record<string, never>

export type UpdateWorkspaceForkMappingsBody = {
  otherWorkspaceId: string
  direction: 'push' | 'pull'
  mappings: Array<{
    resourceType:
      | 'oauth_credential'
      | 'service_account_credential'
      | 'env_var'
      | 'table'
      | 'knowledge_base'
      | 'file'
      | 'file_folder'
      | 'mcp_server'
      | 'custom_block'
      | 'custom_tool'
      | 'skill'
      | 'sandbox'
    sourceId: string
    targetId: string | null
  }>
}

type UpdateWorkspaceForkMappingsResponseRef0 = {
  updated: number
}

export type UpdateWorkspaceForkMappingsResponse = {
  data: UpdateWorkspaceForkMappingsResponseRef0
}

/** `PATCH /api/v2/workspaces/[workspaceId]/members/[userId]` */
export type UpdateWorkspaceMemberParams = {
  workspaceId: string
  userId: string
}

export type UpdateWorkspaceMemberQuery = Record<string, never>

export type UpdateWorkspaceMemberBody = {
  role: 'admin' | 'write' | 'read'
}

type UpdateWorkspaceMemberResponseRef0 = {
  userId: string
  email: string
  name: string
  image: string | null
  role: 'admin' | 'write' | 'read'
  isExternal: boolean
  joinedAt: string
}

export type UpdateWorkspaceMemberResponse = {
  data: UpdateWorkspaceMemberResponseRef0
}

/** `POST /api/v2/knowledge/[knowledgeBaseId]/documents` */
export type UploadKnowledgeDocumentParams = {
  knowledgeBaseId: string
}

export type UploadKnowledgeDocumentQuery = {
  workspaceId: string
}

type UploadKnowledgeDocumentResponseRef0 = {
  id: string
  knowledgeBaseId: string
  filename: string
  fileSize: number
  mimeType: string
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  chunkCount: number
  tokenCount: number
  characterCount: number
  enabled: boolean
  createdAt: string | null
  lastUsedAt: string | null
}

export type UploadKnowledgeDocumentResponse = {
  data: UploadKnowledgeDocumentResponseRef0
}

/** `POST /api/v2/credentials/[credentialId]/members` */
export type UpsertCredentialMemberParams = {
  credentialId: string
}

export type UpsertCredentialMemberQuery = {
  workspaceId: string
}

export type UpsertCredentialMemberBody = {
  userId: string
  role: 'admin' | 'member'
}

export type UpsertCredentialMemberResponse = {
  data: {
    userId: string
    role: 'admin' | 'member'
    created: boolean
  }
}

/** `PATCH /api/v2/files/[fileId]/share` */
export type UpsertFileShareParams = {
  fileId: string
}

export type UpsertFileShareQuery = Record<string, never>

export type UpsertFileShareBody = {
  workspaceId: string
  isActive: boolean
  authType?: 'public' | 'password' | 'email' | 'sso'
  password?: string
  allowedEmails?: Array<string>
}

type UpsertFileShareResponseRef0 = {
  id: string
  token: string
  url: string
  isActive: boolean
  resourceType: 'file' | 'folder'
  resourceId: string
  authType: 'public' | 'password' | 'email' | 'sso'
  hasPassword: boolean
  allowedEmails: Array<string>
}

export type UpsertFileShareResponse = {
  data: UpsertFileShareResponseRef0
}

/** `POST /api/v2/tables/[tableId]/rows/upsert` */
export type UpsertTableRowParams = {
  tableId: string
}

export type UpsertTableRowQuery = Record<string, never>

type UpsertTableRowBodyRef0 = Record<string, unknown>

export type UpsertTableRowBody = {
  workspaceId: string
  data: UpsertTableRowBodyRef0
  conflictTarget?: string
}

type UpsertTableRowResponseRef0 = Record<string, unknown>

type UpsertTableRowResponseRef1 = {
  status: string
  executionId: string | null
  workflowId: string
  error: string | null
  runningBlockIds: Array<string>
  blockErrors: Record<string, string>
  canceledAt: string | null
}

type UpsertTableRowResponseRef2 = {
  id: string
  data: UpsertTableRowResponseRef0
  runState?: { [key: string]: UpsertTableRowResponseRef1 }
  createdAt: string
  updatedAt: string
}

type UpsertTableRowResponseRef3 = {
  row: UpsertTableRowResponseRef2
  operation: 'insert' | 'update'
}

export type UpsertTableRowResponse = {
  data: UpsertTableRowResponseRef3
}

/** `POST /api/v2/organizations/[organizationId]/domains/[domainId]/verify` */
export type VerifyOrganizationDomainParams = {
  organizationId: string
  domainId: string
}

export type VerifyOrganizationDomainQuery = Record<string, never>

export type VerifyOrganizationDomainBody = Record<string, never>

export type VerifyOrganizationDomainResponse = {
  data: {
    id: string
    domain: string
    status: 'pending' | 'verified'
    verifiedAt: string | null
    challengeHost: string
    txtRecordValue: string | null
  }
}

/**
 * Every v2 operation, keyed by name.
 *
 * `query`, `body`, and `headers` describe each field well enough for the CLI
 * to build a flag for it and coerce the string argv gives back: its kind,
 * whether it is required, its enum values, and its server-side default. A slot
 * the contract does not declare is absent. Discriminated bodies carry branch
 * field maps; other unions fall back to taking their variant data as JSON.
 * Headers the CLI sets itself, such as the API key, are never listed.
 *
 * `summary` is the operation's one-line description, lifted from the OpenAPI
 * specs so `--help` reuses prose that is already written and already checked.
 *
 * `workspaceKeyUnsupported` marks an operation whose spec says a workspace
 * API key is rejected, so `--help` can say so before the request is sent.
 */
export const V2_OPERATIONS = {
  abortFileUpload: {
    method: 'DELETE',
    path: '/api/v2/files/uploads/[uploadId]',
    pathParams: ['uploadId'] as const,
    pathParamDocs: { uploadId: 'Upload session identifier.' },
    responseMode: 'json',
    summary: 'Abort file upload',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the upload session.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  abortKnowledgeDocumentUpload: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]',
    pathParams: ['knowledgeBaseId', 'uploadId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      uploadId: 'Upload session identifier returned when the upload was created.',
    },
    responseMode: 'json',
    summary: 'Abort document upload',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  abortProjectFileUpload: {
    method: 'DELETE',
    path: '/api/v2/projects/[projectId]/files/uploads/[uploadId]',
    pathParams: ['projectId', 'uploadId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      uploadId: 'Upload session identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Abort Project file upload',
    workspaceKeyUnsupported: true,
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  activateWorkflowVersion: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/versions/[version]/activate',
    pathParams: ['workflowId', 'version'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      version: 'Numeric deployment version.',
    },
    responseMode: 'json',
    summary: 'Activate workflow version',
    workspaceKeyUnsupported: true,
  },
  addAccessGrantMembers: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]/members',
    pathParams: ['organizationId', 'grantId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      grantId: 'Access grant identifier.',
    },
    responseMode: 'json',
    summary: 'Add access grant members',
    workspaceKeyUnsupported: true,
    body: {
      members: {
        kind: 'array',
        required: true,
        describe:
          'Organization members to name. Someone already on the grant is left as they are; change their end date on the member instead.',
      },
    },
  },
  addOrganizationDomain: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/domains',
    pathParams: ['organizationId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
    },
    responseMode: 'json',
    summary: 'Add organization domain',
    workspaceKeyUnsupported: true,
    body: {
      domain: {
        kind: 'string',
        required: true,
        describe: 'Domain to claim and verify through a DNS TXT record.',
      },
    },
  },
  addTableColumn: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/columns',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Add column',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      column: {
        kind: 'object',
        required: true,
        describe:
          'Column definition to add: {"name":"status","type":"string"}. Column fields: id - Optional client-provided column identifier; name (required) - Column name; type (required) - Column data type; required - Whether inserts must supply a value for this column; unique - Whether values in the column must be unique; options - Select options for select-type columns, as [{"id":"open","name":"Open"}]; multiple - Whether a select column accepts multiple values; currencyCode - ISO 4217 code for currency columns; position - Zero-based insertion position for the column. A column\'s type is one of string, number, currency, boolean, date, json, select; a select column also takes options.',
      },
    },
  },
  addWorkflowGroup: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/groups',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Add workflow group',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      group: {
        kind: 'object',
        required: true,
        describe: 'Workflow or enrichment producer definition.',
      },
      outputColumns: {
        kind: 'array',
        default: [],
        describe:
          'Columns to create for producer outputs. An entry naming a column the table already has attaches that column to the group instead of creating it (its `type` must match), and an output whose column already exists may omit its entry entirely — so `[]` attaches existing columns only.',
      },
      autoRun: {
        kind: 'boolean',
        default: false,
        describe: 'Whether to schedule existing rows after group creation.',
      },
    },
  },
  addWorkspaceFilesToKnowledgeBase: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/from-workspace-files',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Index workspace files',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns both the files and the base.',
      },
      fileReferences: {
        kind: 'array',
        required: true,
        describe:
          'Workspace file IDs or paths to index. Prefer IDs or canonical `files/<folder>/<name>` paths. Duplicates resolving to the same file are indexed once.',
      },
    },
  },
  applyWorkflowOperations: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/operations',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Apply workflow operations',
    workspaceKeyUnsupported: true,
    query: {
      dry: {
        kind: 'boolean',
        describe:
          'Validate and lint without writing, auditing, or notifying collaborators. Returns the same validation, preparation warnings, lint findings, and ID-ownership conflicts (`409`) as a committed write. `needsRedeployment` describes the pre-write state. For semantic operations, `mintedBlockIds` is empty; `previewBlockIds` contains provisional IDs with a warning, since committing mints new IDs.',
      },
    },
    body: {
      operations: { kind: 'array', required: true, describe: 'Edits to apply, in a single batch.' },
      atomic: {
        kind: 'boolean',
        default: false,
        describe:
          'Fail the whole batch when any operation is declined or any block input would be dropped. The default applies what it can and reports the rest in `skipped` and `inputValidationErrors`; `true` writes nothing and answers `409` instead.',
      },
      layout: {
        kind: 'enum',
        values: ['targeted', 'none'] as const,
        default: 'targeted',
        describe:
          'Whether to reposition blocks the batch touched. `targeted` (default) nudges only the affected subgraph; `none` leaves every position exactly as supplied.',
      },
      setBlockEnabled: {
        kind: 'array',
        describe:
          'Blocks to enable or disable, applied after `operations`. Disabling a loop or parallel cascades to its unlocked descendants; enabling a block whose container is disabled is declined.',
      },
    },
  },
  applyWorkflowSource: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/source',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Apply workflow source',
    workspaceKeyUnsupported: true,
    query: {
      dry: {
        kind: 'boolean',
        describe:
          'Run every check without writing, auditing, or notifying collaborators. Findings, errors included, come back in `diagnostics` with `applied: false` and a `200`, and the files, lock and fingerprint show what a committed write would store. A request refused before the source is evaluated (an invalid or oversized body, a locked workflow or folder) gets the same status as without `dry`, and a create under a taken name answers `409`.',
      },
      allowDelete: {
        kind: 'boolean',
        describe:
          'Allow the apply to delete blocks and variables the source no longer declares. Without it, an apply that would delete any block is refused with `E_APPLY_BLOCK_DELETE`, and one that would delete any variable with `E_APPLY_VARIABLE_DELETE`, naming them.',
      },
    },
    body: {
      files: {
        kind: 'object',
        required: true,
        describe:
          'Relative path → file text: `workflow.ts` plus every function-code file it references (for example `functions/score.js`). At most 2001 files and 4000000 bytes together, for a workflow of at most 2000 blocks.',
      },
      lock: {
        kind: 'object',
        required: true,
        describe:
          'Identity sidecar (`.sim/lock.json`): binds the keys in the source to stored ids.',
      },
      base: {
        kind: 'object',
        required: true,
        describe:
          'Where and when the source was read (`.sim/base.json`). The apply answers `409` when the saved draft no longer matches `base.fingerprint`, and `400` when `base.workflowId` names another workflow.',
      },
      provenance: { kind: 'object', describe: 'Where the source came from, for the audit log.' },
    },
  },
  applyWorkflowVariables: {
    method: 'PATCH',
    path: '/api/v2/workflows/[workflowId]/variables',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Update workflow variables',
    body: {
      operations: {
        kind: 'array',
        required: true,
        describe: 'Variable changes to apply, in order.',
      },
    },
  },
  applyWorkspaceSource: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/source',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to read or apply.' },
    responseMode: 'json',
    summary: 'Apply workspace source',
    query: {
      dry: {
        kind: 'boolean',
        describe:
          'Plan, check and authorize every change without writing. Findings, errors included, come back in `diagnostics` with a `200`.',
      },
    },
    body: {
      files: {
        kind: 'object',
        required: true,
        describe:
          'Directory path → text for every managed kind: declarations (`tables/leads.ts`) and workflow folders (`workflows/ingest/workflow.ts`, `functions/*`, `.sim/lock.json`, `.sim/base.json`). A workflow folder sent with only its `.sim/base.json` is unchanged.',
      },
      blobs: {
        kind: 'array',
        describe:
          'Binary files by path, with the SHA-256 and size of their bytes. Their bytes must be staged first: `sim workspaces source apply` stages them, or upload them with Stage Workspace Source Blobs (not available over MCP). An apply with any missing is refused with `E_BLOB_MISSING` and writes nothing.',
      },
      base: {
        kind: 'object',
        describe:
          '`.sim/base.json`: per resource, the id and fingerprint the directory was read at. Apply compares it with the server to tell a local edit from a server change.',
      },
      kinds: {
        kind: 'array',
        required: true,
        describe:
          'The kind folders the directory holds, empty ones included. A kind is managed only when listed here or when a file of it is sent.',
      },
      options: { kind: 'object', describe: 'How far the apply may go.' },
      provenance: { kind: 'object', describe: 'Where the directory came from, for the audit log.' },
    },
  },
  archiveProjectFileItems: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/archive',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'Archive Project File Items',
    workspaceKeyUnsupported: true,
    body: {
      fileIds: { kind: 'array', default: [], describe: 'Identifiers of the files to archive.' },
      folderIds: {
        kind: 'array',
        default: [],
        describe:
          'Identifiers of folders to archive recursively, including their files and descendants.',
      },
    },
  },
  askOrganizationAssistant: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/assistant',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization whose Assistant to ask.' },
    responseMode: 'json',
    summary: 'Ask organization Assistant',
    body: {
      startDate: {
        kind: 'string',
        describe:
          'Live search: inclusive lower date bound. For a specific day or bounded date range, always supply endDate too, including exact-title lookups; startDate alone means an open-ended "since" search. Calendar, Google Meet, Zoom, Fireflies and Granola use event or meeting start; Gmail/Slack use message time; other sources use modification time. Include the user’s timezone offset.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Live search: exclusive upper date bound. Include this with startDate whenever the request names a specific day or bounded range, even if the title uniquely identifies a result. For whole days, startDate is local midnight on the first included day and endDate is local midnight after the final included day. Preserve the timezone offset at each boundary.',
      },
      sortBy: {
        kind: 'enum',
        values: ['relevance', 'newest', 'oldest'] as const,
        describe:
          'Live search ordering by relevance or the provider date used by startDate/endDate. Date sorting covers retrieved results; inspect partial coverage before claiming latest or earliest overall. Without search terms or dates, newest or oldest lists items up to now.',
      },
      source: {
        kind: 'string',
        describe: 'Connector type or upload source; narrows the selected search scope.',
      },
      modifiedAfter: {
        kind: 'string',
        describe: 'ISO datetime; restricts results to documents modified after this time.',
      },
      modifiedBefore: {
        kind: 'string',
        describe: 'ISO datetime; restricts results to documents modified before this time.',
      },
      documentIds: {
        kind: 'array',
        describe:
          'Document IDs returned by search or selected by the user; narrows retrieval to these documents.',
      },
      query: { kind: 'string', required: true, describe: 'The question.' },
      chatId: {
        kind: 'string',
        describe:
          'The `chatId` of an earlier answer, to ask a follow-up in that conversation. Omitted, a new one starts.',
      },
      stream: {
        kind: 'boolean',
        default: false,
        describe:
          'Stream the answer as it is written, as one JSON object per line (`application/x-ndjson`), instead of returning it whole.',
      },
      saveChat: {
        kind: 'boolean',
        default: false,
        describe:
          'Show the conversation in the caller’s Assistant chat list. Off, it is stored only so its `chatId` can continue it. On a follow-up, true adds it to the list, and false never removes it.',
      },
    },
  },
  bulkDeleteFiles: {
    method: 'POST',
    path: '/api/v2/files/bulk-delete',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Delete files',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the files.' },
      fileIds: {
        kind: 'array',
        required: true,
        describe:
          'Files to delete, each by identifier or by the VFS path of a live file: `files/<folder>/<name>`. Pass the id when two files in a folder have names that display alike. At most 100 entries may be paths.',
      },
    },
  },
  bulkDeleteTables: {
    method: 'POST',
    path: '/api/v2/tables/bulk-delete',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Bulk delete tables and folders',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns every selected item.',
      },
      tableIds: { kind: 'array', default: [], describe: 'Tables to archive, by identifier.' },
      folderPaths: {
        kind: 'array',
        describe:
          'Table folders to delete, by canonical path. Each cascades to everything inside it.',
      },
    },
  },
  bulkDownloadFiles: {
    method: 'GET',
    path: '/api/v2/files/bulk-download',
    pathParams: [] as const,
    responseMode: 'binary',
    summary: 'Bulk download files',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace containing the selection.',
      },
      fileIds: {
        kind: 'string',
        describe: 'File identifiers to include, comma-separated. At most 100 entries.',
      },
      folderPaths: {
        kind: 'string',
        describe:
          'Comma-separated folder paths whose contents are included recursively. Up to 100 paths; resolved files share the 100-file download limit. Unknown paths are rejected.',
      },
    },
  },
  bulkSaveKnowledgeTagDefinitions: {
    method: 'PUT',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Bulk save tag definitions',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      definitions: {
        kind: 'array',
        required: true,
        describe: 'Tag definitions to create or update on the knowledge base.',
      },
    },
  },
  bulkUpdateKnowledgeChunks: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'json',
    summary: 'Bulk update chunks',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      operation: {
        kind: 'enum',
        required: true,
        values: ['enable', 'disable', 'delete'] as const,
        describe: 'What to do with the selected chunks.',
      },
      chunkIds: {
        kind: 'array',
        required: true,
        describe:
          'Chunks to operate on, by identifier. An id naming no chunk in the document is reported in errors and does not fail the request.',
      },
    },
  },
  bulkUpdateKnowledgeDocuments: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Bulk enable or disable documents',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      operation: {
        kind: 'enum',
        required: true,
        values: ['enable', 'disable'] as const,
        describe: 'Whether the selected documents become enabled or disabled for search.',
      },
      documentIds: { kind: 'array', describe: 'Documents to update, by identifier.' },
      selectAll: {
        kind: 'boolean',
        describe:
          'Update every document in the knowledge base instead of an explicit list, narrowed by `enabledFilter`.',
      },
      enabledFilter: {
        kind: 'enum',
        values: ['all', 'enabled', 'disabled'] as const,
        describe: 'With `selectAll`, restrict the update to documents in this state.',
      },
    },
  },
  bulkUpdateTableRows: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/rows/bulk-update',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Bulk update rows',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      updates: {
        kind: 'array',
        required: true,
        describe: 'One merge patch per row. Each row identifier may appear at most once.',
      },
    },
  },
  callCustomSearchSourceTool: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/call',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Call custom Search source tool',
    workspaceKeyUnsupported: true,
    body: {
      tool: { kind: 'string', required: true, describe: 'Tool name on the MCP server.' },
      arguments: {
        kind: 'object',
        default: {},
        describe: 'Arguments of the call, as the tool’s input schema describes them.',
      },
    },
  },
  cancelKnowledgeImport: {
    method: 'DELETE',
    path: '/api/v2/knowledge/imports/[importId]',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique knowledge-base import identifier.' },
    responseMode: 'json',
    summary: 'Cancel knowledge base import',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the import.' },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        describe:
          'Signed upload control token returned when the import was created; required to read or cancel the import before its upload completes.',
      },
    },
  },
  cancelOrganizationAccessRequest: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/access-requests/[requestId]/cancel',
    pathParams: ['organizationId', 'requestId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the access requests.',
      requestId: 'Access request identifier.',
    },
    responseMode: 'json',
    summary: 'Cancel organization access request',
    workspaceKeyUnsupported: true,
  },
  cancelTableDispatch: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/dispatches/[dispatchId]',
    pathParams: ['tableId', 'dispatchId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      dispatchId: 'Unique table run-dispatch identifier.',
    },
    responseMode: 'json',
    summary: 'Cancel run dispatch',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
  },
  cancelTableExport: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/exports/[exportId]',
    pathParams: ['tableId', 'exportId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      exportId: 'Unique table-export identifier.',
    },
    responseMode: 'json',
    summary: 'Cancel table export',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
  },
  cancelTableImport: {
    method: 'DELETE',
    path: '/api/v2/tables/imports/[importId]',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique table-import identifier.' },
    responseMode: 'json',
    summary: 'Cancel table import',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        describe: 'Signed upload control token returned when an upload-backed import was created.',
      },
    },
  },
  cancelTableRuns: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/cancel-runs',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Cancel column runs',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      scope: {
        kind: 'enum',
        required: true,
        values: ['all', 'row'] as const,
        describe: 'Whether to cancel across the table or one row.',
      },
      rowId: { kind: 'string', describe: 'Row whose runs should be canceled for row scope.' },
      filter: {
        kind: 'unknown',
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
      excludeRowIds: { kind: 'array', describe: 'Rows excluded from an all-scope cancellation.' },
    },
  },
  cancelWorkflowRun: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/runs/[runId]/cancel',
    pathParams: ['workflowId', 'runId'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      runId: 'Unique workflow run identifier.',
    },
    responseMode: 'json',
    summary: 'Cancel workflow run',
  },
  cancelWorkspaceAccessRequest: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/access-requests/[requestId]/cancel',
    pathParams: ['workspaceId', 'requestId'] as const,
    pathParamDocs: {
      workspaceId: 'Workspace in which the acting user requests access.',
      requestId: 'Access request identifier.',
    },
    responseMode: 'json',
    summary: 'Cancel workspace access request',
    workspaceKeyUnsupported: true,
  },
  chat: {
    method: 'POST',
    path: '/api/v2/chat',
    pathParams: [] as const,
    responseMode: 'json',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace the conversation runs in.',
      },
      message: { kind: 'string', required: true, describe: 'The message to send to Sim.' },
      conversationId: {
        kind: 'string',
        describe: 'Conversation to continue; a new one starts when omitted.',
      },
      effort: {
        kind: 'enum',
        values: ['low', 'medium', 'high', 'xhigh', 'max'] as const,
        describe: 'Model effort for this turn; defaults to the deployment default (high).',
      },
    },
  },
  clearOrganizationWorkspaceBudget: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit',
    pathParams: ['organizationId', 'workspaceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      workspaceId: 'Workspace of this organization. Use List Organization Workspaces to find it.',
    },
    responseMode: 'json',
    summary: 'Remove workspace credit budget',
    workspaceKeyUnsupported: true,
  },
  compareWorkflowVersions: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/versions/compare',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Compare workflow versions',
    query: {
      base: {
        kind: 'integer',
        required: true,
        maximum: 2147483647,
        describe: 'Deployment version to compare from.',
      },
      target: {
        kind: 'integer',
        required: true,
        maximum: 2147483647,
        describe: 'Deployment version to compare to, in the same workflow.',
      },
    },
  },
  completeFileUpload: {
    method: 'POST',
    path: '/api/v2/files/uploads/[uploadId]/complete',
    pathParams: ['uploadId'] as const,
    pathParamDocs: { uploadId: 'Upload session identifier.' },
    responseMode: 'json',
    summary: 'Complete file upload',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the upload session.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  completeKnowledgeDocumentUpload: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/complete',
    pathParams: ['knowledgeBaseId', 'uploadId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      uploadId: 'Upload session identifier returned when the upload was created.',
    },
    responseMode: 'json',
    summary: 'Complete document upload',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  completeKnowledgeImport: {
    method: 'POST',
    path: '/api/v2/knowledge/imports/[importId]/complete',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique knowledge-base import identifier.' },
    responseMode: 'json',
    summary: 'Complete knowledge base import upload',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the import.' },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  completeProjectFileUpload: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/uploads/[uploadId]/complete',
    pathParams: ['projectId', 'uploadId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      uploadId: 'Upload session identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Complete Project file upload',
    workspaceKeyUnsupported: true,
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  completeSourcePermissionImport: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/[importId]/complete',
    pathParams: ['organizationId', 'sourceId', 'importId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Search source identifier.',
      importId: 'Permission import identifier.',
    },
    responseMode: 'json',
    summary: 'Complete source permission import',
    body: {
      discoveryId: {
        kind: 'string',
        describe: 'Fresh discovery started after the final part for this import.',
      },
    },
  },
  completeTableImport: {
    method: 'POST',
    path: '/api/v2/tables/imports/[importId]/complete',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique table-import identifier.' },
    responseMode: 'json',
    summary: 'Complete table import upload',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  copyFileItems: {
    method: 'POST',
    path: '/api/v2/files/copy',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Copy File Items',
    workspaceKeyUnsupported: true,
    body: {
      source: {
        kind: 'object',
        required: true,
        describe: 'Selection to read under the source owner.',
      },
      destination: {
        kind: 'object',
        required: true,
        describe: 'Destination requiring file write access.',
      },
    },
  },
  createAccessGrant: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/access-grants',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the grants.' },
    responseMode: 'json',
    summary: 'Create access grant',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', required: true, describe: 'Grant name, unique in the organization.' },
      reason: {
        kind: 'string',
        required: true,
        describe: 'Why these people have these items, shown wherever the grant decides a setting.',
      },
      items: {
        kind: 'array',
        required: true,
        describe:
          'Items to give. Each lifts a setting the governing permission group marks as requestable; settings the group withholds from requests stay withheld. Prerequisites are added as items of their own.',
      },
      appliesEverywhere: {
        kind: 'boolean',
        describe:
          'Whether the grant applies everywhere: in every workspace of the organization and outside any workspace. Items that only take effect outside a workspace, such as Search API, need it. Otherwise send `workspaceIds`, which a new grant needs.',
      },
      workspaceIds: {
        kind: 'array',
        describe:
          'Workspaces the grant applies in, at least one; not allowed with `appliesEverywhere: true`.',
      },
      endsAt: { kind: 'string', describe: 'When the whole grant ends. Omit or null for no end.' },
      members: { kind: 'array', describe: 'Organization members to name on the grant.' },
      directoryGroupId: {
        kind: 'string',
        describe:
          'A directory (SCIM) group of the organization whose members the grant also applies to, as the directory syncs them.',
      },
    },
  },
  createCredentialConnection: {
    method: 'POST',
    path: '/api/v2/credentials/connections',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create credential connection',
    workspaceKeyUnsupported: true,
    opaqueBody: true,
  },
  createCredentialWorkloadIdentitySubject: {
    method: 'POST',
    path: '/api/v2/credentials/workload-identity/subjects',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create workload identity subject',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that will own the keyless credential.',
      },
      providerId: {
        kind: 'enum',
        required: true,
        values: [
          'aws-service-account',
          'databricks-service-account',
          'snowflake-service-account',
          'microsoft-app-service-account',
          'google-service-account',
        ] as const,
        describe:
          'Service-account provider the keyless credential will be created under; pass the same value to Create service-account credential. The response and List credential providers name the fields its keyless configuration needs.',
      },
      subject: {
        kind: 'string',
        describe:
          'A subject Sim issued to you earlier that no credential has saved yet. Renews its proof instead of issuing a new subject, so a trust configuration that already allows it keeps working. Refused with `WORKLOAD_IDENTITY_SUBJECT_NOT_PENDING` once a credential saves it, after its hold ends, or for a subject issued to someone else.',
      },
    },
  },
  createCustomSearchSource: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Create custom Search source',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', required: true, describe: 'Name people see for the source.' },
      url: { kind: 'string', required: true, describe: 'Address of the MCP server.' },
      authorizationServer: {
        kind: 'string',
        required: true,
        describe:
          'Sign-in service the server uses, exactly as Inspect custom Search source returns it.',
      },
      headers: { kind: 'array', default: [], describe: 'Extra headers Sim sends to the server.' },
      oauthClientId: {
        kind: 'string',
        default: null,
        describe: 'OAuth client identifier, when the sign-in service needs one.',
      },
      oauthClientSecret: {
        kind: 'string',
        describe: 'Secret of that OAuth client. Stored encrypted and never returned.',
      },
    },
  },
  createCustomTool: {
    method: 'POST',
    path: '/api/v2/custom-tools',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create custom tool',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the custom tool.',
      },
      title: {
        kind: 'string',
        required: true,
        describe: 'Display title, unique within the workspace.',
      },
      schema: {
        kind: 'object',
        required: true,
        describe: 'OpenAI-style function declaration describing the callable tool surface.',
      },
      code: {
        kind: 'string',
        required: true,
        describe: 'Tool implementation executed in the sandboxed function runtime.',
      },
    },
  },
  createFile: {
    method: 'POST',
    path: '/api/v2/files',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create file',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the file.',
      },
      name: {
        kind: 'string',
        required: true,
        describe:
          'File name, including its extension. Path separators and dot segments are rejected.',
      },
      contentType: {
        kind: 'string',
        describe: 'MIME type. When omitted, it is inferred from the file extension.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Canonical containing-folder path. Omit for the workspace root.',
      },
      content: {
        kind: 'string',
        default: '',
        describe:
          'Initial file content. Omit or send an empty string for a zero-byte file. The complete JSON request is capped at 10 MiB, including UTF-8 encoding, escaping, base64, and the envelope. The separate decoded-file limit is 50 MiB. Use an upload session for larger payloads.',
      },
      encoding: {
        kind: 'enum',
        values: ['utf-8', 'base64'] as const,
        default: 'utf-8',
        describe: 'Encoding of the content field.',
      },
    },
  },
  createFileFolder: {
    method: 'POST',
    path: '/api/v2/files/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create folder',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the folder.',
      },
      path: { kind: 'string', required: true, describe: 'Path of the folder to create.' },
    },
  },
  createFileUpload: {
    method: 'POST',
    path: '/api/v2/files/uploads',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create file upload',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which the file will be registered.',
      },
      name: { kind: 'string', required: true, describe: 'File name, including its extension.' },
      contentType: { kind: 'string', required: true, describe: 'MIME type of the uploaded file.' },
      size: {
        kind: 'integer',
        required: true,
        maximum: 5368709120,
        describe: 'Exact file size in bytes.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Canonical destination folder path. Omit for the workspace root.',
      },
    },
  },
  createFileUploadPartUrls: {
    method: 'POST',
    path: '/api/v2/files/uploads/[uploadId]/parts',
    pathParams: ['uploadId'] as const,
    pathParamDocs: { uploadId: 'Upload session identifier.' },
    responseMode: 'json',
    summary: 'Create file upload part URLs',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the upload session.',
      },
    },
    body: {
      partNumbers: {
        kind: 'array',
        required: true,
        describe: 'Multipart part numbers for which signed URLs should be created.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  createKnowledgeBase: {
    method: 'POST',
    path: '/api/v2/knowledge',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create knowledge base',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the knowledge base.',
      },
      name: { kind: 'string', required: true, describe: 'Human-readable knowledge base name.' },
      description: { kind: 'string', describe: 'Optional knowledge base description.' },
      chunkingConfig: {
        kind: 'object',
        describe: 'Chunking configuration; defaults are applied when omitted.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Containing folder path; omission creates the knowledge base at the root.',
      },
    },
  },
  createKnowledgeChunk: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'json',
    summary: 'Create chunk',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      content: {
        kind: 'string',
        required: true,
        describe:
          'Text embedded before the response. Search includes it when the chunk and document are enabled and the document has completed processing.',
      },
      enabled: {
        kind: 'boolean',
        default: true,
        describe: 'Whether the new chunk participates in search.',
      },
    },
  },
  createKnowledgeConnector: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Create knowledge connector',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      connectorType: { kind: 'string', required: true, describe: 'Registered connector type.' },
      credentialId: {
        kind: 'string',
        describe:
          'OAuth credential identifier for connector types whose `auth.mode` is `oauth` (see connector types), or a saved credential for an `apiKey` connector type that declares `auth.savedCredential` (such as Amazon S3 with a saved AWS credential); otherwise omit it for `apiKey` connectors.',
      },
      apiKey: {
        kind: 'string',
        describe:
          'Write-only API key for connector types whose `auth.mode` is `apiKey` (see connector types), or a personal access token for an OAuth connector that also accepts one, such as GitHub. Send it instead of `credentialId`. Pass a raw key, or a secret reference written as the whole value `{{SECRET_NAME}}`, which the server resolves; `$SECRET_NAME` is not a reference.',
      },
      sourceConfig: {
        kind: 'object',
        required: true,
        describe: 'Connector-specific source selection and filtering configuration.',
      },
      syncIntervalMinutes: {
        kind: 'integer',
        default: 1440,
        maximum: 525600,
        describe: 'Scheduled synchronization interval in minutes; zero disables scheduling.',
      },
    },
  },
  createKnowledgeDocumentUpload: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/uploads',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Create document upload',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      name: {
        kind: 'string',
        required: true,
        describe: 'Filename recorded on the knowledge document.',
      },
      contentType: {
        kind: 'string',
        required: true,
        describe: 'Supported MIME type for the document.',
      },
      size: {
        kind: 'integer',
        required: true,
        maximum: 104857600,
        describe: 'Exact file size in bytes.',
      },
      tag1: { kind: 'string', describe: 'Value for tag slot 1.' },
      tag2: { kind: 'string', describe: 'Value for tag slot 2.' },
      tag3: { kind: 'string', describe: 'Value for tag slot 3.' },
      tag4: { kind: 'string', describe: 'Value for tag slot 4.' },
      tag5: { kind: 'string', describe: 'Value for tag slot 5.' },
      tag6: { kind: 'string', describe: 'Value for tag slot 6.' },
      tag7: { kind: 'string', describe: 'Value for tag slot 7.' },
      processingOptions: { kind: 'object', describe: 'Optional processing recipe and language.' },
    },
  },
  createKnowledgeDocumentUploadPartUrls: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/uploads/[uploadId]/parts',
    pathParams: ['knowledgeBaseId', 'uploadId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      uploadId: 'Upload session identifier returned when the upload was created.',
    },
    responseMode: 'json',
    summary: 'Create document upload part URLs',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
    body: {
      partNumbers: {
        kind: 'array',
        required: true,
        describe: 'Multipart part numbers for which signed URLs should be created.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  createKnowledgeFolder: {
    method: 'POST',
    path: '/api/v2/knowledge/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create folder',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the folder.',
      },
      path: { kind: 'string', required: true, describe: 'Path of the folder to create.' },
    },
  },
  createKnowledgeImport: {
    method: 'POST',
    path: '/api/v2/knowledge/imports',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create knowledge base import',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the knowledge base.',
      },
      name: {
        kind: 'string',
        describe: "Name for the new knowledge base; defaults to the bundle's own name.",
      },
      source: {
        kind: 'object',
        required: true,
        describe: 'Bundle archive uploaded through signed transfer instructions.',
      },
    },
  },
  createKnowledgeImportPartUrls: {
    method: 'POST',
    path: '/api/v2/knowledge/imports/[importId]/parts',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique knowledge-base import identifier.' },
    responseMode: 'json',
    summary: 'Create knowledge base import part URLs',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the import.' },
    },
    body: {
      partNumbers: {
        kind: 'array',
        required: true,
        describe: 'Multipart part numbers for which signed URLs should be created.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  createKnowledgeTag: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Create tag',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      displayName: {
        kind: 'string',
        required: true,
        describe: 'Name tag filters and document reads use for this tag.',
      },
      fieldType: {
        kind: 'enum',
        values: ['text', 'number', 'date', 'boolean'] as const,
        default: 'text',
        describe:
          'Value type stored in the slot; it decides which slots are usable and which filter operators apply. Slot capacity per type: text 7, number 5, date 2, boolean 3.',
      },
      tagSlot: {
        kind: 'enum',
        values: [
          'tag1',
          'tag2',
          'tag3',
          'tag4',
          'tag5',
          'tag6',
          'tag7',
          'number1',
          'number2',
          'number3',
          'number4',
          'number5',
          'date1',
          'date2',
          'boolean1',
          'boolean2',
          'boolean3',
        ] as const,
        describe:
          'Slot to store the tag in. Omit to take the next free slot for the field type; a slot that does not belong to the field type, or one already in use, is rejected.',
      },
    },
  },
  createMcpServer: {
    method: 'POST',
    path: '/api/v2/mcp-servers',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create MCP server',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to register the server.',
      },
      name: { kind: 'string', required: true, describe: 'Server display name.' },
      description: { kind: 'string', describe: 'Optional server description.' },
      transport: {
        kind: 'enum',
        values: ['streamable-http'] as const,
        default: 'streamable-http',
        describe: 'Transport protocol. Defaults to `streamable-http` on creation.',
      },
      url: {
        kind: 'string',
        required: true,
        describe:
          'Absolute HTTP or HTTPS endpoint URL without `{{ENV_VAR}}` references. It determines server identity and is immutable: delete and recreate the server to change endpoints.',
      },
      authType: {
        kind: 'enum',
        values: ['none', 'headers', 'oauth'] as const,
        describe:
          'Authentication method. On creation, omission without `headers` probes once: an OAuth challenge selects `oauth`, an unauthenticated success selects `none`, and other outcomes fall back to `headers`. An OAuth client ID selects `oauth` when the method is omitted. Set explicitly to use headers with a server advertising OAuth; adding headers later does not change the saved method.',
      },
      headers: {
        kind: 'object',
        describe:
          'Write-only request headers sent to the server. Replaced wholesale rather than merged on update: sending this field drops every stored header it does not repeat.',
      },
      timeout: {
        kind: 'integer',
        default: 30000,
        maximum: 300000,
        describe: 'Per-request timeout in milliseconds. Defaults to 30000 on creation.',
      },
      retries: {
        kind: 'integer',
        default: 3,
        maximum: 10,
        describe: 'Number of retries per request. Defaults to 3 on creation.',
      },
      enabled: {
        kind: 'boolean',
        default: true,
        describe: "Whether workflows can use the server's tools. Defaults to true on creation.",
      },
      oauthClientId: {
        kind: 'string',
        describe:
          'Pre-registered OAuth client identifier. Changing it on update revokes the stored OAuth grant and forces reauthorization.',
      },
      oauthClientSecret: {
        kind: 'string',
        describe:
          'Write-only pre-registered OAuth client secret. Sending it on update as null or a new value revokes the stored OAuth grant and forces reauthorization, as does switching away from OAuth authentication.',
      },
    },
  },
  createOrganizationAccessRequest: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/access-requests',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the access requests.' },
    responseMode: 'json',
    summary: 'Create organization access request',
    workspaceKeyUnsupported: true,
    body: {
      target: {
        kind: 'unknown',
        required: true,
        describe:
          'Target returned by Discover Workspace Access Requests or Discover Organization Access Requests. The target must currently be requestable.',
      },
      reason: {
        kind: 'string',
        default: '',
        describe: 'Why the requester needs this access. Shown to reviewers.',
      },
      requesterUserId: {
        kind: 'string',
        describe:
          'User identifier of the organization member to file the request for; the request is theirs. For organization owners and Admins, and organization API keys with `access-requests:create`, which must name a member.',
      },
      context: {
        kind: 'object',
        describe:
          'Your record of the request, stored with it and its audit record. Every field is optional. For organization owners and Admins, and organization API keys with `access-requests:create`.',
      },
    },
  },
  createOrganizationInvitation: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/invitations',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Create organization invitation',
    workspaceKeyUnsupported: true,
    body: {
      email: { kind: 'string', required: true, describe: 'Email address of the person to invite.' },
      role: {
        kind: 'enum',
        values: ['member', 'admin'] as const,
        default: 'member',
        describe:
          'Organization role to offer. Defaults to member; grants no workspace-specific permissions.',
      },
      seatClass: {
        kind: 'enum',
        values: ['platform', 'search'] as const,
        default: 'platform',
        describe:
          'What the invitee joins with. `platform` uses a seat. `search` uses none and covers searching, the Search Assistant, the people directory and Sim Links only. Admins must be `platform`.',
      },
    },
  },
  createOrganizationWebhook: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/webhooks',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Create organization webhook',
    workspaceKeyUnsupported: true,
    body: {
      url: {
        kind: 'string',
        required: true,
        describe:
          'URL that receives the events. On the hosted service it must use HTTPS and resolve to a public address; a self-hosted deployment also allows plain HTTP and private addresses for hosts its operator allowlists. It is checked again before every delivery, and redirects are not followed.',
      },
      eventTypes: { kind: 'array', required: true, describe: 'Event types the endpoint receives.' },
      description: { kind: 'string', describe: 'Your description of the endpoint.' },
    },
  },
  createOrganizationWorkspace: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/workspaces',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Create organization workspace',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', required: true, describe: 'Workspace display name.' },
      ownerUserId: {
        kind: 'string',
        required: true,
        describe:
          'User identifier of the organization member who owns the workspace and gets admin access to it.',
      },
      permissionGroupId: {
        kind: 'string',
        describe:
          "Permission group of this organization that governs the workspace. The organization's default group already governs every workspace and cannot be named.",
      },
      creditLimit: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe:
          "The workspace's monthly credit budget in whole credits, set with the workspace. Runs in the workspace then answer to it instead of member credit limits; organization limits still apply. An organization API key needs the usage-limits:write scope to send it. Omit for no budget.",
      },
      context: {
        kind: 'object',
        describe: 'The request this workspace fulfils. Every field is optional.',
      },
    },
  },
  createPermissionGroup: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/permission-groups',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the permission groups.' },
    responseMode: 'json',
    summary: 'Create permission group',
    workspaceKeyUnsupported: true,
    body: {
      name: {
        kind: 'string',
        required: true,
        describe: 'Group name, unique within the organization.',
      },
      description: { kind: 'string', describe: 'Optional group description.' },
      config: {
        kind: 'object',
        describe: 'Group settings to set. Omitted keys use the default permission configuration.',
      },
      isDefault: {
        kind: 'boolean',
        describe:
          'Whether the group is the organization default, which governs every workspace no other group lists. Making a group the default turns the previous default into an ordinary group with no workspaces.',
      },
      workspaceIds: {
        kind: 'array',
        describe:
          'Workspace IDs targeted by a non-default group. Required when creating a non-default group; omit for a default group. With an empty list the group restricts no one.',
      },
    },
  },
  createProjectFile: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'Create Project File',
    workspaceKeyUnsupported: true,
    body: {
      name: {
        kind: 'string',
        required: true,
        describe:
          'File name, including its extension. Path separators and dot segments are rejected.',
      },
      contentType: {
        kind: 'string',
        describe: 'MIME type. When omitted, it is inferred from the file extension.',
      },
      content: {
        kind: 'string',
        default: '',
        describe:
          'Initial file content. Omit or send an empty string for a zero-byte file. The complete JSON request is capped at 70 MiB, including UTF-8 encoding, escaping, base64, and the envelope. The decoded-file limit is 50 MiB. Use an upload session for larger payloads.',
      },
      encoding: {
        kind: 'enum',
        values: ['utf-8', 'base64'] as const,
        default: 'utf-8',
        describe: 'Encoding of the content field.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Canonical containing-folder path. Omit for the Project root.',
      },
    },
  },
  createProjectFileFolder: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/folders',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'Create Project file folder',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', required: true, describe: 'Name for the new folder.' },
      parentId: {
        kind: 'string',
        describe: 'Parent folder identifier; omit or use null for the root.',
      },
    },
  },
  createProjectFileUpload: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/uploads',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'Create Project file upload',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', required: true, describe: 'File name, including its extension.' },
      contentType: { kind: 'string', required: true, describe: 'MIME type of the uploaded file.' },
      size: {
        kind: 'integer',
        required: true,
        maximum: 5368709120,
        describe: 'Exact file size in bytes.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Canonical destination folder path. Specify either folderId or folderPath, not both.',
      },
      folderId: {
        kind: 'string',
        describe: 'Destination folder identifier; omit or use null for the Project root.',
      },
    },
  },
  createSandbox: {
    method: 'POST',
    path: '/api/v2/sandboxes',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create sandbox',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the sandbox.',
      },
      name: {
        kind: 'string',
        required: true,
        describe: 'Display name, unique within the workspace; 1 to 64 characters.',
      },
      language: {
        kind: 'enum',
        required: true,
        values: ['javascript', 'python'] as const,
        describe: 'Dependency ecosystem: `javascript` installs from npm, `python` from PyPI.',
      },
      dependencies: {
        kind: 'array',
        default: [],
        describe: 'Package specifiers installed into the sandbox, one per entry.',
      },
      cliTools: {
        kind: 'array',
        default: [],
        describe: 'Pinned managed CLI ids installed into the sandbox, at most 10, no duplicates.',
      },
      systemPackages: {
        kind: 'array',
        default: [],
        describe: 'Debian packages installed into the sandbox, one per entry.',
      },
    },
  },
  createSearchSource: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/sources',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Create Search source',
    body: {
      connectorType: { kind: 'string', required: true, describe: 'Registered connector type.' },
      credentialId: {
        kind: 'string',
        describe:
          'OAuth credential identifier for connector types whose `auth.mode` is `oauth` (see connector types), or a saved credential for an `apiKey` connector type that declares `auth.savedCredential` (such as Amazon S3 with a saved AWS credential); otherwise omit it for `apiKey` connectors.',
      },
      apiKey: {
        kind: 'string',
        describe:
          'Write-only API key for connector types whose `auth.mode` is `apiKey` (see connector types), or a personal access token for an OAuth connector that also accepts one, such as GitHub. Send it instead of `credentialId`. Pass a raw key, or a secret reference written as the whole value `{{SECRET_NAME}}`, which the server resolves; `$SECRET_NAME` is not a reference.',
      },
      sourceConfig: {
        kind: 'object',
        required: true,
        describe: 'Connector-specific source selection and filtering configuration.',
      },
      accessMode: {
        kind: 'enum',
        values: ['admin', 'members'] as const,
        default: 'admin',
        describe:
          'Source-managed permissions (admin), or individually connected member accounts (members).',
      },
      permissionConfig: {
        kind: 'object',
        describe:
          'Provider-specific permissions for initial setup. Large CSV snapshots use permission imports after creation.',
      },
    },
  },
  createServiceAccountCredential: {
    method: 'POST',
    path: '/api/v2/credentials',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create service-account credential',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that will own the credential.',
      },
      type: {
        kind: 'string',
        required: true,
        describe: 'Service-account credential discriminator.',
      },
      providerId: {
        kind: 'string',
        required: true,
        describe: 'Exact service-account provider ID returned by provider discovery.',
      },
      displayName: {
        kind: 'string',
        describe: 'Optional name; providers may derive one from the verified account identity.',
      },
      description: { kind: 'string', describe: 'Optional credential description.' },
      id: {
        kind: 'string',
        describe:
          'Optional client-generated credential ID. The server mints one when it is omitted, so no provider requires it. A `slack-custom-bot` credential may supply one so its Slack Request URL, which embeds the ID, can be configured before the credential exists; every other provider ignores it.',
      },
      credentials: {
        kind: 'string',
        required: true,
        describe:
          'Write-only JSON object string containing the fields declared by credential-provider discovery.',
      },
    },
  },
  createSkill: {
    method: 'POST',
    path: '/api/v2/skills',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create skill',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the skill.',
      },
      name: {
        kind: 'string',
        required: true,
        describe:
          'Kebab-case name, unique within the workspace and not reserved by a built-in skill.',
      },
      description: {
        kind: 'string',
        required: true,
        describe: 'One-line summary of when the skill applies.',
      },
      content: {
        kind: 'string',
        required: true,
        describe: 'Skill body containing the instructions given to the agent.',
      },
    },
  },
  createSourcePermissionImport: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Create source permission import',
    body: {
      provider: { kind: 'string', required: true, describe: 'Provider of the configured source.' },
      expectedRevision: {
        kind: 'integer',
        required: true,
        maximum: 2147483646,
        describe: 'Permission revision pinned before exporting the CSVs.',
      },
      userMapping: { kind: 'object', required: true, describe: 'Complete user identity mapping.' },
      projectPermissions: {
        kind: 'object',
        required: true,
        describe: 'Complete project membership snapshot.',
      },
      discoveryId: {
        kind: 'string',
        describe: 'Completed permission discovery for this source and revision.',
      },
    },
  },
  createTable: {
    method: 'POST',
    path: '/api/v2/tables',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create table',
    body: {
      name: { kind: 'string', required: true, describe: 'Table name.' },
      description: { kind: 'string', describe: 'Optional table description.' },
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      schema: {
        kind: 'object',
        required: true,
        describe:
          'Initial table column definitions: {"columns":[{"name":"email","type":"string","required":true,"unique":true}]}. Column fields: id - Optional client-provided column identifier; name (required) - Column name; type (required) - Column data type; required - Whether inserts must supply a value for this column; unique - Whether values in the column must be unique; options - Select options for select-type columns, as [{"id":"open","name":"Open"}]; multiple - Whether a select column accepts multiple values; currencyCode - ISO 4217 code for currency columns. A column\'s type is one of string, number, currency, boolean, date, json, select; a select column also takes options.',
      },
      folderPath: { kind: 'string', describe: 'Folder in which to create the table.' },
    },
  },
  createTableDispatch: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/dispatches',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Create run dispatch',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      groupIds: {
        kind: 'array',
        required: true,
        describe: 'Workflow or enrichment groups to run.',
      },
      runMode: {
        kind: 'enum',
        values: ['all', 'incomplete'] as const,
        default: 'all',
        describe: 'Whether to run all or only incomplete cells.',
      },
      rowIds: { kind: 'array', describe: 'Explicit row subset to run.' },
      filter: {
        kind: 'unknown',
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
      excludeRowIds: { kind: 'array', describe: 'Rows excluded from a select-all run scope.' },
      limit: { kind: 'object', describe: 'Optional cap on eligible rows to run.' },
    },
  },
  createTableExport: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/exports',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Create table export',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      format: {
        kind: 'enum',
        values: ['csv', 'json'] as const,
        default: 'csv',
        describe: 'Export file format.',
      },
    },
  },
  createTableFolder: {
    method: 'POST',
    path: '/api/v2/tables/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create folder',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the folder.',
      },
      path: { kind: 'string', required: true, describe: 'Path of the folder to create.' },
    },
  },
  createTableImport: {
    method: 'POST',
    path: '/api/v2/tables/imports',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create table import',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      source: { kind: 'unknown', required: true, describe: 'CSV source for the import.' },
      target: { kind: 'unknown', required: true, describe: 'New or existing table import target.' },
      mapping: { kind: 'object', describe: 'CSV headers mapped to existing table columns.' },
      createColumns: {
        kind: 'array',
        describe: 'CSV headers for which new columns should be created.',
      },
      timezone: { kind: 'string', describe: 'IANA timezone used to interpret local date values.' },
    },
  },
  createTableImportPartUrls: {
    method: 'POST',
    path: '/api/v2/tables/imports/[importId]/parts',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique table-import identifier.' },
    responseMode: 'json',
    summary: 'Create table import part URLs',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
    body: {
      partNumbers: {
        kind: 'array',
        required: true,
        describe: 'Multipart part numbers for which signed URLs should be created.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  createTableRows: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/rows',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Create rows',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
    },
    opaqueBody: true,
  },
  createTableView: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/views',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Create view',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      name: { kind: 'string', required: true, describe: 'Saved-view display name.' },
      config: {
        kind: 'object',
        required: true,
        describe: 'Saved filter, sort, and column-layout configuration.',
      },
    },
  },
  createWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create workflow',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the workflow.',
      },
      name: { kind: 'string', required: true, describe: 'Workflow name.' },
      description: { kind: 'string', describe: 'Optional workflow description.' },
      folderPath: {
        kind: 'string',
        describe:
          'Folder path. A missing leading slash is normalized before validation. Segments are percent-encoded, so a folder shown as "New folder" is `/New%20folder`: everything outside `A-Z a-z 0-9 - _ . ~` is escaped as uppercase hex, and only that exact encoding is accepted. A trailing slash, an empty segment, and a literal `.` or `..` segment are rejected. At most 64 segments and 4096 encoded bytes.',
      },
    },
  },
  createWorkflowFolder: {
    method: 'POST',
    path: '/api/v2/workflows/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create workflow folder',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the folder.',
      },
      path: { kind: 'string', required: true, describe: 'Path of the folder to create.' },
    },
  },
  createWorkflowFromSource: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/workflows/source',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace in which to create the workflow.' },
    responseMode: 'json',
    summary: 'Create workflow from source',
    workspaceKeyUnsupported: true,
    query: {
      dry: {
        kind: 'boolean',
        describe:
          'Run every check without writing, auditing, or notifying collaborators. Findings, errors included, come back in `diagnostics` with `applied: false` and a `200`, and the files, lock and fingerprint show what a committed write would store. A request refused before the source is evaluated (an invalid or oversized body, a locked workflow or folder) gets the same status as without `dry`, and a create under a taken name answers `409`.',
      },
    },
    body: {
      files: {
        kind: 'object',
        required: true,
        describe:
          'Relative path → file text: `workflow.ts` plus every function-code file it references (for example `functions/score.js`). At most 2001 files and 4000000 bytes together, for a workflow of at most 2000 blocks.',
      },
      name: {
        kind: 'string',
        describe: "Workflow name. Defaults to the name in the source's `workflow('…')` call.",
      },
      description: {
        kind: 'string',
        describe: 'Workflow description. Defaults to the description in the source.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Folder path. A missing leading slash is normalized before validation. Segments are percent-encoded, so a folder shown as "New folder" is `/New%20folder`: everything outside `A-Z a-z 0-9 - _ . ~` is escaped as uppercase hex, and only that exact encoding is accepted. A trailing slash, an empty segment, and a literal `.` or `..` segment are rejected. At most 64 segments and 4096 encoded bytes.',
      },
      provenance: { kind: 'object', describe: 'Where the source came from, for the audit log.' },
    },
  },
  createWorkflowMcpServer: {
    method: 'POST',
    path: '/api/v2/workflow-mcp-servers',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Create workflow MCP server',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to create the workflow MCP server.',
      },
      name: {
        kind: 'string',
        required: true,
        describe: 'Server display name, shown to connecting MCP clients.',
      },
      description: { kind: 'string', describe: 'Optional server description.' },
      isPublic: {
        kind: 'boolean',
        default: false,
        describe:
          'Whether the server accepts MCP clients without a Sim API key. Defaults to false; a public server lets anyone holding its URL execute the workflows it exposes.',
      },
      workflowIds: {
        kind: 'array',
        describe: 'Deployed workflows to expose as MCP tools on the new server.',
      },
    },
  },
  createWorkspaceAccessRequest: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/access-requests',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace in which the acting user requests access.' },
    responseMode: 'json',
    summary: 'Create workspace access request',
    workspaceKeyUnsupported: true,
    body: {
      target: {
        kind: 'unknown',
        required: true,
        describe:
          'Target returned by Discover Workspace Access Requests or Discover Organization Access Requests. The target must currently be requestable.',
      },
      reason: {
        kind: 'string',
        default: '',
        describe: 'Why the requester needs this access. Shown to reviewers.',
      },
      requesterUserId: {
        kind: 'string',
        describe:
          'User identifier of the organization member to file the request for; the request is theirs. For organization owners and Admins, and organization API keys with `access-requests:create`, which must name a member.',
      },
      context: {
        kind: 'object',
        describe:
          'Your record of the request, stored with it and its audit record. Every field is optional. For organization owners and Admins, and organization API keys with `access-requests:create`.',
      },
    },
  },
  createWorkspaceInvitations: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/invitations',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Unique workspace identifier.' },
    responseMode: 'json',
    summary: 'Create workspace invitations',
    workspaceKeyUnsupported: true,
    body: {
      emails: {
        kind: 'array',
        required: true,
        describe:
          'Email addresses to invite. Each address is processed separately; inspect failed for unsuccessful recipients.',
      },
      permission: {
        kind: 'enum',
        values: ['admin', 'write', 'read'] as const,
        default: 'read',
        describe: 'Workspace permission to grant. Existing workspace access is preserved.',
      },
      membership: {
        kind: 'enum',
        values: ['member', 'admin', 'external'] as const,
        default: 'member',
        describe:
          'Organization membership: member or admin uses a seat when billing is enabled. External grants workspace access only and requires an eligible paid account when billing is enabled. Existing members of another organization remain external.',
      },
    },
  },
  deleteAccessGrant: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]',
    pathParams: ['organizationId', 'grantId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      grantId: 'Access grant identifier.',
    },
    responseMode: 'json',
    summary: 'Delete access grant',
    workspaceKeyUnsupported: true,
  },
  deleteCredential: {
    method: 'DELETE',
    path: '/api/v2/credentials/[credentialId]',
    pathParams: ['credentialId'] as const,
    pathParamDocs: { credentialId: 'Credential to disconnect.' },
    responseMode: 'json',
    summary: 'Disconnect credential',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace expected to own the credential.',
      },
    },
  },
  deleteCustomSearchSource: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Delete custom Search source',
    workspaceKeyUnsupported: true,
  },
  deleteCustomSearchSourceSetup: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Delete custom Search source setup',
    workspaceKeyUnsupported: true,
    query: {
      expectedRevision: {
        kind: 'integer',
        required: true,
        maximum: 9007199254740991,
        describe: 'Revision the setup was read at. A newer one returns 409.',
      },
    },
  },
  deleteCustomTool: {
    method: 'DELETE',
    path: '/api/v2/custom-tools/[customToolId]',
    pathParams: ['customToolId'] as const,
    pathParamDocs: { customToolId: 'Unique custom tool identifier.' },
    responseMode: 'json',
    summary: 'Delete custom tool',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the custom tool.',
      },
    },
  },
  deleteFile: {
    method: 'DELETE',
    path: '/api/v2/files/[fileId]',
    pathParams: ['fileId'] as const,
    pathParamDocs: {
      fileId:
        'File identifier, or the VFS path of a live file: `files/<folder>/<name>`. Pass the id when two files in a folder have names that display alike.',
    },
    responseMode: 'json',
    summary: 'Delete file',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
    },
  },
  deleteFileFolder: {
    method: 'DELETE',
    path: '/api/v2/files/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Delete folder',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Path of the folder to delete.' },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        default: 'false',
        describe:
          "Delete the folder's contents and nested folders too. Required for a non-empty folder. Only the listed case-sensitive spellings are accepted.",
      },
    },
  },
  deleteFileVersion: {
    method: 'DELETE',
    path: '/api/v2/files/[fileId]/versions/[version]',
    pathParams: ['fileId', 'version'] as const,
    pathParamDocs: { fileId: 'File identifier.', version: 'Version number.' },
    responseMode: 'json',
    summary: 'Delete file version',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
    },
  },
  deleteKnowledgeBase: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Delete knowledge base',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  deleteKnowledgeChunk: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]',
    pathParams: ['knowledgeBaseId', 'documentId', 'chunkId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
      chunkId: 'Unique chunk identifier.',
    },
    responseMode: 'json',
    summary: 'Delete chunk',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  deleteKnowledgeConnector: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'Delete knowledge connector',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      deleteDocuments: {
        kind: 'boolean',
        describe: 'Also permanently delete documents produced by this connector.',
      },
    },
  },
  deleteKnowledgeDocument: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'json',
    summary: 'Delete document',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  deleteKnowledgeFolder: {
    method: 'DELETE',
    path: '/api/v2/knowledge/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Delete folder',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Path of the folder to delete.' },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        default: 'false',
        describe:
          "Delete the folder's contents and nested folders too. Required for a non-empty folder. Only the listed case-sensitive spellings are accepted.",
      },
    },
  },
  deleteKnowledgeTag: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags/[tagId]',
    pathParams: ['knowledgeBaseId', 'tagId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      tagId: 'Unique tag definition identifier.',
    },
    responseMode: 'json',
    summary: 'Delete tag',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  deleteKnowledgeTagDefinitions: {
    method: 'DELETE',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Delete tag definitions',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      unused: {
        kind: 'boolean',
        describe:
          'Whether to remove only the tag definitions no document in the knowledge base still carries a value for. Defaults to true. Pass `unused=false` to delete every definition on the knowledge base, which also clears its slot on every document and chunk and is not recoverable.',
      },
    },
  },
  deleteMcpServer: {
    method: 'DELETE',
    path: '/api/v2/mcp-servers/[mcpServerId]',
    pathParams: ['mcpServerId'] as const,
    pathParamDocs: { mcpServerId: 'Unique MCP server identifier.' },
    responseMode: 'json',
    summary: 'Delete MCP server',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the MCP server.',
      },
    },
  },
  deleteOrganizationWebhook: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]',
    pathParams: ['organizationId', 'webhookId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      webhookId: 'Webhook endpoint identifier.',
    },
    responseMode: 'json',
    summary: 'Delete organization webhook',
    workspaceKeyUnsupported: true,
  },
  deletePermissionGroup: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/permission-groups/[groupId]',
    pathParams: ['organizationId', 'groupId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the permission groups.',
      groupId: 'Permission group identifier.',
    },
    responseMode: 'json',
    summary: 'Delete permission group',
    workspaceKeyUnsupported: true,
  },
  deleteProjectFileVersion: {
    method: 'DELETE',
    path: '/api/v2/projects/[projectId]/files/[fileId]/versions/[version]',
    pathParams: ['projectId', 'fileId', 'version'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
      version: 'Version number.',
    },
    responseMode: 'json',
    summary: 'Delete Project File Version',
    workspaceKeyUnsupported: true,
  },
  deleteSandbox: {
    method: 'DELETE',
    path: '/api/v2/sandboxes/[sandboxId]',
    pathParams: ['sandboxId'] as const,
    pathParamDocs: { sandboxId: 'Unique sandbox identifier.' },
    responseMode: 'json',
    summary: 'Delete sandbox',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the sandbox.' },
    },
  },
  deleteSearchSource: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Search source identifier, also used by permission uploads.',
    },
    responseMode: 'json',
    summary: 'Delete Search source',
  },
  deleteSecret: {
    method: 'DELETE',
    path: '/api/v2/secrets/[name]',
    pathParams: ['name'] as const,
    pathParamDocs: { name: 'Secret to delete.' },
    responseMode: 'json',
    summary: 'Delete secret',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace the request is authorized against. A workspace secret is deleted from it; a personal secret is deleted for the caller in all of their workspaces.',
      },
      scope: {
        kind: 'enum',
        required: true,
        values: ['workspace', 'personal'] as const,
        describe:
          'Whether the secret belongs to the workspace or to the caller. A personal secret belongs to the caller across every workspace, not to one workspace.',
      },
    },
  },
  deleteSkill: {
    method: 'DELETE',
    path: '/api/v2/skills/[skillId]',
    pathParams: ['skillId'] as const,
    pathParamDocs: {
      skillId:
        'Unique skill identifier. A built-in skill is `builtin-` followed by its name, for example `builtin-research`.',
    },
    responseMode: 'json',
    summary: 'Delete skill',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
    },
  },
  deleteSsoProvider: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/sso/providers/[providerId]',
    pathParams: ['organizationId', 'providerId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
      providerId: 'Identity provider identifier.',
    },
    responseMode: 'json',
    summary: 'Delete SSO provider',
    workspaceKeyUnsupported: true,
  },
  deleteTable: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Delete table',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  deleteTableColumn: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/columns',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Delete column',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      columnName: { kind: 'string', required: true, describe: 'Name of the column to delete.' },
    },
  },
  deleteTableFolder: {
    method: 'DELETE',
    path: '/api/v2/tables/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Delete folder',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Path of the folder to delete.' },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        default: 'false',
        describe:
          "Delete the folder's contents and nested folders too. Required for a non-empty folder. Only the listed case-sensitive spellings are accepted.",
      },
    },
  },
  deleteTableRow: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/rows/[rowId]',
    pathParams: ['tableId', 'rowId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      rowId: 'Unique table row identifier.',
    },
    responseMode: 'json',
    summary: 'Delete row',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  deleteTableRows: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/rows',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Delete rows',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      filter: {
        kind: 'unknown',
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
      limit: { kind: 'integer', maximum: 1000, describe: 'Maximum matching rows to delete.' },
      rowIds: { kind: 'array', describe: 'Explicit row identifiers to delete.' },
    },
  },
  deleteTableView: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/views/[viewId]',
    pathParams: ['tableId', 'viewId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      viewId: 'Unique saved-view identifier.',
    },
    responseMode: 'json',
    summary: 'Delete view',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  deleteWorkflow: {
    method: 'DELETE',
    path: '/api/v2/workflows/[workflowId]',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Delete workflow',
  },
  deleteWorkflowChatDeployment: {
    method: 'DELETE',
    path: '/api/v2/workflows/[workflowId]/deployments/chat',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Delete workflow chat deployment',
    workspaceKeyUnsupported: true,
  },
  deleteWorkflowFolder: {
    method: 'DELETE',
    path: '/api/v2/workflows/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Delete workflow folder',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Path of the folder to delete.' },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        default: 'false',
        describe:
          "Delete the folder's contents and nested folders too. Required for a non-empty folder. Only the listed case-sensitive spellings are accepted.",
      },
    },
  },
  deleteWorkflowGroup: {
    method: 'DELETE',
    path: '/api/v2/tables/[tableId]/groups',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Delete workflow group',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      groupId: { kind: 'string', required: true, describe: 'Workflow group to delete.' },
    },
  },
  deleteWorkflowMcpServer: {
    method: 'DELETE',
    path: '/api/v2/workflow-mcp-servers/[serverId]',
    pathParams: ['serverId'] as const,
    pathParamDocs: { serverId: 'Unique workflow-MCP server identifier.' },
    responseMode: 'json',
    summary: 'Delete workflow MCP server',
    workspaceKeyUnsupported: true,
  },
  deployWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/deploy',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Deploy workflow',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'Optional label for the deployment version.' },
      description: {
        kind: 'string',
        describe: 'Optional release note for the deployment version.',
      },
      expectedDraftFingerprint: {
        kind: 'string',
        describe:
          'Deploy only this draft: the `sf1:` fingerprint a source apply answered with (`base.fingerprint`). When the draft changed since, the deploy answers `409` and publishes nothing.',
      },
    },
  },
  deployWorkflowMcpTool: {
    method: 'POST',
    path: '/api/v2/workflow-mcp-servers/[serverId]/tools',
    pathParams: ['serverId'] as const,
    pathParamDocs: { serverId: 'Unique workflow-MCP server identifier.' },
    responseMode: 'json',
    summary: 'Deploy workflow as MCP tool',
    workspaceKeyUnsupported: true,
    body: {
      workflowId: {
        kind: 'string',
        required: true,
        describe: 'Workflow to expose as an MCP tool. It must already be deployed.',
      },
      toolName: {
        kind: 'string',
        describe:
          'Name MCP clients call. Normalized to the MCP tool-name grammar, and derived from the workflow name when omitted.',
      },
      toolDescription: {
        kind: 'string',
        describe: 'Description shown to MCP clients. Derived from the workflow name when omitted.',
      },
      parameterDescriptions: {
        kind: 'array',
        describe:
          'Per-field description overrides applied to the schema generated from the deployed workflow inputs. A name matching no input field is ignored.',
      },
    },
  },
  describeCustomSearchSourceTools: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/describe',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Describe custom Search source tools',
    workspaceKeyUnsupported: true,
    body: {
      names: {
        kind: 'array',
        describe: 'Tools to return with their inputs. Omit to list every read tool in brief.',
      },
    },
  },
  disableCustomSearchSource: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/disable',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Disable custom Search source',
    workspaceKeyUnsupported: true,
  },
  discoverOrganizationAccessRequests: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-requests/discovery',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the access requests.' },
    responseMode: 'json',
    summary: 'Discover organization access requests',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the access item label.',
      },
      targetKind: {
        kind: 'enum',
        values: [
          'feature',
          'integration',
          'provider',
          'model',
          'tool',
          'knowledge_connector',
          'file_share_auth',
          'chat_deploy_auth',
          'usage_limit',
          'workspace_usage_limit',
        ] as const,
        describe: 'Category of access to discover.',
      },
      state: {
        kind: 'enum',
        values: ['allowed', 'requestable', 'unavailable'] as const,
        describe:
          'Filter by the current access of the acting user, or with `forUserId` the named member. Requestable items can be submitted for review.',
      },
      forUserId: {
        kind: 'string',
        describe:
          'User identifier of the organization member to discover for, as they see it in Sim. For organization owners and Admins, and organization API keys with `access-requests:create`, which must name a member.',
      },
      sortBy: {
        kind: 'enum',
        values: ['label'] as const,
        default: 'label',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum access items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  discoverWorkspaceAccessRequests: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/access-requests/discovery',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace in which the acting user requests access.' },
    responseMode: 'json',
    summary: 'Discover workspace access requests',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the access item label.',
      },
      targetKind: {
        kind: 'enum',
        values: [
          'feature',
          'integration',
          'provider',
          'model',
          'tool',
          'knowledge_connector',
          'file_share_auth',
          'chat_deploy_auth',
          'usage_limit',
          'workspace_usage_limit',
        ] as const,
        describe: 'Category of access to discover.',
      },
      state: {
        kind: 'enum',
        values: ['allowed', 'requestable', 'unavailable'] as const,
        describe:
          'Filter by the current access of the acting user, or with `forUserId` the named member. Requestable items can be submitted for review.',
      },
      forUserId: {
        kind: 'string',
        describe:
          'User identifier of the organization member to discover for, as they see it in Sim. For organization owners and Admins, and organization API keys with `access-requests:create`, which must name a member.',
      },
      sortBy: {
        kind: 'enum',
        values: ['label'] as const,
        default: 'label',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum access items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  downloadFile: {
    method: 'GET',
    path: '/api/v2/files/[fileId]',
    pathParams: ['fileId'] as const,
    pathParamDocs: {
      fileId:
        'File identifier, or the VFS path of a live file: `files/<folder>/<name>`. Pass the id when two files in a folder have names that display alike.',
    },
    responseMode: 'binary',
    summary: 'Download file',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
    },
  },
  downloadFileVersion: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/versions/[version]/content',
    pathParams: ['fileId', 'version'] as const,
    pathParamDocs: { fileId: 'File identifier.', version: 'Version number.' },
    responseMode: 'binary',
    summary: 'Download file version',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
    },
  },
  downloadKnowledgeDocument: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/content',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'binary',
    summary: 'Download document',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  downloadProjectFileItems: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/bulk-download',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'binary',
    summary: 'Download Project File Items',
    workspaceKeyUnsupported: true,
    query: {
      fileIds: {
        kind: 'string',
        describe: 'File identifiers to include, comma-separated. At most 100 entries.',
      },
      folderIds: {
        kind: 'string',
        describe:
          'Folder identifiers to include recursively, comma-separated. The resolved selection allows at most 100 files.',
      },
    },
  },
  downloadRunFile: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/runs/[runId]/files/[fileId]',
    pathParams: ['workflowId', 'runId', 'fileId'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      runId: 'Unique workflow run identifier.',
      fileId: 'Identifier of a file the run produced, as reported by the run resource.',
    },
    responseMode: 'binary',
    summary: 'Download workflow run file',
  },
  duplicateWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/duplicate',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Duplicate workflow',
    body: {
      name: {
        kind: 'string',
        describe: 'Name for the copy. Defaults to the source name, deduplicated within the folder.',
      },
      folderPath: {
        kind: 'string',
        describe: "Destination folder path. Defaults to the source workflow's folder.",
      },
    },
  },
  editFileContent: {
    method: 'PATCH',
    path: '/api/v2/files/[fileId]/content',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'Edit file content',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      edit: {
        kind: 'unknown',
        required: true,
        describe:
          'One exact or anchor-based edit: search_replace, replace_between, insert_after, or delete_between.',
      },
      expectedRevision: {
        kind: 'string',
        describe:
          'Revision from Get file metadata or an earlier write; the request is refused with `409` when the content moved on.',
      },
    },
  },
  enableCustomSearchSource: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/enable',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Enable custom Search source',
    workspaceKeyUnsupported: true,
  },
  executeTool: {
    method: 'POST',
    path: '/api/v2/tools/[toolId]/execute',
    pathParams: ['toolId'] as const,
    pathParamDocs: {
      toolId:
        'Tool identifier. An exact visible ID is retained; an unversioned name resolves to the newest visible family version. The response echoes the resolved ID.',
    },
    responseMode: 'json',
    summary: 'Run tool',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace whose integration allowlist, credentials, and environment variables govern this call.',
      },
      input: {
        kind: 'object',
        default: {},
        describe:
          'Arguments keyed by published parameter IDs. Hidden and undeclared fields are rejected. Send connected credentials as top-level `credentialId`, not `input.credential`, `input.credentialId`, or `input.oauthCredential`. Whole-value `{{VAR_NAME}}` references resolve environment variables only for `user-only` parameters; other values pass through unchanged.',
      },
      credentialId: {
        kind: 'string',
        describe:
          'Connected credential to authenticate with. Required for tools declaring required OAuth or a required credential-selector parameter. Use List credentials to find candidates; do not send credential aliases inside `input`.',
      },
      timeoutSeconds: {
        kind: 'integer',
        maximum: 300,
        describe:
          'Maximum wait time in seconds; defaults to 120 and cannot exceed 300. Timeout does not guarantee that a third-party side effect was cancelled.',
      },
    },
  },
  executeWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/execute',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Execute workflow',
    body: {
      input: {
        kind: 'object',
        describe: 'Workflow input keyed by the selected trigger input-field name.',
      },
      run: {
        kind: 'unknown',
        describe:
          'Workflow state and entry point to execute. Omit for the active deployment; `source: "deployment"` with `version` runs that deployment version, and `source: "draft"` the saved draft. A draft run requires OAuth or personal-key write access and supports synchronous or streamed runs only; `waitTimeoutSeconds` lets a synchronous one continue in the background.',
      },
      async: {
        kind: 'boolean',
        default: false,
        describe:
          'Queue the run and return a 202 receipt. Requires a full-access API key or an OAuth access token with `api:write`, and a deployed run source. Cannot stream, select outputs, enable thinking/tool events, or include file-inlining options (`includeFileBase64` or `base64MaxBytes`).',
      },
      executionTimeoutSeconds: {
        kind: 'integer',
        maximum: 604800,
        describe:
          "Maximum duration of an asynchronous run, in seconds, capped by the plan's execution timeout. Requires `async: true` or `waitTimeoutSeconds`; otherwise returns `400`.",
      },
      waitTimeoutSeconds: {
        kind: 'integer',
        maximum: 604800,
        describe:
          'Wait at most this many seconds for a synchronous run; `0` waits until it settles. A run still going then continues in the background and the response carries its run receipt instead of its result: `202` on a JSON response, or a closing `detached` frame on an `application/x-ndjson` result stream, which keeps its `200`. The receipt is sent only once the run can be read on the runs resource, where it can also be cancelled. The run counts against asynchronous execution limits, and a dropped connection does not cancel it. Requires a full-access API key or an OAuth access token with `api:write`. Cannot be combined with `async` or `stream`.',
      },
      stream: {
        kind: 'boolean',
        default: false,
        describe:
          'Return Server-Sent Events instead of JSON when true. Cannot be combined with `async`.',
      },
      selectedOutputs: {
        kind: 'array',
        describe:
          'Select `<blockName>.<outputPath>` or `<childWorkflowId>.<blockName>.<outputPath>` using normalized block reference names. Child selectors cover every invocation. Synchronous results use selector strings verbatim as `blockOutputs` keys; streaming selections shape the envelope. Unknown block names or IDs return `400` with available blocks before execution. Unexecuted blocks and absent paths are omitted. Incompatible with `async`; select outputs from the finished run resource instead.',
      },
      includeThinking: {
        kind: 'boolean',
        default: false,
        describe:
          'Include model reasoning events in an agent-event stream. Requires `stream: true` and the `X-Sim-Stream-Protocol: agent-events-v1` request header, and is rejected when `async` is true.',
      },
      includeToolCalls: {
        kind: 'boolean',
        default: false,
        describe:
          'Include tool-call events in an agent-event stream. Requires `stream: true` and the `X-Sim-Stream-Protocol: agent-events-v1` request header, and is rejected when `async` is true.',
      },
      includeFileBase64: {
        kind: 'boolean',
        describe: 'Inline eligible output files as base64 content. Rejected when `async` is true.',
      },
      base64MaxBytes: {
        kind: 'integer',
        maximum: 16777216,
        describe:
          'Maximum total bytes of file content to inline as base64, lowering but never raising the server limit of 16 MiB. Rejected when `async` is true.',
      },
    },
    headers: {
      'x-run-id': {
        kind: 'string',
        describe:
          'Run ID for API-key or OAuth callers; ignored for anonymous requests. Reuse it after an uncertain response: a claimed ID returns `409` with `RUN_ID_CONFLICT`, without replaying results. Check Get workflow run, but `404` can persist while the ID remains claimed and does not establish whether execution started. Do not automatically restart with a fresh or omitted ID; either can start another run.',
      },
      'x-sim-via': {
        kind: 'string',
        describe:
          'Comma-separated workflow identifiers naming the workflow-to-workflow call chain that led to this request. Each hop appends its own workflow id, and Sim sets it automatically; supply it yourself only when relaying an existing chain. A chain at the maximum depth is rejected with `409` and `error.details.code: "CALL_CHAIN_DEPTH_EXCEEDED"`.',
      },
    },
  },
  exportKnowledgeBase: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/export',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'binary',
    summary: 'Export knowledge base',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      vectors: {
        kind: 'boolean',
        describe:
          'Include chunk vectors so an import into a deployment with the same embedding model reuses them instead of re-embedding.',
      },
    },
  },
  exportProjectFileSnapshot: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/[fileId]/export',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'binary',
    summary: 'Export Project File Snapshot',
    workspaceKeyUnsupported: true,
    body: {
      content: {
        kind: 'string',
        required: true,
        describe:
          'Visible Markdown snapshot to export. This does not replace the stored file or create a version.',
      },
    },
  },
  exportWorkflow: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/export',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Export workflow',
    query: {
      includeReferences: {
        kind: 'boolean',
        describe:
          'Include non-secret resource identifiers and source field occurrences for mapped imports.',
      },
      includeWorkspaceBindings: {
        kind: 'boolean',
        describe:
          'Keep non-secret table, knowledge base, document, folder, channel, and other workspace bindings for a same-workspace import. Defaults to false, which clears these IDs. Registered credential fields and opaque table/tool values are cleared either way; environment references and ordinary workflow variables remain included.',
      },
    },
  },
  findMissingWorkspaceSourceBlobs: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/source/blobs/missing',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to read or apply.' },
    responseMode: 'json',
    summary: 'Find missing workspace source blobs',
    body: {
      blobs: { kind: 'array', required: true, describe: 'The binary files an apply will need.' },
    },
  },
  forkWorkspace: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Fork workspace',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'Display name of the workflow or workspace.' },
      copy: {
        kind: 'object',
        describe:
          'Explicit resource selections to copy into the new fork; omitted resource kinds are not copied.',
      },
      requestId: {
        kind: 'string',
        required: true,
        describe:
          'Stable client request ID. Reuse it with identical inputs after an uncertain response; changed inputs return 409. A new ID can apply another operation.',
      },
      previewFingerprint: {
        kind: 'string',
        required: true,
        describe:
          'Fingerprint returned by a preview with the same choices. A changed plan returns 409; preview again. The example hash is illustrative; use the actual preview value.',
      },
    },
  },
  getAccessGrant: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]',
    pathParams: ['organizationId', 'grantId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      grantId: 'Access grant identifier.',
    },
    responseMode: 'json',
    summary: 'Get access grant',
    workspaceKeyUnsupported: true,
  },
  getAuditLog: {
    method: 'GET',
    path: '/api/v2/audit-logs/[auditLogId]',
    pathParams: ['auditLogId'] as const,
    pathParamDocs: { auditLogId: 'Audit-log entry identifier.' },
    responseMode: 'json',
    summary: 'Get audit log',
    workspaceKeyUnsupported: true,
    query: {
      organizationId: {
        kind: 'string',
        describe:
          "Organization whose audit-log entry should be returned. Defaults to the caller's own organization when omitted. A caller that belongs to no organization, or that names one it is not a member of, is refused with a 403.",
      },
    },
  },
  getBillingStatus: {
    method: 'GET',
    path: '/api/v2/billing/status',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Get billing status',
    query: {
      workspaceId: {
        kind: 'string',
        describe:
          'Workspace whose payer to report. A workspace API key is bound to its own workspace; a different or unknown ID returns `404 Workspace not found`. Omit for account billing when using a personal API key or OAuth token.',
      },
    },
  },
  getBlock: {
    method: 'GET',
    path: '/api/v2/blocks/[blockId]',
    pathParams: ['blockId'] as const,
    pathParamDocs: {
      blockId:
        'Block type identifier. An unversioned base type resolves to the newest visible version. The response echoes the resolved ID. A legacy or deprecated block (such as `starter`) is readable by its exact ID, and its description opens with the block that replaces it.',
    },
    responseMode: 'json',
    summary: 'Get block',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace whose integration allowlist, revealed preview blocks, and deployed custom blocks decide what this catalog contains.',
      },
    },
  },
  getCustomSearchSource: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Get custom Search source',
    workspaceKeyUnsupported: true,
  },
  getCustomSearchSourceSetup: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Get custom Search source setup',
    workspaceKeyUnsupported: true,
  },
  getCustomTool: {
    method: 'GET',
    path: '/api/v2/custom-tools/[customToolId]',
    pathParams: ['customToolId'] as const,
    pathParamDocs: { customToolId: 'Unique custom tool identifier.' },
    responseMode: 'json',
    summary: 'Get custom tool',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the custom tool.',
      },
    },
  },
  getFile: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/metadata',
    pathParams: ['fileId'] as const,
    pathParamDocs: {
      fileId:
        'File identifier, or the VFS path of a live file: `files/<folder>/<name>`. Pass the id when two files in a folder have names that display alike.',
    },
    responseMode: 'json',
    summary: 'Get file metadata',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Which lifecycle set to read from: `active` (default) resolves live files only and returns `404` for a file a delete soft-deleted; `archived` also resolves soft-deleted files, so metadata stays readable before the file is restored. Authorization is identical for both.',
      },
    },
  },
  getFileShare: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/share',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'Get file share',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
    },
  },
  getFileUpload: {
    method: 'GET',
    path: '/api/v2/files/uploads/[uploadId]',
    pathParams: ['uploadId'] as const,
    pathParamDocs: { uploadId: 'Upload session identifier.' },
    responseMode: 'json',
    summary: 'Get file upload',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the upload session.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  getFileVersion: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/versions/[version]',
    pathParams: ['fileId', 'version'] as const,
    pathParamDocs: { fileId: 'File identifier.', version: 'Version number.' },
    responseMode: 'json',
    summary: 'Get file version',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
    },
  },
  getKnowledgeBase: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Get knowledge base',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  getKnowledgeChunk: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]',
    pathParams: ['knowledgeBaseId', 'documentId', 'chunkId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
      chunkId: 'Unique chunk identifier.',
    },
    responseMode: 'json',
    summary: 'Get chunk',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  getKnowledgeConnector: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'Get knowledge connector',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  getKnowledgeDocument: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'json',
    summary: 'Get document',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  getKnowledgeImport: {
    method: 'GET',
    path: '/api/v2/knowledge/imports/[importId]',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique knowledge-base import identifier.' },
    responseMode: 'json',
    summary: 'Get knowledge base import',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the import.' },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        describe:
          'Signed upload control token returned when the import was created; required to read or cancel the import before its upload completes.',
      },
    },
  },
  getLog: {
    method: 'GET',
    path: '/api/v2/logs/[runId]',
    pathParams: ['runId'] as const,
    pathParamDocs: { runId: 'Unique workflow run identifier.' },
    responseMode: 'json',
    summary: 'Get log',
    query: {
      includeWorkflowState: {
        kind: 'boolean',
        describe:
          'Include the saved workflow snapshot (default: true). Set false to omit block configuration from a log read. Other run fields are unchanged.',
      },
    },
  },
  getLogStats: {
    method: 'GET',
    path: '/api/v2/logs/stats',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Get log statistics',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose execution statistics to summarize.',
      },
      workflowIds: {
        kind: 'string',
        describe:
          'Comma-separated workflow identifiers to include. At most 200 entries. An empty entry is rejected.',
      },
      folderPaths: {
        kind: 'string',
        describe:
          'Comma-separated workflow folder paths, including descendants. Up to 100 paths. Unknown folder paths contribute no matches.',
      },
      triggers: {
        kind: 'string',
        describe:
          'Comma-separated trigger types to include. An empty entry is rejected. The vocabulary is open, so an unrecognized member selects no runs; the literal `all` disables this filter.',
      },
      level: {
        kind: 'enum',
        values: ['info', 'error'] as const,
        describe: 'Severity level to include.',
      },
      includeHandledErrors: {
        kind: 'boolean',
        describe:
          'Whether runs with a handled block error are counted as `handledErrorRuns`, and whether `level=error` also selects them. Off by default: counting them scans each run’s stored trace.',
      },
      startDate: {
        kind: 'string',
        describe:
          'Only include runs started at or after this UTC ISO 8601 timestamp, e.g. `2026-08-06T00:00:00Z`. A date without a time, or a timestamp carrying a UTC offset instead of `Z`, is rejected, as is year `0000`, which names no storable instant.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Only include runs started at or before this UTC ISO 8601 timestamp, e.g. `2026-08-06T00:00:00Z`. A date without a time, or a timestamp carrying a UTC offset instead of `Z`, is rejected, as is year `0000`, which names no storable instant.',
      },
      segmentCount: {
        kind: 'integer',
        default: 72,
        maximum: 500,
        describe:
          'Number of equal time buckets to divide the window into, from 1 to 500. It is the ceiling on how many buckets a series carries: with `includeEmpty=true` exactly this many are returned, otherwise only the buckets holding at least one run. Buckets are never narrower than one minute, so on a short window the series extends past the end of the window rather than being compressed, and the trailing buckets are empty.',
      },
      includeEmpty: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        default: 'false',
        describe:
          'Whether buckets with no runs are included in every series. Off by default, so each series carries only the buckets that hold at least one run; set it to publish exactly `segmentCount` buckets per series, empty ones included. The listed spellings are the whole accepted vocabulary and are case-sensitive; any other value is rejected.',
      },
    },
  },
  getMcpServer: {
    method: 'GET',
    path: '/api/v2/mcp-servers/[mcpServerId]',
    pathParams: ['mcpServerId'] as const,
    pathParamDocs: { mcpServerId: 'Unique MCP server identifier.' },
    responseMode: 'json',
    summary: 'Get MCP server',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the MCP server.',
      },
    },
  },
  getMeeting: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/meetings/[meetingId]',
    pathParams: ['organizationId', 'meetingId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.', meetingId: 'Meeting identifier.' },
    responseMode: 'json',
    summary: 'Get meeting',
    workspaceKeyUnsupported: true,
  },
  getMemberEffectiveAccess: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/members/[userId]/effective-access',
    pathParams: ['organizationId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      userId: 'User identifier of the organization member.',
    },
    responseMode: 'json',
    summary: 'Get member effective access',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        describe: 'Read access in this workspace; omit for outside one.',
      },
    },
  },
  getMeta: {
    method: 'GET',
    path: '/api/v2/meta',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Get API status',
  },
  getNextKnowledgeTagSlot: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags/next-slot',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Get next tag slot',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      fieldType: {
        kind: 'enum',
        required: true,
        values: ['text', 'number', 'date', 'boolean'] as const,
        describe:
          'Value type stored in the slot; it decides which slots are usable and which filter operators apply. Slot capacity per type: text 7, number 5, date 2, boolean 3.',
      },
    },
  },
  getOrganization: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Get organization',
    workspaceKeyUnsupported: true,
  },
  getOrganizationAccessRequestSettings: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-requests/settings',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the access requests.' },
    responseMode: 'json',
    summary: 'Get organization access request settings',
    workspaceKeyUnsupported: true,
  },
  getOrganizationDefaultMemberUsageLimit: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/usage-limits/default',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Get default member credit limit',
    workspaceKeyUnsupported: true,
  },
  getOrganizationInvitation: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]',
    pathParams: ['organizationId', 'invitationId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      invitationId: 'Invitation identifier.',
    },
    responseMode: 'json',
    summary: 'Get organization invitation',
    workspaceKeyUnsupported: true,
  },
  getOrganizationMemberUsageLimit: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/members/[userId]/usage-limit',
    pathParams: ['organizationId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      userId:
        'User ID of an organization member or external collaborator with workspace access in this organization. Use List Organization Members or List Workspace Members to find it.',
    },
    responseMode: 'json',
    summary: 'Get organization member credit limit',
    workspaceKeyUnsupported: true,
  },
  getOrganizationSearchRequests: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/usage/search-requests',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Get organization Search requests',
    workspaceKeyUnsupported: true,
    query: {
      preset: {
        kind: 'enum',
        values: ['current-period', 'previous-period', '7d', '30d', 'custom'] as const,
        default: '30d',
        describe:
          'Reporting window. Custom requires startDate and endDate and is capped at 92 days; other presets reject those bounds. Resolved billing windows are capped at 366 days.',
      },
      startDate: {
        kind: 'string',
        describe: 'First calendar date included, in the selected timezone. Requires preset=custom.',
      },
      endDate: {
        kind: 'string',
        describe: 'Last calendar date included, in the selected timezone. Requires preset=custom.',
      },
      timezone: {
        kind: 'string',
        default: 'UTC',
        describe: 'IANA timezone for calendar boundaries; defaults to UTC.',
      },
      groupBy: {
        kind: 'enum',
        values: ['member', 'type', 'surface', 'outcome'] as const,
        default: 'member',
        describe: 'What to count requests by: the person, request type, surface, or outcome.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum groups to return, those with the most requests first. Must be a whole number from 1 to 100. Defaults to 50.',
      },
    },
  },
  getOrganizationUsageBreakdown: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/usage/breakdown',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Get organization usage breakdown',
    workspaceKeyUnsupported: true,
    query: {
      preset: {
        kind: 'enum',
        values: ['current-period', 'previous-period', '7d', '30d', 'custom'] as const,
        default: '30d',
        describe:
          'Reporting window. Custom requires startDate and endDate and is capped at 92 days; other presets reject those bounds. Resolved billing windows are capped at 366 days.',
      },
      startDate: {
        kind: 'string',
        describe: 'First calendar date included, in the selected timezone. Requires preset=custom.',
      },
      endDate: {
        kind: 'string',
        describe: 'Last calendar date included, in the selected timezone. Requires preset=custom.',
      },
      timezone: {
        kind: 'string',
        default: 'UTC',
        describe: 'IANA timezone for calendar boundaries; defaults to UTC.',
      },
      workspaceId: {
        kind: 'string',
        describe: 'Restrict usage to one workspace owned by the organization.',
      },
      dimension: {
        kind: 'enum',
        required: true,
        values: ['member', 'workspace', 'workflow', 'model', 'byok', 'source'] as const,
        describe: 'Usage grouping dimension.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum ranked groups to return. Remaining usage is summarized in other. Must be a whole number from 1 to 100. Defaults to 50.',
      },
    },
  },
  getOrganizationUsageSummary: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/usage/summary',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Get organization usage summary',
    workspaceKeyUnsupported: true,
    query: {
      preset: {
        kind: 'enum',
        values: ['current-period', 'previous-period', '7d', '30d', 'custom'] as const,
        default: '30d',
        describe:
          'Reporting window. Custom requires startDate and endDate and is capped at 92 days; other presets reject those bounds. Resolved billing windows are capped at 366 days.',
      },
      startDate: {
        kind: 'string',
        describe: 'First calendar date included, in the selected timezone. Requires preset=custom.',
      },
      endDate: {
        kind: 'string',
        describe: 'Last calendar date included, in the selected timezone. Requires preset=custom.',
      },
      timezone: {
        kind: 'string',
        default: 'UTC',
        describe: 'IANA timezone for calendar boundaries; defaults to UTC.',
      },
      workspaceId: {
        kind: 'string',
        describe: 'Restrict usage to one workspace owned by the organization.',
      },
    },
  },
  getOrganizationWebhook: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]',
    pathParams: ['organizationId', 'webhookId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      webhookId: 'Webhook endpoint identifier.',
    },
    responseMode: 'json',
    summary: 'Get organization webhook',
    workspaceKeyUnsupported: true,
  },
  getOrganizationWorkspaceBudget: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit',
    pathParams: ['organizationId', 'workspaceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      workspaceId: 'Workspace of this organization. Use List Organization Workspaces to find it.',
    },
    responseMode: 'json',
    summary: 'Get workspace credit budget',
    workspaceKeyUnsupported: true,
  },
  getPermissionGroup: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/permission-groups/[groupId]',
    pathParams: ['organizationId', 'groupId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the permission groups.',
      groupId: 'Permission group identifier.',
    },
    responseMode: 'json',
    summary: 'Get permission group',
    workspaceKeyUnsupported: true,
  },
  getProjectFileMetadata: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/[fileId]/metadata',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Get Project File Metadata',
    workspaceKeyUnsupported: true,
  },
  getProjectFileShare: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/[fileId]/share',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Get Project File Share',
    workspaceKeyUnsupported: true,
  },
  getProjectFileUpload: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/uploads/[uploadId]',
    pathParams: ['projectId', 'uploadId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      uploadId: 'Upload session identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Get Project file upload',
    workspaceKeyUnsupported: true,
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  getProjectFileUploadPartUrls: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/uploads/[uploadId]/parts',
    pathParams: ['projectId', 'uploadId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      uploadId: 'Upload session identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Get Project file upload part URLs',
    workspaceKeyUnsupported: true,
    body: {
      partNumbers: {
        kind: 'array',
        required: true,
        describe: 'Multipart part numbers for which signed URLs should be created.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        required: true,
        describe: 'Signed upload control token returned when the upload session was created.',
      },
    },
  },
  getProjectFileVersion: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/[fileId]/versions/[version]',
    pathParams: ['projectId', 'fileId', 'version'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
      version: 'Version number.',
    },
    responseMode: 'json',
    summary: 'Get Project File Version',
    workspaceKeyUnsupported: true,
  },
  getRetiredWorkspaceReport: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report',
    pathParams: ['organizationId', 'workspaceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      workspaceId: 'Identifier of the retired workspace.',
    },
    responseMode: 'json',
    summary: 'Get retired workspace report',
    workspaceKeyUnsupported: true,
  },
  getRowEnrichment: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/rows/[rowId]/enrichment/[groupId]',
    pathParams: ['tableId', 'rowId', 'groupId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      rowId: 'Unique table row identifier.',
      groupId: 'Workflow or enrichment group to run.',
    },
    responseMode: 'json',
    summary: 'Get row group run',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  getSandbox: {
    method: 'GET',
    path: '/api/v2/sandboxes/[sandboxId]',
    pathParams: ['sandboxId'] as const,
    pathParamDocs: { sandboxId: 'Unique sandbox identifier.' },
    responseMode: 'json',
    summary: 'Get sandbox',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the sandbox.' },
    },
  },
  getSearchSource: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Search source identifier, also used by permission uploads.',
    },
    responseMode: 'json',
    summary: 'Get Search source',
  },
  getSearchSourceDiscovery: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/sources/discoveries/[discoveryId]',
    pathParams: ['organizationId', 'discoveryId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      discoveryId: 'Identifier returned when starting discovery.',
    },
    responseMode: 'json',
    summary: 'Get Search source discovery',
  },
  getSearchSourcePermissions: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Identifier of the configured Search source.',
    },
    responseMode: 'json',
    summary: 'Get Search source permission revision',
    workspaceKeyUnsupported: true,
  },
  getSelector: {
    method: 'POST',
    path: '/api/v2/selectors/get',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Get selector option',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Explicit current workspace scope.',
      },
      selectorKey: {
        kind: 'enum',
        required: true,
        values: [
          'airtable.bases',
          'airtable.tables',
          'asana.workspaces',
          'attio.lists',
          'attio.objects',
          'autodesk.folders',
          'autodesk.hubs',
          'autodesk.issueTypes',
          'autodesk.projects',
          'bigquery.datasets',
          'bigquery.tables',
          'bitbucket.workspaces',
          'bitbucket.repositories',
          'calcom.eventTypes',
          'calcom.schedules',
          'clickup.workspaces',
          'clickup.spaces',
          'clickup.folders',
          'clickup.lists',
          'coda.docs',
          'coda.pages',
          'coda.tables',
          'coda.columns',
          'coda.rows',
          'coda.formulas',
          'coda.controls',
          'coda.folders',
          'coda.permissions',
          'confluence.spaces',
          'confluence.spacesById',
          'confluence.pages',
          'google.tasks.lists',
          'gauge.organizations',
          'gauge.categories',
          'gauge.topics',
          'gauge.prompts',
          'gauge.tags',
          'gauge.answers',
          'fivetran.groups',
          'fivetran.connections',
          'gmail.labels',
          'google.calendar',
          'google.drive',
          'google.sheets',
          'harmonic.savedSearches',
          'jama.projects',
          'jama.itemTypes',
          'qualys.jobs',
          'foundry.ontologies',
          'foundry.objectTypes',
          'foundry.actionTypes',
          'foundry.queryTypes',
          'foundry.linkTypes',
          'flow.projects',
          'flow.categories',
          'flow.branches',
          'helpscout.mailboxes',
          'helpscout.assignees',
          'hubspot.lists',
          'hubspot.owners',
          'hubspot.pipelines',
          'hubspot.pipelineStages',
          'hubspot.properties',
          'jsm.requestTypes',
          'jsm.serviceDesks',
          'microsoft.planner.plans',
          'notion.databases',
          'notion.pages',
          'netsuite.recordTypes',
          'netsuite.asyncTasks',
          'pipedrive.pipelines',
          'sharepoint.drives',
          'sharepoint.lists',
          'trello.boards',
          'zoho_desk.organizations',
          'zoho_desk.departments',
          'zoho_desk.agents',
          'zoom.meetings',
          'slack.channels',
          'snowflake.databases',
          'snowflake.schemas',
          'snowflake.tables',
          'snowflake.warehouses',
          'snowflake.roles',
          'snowflake.fileFormats',
          'snowflake.procedures',
          'slack.users',
          'outlook.folders',
          'outlook.calendars',
          'microsoft.teams',
          'microsoft.chats',
          'microsoft.channels',
          'microsoft.onenote.notebooks',
          'microsoft.onenote.sections',
          'microsoft.onenote.pages',
          'microsoft.planner',
          'onedrive.files',
          'onedrive.folders',
          'sharepoint.sites',
          'microsoft.excel',
          'microsoft.excel.drives',
          'microsoft.excel.sheets',
          'microsoft.word',
          'wealthbox.contacts',
          'jira.issues',
          'jira.projects',
          'jira.projectKeys',
          'linear.projects',
          'linear.teams',
          'monday.boards',
          'monday.groups',
          'webflow.sites',
          'webflow.collections',
          'webflow.items',
          'planetscale.databases',
          'powerbi.workspaces',
          'powerbi.datasets',
          'powerbi.reports',
          'planetscale.branches',
          'planetscale.backups',
          'planetscale.deployRequests',
          'planetscale.savedDatabases',
          'planetscale.savedBranches',
          'planetscale.savedBackups',
          'planetscale.savedDeployRequests',
          'cloudwatch.logGroups',
          'cloudwatch.logStreams',
          'cloudwatch.savedLogGroups',
          'cloudwatch.savedLogStreams',
          'imap.mailboxes',
          'mcp.tools',
          'managedAgent.agents',
          'managedAgent.environments',
          'managedAgent.vaults',
          'managedAgent.memoryStores',
          'knowledge.documents',
          'sim.workflows',
          'table.columns',
          'table.outputColumns',
          'workspace.secretNames',
          'workspace.sandboxes',
          'providers.ollamaEmbeddingModels',
          'providers.openrouterEmbeddingModels',
        ] as const,
        describe: 'Registered selector key from an import or sync preview, such as `gmail.labels`.',
      },
      context: {
        kind: 'object',
        default: {},
        describe:
          'Only the dependencies declared by the selector, such as oauthCredential and channelId. Missing OAuth connections require human authorization.',
      },
      id: {
        kind: 'string',
        required: true,
        describe: 'Provider option ID to resolve with the same selector and declared context.',
      },
    },
  },
  getSkill: {
    method: 'GET',
    path: '/api/v2/skills/[skillId]',
    pathParams: ['skillId'] as const,
    pathParamDocs: {
      skillId:
        'Unique skill identifier. A built-in skill is `builtin-` followed by its name, for example `builtin-research`.',
    },
    responseMode: 'json',
    summary: 'Get skill',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
    },
  },
  getSourceCatalog: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/workflows/source/catalog',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: {
      workspaceId:
        'Workspace whose integration allowlist, revealed preview blocks, and deployed custom blocks decide what the catalog contains.',
    },
    responseMode: 'json',
    summary: 'Get source catalog',
    query: {
      workflowId: {
        kind: 'string',
        describe:
          'Return the source catalog for this workflow: the workspace catalog plus every block type already placed in it, the ones the caller could not add marked `addable: false`.',
      },
    },
    headers: {
      'if-none-match': {
        kind: 'string',
        describe: 'A catalog `hash` (quoted, as sent in `ETag`) the caller already holds.',
      },
    },
  },
  getSourceResources: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/workflows/source/resources',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace whose resources to list.' },
    responseMode: 'json',
    summary: 'Get source resources',
  },
  getSsoPolicy: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/sso/policy',
    pathParams: ['organizationId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
    },
    responseMode: 'json',
    summary: 'Get SSO policy',
    workspaceKeyUnsupported: true,
  },
  getSsoProvider: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/sso/providers/[providerId]',
    pathParams: ['organizationId', 'providerId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
      providerId: 'Identity provider identifier.',
    },
    responseMode: 'json',
    summary: 'Get SSO provider',
    workspaceKeyUnsupported: true,
  },
  getTable: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Get table',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  getTableDispatch: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/dispatches/[dispatchId]',
    pathParams: ['tableId', 'dispatchId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      dispatchId: 'Unique table run-dispatch identifier.',
    },
    responseMode: 'json',
    summary: 'Get run dispatch',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
  },
  getTableExport: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/exports/[exportId]',
    pathParams: ['tableId', 'exportId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      exportId: 'Unique table-export identifier.',
    },
    responseMode: 'json',
    summary: 'Get table export',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
  },
  getTableImport: {
    method: 'GET',
    path: '/api/v2/tables/imports/[importId]',
    pathParams: ['importId'] as const,
    pathParamDocs: { importId: 'Unique table-import identifier.' },
    responseMode: 'json',
    summary: 'Get table import',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
    headers: {
      'upload-token': {
        kind: 'string',
        describe: 'Signed upload control token returned when an upload-backed import was created.',
      },
    },
  },
  getTableRow: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/rows/[rowId]',
    pathParams: ['tableId', 'rowId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      rowId: 'Unique table row identifier.',
    },
    responseMode: 'json',
    summary: 'Get row',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      includeRunState: {
        kind: 'boolean',
        describe:
          'Include per-workflow-group run outcomes on the row. Off by default. Run state above 2 MiB returns `413`; omit this option to read the row without run state.',
      },
    },
  },
  getTableView: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/views/[viewId]',
    pathParams: ['tableId', 'viewId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      viewId: 'Unique saved-view identifier.',
    },
    responseMode: 'json',
    summary: 'Get view',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  getTool: {
    method: 'GET',
    path: '/api/v2/tools/[toolId]',
    pathParams: ['toolId'] as const,
    pathParamDocs: {
      toolId:
        'Tool identifier. An exact visible ID is retained; an unversioned name resolves to the newest visible family version. The response echoes the resolved ID.',
    },
    responseMode: 'json',
    summary: 'Get tool',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace whose integration allowlist, revealed preview blocks, and deployed custom blocks decide what this catalog contains.',
      },
    },
  },
  getWorkflow: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Get workflow',
  },
  getWorkflowChatDeployment: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/deployments/chat',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Get workflow chat deployment',
    workspaceKeyUnsupported: true,
  },
  getWorkflowDeployment: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/deployment',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Get workflow deployment',
  },
  getWorkflowMcpServer: {
    method: 'GET',
    path: '/api/v2/workflow-mcp-servers/[serverId]',
    pathParams: ['serverId'] as const,
    pathParamDocs: { serverId: 'Unique workflow-MCP server identifier.' },
    responseMode: 'json',
    summary: 'Get workflow MCP server',
    workspaceKeyUnsupported: true,
  },
  getWorkflowOutline: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/outline',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Get workflow outline',
  },
  getWorkflowRun: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/runs/[runId]',
    pathParams: ['workflowId', 'runId'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      runId: 'Unique workflow run identifier.',
    },
    responseMode: 'json',
    summary: 'Get workflow run',
    query: {
      includeOutput: {
        kind: 'boolean',
        describe:
          'Include the final workflow output when true. It does not gate `blockOutputs`, which `selectedOutputs` selects on its own.',
      },
      selectedOutputs: {
        kind: 'string',
        describe:
          'Comma-separated block output references to include, as `blockId` or `blockId.path`. Block *names* are not resolved here — unlike the execute request, this resource reads a recorded run and matches ids only, so a selector that is not headed by a block id answers `400` instead of an empty `blockOutputs`.',
      },
      includeFileBase64: {
        kind: 'boolean',
        describe:
          "Inline each produced file's bytes as base64. Requires `includeOutput`. A file above the inline ceiling answers `413` naming its download path; fetch large files from `downloadPath` instead.",
      },
      base64MaxBytes: {
        kind: 'integer',
        maximum: 16777216,
        describe: 'Per-file inline ceiling, lowering but never raising the server limit of 16 MiB.',
      },
    },
  },
  getWorkflowSource: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/source',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Get workflow source',
    query: {
      functionCode: {
        kind: 'enum',
        values: ['inline', 'files'] as const,
        describe:
          'Where function-block code goes: `files` (default) writes it to `functions/*` files referenced with `codeFile()`; `inline` prints it in tagged templates.',
      },
    },
  },
  getWorkflowState: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/state',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Get workflow state',
  },
  getWorkflowVersion: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/versions/[version]',
    pathParams: ['workflowId', 'version'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      version: 'Numeric deployment version.',
    },
    responseMode: 'json',
    summary: 'Get workflow version',
  },
  getWorkspace: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to retrieve.' },
    responseMode: 'json',
    summary: 'Get workspace',
  },
  getWorkspaceBudget: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/usage-limit',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace whose credit budget to read.' },
    responseMode: 'json',
    summary: 'Get workspace credit budget for members',
  },
  getWorkspaceForkAvailability: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/fork/availability',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Get workspace fork availability',
    workspaceKeyUnsupported: true,
  },
  getWorkspaceForkLineage: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/fork/lineage',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Get workspace fork lineage',
    workspaceKeyUnsupported: true,
  },
  getWorkspaceForkMappings: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/fork/mappings',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Get workspace fork mappings',
    workspaceKeyUnsupported: true,
    query: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
      direction: {
        kind: 'enum',
        required: true,
        values: ['push', 'pull'] as const,
        describe:
          'Push means current to other; pull means other to current, independent of parent/child orientation.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['id'] as const,
        default: 'id',
        describe: 'Supported stable sort key for this collection.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  getWorkspaceOperation: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/operations/[operationId]',
    pathParams: ['workspaceId', 'operationId'] as const,
    pathParamDocs: {
      workspaceId: 'Explicit current workspace scope.',
      operationId: 'Durable operation identifier to use for polling.',
    },
    responseMode: 'json',
    summary: 'Get workspace operation',
  },
  getWorkspacePermissionConfig: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/permission-config',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Unique workspace identifier.' },
    responseMode: 'json',
    summary: 'Get workspace permission config',
    workspaceKeyUnsupported: true,
  },
  getWorkspaceSource: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/source',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to read or apply.' },
    responseMode: 'json',
    summary: 'Get workspace source',
    query: {
      kinds: {
        kind: 'string',
        describe: 'Comma-separated kinds to read; every kind the server supports when omitted.',
      },
    },
  },
  grantSkillEditor: {
    method: 'POST',
    path: '/api/v2/skills/[skillId]/editors',
    pathParams: ['skillId'] as const,
    pathParamDocs: {
      skillId:
        'Unique skill identifier. A built-in skill is `builtin-` followed by its name, for example `builtin-research`.',
    },
    responseMode: 'json',
    summary: 'Grant skill editor',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
      email: {
        kind: 'string',
        required: true,
        describe: 'Email address of a current workspace member.',
      },
    },
  },
  importWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/import',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Import workflow',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to import the workflow.',
      },
      workflow: {
        kind: 'unknown',
        required: true,
        describe:
          'Workflow export object, bare workflow state, or JSON string containing either form.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Destination folder path; omit for the workspace root.',
      },
      name: { kind: 'string', describe: 'Override for the imported workflow name.' },
      description: { kind: 'string', describe: 'Override for the imported workflow description.' },
      mappings: {
        kind: 'array',
        describe: 'Mapping entries addressed by resource kind and source identifier.',
      },
      bindings: {
        kind: 'array',
        describe: 'Resolved and unresolved source occurrences with their destination selections.',
      },
      dependentValues: {
        kind: 'array',
        describe:
          'Destination-specific values addressed by the source block ID and field key, before imported IDs are regenerated.',
      },
      requestId: {
        kind: 'string',
        describe:
          'Stable client request ID for mapped import. Reuse it with identical inputs after an uncertain response; changed inputs return 409. A new ID can create another workflow.',
      },
      previewFingerprint: {
        kind: 'string',
        describe:
          'Fingerprint returned by an import preview with the same choices. A changed plan returns 409; preview again. Do not invent this value.',
      },
    },
  },
  inspectCustomSearchSource: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/inspect',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Inspect custom Search source',
    workspaceKeyUnsupported: true,
    body: {
      url: { kind: 'string', required: true, describe: 'Address of the MCP server.' },
    },
  },
  listAccessGrants: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-grants',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the grants.' },
    responseMode: 'json',
    summary: 'List access grants',
    workspaceKeyUnsupported: true,
    query: {
      personalUserId: {
        kind: 'string',
        describe:
          'List this member’s personal grants, which approving their requests made, instead of the shared grants.',
      },
    },
  },
  listAccessItemHolders: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-grants/holders',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the grants.' },
    responseMode: 'json',
    summary: 'List access item holders',
    workspaceKeyUnsupported: true,
    query: {
      item: {
        kind: 'string',
        required: true,
        describe:
          'An item key from the access-request catalog, such as `feature:hideApiKeysTab`, `integration:slack_v2`, `provider:anthropic`, `model:gpt-5`, `tool:slack_message`, `knowledge_connector:notion`, `file_share_auth:password`, or `chat_deploy_auth:sso`; or `api:search` for Search API, or `oauth_app:` and an OAuth app name or HTTPS origin.',
      },
      workspaceId: {
        kind: 'string',
        describe: 'Read who has it in this workspace; omit for outside one.',
      },
      memberLimit: {
        kind: 'integer',
        maximum: 500,
        describe:
          'Most people to list per grant, up to 500, which is the default. `memberCount` always counts everyone.',
      },
    },
  },
  listAuditLogs: {
    method: 'GET',
    path: '/api/v2/audit-logs',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List audit logs',
    workspaceKeyUnsupported: true,
    query: {
      action: { kind: 'string', describe: 'Filter by exact action name.' },
      resourceType: {
        kind: 'string',
        describe:
          'Filter by resource type. Accepts a comma-separated set; members are trimmed and deduplicated, and member order affects neither the result nor the cursor.',
      },
      resourceId: { kind: 'string', describe: 'Filter by exact resource identifier.' },
      workspaceId: { kind: 'string', describe: 'Filter to actions in one workspace.' },
      startDate: {
        kind: 'string',
        describe:
          'Include audit entries created at or after this UTC ISO 8601 timestamp, such as `2026-08-06T00:00:00Z`. Dates without a time, timestamps with an offset instead of `Z`, and year `0000` are rejected.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Include audit entries created at or before this UTC ISO 8601 timestamp, such as `2026-08-06T00:00:00Z`. Dates without a time, timestamps with an offset instead of `Z`, and year `0000` are rejected.',
      },
      includeDeparted: {
        kind: 'boolean',
        describe:
          'Include actions by people who are not current members of the organization, such as former members, external workspace members, and Sim staff.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum audit entries to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      organizationId: {
        kind: 'string',
        describe:
          "Organization whose audit trail should be queried. Defaults to the caller's own organization when omitted. A caller that belongs to no organization, or that names one it is not a member of, is refused with a 403.",
      },
      actorEmail: { kind: 'string', describe: 'Filter by actor email address.' },
    },
  },
  listBillingLogs: {
    method: 'GET',
    path: '/api/v2/billing/logs',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List billing logs',
    query: {
      source: {
        kind: 'enum',
        values: [
          'workflow',
          'wand',
          'sim-chat',
          'mcp_copilot',
          'mothership_block',
          'knowledge-base',
          'voice-input',
          'enrichment',
          'voice-output',
          'api-tool',
        ] as const,
        describe: 'Restrict results to one usage source.',
      },
      workspaceId: {
        kind: 'string',
        describe:
          "Narrow the ledger to one workspace. An OAuth token or personal API key reports only its user's events; a workspace API key reports every member's events in its bound workspace. The response `scope` identifies which view was returned. A workspace key asking for another workspace receives the same `404 Workspace not found` as an unknown id.",
      },
      period: {
        kind: 'enum',
        values: ['1d', '7d', '30d', 'all', 'custom'] as const,
        default: '30d',
        describe:
          'Relative window, all history, or a custom date range. `startDate` and `endDate` are accepted only with `custom`; every other value computes its own window.',
      },
      startDate: {
        kind: 'string',
        describe:
          'Include events at or after this UTC ISO 8601 timestamp, for example `2026-08-06T00:00:00Z`. Required with `period=custom`. Date-only values, UTC offsets instead of `Z`, and year `0000` are rejected.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Include events at or before this UTC ISO 8601 timestamp, for example `2026-08-06T00:00:00Z`. Allowed only with `period=custom`; omission defaults to now. Date-only values, UTC offsets instead of `Z`, and year `0000` are rejected.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum usage events per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listBlocks: {
    method: 'GET',
    path: '/api/v2/blocks',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List blocks',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace whose integration allowlist, revealed preview blocks, and deployed custom blocks decide what this catalog contains.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the block id, name, and description.',
      },
      category: {
        kind: 'enum',
        values: ['blocks', 'tools', 'triggers'] as const,
        describe: 'Restrict to one toolbar category.',
      },
      capability: {
        kind: 'enum',
        values: ['trigger'] as const,
        describe:
          'Restrict to blocks that can start a workflow — the `triggers` category, blocks declaring `triggerAllowed`, and blocks with trigger-mode fields.',
      },
      source: {
        kind: 'enum',
        values: ['builtin', 'custom'] as const,
        describe: 'Restrict to shipped blocks or to this workspace’s deployed custom blocks.',
      },
      includeSunset: {
        kind: 'boolean',
        describe:
          'Include `legacy` and `deprecated` blocks. Off by default: a sunset block keeps executing where it is already placed, but it is not offered for new authoring. Each returned entry carries `sunset.replacedBy`, the block to build with instead.',
      },
      sortBy: {
        kind: 'enum',
        values: ['id', 'name', 'category'] as const,
        default: 'id',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum blocks to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listChatDeployments: {
    method: 'GET',
    path: '/api/v2/chat-deployments',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List chat deployments',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose chat deployments to list.',
      },
      workflowId: { kind: 'string', describe: 'Restrict to deployments of one workflow.' },
      isActive: { kind: 'boolean', describe: 'Restrict to active or inactive deployments.' },
      sortBy: {
        kind: 'enum',
        values: ['identifier', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum chat deployments to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listConnectorTypes: {
    method: 'GET',
    path: '/api/v2/connector-types',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List connector types',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace used to authorize Knowledge Base access to the deployment’s connector-type registry. Workspace integration allowlists and revealed preview blocks do not filter this catalog.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the connector name.',
      },
      detail: {
        kind: 'enum',
        values: ['summary', 'full'] as const,
        default: 'summary',
        describe:
          'Projection of each item. `summary` (the default) carries the identifier, name, description, and auth mode; `full` adds the version, the complete auth settings, the `sourceConfig` field schema, incremental-sync support, and tag definitions.',
      },
      limit: {
        kind: 'integer',
        default: 25,
        maximum: 100,
        describe:
          'Maximum connector types to return per page. Must be a whole number from 1 to 100. Defaults to 25.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listCredentialMembers: {
    method: 'GET',
    path: '/api/v2/credentials/[credentialId]/members',
    pathParams: ['credentialId'] as const,
    pathParamDocs: { credentialId: 'Credential whose sharing grants are managed.' },
    responseMode: 'json',
    summary: 'List credential members',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace expected to own the credential.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum credential members to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['email', 'name'] as const,
        default: 'email',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listCredentialProviders: {
    method: 'GET',
    path: '/api/v2/credentials/providers',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List credential providers',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace used to evaluate credential-provider availability and integration policy.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the credential provider name.',
      },
    },
  },
  listCredentials: {
    method: 'GET',
    path: '/api/v2/credentials',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List credentials',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose credentials should be listed.',
      },
      type: {
        kind: 'enum',
        values: ['oauth', 'service_account'] as const,
        describe: 'Restrict results to this credential type.',
      },
      providerId: {
        kind: 'string',
        describe: 'Restrict results to credentials for this integration provider.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the credential display name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['displayName', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum credentials to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listCustomSearchSources: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List custom Search sources',
    workspaceKeyUnsupported: true,
  },
  listCustomTools: {
    method: 'GET',
    path: '/api/v2/custom-tools',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List custom tools',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the custom tool.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the tool title.',
      },
      sortBy: {
        kind: 'enum',
        values: ['title', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum custom tools to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listFileFolders: {
    method: 'GET',
    path: '/api/v2/files/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List folders',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose folders should be listed.',
      },
      parentPath: {
        kind: 'string',
        describe:
          'Restrict results to direct children of this parent path. Unknown folder paths contribute no matches.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the folder name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Which lifecycle set to list: `active` (default) returns live folders only; `archived` returns folders a recursive delete soft-deleted, which is how a caller finds a path to hand to the folder restore. Authorization is identical for both.',
      },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        describe: 'Whether parentPath includes every descendant instead of direct children only.',
      },
      depth: {
        kind: 'integer',
        maximum: 64,
        describe: 'Deepest level below parentPath to include when recursive is true.',
      },
    },
  },
  listFiles: {
    method: 'GET',
    path: '/api/v2/files',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List files',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose files should be listed.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Restrict files to this folder, including subfolders when `recursive` is true. Unknown folder paths contribute no matches.',
      },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        describe:
          'Include subfolders in the folder filter. Defaults to true when searching and false otherwise. Ignored without a folder filter.',
      },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Which lifecycle set to list: `active` (default) for live files, `archived` for files a delete soft-deleted. `folderPath` resolves against active folders only, so pairing it with `scope=archived` returns an empty page when the containing folder was archived too.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the file name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'size', 'uploadedAt', 'updatedAt'] as const,
        default: 'uploadedAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 100,
        describe:
          'Maximum files per page. Values outside 1–1000 are truncated and clamped into that range rather than rejected. Defaults to 100.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listFileVersions: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/versions',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'List file versions',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      sortBy: {
        kind: 'enum',
        values: ['version'] as const,
        default: 'version',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum versions to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listKnowledgeBases: {
    method: 'GET',
    path: '/api/v2/knowledge',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List knowledge bases',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose knowledge bases should be listed.',
      },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Lifecycle scope: active or archived knowledge bases. Use Restore knowledge base to recover archived entries. Folder paths resolve only active folders, so filtering by an archived folder returns no matches.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Restrict results to knowledge bases in this folder. Unknown folder paths contribute no matches.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the resource name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum knowledge bases to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listKnowledgeChunks: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'json',
    summary: 'List chunks',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against chunk content.',
      },
      enabled: {
        kind: 'enum',
        values: ['true', 'false', 'all'] as const,
        default: 'all',
        describe: 'Restrict to enabled or disabled chunks. `all` returns both.',
      },
      sortBy: {
        kind: 'enum',
        values: ['chunkIndex', 'tokenCount', 'enabled'] as const,
        default: 'chunkIndex',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum chunks to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listKnowledgeConnectorDocuments: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/documents',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'List knowledge connector documents',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      includeExcluded: {
        kind: 'boolean',
        describe: 'Include documents explicitly excluded by a user.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum connector documents to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listKnowledgeConnectors: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'List knowledge connectors',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      state: {
        kind: 'enum',
        values: ['live', 'restorable'] as const,
        default: 'live',
        describe:
          'Which connectors to list: connected ones (`live`), or deleted ones whose documents can still be restored (`restorable`).',
      },
      sortBy: {
        kind: 'enum',
        values: ['connectorType', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum connectors to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listKnowledgeDocuments: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'List documents',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum documents to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the document filename.',
      },
      enabledFilter: {
        kind: 'enum',
        values: ['all', 'enabled', 'disabled'] as const,
        default: 'all',
        describe: 'Filter by whether documents are enabled for search.',
      },
      sortBy: {
        kind: 'enum',
        values: [
          'filename',
          'fileSize',
          'tokenCount',
          'chunkCount',
          'uploadedAt',
          'processingStatus',
          'enabled',
        ] as const,
        default: 'uploadedAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `filename`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      tagFilters: {
        kind: 'string',
        describe:
          'A JSON-encoded array of at most 10 tag filters, using the same display-name shape as knowledge search: `[{"tagName":"category","operator":"eq","value":"billing"}]`. Every filter must hold, including two that name the same tag. A name that is not defined in this knowledge base is rejected, never ignored.',
      },
    },
  },
  listKnowledgeFolders: {
    method: 'GET',
    path: '/api/v2/knowledge/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List folders',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose folders should be listed.',
      },
      parentPath: {
        kind: 'string',
        describe:
          'Restrict results to direct children of this parent path. Unknown folder paths contribute no matches.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the folder name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listKnowledgeTags: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'List tags',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  listKnowledgeTagUsage: {
    method: 'GET',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags/usage',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'List tag usage',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  listLogs: {
    method: 'GET',
    path: '/api/v2/logs',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List logs',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose execution logs should be returned.',
      },
      workflowIds: {
        kind: 'string',
        describe:
          'Comma-separated workflow identifiers to include. An empty entry is rejected. At most 200 entries.',
      },
      triggers: {
        kind: 'string',
        describe:
          'Comma-separated, lowercase trigger types or webhook provider IDs. Matching is exact and case-sensitive; unknown values select no runs. An empty entry is rejected. The sentinel `all` disables this filter, even when listed with other values. At most 100 entries.',
      },
      level: {
        kind: 'enum',
        values: ['info', 'error'] as const,
        describe: 'Severity level to include.',
      },
      startDate: {
        kind: 'string',
        describe:
          'Only include runs started at or after this UTC ISO 8601 timestamp, e.g. `2026-08-06T00:00:00Z`. A date without a time, or a timestamp carrying a UTC offset instead of `Z`, is rejected, as is year `0000`, which names no storable instant.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Only include runs started at or before this UTC ISO 8601 timestamp, e.g. `2026-08-06T00:00:00Z`. A date without a time, or a timestamp carrying a UTC offset instead of `Z`, is rejected, as is year `0000`, which names no storable instant.',
      },
      minDurationMs: {
        kind: 'integer',
        maximum: 2147483647,
        describe:
          'Minimum total execution duration in milliseconds. Whole milliseconds from 0 to 2147483647; the stored duration is a 32-bit integer, so a fractional or out-of-range bound is rejected.',
      },
      maxDurationMs: {
        kind: 'integer',
        maximum: 2147483647,
        describe:
          'Maximum total execution duration in milliseconds. Whole milliseconds from 0 to 2147483647; the stored duration is a 32-bit integer, so a fractional or out-of-range bound is rejected.',
      },
      minCost: {
        kind: 'number',
        maximum: 1000000,
        describe:
          'Minimum execution cost in USD, from 0 to 1000000. A run is never charged a negative amount, so a negative bound is rejected rather than treated as a filter that matches every run.',
      },
      maxCost: {
        kind: 'number',
        maximum: 1000000,
        describe:
          'Maximum execution cost in USD, from 0 to 1000000. A run is never charged a negative amount, so a negative bound is rejected rather than treated as a filter that matches every run.',
      },
      model: { kind: 'string', describe: 'AI model used during execution.' },
      details: {
        kind: 'enum',
        values: ['basic', 'full'] as const,
        default: 'basic',
        describe:
          'Response detail level. `full` adds the `workflow` summary to every workflow run; a job run never carries one, whatever this is set to. `includeTraceSpans=true` and `includeFinalOutput=true` each imply `full`, so either one adds `workflow` even when `details=basic` is sent explicitly.',
      },
      includeTraceSpans: {
        kind: 'boolean',
        describe:
          'Whether to include block-level trace spans. Implies `details=full`. Spans are pruned on their own retention schedule, so a run whose spans have aged out returns `traceSpans: []` rather than an error.',
      },
      includeFinalOutput: {
        kind: 'boolean',
        describe:
          'Whether to include the final workflow output. Implies `details=full`, so the `workflow` summary is present regardless of what `details` is set to.',
      },
      limit: {
        kind: 'integer',
        default: 100,
        describe:
          'Maximum log entries per page. When execution data is returned (`includeTraceSpans` or `includeFinalOutput`), a page holds at most 20 entries, and fewer when their stored traces are large; follow `nextCursor` for the rest. A page whose execution data is withheld by permissions is not capped. Values outside 1–1000 are truncated and clamped into that range rather than rejected. Defaults to 100.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      includeHandledErrors: {
        kind: 'boolean',
        describe:
          'Whether `level=error` also selects runs that finished at `info` after a block error was recovered by an error path. Off by default: such a run succeeded, so it is an error only to a caller auditing error handling. Every row reports `hasHandledErrors` whether or not this is set. Job runs carry no block trace, so the flag never widens that branch.',
      },
      status: {
        kind: 'string',
        describe:
          'Comma-separated execution statuses to include, from `pending` | `running` | `paused` | `redacting` | `completed` | `failed` | `cancelled`. An empty entry is rejected. ANDed with `level`, which reports severity rather than lifecycle.',
      },
      workflowName: {
        kind: 'string',
        describe:
          "Case-insensitive substring match against the run's workflow name. Runs whose workflow has been deleted match nothing, because the name is no longer joinable.",
      },
      includeJobRuns: {
        kind: 'boolean',
        describe:
          'Include Chat and Sim-agent jobs alongside workflow runs. Jobs use `kind: "job"` and have no workflow or cost ledger. Workflow, folder, model, or status filters exclude jobs. This option is valid only when sorting by `startedAt`.',
      },
      runId: { kind: 'string', describe: 'Exact run identifier to match.' },
      sortBy: {
        kind: 'enum',
        values: ['startedAt', 'durationMs', 'cost', 'status'] as const,
        default: 'startedAt',
        describe:
          'Field used to sort the result. `durationMs` and `cost` are null until a run settles; those runs sort before recorded values in ascending order and after them in descending order. Only `startedAt` can order Chat and Sim-agent job runs, so any other value is rejected when job runs are included.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      folderPaths: {
        kind: 'string',
        describe:
          'Comma-separated workflow folder paths, including descendants. Up to 100 paths. Unknown folder paths contribute no matches.',
      },
    },
  },
  listMcpServers: {
    method: 'GET',
    path: '/api/v2/mcp-servers',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List MCP servers',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the MCP server.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the server name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum MCP servers to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listMcpServerTools: {
    method: 'GET',
    path: '/api/v2/mcp-servers/[mcpServerId]/tools',
    pathParams: ['mcpServerId'] as const,
    pathParamDocs: { mcpServerId: 'Unique MCP server identifier.' },
    responseMode: 'json',
    summary: 'List MCP server tools',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the MCP server.',
      },
      refresh: {
        kind: 'boolean',
        describe:
          "Refresh tools using your credentials. Otherwise results may reuse another workspace member's recent discovery and omit newly added tools.",
      },
    },
  },
  listMeetings: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/meetings',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List meetings',
    workspaceKeyUnsupported: true,
    query: {
      view: {
        kind: 'enum',
        values: ['all', 'mine', 'shared'] as const,
        default: 'all',
        describe:
          '`mine` for meetings the caller owns, `shared` for those other people shared with them, or `all` for both.',
      },
      sortBy: {
        kind: 'enum',
        values: ['startedAt'] as const,
        default: 'startedAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum meetings to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listMyOrganizationAccessRequests: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-requests/mine',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the access requests.' },
    responseMode: 'json',
    summary: 'List my organization access requests',
    workspaceKeyUnsupported: true,
    query: {
      status: {
        kind: 'enum',
        values: ['pending', 'fulfilled', 'declined', 'cancelled', 'closed'] as const,
        describe: 'Filter by request status; omit to include all statuses.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt', 'targetLabel'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum access requests to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listMyWorkspaceAccessRequests: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/access-requests',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace in which the acting user requests access.' },
    responseMode: 'json',
    summary: 'List my workspace access requests',
    workspaceKeyUnsupported: true,
    query: {
      status: {
        kind: 'enum',
        values: ['pending', 'fulfilled', 'declined', 'cancelled', 'closed'] as const,
        describe: 'Filter by request status; omit to include all statuses.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt', 'targetLabel'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum access requests to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listOrganizationAccessRequests: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-requests',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the access requests.' },
    responseMode: 'json',
    summary: 'List organization access requests',
    workspaceKeyUnsupported: true,
    query: {
      status: {
        kind: 'enum',
        values: ['pending', 'fulfilled', 'declined', 'cancelled', 'closed'] as const,
        describe: 'Filter by request status; omit to include all statuses.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt', 'targetLabel'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum access requests to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      search: {
        kind: 'string',
        describe:
          'Case-insensitive substring match against the target label or requester name or email.',
      },
    },
  },
  listOrganizationDomains: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/domains',
    pathParams: ['organizationId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
    },
    responseMode: 'json',
    summary: 'List organization domains',
    workspaceKeyUnsupported: true,
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum domain claims to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['domain'] as const,
        default: 'domain',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listOrganizationInvitations: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/invitations',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List organization invitations',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the invitee email.',
      },
      status: {
        kind: 'enum',
        values: ['pending', 'accepted', 'rejected', 'cancelled', 'expired'] as const,
        describe: 'Filter by current invitation status. Omit to include all statuses.',
      },
      sortBy: {
        kind: 'enum',
        values: ['email', 'createdAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum invitations to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listOrganizationInvitationWorkspaces: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]/workspaces',
    pathParams: ['organizationId', 'invitationId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      invitationId: 'Invitation identifier.',
    },
    responseMode: 'json',
    summary: 'List organization invitation workspaces',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the workspace name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'id'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum workspaces to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listOrganizationMembers: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/members',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List organization members',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against member name or email.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'email', 'joinedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum members to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listOrganizations: {
    method: 'GET',
    path: '/api/v2/organizations',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List organizations',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the organization name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum organizations to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listOrganizationUsageEvents: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/usage/events',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List organization usage events',
    workspaceKeyUnsupported: true,
    query: {
      preset: {
        kind: 'enum',
        values: ['current-period', 'previous-period', '7d', '30d', 'custom'] as const,
        default: '30d',
        describe:
          'Reporting window. Custom requires startDate and endDate and is capped at 92 days; other presets reject those bounds. Resolved billing windows are capped at 366 days.',
      },
      startDate: {
        kind: 'string',
        describe: 'First calendar date included, in the selected timezone. Requires preset=custom.',
      },
      endDate: {
        kind: 'string',
        describe: 'Last calendar date included, in the selected timezone. Requires preset=custom.',
      },
      timezone: {
        kind: 'string',
        default: 'UTC',
        describe: 'IANA timezone for calendar boundaries; defaults to UTC.',
      },
      source: {
        kind: 'enum',
        values: [
          'workflow',
          'wand',
          'sim-chat',
          'mcp_copilot',
          'mothership_block',
          'knowledge-base',
          'voice-input',
          'enrichment',
          'voice-output',
          'api-tool',
        ] as const,
        describe: 'Restrict events to one product surface.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum usage events per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
    },
  },
  listOrganizationWebhookDeliveries: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries',
    pathParams: ['organizationId', 'webhookId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      webhookId: 'Webhook endpoint identifier.',
    },
    responseMode: 'json',
    summary: 'List organization webhook deliveries',
    workspaceKeyUnsupported: true,
    query: {
      status: {
        kind: 'enum',
        values: ['pending', 'succeeded', 'failed', 'cancelled'] as const,
        describe: 'Only deliveries with this status.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum deliveries to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listOrganizationWebhooks: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/webhooks',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List organization webhooks',
    workspaceKeyUnsupported: true,
  },
  listOrganizationWorkspaces: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/workspaces',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List organization workspaces',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe:
          'Case-insensitive substring match against the workspace name, or the name or email of the member a member workspace belongs to.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'id'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum workspaces to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      kind: {
        kind: 'enum',
        values: ['team', 'member', 'managed'] as const,
        describe: 'Return only workspaces of this kind. Omit to include every kind.',
      },
      status: {
        kind: 'enum',
        values: ['active', 'retired'] as const,
        describe:
          'Return only active workspaces, or only retired member workspaces. Omit to include both.',
      },
      memberUserId: {
        kind: 'string',
        describe: 'Return only the member workspace of this member.',
      },
    },
  },
  listPausedRuns: {
    method: 'GET',
    path: '/api/v2/workflows/runs/paused',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List paused workflow runs',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose paused runs should be listed.',
      },
      includeOutput: {
        kind: 'boolean',
        describe: "Include each pause point's reviewer `display` content when true.",
      },
      limit: {
        kind: 'integer',
        default: 10,
        maximum: 25,
        describe:
          'Maximum runs to return per page. A page also ends early once it holds 100 pause points, so it can return fewer runs while `nextCursor` is set. Must be a whole number from 1 to 25. Defaults to 10.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['pausedAt'] as const,
        default: 'pausedAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
    },
  },
  listPermissionGroups: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/permission-groups',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the permission groups.' },
    responseMode: 'json',
    summary: 'List permission groups',
    workspaceKeyUnsupported: true,
    query: {
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the group name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum permission groups to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listProjectFileFolders: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/folders',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'List Project file folders',
    workspaceKeyUnsupported: true,
    query: {
      scope: {
        kind: 'enum',
        values: ['active', 'archived', 'all'] as const,
        default: 'active',
        describe: 'Folder lifecycle scope.',
      },
    },
  },
  listProjectFiles: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'List Project Files',
    workspaceKeyUnsupported: true,
    query: {
      folderPath: {
        kind: 'string',
        describe:
          'Restrict files to this folder, including subfolders when `recursive` is true. Unknown folder paths contribute no matches.',
      },
      recursive: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        describe:
          'Include subfolders in the folder filter. Defaults to true when searching and false otherwise. Ignored without a folder filter.',
      },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Which lifecycle set to list: `active` (default) for live files, `archived` for files a delete soft-deleted. `folderPath` resolves against active folders only, so pairing it with `scope=archived` returns an empty page when the containing folder was archived too.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the file name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'size', 'uploadedAt', 'updatedAt'] as const,
        default: 'uploadedAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 100,
        maximum: 1000,
        describe: 'Maximum files per page. Must be a whole number from 1 to 1000. Defaults to 100.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listProjectFileVersions: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/[fileId]/versions',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'List Project File Versions',
    workspaceKeyUnsupported: true,
    query: {
      sortBy: {
        kind: 'enum',
        values: ['version'] as const,
        default: 'version',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum versions to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listRetiredWorkspaceItems: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/items',
    pathParams: ['organizationId', 'workspaceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      workspaceId: 'Identifier of the retired workspace.',
    },
    responseMode: 'json',
    summary: 'List retired workspace items',
    workspaceKeyUnsupported: true,
    query: {
      kind: {
        kind: 'enum',
        required: true,
        values: ['workflow', 'schedule', 'deployment', 'knowledge_base', 'table', 'file'] as const,
        describe:
          'Kind of item to list: `workflow`, `schedule`, `deployment`, `knowledge_base`, `table`, `file`.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listSandboxes: {
    method: 'GET',
    path: '/api/v2/sandboxes',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List sandboxes',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the sandbox.' },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the sandbox name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum sandboxes to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listSearchIntegrations: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/integrations',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List Search integrations',
    workspaceKeyUnsupported: true,
  },
  listSearchSources: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/search/sources',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'List Search sources',
    query: {
      sortBy: {
        kind: 'enum',
        values: ['connectorType', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum connectors to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listSecrets: {
    method: 'GET',
    path: '/api/v2/secrets',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List secrets',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose secret metadata should be listed.',
      },
      scope: {
        kind: 'enum',
        values: ['workspace', 'personal'] as const,
        describe: 'Restrict results to one ownership scope.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the secret name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum secrets to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listSelector: {
    method: 'POST',
    path: '/api/v2/selectors/list',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List selector options',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Explicit current workspace scope.',
      },
      selectorKey: {
        kind: 'enum',
        required: true,
        values: [
          'airtable.bases',
          'airtable.tables',
          'asana.workspaces',
          'attio.lists',
          'attio.objects',
          'autodesk.folders',
          'autodesk.hubs',
          'autodesk.issueTypes',
          'autodesk.projects',
          'bigquery.datasets',
          'bigquery.tables',
          'bitbucket.workspaces',
          'bitbucket.repositories',
          'calcom.eventTypes',
          'calcom.schedules',
          'clickup.workspaces',
          'clickup.spaces',
          'clickup.folders',
          'clickup.lists',
          'coda.docs',
          'coda.pages',
          'coda.tables',
          'coda.columns',
          'coda.rows',
          'coda.formulas',
          'coda.controls',
          'coda.folders',
          'coda.permissions',
          'confluence.spaces',
          'confluence.spacesById',
          'confluence.pages',
          'google.tasks.lists',
          'gauge.organizations',
          'gauge.categories',
          'gauge.topics',
          'gauge.prompts',
          'gauge.tags',
          'gauge.answers',
          'fivetran.groups',
          'fivetran.connections',
          'gmail.labels',
          'google.calendar',
          'google.drive',
          'google.sheets',
          'harmonic.savedSearches',
          'jama.projects',
          'jama.itemTypes',
          'qualys.jobs',
          'foundry.ontologies',
          'foundry.objectTypes',
          'foundry.actionTypes',
          'foundry.queryTypes',
          'foundry.linkTypes',
          'flow.projects',
          'flow.categories',
          'flow.branches',
          'helpscout.mailboxes',
          'helpscout.assignees',
          'hubspot.lists',
          'hubspot.owners',
          'hubspot.pipelines',
          'hubspot.pipelineStages',
          'hubspot.properties',
          'jsm.requestTypes',
          'jsm.serviceDesks',
          'microsoft.planner.plans',
          'notion.databases',
          'notion.pages',
          'netsuite.recordTypes',
          'netsuite.asyncTasks',
          'pipedrive.pipelines',
          'sharepoint.drives',
          'sharepoint.lists',
          'trello.boards',
          'zoho_desk.organizations',
          'zoho_desk.departments',
          'zoho_desk.agents',
          'zoom.meetings',
          'slack.channels',
          'snowflake.databases',
          'snowflake.schemas',
          'snowflake.tables',
          'snowflake.warehouses',
          'snowflake.roles',
          'snowflake.fileFormats',
          'snowflake.procedures',
          'slack.users',
          'outlook.folders',
          'outlook.calendars',
          'microsoft.teams',
          'microsoft.chats',
          'microsoft.channels',
          'microsoft.onenote.notebooks',
          'microsoft.onenote.sections',
          'microsoft.onenote.pages',
          'microsoft.planner',
          'onedrive.files',
          'onedrive.folders',
          'sharepoint.sites',
          'microsoft.excel',
          'microsoft.excel.drives',
          'microsoft.excel.sheets',
          'microsoft.word',
          'wealthbox.contacts',
          'jira.issues',
          'jira.projects',
          'jira.projectKeys',
          'linear.projects',
          'linear.teams',
          'monday.boards',
          'monday.groups',
          'webflow.sites',
          'webflow.collections',
          'webflow.items',
          'planetscale.databases',
          'powerbi.workspaces',
          'powerbi.datasets',
          'powerbi.reports',
          'planetscale.branches',
          'planetscale.backups',
          'planetscale.deployRequests',
          'planetscale.savedDatabases',
          'planetscale.savedBranches',
          'planetscale.savedBackups',
          'planetscale.savedDeployRequests',
          'cloudwatch.logGroups',
          'cloudwatch.logStreams',
          'cloudwatch.savedLogGroups',
          'cloudwatch.savedLogStreams',
          'imap.mailboxes',
          'mcp.tools',
          'managedAgent.agents',
          'managedAgent.environments',
          'managedAgent.vaults',
          'managedAgent.memoryStores',
          'knowledge.documents',
          'sim.workflows',
          'table.columns',
          'table.outputColumns',
          'workspace.secretNames',
          'workspace.sandboxes',
          'providers.ollamaEmbeddingModels',
          'providers.openrouterEmbeddingModels',
        ] as const,
        describe: 'Registered selector key from an import or sync preview, such as `gmail.labels`.',
      },
      context: {
        kind: 'object',
        default: {},
        describe:
          'Only the dependencies declared by the selector, such as oauthCredential and channelId. Missing OAuth connections require human authorization.',
      },
      search: { kind: 'string', describe: 'Provider option search text.' },
      cursor: {
        kind: 'string',
        describe:
          'Cursor returned by the preceding page. Keep `workspaceId`, `selectorKey`, `context`, and `search` unchanged; only `limit` may change. Restart without a cursor after a changed-page 409.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe: 'Maximum options per page, from 1 to 100. Defaults to 50.',
      },
    },
  },
  listSkillEditors: {
    method: 'GET',
    path: '/api/v2/skills/[skillId]/editors',
    pathParams: ['skillId'] as const,
    pathParamDocs: {
      skillId:
        'Unique skill identifier. A built-in skill is `builtin-` followed by its name, for example `builtin-research`.',
    },
    responseMode: 'json',
    summary: 'List skill editors',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
      sortBy: {
        kind: 'enum',
        values: ['email', 'name'] as const,
        default: 'email',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum skill editors to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listSkills: {
    method: 'GET',
    path: '/api/v2/skills',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List skills',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the skill name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum skills to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listSsoProviders: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/sso/providers',
    pathParams: ['organizationId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
    },
    responseMode: 'json',
    summary: 'List SSO providers',
    workspaceKeyUnsupported: true,
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum identity providers to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['providerId', 'domain'] as const,
        default: 'providerId',
        describe: 'Field used to sort the result.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listTableDispatches: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/dispatches',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'List run dispatches',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  listTableFolders: {
    method: 'GET',
    path: '/api/v2/tables/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List folders',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose folders should be listed.',
      },
      parentPath: {
        kind: 'string',
        describe:
          'Restrict results to direct children of this parent path. Unknown folder paths contribute no matches.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the folder name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listTableRows: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/rows',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'List rows',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      limit: {
        kind: 'integer',
        default: 100,
        maximum: 1000,
        describe:
          'Maximum rows to return per page. Must be a whole number from 1 to 1000. Defaults to 100.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort, filters and table reference (its id or its name, as the first page used); only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      includeRunState: {
        kind: 'boolean',
        describe:
          'Include per-workflow-group run outcomes on every row. Off by default. Caps `limit` at 200. Run state above 2 MiB returns `413`; request fewer rows or omit run state.',
      },
    },
  },
  listTables: {
    method: 'GET',
    path: '/api/v2/tables',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List tables',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose tables should be listed.',
      },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Which lifecycle set to list: `active` (default) for live tables, `archived` for tables a delete archived and a table restore can bring back. `folderPath` resolves against active folders only, so pairing it with `scope=archived` returns an empty page when the containing folder was archived too.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Restrict results to tables in this folder. Unknown folder paths contribute no matches.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the resource name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 100,
        describe:
          'Maximum tables to return per page. Values outside 1–1000 are truncated and clamped into that range rather than rejected. Defaults to 100.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listTableViews: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/views',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'List views',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  listTools: {
    method: 'GET',
    path: '/api/v2/tools',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List tools',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace whose integration allowlist, revealed preview blocks, and deployed custom blocks decide what this catalog contains.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the tool id, name, and description.',
      },
      hostedApiKey: {
        kind: 'enum',
        values: ['always', 'conditional', 'none'] as const,
        describe: 'Restrict to tools by how their API key is supplied.',
      },
      oauthProvider: {
        kind: 'string',
        describe: 'Restrict to tools that authenticate against this OAuth service.',
      },
      sortBy: {
        kind: 'enum',
        values: ['id', 'name'] as const,
        default: 'id',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum tools to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listWorkflowFolders: {
    method: 'GET',
    path: '/api/v2/workflows/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List workflow folders',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose folders should be listed.',
      },
      parentPath: {
        kind: 'string',
        describe:
          'Restrict results to direct children of this parent path. Unknown folder paths contribute no matches.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the folder name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'name',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listWorkflowGroups: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/groups',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'List workflow groups',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
    },
  },
  listWorkflowMcpServers: {
    method: 'GET',
    path: '/api/v2/workflow-mcp-servers',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List workflow MCP servers',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose workflow MCP servers to list.',
      },
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum workflow-MCP servers to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listWorkflowMcpTools: {
    method: 'GET',
    path: '/api/v2/workflow-mcp-servers/[serverId]/tools',
    pathParams: ['serverId'] as const,
    pathParamDocs: { serverId: 'Unique workflow-MCP server identifier.' },
    responseMode: 'json',
    summary: 'List workflow MCP tools',
    workspaceKeyUnsupported: true,
  },
  listWorkflowRuns: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/runs',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'List workflow runs',
    query: {
      status: {
        kind: 'enum',
        values: ['pending', 'running', 'completed', 'failed', 'cancelled', 'paused'] as const,
        describe: 'Filter by run status.',
      },
      trigger: { kind: 'string', describe: 'Filter by trigger type.' },
      startDate: {
        kind: 'string',
        describe:
          'Only include runs started at or after this UTC ISO 8601 timestamp, e.g. `2026-08-06T00:00:00Z`. A date without a time, or a timestamp carrying a UTC offset instead of `Z`, is rejected, as is year `0000`, which names no storable instant.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Only include runs started at or before this UTC ISO 8601 timestamp, e.g. `2026-08-06T00:00:00Z`. A date without a time, or a timestamp carrying a UTC offset instead of `Z`, is rejected, as is year `0000`, which names no storable instant.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum workflow runs to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      order: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe:
          'Sort direction by run start time. This list is sortable only by run start time, so it takes `order` in place of `sortBy`/`sortOrder`, which it rejects.',
      },
    },
  },
  listWorkflows: {
    method: 'GET',
    path: '/api/v2/workflows',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List workflows',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose workflows should be listed.',
      },
      scope: {
        kind: 'enum',
        values: ['active', 'archived'] as const,
        default: 'active',
        describe:
          'Which lifecycle set to list: `active` (default) for live workflows, `archived` for workflows a `DELETE` archived. The folder filter resolves against active folders only, so pairing it with `archived` returns an empty page when the containing folder was archived too.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Restrict results to workflows in this folder path. Unknown folder paths contribute no matches.',
      },
      deployedOnly: {
        kind: 'boolean',
        describe: 'Return only workflows with an active deployment when true.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum workflows to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      search: {
        kind: 'string',
        describe: 'Case-insensitive substring match against the resource name.',
      },
      sortBy: {
        kind: 'enum',
        values: ['position', 'name', 'createdAt', 'updatedAt', 'runCount'] as const,
        default: 'position',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listWorkflowTriggers: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/triggers',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'List workflow triggers',
  },
  listWorkflowVersions: {
    method: 'GET',
    path: '/api/v2/workflows/[workflowId]/versions',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'List workflow versions',
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum deployment versions to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listWorkspaceForkChildren: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/fork/children',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'List workspace fork children',
    workspaceKeyUnsupported: true,
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt'] as const,
        default: 'createdAt',
        describe: 'Supported stable sort key for this collection.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
    },
  },
  listWorkspaceForkResources: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/fork/resources',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'List workspace fork resources',
    workspaceKeyUnsupported: true,
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      kind: {
        kind: 'enum',
        required: true,
        values: [
          'files',
          'tables',
          'knowledgeBases',
          'customTools',
          'skills',
          'mcpServers',
          'workflowMcpServers',
        ] as const,
        describe: 'Kind of source resource to list for copy selection.',
      },
      sortBy: {
        kind: 'enum',
        values: ['id'] as const,
        default: 'id',
        describe: 'Supported stable sort key for this collection.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc'] as const,
        default: 'asc',
        describe: 'Sort direction.',
      },
    },
  },
  listWorkspaceMembers: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/members',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to retrieve.' },
    responseMode: 'json',
    summary: 'List workspace members',
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum members to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listWorkspaceOperations: {
    method: 'GET',
    path: '/api/v2/workspaces/[workspaceId]/operations',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'List workspace operations',
    query: {
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum items to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      requestId: {
        kind: 'string',
        describe:
          'Find an uncertain mutation by the original client request ID; keep the same filter while paging.',
      },
    },
  },
  listWorkspaces: {
    method: 'GET',
    path: '/api/v2/workspaces',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List workspaces',
    query: {
      sortBy: {
        kind: 'enum',
        values: ['name', 'createdAt', 'updatedAt'] as const,
        default: 'createdAt',
        describe:
          'Field used to sort the result. Do not rely on case-insensitive ordering when sorting by `name`.',
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
      limit: {
        kind: 'integer',
        default: 25,
        maximum: 100,
        describe:
          'Maximum workspaces to return per page. Must be a whole number from 1 to 100. Defaults to 25.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  listWorkspaceSchedules: {
    method: 'GET',
    path: '/api/v2/schedules',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'List workspace schedules',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace whose schedules should be listed.',
      },
      limit: {
        kind: 'integer',
        default: 50,
        maximum: 100,
        describe:
          'Maximum schedules to return per page. Must be a whole number from 1 to 100. Defaults to 50.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
      sortBy: {
        kind: 'enum',
        values: ['createdAt'] as const,
        default: 'createdAt',
        describe:
          "Field used to sort the result. `createdAt` is when the schedule was created for the deployment version that runs it: each deploy creates new schedule rows, so a redeployed workflow's schedules move to the newest end.",
      },
      sortOrder: {
        kind: 'enum',
        values: ['asc', 'desc'] as const,
        default: 'desc',
        describe: 'Sort direction.',
      },
    },
  },
  moveFileItems: {
    method: 'POST',
    path: '/api/v2/files/move',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Move files',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the files.' },
      fileIds: { kind: 'array', required: true, describe: 'File identifiers to update.' },
      targetFolderPath: {
        kind: 'string',
        describe: 'Destination folder path. Omit to move files to the workspace root.',
      },
    },
  },
  moveProjectFileItems: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/move',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'Move Project File Items',
    workspaceKeyUnsupported: true,
    body: {
      fileIds: { kind: 'array', default: [], describe: 'Identifiers of the files to move.' },
      folderIds: {
        kind: 'array',
        default: [],
        describe: 'Identifiers of folders to move with their contents.',
      },
      targetFolderPath: {
        kind: 'string',
        describe:
          'Existing destination folder path within the Project. Omit to move items to the Project root.',
      },
    },
  },
  moveRetiredWorkspaceItems: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/move',
    pathParams: ['organizationId', 'workspaceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      workspaceId: 'Identifier of the retired workspace.',
    },
    responseMode: 'json',
    summary: 'Move retired workspace items',
    workspaceKeyUnsupported: true,
    body: {
      targetWorkspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace to move the items to: an active workspace of the same organization, shared or a member’s own.',
      },
      items: {
        kind: 'array',
        required: true,
        describe:
          'Items to move together. Either all of them move or none does. Include everything a moved item uses that is still in the retired workspace: the files a file displays, the workflows a table’s columns run, and the workflows, tables, knowledge bases and files a workflow names. A workflow’s secrets must exist in the destination. Links in text, files named only by a page’s own script, and identifiers inside code, prompts, variables or older versions are not checked.',
      },
      clearCredentials: {
        kind: 'boolean',
        default: false,
        describe:
          'Move items whose only missing dependencies are accounts connected in the retired workspace, with those references cleared so the destination can connect its own. The response lists what was cleared. Without it, such items are refused. A workflow’s versions older than its live one may still name a cleared account, which Sim refuses to use outside the workspace it belongs to.',
      },
    },
  },
  moveTables: {
    method: 'POST',
    path: '/api/v2/tables/move',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Move tables and folders',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns every selected item.',
      },
      tableIds: { kind: 'array', default: [], describe: 'Tables to move, by identifier.' },
      folderPaths: { kind: 'array', describe: 'Table folders to re-parent, by canonical path.' },
      targetFolderPath: {
        kind: 'string',
        describe: 'Destination folder path. Omit to move the selection to the workspace root.',
      },
    },
  },
  moveWorkflows: {
    method: 'POST',
    path: '/api/v2/workflows/move',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Move workflows',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace holding every workflow in the batch.',
      },
      workflowIds: {
        kind: 'array',
        required: true,
        describe: 'Workflows to move. Duplicates are collapsed.',
      },
      folderPath: {
        kind: 'string',
        required: true,
        describe: 'Destination folder path; `/` moves the workflows to the workspace root.',
      },
    },
  },
  planWorkflowSource: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/source/plan',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Plan workflow source',
    workspaceKeyUnsupported: true,
    query: {
      allowDelete: {
        kind: 'boolean',
        describe:
          'Plan the deletes of blocks and variables the source no longer declares as an apply with `allowDelete` would, listing them in the diff, instead of reporting `E_APPLY_BLOCK_DELETE` or `E_APPLY_VARIABLE_DELETE`.',
      },
    },
    body: {
      files: {
        kind: 'object',
        required: true,
        describe:
          'Relative path → file text: `workflow.ts` plus every function-code file it references (for example `functions/score.js`). At most 2001 files and 4000000 bytes together, for a workflow of at most 2000 blocks.',
      },
      lock: {
        kind: 'object',
        required: true,
        describe:
          'Identity sidecar (`.sim/lock.json`): binds the keys in the source to stored ids.',
      },
      base: {
        kind: 'object',
        required: true,
        describe:
          'Where and when the source was read (`.sim/base.json`). A draft that no longer matches `base.fingerprint` is reported as `E_APPLY_STALE` in `diagnostics`.',
      },
    },
  },
  planWorkspaceSource: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/source/plan',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to read or apply.' },
    responseMode: 'json',
    summary: 'Plan workspace source',
    body: {
      files: {
        kind: 'object',
        required: true,
        describe:
          'Directory path → text for every managed kind: declarations (`tables/leads.ts`) and workflow folders (`workflows/ingest/workflow.ts`, `functions/*`, `.sim/lock.json`, `.sim/base.json`). A workflow folder sent with only its `.sim/base.json` is unchanged.',
      },
      blobs: {
        kind: 'array',
        describe:
          'Binary files by path, with the SHA-256 and size of their bytes. Their bytes must be staged first: `sim workspaces source apply` stages them, or upload them with Stage Workspace Source Blobs (not available over MCP). An apply with any missing is refused with `E_BLOB_MISSING` and writes nothing.',
      },
      base: {
        kind: 'object',
        describe:
          '`.sim/base.json`: per resource, the id and fingerprint the directory was read at. Apply compares it with the server to tell a local edit from a server change.',
      },
      kinds: {
        kind: 'array',
        required: true,
        describe:
          'The kind folders the directory holds, empty ones included. A kind is managed only when listed here or when a file of it is sent.',
      },
      options: { kind: 'object', describe: 'How far the apply may go.' },
    },
  },
  prepareSearchSources: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/sources/prepare',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Prepare Search sources',
    body: {
      connectorType: { kind: 'string', required: true, describe: 'Registered connector type.' },
      accessMode: {
        kind: 'enum',
        values: ['admin', 'members'] as const,
        default: 'admin',
        describe:
          'Source-managed permissions (admin), or individually connected member accounts (members).',
      },
    },
  },
  previewOrganizationAccessRequest: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/access-requests/[requestId]/preview',
    pathParams: ['organizationId', 'requestId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the access requests.',
      requestId: 'Access request identifier.',
    },
    responseMode: 'json',
    summary: 'Preview organization access request',
    workspaceKeyUnsupported: true,
    query: {
      outcome: {
        kind: 'enum',
        values: ['grant', 'policy'] as const,
        describe:
          'Only for a permission request: preview giving the requester a grant (`grant`) or changing the governing group (`policy`). The fingerprint covers the choice, so resolve with the same `outcome`. Defaults to `policy`.',
      },
    },
  },
  previewWorkflowImport: {
    method: 'POST',
    path: '/api/v2/workflows/import/preview',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Preview workflow import',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace in which to import the workflow.',
      },
      workflow: {
        kind: 'unknown',
        required: true,
        describe:
          'Workflow export object, bare workflow state, or JSON string containing either form.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Destination folder path; omit for the workspace root.',
      },
      name: { kind: 'string', describe: 'Override for the imported workflow name.' },
      description: { kind: 'string', describe: 'Override for the imported workflow description.' },
      mappings: {
        kind: 'array',
        describe: 'Mapping entries addressed by resource kind and source identifier.',
      },
      bindings: {
        kind: 'array',
        describe: 'Resolved and unresolved source occurrences with their destination selections.',
      },
      dependentValues: {
        kind: 'array',
        describe:
          'Destination-specific values addressed by the source block ID and field key, before imported IDs are regenerated.',
      },
    },
  },
  previewWorkspaceFork: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/preview',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Preview workspace fork',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'Display name of the workflow or workspace.' },
      copy: {
        kind: 'object',
        describe:
          'Explicit resource selections to copy into the new fork; omitted resource kinds are not copied.',
      },
    },
  },
  previewWorkspacePull: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/pull/preview',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Preview workspace pull',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
      mappings: {
        kind: 'array',
        describe:
          'Proposed mapping entries addressed by resource type and `sourceId`. Preview does not save them; apply commits them with the sync.',
      },
      dependentValues: {
        kind: 'array',
        describe:
          'Destination-specific choices addressed by source workflow ID, source block ID, and field key. Omission keeps saved overrides; an explicit empty array clears them.',
      },
      copyResources: {
        kind: 'object',
        describe: 'Explicit source resources to copy before syncing the workflows.',
      },
      dropReferences: {
        kind: 'array',
        describe:
          'Source-deleted references explicitly acknowledged for removal; live source references cannot be dropped.',
      },
      triggerMappings: {
        kind: 'array',
        describe:
          'Public trigger path choices from preview.triggerSlots, addressed by source workflow and block IDs. Duplicate or unavailable choices are rejected.',
      },
    },
  },
  previewWorkspacePush: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/push/preview',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Preview workspace push',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
      mappings: {
        kind: 'array',
        describe:
          'Proposed mapping entries addressed by resource type and `sourceId`. Preview does not save them; apply commits them with the sync.',
      },
      dependentValues: {
        kind: 'array',
        describe:
          'Destination-specific choices addressed by source workflow ID, source block ID, and field key. Omission keeps saved overrides; an explicit empty array clears them.',
      },
      copyResources: {
        kind: 'object',
        describe: 'Explicit source resources to copy before syncing the workflows.',
      },
      dropReferences: {
        kind: 'array',
        describe:
          'Source-deleted references explicitly acknowledged for removal; live source references cannot be dropped.',
      },
      triggerMappings: {
        kind: 'array',
        describe:
          'Public trigger path choices from preview.triggerSlots, addressed by source workflow and block IDs. Duplicate or unavailable choices are rejected.',
      },
    },
  },
  pullWorkspace: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/pull',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Pull workspace',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
      mappings: {
        kind: 'array',
        describe:
          'Proposed mapping entries addressed by resource type and `sourceId`. Preview does not save them; apply commits them with the sync.',
      },
      dependentValues: {
        kind: 'array',
        describe:
          'Destination-specific choices addressed by source workflow ID, source block ID, and field key. Omission keeps saved overrides; an explicit empty array clears them.',
      },
      copyResources: {
        kind: 'object',
        describe: 'Explicit source resources to copy before syncing the workflows.',
      },
      dropReferences: {
        kind: 'array',
        describe:
          'Source-deleted references explicitly acknowledged for removal; live source references cannot be dropped.',
      },
      triggerMappings: {
        kind: 'array',
        describe:
          'Public trigger path choices from preview.triggerSlots, addressed by source workflow and block IDs. Duplicate or unavailable choices are rejected.',
      },
      requestId: {
        kind: 'string',
        required: true,
        describe:
          'Stable client request ID. Reuse it with identical inputs after an uncertain response; changed inputs return 409. A new ID can apply another operation.',
      },
      previewFingerprint: {
        kind: 'string',
        required: true,
        describe:
          'Fingerprint returned by a preview with the same choices. A changed plan returns 409; preview again. The example hash is illustrative; use the actual preview value.',
      },
      confirm: {
        kind: 'boolean',
        required: true,
        describe:
          'Confirm replacement of mapped target drafts and archival of mapped targets whose sources were deleted or archived.',
      },
    },
  },
  pushWorkspace: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/push',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Push workspace',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
      mappings: {
        kind: 'array',
        describe:
          'Proposed mapping entries addressed by resource type and `sourceId`. Preview does not save them; apply commits them with the sync.',
      },
      dependentValues: {
        kind: 'array',
        describe:
          'Destination-specific choices addressed by source workflow ID, source block ID, and field key. Omission keeps saved overrides; an explicit empty array clears them.',
      },
      copyResources: {
        kind: 'object',
        describe: 'Explicit source resources to copy before syncing the workflows.',
      },
      dropReferences: {
        kind: 'array',
        describe:
          'Source-deleted references explicitly acknowledged for removal; live source references cannot be dropped.',
      },
      triggerMappings: {
        kind: 'array',
        describe:
          'Public trigger path choices from preview.triggerSlots, addressed by source workflow and block IDs. Duplicate or unavailable choices are rejected.',
      },
      requestId: {
        kind: 'string',
        required: true,
        describe:
          'Stable client request ID. Reuse it with identical inputs after an uncertain response; changed inputs return 409. A new ID can apply another operation.',
      },
      previewFingerprint: {
        kind: 'string',
        required: true,
        describe:
          'Fingerprint returned by a preview with the same choices. A changed plan returns 409; preview again. The example hash is illustrative; use the actual preview value.',
      },
      confirm: {
        kind: 'boolean',
        required: true,
        describe:
          'Confirm replacement of mapped target drafts and archival of mapped targets whose sources were deleted or archived.',
      },
    },
  },
  putSourcePermissionImportPart: {
    method: 'PUT',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions/imports/[importId]/parts/[partNumber]',
    pathParams: ['organizationId', 'sourceId', 'importId', 'partNumber'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Search source identifier.',
      importId: 'Permission import identifier.',
      partNumber: 'Zero-based part number across both files; user mapping comes first.',
    },
    responseMode: 'json',
    summary: 'Upload source permission import part',
    body: {
      field: {
        kind: 'enum',
        required: true,
        values: ['userMapping', 'projectPermissions'] as const,
        describe: 'CSV file this part belongs to.',
      },
      content: {
        kind: 'string',
        required: true,
        describe:
          'Complete UTF-8 CSV records, up to 5,000 rows and 1 MiB. Each compact project part requires a project_path,user_ids header. Other headers are optional.',
      },
    },
  },
  queryRows: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/query',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Query rows',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      predicate: {
        kind: 'unknown',
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
      sort: { kind: 'array', describe: 'Ordered table-row sort specification.' },
      limit: {
        kind: 'integer',
        maximum: 1000,
        describe:
          'Maximum rows per page. `0` requests all matches, subject to a 5 MiB row-data ceiling; larger results return `400` with `TABLE_QUERY_RESULT_TOO_LARGE`. Use paged queries or an export for larger results.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor returned by the previous query page. Send it back under the same table reference (its id or its name, as the first page used).',
      },
      includeRunState: {
        kind: 'boolean',
        default: false,
        describe:
          'Include per-workflow-group run outcomes on every row. Off by default. Incompatible with `limit: 0`; caps `limit` at 200. Run state above 2 MiB returns `413`; request fewer rows or omit run state.',
      },
    },
  },
  queryRowsCount: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/query/count',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Count rows',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      predicate: {
        kind: 'unknown',
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
    },
  },
  readFileText: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/text',
    pathParams: ['fileId'] as const,
    pathParamDocs: {
      fileId:
        'File identifier, or the file’s VFS path: `files/<folder>/<name>`, or `uploads/<name>` for a Chat upload.',
    },
    responseMode: 'json',
    summary: 'Read file text',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      maxBytes: {
        kind: 'integer',
        maximum: 26214400,
        describe:
          'Optional ceiling on the source bytes fed to the parser, lowering but never raising the server limit.',
      },
      offset: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe:
          'First line to return, 1-based; 0 also starts at the first line. Absent starts at the first line.',
      },
      limit: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe: 'How many lines to return from `offset`. Absent reads to the end.',
      },
    },
  },
  readFileVersionText: {
    method: 'GET',
    path: '/api/v2/files/[fileId]/versions/[version]/text',
    pathParams: ['fileId', 'version'] as const,
    pathParamDocs: { fileId: 'File identifier.', version: 'Version number.' },
    responseMode: 'json',
    summary: 'Read file version text',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      maxBytes: {
        kind: 'integer',
        maximum: 26214400,
        describe:
          'Optional ceiling on the source bytes fed to the parser, lowering but never raising the server limit.',
      },
      offset: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe:
          'First line to return, 1-based; 0 also starts at the first line. Absent starts at the first line.',
      },
      limit: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe: 'How many lines to return from `offset`. Absent reads to the end.',
      },
    },
  },
  readMeetingTranscript: {
    method: 'GET',
    path: '/api/v2/organizations/[organizationId]/meetings/[meetingId]/transcript',
    pathParams: ['organizationId', 'meetingId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.', meetingId: 'Meeting identifier.' },
    responseMode: 'json',
    summary: 'Read meeting transcript',
    workspaceKeyUnsupported: true,
    query: {
      limit: {
        kind: 'integer',
        default: 100,
        maximum: 500,
        describe:
          'Maximum transcript lines to return per page. Must be a whole number from 1 to 500. Defaults to 100.',
      },
      cursor: {
        kind: 'string',
        describe:
          'Opaque cursor from the previous page. Send it back with the same sort and filters; only `limit` may change. Change anything else and pagination must restart without a cursor.',
      },
    },
  },
  readProjectFileContent: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/[fileId]/content',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'binary',
    summary: 'Read Project File Source',
    workspaceKeyUnsupported: true,
  },
  readProjectFileVersionContent: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/[fileId]/versions/[version]/content',
    pathParams: ['projectId', 'fileId', 'version'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
      version: 'Version number.',
    },
    responseMode: 'binary',
    summary: 'Read Project File Version Content',
    workspaceKeyUnsupported: true,
  },
  redeliverOrganizationWebhook: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]/deliveries/[deliveryId]/redeliver',
    pathParams: ['organizationId', 'webhookId', 'deliveryId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      webhookId: 'Webhook endpoint identifier.',
      deliveryId: 'Delivery identifier.',
    },
    responseMode: 'json',
    summary: 'Redeliver organization webhook',
    workspaceKeyUnsupported: true,
  },
  refreshCustomSearchSourceTools: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools/refresh',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Refresh custom Search source tools',
    workspaceKeyUnsupported: true,
  },
  relocateFileFolder: {
    method: 'PATCH',
    path: '/api/v2/files/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Rename or move folder',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Current folder path.' },
      destinationPath: {
        kind: 'string',
        required: true,
        describe:
          'Where the folder lands, with `mv` semantics. A path naming an existing folder receives the source as a child under its current name; `/` moves it to the workspace root under its current name; any other path becomes the folder’s new full path (a rename, a relocation, or both).',
      },
    },
  },
  relocateKnowledgeFolder: {
    method: 'PATCH',
    path: '/api/v2/knowledge/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Rename or move folder',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Current folder path.' },
      destinationPath: {
        kind: 'string',
        required: true,
        describe:
          'Where the folder lands, with `mv` semantics. A path naming an existing folder receives the source as a child under its current name; `/` moves it to the workspace root under its current name; any other path becomes the folder’s new full path (a rename, a relocation, or both).',
      },
    },
  },
  relocateTableFolder: {
    method: 'PATCH',
    path: '/api/v2/tables/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Rename or move folder',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Current folder path.' },
      destinationPath: {
        kind: 'string',
        required: true,
        describe:
          'Where the folder lands, with `mv` semantics. A path naming an existing folder receives the source as a child under its current name; `/` moves it to the workspace root under its current name; any other path becomes the folder’s new full path (a rename, a relocation, or both).',
      },
    },
  },
  relocateWorkflowFolder: {
    method: 'PATCH',
    path: '/api/v2/workflows/folders',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Rename or move workflow folder',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace containing the folder.' },
      path: { kind: 'string', required: true, describe: 'Current folder path.' },
      destinationPath: {
        kind: 'string',
        required: true,
        describe:
          'Where the folder lands, with `mv` semantics. A path naming an existing folder receives the source as a child under its current name; `/` moves it to the workspace root under its current name; any other path becomes the folder’s new full path (a rename, a relocation, or both).',
      },
    },
  },
  removeAccessGrantMember: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]/members/[userId]',
    pathParams: ['organizationId', 'grantId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      grantId: 'Access grant identifier.',
      userId: 'User identifier of the person on the grant.',
    },
    responseMode: 'json',
    summary: 'Remove access grant member',
    workspaceKeyUnsupported: true,
  },
  removeCredentialMember: {
    method: 'DELETE',
    path: '/api/v2/credentials/[credentialId]/members/[userId]',
    pathParams: ['credentialId', 'userId'] as const,
    pathParamDocs: {
      credentialId: 'Credential whose sharing grants are managed.',
      userId: 'User whose explicit grant will be revoked.',
    },
    responseMode: 'json',
    summary: 'Remove credential member',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace expected to own the credential.',
      },
    },
  },
  removeOrganizationDomain: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/domains/[domainId]',
    pathParams: ['organizationId', 'domainId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
      domainId: 'Domain claim owned by this organization.',
    },
    responseMode: 'json',
    summary: 'Remove organization domain',
    workspaceKeyUnsupported: true,
  },
  removeOrganizationMember: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/members/[userId]',
    pathParams: ['organizationId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      userId: 'User identifier of the organization member.',
    },
    responseMode: 'json',
    summary: 'Remove organization member',
    workspaceKeyUnsupported: true,
  },
  removeWorkspaceMember: {
    method: 'DELETE',
    path: '/api/v2/workspaces/[workspaceId]/members/[userId]',
    pathParams: ['workspaceId', 'userId'] as const,
    pathParamDocs: {
      workspaceId: 'Workspace the member belongs to.',
      userId: 'User identifier of the workspace member, as returned by List workspace members.',
    },
    responseMode: 'json',
    summary: 'Remove workspace member',
    workspaceKeyUnsupported: true,
    body: {
      context: {
        kind: 'object',
        describe:
          'The request this change fulfils, stored with the audit record. Every field is optional.',
      },
    },
  },
  renameFile: {
    method: 'PATCH',
    path: '/api/v2/files/[fileId]',
    pathParams: ['fileId'] as const,
    pathParamDocs: {
      fileId:
        'File identifier, or the VFS path of a live file: `files/<folder>/<name>`. Pass the id when two files in a folder have names that display alike.',
    },
    responseMode: 'json',
    summary: 'Rename file',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      name: { kind: 'string', required: true, describe: 'New file name, including its extension.' },
    },
  },
  renameProjectFile: {
    method: 'PATCH',
    path: '/api/v2/projects/[projectId]/files/[fileId]',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Rename Project File',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', required: true, describe: 'New file name, including its extension.' },
    },
  },
  replaceSearchSourcePermissions: {
    method: 'PUT',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]/permissions',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Identifier of the configured Search source.',
    },
    responseMode: 'json',
    summary: 'Replace Search source permissions',
    workspaceKeyUnsupported: true,
    body: {
      discoveryId: {
        kind: 'string',
        describe: 'Completed permission discovery for this source and revision.',
      },
      expectedRevision: {
        kind: 'integer',
        required: true,
        maximum: 9007199254740991,
        describe: 'Permission revision read before exporting the grants.',
      },
      permissions: {
        kind: 'object',
        required: true,
        describe: 'Complete permission grants in the source provider’s format.',
      },
    },
  },
  replaceWorkflowChatDeployment: {
    method: 'PUT',
    path: '/api/v2/workflows/[workflowId]/deployments/chat',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Create or replace workflow chat deployment',
    workspaceKeyUnsupported: true,
    body: {
      identifier: {
        kind: 'string',
        required: true,
        describe: 'URL slug the deployed chat answers on. Must be free across live deployments.',
      },
      title: { kind: 'string', required: true, describe: 'Title shown to visitors.' },
      description: {
        kind: 'string',
        describe: 'Description shown to visitors. Omitted clears it.',
      },
      customizations: {
        kind: 'object',
        describe:
          'Presentation overrides. Omitted `primaryColor` and `welcomeMessage` use platform defaults; an omitted or empty `imageUrl` keeps the existing avatar. An empty `welcomeMessage` keeps the existing message.',
      },
      authType: {
        kind: 'enum',
        values: ['public', 'password', 'email', 'sso'] as const,
        default: 'public',
        describe:
          'How visitors are gated. `public` leaves the chat open to anyone holding the URL.',
      },
      password: {
        kind: 'string',
        describe:
          'Write-only password of 15 to 1024 characters, not only whitespace. Required whenever `authType` is `password`, and rejected otherwise. Never readable back. Taken literally, except that a request from the Sim agent resolves a whole-value `{{ENV_VAR}}` reference to that variable before the rules apply.',
      },
      allowedEmails: {
        kind: 'array',
        describe:
          'Email addresses or domains allowed under `email` and `sso` gating. At least one is required for those modes.',
      },
      outputConfigs: {
        kind: 'array',
        describe: 'Block outputs to surface to visitors. Omitted surfaces none.',
      },
      includeThinking: {
        kind: 'boolean',
        default: false,
        describe: 'Allow visitors to receive provider thinking events.',
      },
      includeToolCalls: {
        kind: 'boolean',
        default: false,
        describe: 'Allow visitors to receive tool lifecycle events.',
      },
    },
  },
  replaceWorkflowState: {
    method: 'PUT',
    path: '/api/v2/workflows/[workflowId]/state',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Replace workflow state',
    workspaceKeyUnsupported: true,
    query: {
      dry: {
        kind: 'boolean',
        describe:
          'Validate and lint without writing, auditing, or notifying collaborators. Returns the same validation, preparation warnings, lint findings, and ID-ownership conflicts (`409`) as a committed write. `needsRedeployment` describes the pre-write state. For semantic operations, `mintedBlockIds` is empty; `previewBlockIds` contains provisional IDs with a warning, since committing mints new IDs.',
      },
    },
    body: {
      blocks: { kind: 'object', required: true, describe: 'Blocks keyed by block id.' },
      edges: { kind: 'array', required: true, describe: 'Directed connections between blocks.' },
      loops: {
        kind: 'object',
        describe: 'Ignored on write: loop containers are recomputed from `blocks`.',
      },
      parallels: {
        kind: 'object',
        describe: 'Ignored on write: parallel containers are recomputed from `blocks`.',
      },
      variables: {
        kind: 'object',
        describe: 'Replacement variable set. Omit to leave the stored variables untouched.',
      },
    },
  },
  resendOrganizationInvitation: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]/resend',
    pathParams: ['organizationId', 'invitationId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      invitationId: 'Invitation identifier.',
    },
    responseMode: 'json',
    summary: 'Resend organization invitation',
    workspaceKeyUnsupported: true,
  },
  resolveOrganizationAccessRequest: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/access-requests/[requestId]/resolve',
    pathParams: ['organizationId', 'requestId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the access requests.',
      requestId: 'Access request identifier.',
    },
    responseMode: 'json',
    summary: 'Resolve organization access request',
    workspaceKeyUnsupported: true,
    body: {
      action: {
        kind: 'enum',
        required: true,
        values: ['apply', 'decline'] as const,
        describe:
          'apply: Apply the reviewed change to the governing group, member credit cap, workspace membership, or workspace credit budget. decline: Decline the request without changing permissions, credit limits, or budgets.',
      },
      expectedFingerprint: {
        kind: 'string',
        describe:
          'Fingerprint from Preview Organization Access Request. Review its changes and impact before applying; a stale preview returns a conflict. Available when action is apply. Required when action is apply.',
      },
      newLimitCredits: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe:
          'Required only for a usage-limit request: a whole-number credit cap greater than the current cap. Omit for other requests. Available when action is apply.',
      },
      permission: {
        kind: 'enum',
        values: ['admin', 'write', 'read'] as const,
        describe:
          'Only for a workspace membership request: the workspace permission to grant, at most the one requested and above any the requester holds. Omit to grant the requested permission. Available when action is apply.',
      },
      newWorkspaceLimitCredits: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe:
          'Required only for a workspace credit budget request: the new monthly budget in whole credits, greater than the current budget. Omit for other requests. Available when action is apply.',
      },
      outcome: {
        kind: 'enum',
        values: ['grant', 'policy'] as const,
        describe:
          'Only for a permission request, and the same outcome the preview was taken with. `grant` gives only the requester the item and each prerequisite it needs, such as a model’s provider or a tool’s integration, through an access grant and changes no group; `policy` changes the governing group for everyone it governs. Defaults to `policy`. Available when action is apply.',
      },
      endsAt: {
        kind: 'string',
        describe:
          'For a `grant` outcome: when the requester’s access through the grant ends, in the future. Omit for access that does not end. Available when action is apply.',
      },
      reason: {
        kind: 'string',
        describe:
          'Required explanation for declining this request. Available when action is decline. Required when action is decline.',
      },
    },
    bodyDiscriminator: {
      field: 'action',
      variants: {
        apply: {
          action: {
            kind: 'string',
            required: true,
            describe:
              'Apply the reviewed change to the governing group, member credit cap, workspace membership, or workspace credit budget.',
          },
          expectedFingerprint: {
            kind: 'string',
            required: true,
            describe:
              'Fingerprint from Preview Organization Access Request. Review its changes and impact before applying; a stale preview returns a conflict.',
          },
          newLimitCredits: {
            kind: 'integer',
            maximum: 9007199254740991,
            describe:
              'Required only for a usage-limit request: a whole-number credit cap greater than the current cap. Omit for other requests.',
          },
          permission: {
            kind: 'enum',
            values: ['admin', 'write', 'read'] as const,
            describe:
              'Only for a workspace membership request: the workspace permission to grant, at most the one requested and above any the requester holds. Omit to grant the requested permission.',
          },
          newWorkspaceLimitCredits: {
            kind: 'integer',
            maximum: 9007199254740991,
            describe:
              'Required only for a workspace credit budget request: the new monthly budget in whole credits, greater than the current budget. Omit for other requests.',
          },
          outcome: {
            kind: 'enum',
            values: ['grant', 'policy'] as const,
            describe:
              'Only for a permission request, and the same outcome the preview was taken with. `grant` gives only the requester the item and each prerequisite it needs, such as a model’s provider or a tool’s integration, through an access grant and changes no group; `policy` changes the governing group for everyone it governs. Defaults to `policy`.',
          },
          endsAt: {
            kind: 'string',
            describe:
              'For a `grant` outcome: when the requester’s access through the grant ends, in the future. Omit for access that does not end.',
          },
        },
        decline: {
          action: {
            kind: 'string',
            required: true,
            describe:
              'Decline the request without changing permissions, credit limits, or budgets.',
          },
          reason: {
            kind: 'string',
            required: true,
            describe: 'Required explanation for declining this request.',
          },
        },
      },
    },
  },
  restoreFile: {
    method: 'POST',
    path: '/api/v2/files/[fileId]/restore',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'Restore file',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the archived file.',
      },
    },
  },
  restoreFileFolder: {
    method: 'POST',
    path: '/api/v2/files/folders/restore',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Restore folder',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the archived folder.',
      },
      path: {
        kind: 'string',
        required: true,
        describe:
          'Path of the archived folder to restore, as reported by an archived-scope folder list.',
      },
    },
  },
  restoreKnowledgeBase: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/restore',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Restore knowledge base',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  restoreKnowledgeConnector: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/restore',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'Restore knowledge connector',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  restoreProjectFile: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/[fileId]/restore',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Restore Project File',
    workspaceKeyUnsupported: true,
    body: {},
  },
  restoreProjectFileFolder: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/folders/[folderId]/restore',
    pathParams: ['projectId', 'folderId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      folderId: 'Folder identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Restore Project file folder',
    workspaceKeyUnsupported: true,
    body: {},
  },
  restoreTable: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/restore',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique identifier of the archived table. A restore takes the id alone: archived tables need not have unique names.',
    },
    responseMode: 'json',
    summary: 'Restore table',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
    },
  },
  restoreTableFolder: {
    method: 'POST',
    path: '/api/v2/tables/folders/restore',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Restore folder',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the archived folder.',
      },
      path: {
        kind: 'string',
        required: true,
        describe: 'Path the folder held when a folder delete archived it.',
      },
    },
  },
  restoreWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/restore',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Restore workflow',
  },
  resumeWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/runs/[runId]/resume',
    pathParams: ['workflowId', 'runId'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      runId: 'Unique workflow run identifier.',
    },
    responseMode: 'json',
    summary: 'Resume workflow run',
    body: {
      contextId: {
        kind: 'string',
        required: true,
        describe: 'Human-in-the-loop pause-context identifier.',
      },
      input: { kind: 'unknown', describe: 'Input supplied to the paused workflow block.' },
    },
  },
  revertFileVersion: {
    method: 'POST',
    path: '/api/v2/files/[fileId]/versions/[version]/revert',
    pathParams: ['fileId', 'version'] as const,
    pathParamDocs: { fileId: 'File identifier.', version: 'Version number.' },
    responseMode: 'json',
    summary: 'Revert file version',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      expectedCurrentVersion: {
        kind: 'integer',
        maximum: 2147483647,
        describe:
          'Revert only while this is still the current version; otherwise the request fails with `409`. Omit to revert whatever is current. Collaborative edits and repeated workflow writes that fold into the current version keep its number, so prefer `expectedRevision` to guard content.',
      },
      expectedRevision: {
        kind: 'string',
        describe:
          'Revert only while the file still holds the content this revision names, as returned by Get file metadata or an earlier write; otherwise the request fails with `409`. Unlike a version number, it also catches edits that folded into the current version.',
      },
    },
  },
  revertProjectFileVersion: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/[fileId]/versions/[version]/revert',
    pathParams: ['projectId', 'fileId', 'version'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
      version: 'Version number.',
    },
    responseMode: 'json',
    summary: 'Revert Project File Version',
    workspaceKeyUnsupported: true,
    body: {
      expectedCurrentVersion: {
        kind: 'integer',
        maximum: 2147483647,
        describe:
          'Revert only while this is still the current version; otherwise the request fails with `409`. Omit to revert whatever is current. Collaborative edits and repeated workflow writes that fold into the current version keep its number, so prefer `expectedRevision` to guard content.',
      },
      expectedRevision: {
        kind: 'string',
        describe:
          'Revert only while the file still holds the content this revision names, as returned by Get file metadata or an earlier write; otherwise the request fails with `409`. Unlike a version number, it also catches edits that folded into the current version.',
      },
    },
  },
  revertWorkflowVersion: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/versions/[version]/revert',
    pathParams: ['workflowId', 'version'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      version: 'Numeric deployment version, or `active` for the currently live version.',
    },
    responseMode: 'json',
    summary: 'Revert workflow to version',
    workspaceKeyUnsupported: true,
  },
  revokeOrganizationInvitation: {
    method: 'DELETE',
    path: '/api/v2/organizations/[organizationId]/invitations/[invitationId]',
    pathParams: ['organizationId', 'invitationId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      invitationId: 'Invitation identifier.',
    },
    responseMode: 'json',
    summary: 'Revoke organization invitation',
    workspaceKeyUnsupported: true,
  },
  revokeSkillEditor: {
    method: 'DELETE',
    path: '/api/v2/skills/[skillId]/editors',
    pathParams: ['skillId'] as const,
    pathParamDocs: {
      skillId:
        'Unique skill identifier. A built-in skill is `builtin-` followed by its name, for example `builtin-research`.',
    },
    responseMode: 'json',
    summary: 'Revoke skill editor',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
      email: {
        kind: 'string',
        required: true,
        describe: 'Email address of a current workspace member.',
      },
    },
  },
  rollbackWorkflow: {
    method: 'POST',
    path: '/api/v2/workflows/[workflowId]/rollback',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Rollback workflow',
    workspaceKeyUnsupported: true,
    body: {
      version: {
        kind: 'integer',
        maximum: 2147483647,
        describe: 'Deployment version to reactivate. Omit to select the previous active version.',
      },
    },
  },
  rollbackWorkspaceFork: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/rollback',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Rollback workspace fork',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
    },
  },
  rotateOrganizationWebhookSecret: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]/rotate-secret',
    pathParams: ['organizationId', 'webhookId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      webhookId: 'Webhook endpoint identifier.',
    },
    responseMode: 'json',
    summary: 'Rotate organization webhook secret',
    workspaceKeyUnsupported: true,
    body: {
      expirePreviousNow: {
        kind: 'boolean',
        describe:
          'Stop signing with the current secret immediately. By default it keeps signing alongside the new one for 24 hours.',
      },
    },
  },
  runRowEnrichment: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/rows/[rowId]/enrichment/[groupId]',
    pathParams: ['tableId', 'rowId', 'groupId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      rowId: 'Unique table row identifier.',
      groupId: 'Workflow or enrichment group to run.',
    },
    responseMode: 'json',
    summary: 'Run enrichment for one row',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
    },
  },
  saveCustomSearchSourceSetup: {
    method: 'PUT',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Save custom Search source setup',
    workspaceKeyUnsupported: true,
    body: {
      setup: { kind: 'object', required: true, describe: 'Complete replacement setup.' },
      queries: {
        kind: 'array',
        required: true,
        describe:
          'Words the admin would type that match records their own account can open. Together they should find something for every record type.',
      },
      expectedRevision: {
        kind: 'integer',
        required: true,
        maximum: 9007199254740991,
        describe: 'Revision the setup was read at. A newer one returns 409.',
      },
    },
  },
  saveSsoProvider: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/sso/providers',
    pathParams: ['organizationId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
    },
    responseMode: 'json',
    summary: 'Save SSO provider',
    workspaceKeyUnsupported: true,
    body: {
      providerType: {
        kind: 'enum',
        required: true,
        values: ['oidc', 'saml'] as const,
        describe:
          'oidc: Configure an OpenID Connect identity provider. saml: Configure a SAML identity provider.',
      },
      providerId: {
        kind: 'string',
        required: true,
        describe:
          'Globally unique provider ID; saving an existing provider replaces its supplied configuration.',
      },
      issuer: { kind: 'string', required: true, describe: 'Identity provider issuer URL.' },
      domain: {
        kind: 'string',
        required: true,
        describe: 'Email domain already verified by this organization.',
      },
      jitProvisioningEnabled: {
        kind: 'boolean',
        default: true,
        describe:
          'Allow SSO sign-in to provision organization membership, subject to eligibility and available seats.',
      },
      jitSeatClass: {
        kind: 'enum',
        values: ['platform', 'search'] as const,
        describe:
          'What a member added by SSO sign-in joins with. `platform` uses a seat. `search` uses none and covers searching, the Search Assistant, the people directory and Sim Links only. Omit to keep the current value, which starts as `platform`.',
      },
      mapping: {
        kind: 'object',
        default: { id: 'sub', email: 'email', name: 'name', image: 'picture' },
        describe: 'Identity-provider claims mapped to user fields.',
      },
      clientId: {
        kind: 'string',
        describe:
          'Identity provider client identifier. Available when providerType is oidc. Required when providerType is oidc.',
      },
      clientSecret: {
        kind: 'string',
        describe:
          'Write-only client secret; the redacted marker from Get SSO Provider preserves an existing secret. Available when providerType is oidc. Required when providerType is oidc.',
      },
      scopes: {
        kind: 'array',
        default: ['openid', 'profile', 'email'],
        describe: 'OIDC scopes; offline_access is omitted. Available when providerType is oidc.',
      },
      pkce: {
        kind: 'boolean',
        default: true,
        describe: 'Use PKCE for the authorization flow. Available when providerType is oidc.',
      },
      authorizationEndpoint: {
        kind: 'string',
        describe:
          'Optional authorization endpoint; otherwise resolved through issuer discovery. Available when providerType is oidc.',
      },
      tokenEndpoint: {
        kind: 'string',
        describe:
          'Optional token endpoint; otherwise resolved through issuer discovery. Available when providerType is oidc.',
      },
      userInfoEndpoint: {
        kind: 'string',
        describe: 'Optional UserInfo endpoint. Available when providerType is oidc.',
      },
      skipUserInfoEndpoint: {
        kind: 'boolean',
        default: false,
        describe:
          'Read identity claims from the ID token instead of calling UserInfo. Available when providerType is oidc.',
      },
      jwksEndpoint: {
        kind: 'string',
        describe:
          'Optional signing-key endpoint; otherwise resolved through issuer discovery. Available when providerType is oidc.',
      },
      entryPoint: {
        kind: 'string',
        describe:
          'Identity provider SAML sign-in endpoint. Available when providerType is saml. Required when providerType is saml.',
      },
      cert: {
        kind: 'string',
        describe:
          'Identity provider signing certificate. Available when providerType is saml. Required when providerType is saml.',
      },
      callbackUrl: {
        kind: 'string',
        describe:
          'SAML callback URL; defaults to this provider’s Sim callback. Available when providerType is saml.',
      },
      audience: {
        kind: 'string',
        describe:
          'SAML audience; omission preserves the saved value. Available when providerType is saml.',
      },
      wantAssertionsSigned: {
        kind: 'boolean',
        describe:
          'Require signed assertions; omission preserves the saved value. Available when providerType is saml.',
      },
      signatureAlgorithm: {
        kind: 'string',
        describe:
          'Signature algorithm accepted by the SAML configuration validator; omission preserves the saved value. Available when providerType is saml.',
      },
      digestAlgorithm: {
        kind: 'string',
        describe:
          'Digest algorithm accepted by the SAML configuration validator; omission preserves the saved value. Available when providerType is saml.',
      },
      identifierFormat: {
        kind: 'string',
        describe:
          'SAML NameID format; omission clears the saved value. Available when providerType is saml.',
      },
      idpMetadata: {
        kind: 'string',
        describe:
          'Identity provider metadata XML; omission clears the saved document. Available when providerType is saml.',
      },
    },
    bodyDiscriminator: {
      field: 'providerType',
      variants: {
        oidc: {
          providerType: {
            kind: 'string',
            required: true,
            describe: 'Configure an OpenID Connect identity provider.',
          },
          providerId: {
            kind: 'string',
            required: true,
            describe:
              'Globally unique provider ID; saving an existing provider replaces its supplied configuration.',
          },
          issuer: { kind: 'string', required: true, describe: 'Identity provider issuer URL.' },
          domain: {
            kind: 'string',
            required: true,
            describe: 'Email domain already verified by this organization.',
          },
          jitProvisioningEnabled: {
            kind: 'boolean',
            default: true,
            describe:
              'Allow SSO sign-in to provision organization membership, subject to eligibility and available seats.',
          },
          jitSeatClass: {
            kind: 'enum',
            values: ['platform', 'search'] as const,
            describe:
              'What a member added by SSO sign-in joins with. `platform` uses a seat. `search` uses none and covers searching, the Search Assistant, the people directory and Sim Links only. Omit to keep the current value, which starts as `platform`.',
          },
          mapping: {
            kind: 'object',
            default: { id: 'sub', email: 'email', name: 'name', image: 'picture' },
            describe: 'Identity-provider claims mapped to user fields.',
          },
          clientId: {
            kind: 'string',
            required: true,
            describe: 'Identity provider client identifier.',
          },
          clientSecret: {
            kind: 'string',
            required: true,
            describe:
              'Write-only client secret; the redacted marker from Get SSO Provider preserves an existing secret.',
          },
          scopes: {
            kind: 'array',
            default: ['openid', 'profile', 'email'],
            describe: 'OIDC scopes; offline_access is omitted.',
          },
          pkce: {
            kind: 'boolean',
            default: true,
            describe: 'Use PKCE for the authorization flow.',
          },
          authorizationEndpoint: {
            kind: 'string',
            describe:
              'Optional authorization endpoint; otherwise resolved through issuer discovery.',
          },
          tokenEndpoint: {
            kind: 'string',
            describe: 'Optional token endpoint; otherwise resolved through issuer discovery.',
          },
          userInfoEndpoint: { kind: 'string', describe: 'Optional UserInfo endpoint.' },
          skipUserInfoEndpoint: {
            kind: 'boolean',
            default: false,
            describe: 'Read identity claims from the ID token instead of calling UserInfo.',
          },
          jwksEndpoint: {
            kind: 'string',
            describe: 'Optional signing-key endpoint; otherwise resolved through issuer discovery.',
          },
        },
        saml: {
          providerType: {
            kind: 'string',
            required: true,
            describe: 'Configure a SAML identity provider.',
          },
          providerId: {
            kind: 'string',
            required: true,
            describe:
              'Globally unique provider ID; saving an existing provider replaces its supplied configuration.',
          },
          issuer: { kind: 'string', required: true, describe: 'Identity provider issuer URL.' },
          domain: {
            kind: 'string',
            required: true,
            describe: 'Email domain already verified by this organization.',
          },
          jitProvisioningEnabled: {
            kind: 'boolean',
            default: true,
            describe:
              'Allow SSO sign-in to provision organization membership, subject to eligibility and available seats.',
          },
          jitSeatClass: {
            kind: 'enum',
            values: ['platform', 'search'] as const,
            describe:
              'What a member added by SSO sign-in joins with. `platform` uses a seat. `search` uses none and covers searching, the Search Assistant, the people directory and Sim Links only. Omit to keep the current value, which starts as `platform`.',
          },
          mapping: {
            kind: 'object',
            default: { id: 'sub', email: 'email', name: 'name', image: 'picture' },
            describe: 'Identity-provider claims mapped to user fields.',
          },
          entryPoint: {
            kind: 'string',
            required: true,
            describe: 'Identity provider SAML sign-in endpoint.',
          },
          cert: {
            kind: 'string',
            required: true,
            describe: 'Identity provider signing certificate.',
          },
          callbackUrl: {
            kind: 'string',
            describe: 'SAML callback URL; defaults to this provider’s Sim callback.',
          },
          audience: {
            kind: 'string',
            describe: 'SAML audience; omission preserves the saved value.',
          },
          wantAssertionsSigned: {
            kind: 'boolean',
            describe: 'Require signed assertions; omission preserves the saved value.',
          },
          signatureAlgorithm: {
            kind: 'string',
            describe:
              'Signature algorithm accepted by the SAML configuration validator; omission preserves the saved value.',
          },
          digestAlgorithm: {
            kind: 'string',
            describe:
              'Digest algorithm accepted by the SAML configuration validator; omission preserves the saved value.',
          },
          identifierFormat: {
            kind: 'string',
            describe: 'SAML NameID format; omission clears the saved value.',
          },
          idpMetadata: {
            kind: 'string',
            describe: 'Identity provider metadata XML; omission clears the saved document.',
          },
        },
      },
    },
  },
  searchFileContent: {
    method: 'GET',
    path: '/api/v2/files/search',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Search file content',
    query: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace to search.' },
      query: {
        kind: 'string',
        required: true,
        describe: 'Regular expression, or exact text when `mode` is `exact`.',
      },
      mode: {
        kind: 'enum',
        values: ['exact', 'regex'] as const,
        default: 'regex',
        describe: 'How `query` is read.',
      },
      maxResults: {
        kind: 'integer',
        default: 50,
        maximum: 200,
        describe: 'Maximum matching lines to return.',
      },
      folderPaths: {
        kind: 'string',
        describe:
          'Folders the search is confined to, comma-separated. Absent searches the whole workspace. The scope also narrows `indexStatus`, so `complete` describes the folders searched rather than the workspace.',
      },
      includeSubfolders: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        describe:
          'Whether the scope descends into nested folders. Absent means yes. The listed spellings are the whole accepted vocabulary and are case-sensitive; any other value is rejected.',
      },
    },
  },
  searchKnowledge: {
    method: 'POST',
    path: '/api/v2/knowledge/search',
    pathParams: [] as const,
    responseMode: 'json',
    summary: 'Search knowledge',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge bases.',
      },
      knowledgeBaseIds: {
        kind: 'unknown',
        required: true,
        describe:
          'One knowledge base ID or an array of up to 20 IDs. Query searches require the same embedding model and dimensions across all selected bases; search incompatible bases separately. Tag-only searches do not require this.',
      },
      query: {
        kind: 'string',
        describe:
          "Natural-language query; required when tag filters are omitted. At most 32768 characters — longer text exceeds the embedding model's per-input token ceiling and would be truncated before the billed search ran.",
      },
      topK: {
        kind: 'number',
        default: 10,
        maximum: 100,
        describe:
          'Maximum number of search results to return. Must be a whole number between 1 and 100.',
      },
      tagFilters: {
        kind: 'array',
        describe:
          'Up to 10 filters combined with AND; repeating a tag narrows results. To express OR, run separate searches. Every tag must exist with the same slot and field type in each selected knowledge base or the request is rejected. List valid names with the knowledge-base tag-list operation.',
      },
      searchMode: {
        kind: 'enum',
        describe:
          'Retrieval strategy: `vector` uses semantic search; `hybrid` also runs full-text search. Omit to use the workspace policy.',
      },
      rerankerEnabled: {
        kind: 'boolean',
        describe:
          'Reorder retrieved chunks with a reranking model before truncating to `topK`. Ignored for tag-only searches. A completed reranking call adds a search unit. If reranking is unavailable, results keep their retrieval order; check `rerankerStatus`.',
      },
      rerankerModel: {
        kind: 'enum',
        values: ['rerank-v4.0-pro', 'rerank-v4.0-fast', 'rerank-v3.5'] as const,
        default: 'rerank-v4.0-fast',
        describe:
          'Reranking model to use when `rerankerEnabled` is true. Defaults to `rerank-v4.0-fast`.',
      },
      rerankerInputCount: {
        kind: 'integer',
        maximum: 100,
        describe:
          'How many candidate chunks to retrieve before reranking. Defaults to four times `topK`, capped at 100. A larger pool costs more retrieval work but gives the reranker more to choose from.',
      },
    },
  },
  searchOrganization: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization whose sources to search.' },
    responseMode: 'json',
    summary: 'Search organization',
    body: {
      startDate: {
        kind: 'string',
        describe:
          'Live search: inclusive lower date bound. For a specific day or bounded date range, always supply endDate too, including exact-title lookups; startDate alone means an open-ended "since" search. Calendar, Google Meet, Zoom, Fireflies and Granola use event or meeting start; Gmail/Slack use message time; other sources use modification time. Include the user’s timezone offset.',
      },
      endDate: {
        kind: 'string',
        describe:
          'Live search: exclusive upper date bound. Include this with startDate whenever the request names a specific day or bounded range, even if the title uniquely identifies a result. For whole days, startDate is local midnight on the first included day and endDate is local midnight after the final included day. Preserve the timezone offset at each boundary.',
      },
      sortBy: {
        kind: 'enum',
        values: ['relevance', 'newest', 'oldest'] as const,
        describe:
          'Live search ordering by relevance or the provider date used by startDate/endDate. Date sorting covers retrieved results; inspect partial coverage before claiming latest or earliest overall. Without search terms or dates, newest or oldest lists items up to now.',
      },
      source: {
        kind: 'string',
        describe: 'Connector type or upload source; narrows the selected search scope.',
      },
      modifiedAfter: {
        kind: 'string',
        describe: 'ISO datetime; restricts results to documents modified after this time.',
      },
      modifiedBefore: {
        kind: 'string',
        describe: 'ISO datetime; restricts results to documents modified before this time.',
      },
      documentIds: {
        kind: 'array',
        describe:
          'Document IDs returned by search or selected by the user; narrows retrieval to these documents.',
      },
      nativeQueries: {
        kind: 'array',
        describe:
          'Queries in a source’s own language, run instead of `query`. Up to four per connected account. `live.guidance` in a response describes each source’s syntax.',
      },
      query: {
        kind: 'string',
        default: '',
        describe:
          'Search terms, without dates already supplied as filters. May be empty for a live listing with a date bound or sortBy newest or oldest where supported, or use an explicit native browse mode. Notion date-only search depends on plan capabilities.',
      },
      involving: {
        kind: 'string',
        describe:
          'Only items this person acted on: "me" (you) or a colleague\'s email address, never a name. Each source applies its own meaning (sent, authored, owns, assigned, attended; your own mail means mail you sent) and skips sources that cannot filter by person. Use it for what someone did or is assigned, not for your exchanges with others, which it would cut to one side; with an empty query and a date range it lists that person\'s activity.',
      },
      topK: {
        kind: 'integer',
        maximum: 50,
        describe:
          'Maximum matching passage previews: 30 by default for a query across every source, otherwise 20. Retrieval ranking is independent of preview length.',
      },
    },
  },
  searchProjectFileContent: {
    method: 'GET',
    path: '/api/v2/projects/[projectId]/files/search',
    pathParams: ['projectId'] as const,
    pathParamDocs: { projectId: 'Project identifier.' },
    responseMode: 'json',
    summary: 'Search Project File Content',
    workspaceKeyUnsupported: true,
    query: {
      query: {
        kind: 'string',
        required: true,
        describe: 'Regular expression, or exact text when `mode` is `exact`.',
      },
      mode: {
        kind: 'enum',
        values: ['exact', 'regex'] as const,
        default: 'regex',
        describe: 'How `query` is read.',
      },
      maxResults: {
        kind: 'integer',
        default: 50,
        maximum: 200,
        describe: 'Maximum matching lines to return.',
      },
      folderPaths: {
        kind: 'string',
        describe:
          'Comma-separated folder paths within the Project. Omit to search the entire Project; index coverage applies to the selected folders.',
      },
      includeSubfolders: {
        kind: 'enum',
        values: [
          'true',
          '1',
          'yes',
          'on',
          'y',
          'enabled',
          'false',
          '0',
          'no',
          'off',
          'n',
          'disabled',
        ] as const,
        describe:
          'Whether the scope descends into nested folders. Absent means yes. The listed spellings are the whole accepted vocabulary and are case-sensitive; any other value is rejected.',
      },
    },
  },
  searchTableRows: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/rows/search',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Search rows',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      q: { kind: 'string', required: true, describe: 'Case-insensitive cell substring to find.' },
      predicate: {
        kind: 'unknown',
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
      sort: { kind: 'array', describe: 'Ordered table-row sort specification.' },
    },
  },
  setOrganizationWorkspaceBudget: {
    method: 'PUT',
    path: '/api/v2/organizations/[organizationId]/workspaces/[workspaceId]/usage-limit',
    pathParams: ['organizationId', 'workspaceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      workspaceId: 'Workspace of this organization. Use List Organization Workspaces to find it.',
    },
    responseMode: 'json',
    summary: 'Set workspace credit budget',
    workspaceKeyUnsupported: true,
    body: {
      creditLimit: {
        kind: 'integer',
        required: true,
        maximum: 9007199254740991,
        describe:
          'Monthly credit budget in whole credits; 0 prevents further credit-consuming usage in the workspace.',
      },
    },
  },
  setPrimarySsoProvider: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/sso/providers/[providerId]/primary',
    pathParams: ['organizationId', 'providerId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
      providerId: 'Identity provider identifier.',
    },
    responseMode: 'json',
    summary: 'Set primary SSO provider',
    workspaceKeyUnsupported: true,
  },
  setSecret: {
    method: 'PUT',
    path: '/api/v2/secrets/[name]',
    pathParams: ['name'] as const,
    pathParamDocs: { name: 'Secret to create or replace.' },
    responseMode: 'json',
    summary: 'Set secret',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe:
          'Workspace the request is authorized against. A workspace secret is written to it; a personal secret is written to the caller and is available in all of their workspaces.',
      },
      scope: {
        kind: 'enum',
        required: true,
        values: ['workspace', 'personal'] as const,
        describe:
          'Whether the secret belongs to the workspace or to the caller. A personal secret belongs to the caller across every workspace, not to one workspace.',
      },
      value: {
        kind: 'string',
        describe:
          'Secret value, omitted from the Set secret response. For an existing workspace secret, omit it to change only `description` or `unredacted`. Personal secrets always require a value and accept no writable metadata.',
      },
      description: {
        kind: 'string',
        describe:
          'What the secret is for, shown to teammates. Workspace scope only — sending it for a personal secret is rejected. Omit it to leave an existing description untouched; send null or an empty string to clear one.',
      },
      unredacted: {
        kind: 'boolean',
        describe:
          'Opt the workspace secret out of redaction: its value then appears in plaintext in run logs, model-visible content, and files, including publicly shared log links. Workspace scope only — sending it for a personal secret is rejected. Omit it to leave the current setting untouched.',
      },
    },
  },
  setWorkspaceMember: {
    method: 'PUT',
    path: '/api/v2/workspaces/[workspaceId]/members/[userId]',
    pathParams: ['workspaceId', 'userId'] as const,
    pathParamDocs: {
      workspaceId: 'Workspace to grant access to.',
      userId:
        "User identifier of a member of the workspace's organization, as returned by List organization members.",
    },
    responseMode: 'json',
    summary: 'Set workspace member',
    workspaceKeyUnsupported: true,
    body: {
      role: {
        kind: 'enum',
        required: true,
        values: ['admin', 'write', 'read'] as const,
        describe:
          'Workspace role to grant. The workspace owner and the workspace billing account keep Admin.',
      },
      context: {
        kind: 'object',
        describe:
          'The request this change fulfils, stored with the audit record. Every field is optional.',
      },
    },
  },
  stageWorkspaceSourceBlobs: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/source/blobs',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to read or apply.' },
    responseMode: 'json',
    summary: 'Stage workspace source blobs',
  },
  startSearchSourceDiscovery: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/sources/discoveries',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Start Search source discovery',
    body: {
      sourceId: { kind: 'string', describe: 'Existing source ID. Omit only for new group setup.' },
      expectedRevision: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe: 'Current permission revision obtained before generating this snapshot.',
      },
      importId: {
        kind: 'string',
        describe: 'Set only after uploading all parts, to discover again for import completion.',
      },
      setup: {
        kind: 'object',
        describe:
          'Supply only for a new or edited group connection. Omit for a permission refresh.',
      },
    },
  },
  syncKnowledgeConnector: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/sync',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'Sync knowledge connector',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      rehydrate: {
        kind: 'boolean',
        default: false,
        describe: 'Re-fetch and re-index every existing connector document.',
      },
    },
  },
  tableExportDownload: {
    method: 'GET',
    path: '/api/v2/tables/[tableId]/exports/[exportId]/download',
    pathParams: ['tableId', 'exportId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      exportId: 'Unique table-export identifier.',
    },
    responseMode: 'json',
    summary: 'Download table export',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the transfer resource.',
      },
    },
  },
  tryCustomSearchSourceSetup: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/setup/try',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Try custom Search source setup',
    workspaceKeyUnsupported: true,
    body: {
      setup: {
        kind: 'object',
        describe: 'Setup to try without saving it. Omit to try the saved one.',
      },
      queries: {
        kind: 'array',
        required: true,
        describe:
          'Words the admin would type that match records their own account can open. Together they should find something for every record type.',
      },
    },
  },
  undeployWorkflow: {
    method: 'DELETE',
    path: '/api/v2/workflows/[workflowId]/deploy',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Undeploy workflow',
    workspaceKeyUnsupported: true,
  },
  undeployWorkflowMcpTool: {
    method: 'DELETE',
    path: '/api/v2/workflow-mcp-servers/[serverId]/tools/[workflowId]',
    pathParams: ['serverId', 'workflowId'] as const,
    pathParamDocs: {
      serverId: 'Unique workflow-MCP server identifier.',
      workflowId: 'Workflow registered as an MCP tool on this server.',
    },
    responseMode: 'json',
    summary: 'Undeploy workflow MCP tool',
    workspaceKeyUnsupported: true,
  },
  unlinkWorkspaceFork: {
    method: 'POST',
    path: '/api/v2/workspaces/[workspaceId]/fork/unlink',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Unlink workspace fork',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
    },
  },
  unzipFile: {
    method: 'POST',
    path: '/api/v2/files/[fileId]/unzip',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'Unzip file',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the archive.' },
    },
  },
  unzipProjectFile: {
    method: 'POST',
    path: '/api/v2/projects/[projectId]/files/[fileId]/unzip',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Unzip Project File',
    workspaceKeyUnsupported: true,
  },
  updateAccessGrant: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]',
    pathParams: ['organizationId', 'grantId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      grantId: 'Access grant identifier.',
    },
    responseMode: 'json',
    summary: 'Update access grant',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'Grant name, unique in the organization.' },
      reason: {
        kind: 'string',
        describe: 'Why these people have these items, shown wherever the grant decides a setting.',
      },
      items: {
        kind: 'array',
        describe:
          'Items to give. Each lifts a setting the governing permission group marks as requestable; settings the group withholds from requests stay withheld. Prerequisites are added as items of their own.',
      },
      appliesEverywhere: {
        kind: 'boolean',
        describe:
          'Whether the grant applies everywhere: in every workspace of the organization and outside any workspace. Items that only take effect outside a workspace, such as Search API, need it. Otherwise send `workspaceIds`, which a new grant needs.',
      },
      workspaceIds: {
        kind: 'array',
        describe:
          'Workspaces the grant applies in, at least one; not allowed with `appliesEverywhere: true`.',
      },
      endsAt: { kind: 'string', describe: 'When the whole grant ends; null removes the end date.' },
      directoryGroupId: {
        kind: 'string',
        describe: 'The directory group the grant also applies to; null removes it.',
      },
    },
  },
  updateAccessGrantMember: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/access-grants/[grantId]/members/[userId]',
    pathParams: ['organizationId', 'grantId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the grants.',
      grantId: 'Access grant identifier.',
      userId: 'User identifier of the person on the grant.',
    },
    responseMode: 'json',
    summary: 'Update access grant member',
    workspaceKeyUnsupported: true,
    body: {
      endsAt: {
        kind: 'string',
        required: true,
        describe: 'When this person’s access through the grant ends; null for no end.',
      },
    },
  },
  updateCredential: {
    method: 'PATCH',
    path: '/api/v2/credentials/[credentialId]',
    pathParams: ['credentialId'] as const,
    pathParamDocs: { credentialId: 'Credential to update.' },
    responseMode: 'json',
    summary: 'Update credential',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace expected to own the credential.',
      },
    },
    body: {
      displayName: { kind: 'string', describe: 'New name shown for the credential in Sim.' },
      description: {
        kind: 'string',
        describe: 'New credential description. Send null to clear the stored one.',
      },
      serviceAccountJson: {
        kind: 'string',
        describe:
          'Write-only provider service-account JSON configuration, including Oracle Database connection fields.',
      },
      apiToken: { kind: 'string', describe: 'Write-only provider API token.' },
      domain: { kind: 'string', describe: 'Provider account domain.' },
      providerWorkspaceId: {
        kind: 'string',
        describe: 'Provider workspace identifier, separate from the Sim workspace.',
      },
      atlassianProduct: {
        kind: 'enum',
        values: ['jira', 'confluence'] as const,
        describe:
          'Atlassian product to verify; defaults to Jira on create and preserves the saved product on reconnect.',
      },
      signingSecret: { kind: 'string', describe: 'Write-only webhook signing secret.' },
      botToken: { kind: 'string', describe: 'Write-only bot token.' },
      clientId: { kind: 'string', describe: 'OAuth client identifier.' },
      clientSecret: { kind: 'string', describe: 'Write-only OAuth client secret.' },
      certificateId: { kind: 'string', describe: 'Provider certificate mapping identifier.' },
      orgId: { kind: 'string', describe: 'Provider organization ID.' },
      dataCenter: { kind: 'string', describe: 'Provider data center.' },
      scope: {
        kind: 'string',
        describe: 'Provider permissions; preserved on reconnect when omitted.',
      },
      authMethod: { kind: 'string', describe: 'Provider authentication method.' },
      privateKey: { kind: 'string', describe: 'Write-only PEM private key.' },
      username: { kind: 'string', describe: 'Provider run-as username.' },
      tenancyOcid: { kind: 'string', describe: 'OCI tenancy OCID.' },
      userOcid: { kind: 'string', describe: 'OCI user OCID.' },
      fingerprint: { kind: 'string', describe: 'OCI API-key fingerprint.' },
      privateKeyPassphrase: { kind: 'string', describe: 'Write-only OCI private-key passphrase.' },
      region: { kind: 'string', describe: 'OCI home region.' },
    },
  },
  updateCustomSearchSource: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Update custom Search source',
    workspaceKeyUnsupported: true,
    body: {
      configVersion: {
        kind: 'integer',
        required: true,
        maximum: 9007199254740991,
        describe: 'Version the source was read at. A connection changed since returns 409.',
      },
      name: { kind: 'string', describe: 'Name people see for the source.' },
      url: { kind: 'string', describe: 'Address of the MCP server.' },
      authorizationServer: {
        kind: 'string',
        describe:
          'Sign-in service the server uses, exactly as Inspect custom Search source returns it.',
      },
      headers: {
        kind: 'array',
        describe:
          'Complete replacement list of extra headers. Omit to keep the saved ones, except when moving to another host, which needs their values again.',
      },
      oauthClientId: { kind: 'string', describe: 'OAuth client identifier. Null removes it.' },
      oauthClientSecret: {
        kind: 'string',
        describe: 'Replacement client secret. Null removes it.',
      },
    },
  },
  updateCustomSearchSourceTools: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/search/custom-sources/[sourceId]/tools',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Custom Search source identifier.',
    },
    responseMode: 'json',
    summary: 'Update custom Search source tools',
    workspaceKeyUnsupported: true,
    body: {
      tools: {
        kind: 'array',
        required: true,
        describe: 'Tools to mark or turn off. Tools left out keep their mark.',
      },
    },
  },
  updateCustomTool: {
    method: 'PATCH',
    path: '/api/v2/custom-tools/[customToolId]',
    pathParams: ['customToolId'] as const,
    pathParamDocs: { customToolId: 'Unique custom tool identifier.' },
    responseMode: 'json',
    summary: 'Update custom tool',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the custom tool.',
      },
      title: { kind: 'string', describe: 'New display title for the tool.' },
      schema: { kind: 'object', describe: 'Replacement function declaration.' },
      code: { kind: 'string', describe: 'Replacement tool implementation.' },
    },
  },
  updateFileContent: {
    method: 'PUT',
    path: '/api/v2/files/[fileId]/content',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'Replace file content',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      content: {
        kind: 'string',
        required: true,
        describe:
          'Complete replacement content for the file. The complete JSON request is capped at 10 MiB, including UTF-8 encoding, escaping, base64, and the envelope. The separate decoded-file limit is 50 MiB. Small patches can edit a larger stored text file without sending its full content.',
      },
      encoding: {
        kind: 'enum',
        values: ['utf-8', 'base64'] as const,
        default: 'utf-8',
        describe: 'Encoding of the content field.',
      },
      expectedRevision: {
        kind: 'string',
        describe:
          'Revision from Get file metadata or an earlier write; the request is refused with `409` when the content moved on.',
      },
    },
  },
  updateKnowledgeBase: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Update knowledge base',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      name: { kind: 'string', describe: 'New knowledge base name.' },
      description: { kind: 'string', describe: 'New knowledge base description.' },
      chunkingConfig: { kind: 'object', describe: 'New document chunking configuration.' },
      folderPath: { kind: 'string', describe: 'New containing-folder path.' },
    },
  },
  updateKnowledgeChunk: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]/chunks/[chunkId]',
    pathParams: ['knowledgeBaseId', 'documentId', 'chunkId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
      chunkId: 'Unique chunk identifier.',
    },
    responseMode: 'json',
    summary: 'Update chunk',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      content: {
        kind: 'string',
        describe:
          'Replacement text. Changing it re-embeds the chunk and re-derives its token and character counts.',
      },
      enabled: {
        kind: 'boolean',
        describe: 'Whether the chunk participates in search. Disabling keeps it indexed.',
      },
    },
  },
  updateKnowledgeConnector: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'Update knowledge connector',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      sourceConfig: {
        kind: 'object',
        describe:
          'Replacement source selection and filtering configuration. Updating a runnable connector queues synchronization; paused connectors remain paused.',
      },
      syncIntervalMinutes: {
        kind: 'integer',
        maximum: 525600,
        describe: 'New scheduled synchronization interval in minutes.',
      },
      status: {
        kind: 'enum',
        values: ['active', 'paused'] as const,
        describe: 'New connector state.',
      },
    },
  },
  updateKnowledgeConnectorDocuments: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/connectors/[connectorId]/documents',
    pathParams: ['knowledgeBaseId', 'connectorId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Knowledge base that owns the connector.',
      connectorId: 'Connector selected for the operation.',
    },
    responseMode: 'json',
    summary: 'Update knowledge connector documents',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      operation: {
        kind: 'enum',
        required: true,
        values: ['restore', 'exclude'] as const,
        describe: 'Whether to restore or exclude the selected documents.',
      },
      documentIds: {
        kind: 'array',
        required: true,
        describe: 'Connector document identifiers to update.',
      },
    },
  },
  updateKnowledgeDocument: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents/[documentId]',
    pathParams: ['knowledgeBaseId', 'documentId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      documentId: 'Unique knowledge document identifier.',
    },
    responseMode: 'json',
    summary: 'Update document',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      filename: { kind: 'string', describe: 'New filename for the document.' },
      enabled: {
        kind: 'boolean',
        describe: 'Whether the document participates in search. Disabling keeps it indexed.',
      },
      tag1: { kind: 'string', describe: 'New value for tag slot 1.' },
      tag2: { kind: 'string', describe: 'New value for tag slot 2.' },
      tag3: { kind: 'string', describe: 'New value for tag slot 3.' },
      tag4: { kind: 'string', describe: 'New value for tag slot 4.' },
      tag5: { kind: 'string', describe: 'New value for tag slot 5.' },
      tag6: { kind: 'string', describe: 'New value for tag slot 6.' },
      tag7: { kind: 'string', describe: 'New value for tag slot 7.' },
      number1: { kind: 'number', describe: 'New value for number tag slot 1.' },
      number2: { kind: 'number', describe: 'New value for number tag slot 2.' },
      number3: { kind: 'number', describe: 'New value for number tag slot 3.' },
      number4: { kind: 'number', describe: 'New value for number tag slot 4.' },
      number5: { kind: 'number', describe: 'New value for number tag slot 5.' },
      date1: { kind: 'string', describe: 'New value for date tag slot 1, formatted YYYY-MM-DD.' },
      date2: { kind: 'string', describe: 'New value for date tag slot 2, formatted YYYY-MM-DD.' },
      boolean1: { kind: 'boolean', describe: 'New value for boolean tag slot 1.' },
      boolean2: { kind: 'boolean', describe: 'New value for boolean tag slot 2.' },
      boolean3: { kind: 'boolean', describe: 'New value for boolean tag slot 3.' },
      retryProcessing: {
        kind: 'boolean',
        describe:
          'Requeue a failed or stuck document for processing. Send it alone — no other field may accompany it — and it answers with a queue acknowledgement rather than the document.',
      },
    },
  },
  updateKnowledgeTag: {
    method: 'PATCH',
    path: '/api/v2/knowledge/[knowledgeBaseId]/tags/[tagId]',
    pathParams: ['knowledgeBaseId', 'tagId'] as const,
    pathParamDocs: {
      knowledgeBaseId: 'Unique knowledge base identifier.',
      tagId: 'Unique tag definition identifier.',
    },
    responseMode: 'json',
    summary: 'Update tag',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
      displayName: { kind: 'string', describe: 'New tag display name.' },
      fieldType: {
        kind: 'enum',
        values: ['text', 'number', 'date', 'boolean'] as const,
        describe: 'New value type for the tag.',
      },
    },
  },
  updateMcpServer: {
    method: 'PATCH',
    path: '/api/v2/mcp-servers/[mcpServerId]',
    pathParams: ['mcpServerId'] as const,
    pathParamDocs: { mcpServerId: 'Unique MCP server identifier.' },
    responseMode: 'json',
    summary: 'Update MCP server',
    body: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the MCP server.',
      },
      name: { kind: 'string', describe: 'Server display name.' },
      description: { kind: 'string', describe: 'Optional server description.' },
      transport: {
        kind: 'enum',
        values: ['streamable-http'] as const,
        default: 'streamable-http',
        describe: 'Transport protocol. Defaults to `streamable-http` on creation.',
      },
      url: {
        kind: 'string',
        describe:
          'Immutable server URL. When provided, it must equal the current URL; use delete and create to change endpoints.',
      },
      authType: {
        kind: 'enum',
        values: ['none', 'headers', 'oauth'] as const,
        describe:
          'Authentication method. On creation, omission without `headers` probes once: an OAuth challenge selects `oauth`, an unauthenticated success selects `none`, and other outcomes fall back to `headers`. An OAuth client ID selects `oauth` when the method is omitted. Set explicitly to use headers with a server advertising OAuth; adding headers later does not change the saved method.',
      },
      headers: {
        kind: 'object',
        describe:
          'Write-only request headers sent to the server. Replaced wholesale rather than merged on update: sending this field drops every stored header it does not repeat.',
      },
      timeout: {
        kind: 'integer',
        default: 30000,
        maximum: 300000,
        describe: 'Per-request timeout in milliseconds. Defaults to 30000 on creation.',
      },
      retries: {
        kind: 'integer',
        default: 3,
        maximum: 10,
        describe: 'Number of retries per request. Defaults to 3 on creation.',
      },
      enabled: {
        kind: 'boolean',
        default: true,
        describe: "Whether workflows can use the server's tools. Defaults to true on creation.",
      },
      oauthClientId: {
        kind: 'string',
        describe:
          'Pre-registered OAuth client identifier. Changing it on update revokes the stored OAuth grant and forces reauthorization.',
      },
      oauthClientSecret: {
        kind: 'string',
        describe:
          'Write-only pre-registered OAuth client secret. Sending it on update as null or a new value revokes the stored OAuth grant and forces reauthorization, as does switching away from OAuth authentication.',
      },
    },
  },
  updateOrganizationAccessRequestSettings: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/access-requests/settings',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization that owns the access requests.' },
    responseMode: 'json',
    summary: 'Update organization access request settings',
    workspaceKeyUnsupported: true,
    body: {
      allowRequests: {
        kind: 'boolean',
        required: true,
        describe:
          'Allow new requests and approvals. Disabling requests preserves history and still allows cancellation and decline.',
      },
    },
  },
  updateOrganizationDefaultMemberUsageLimit: {
    method: 'PUT',
    path: '/api/v2/organizations/[organizationId]/usage-limits/default',
    pathParams: ['organizationId'] as const,
    pathParamDocs: { organizationId: 'Organization identifier.' },
    responseMode: 'json',
    summary: 'Set default member credit limit',
    workspaceKeyUnsupported: true,
    body: {
      creditLimit: {
        kind: 'integer',
        nullable: true,
        required: true,
        describe:
          'Default credit cap in whole credits for every person without their own credit limit, except the organization owner; 0 prevents their further credit-consuming usage. Send null to remove the default.',
      },
    },
  },
  updateOrganizationMember: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/members/[userId]',
    pathParams: ['organizationId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      userId: 'User identifier of the organization member.',
    },
    responseMode: 'json',
    summary: 'Update organization member',
    workspaceKeyUnsupported: true,
    body: {
      role: {
        kind: 'enum',
        values: ['member', 'admin'] as const,
        describe: 'New organization role. Ownership transfers use a separate operation.',
      },
      seatClass: {
        kind: 'enum',
        values: ['platform', 'search'] as const,
        describe:
          "New seat class. `platform` uses a seat. `search` uses none and covers searching, the Search Assistant, the people directory and Sim Links only. Switching to `search` ends the member's workspace access and hands what they own there to the organization owner; switching to `platform` returns `409` when no seat is available. Admins must be `platform`.",
      },
    },
  },
  updateOrganizationMemberUsageLimit: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/members/[userId]/usage-limit',
    pathParams: ['organizationId', 'userId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      userId:
        'User ID of an organization member or external collaborator with workspace access in this organization. Use List Organization Members or List Workspace Members to find it.',
    },
    responseMode: 'json',
    summary: 'Update organization member credit limit',
    workspaceKeyUnsupported: true,
    body: {
      creditLimit: {
        kind: 'integer',
        nullable: true,
        keywords: ['unlimited'] as const,
        required: true,
        describe:
          'Credit cap for this person in whole credits; 0 prevents further credit-consuming usage. Send unlimited to exempt them from the default member credit limit, or null to clear their own setting, so that default applies unless they own the organization. A cap on the owner also limits scheduled and other automated runs. Organization limits still apply.',
      },
    },
  },
  updateOrganizationWebhook: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/webhooks/[webhookId]',
    pathParams: ['organizationId', 'webhookId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      webhookId: 'Webhook endpoint identifier.',
    },
    responseMode: 'json',
    summary: 'Update organization webhook',
    workspaceKeyUnsupported: true,
    body: {
      url: {
        kind: 'string',
        describe:
          'URL that receives the events. On the hosted service it must use HTTPS and resolve to a public address; a self-hosted deployment also allows plain HTTP and private addresses for hosts its operator allowlists. It is checked again before every delivery, and redirects are not followed.',
      },
      eventTypes: { kind: 'array', describe: 'Event types the endpoint receives.' },
      description: {
        kind: 'string',
        describe: 'Your description of the endpoint; null clears it.',
      },
      enabled: {
        kind: 'boolean',
        describe:
          'False turns the endpoint off and cancels its pending deliveries. True turns it back on and clears its failure state.',
      },
    },
  },
  updatePermissionGroup: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/permission-groups/[groupId]',
    pathParams: ['organizationId', 'groupId'] as const,
    pathParamDocs: {
      organizationId: 'Organization that owns the permission groups.',
      groupId: 'Permission group identifier.',
    },
    responseMode: 'json',
    summary: 'Update permission group',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'Group name, unique within the organization.' },
      description: {
        kind: 'string',
        describe:
          'Group description. Null or an empty string clears it; omission leaves it unchanged.',
      },
      config: {
        kind: 'object',
        describe:
          'Patch of group settings. Omitted keys remain unchanged; each supplied array replaces that entire list.',
      },
      isDefault: {
        kind: 'boolean',
        describe:
          'Whether the group is the organization default, which governs every workspace no other group lists. Making a group the default turns the previous default into an ordinary group with no workspaces.',
      },
      workspaceIds: {
        kind: 'array',
        describe:
          'Replaces every workspace the non-default group lists: send each one to keep. A workspace another non-default group lists is refused with a 409 naming that group. With an empty list the group restricts no one.',
      },
    },
  },
  updateProjectFileContent: {
    method: 'PUT',
    path: '/api/v2/projects/[projectId]/files/[fileId]/content',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Replace Project File Content',
    workspaceKeyUnsupported: true,
    body: {
      content: {
        kind: 'string',
        required: true,
        describe:
          'Complete replacement content for the file. The complete JSON request is capped at 70 MiB, including UTF-8 encoding, escaping, base64, and the envelope. The decoded-file limit is 50 MiB.',
      },
      encoding: {
        kind: 'enum',
        values: ['utf-8', 'base64'] as const,
        default: 'utf-8',
        describe: 'Encoding of the content field.',
      },
      expectedRevision: {
        kind: 'string',
        describe:
          'Revision from Get file metadata or an earlier write; the request is refused with `409` when the content moved on.',
      },
    },
  },
  updateProjectFileFolder: {
    method: 'PATCH',
    path: '/api/v2/projects/[projectId]/files/folders/[folderId]',
    pathParams: ['projectId', 'folderId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      folderId: 'Folder identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Update Project file folder',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'New folder name; omit to leave unchanged.' },
      parentId: {
        kind: 'string',
        describe:
          'New parent folder identifier; null moves to the root, omission leaves the parent unchanged.',
      },
      sortOrder: {
        kind: 'integer',
        maximum: 9007199254740991,
        describe: 'New manual position; omit to leave unchanged.',
      },
    },
  },
  updateProjectFileShare: {
    method: 'PATCH',
    path: '/api/v2/projects/[projectId]/files/[fileId]/share',
    pathParams: ['projectId', 'fileId'] as const,
    pathParamDocs: {
      projectId: 'Project identifier.',
      fileId: 'File identifier within the Project.',
    },
    responseMode: 'json',
    summary: 'Update Project File Share',
    workspaceKeyUnsupported: true,
    body: {
      isActive: {
        kind: 'boolean',
        required: true,
        describe:
          'Whether the share should resolve. Disabling preserves the token and the whole access configuration, so re-enabling restores the share as it was; enabling rewrites the credentials the resulting mode does not use.',
      },
      authType: {
        kind: 'enum',
        values: ['public', 'password', 'email', 'sso'] as const,
        describe:
          'How access to the share is gated. The stored mode is kept when omitted. Enabling `public` clears the stored password and empties `allowedEmails`; `password` empties `allowedEmails`; `email` and `sso` clear the stored password.',
      },
      password: {
        kind: 'string',
        describe:
          'Literal password of 15 to 1024 characters. Kept when omitted; enabling password access without a supplied or stored password is rejected.',
      },
      allowedEmails: {
        kind: 'array',
        describe:
          'Allowed addresses or `@domain` patterns for email and SSO shares. Kept when omitted; enabling `email` or `sso` with an empty resulting list is a 400.',
      },
    },
  },
  updateRowsByFilter: {
    method: 'PATCH',
    path: '/api/v2/tables/[tableId]/rows',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Update rows by filter',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      filter: {
        kind: 'unknown',
        required: true,
        describe:
          'One condition or a recursive `all`/`any` group, normalized to a grouped predicate. Limits: 100 members per group, 10 levels, and 500 nodes. The negating operators include nulls and absent cells, multi-select included; combine with `isNotNull` or `isNotEmpty` to exclude them. Pattern operators use `*` as the only wildcard; `%`, `_`, and backslash are literal. Select operators: single-select uses `eq`/`ne`/`in`/`nin`; multi-select uses `contains`/`ncontains`; option names resolve to IDs. Full operand rules are documented on `op`.',
      },
      data: {
        kind: 'object',
        required: true,
        describe: 'Row-data patch applied to every matching row.',
      },
      limit: { kind: 'integer', maximum: 1000, describe: 'Maximum matching rows to update.' },
    },
  },
  updateSandbox: {
    method: 'PATCH',
    path: '/api/v2/sandboxes/[sandboxId]',
    pathParams: ['sandboxId'] as const,
    pathParamDocs: { sandboxId: 'Unique sandbox identifier.' },
    responseMode: 'json',
    summary: 'Update sandbox',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the sandbox.' },
      name: {
        kind: 'string',
        describe: 'New display name, unique within the workspace; 1 to 64 characters.',
      },
      language: {
        kind: 'enum',
        values: ['javascript', 'python'] as const,
        describe:
          'Replacement dependency ecosystem. The whole spec is revalidated against it, so a Python dependency list does not survive a switch to JavaScript.',
      },
      dependencies: {
        kind: 'array',
        describe: 'Replacement package list; replaces the whole list.',
      },
      cliTools: {
        kind: 'array',
        describe: 'Replacement managed CLI list; replaces the whole list.',
      },
      systemPackages: {
        kind: 'array',
        describe: 'Replacement Debian package list; replaces the whole list.',
      },
    },
  },
  updateSearchIntegration: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/search/integrations/[connectorType]',
    pathParams: ['organizationId', 'connectorType'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      connectorType: 'Integration identifier, such as `slack`.',
    },
    responseMode: 'json',
    summary: 'Update Search integration',
    workspaceKeyUnsupported: true,
    body: {
      enabled: {
        kind: 'boolean',
        required: true,
        describe: 'Whether people can search the integration.',
      },
      accessMode: {
        kind: 'enum',
        values: ['member', 'service_account'] as const,
        describe: 'How people search the integration. Omit to keep the saved choice.',
      },
      sourceId: {
        kind: 'string',
        describe:
          'Search source whose service account to use. Required with `accessMode` service_account, except for `github` and `gitlab`, which choose their own.',
      },
    },
  },
  updateSearchSource: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/search/sources/[sourceId]',
    pathParams: ['organizationId', 'sourceId'] as const,
    pathParamDocs: {
      organizationId: 'Organization identifier.',
      sourceId: 'Search source identifier, also used by permission uploads.',
    },
    responseMode: 'json',
    summary: 'Update Search source',
    body: {
      apiKey: {
        kind: 'string',
        describe:
          'Replacement token for providers supporting credential updates (currently GitLab). For GitLab, supply permissionConfig with the current expectedRevision; omitted CSVs retain grants. Omit to keep the saved token.',
      },
      sourceConfig: {
        kind: 'object',
        describe:
          'Complete replacement source configuration. Read the existing configuration before editing it.',
      },
      permissionConfig: {
        kind: 'object',
        describe:
          'Provider-specific permission update, using the current expectedRevision. Omit to retain permissions.',
      },
      status: {
        kind: 'enum',
        values: ['active', 'paused'] as const,
        describe: 'Pause or resume this source without changing its ID or stored permissions.',
      },
    },
  },
  updateSkill: {
    method: 'PATCH',
    path: '/api/v2/skills/[skillId]',
    pathParams: ['skillId'] as const,
    pathParamDocs: {
      skillId:
        'Unique skill identifier. A built-in skill is `builtin-` followed by its name, for example `builtin-research`.',
    },
    responseMode: 'json',
    summary: 'Update skill',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the skill.' },
      name: { kind: 'string', describe: 'New kebab-case skill name.' },
      description: { kind: 'string', describe: 'New one-line summary of when the skill applies.' },
      content: { kind: 'string', describe: 'Replacement skill body.' },
    },
  },
  updateSsoPolicy: {
    method: 'PATCH',
    path: '/api/v2/organizations/[organizationId]/sso/policy',
    pathParams: ['organizationId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
    },
    responseMode: 'json',
    summary: 'Update SSO policy',
    workspaceKeyUnsupported: true,
    body: {
      requireSso: {
        kind: 'boolean',
        required: true,
        describe: 'Require organization SSO on future sign-ins; existing sessions remain active.',
      },
    },
  },
  updateTable: {
    method: 'PATCH',
    path: '/api/v2/tables/[tableId]',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Update table',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      name: { kind: 'string', describe: 'Replacement table name.' },
      description: {
        kind: 'string',
        describe: 'Replacement table description, or null to clear it.',
      },
      folderPath: {
        kind: 'string',
        describe:
          'Folder path. A missing leading slash is normalized before validation. Segments are percent-encoded, so a folder shown as "New folder" is `/New%20folder`: everything outside `A-Z a-z 0-9 - _ . ~` is escaped as uppercase hex, and only that exact encoding is accepted. A trailing slash, an empty segment, and a literal `.` or `..` segment are rejected. At most 64 segments and 4096 encoded bytes.',
      },
    },
  },
  updateTableColumn: {
    method: 'PATCH',
    path: '/api/v2/tables/[tableId]/columns',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Update column',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      columnName: {
        kind: 'string',
        required: true,
        describe: 'Current name of the column to update.',
      },
      updates: { kind: 'object', required: true, describe: 'Mutable column fields.' },
    },
  },
  updateTableRow: {
    method: 'PATCH',
    path: '/api/v2/tables/[tableId]/rows/[rowId]',
    pathParams: ['tableId', 'rowId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      rowId: 'Unique table row identifier.',
    },
    responseMode: 'json',
    summary: 'Update row',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      data: {
        kind: 'object',
        required: true,
        describe: 'Partial row-data patch keyed by column name.',
      },
    },
  },
  updateTableView: {
    method: 'PATCH',
    path: '/api/v2/tables/[tableId]/views/[viewId]',
    pathParams: ['tableId', 'viewId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
      viewId: 'Unique saved-view identifier.',
    },
    responseMode: 'json',
    summary: 'Update view',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the table.' },
      name: { kind: 'string', describe: 'Replacement saved-view display name.' },
      config: { kind: 'object', describe: 'Complete replacement saved-view configuration.' },
      configPatch: {
        kind: 'object',
        describe: 'Saved-view configuration fields to shallow-merge.',
      },
      isDefault: {
        kind: 'boolean',
        describe: 'Whether to promote this view to the table default.',
      },
    },
  },
  updateWorkflow: {
    method: 'PATCH',
    path: '/api/v2/workflows/[workflowId]',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Update workflow',
    body: {
      name: { kind: 'string', describe: 'Replacement workflow name.' },
      description: {
        kind: 'string',
        describe: 'Replacement workflow description; null clears it.',
      },
      folderPath: {
        kind: 'string',
        describe: 'Destination folder path; `/` moves the workflow to the workspace root.',
      },
    },
  },
  updateWorkflowGroup: {
    method: 'PATCH',
    path: '/api/v2/tables/[tableId]/groups',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Update workflow group',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      groupId: { kind: 'string', required: true, describe: 'Workflow group to update.' },
      workflowId: { kind: 'string', describe: 'Replacement backing workflow identifier.' },
      name: { kind: 'string', describe: 'Replacement workflow-group display name.' },
      dependencies: { kind: 'object', describe: 'Replacement input dependencies.' },
      outputs: { kind: 'array', describe: 'Replacement producer outputs.' },
      newOutputColumns: { kind: 'array', describe: 'Columns to add for new outputs.' },
      mappingUpdates: { kind: 'array', describe: 'Existing output-column mapping changes.' },
      inputMappings: { kind: 'array', describe: 'Replacement workflow input mappings.' },
      deploymentMode: {
        kind: 'enum',
        values: ['live', 'deployed'] as const,
        describe: 'Replacement workflow execution mode.',
      },
      type: {
        kind: 'enum',
        values: ['manual', 'enrichment'] as const,
        describe:
          "Workflow-group producer type. Must match the group's stored type — a group's producer cannot be changed after creation.",
      },
      autoRun: { kind: 'boolean', describe: 'Replacement automatic-run setting.' },
    },
  },
  updateWorkflowMcpServer: {
    method: 'PATCH',
    path: '/api/v2/workflow-mcp-servers/[serverId]',
    pathParams: ['serverId'] as const,
    pathParamDocs: { serverId: 'Unique workflow-MCP server identifier.' },
    responseMode: 'json',
    summary: 'Update workflow MCP server',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'Server display name, shown to connecting MCP clients.' },
      description: { kind: 'string', describe: 'New server description, or null to clear it.' },
      isPublic: {
        kind: 'boolean',
        describe: 'Whether the server answers MCP clients without a Sim API key.',
      },
    },
  },
  updateWorkflowPublicApi: {
    method: 'PATCH',
    path: '/api/v2/workflows/[workflowId]/deployment',
    pathParams: ['workflowId'] as const,
    pathParamDocs: { workflowId: 'Unique workflow identifier.' },
    responseMode: 'json',
    summary: 'Update workflow public API access',
    workspaceKeyUnsupported: true,
    body: {
      isPublicApi: {
        kind: 'boolean',
        required: true,
        describe:
          'Whether the deployed workflow should accept unauthenticated public API execution.',
      },
    },
  },
  updateWorkflowTrigger: {
    method: 'PATCH',
    path: '/api/v2/workflows/[workflowId]/triggers/[blockId]',
    pathParams: ['workflowId', 'blockId'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      blockId: 'Trigger block in the deployed workflow.',
    },
    responseMode: 'json',
    summary: 'Update workflow trigger',
    body: {
      enabled: {
        kind: 'boolean',
        required: true,
        describe:
          'Whether the trigger should fire. A disable lasts until the next deploy or version activation, which re-enables every trigger.',
      },
    },
  },
  updateWorkflowVersion: {
    method: 'PATCH',
    path: '/api/v2/workflows/[workflowId]/versions/[version]',
    pathParams: ['workflowId', 'version'] as const,
    pathParamDocs: {
      workflowId: 'Unique workflow identifier.',
      version: 'Numeric deployment version.',
    },
    responseMode: 'json',
    summary: 'Update workflow version',
    body: {
      name: { kind: 'string', describe: 'New label for the deployment version.' },
      description: {
        kind: 'string',
        describe: 'New release note for the deployment version, or null to clear it.',
      },
    },
  },
  updateWorkspace: {
    method: 'PATCH',
    path: '/api/v2/workspaces/[workspaceId]',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Workspace to update.' },
    responseMode: 'json',
    summary: 'Update workspace',
    workspaceKeyUnsupported: true,
    body: {
      name: { kind: 'string', describe: 'New workspace display name.' },
      logoUrl: {
        kind: 'string',
        describe:
          'New workspace logo URL: a root-relative path (starting with /) or an https:// URL. Send null to remove the logo.',
      },
    },
  },
  updateWorkspaceForkExclusions: {
    method: 'PUT',
    path: '/api/v2/workspaces/[workspaceId]/fork/exclusions',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Update workspace fork exclusions',
    workspaceKeyUnsupported: true,
    body: {
      workflowIds: {
        kind: 'array',
        required: true,
        describe: 'Workflow identifiers in the current workspace.',
      },
      forkSyncExcluded: {
        kind: 'boolean',
        required: true,
        describe: 'Whether the named workflows should be skipped as sync sources and targets.',
      },
    },
  },
  updateWorkspaceForkMappings: {
    method: 'PUT',
    path: '/api/v2/workspaces/[workspaceId]/fork/mappings',
    pathParams: ['workspaceId'] as const,
    pathParamDocs: { workspaceId: 'Explicit current workspace scope.' },
    responseMode: 'json',
    summary: 'Update workspace fork mappings',
    workspaceKeyUnsupported: true,
    body: {
      otherWorkspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace on the other side of the direct fork edge.',
      },
      direction: {
        kind: 'enum',
        required: true,
        values: ['push', 'pull'] as const,
        describe:
          'Push means current to other; pull means other to current, independent of parent/child orientation.',
      },
      mappings: {
        kind: 'array',
        required: true,
        describe:
          'Mapping entries addressed by resource type and `sourceId`. `targetId: null` clears a mapping.',
      },
    },
  },
  updateWorkspaceMember: {
    method: 'PATCH',
    path: '/api/v2/workspaces/[workspaceId]/members/[userId]',
    pathParams: ['workspaceId', 'userId'] as const,
    pathParamDocs: {
      workspaceId: 'Workspace the member belongs to.',
      userId: 'User identifier of the workspace member, as returned by List workspace members.',
    },
    responseMode: 'json',
    summary: 'Update workspace member',
    workspaceKeyUnsupported: true,
    body: {
      role: {
        kind: 'enum',
        required: true,
        values: ['admin', 'write', 'read'] as const,
        describe:
          'New workspace role. Inherited organization Admin access, the workspace owner, and the workspace billing account keep Admin and cannot be changed here.',
      },
    },
  },
  uploadKnowledgeDocument: {
    method: 'POST',
    path: '/api/v2/knowledge/[knowledgeBaseId]/documents',
    pathParams: ['knowledgeBaseId'] as const,
    pathParamDocs: { knowledgeBaseId: 'Unique knowledge base identifier.' },
    responseMode: 'json',
    summary: 'Upload document',
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace that owns the knowledge base.',
      },
    },
  },
  upsertCredentialMember: {
    method: 'POST',
    path: '/api/v2/credentials/[credentialId]/members',
    pathParams: ['credentialId'] as const,
    pathParamDocs: { credentialId: 'Credential whose sharing grants are managed.' },
    responseMode: 'json',
    summary: 'Upsert credential member',
    workspaceKeyUnsupported: true,
    query: {
      workspaceId: {
        kind: 'string',
        required: true,
        describe: 'Workspace expected to own the credential.',
      },
    },
    body: {
      userId: {
        kind: 'string',
        required: true,
        describe: 'Existing workspace member to grant or change access for.',
      },
      role: {
        kind: 'enum',
        required: true,
        values: ['admin', 'member'] as const,
        describe: 'Credential role to grant; workspace administrators cannot be demoted.',
      },
    },
  },
  upsertFileShare: {
    method: 'PATCH',
    path: '/api/v2/files/[fileId]/share',
    pathParams: ['fileId'] as const,
    pathParamDocs: { fileId: 'File identifier.' },
    responseMode: 'json',
    summary: 'Enable or disable file share',
    workspaceKeyUnsupported: true,
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Workspace that owns the file.' },
      isActive: {
        kind: 'boolean',
        required: true,
        describe:
          'Whether the share should resolve. Disabling preserves the token and the whole access configuration, so re-enabling restores the share as it was; enabling rewrites the credentials the resulting mode does not use.',
      },
      authType: {
        kind: 'enum',
        values: ['public', 'password', 'email', 'sso'] as const,
        describe:
          'How access to the share is gated. The stored mode is kept when omitted. Enabling `public` clears the stored password and empties `allowedEmails`; `password` empties `allowedEmails`; `email` and `sso` clear the stored password.',
      },
      password: {
        kind: 'string',
        describe:
          'Password of 15 to 1024 characters for a password-gated share. Kept when omitted; enabling `password` with neither a supplied nor a stored password is a 400. Taken literally, except that a request from the Sim agent resolves a whole-value `{{ENV_VAR}}` reference to that variable before the rules apply.',
      },
      allowedEmails: {
        kind: 'array',
        describe:
          'Allowed addresses or `@domain` patterns for email and SSO shares. Kept when omitted; enabling `email` or `sso` with an empty resulting list is a 400.',
      },
    },
  },
  upsertTableRow: {
    method: 'POST',
    path: '/api/v2/tables/[tableId]/rows/upsert',
    pathParams: ['tableId'] as const,
    pathParamDocs: {
      tableId:
        'Unique table identifier. With a workspace named, the name of one of its active tables also works (a reference starting `tbl_` is always read as an id).',
    },
    responseMode: 'json',
    summary: 'Upsert row',
    body: {
      workspaceId: { kind: 'string', required: true, describe: 'Unique workspace identifier.' },
      data: {
        kind: 'object',
        required: true,
        describe:
          'Complete set of row cells keyed by column name. On the update branch this REPLACES the matched row: any column not present here is cleared, unlike a single-row update, which merges.',
      },
      conflictTarget: { kind: 'string', describe: 'Unique column used to detect a conflict.' },
    },
  },
  verifyOrganizationDomain: {
    method: 'POST',
    path: '/api/v2/organizations/[organizationId]/domains/[domainId]/verify',
    pathParams: ['organizationId', 'domainId'] as const,
    pathParamDocs: {
      organizationId:
        'Organization whose single sign-on settings and verified domains are managed.',
      domainId: 'Domain claim owned by this organization.',
    },
    responseMode: 'json',
    summary: 'Verify organization domain',
    workspaceKeyUnsupported: true,
  },
} as const

export type V2OperationName = keyof typeof V2_OPERATIONS
