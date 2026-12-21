import { CredentialIcon } from '@/components/icons'
import { CREDENTIAL_GROUP_EVENT_TRIGGER_ID } from '@/lib/credential-groups/trigger-constants'
import type { BlockConfig } from '@/blocks/types'
import { getTrigger } from '@/triggers'

const CONNECTION_OPERATIONS = ['get_connection_status', 'request_connection']
const STATUS_OPERATIONS = ['get_connection_status', 'get_asker_account']
const CONNECT_LINK_OPERATIONS = [...CONNECTION_OPERATIONS, 'get_asker_account']
/** Operations that read the organization's Credential Group; hidden where the workspace cannot. */
export const ORGANIZATION_OPERATIONS = [
  'get_asker_account',
  'find_organization_account',
  ...CONNECTION_OPERATIONS,
  'list_organization_accounts',
  'find_organization_mcp_connection',
  'list_organization_mcp_connections',
]
/** Every organization operation but Get Asker's Account, which never takes an email. */
const EMAIL_OPERATIONS = ORGANIZATION_OPERATIONS.filter(
  (operation) => operation !== 'get_asker_account'
)
const ORGANIZATION_LIST_OPERATIONS = [
  'list_organization_accounts',
  'list_organization_mcp_connections',
]
const OAUTH_FIND_OPERATIONS = ['select', 'find_organization_account']
const MCP_OPERATIONS = ['find_organization_mcp_connection', 'list_organization_mcp_connections']

export const CredentialBlock: BlockConfig = {
  type: 'credential',
  name: 'Credential',
  description:
    'Select credentials, find organization accounts and MCP connections, or ask people to connect',
  longDescription:
    'Select workspace OAuth credentials or find and list organization accounts in an allowlisted workspace. List Organization Accounts discovers connected accounts by integration without requiring an email. An optional exact enrollment email narrows the list. Only active accounts for integrations allowed in the executing workspace are returned; disconnected accounts are excluded. Results are paginated using hasMore and nextCursor. Get Connection Status reports whether a person has connected an integration and returns a link they can open to connect it. Get Asker’s Account does the same for the person who started the run, confirmed by Sim, so a workflow can act with their access without supplying an email. Request Connection asks them to connect, when an organization admin allows workflow connection requests. Manage invitations in organization settings.',
  bestPractices: `
  - Use "Select Credential" to define an OAuth credential once and reference <CredentialBlock.credentialId> in multiple downstream blocks instead of repeating credential IDs.
  - Use "List Credentials" with a ForEach loop to iterate over all OAuth accounts (e.g. all Gmail accounts).
  - Use the Integrations filter to narrow results to specific services (e.g. Gmail, Slack).
  - Use "List Organization Accounts" with Integrations selected and Email blank to discover all accessible accounts for those integrations.
  - Organization lists return one page at a time. While hasMore is true, pass nextCursor as Cursor with the same filters to get every matching account.
  - "Find Organization Account" requires an exact enrollment email and integration, and returns that person's first connected account for the integration, or fails if there is none. Use "List Organization Accounts" to reach their other accounts.
  - To act as the person who started the run, use "Get Asker's Account" with an integration. For a run from a message to the workspace's own Slack bot (a mention or DM) it is the member who wrote it, confirmed with Slack; for a run started in Sim it is that person. A run started with a personal API key acts as the key's owner. A schedule, workspace API key, chat, or other webhook run has no person and is refused, and so is a Slack run that paused and was resumed. It takes no email, so nothing in the workflow can point it at someone else. When connected is true, pass <CredentialBlock.credentialId> to each tool's account field in advanced mode, where it takes a credential ID (Slack, Jira, Confluence, and so on), including tools inside an Agent; when it is false, reply with connectUrl instead of acting. Organization Search needs no account: it already searches as the person asking.
  - Use "Get Connection Status" before acting for a person. When connected is false, call "Request Connection" first (or make sure an admin invited the person), then show connectUrl, for example as a Slack button. The status is only connected, not_connected, or needs_reconnect.
  - "Request Connection" works when organization settings allow workflow connection requests for that email domain and integration. It returns the same result whatever the person's state.
  - Outputs contain account identities and credential references, never secret values.
  - To switch credentials across environments, replace the single Credential block rather than updating every downstream block.
  `,
  docsLink: 'https://docs.sim.ai/workflows/blocks/credential',
  bgColor: '#6366F1',
  icon: CredentialIcon,
  canvasPresentation: {
    defaultTitle: 'Credential',
    sentences: {
      byOperation: {
        select: ['Select an OAuth credential'],
        list: ['List OAuth credentials', { text: 'for', field: 'providerFilter' }],
        get_asker_account: ["Get asker's account", { text: 'in', field: 'organizationProvider' }],
        find_organization_account: ['Find organization account', { text: 'for', field: 'email' }],
        list_organization_accounts: [
          'List organization accounts',
          { text: 'from', field: 'organizationProviders' },
          { text: 'for', field: 'email' },
        ],
        get_connection_status: [
          'Get connection status',
          { text: 'for', field: 'email' },
          { text: 'in', field: 'organizationProvider' },
        ],
        request_connection: [
          'Request connection',
          { text: 'from', field: 'email' },
          { text: 'for', field: 'organizationProvider' },
        ],
        find_organization_mcp_connection: [
          'Find organization MCP connection',
          { text: 'for', field: 'email' },
        ],
        list_organization_mcp_connections: [
          'List organization MCP connections',
          { text: 'for', field: 'email' },
        ],
      },
    },
  },
  category: 'blocks',
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Select Credential', id: 'select' },
        { label: 'List Credentials', id: 'list' },
        { label: "Get Asker's Account", id: 'get_asker_account' },
        { label: 'Find Organization Account', id: 'find_organization_account' },
        { label: 'List Organization Accounts', id: 'list_organization_accounts' },
        { label: 'Get Connection Status', id: 'get_connection_status' },
        { label: 'Request Connection', id: 'request_connection' },
        { label: 'Find Organization MCP Connection', id: 'find_organization_mcp_connection' },
        { label: 'List Organization MCP Connections', id: 'list_organization_mcp_connections' },
      ],
      value: () => 'select',
    },
    {
      id: 'providerFilter',
      title: 'Integrations',
      type: 'dropdown',
      selectorKey: 'workspace.credentialProviders',
      multiSelect: true,
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'credential',
      title: 'Credential',
      type: 'oauth-input',
      required: { field: 'operation', value: 'select' },
      mode: 'basic',
      placeholder: 'Select a credential',
      canonicalParamId: 'credentialId',
      condition: { field: 'operation', value: 'select' },
    },
    {
      id: 'manualCredential',
      title: 'Credential ID',
      type: 'short-input',
      required: { field: 'operation', value: 'select' },
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      canonicalParamId: 'credentialId',
      condition: { field: 'operation', value: 'select' },
    },
    {
      id: 'organizationProvider',
      title: 'Integration',
      type: 'dropdown',
      selectorKey: 'workspace.credentialGroupProviders',
      condition: {
        field: 'operation',
        value: ['get_asker_account', 'find_organization_account', ...CONNECTION_OPERATIONS],
      },
      required: true,
    },
    {
      id: 'organizationProviders',
      title: 'Integrations',
      type: 'dropdown',
      placeholder: 'All allowed integrations',
      emptyIsValid: true,
      multiSelect: true,
      selectorKey: 'workspace.credentialGroupProviders',
      condition: { field: 'operation', value: 'list_organization_accounts' },
    },
    {
      id: 'mcpProvider',
      title: 'MCP provider',
      type: 'dropdown',
      selectorKey: 'workspace.organizationMcpProviders',
      condition: { field: 'operation', value: MCP_OPERATIONS },
      required: { field: 'operation', value: 'find_organization_mcp_connection' },
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'person@example.com',
      condition: { field: 'operation', value: EMAIL_OPERATIONS },
      required: {
        field: 'operation',
        value: [
          'find_organization_account',
          'find_organization_mcp_connection',
          ...CONNECTION_OPERATIONS,
        ],
      },
    },
    {
      id: 'returnTo',
      title: 'Return to',
      type: 'dropdown',
      options: [
        { label: 'None', id: 'none' },
        { label: 'Slack', id: 'slack' },
      ],
      value: () => 'none',
      condition: { field: 'operation', value: CONNECT_LINK_OPERATIONS },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      value: () => '100',
      condition: { field: 'operation', value: ORGANIZATION_LIST_OPERATIONS },
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'Previous page nextCursor',
      condition: { field: 'operation', value: ORGANIZATION_LIST_OPERATIONS },
    },
    ...getTrigger(CREDENTIAL_GROUP_EVENT_TRIGGER_ID).subBlocks,
  ],
  triggers: { enabled: true, available: [CREDENTIAL_GROUP_EVENT_TRIGGER_ID] },
  tools: {
    access: [],
  },
  inputs: {
    operation: { type: 'string', description: 'Credential operation' },
    email: {
      type: 'string',
      description:
        'Exact enrollment email; optional for lists, required for find and connection operations',
    },
    organizationProvider: {
      type: 'string',
      description: 'Organization OAuth provider ID for an exact match',
    },
    organizationProviders: {
      type: 'json',
      description: 'Optional organization OAuth provider IDs',
    },
    returnTo: {
      type: 'string',
      description:
        'Where connectUrl offers to send the person once connected: none, or slack to open the Slack app',
    },
    mcpProvider: { type: 'string', description: 'Managed MCP provider ID' },
    limit: { type: 'number', description: 'Page size from 1 to 100' },
    cursor: { type: 'string', description: 'Previous page nextCursor' },
    credentialId: {
      type: 'string',
      description: 'The OAuth credential ID to resolve (select operation)',
    },
    providerFilter: {
      type: 'json',
      description:
        'Array of OAuth provider IDs to filter by (e.g. ["google-email", "slack"]). Leave empty to return all OAuth credentials.',
    },
  },
  outputs: {
    credentialId: {
      type: 'string',
      description:
        "Credential ID — pipe into other blocks' credential fields. Null from Get Connection Status and Get Asker's Account unless connected.",
      condition: {
        field: 'operation',
        value: [...OAUTH_FIND_OPERATIONS, 'find_organization_mcp_connection', ...STATUS_OPERATIONS],
      },
    },
    status: {
      type: 'string',
      description: 'connected, not_connected, or needs_reconnect',
      condition: { field: 'operation', value: STATUS_OPERATIONS },
    },
    connected: {
      type: 'boolean',
      description: 'Whether the person has a usable account for the integration',
      condition: { field: 'operation', value: STATUS_OPERATIONS },
    },
    connectUrl: {
      type: 'string',
      description:
        'Link for this one person to sign in and connect the integration. It carries no secret; anyone with a different email who opens it is told so.',
      condition: { field: 'operation', value: CONNECT_LINK_OPERATIONS },
    },
    requested: {
      type: 'boolean',
      description: 'Always true when the request succeeds, whatever the person has done before',
      condition: { field: 'operation', value: 'request_connection' },
    },
    displayName: {
      type: 'string',
      description: 'Human-readable name of the credential',
      condition: {
        field: 'operation',
        value: [...OAUTH_FIND_OPERATIONS, 'find_organization_mcp_connection'],
      },
    },
    providerId: {
      type: 'string',
      description: 'OAuth provider ID (e.g. google-email, slack)',
      condition: { field: 'operation', value: OAUTH_FIND_OPERATIONS },
    },
    credentials: {
      type: 'json',
      description:
        'OAuth credential objects with credentialId, displayName, and providerId. Organization accounts also include email (enrollment address), accountEmail (provider account address), providerSubjectId, and providerTenantId.',
      condition: { field: 'operation', value: ['list', 'list_organization_accounts'] },
    },
    emails: {
      type: 'json',
      description:
        'Provider account email addresses on this page, in the same order as credentials. Multiple accounts are preserved; follow nextCursor while hasMore is true for additional pages.',
      condition: { field: 'operation', value: 'list_organization_accounts' },
    },
    count: {
      type: 'number',
      description: 'Number of connections returned',
      condition: { field: 'operation', value: ['list', ...ORGANIZATION_LIST_OPERATIONS] },
    },
    email: {
      type: 'string',
      description: 'Enrollment email',
      condition: {
        field: 'operation',
        value: ['find_organization_account', 'find_organization_mcp_connection'],
      },
    },
    mcpServerId: {
      type: 'string',
      description: 'Shared MCP server configuration ID; use credentialId to select the account',
      condition: { field: 'operation', value: 'find_organization_mcp_connection' },
    },
    mcpServerName: {
      type: 'string',
      description: 'MCP server name',
      condition: { field: 'operation', value: 'find_organization_mcp_connection' },
    },
    toolNames: {
      type: 'json',
      description: 'Tools available to this connection',
      condition: { field: 'operation', value: 'find_organization_mcp_connection' },
    },
    mcpConnections: {
      type: 'json',
      description:
        'Managed MCP connections with credentialId, email, mcpServerId, mcpServerName, displayName, and toolNames',
      condition: { field: 'operation', value: 'list_organization_mcp_connections' },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether another page is available',
      condition: { field: 'operation', value: ORGANIZATION_LIST_OPERATIONS },
    },
    nextCursor: {
      type: 'string',
      description: 'Next page cursor, or null',
      condition: { field: 'operation', value: ORGANIZATION_LIST_OPERATIONS },
    },
  },
}
