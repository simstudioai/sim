import { v2MetaOperations } from '@/lib/api/application/operations'
import {
  v2ExecuteToolContract,
  v2GetBlockContract,
  v2GetToolContract,
  v2ListBlocksContract,
  v2ListConnectorTypesContract,
  v2ListToolsContract,
} from '@/lib/api/contracts/v2/catalog'
import {
  v2CreateCredentialConnectionContract,
  v2CreateCredentialWorkloadIdentitySubjectContract,
  v2CreateServiceAccountCredentialContract,
  v2DeleteCredentialContract,
  v2ListCredentialProvidersContract,
  v2ListCredentialsContract,
  v2UpdateCredentialContract,
} from '@/lib/api/contracts/v2/credentials'
import {
  v2CreateCustomToolContract,
  v2DeleteCustomToolContract,
  v2GetCustomToolContract,
  v2ListCustomToolsContract,
  v2UpdateCustomToolContract,
} from '@/lib/api/contracts/v2/custom-tools'
import {
  v2CreateMcpServerContract,
  v2DeleteMcpServerContract,
  v2GetMcpServerContract,
  v2ListMcpServersContract,
  v2ListMcpServerToolsContract,
  v2UpdateMcpServerContract,
} from '@/lib/api/contracts/v2/mcp-servers'
import { v2GetMetaContract } from '@/lib/api/contracts/v2/meta'
import { accessGrantOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/access-grants'
import { accessRequestOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/access-requests'
import { credentialMemberOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/credential-members'
import { organizationUsageOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/organization-usage'
import { organizationWebhookOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/organization-webhooks'
import { organizationOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/organizations'
import { permissionGroupOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/permission-groups'
import { retiredWorkspaceOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/retired-workspaces'
import {
  documentedSchema,
  type ErrorResponseId,
  FULL_SET_LIST,
  HEAD_MIRRORS_GET,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  V2_AUTH_SECURITY,
  V2_AUTH_SECURITY_SCHEMES,
  V2_COMMON_HEADERS,
  V2_ERROR_SCHEMA,
  withErrorExamples,
  withRequestBodyErrors,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  SOURCE_CATALOG_HEADERS,
  sourceCatalogOpenApiRoutes,
} from '@/lib/api/contracts/v2/openapi/source-catalog'
import { ssoOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/sso'
import { workspaceInvitationOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/workspace-invitations'
import { workspacePermissionOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/workspace-permissions'
import {
  v2CreateSandboxContract,
  v2DeleteSandboxContract,
  v2GetSandboxContract,
  v2ListSandboxesContract,
  v2UpdateSandboxContract,
} from '@/lib/api/contracts/v2/sandboxes'
import {
  v2DeleteSecretContract,
  v2ListSecretsContract,
  v2SetSecretContract,
} from '@/lib/api/contracts/v2/secrets'
import {
  v2CreateSkillContract,
  v2DeleteSkillContract,
  v2GetSkillContract,
  v2GrantSkillEditorContract,
  v2ListSkillEditorsContract,
  v2ListSkillsContract,
  v2RevokeSkillEditorContract,
  v2UpdateSkillContract,
} from '@/lib/api/contracts/v2/skills'
import {
  v2CreateWorkflowMcpServerContract,
  v2DeleteWorkflowMcpServerContract,
  v2DeployWorkflowMcpToolContract,
  v2GetWorkflowMcpServerContract,
  v2ListWorkflowMcpServersContract,
  v2ListWorkflowMcpToolsContract,
  v2UndeployWorkflowMcpToolContract,
  v2UpdateWorkflowMcpServerContract,
} from '@/lib/api/contracts/v2/workflow-mcp-servers'
import {
  v2GetWorkspaceContract,
  v2ListWorkspaceMembersContract,
  v2ListWorkspacesContract,
  v2RemoveWorkspaceMemberContract,
  v2SetWorkspaceMemberContract,
  v2UpdateWorkspaceContract,
  v2UpdateWorkspaceMemberContract,
} from '@/lib/api/contracts/v2/workspaces'
import {
  defineOpenApiDocument,
  defineOpenApiRoute,
  type OpenApiOperationMetadata,
} from '@/lib/api/openapi/types'
import { catalogOperations } from '@/lib/catalog/application/operations'
import { credentialOperations } from '@/lib/credentials/application/operations'
import { customToolOperations } from '@/lib/custom-tools/application/operations'
import { mcpServerOperations } from '@/lib/mcp/application/operations'
import { sandboxOperations } from '@/lib/sandboxes/application/operations'
import { secretOperations } from '@/lib/secrets/application/operations'
import { skillOperations } from '@/lib/skills/application/operations'
import { toolExecutionOperations } from '@/lib/tool-execution/application/operations'
import {
  workspaceMemberOperations,
  workspaceOperations,
  workspacePermissionOperations,
  workspaceUpdateOperations,
} from '@/lib/workspaces/application/operations'

const BLOCK_SUMMARY_EXAMPLE = {
  id: 'slack',
  name: 'Slack',
  description: 'Send messages and read channels in Slack.',
  category: 'tools',
  integrationType: 'communication',
  source: 'builtin',
  authMode: 'oauth',
  triggerAllowed: true,
  triggerCapable: true,
  triggerIds: ['slack_webhook'],
  toolIds: ['slack_message', 'slack_canvas_read'],
  operationIds: ['send', 'read'],
  preview: false,
  docsLink: 'https://docs.sim.ai/tools/slack',
  tags: ['messaging'],
} as const

const BLOCK_DETAIL_EXAMPLE = {
  ...BLOCK_SUMMARY_EXAMPLE,
  inputSchema: [
    {
      id: 'operation',
      type: 'dropdown',
      title: 'Operation',
      required: true,
      options: [
        { id: 'send', label: 'Send message' },
        { id: 'read', label: 'Read messages' },
      ],
    },
  ],
  operationInputSchema: {
    send: [{ id: 'text', type: 'long-input', title: 'Message', required: true }],
  },
  inputDefinitions: {
    channel: { type: 'string', description: 'Channel to post into.' },
  },
  operations: {
    send: {
      toolId: 'slack_message',
      toolName: 'Slack Send Message',
      effect: 'write',
      description: 'Send a message to a Slack channel.',
      inputs: { text: { type: 'string', required: true, description: 'Message body.' } },
      outputs: { ts: { type: 'string', description: 'Message timestamp.' } },
      inputSchema: [{ id: 'text', type: 'long-input', title: 'Message', required: true }],
    },
  },
  tools: [
    {
      id: 'slack_message',
      name: 'Slack Send Message',
      description: 'Send a message to a Slack channel.',
      version: '1.0.0',
      effect: 'write',
      hostedApiKey: 'none',
      oauth: { required: true, provider: 'slack', requiredScopes: ['chat:write'] },
      params: { text: { type: 'string', required: true, description: 'Message body.' } },
      outputs: { ts: { type: 'string', description: 'Message timestamp.' } },
    },
  ],
  triggers: [
    {
      id: 'slack_webhook',
      outputs: { text: { type: 'string', description: 'Message text.' } },
      configFields: {
        channels: { type: 'short-input', required: false, title: 'Channels' },
      },
    },
  ],
  outputs: { ts: { type: 'string', description: 'Message timestamp.' } },
} as const

const CONNECTOR_TYPE_SUMMARY_EXAMPLE = {
  connectorType: 'google_drive',
  name: 'Google Drive',
  description: 'Sync documents from Google Drive',
  auth: { mode: 'oauth' },
} as const

const CONNECTOR_TYPE_EXAMPLE = {
  connectorType: 'google_drive',
  name: 'Google Drive',
  description: 'Sync documents from Google Drive',
  version: '1.0.0',
  auth: {
    mode: 'oauth',
    provider: 'google-drive',
    requiredScopes: ['https://www.googleapis.com/auth/drive'],
  },
  configFields: [
    {
      id: 'adminEmail',
      title: 'Crawl as',
      type: 'short-input',
      placeholder: 'admin@yourcompany.com',
      required: false,
      description:
        'The Google Workspace user this service account acts as when fetching content for connected members.',
    },
    {
      id: 'userEmails',
      title: 'Users',
      type: 'short-input',
      placeholder: 'All active Google Workspace users',
      required: false,
      description:
        'Optional primary email addresses, separated by commas (up to 100). Leave blank to index all active users across this Google Workspace customer.',
      multi: true,
    },
    {
      id: 'openSharing',
      title: 'Openly shared files',
      type: 'dropdown',
      placeholder: 'Keep out of search',
      required: false,
      description:
        'Files shared beyond named people and groups. Kept out of search by default, because a domain-wide or public share is more often an accident than an intention. Never applies to link-only shares, which stay unsearchable.',
      options: [
        {
          label: 'Keep out of search',
          id: 'none',
        },
        {
          label: 'Anyone in the domain can find',
          id: 'domain',
        },
        {
          label: 'Anyone can find',
          id: 'anyone',
        },
      ],
    },
    {
      id: 'folderSelector',
      title: 'Folders',
      type: 'selector',
      placeholder: 'Select one or more folders (optional)',
      required: false,
      description: 'Includes files in each selected folder and its accessible subfolders.',
      selectorKey: 'google.drive',
      mimeType: 'application/vnd.google-apps.folder',
      mode: 'basic',
      canonicalParamId: 'folderId',
      multi: true,
    },
    {
      id: 'folderId',
      title: 'Folder IDs',
      type: 'short-input',
      placeholder: 'e.g. 1aBcDeFg…, 2cDeFgHi… (comma-separated for multiple)',
      required: false,
      description: 'Includes files in each selected folder and its accessible subfolders.',
      mode: 'advanced',
      canonicalParamId: 'folderId',
      multi: true,
    },
    {
      id: 'fileType',
      title: 'File Type',
      type: 'dropdown',
      required: false,
      options: [
        {
          label: 'All supported files',
          id: 'all',
        },
        {
          label: 'Google Docs only',
          id: 'documents',
        },
        {
          label: 'Google Sheets only',
          id: 'spreadsheets',
        },
        {
          label: 'Google Slides only',
          id: 'presentations',
        },
        {
          label: 'Plain text files only',
          id: 'text',
        },
      ],
    },
    {
      id: 'maxFiles',
      title: 'Max Files',
      type: 'short-input',
      placeholder: 'e.g. 500 (default: unlimited)',
      required: false,
    },
  ],
  supportsIncrementalSync: false,
  tagDefinitions: [
    {
      id: 'owners',
      displayName: 'Owner',
      fieldType: 'text',
    },
    {
      id: 'fileType',
      displayName: 'File Type',
      fieldType: 'text',
    },
    {
      id: 'lastModified',
      displayName: 'Last Modified',
      fieldType: 'date',
    },
    {
      id: 'starred',
      displayName: 'Starred',
      fieldType: 'boolean',
    },
  ],
} as const

/**
 * `GET /api/v2/meta` resolves no workspace and no resource, so it cannot emit
 * the `403` every workspace-scoped operation can, nor a `404`. A documented
 * status an operation cannot emit is worse than none.
 */
const META_ERRORS = [
  'BadRequest',
  'Unauthorized',
  'RateLimited',
  'InternalError',
  'ServiceUnavailable',
] as const satisfies readonly ErrorResponseId[]

const TOOL_SUMMARY_EXAMPLE = {
  id: 'slack_message',
  name: 'Slack Send Message',
  description: 'Send a message to a Slack channel.',
  version: '1.0.0',
  effect: 'write',
  hostedApiKey: 'none',
  oauth: { required: true, provider: 'slack', requiredScopes: ['chat:write'] },
} as const

const TOOL_EXECUTION_EXAMPLE = {
  toolId: 'slack_message',
  status: 'succeeded',
  output: { ts: '1718191234.004500' },
  error: null,
} as const

const TOOL_DETAIL_EXAMPLE = {
  ...TOOL_SUMMARY_EXAMPLE,
  params: {
    channel: { type: 'string', required: true, description: 'Channel ID to post into.' },
    text: { type: 'string', required: true, description: 'Message body.' },
  },
  outputs: { ts: { type: 'string', description: 'Message timestamp.' } },
} as const

const WORKFLOW_MCP_SERVER_EXAMPLE = {
  id: 'wfmcp_01J8ZK3QW4M6X2R9T7B5C0V2',
  name: 'Support agents',
  description: 'Ticket triage and escalation workflows.',
  isPublic: false,
  mcpServerUrl: 'https://www.sim.ai/api/mcp/serve/wfmcp_01J8ZK3QW4M6X2R9T7B5C0V2',
  createdAt: '2026-06-12T10:30:00.000Z',
  updatedAt: '2026-06-12T10:30:00.000Z',
} as const

const WORKFLOW_MCP_SERVER_LIST_EXAMPLE = {
  ...WORKFLOW_MCP_SERVER_EXAMPLE,
  toolCount: 1,
  toolNames: ['triage_ticket'],
} as const

const WORKFLOW_MCP_TOOL_EXAMPLE = {
  id: 'wfmcptool_01J8ZK3QW4M6X2R9T7B5C0V3',
  serverId: WORKFLOW_MCP_SERVER_EXAMPLE.id,
  workflowId: '3b1f7c92-8d4e-4a6b-9c0d-5e2f8a714b36',
  toolName: 'triage_ticket',
  toolDescription: 'Execute Ticket triage workflow',
  mcpServerUrl: WORKFLOW_MCP_SERVER_EXAMPLE.mcpServerUrl,
  apiEndpoint: 'https://www.sim.ai/api/v2/workflows/3b1f7c92-8d4e-4a6b-9c0d-5e2f8a714b36/execute',
  updated: false,
  createdAt: '2026-06-12T10:30:00.000Z',
  updatedAt: '2026-06-12T10:30:00.000Z',
} as const

/**
 * The publish example as a read returns it: `updated` is a publish outcome, not
 * a field of the tool, and `status` is a fact only a read can report.
 */
function omitUpdated({ updated: _updated, ...tool }: typeof WORKFLOW_MCP_TOOL_EXAMPLE) {
  return { ...tool, status: 'active' as const }
}

const WORKSPACE_ID = 'a91c4b2e-6d3f-4e8a-b5c7-0d9e2f1a8c64'

const WORKSPACE_EXAMPLE = {
  id: WORKSPACE_ID,
  name: 'Engineering',
  color: '#33C482',
  logoUrl: null,
  memberCount: 14,
  createdAt: '2026-01-15T10:30:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
} as const

const WORKSPACE_MEMBER_EXAMPLE = {
  userId: 'user-123',
  email: 'jane@example.com',
  name: 'Jane Smith',
  image: null,
  role: 'admin',
  isExternal: false,
  joinedAt: '2026-01-15T10:30:00.000Z',
} as const

const MCP_SERVER_EXAMPLE = {
  id: 'mcp-3f7a9c21',
  name: 'Docs server',
  description: 'Internal documentation tools',
  transport: 'streamable-http',
  authType: 'headers',
  url: 'https://mcp.example.com/sse',
  timeout: 30_000,
  retries: 3,
  enabled: true,
  connectionStatus: 'connected',
  lastError: null,
  toolCount: 7,
  lastToolsRefresh: '2026-06-20T14:02:11.000Z',
  lastConnected: '2026-06-20T14:02:11.000Z',
  createdAt: '2026-06-01T09:14:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
  hasHeaders: true,
  headerNames: ['Authorization'],
  hasOauthClientSecret: false,
} as const

/**
 * What registration actually returns, as distinct from {@link MCP_SERVER_EXAMPLE},
 * which shows a server a discovery has already reached. Reusing the discovered
 * example on the create response advertised a connection the call does not make.
 */
const MCP_SERVER_REGISTERED_EXAMPLE = (() => {
  const { lastToolsRefresh: _refresh, lastConnected: _connected, ...rest } = MCP_SERVER_EXAMPLE
  return { ...rest, connectionStatus: 'disconnected', toolCount: 0 } as const
})()

const MCP_TOOL_EXAMPLE = {
  name: 'search_docs',
  description: 'Search the internal documentation',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Search terms' } },
    required: ['query'],
  },
  serverId: 'mcp-3f7a9c21',
  serverName: 'Docs server',
} as const

const SKILL_SUMMARY_EXAMPLE = {
  id: 'V1StGXR8Z5jdHi6BmyT',
  name: 'refund-policy',
  description: 'How support should handle refund requests',
  readOnly: false,
  createdAt: '2026-06-01T09:14:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
} as const

const SKILL_EXAMPLE = {
  ...SKILL_SUMMARY_EXAMPLE,
  content: '# Refund policy\n\nAlways check the order date first.',
} as const

const SKILL_EDITOR_EXAMPLE = {
  email: 'jane@example.com',
  name: 'Jane Smith',
  image: null,
  isWorkspaceAdmin: false,
} as const

const CUSTOM_TOOL_DECLARATION_EXAMPLE = {
  type: 'function',
  function: {
    name: 'lookup_order',
    description: 'Look up an order by id',
    parameters: {
      type: 'object',
      properties: { orderId: { type: 'string' } },
      required: ['orderId'],
    },
  },
} as const

const CUSTOM_TOOL_EXAMPLE = {
  id: 'V1StGXR8Z5jdHi6BmyT',
  title: 'lookup_order',
  schema: CUSTOM_TOOL_DECLARATION_EXAMPLE,
  code: 'return { ok: true }',
  createdAt: '2026-06-01T09:14:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
} as const

/**
 * No managed CLI in the example: the catalog pins exact versions that rotate
 * with every upgrade, and an example naming one would break the spec check on
 * each bump.
 */
const SANDBOX_EXAMPLE = {
  id: 'V1StGXR8Z5jdHi6BmyT',
  name: 'data-tools',
  language: 'python',
  dependencies: ['pandas==2.2.2', 'requests'],
  cliTools: [],
  systemPackages: ['graphviz'],
  buildStatus: 'ready',
  errorCode: null,
  errorMessage: null,
  errorDetail: null,
  builtAt: '2026-06-20T14:05:40.000Z',
  createdAt: '2026-06-01T09:14:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
} as const

const CREDENTIAL_EXAMPLE = {
  id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  type: 'service_account',
  displayName: 'Zoom service account',
  description: null,
  providerId: 'zoom-service-account',
  accountId: null,
  hasServiceAccountKey: true,
  role: 'admin',
  createdAt: '2026-06-01T09:14:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
} as const

const CREDENTIAL_PROVIDER_EXAMPLE = {
  type: 'oauth',
  serviceId: 'salesforce',
  name: 'Salesforce',
  description: 'Connect to Salesforce CRM data and operations.',
  providerFamily: 'salesforce',
  available: true,
  supportsReconnect: true,
  fields: [],
  authorizationOptions: [
    { providerId: 'salesforce', label: 'Production' },
    { providerId: 'salesforce-sandbox', label: 'Sandbox' },
  ],
} as const

const SERVICE_ACCOUNT_PROVIDER_EXAMPLE = {
  type: 'service_account',
  serviceId: 'zoom-service-account',
  providerId: 'zoom-service-account',
  name: 'Zoom server-to-server app',
  description: 'Connect Zoom with a server-to-server app.',
  providerFamily: 'zoom',
  available: true,
  docsUrl: 'https://docs.sim.ai/integrations/zoom-service-account',
  requiresClientGeneratedCredentialId: false,
  fields: [
    {
      id: 'clientId',
      label: 'Client ID',
      placeholder: 'Paste the client ID',
      required: true,
      secret: false,
      multiline: false,
    },
    {
      id: 'clientSecret',
      label: 'Client secret',
      placeholder: 'Paste the client secret',
      required: true,
      secret: true,
      multiline: false,
    },
    {
      id: 'orgId',
      label: 'Account ID',
      placeholder: 'Paste the account ID',
      required: true,
      secret: false,
      multiline: false,
    },
  ],
} as const

const CREDENTIAL_CONNECTION_EXAMPLE = {
  authorizationUrl: 'https://www.sim.ai/api/auth/oauth2/authorize?draftId=draft-123',
  draftId: 'draft-123',
  expiresAt: '2026-06-20T14:17:11.000Z',
} as const

const WORKLOAD_IDENTITY_SUBJECT = 'sim:workspace:<workspaceId>:credential:<subjectId>'
const WORKLOAD_IDENTITY_SUBJECT_PROOF = '<subjectProof from Create workload identity subject>'

const WORKLOAD_IDENTITY_SUBJECT_EXAMPLE = {
  issuer: 'https://www.sim.ai/oidc/workload',
  audience: 'sts.amazonaws.com',
  subject: WORKLOAD_IDENTITY_SUBJECT,
  subjectProof: WORKLOAD_IDENTITY_SUBJECT_PROOF,
  expiresAt: '2026-06-21T14:17:11.000Z',
  subjectIssuedAt: '2026-06-20T14:17:11.000Z',
  subjectHeldUntil: '2026-07-20T14:17:11.000Z',
  keylessConfig: {
    authType: 'oidc_role',
    subject: WORKLOAD_IDENTITY_SUBJECT,
    subjectProof: WORKLOAD_IDENTITY_SUBJECT_PROOF,
  },
  requiredConfigFields: ['roleArn'],
  optionalConfigFields: ['stsRegion', 'sessionDurationSeconds', 'audience'],
} as const

const SECRET_EXAMPLE = {
  name: 'STRIPE_API_KEY',
  scope: 'workspace',
  description: 'Production billing key — rotate quarterly.',
  unredacted: false,
  role: 'admin',
  createdAt: '2026-06-01T09:14:00.000Z',
  updatedAt: '2026-06-20T14:02:11.000Z',
} as const

const VISIBLE_SECRET_EXAMPLE = {
  name: 'STAGING_BASE_URL',
  scope: 'workspace',
  description: 'Staging environment base URL.',
  unredacted: true,
  role: 'member',
  createdAt: '2026-06-03T11:30:00.000Z',
  updatedAt: '2026-06-21T08:45:09.000Z',
  value: 'https://staging.example.com',
} as const

type ResourceTag =
  | 'Meta'
  | 'Workspaces'
  | 'MCP Servers'
  | 'Skills'
  | 'Custom Tools'
  | 'Sandboxes'
  | 'Credentials'
  | 'Secrets'
  | 'Catalog'

function resourceOperation(
  tag: ResourceTag,
  operation: Omit<OpenApiOperationMetadata, 'tags' | 'success' | 'errors'> & {
    errors: readonly ErrorResponseId[]
    success: OpenApiOperationMetadata['success']
  }
): OpenApiOperationMetadata {
  const success =
    'byStatus' in operation.success
      ? {
          byStatus: Object.fromEntries(
            Object.entries(operation.success.byStatus).map(([status, metadata]) => [
              status,
              {
                ...metadata,
                headers: [...(metadata.headers ?? []), ...RATE_LIMIT_HEADERS],
              },
            ])
          ),
        }
      : {
          ...operation.success,
          headers: [...(operation.success.headers ?? []), ...RATE_LIMIT_HEADERS],
        }
  return {
    ...operation,
    tags: [tag],
    success,
  }
}

const declaredRoutes = [
  defineOpenApiRoute(
    v2ListWorkspacesContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspaceOperations.listPublic,
      operationId: 'listWorkspaces',
      summary: 'List workspaces',
      description:
        'List active workspaces available to the calling credential. Personal API keys and OAuth tokens see accessible workspaces that permit user-held API credentials; a workspace API key sees only its bound workspace. Results use cursor pagination.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Metadata for workspaces available to the credential.' },
    }),
    {
      query: documentedSchema(
        v2ListWorkspacesContract.query,
        'ListWorkspacesQuery',
        'List workspaces query',
        'Sorting and pagination controls for accessible workspaces.'
      ),
      response: documentedSchema(
        v2ListWorkspacesContract.response.schema,
        'ListWorkspacesResponse',
        'List workspaces response',
        'Metadata for workspaces available to the credential.',
        [{ data: [WORKSPACE_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetWorkspaceContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspaceOperations.readPublicDetail,
      operationId: 'getWorkspace',
      summary: 'Get workspace',
      description:
        'Get metadata for a workspace the calling credential can access. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Workspace metadata.' },
    }),
    {
      query: v2GetWorkspaceContract.query,
      params: documentedSchema(
        v2GetWorkspaceContract.params,
        'GetWorkspaceParams',
        'Get workspace path parameters',
        'Workspace selected for retrieval.'
      ),
      response: documentedSchema(
        v2GetWorkspaceContract.response.schema,
        'GetWorkspaceResponse',
        'Get workspace response',
        'Metadata for one workspace.',
        [{ data: WORKSPACE_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateWorkspaceContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspaceUpdateOperations.updateIdentity,
      operationId: 'updateWorkspace',
      summary: 'Update workspace',
      description: `Rename a workspace or change its logo. Omitted fields remain unchanged; send \`logoUrl: null\` to remove the logo. Requires workspace Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The updated workspace.' },
    }),
    {
      params: documentedSchema(
        v2UpdateWorkspaceContract.params,
        'UpdateWorkspaceParams',
        'Update workspace parameters',
        'Workspace selected for update.'
      ),
      query: v2UpdateWorkspaceContract.query,
      body: documentedSchema(
        v2UpdateWorkspaceContract.body,
        'UpdateWorkspaceBody',
        'Update workspace body',
        'The workspace fields to change.',
        [{ name: 'Platform Engineering' }]
      ),
      response: documentedSchema(
        v2UpdateWorkspaceContract.response.schema,
        'UpdateWorkspaceResponse',
        'Update workspace response',
        'The workspace after the update.',
        [{ data: { ...WORKSPACE_EXAMPLE, name: 'Platform Engineering' } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListWorkspaceMembersContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspaceOperations.listPublicMembers,
      operationId: 'listWorkspaceMembers',
      summary: 'List workspace members',
      description:
        'List effective workspace members, ordered by email, including explicit grants and inherited organization Admin access. When the organization withholds its member directory, only organization Admins see members whose access is inherited. Use each member’s `userId` for member administration. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'An email-ordered page of effective workspace members.' },
    }),
    {
      params: documentedSchema(
        v2ListWorkspaceMembersContract.params,
        'ListWorkspaceMembersParams',
        'List workspace members path parameters',
        'Workspace whose effective members should be listed.'
      ),
      query: documentedSchema(
        v2ListWorkspaceMembersContract.query,
        'ListWorkspaceMembersQuery',
        'List workspace members query',
        'Pagination controls for the member roster.'
      ),
      response: documentedSchema(
        v2ListWorkspaceMembersContract.response.schema,
        'ListWorkspaceMembersResponse',
        'List workspace members response',
        'A cursor-paginated page of effective workspace members.',
        [{ data: [WORKSPACE_MEMBER_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2SetWorkspaceMemberContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspaceMemberOperations.set,
      operationId: 'setWorkspaceMember',
      summary: 'Set workspace member',
      description: `Give a member of the workspace’s organization exactly this workspace role, without an invitation or email. Answers \`201\` when it adds them and \`200\` when they already had access, changing the role if it differs; repeating the call changes nothing and records no audit entry. Requires organization Owner or Admin access, or an organization API key with \`workspace-members:write\`; a workspace Admin who is not an organization Admin is refused. The person must already belong to the organization; anyone else is Not found. Organization Admins already hold Admin through their organization role, so setting them to Admin changes nothing and a lower role is refused. The workspace owner and billing account keep Admin, and the last explicit Admin cannot be lowered. Access managed by an identity provider’s group mapping cannot be changed here. Member workspaces return \`409\`, and retired workspaces are read-only. When access is added or changed, the person’s pending invitations stop granting this workspace. \`context\` is stored with the audit record. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description:
          'The member with their workspace role: `201` when access was added, `200` when they already had access.',
      },
    }),
    {
      params: documentedSchema(
        v2SetWorkspaceMemberContract.params,
        'SetWorkspaceMemberParams',
        'Set workspace member parameters',
        'Workspace and organization member identifiers.'
      ),
      query: v2SetWorkspaceMemberContract.query,
      body: documentedSchema(
        v2SetWorkspaceMemberContract.body,
        'SetWorkspaceMemberBody',
        'Set workspace member body',
        'The workspace role to grant and the request it fulfils.',
        [
          {
            role: 'write',
            context: {
              externalRef: 'REQ-4821',
              reason: 'Joining the finance analytics project',
              approvedBy: 'jane.doe@example.com',
              evidence: ['https://example.com/requests/4821'],
            },
          },
        ]
      ),
      response: documentedSchema(
        v2SetWorkspaceMemberContract.response.schema,
        'SetWorkspaceMemberResponse',
        'Set workspace member response',
        'The member with their workspace role.',
        [{ data: { ...WORKSPACE_MEMBER_EXAMPLE, role: 'write' } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateWorkspaceMemberContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspacePermissionOperations.update,
      operationId: 'updateWorkspaceMember',
      summary: 'Update workspace member',
      description: `Change one existing member’s workspace role. Requires workspace Admin access. Only existing members can be changed; anyone else is Not found, and people are added with Create workspace invitations. You cannot lower your own role, and organization Admins, the workspace owner, and the workspace billing account always keep Admin. Members whose organization membership an identity provider manages cannot be changed here. Requesting the role a member already holds changes nothing and records no audit entry, except that an organization Admin is refused whatever role is requested. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The member with their updated workspace role.' },
    }),
    {
      params: documentedSchema(
        v2UpdateWorkspaceMemberContract.params,
        'UpdateWorkspaceMemberParams',
        'Update workspace member parameters',
        'Workspace and member identifiers.'
      ),
      query: v2UpdateWorkspaceMemberContract.query,
      body: documentedSchema(
        v2UpdateWorkspaceMemberContract.body,
        'UpdateWorkspaceMemberBody',
        'Update workspace member body',
        'The new workspace role for this member.',
        [{ role: 'write' }]
      ),
      response: documentedSchema(
        v2UpdateWorkspaceMemberContract.response.schema,
        'UpdateWorkspaceMemberResponse',
        'Update workspace member response',
        'The member with their updated workspace role.',
        [{ data: { ...WORKSPACE_MEMBER_EXAMPLE, role: 'write' } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RemoveWorkspaceMemberContract,
    resourceOperation('Workspaces', {
      applicationOperation: workspaceMemberOperations.remove,
      operationId: 'removeWorkspaceMember',
      summary: 'Remove workspace member',
      description: `Remove a member’s workspace access, or leave the workspace by naming yourself. Removing someone else requires workspace Admin access, or an organization API key with \`workspace-members:write\` for the organization’s workspaces; any member may leave. The last explicit Admin cannot leave or be removed, organization Admins hold access through their organization role and cannot be removed here, the workspace billing account cannot be removed until billing is reassigned, and a member workspace’s member cannot be removed from it (\`409\`). Removing the workspace owner transfers ownership to the billing account. \`context\` is stored with the audit record. When this was the member’s last workspace in its organization, their organization membership and seat are removed too and all of their sessions end, since this endpoint is called with an API key or OAuth token rather than from a signed-in browser session. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'Acknowledgement that workspace access was removed.' },
    }),
    {
      params: documentedSchema(
        v2RemoveWorkspaceMemberContract.params,
        'RemoveWorkspaceMemberParams',
        'Remove workspace member parameters',
        'Workspace and member identifiers.'
      ),
      query: v2RemoveWorkspaceMemberContract.query,
      body: documentedSchema(
        v2RemoveWorkspaceMemberContract.body,
        'RemoveWorkspaceMemberBody',
        'Remove workspace member body',
        'Optional: the request this removal fulfils. The body may be omitted.',
        [{ context: { externalRef: 'REQ-4822', reason: 'Left the project' } }]
      ),
      response: documentedSchema(
        v2RemoveWorkspaceMemberContract.response.schema,
        'RemoveWorkspaceMemberResponse',
        'Remove workspace member response',
        'Acknowledgement that workspace access was removed.',
        [{ data: { userId: 'user-123', deleted: true, organizationMembershipRemoved: false } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListMcpServersContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.list,
      operationId: 'listMcpServers',
      summary: 'List MCP servers',
      description:
        'List external MCP servers registered in the workspace. Request-header values and OAuth secrets are omitted. Connection metadata remains at registration defaults until List MCP server tools performs discovery. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'MCP servers registered in the workspace.' },
    }),
    {
      query: documentedSchema(
        v2ListMcpServersContract.query,
        'ListMcpServersQuery',
        'List MCP servers query',
        'Workspace, search, sorting, and pagination controls for MCP servers.'
      ),
      response: documentedSchema(
        v2ListMcpServersContract.response.schema,
        'ListMcpServersResponse',
        'List MCP servers response',
        'MCP servers registered in the workspace.',
        [{ data: [MCP_SERVER_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.create,
      operationId: 'createMcpServer',
      summary: 'Create MCP server',
      description:
        'Register an external MCP server without establishing a tool connection; registration may probe its authentication method. A duplicate URL returns `409`; use Update MCP server to change the registration. It stays disconnected until List MCP server tools succeeds. Requires workspace write access.',
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The MCP server was registered.' },
    }),
    {
      query: v2CreateMcpServerContract.query,
      body: documentedSchema(
        v2CreateMcpServerContract.body,
        'CreateMcpServerRequest',
        'Create MCP server request',
        'Configuration for a new MCP server.',
        [
          {
            workspaceId: WORKSPACE_ID,
            name: 'Docs server',
            url: 'https://mcp.example.com/sse',
            authType: 'headers',
            headers: { Authorization: 'Bearer YOUR_TOKEN' },
          },
        ]
      ),
      response: documentedSchema(
        v2CreateMcpServerContract.response.schema,
        'CreateMcpServerResponse',
        'Create MCP server response',
        'The registered MCP server without write-only credentials.',
        [{ data: MCP_SERVER_REGISTERED_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.read,
      operationId: 'getMcpServer',
      summary: 'Get MCP server',
      description:
        'Get a registered external MCP server. Request-header values and OAuth client secrets are omitted. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The MCP server.' },
    }),
    {
      params: documentedSchema(
        v2GetMcpServerContract.params,
        'GetMcpServerParams',
        'Get MCP server path parameters',
        'MCP server selected for retrieval.'
      ),
      query: documentedSchema(
        v2GetMcpServerContract.query,
        'GetMcpServerQuery',
        'Get MCP server query',
        'Workspace scope for the MCP server.'
      ),
      response: documentedSchema(
        v2GetMcpServerContract.response.schema,
        'GetMcpServerResponse',
        'Get MCP server response',
        'One MCP server without write-only credentials.',
        [{ data: MCP_SERVER_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.update,
      operationId: 'updateMcpServer',
      summary: 'Update MCP server',
      description:
        'Update an external MCP server. Omitted fields remain unchanged unless a field specifies otherwise. Authentication changes revoke its stored OAuth grant and reset connection metadata; use List MCP server tools to reconnect. The endpoint URL is immutable. Requires workspace write access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The updated MCP server.' },
    }),
    {
      query: v2UpdateMcpServerContract.query,
      params: documentedSchema(
        v2UpdateMcpServerContract.params,
        'UpdateMcpServerParams',
        'Update MCP server path parameters',
        'MCP server selected for update.'
      ),
      body: documentedSchema(
        v2UpdateMcpServerContract.body,
        'UpdateMcpServerRequest',
        'Update MCP server request',
        'MCP server fields to change; omitted fields retain their stored values.',
        [{ workspaceId: WORKSPACE_ID, enabled: false }]
      ),
      response: documentedSchema(
        v2UpdateMcpServerContract.response.schema,
        'UpdateMcpServerResponse',
        'Update MCP server response',
        'The updated MCP server.',
        [{ data: { ...MCP_SERVER_EXAMPLE, enabled: false } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.delete,
      operationId: 'deleteMcpServer',
      summary: 'Delete MCP server',
      description:
        'Remove an external MCP server and revoke its OAuth tokens. Workflow blocks retain references to its tools, but those tools can no longer be called. Requires workspace write access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The MCP server was deleted.' },
    }),
    {
      params: documentedSchema(
        v2DeleteMcpServerContract.params,
        'DeleteMcpServerParams',
        'Delete MCP server path parameters',
        'MCP server selected for deletion.'
      ),
      query: documentedSchema(
        v2DeleteMcpServerContract.query,
        'DeleteMcpServerQuery',
        'Delete MCP server query',
        'Workspace scope for the MCP server.'
      ),
      response: documentedSchema(
        v2DeleteMcpServerContract.response.schema,
        'DeleteMcpServerResponse',
        'Delete MCP server response',
        'Acknowledgement that the MCP server was deleted.',
        [{ data: { id: MCP_SERVER_EXAMPLE.id, deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListMcpServerToolsContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.discoverTools,
      operationId: 'listMcpServerTools',
      summary: 'List MCP server tools',
      description: `Discover tools on an enabled external MCP server and update connection metadata. Discovery is bounded by 1,000 tools, 5 MiB, 50 upstream pages, and 60 seconds; limits or later-page failures can return an unmarked partial inventory. Results are unpaginated and may be cached; \`refresh=true\` requests fresh discovery. Invalid OAuth returns \`409\` with \`MCP_SERVER_REAUTHORIZATION_REQUIRED\`; reauthorize in the browser. Disabled servers, servers requiring a managed Credential Group connection, a stored URL the egress policy refuses (\`MCP_SERVER_URL_NOT_ALLOWED\`), and a config referencing environment variables that are not set (\`MCP_SERVER_ENV_VARS_MISSING\`) return \`409\`; unavailable servers return \`503\`. Requires workspace read access. ${HEAD_MIRRORS_GET} ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description:
          'Tools discovered so far. Limits or later-page failures can leave the inventory incomplete; the response has no truncation indicator or pagination.',
      },
    }),
    {
      params: documentedSchema(
        v2ListMcpServerToolsContract.params,
        'ListMcpServerToolsParams',
        'List MCP server tools path parameters',
        'MCP server whose tools should be listed.'
      ),
      query: documentedSchema(
        v2ListMcpServerToolsContract.query,
        'ListMcpServerToolsQuery',
        'List MCP server tools query',
        'Workspace scope and cache control for tool discovery.'
      ),
      response: documentedSchema(
        v2ListMcpServerToolsContract.response.schema,
        'ListMcpServerToolsResponse',
        'List MCP server tools response',
        'Tools discovered so far. Limits or later-page failures can leave the inventory incomplete; the response has no truncation indicator or pagination.',
        [{ data: [MCP_TOOL_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListSkillsContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.list,
      operationId: 'listSkills',
      summary: 'List skills',
      description:
        'List workspace and built-in skills with cursor pagination. Built-in skills are read-only. Skill bodies are omitted; use Get skill to read content. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Skills available in the workspace.' },
    }),
    {
      query: documentedSchema(
        v2ListSkillsContract.query,
        'ListSkillsQuery',
        'List skills query',
        'Workspace, search, and sorting controls for skills.'
      ),
      response: documentedSchema(
        v2ListSkillsContract.response.schema,
        'ListSkillsResponse',
        'List skills response',
        'Skill summaries available in the workspace.',
        [{ data: [SKILL_SUMMARY_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateSkillContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.create,
      operationId: 'createSkill',
      summary: 'Create skill',
      description: `Create a workspace skill with a unique kebab-case name that is not reserved by a built-in skill. Requires workspace write access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The skill was created.' },
    }),
    {
      query: v2CreateSkillContract.query,
      body: documentedSchema(
        v2CreateSkillContract.body,
        'CreateSkillRequest',
        'Create skill request',
        'Definition of a new skill.',
        [
          {
            workspaceId: WORKSPACE_ID,
            name: SKILL_EXAMPLE.name,
            description: SKILL_EXAMPLE.description,
            content: SKILL_EXAMPLE.content,
          },
        ]
      ),
      response: documentedSchema(
        v2CreateSkillContract.response.schema,
        'CreateSkillResponse',
        'Create skill response',
        'The created skill including its content.',
        [{ data: SKILL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetSkillContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.read,
      operationId: 'getSkill',
      summary: 'Get skill',
      description:
        'Get a workspace or built-in skill, including its full instructions. Built-in skills are read-only. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The skill.' },
    }),
    {
      params: documentedSchema(
        v2GetSkillContract.params,
        'GetSkillParams',
        'Get skill path parameters',
        'Skill selected for retrieval.'
      ),
      query: documentedSchema(
        v2GetSkillContract.query,
        'GetSkillQuery',
        'Get skill query',
        'Workspace scope for the skill.'
      ),
      response: documentedSchema(
        v2GetSkillContract.response.schema,
        'GetSkillResponse',
        'Get skill response',
        'One skill including its full content.',
        [{ data: SKILL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateSkillContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.update,
      operationId: 'updateSkill',
      summary: 'Update skill',
      description: `Update a workspace skill. Omitted fields remain unchanged. Requires skill editor or workspace Admin access; workspace write access alone does not grant editor access. Built-in skills cannot be changed. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The updated skill.' },
    }),
    {
      query: v2UpdateSkillContract.query,
      params: documentedSchema(
        v2UpdateSkillContract.params,
        'UpdateSkillParams',
        'Update skill path parameters',
        'Skill selected for update.'
      ),
      body: documentedSchema(
        v2UpdateSkillContract.body,
        'UpdateSkillRequest',
        'Update skill request',
        'Skill fields to change; at least one editable field is required.',
        [{ workspaceId: WORKSPACE_ID, description: 'Updated refund guidance' }]
      ),
      response: documentedSchema(
        v2UpdateSkillContract.response.schema,
        'UpdateSkillResponse',
        'Update skill response',
        'The updated skill including its full content.',
        [{ data: { ...SKILL_EXAMPLE, description: 'Updated refund guidance' } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteSkillContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.delete,
      operationId: 'deleteSkill',
      summary: 'Delete skill',
      description: `Delete a workspace skill. Requires skill editor or workspace Admin access. Built-in skills cannot be deleted. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The skill was deleted.' },
    }),
    {
      params: documentedSchema(
        v2DeleteSkillContract.params,
        'DeleteSkillParams',
        'Delete skill path parameters',
        'Skill selected for deletion.'
      ),
      query: documentedSchema(
        v2DeleteSkillContract.query,
        'DeleteSkillQuery',
        'Delete skill query',
        'Workspace scope for the skill.'
      ),
      response: documentedSchema(
        v2DeleteSkillContract.response.schema,
        'DeleteSkillResponse',
        'Delete skill response',
        'Acknowledgement that the skill was deleted.',
        [{ data: { id: SKILL_EXAMPLE.id, deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListSkillEditorsContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.listEditors,
      operationId: 'listSkillEditors',
      summary: 'List skill editors',
      description:
        'List explicit skill editors and workspace Admins with cursor pagination. Built-in skills return an empty list. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Users who can edit the skill.' },
    }),
    {
      params: documentedSchema(
        v2ListSkillEditorsContract.params,
        'ListSkillEditorsParams',
        'List skill editors path parameters',
        'Skill whose editor roster should be listed.'
      ),
      query: documentedSchema(
        v2ListSkillEditorsContract.query,
        'ListSkillEditorsQuery',
        'List skill editors query',
        'Workspace, sorting, and pagination controls for the editor roster.'
      ),
      response: documentedSchema(
        v2ListSkillEditorsContract.response.schema,
        'ListSkillEditorsResponse',
        'List skill editors response',
        'Identity fields for users who can edit the skill.',
        [{ data: [SKILL_EDITOR_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GrantSkillEditorContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.grantEditor,
      operationId: 'grantSkillEditor',
      summary: 'Grant skill editor',
      description: `Grant skill editor access to a current workspace member by email. Requires an existing skill editor or workspace Admin. Workspace Admins already have derived access and cannot receive explicit grants. Existing grants return \`200\`; new grants return \`201\`. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: {
        byStatus: {
          200: { description: 'The workspace member was already a skill editor.' },
          201: { description: 'The skill editor grant was created.' },
        },
      },
    }),
    {
      query: v2GrantSkillEditorContract.query,
      params: documentedSchema(
        v2GrantSkillEditorContract.params,
        'GrantSkillEditorParams',
        'Grant skill editor path parameters',
        'Skill whose editor roster should be changed.'
      ),
      body: documentedSchema(
        v2GrantSkillEditorContract.body,
        'GrantSkillEditorRequest',
        'Grant skill editor request',
        'Workspace scope and email of the member to grant.',
        [{ workspaceId: WORKSPACE_ID, email: SKILL_EDITOR_EXAMPLE.email }]
      ),
      response: documentedSchema(
        v2GrantSkillEditorContract.response.schema,
        'GrantSkillEditorResponse',
        'Grant skill editor response',
        'Identity fields for the editor.',
        [{ data: SKILL_EDITOR_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2RevokeSkillEditorContract,
    resourceOperation('Skills', {
      applicationOperation: skillOperations.revokeEditor,
      operationId: 'revokeSkillEditor',
      summary: 'Revoke skill editor',
      description: `Revoke an explicit skill editor grant by email. Requires an existing skill editor or workspace Admin. Workspace Admins have derived access that cannot be revoked. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The explicit editor grant was revoked.' },
    }),
    {
      params: documentedSchema(
        v2RevokeSkillEditorContract.params,
        'RevokeSkillEditorParams',
        'Revoke skill editor path parameters',
        'Skill whose editor roster should be changed.'
      ),
      query: documentedSchema(
        v2RevokeSkillEditorContract.query,
        'RevokeSkillEditorQuery',
        'Revoke skill editor query',
        'Workspace scope and email whose explicit grant should be revoked.'
      ),
      response: documentedSchema(
        v2RevokeSkillEditorContract.response.schema,
        'RevokeSkillEditorResponse',
        'Revoke skill editor response',
        'Acknowledgement that the explicit editor grant was revoked.',
        [{ data: { email: SKILL_EDITOR_EXAMPLE.email, revoked: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListCustomToolsContract,
    resourceOperation('Custom Tools', {
      applicationOperation: customToolOperations.list,
      operationId: 'listCustomTools',
      summary: 'List custom tools',
      description:
        'List code-backed custom tools in the workspace with cursor pagination. Each entry includes its declaration and implementation. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Custom tools defined in the workspace.' },
    }),
    {
      query: documentedSchema(
        v2ListCustomToolsContract.query,
        'ListCustomToolsQuery',
        'List custom tools query',
        'Workspace, search, and sorting controls for custom tools.'
      ),
      response: documentedSchema(
        v2ListCustomToolsContract.response.schema,
        'ListCustomToolsResponse',
        'List custom tools response',
        'Custom tools defined in the workspace.',
        [{ data: [CUSTOM_TOOL_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateCustomToolContract,
    resourceOperation('Custom Tools', {
      applicationOperation: customToolOperations.create,
      operationId: 'createCustomTool',
      summary: 'Create custom tool',
      description:
        'Create a code-backed custom tool. Its title must be unique within the workspace because tools resolve by title at call time. Requires workspace write access.',
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The custom tool was created.' },
    }),
    {
      query: v2CreateCustomToolContract.query,
      body: documentedSchema(
        v2CreateCustomToolContract.body,
        'CreateCustomToolRequest',
        'Create custom tool request',
        'Definition and implementation of a new custom tool.',
        [
          {
            workspaceId: WORKSPACE_ID,
            title: CUSTOM_TOOL_EXAMPLE.title,
            schema: CUSTOM_TOOL_EXAMPLE.schema,
            code: CUSTOM_TOOL_EXAMPLE.code,
          },
        ]
      ),
      response: documentedSchema(
        v2CreateCustomToolContract.response.schema,
        'CreateCustomToolResponse',
        'Create custom tool response',
        'The created custom tool.',
        [{ data: CUSTOM_TOOL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetCustomToolContract,
    resourceOperation('Custom Tools', {
      applicationOperation: customToolOperations.read,
      operationId: 'getCustomTool',
      summary: 'Get custom tool',
      description:
        'Get a custom tool’s declaration and code by identifier, scoped to its workspace. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The custom tool.' },
    }),
    {
      params: documentedSchema(
        v2GetCustomToolContract.params,
        'GetCustomToolParams',
        'Get custom tool path parameters',
        'Custom tool selected for retrieval.'
      ),
      query: documentedSchema(
        v2GetCustomToolContract.query,
        'GetCustomToolQuery',
        'Get custom tool query',
        'Workspace scope for the custom tool.'
      ),
      response: documentedSchema(
        v2GetCustomToolContract.response.schema,
        'GetCustomToolResponse',
        'Get custom tool response',
        'One custom tool.',
        [{ data: CUSTOM_TOOL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateCustomToolContract,
    resourceOperation('Custom Tools', {
      applicationOperation: customToolOperations.update,
      operationId: 'updateCustomTool',
      summary: 'Update custom tool',
      description:
        'Update a custom tool. Omitted fields remain unchanged; supplied schemas and code replace the stored versions. Titles must remain unique within the workspace. Requires workspace write access.',
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The updated custom tool.' },
    }),
    {
      query: v2UpdateCustomToolContract.query,
      params: documentedSchema(
        v2UpdateCustomToolContract.params,
        'UpdateCustomToolParams',
        'Update custom tool path parameters',
        'Custom tool selected for update.'
      ),
      body: documentedSchema(
        v2UpdateCustomToolContract.body,
        'UpdateCustomToolRequest',
        'Update custom tool request',
        'Custom tool fields to change; at least one editable field is required.',
        [{ workspaceId: WORKSPACE_ID, code: 'return { ok: false }' }]
      ),
      response: documentedSchema(
        v2UpdateCustomToolContract.response.schema,
        'UpdateCustomToolResponse',
        'Update custom tool response',
        'The updated custom tool.',
        [{ data: { ...CUSTOM_TOOL_EXAMPLE, code: 'return { ok: false }' } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteCustomToolContract,
    resourceOperation('Custom Tools', {
      applicationOperation: customToolOperations.delete,
      operationId: 'deleteCustomTool',
      summary: 'Delete custom tool',
      description:
        'Delete a custom tool. Agent blocks retain their configuration but can no longer call the deleted tool. Requires workspace write access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The custom tool was deleted.' },
    }),
    {
      params: documentedSchema(
        v2DeleteCustomToolContract.params,
        'DeleteCustomToolParams',
        'Delete custom tool path parameters',
        'Custom tool selected for deletion.'
      ),
      query: documentedSchema(
        v2DeleteCustomToolContract.query,
        'DeleteCustomToolQuery',
        'Delete custom tool query',
        'Workspace scope for the custom tool.'
      ),
      response: documentedSchema(
        v2DeleteCustomToolContract.response.schema,
        'DeleteCustomToolResponse',
        'Delete custom tool response',
        'Acknowledgement that the custom tool was deleted.',
        [{ data: { id: CUSTOM_TOOL_EXAMPLE.id, deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListSandboxesContract,
    resourceOperation('Sandboxes', {
      applicationOperation: sandboxOperations.list,
      operationId: 'listSandboxes',
      summary: 'List sandboxes',
      description:
        'List reusable dependency environments for Function blocks, including language packages, managed CLIs, and system packages. Requires workspace read access. Existing sandboxes remain visible after a plan downgrade.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Sandboxes defined in the workspace.' },
    }),
    {
      query: documentedSchema(
        v2ListSandboxesContract.query,
        'ListSandboxesQuery',
        'List sandboxes query',
        'Workspace, search, sorting, and paging controls for sandboxes.'
      ),
      response: documentedSchema(
        v2ListSandboxesContract.response.schema,
        'ListSandboxesResponse',
        'List sandboxes response',
        'Sandboxes defined in the workspace.',
        [{ data: [SANDBOX_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateSandboxContract,
    resourceOperation('Sandboxes', {
      applicationOperation: sandboxOperations.create,
      operationId: 'createSandbox',
      summary: 'Create sandbox',
      description: `Create a uniquely named dependency environment. Requires workspace Admin access and a configured remote Function runtime. With billing enabled, Max or Enterprise is required unless deployment entitlement overrides it; billing-disabled deployments require sandbox entitlement. Poll Get sandbox for \`buildStatus\`; \`null\` means no image build is needed. Invalid dependencies return \`400\` with field details. Creates and updates share a rate limit; respect \`Retry-After\`. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        description:
          'The sandbox was created; a build is scheduled where the deployment prebuilds images.',
      },
    }),
    {
      query: v2CreateSandboxContract.query,
      body: documentedSchema(
        v2CreateSandboxContract.body,
        'CreateSandboxRequest',
        'Create sandbox request',
        'Name, language, and dependency set of a new sandbox.',
        [
          {
            workspaceId: WORKSPACE_ID,
            name: SANDBOX_EXAMPLE.name,
            language: SANDBOX_EXAMPLE.language,
            dependencies: SANDBOX_EXAMPLE.dependencies,
            systemPackages: SANDBOX_EXAMPLE.systemPackages,
          },
        ]
      ),
      response: documentedSchema(
        v2CreateSandboxContract.response.schema,
        'CreateSandboxResponse',
        'Create sandbox response',
        'The created sandbox. `buildStatus` is `pending` while an image builds and `null` where nothing is built.',
        [{ data: { ...SANDBOX_EXAMPLE, buildStatus: 'pending', builtAt: null } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetSandboxContract,
    resourceOperation('Sandboxes', {
      applicationOperation: sandboxOperations.read,
      operationId: 'getSandbox',
      summary: 'Get sandbox',
      description:
        'Get a sandbox’s dependency configuration, current build state, and any build failure. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The sandbox.' },
    }),
    {
      params: documentedSchema(
        v2GetSandboxContract.params,
        'GetSandboxParams',
        'Get sandbox path parameters',
        'Sandbox selected for retrieval.'
      ),
      query: documentedSchema(
        v2GetSandboxContract.query,
        'GetSandboxQuery',
        'Get sandbox query',
        'Workspace scope for the sandbox.'
      ),
      response: documentedSchema(
        v2GetSandboxContract.response.schema,
        'GetSandboxResponse',
        'Get sandbox response',
        'One sandbox.',
        [{ data: SANDBOX_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateSandboxContract,
    resourceOperation('Sandboxes', {
      applicationOperation: sandboxOperations.update,
      operationId: 'updateSandbox',
      summary: 'Update sandbox',
      description: `Update a sandbox; omitted fields stay unchanged and supplied lists replace their contents. Dependency changes may start a build; resending a failed specification retries it. \`buildStatus: null\` means no image build is needed. Requires workspace Admin access and a configured remote Function runtime. With billing enabled, Max or Enterprise is required unless deployment entitlement overrides it; billing-disabled deployments require sandbox entitlement. Creates and updates share a rate limit; respect \`Retry-After\`. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The updated sandbox.' },
    }),
    {
      query: v2UpdateSandboxContract.query,
      params: documentedSchema(
        v2UpdateSandboxContract.params,
        'UpdateSandboxParams',
        'Update sandbox path parameters',
        'Sandbox selected for update.'
      ),
      body: documentedSchema(
        v2UpdateSandboxContract.body,
        'UpdateSandboxRequest',
        'Update sandbox request',
        'Sandbox fields to change; at least one editable field is required.',
        [{ workspaceId: WORKSPACE_ID, dependencies: ['pandas==2.2.2', 'requests', 'pyarrow'] }]
      ),
      response: documentedSchema(
        v2UpdateSandboxContract.response.schema,
        'UpdateSandboxResponse',
        'Update sandbox response',
        'The updated sandbox. `buildStatus` is `pending` while an image rebuilds and `null` where nothing is built.',
        [
          {
            data: {
              ...SANDBOX_EXAMPLE,
              dependencies: ['pandas==2.2.2', 'requests', 'pyarrow'],
              buildStatus: 'pending',
              builtAt: null,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteSandboxContract,
    resourceOperation('Sandboxes', {
      applicationOperation: sandboxOperations.delete,
      operationId: 'deleteSandbox',
      summary: 'Delete sandbox',
      description: `Delete a sandbox. Function blocks using it fail until reconfigured. Requires workspace Admin access and sandbox entitlement: with billing enabled, Max or Enterprise is required unless deployment entitlement overrides it; billing-disabled deployments require sandbox entitlement. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The sandbox was deleted.' },
    }),
    {
      params: documentedSchema(
        v2DeleteSandboxContract.params,
        'DeleteSandboxParams',
        'Delete sandbox path parameters',
        'Sandbox selected for deletion.'
      ),
      query: documentedSchema(
        v2DeleteSandboxContract.query,
        'DeleteSandboxQuery',
        'Delete sandbox query',
        'Workspace scope for the sandbox.'
      ),
      response: documentedSchema(
        v2DeleteSandboxContract.response.schema,
        'DeleteSandboxResponse',
        'Delete sandbox response',
        'Acknowledgement that the sandbox was deleted.',
        [{ data: { id: SANDBOX_EXAMPLE.id, deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListCredentialsContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.listConnections,
      operationId: 'listCredentials',
      summary: 'List credentials',
      description:
        'List OAuth and service-account connections visible to the caller. Requires workspace read access. Stored tokens, keys, and service-account payloads are omitted.',
      errors: RESOURCE_ERRORS,
      success: { description: 'Credentials visible to the caller.' },
    }),
    {
      query: documentedSchema(
        v2ListCredentialsContract.query,
        'ListCredentialsQuery',
        'List credentials query',
        'Workspace, type, provider, search, and sorting controls for credentials.'
      ),
      response: documentedSchema(
        v2ListCredentialsContract.response.schema,
        'ListCredentialsResponse',
        'List credentials response',
        'Credential metadata visible to the caller.',
        [{ data: [CREDENTIAL_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListCredentialProvidersContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.listProviders,
      operationId: 'listCredentialProviders',
      summary: 'List credential providers',
      description: `List OAuth and service-account connection methods and their availability. OAuth options provide provider IDs for browser connections; service-account methods declare required fields and write-only secrets. Supports provider-name search. ${FULL_SET_LIST}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'Credential provider catalog with caller-specific availability.' },
    }),
    {
      query: documentedSchema(
        v2ListCredentialProvidersContract.query,
        'ListCredentialProvidersQuery',
        'List credential providers query',
        'Workspace and optional provider-name search used to filter caller-specific availability.'
      ),
      response: documentedSchema(
        v2ListCredentialProvidersContract.response.schema,
        'ListCredentialProvidersResponse',
        'List credential providers response',
        'OAuth and service-account connection methods.',
        [
          {
            data: [CREDENTIAL_PROVIDER_EXAMPLE, SERVICE_ACCOUNT_PROVIDER_EXAMPLE],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateServiceAccountCredentialContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.createServiceAccount,
      operationId: 'createServiceAccountCredential',
      summary: 'Create service-account credential',
      description: `Verify and store a service-account credential. Use the fields from List credential providers, encoded as a JSON object string in \`credentials\`. For a keyless AWS, Databricks, Snowflake, Microsoft app, or Google Cloud credential, call Create workload identity subject first, configure the cloud to trust it, then send its \`keylessConfig\` as \`serviceAccountJson\`. A refused keyless credential names its cause in \`details.code\`: \`409\` for \`WORKLOAD_IDENTITY_SUBJECT_IN_USE\` or \`WORKLOAD_IDENTITY_SUBJECT_UNVERIFIABLE\`, otherwise \`400\`, such as \`WORKLOAD_IDENTITY_PROOF_EXPIRED\` (renew the proof by passing the subject to Create workload identity subject). Requires workspace write access. A matching source returns the existing credential with \`200\`; creation returns \`201\`. Stored secrets are omitted from the response. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: {
        byStatus: {
          200: { description: 'An existing credential matched the verified source.' },
          201: { description: 'The service-account credential was created.' },
        },
      },
    }),
    {
      query: v2CreateServiceAccountCredentialContract.query,
      body: documentedSchema(
        v2CreateServiceAccountCredentialContract.body,
        'CreateServiceAccountCredentialRequest',
        'Create service-account credential request',
        'Provider identifier, optional display metadata, and a write-only JSON object string containing the fields declared by provider discovery.',
        [
          {
            workspaceId: WORKSPACE_ID,
            type: 'service_account',
            providerId: 'zoom-service-account',
            displayName: 'Zoom automation',
            credentials:
              '{"clientId":"YOUR_CLIENT_ID","clientSecret":"YOUR_CLIENT_SECRET","orgId":"YOUR_ACCOUNT_ID"}',
          },
          {
            workspaceId: WORKSPACE_ID,
            type: 'service_account',
            providerId: 'aws-service-account',
            displayName: 'AWS production (keyless)',
            credentials: JSON.stringify({
              serviceAccountJson: JSON.stringify({
                authType: 'oidc_role',
                roleArn: 'arn:aws:iam::123456789012:role/SimWorkflows',
                subject: WORKLOAD_IDENTITY_SUBJECT_EXAMPLE.subject,
                subjectProof: WORKLOAD_IDENTITY_SUBJECT_EXAMPLE.subjectProof,
              }),
            }),
          },
        ]
      ),
      response: documentedSchema(
        v2CreateServiceAccountCredentialContract.response.schema,
        'CreateServiceAccountCredentialResponse',
        'Create service-account credential response',
        'Verified credential metadata without secret material.',
        [{ data: CREDENTIAL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateCredentialConnectionContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.createConnection,
      operationId: 'createCredentialConnection',
      summary: 'Create credential connection',
      description: `Create a short-lived browser URL to connect an OAuth provider or reconnect a credential. Requires workspace write access; reconnecting also requires credential Admin access. Open the URL, sign in as the acting user, complete provider authorization, then refresh List credentials. QuickBooks requires caller-managed \`oauthClientConfig\` for either flow. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'A short-lived browser authorization URL.' },
    }),
    {
      query: v2CreateCredentialConnectionContract.query,
      body: documentedSchema(
        v2CreateCredentialConnectionContract.body,
        'CreateCredentialConnectionBody',
        'Create credential connection body',
        'Provide workspaceId for every flow. For a new connection, send providerId and displayName; for a reconnect, send credentialId and retain the existing name. QuickBooks also requires oauthClientConfig for either flow; omit it for other providers.',
        [
          { workspaceId: WORKSPACE_ID, providerId: 'slack', displayName: 'Support Slack' },
          { workspaceId: WORKSPACE_ID, credentialId: CREDENTIAL_EXAMPLE.id },
          {
            workspaceId: WORKSPACE_ID,
            providerId: 'quickbooks',
            displayName: 'Accounting',
            oauthClientConfig: {
              clientId: 'YOUR_INTUIT_CLIENT_ID',
              clientSecret: 'YOUR_INTUIT_CLIENT_SECRET',
              environment: 'sandbox',
              webhookVerifierToken: 'YOUR_WEBHOOK_VERIFIER_TOKEN',
            },
          },
        ]
      ),
      response: documentedSchema(
        v2CreateCredentialConnectionContract.response.schema,
        'CreateCredentialConnectionResponse',
        'Create credential connection response',
        'Short-lived Sim browser entrypoint and its expiry.',
        [{ data: CREDENTIAL_CONNECTION_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateCredentialWorkloadIdentitySubjectContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.prepareWorkloadIdentity,
      operationId: 'createCredentialWorkloadIdentitySubject',
      summary: 'Create workload identity subject',
      description: `Start a keyless credential. Returns the issuer, audience, and a new subject to configure in the cloud's trust policy (or, when \`subject\` names one Sim is holding for you, that same subject with a renewed proof), plus \`keylessConfig\`: a prefilled \`serviceAccountJson\` whose \`subjectProof\` is valid for 24 hours and only for the requesting user. Sim holds the subject for you until \`subjectHeldUntil\` (30 days, restarted by each renewal) unless a credential saves it first; pass it back as \`subject\` to renew the proof without changing the subject, so a trust policy that takes days to apply still matches. Sim holds up to 20 unsaved subjects per person and provider in a workspace; issuing more drops the one shown least recently. Add the \`requiredConfigFields\`, then call Create service-account credential with the same \`providerId\`; Sim verifies the trust while saving. The returned \`audience\` is the default; set \`audience\` in \`keylessConfig\` to have Sim sign tokens for your own value instead, and trust that value in the cloud. Google Cloud has no fixed default: it is the credential's own pool provider. Without keyless support the deployment returns \`400\` with \`details.code\` \`WORKLOAD_IDENTITY_NOT_CONFIGURED\`. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'A subject and proof for one new keyless credential.' },
    }),
    {
      query: v2CreateCredentialWorkloadIdentitySubjectContract.query,
      body: documentedSchema(
        v2CreateCredentialWorkloadIdentitySubjectContract.body,
        'CreateCredentialWorkloadIdentitySubjectRequest',
        'Create workload identity subject request',
        'Workspace that will own the keyless credential, the service-account provider it will be created under, and optionally a held subject whose proof to renew.',
        [
          { workspaceId: WORKSPACE_ID, providerId: 'aws-service-account' },
          {
            workspaceId: WORKSPACE_ID,
            providerId: 'aws-service-account',
            subject: WORKLOAD_IDENTITY_SUBJECT,
          },
        ]
      ),
      response: documentedSchema(
        v2CreateCredentialWorkloadIdentitySubjectContract.response.schema,
        'CreateCredentialWorkloadIdentitySubjectResponse',
        'Create workload identity subject response',
        'Trust values to configure in the cloud, and the proof to submit when creating the credential.',
        [{ data: WORKLOAD_IDENTITY_SUBJECT_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteCredentialContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.delete,
      operationId: 'deleteCredential',
      summary: 'Disconnect credential',
      description: `Disconnect an OAuth or service-account credential and clear its stored workflow, deployment, paused-run, knowledge-connector, and webhook references. Requires credential Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The credential was disconnected.' },
    }),
    {
      params: documentedSchema(
        v2DeleteCredentialContract.params,
        'DeleteCredentialParams',
        'Disconnect credential path parameters',
        'Credential selected for disconnection.'
      ),
      query: documentedSchema(
        v2DeleteCredentialContract.query,
        'DeleteCredentialQuery',
        'Disconnect credential query',
        'Workspace expected to own the credential.'
      ),
      response: documentedSchema(
        v2DeleteCredentialContract.response.schema,
        'DeleteCredentialResponse',
        'Disconnect credential response',
        'Acknowledgement that the credential was disconnected.',
        [{ data: { id: CREDENTIAL_EXAMPLE.id, deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListSecretsContract,
    resourceOperation('Secrets', {
      applicationOperation: secretOperations.list,
      operationId: 'listSecrets',
      summary: 'List secrets',
      description: `List workspace secrets visible to the caller and caller-owned personal secrets. Only workspace secrets marked \`unredacted\` can include values; every other entry contains metadata only. Requires workspace read access. Personal secrets belong to the caller across workspaces. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'Secret metadata visible to the caller.' },
    }),
    {
      query: documentedSchema(
        v2ListSecretsContract.query,
        'ListSecretsQuery',
        'List secrets query',
        'Workspace, ownership scope, search, and sorting controls for secrets.'
      ),
      response: documentedSchema(
        v2ListSecretsContract.response.schema,
        'ListSecretsResponse',
        'List secrets response',
        'Secret metadata visible to the caller; visible (unredacted) workspace secrets carry their value.',
        [{ data: [SECRET_EXAMPLE, VISIBLE_SECRET_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2SetSecretContract,
    resourceOperation('Secrets', {
      applicationOperation: secretOperations.set,
      operationId: 'setSecret',
      summary: 'Set secret',
      description: `Create or replace a workspace or caller-owned personal secret. New workspace secrets require workspace write access; existing ones require workspace Admin or secret Admin access. Omit \`value\` to update an existing workspace secret’s metadata; a missing secret returns \`404\`. Personal secrets always require \`value\`. This operation returns metadata only; List secrets can reveal permitted workspace values marked \`unredacted\`. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: {
        byStatus: {
          200: {
            description:
              'The existing secret value was replaced, or its metadata was updated in place.',
          },
          201: { description: 'The secret was created.' },
        },
      },
    }),
    {
      query: v2SetSecretContract.query,
      params: documentedSchema(
        v2SetSecretContract.params,
        'SetSecretParams',
        'Set secret path parameters',
        'Secret name selected for creation or replacement.'
      ),
      body: documentedSchema(
        v2SetSecretContract.body,
        'SetSecretRequest',
        'Set secret request',
        'Ownership scope and write-only value for the secret. A workspace secret may instead send description or unredacted alone, without a value.',
        [
          {
            workspaceId: WORKSPACE_ID,
            scope: SECRET_EXAMPLE.scope,
            value: 'YOUR_SECRET_VALUE',
          },
          {
            workspaceId: WORKSPACE_ID,
            scope: 'workspace',
            unredacted: false,
          },
        ]
      ),
      response: documentedSchema(
        v2SetSecretContract.response.schema,
        'SetSecretResponse',
        'Set secret response',
        'Metadata for the created or replaced secret without its value.',
        [{ data: SECRET_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteSecretContract,
    resourceOperation('Secrets', {
      applicationOperation: secretOperations.delete,
      operationId: 'deleteSecret',
      summary: 'Delete secret',
      description: `Delete a workspace or caller-owned personal secret without returning its value. Workspace secrets require workspace Admin or secret Admin access. Deleting a personal secret removes it for the caller across all workspaces. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The secret was deleted.' },
    }),
    {
      params: documentedSchema(
        v2DeleteSecretContract.params,
        'DeleteSecretParams',
        'Delete secret path parameters',
        'Secret name selected for deletion.'
      ),
      query: documentedSchema(
        v2DeleteSecretContract.query,
        'DeleteSecretQuery',
        'Delete secret query',
        'Workspace and ownership scope for the secret.'
      ),
      response: documentedSchema(
        v2DeleteSecretContract.response.schema,
        'DeleteSecretResponse',
        'Delete secret response',
        'Acknowledgement that the secret was deleted.',
        [
          {
            data: {
              name: SECRET_EXAMPLE.name,
              scope: SECRET_EXAMPLE.scope,
              deleted: true,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetMetaContract,
    resourceOperation('Meta', {
      applicationOperation: v2MetaOperations.read,
      operationId: 'getApiMeta',
      summary: 'Get API status',
      description:
        'Get the calling credential’s type, identity, expiry, and API scopes, plus links to the OpenAPI document, API docs, and Sim MCP server. Requires a valid API key or OAuth access token. `v2Enabled` is true whenever this endpoint is served; the response does not enumerate resource permissions.',
      errors: META_ERRORS,
      success: {
        description: 'Identity, availability, and lifecycle facts about the calling credential.',
      },
    }),
    {
      query: v2GetMetaContract.query,
      response: documentedSchema(
        v2GetMetaContract.response.schema,
        'GetApiMetaResponse',
        'API status response',
        'API availability, credential type and identity, expiry, scopes, and discovery links for the caller.',
        [
          {
            data: {
              v2Enabled: true,
              keyType: 'personal',
              expiresAt: null,
              scopes: ['api:read', 'api:write', 'search:read'],
              keyId: 'key_7f3a9c2e',
              userId: 'user-123',
              workspaceId: null,
              links: {
                openapi: 'https://docs.sim.ai/openapi.json',
                docs: 'https://docs.sim.ai/api-reference/getting-started',
                mcp: 'https://mcp.sim.ai/mcp',
              },
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListWorkflowMcpServersContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.listWorkflowDeployments,
      operationId: 'listWorkflowMcpServers',
      summary: 'List workflow MCP servers',
      description: `List MCP servers that expose deployed workflows to external clients. Use List MCP servers for external servers Sim calls. Requires workspace read access. Tool names share a 2,000-name page limit; when \`toolNamesTruncated\` is true, \`toolCount\` and \`toolNames\` may be incomplete. Use List workflow MCP tools for a server’s bounded inventory. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of workflow MCP servers.' },
    }),
    {
      query: v2ListWorkflowMcpServersContract.query,
      response: documentedSchema(
        v2ListWorkflowMcpServersContract.response.schema,
        'ListWorkflowMcpServersResponse',
        'List workflow MCP servers response',
        'A page of workflow MCP servers with bounded tool-name inventories.',
        [{ data: [WORKFLOW_MCP_SERVER_LIST_EXAMPLE], nextCursor: null, toolNamesTruncated: false }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateWorkflowMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.createWorkflowDeploymentServer,
      operationId: 'createWorkflowMcpServer',
      summary: 'Create workflow MCP server',
      description: `Create an MCP server exposing deployed workflows as tools. Every supplied workflow must already be deployed. With \`isPublic: true\`, anyone holding the server URL can execute its workflows without a Sim API key. Requires workspace Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The workflow MCP server.' },
    }),
    {
      query: v2CreateWorkflowMcpServerContract.query,
      body: v2CreateWorkflowMcpServerContract.body,
      response: documentedSchema(
        v2CreateWorkflowMcpServerContract.response.schema,
        'CreateWorkflowMcpServerResponse',
        'Create workflow MCP server response',
        'The workflow MCP server.',
        [{ data: WORKFLOW_MCP_SERVER_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetWorkflowMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.readWorkflowDeploymentServer,
      operationId: 'getWorkflowMcpServer',
      summary: 'Get workflow MCP server',
      description: `Get a workflow MCP server’s metadata and client endpoint. Use List workflow MCP tools for its inventory. Requires workspace read access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_ERRORS,
      success: { description: 'The MCP server.' },
    }),
    {
      query: v2GetWorkflowMcpServerContract.query,
      params: v2GetWorkflowMcpServerContract.params,
      response: documentedSchema(
        v2GetWorkflowMcpServerContract.response.schema,
        'GetWorkflowMcpServerResponse',
        'Get workflow MCP server response',
        'One workflow MCP server and its client endpoint.',
        [{ data: WORKFLOW_MCP_SERVER_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListWorkflowMcpToolsContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.listWorkflowDeploymentTools,
      operationId: 'listWorkflowMcpTools',
      summary: 'List workflow MCP tools',
      description: `List tool registrations ordered by name, including the \`workflowId\` used to remove each registration. Undeploying a workflow makes its registrations \`inactive\`; redeploying reactivates them. Results are capped at 2,000 tools: \`nextCursor\` is always null, and \`truncated\` marks an incomplete inventory that cannot be paginated. Requires workspace read access. ${WORKSPACE_API_KEY_DENIED}`,

      errors: RESOURCE_ERRORS,
      success: {
        description: 'Tool registrations on this server, including inactive registrations.',
      },
    }),
    {
      query: v2ListWorkflowMcpToolsContract.query,
      params: v2ListWorkflowMcpToolsContract.params,
      response: documentedSchema(
        v2ListWorkflowMcpToolsContract.response.schema,
        'ListWorkflowMcpToolsResponse',
        'List workflow MCP tools response',
        'A bounded inventory of tool registrations on the workflow MCP server.',
        [
          {
            data: [omitUpdated(WORKFLOW_MCP_TOOL_EXAMPLE)],
            nextCursor: null,
            truncated: false,
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateWorkflowMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.updateWorkflowDeploymentServer,
      operationId: 'updateWorkflowMcpServer',
      summary: 'Update workflow MCP server',
      description: `Update a workflow MCP server’s name, description, or public access. Omitted fields stay unchanged; \`description: null\` clears the description. With \`isPublic: true\`, anyone holding its URL can execute its tools without a Sim API key. Deploy or undeploy tools separately. Requires workspace Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The updated MCP server.' },
    }),
    {
      query: v2UpdateWorkflowMcpServerContract.query,
      params: v2UpdateWorkflowMcpServerContract.params,
      body: v2UpdateWorkflowMcpServerContract.body,
      response: documentedSchema(
        v2UpdateWorkflowMcpServerContract.response.schema,
        'UpdateWorkflowMcpServerResponse',
        'Update workflow MCP server response',
        'The updated MCP server.',
        [{ data: { ...WORKFLOW_MCP_SERVER_EXAMPLE, isPublic: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteWorkflowMcpServerContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.deleteWorkflowDeploymentServer,
      operationId: 'deleteWorkflowMcpServer',
      summary: 'Delete workflow MCP server',
      description: `Delete a workflow MCP server and stop serving its tools. Its workflows remain deployed and executable through the workflow API. Requires workspace Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The workflow MCP server was deleted.' },
    }),
    {
      query: v2DeleteWorkflowMcpServerContract.query,
      params: v2DeleteWorkflowMcpServerContract.params,
      response: documentedSchema(
        v2DeleteWorkflowMcpServerContract.response.schema,
        'DeleteWorkflowMcpServerResponse',
        'Delete workflow MCP server response',
        'Acknowledgement that the workflow MCP server was deleted.',
        [{ data: { id: WORKFLOW_MCP_SERVER_EXAMPLE.id, deleted: true } }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeployWorkflowMcpToolContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.deployWorkflowTool,
      operationId: 'deployWorkflowMcpTool',
      summary: 'Deploy workflow as MCP tool',
      description: `Deploy a workflow as an MCP tool using its deployed input schema. The workflow must already be deployed. Each server has at most one tool per workflow; repeating the call replaces the tool and returns \`200\` with \`updated: true\`. Requires workspace Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The deployed MCP tool registration.' },
    }),
    {
      query: v2DeployWorkflowMcpToolContract.query,
      params: v2DeployWorkflowMcpToolContract.params,
      body: v2DeployWorkflowMcpToolContract.body,
      response: documentedSchema(
        v2DeployWorkflowMcpToolContract.response.schema,
        'DeployWorkflowMcpToolResponse',
        'Deploy workflow as MCP tool response',
        'The deployed MCP tool registration.',
        [{ data: WORKFLOW_MCP_TOOL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UndeployWorkflowMcpToolContract,
    resourceOperation('MCP Servers', {
      applicationOperation: mcpServerOperations.undeployWorkflowTool,
      operationId: 'undeployWorkflowMcpTool',
      summary: 'Undeploy workflow MCP tool',
      description: `Remove an MCP tool registration by its workflow ID. The workflow’s API deployment remains active. Requires workspace Admin access. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The tool was removed.' },
    }),
    {
      query: v2UndeployWorkflowMcpToolContract.query,
      params: v2UndeployWorkflowMcpToolContract.params,
      response: documentedSchema(
        v2UndeployWorkflowMcpToolContract.response.schema,
        'UndeployWorkflowMcpToolResponse',
        'Undeploy workflow MCP tool response',
        'Acknowledgement that the tool was removed.',
        [
          {
            data: {
              id: WORKFLOW_MCP_TOOL_EXAMPLE.id,
              serverId: WORKFLOW_MCP_TOOL_EXAMPLE.serverId,
              workflowId: WORKFLOW_MCP_TOOL_EXAMPLE.workflowId,
              deleted: true,
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateCredentialContract,
    resourceOperation('Credentials', {
      applicationOperation: credentialOperations.update,
      operationId: 'updateCredential',
      summary: 'Update credential',
      description: `Rename an OAuth or service-account credential, change its description, or rotate a service-account secret. Omitted metadata remains unchanged. Rotation requires the provider’s required secret fields to be resubmitted; it replaces the verified secret while retaining the credential ID. Requires credential Admin access. Provider rejection keeps the old secret and returns \`400\` with \`providerErrorCode\`; outages return \`503\`. Secret fields sent for an OAuth credential return \`400\`. ${WORKSPACE_API_KEY_DENIED}`,
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The updated credential without secret material.' },
    }),
    {
      params: documentedSchema(
        v2UpdateCredentialContract.params,
        'UpdateCredentialParams',
        'Update credential path parameters',
        'Credential selected for update.'
      ),
      query: documentedSchema(
        v2UpdateCredentialContract.query,
        'UpdateCredentialQuery',
        'Update credential query',
        'Workspace expected to own the credential.'
      ),
      body: documentedSchema(
        v2UpdateCredentialContract.body,
        'UpdateCredentialRequest',
        'Update credential request',
        'Metadata fields to change, or the complete required fields for a service-account secret rotation. Use List credential providers for the selected provider’s fields.',
        [
          { displayName: 'Billing automation' },
          {
            clientId: 'YOUR_CLIENT_ID',
            clientSecret: 'YOUR_ROTATED_CLIENT_SECRET',
            orgId: 'YOUR_ACCOUNT_ID',
          },
        ]
      ),
      response: documentedSchema(
        v2UpdateCredentialContract.response.schema,
        'UpdateCredentialResponse',
        'Update credential response',
        'Updated credential metadata without secret material.',
        [{ data: CREDENTIAL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListBlocksContract,
    resourceOperation('Catalog', {
      applicationOperation: catalogOperations.listBlocks,
      operationId: 'listBlocks',
      summary: 'List blocks',
      description:
        'List built-in and workspace-deployed blocks visible to the caller. Integration allowlists and preview visibility restrict results. Use `capability=trigger` for workflow starters and Get block or Get tool to resolve operation and tool IDs.',
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of blocks available in the workspace.' },
    }),
    {
      query: documentedSchema(
        v2ListBlocksContract.query,
        'ListBlocksQuery',
        'List blocks query',
        'Workspace scope, catalog filters, sort, and pagination.'
      ),
      response: documentedSchema(
        v2ListBlocksContract.response.schema,
        'ListBlocksResponse',
        'List blocks response',
        'Blocks available in the workspace.',
        [{ data: [BLOCK_SUMMARY_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetBlockContract,
    resourceOperation('Catalog', {
      applicationOperation: catalogOperations.readBlock,
      operationId: 'getBlock',
      summary: 'Get block',
      description:
        "Get a block's fields, conditions, operations, tool schemas, and triggers. Unversioned types resolve to the newest visible version; the returned `id` identifies that version. Hidden or missing blocks return `404`.",
      errors: RESOURCE_ERRORS,
      success: { description: 'The block.' },
    }),
    {
      params: documentedSchema(
        v2GetBlockContract.params,
        'GetBlockParams',
        'Get block path parameters',
        'Block selected for retrieval. An unversioned base type resolves to the newest version.'
      ),
      query: documentedSchema(
        v2GetBlockContract.query,
        'GetBlockQuery',
        'Get block query',
        'Workspace whose availability rules are applied.'
      ),
      response: documentedSchema(
        v2GetBlockContract.response.schema,
        'GetBlockResponse',
        'Get block response',
        'One block with its fields, operations, tools, and triggers.',
        [{ data: BLOCK_DETAIL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListToolsContract,
    resourceOperation('Catalog', {
      applicationOperation: catalogOperations.listTools,
      operationId: 'listTools',
      summary: 'List tools',
      description:
        "List built-in tools exposed by blocks visible to the caller. Use List MCP server tools for an external server's tools and List custom tools for workspace code-backed tools.",
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of built-in tools available in the workspace.' },
    }),
    {
      query: documentedSchema(
        v2ListToolsContract.query,
        'ListToolsQuery',
        'List tools query',
        'Workspace scope, tool filters, sort, and pagination.'
      ),
      response: documentedSchema(
        v2ListToolsContract.response.schema,
        'ListToolsResponse',
        'List tools response',
        'Built-in tools available in the workspace.',
        [{ data: [TOOL_SUMMARY_EXAMPLE], nextCursor: null }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetToolContract,
    resourceOperation('Catalog', {
      applicationOperation: catalogOperations.readTool,
      operationId: 'getTool',
      summary: 'Get tool',
      description:
        'Get a built-in tool’s parameters and outputs. An exact visible ID is retained; an unversioned name resolves to the newest visible family version. The returned `id` identifies that tool. Hidden or missing tools return `404`. Requires workspace read access.',
      errors: RESOURCE_ERRORS,
      success: { description: 'The tool.' },
    }),
    {
      params: documentedSchema(
        v2GetToolContract.params,
        'GetToolParams',
        'Get tool path parameters',
        'Tool selected for retrieval. An unversioned name resolves to the newest version.'
      ),
      query: documentedSchema(
        v2GetToolContract.query,
        'GetToolQuery',
        'Get tool query',
        'Workspace whose availability rules are applied.'
      ),
      response: documentedSchema(
        v2GetToolContract.response.schema,
        'GetToolResponse',
        'Get tool response',
        'One built-in tool with its parameters and outputs.',
        [{ data: TOOL_DETAIL_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ExecuteToolContract,
    resourceOperation('Catalog', {
      applicationOperation: toolExecutionOperations.execute,
      operationId: 'executeTool',
      summary: 'Run tool',
      description: `Run a built-in tool using published parameter IDs. Requires workspace read access. Sim resolves \`credentialId\`, hosted keys, and whole-value \`{{VAR_NAME}}\` references in \`user-only\` parameters; other values pass through unchanged. Send connected credentials as top-level \`credentialId\`, not inside \`input\`. Third-party refusal returns \`200\` with \`status: "failed"\`; API failures use the error envelope. Hidden or missing tools return \`404\`; disallowed integrations return \`403\` with \`error.details.code: INTEGRATION_NOT_ALLOWED\`. A \`credentialId\` you cannot use in this workspace returns \`403\`. Usage Sim pays for, such as hosted keys, models, web search, and enrichments, is billed to the workspace. A call that could incur it returns \`402\` when the workspace exceeds usage or billing limits. ${WORKSPACE_API_KEY_DENIED}`,
      errors: [...RESOURCE_ERRORS, 'UsageLimitExceeded'],
      success: { description: 'The outcome of the tool call.' },
    }),
    {
      params: documentedSchema(
        v2ExecuteToolContract.params,
        'ExecuteToolParams',
        'Run tool path parameters',
        'Tool to run. An unversioned name resolves to the newest version visible in the workspace.'
      ),
      query: v2ExecuteToolContract.query,
      body: documentedSchema(
        v2ExecuteToolContract.body,
        'ExecuteToolRequest',
        'Run tool request',
        'Workspace, accepted tool arguments, and optional connected credential. Hidden fields and credential aliases inside input are rejected.',
        [
          {
            workspaceId: WORKSPACE_ID,
            input: { channel: 'C0123456789', text: 'Deploy finished.' },
            credentialId: 'cred_01J8ZK3QW4M6X2R9T7B5C0V2',
          },
        ]
      ),
      response: documentedSchema(
        v2ExecuteToolContract.response.schema,
        'ExecuteToolResponse',
        'Run tool response',
        'What the tool produced, or why it did not succeed.',
        [{ data: TOOL_EXECUTION_EXAMPLE }]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListConnectorTypesContract,
    resourceOperation('Catalog', {
      applicationOperation: catalogOperations.listConnectorTypes,
      operationId: 'listConnectorTypes',
      summary: 'List connector types',
      description:
        'List connector types from the deployment’s knowledge-base connector registry. Requires workspace read access and Knowledge Base access; workspace integration allowlists and revealed preview blocks do not filter this catalog. Results default to 25 summaries per page. `detail=full` adds configuration fields. Fields with `multi: true` accept `string[]`. For picker/manual-entry pairs, send one value under `canonicalParamId`, not the field’s `id`.',
      errors: RESOURCE_ERRORS,
      success: { description: 'One page of the connector-type catalog.' },
    }),
    {
      query: documentedSchema(
        v2ListConnectorTypesContract.query,
        'ListConnectorTypesQuery',
        'List connector types query',
        'Workspace scope, projection, optional connector-name search, and pagination.'
      ),
      response: documentedSchema(
        v2ListConnectorTypesContract.response.schema,
        'ListConnectorTypesResponse',
        'List connector types response',
        'Knowledge-base connector types, as summaries or with their configuration fields.',
        [
          { data: [CONNECTOR_TYPE_SUMMARY_EXAMPLE], nextCursor: null },
          { data: [CONNECTOR_TYPE_EXAMPLE], nextCursor: null },
        ]
      ),
    }
  ),
  ...permissionGroupOpenApiRoutes,
  ...organizationOpenApiRoutes,
  ...organizationWebhookOpenApiRoutes,
  ...retiredWorkspaceOpenApiRoutes,
  ...ssoOpenApiRoutes,
  ...credentialMemberOpenApiRoutes,
  ...workspacePermissionOpenApiRoutes,
  ...workspaceInvitationOpenApiRoutes,
  ...organizationUsageOpenApiRoutes,
  ...accessRequestOpenApiRoutes,
  ...accessGrantOpenApiRoutes,
  ...sourceCatalogOpenApiRoutes,
] as const

const routes = declaredRoutes.map(withRequestBodyErrors)

export const resourcesOpenApiDocument = defineOpenApiDocument({
  output: 'apps/docs/openapi-v2-resources.json',
  info: {
    title: 'Sim API v2 — resources',
    description:
      'Version 2 of the Sim REST API for workspace metadata, members, MCP servers, skills, custom tools, sandboxes, credentials, write-only secrets, organization permission groups, and the block, tool, and connector-type catalogs.',
    version: '2.0.0',
    contact: {
      name: 'Sim Support',
      email: 'help@sim.ai',
      url: 'https://www.sim.ai',
    },
    license: {
      name: 'Apache 2.0',
      url: 'https://www.apache.org/licenses/LICENSE-2.0.html',
    },
  },
  servers: [{ url: 'https://www.sim.ai', description: 'Production' }],
  tags: [
    {
      name: 'Access Grants',
      description:
        'Give named members items on top of their permission group, and read what decided each member’s access.',
    },
    {
      name: 'Access Requests',
      description:
        'Request access and review changes to organization permissions and member credit limits.',
    },
    {
      name: 'Organizations',
      description: 'Discover organizations and manage their members and invitations.',
    },
    {
      name: 'Permission Groups',
      description: 'Manage organization permission groups, their restrictions, and membership.',
    },
    {
      name: 'Meta',
      description: 'Read API availability and the calling credential’s type and expiry.',
    },
    {
      name: 'Workspaces',
      description: 'Read workspace metadata and its effective member roster.',
    },
    {
      name: 'MCP Servers',
      description: 'Register and manage Model Context Protocol servers.',
    },
    {
      name: 'Skills',
      description: 'Create and manage reusable instruction documents for agents.',
    },
    {
      name: 'Custom Tools',
      description: 'Create and manage code-backed tools that agents can call.',
    },
    {
      name: 'Sandboxes',
      description:
        'Create and manage the reusable dependency sets that Function blocks execute against.',
    },
    {
      name: 'Credentials',
      description:
        'Discover providers, create service-account credentials, connect or reconnect OAuth accounts, disconnect credentials, and list connections without secret material.',
    },
    {
      name: 'Secrets',
      description:
        'Manage workspace and personal secrets; writes return metadata, and visible workspace values may appear in lists.',
    },
    {
      name: 'Catalog',
      description: 'Inspect workflow blocks, built-in tools, and knowledge-base connector types.',
    },
  ],
  security: V2_AUTH_SECURITY,
  securitySchemes: V2_AUTH_SECURITY_SCHEMES,
  headers: { ...V2_COMMON_HEADERS, ...SOURCE_CATALOG_HEADERS },
  errorSchema: V2_ERROR_SCHEMA,
  /**
   * Most `409`s in this document are name collisions, but MCP tool discovery
   * raises one for a stored OAuth grant that must be reauthorized, so the shared
   * example stays generic and each operation's description names its own cause.
   */
  errorResponses: withErrorExamples({
    Conflict: { message: 'The request conflicts with the current state of the resource' },
  }),
  routes,
})
