import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { UserFailure } from '@/lib/core/errors/user-failure'
import type { ManagedMcpConnectorId } from '@/lib/credential-groups/managed-mcp-connectors'
import type { ResolvedSecretTraceProvenanceV1 } from '@/executor/utils/resolved-secret-trace-registry'

export type McpTransport = 'streamable-http'

/** `oauth` uses an OAuth grant; `headers` is a static map; `none` is unauthenticated. */
export type McpAuthType = 'none' | 'headers' | 'oauth'

export interface McpServerStatusConfig {
  consecutiveFailures: number
  lastSuccessfulDiscovery: string | null
}

export interface McpServerConfig {
  id: string
  name: string
  description?: string
  transport: McpTransport
  url?: string
  authType?: McpAuthType
  /**
   * Required when `authType === 'oauth'` — identifies whose stored tokens
   * to use when establishing the connection. Omit for header / none auth.
   */
  userId?: string
  workspaceId?: string
  organizationId?: string
  headers?: Record<string, string>
  timeout?: number
  retries?: number
  enabled?: boolean
  statusConfig?: McpServerStatusConfig
  createdAt?: string
  updatedAt?: string
}

/** A server config whose `{{NAME}}` references are still to be resolved. */
export interface AuthoredMcpServerConfig extends McpServerConfig {
  /**
   * The person who last changed `url` or a header, null when a workspace API key did. They chose
   * where a secret is sent, so a reference resolves only to one they may use.
   */
  configuredBy: string | null
}

export interface McpVersionInfo {
  supported: string[]
  preferred: string
}

export interface McpConsentRequest {
  type: 'tool_execution' | 'resource_access' | 'data_sharing'
  context: {
    serverId: string
    serverName: string
    action: string
    description?: string
    dataAccess?: string[]
    sideEffects?: string[]
  }
  expires?: number
}

export interface McpConsentResponse {
  granted: boolean
  expires?: number
  restrictions?: Record<string, unknown>
  auditId?: string
}

export interface McpSecurityPolicy {
  requireConsent: boolean
  allowedOrigins?: string[]
  blockedOrigins?: string[]
  maxToolExecutionsPerHour?: number
  auditLevel: 'none' | 'basic' | 'detailed'
}

export interface McpToolSchemaProperty {
  type?: string | string[]
  description?: string
  items?: McpToolSchemaProperty | McpToolSchemaProperty[]
  properties?: Record<string, McpToolSchemaProperty>
  required?: string[]
  enum?: unknown[]
  default?: unknown
  [key: string]: unknown
}

/** Typed view of the SDK's `Tool.inputSchema` (which is `Record<string, unknown>`). */
export interface McpToolSchema {
  type: 'object'
  properties?: Record<string, McpToolSchemaProperty>
  required?: string[]
  description?: string
  [key: string]: unknown
}

/**
 * The behaviour hints a server declares for a tool, only those Sim reads and only as booleans.
 * Hints are the server's claim, which Sim cannot verify, so a dry run reports them and never acts
 * on them.
 */
export interface McpToolAnnotations {
  readOnlyHint?: boolean
  destructiveHint?: boolean
}

/** SDK `Tool` plus the server context Sim tracks. */
export interface McpTool extends Pick<Tool, 'name' | 'description'> {
  inputSchema: McpToolSchema
  /** The `structuredContent` shape the tool declares, absent when it declares none. */
  outputSchema?: McpToolSchema
  /** Absent when the tool declares no hint Sim reads. */
  annotations?: McpToolAnnotations
  canonicalServerId?: string
  serverId: string
  serverName: string
  managedConnectorId?: ManagedMcpConnectorId
}

export interface McpToolCall {
  name: string
  arguments: Record<string, unknown>
}

export interface McpToolResult {
  content?: Array<{
    type: 'text' | 'image' | 'resource'
    text?: string
    data?: string
    mimeType?: string
  }>
  isError?: boolean
  [key: string]: unknown
}

export interface McpConnectionStatus {
  connected: boolean
  lastConnected?: Date
  lastError?: string
}

export class McpError extends Error {
  constructor(
    message: string,
    public code?: number,
    public data?: unknown
  ) {
    super(message)
    this.name = 'McpError'
  }
}

export class McpConnectionError extends McpError {
  constructor(message: string, serverName: string) {
    super(`Failed to connect to "${serverName}": ${message}`)
    this.name = 'McpConnectionError'
  }
}

/**
 * Thrown when discovery is refused because the server is inside the
 * negative-cache cooldown that follows a recent failure. No connection was
 * attempted, so the condition clears on its own.
 *
 * It is a distinct class rather than an `McpConnectionError` whose message
 * happens to contain "cooldown" because `McpConnectionError` interpolates the
 * server's display name into that message: a server a caller named after the
 * word matched the substring test and borrowed this case's wording, telling them
 * to wait out a cooldown that was never entered.
 */
export class McpServerCooldownError extends McpConnectionError {
  constructor(serverName: string) {
    super('Server recently failed and is in cooldown — try again shortly.', serverName)
    this.name = 'McpServerCooldownError'
  }
}

/**
 * The server's stored URL is refused by the egress policy or the domain allowlist. The message is
 * constant: the refusal it wraps can name a resolved address, and this one is stored on the shared
 * server row. Refusals of URLs the server itself returns (OAuth hops, redirects) are not this.
 */
export class McpServerUrlRefusedError extends UserFailure {
  constructor(options: { cause: unknown }) {
    super('MCP server URL is not allowed by the egress policy', options)
    this.name = 'McpServerUrlRefusedError'
  }
}

/** The MCP server's authorization server did not answer an OAuth request before its deadline. */
export class McpOauthTimeoutError extends McpError {
  constructor(host: string, timeoutMs: number) {
    super(`MCP authorization request to ${host} timed out after ${timeoutMs}ms`)
    this.name = 'McpOauthTimeoutError'
  }
}

/**
 * Thrown when an OAuth-protected MCP server is reachable but the current
 * user has not yet authorized Sim. This is a benign "pending" state, not a
 * connection failure — callers should surface a re-auth prompt rather than
 * marking the server as errored.
 */
export class McpOauthAuthorizationRequiredError extends McpError {
  constructor(
    public readonly serverId: string,
    serverName: string
  ) {
    super(`OAuth authorization required for "${serverName}"`)
    this.name = 'McpOauthAuthorizationRequiredError'
  }
}

/**
 * Whose access an MCP connection uses, and whether it may read their personal secrets. Required
 * wherever a server's config resolves, so no caller lends personal secrets by omission.
 */
export interface McpCredentialIdentity {
  userId: string
  /** Nobody is acting for themselves, so `{{NAME}}` resolves workspace secrets only. */
  workspaceSecretsOnly: boolean
}

function missingVarsRemedy(
  plural: boolean,
  configuredBy: string | null,
  { userId, workspaceSecretsOnly }: McpCredentialIdentity
): string {
  const variables = plural ? 'these variables' : 'this variable'
  if (configuredBy === null) {
    return `Please set ${variables} as workspace secrets. Nobody is recorded as having set up this server, so it can't use personal secrets.`
  }
  if (configuredBy !== userId) {
    return `This server's URL and headers were last set by someone else, so they can use only workspace secrets that person may use. To fix it, set ${variables} as workspace secrets, then have someone who may use them add any extra header to the server and save. They can remove that header afterwards.`
  }
  return workspaceSecretsOnly
    ? `Please set ${variables} as workspace secrets. MCP servers use personal secrets only when their owner is running the workflow or chatting.`
    : `Please set ${variables} in your workspace or personal environment settings.`
}

/**
 * The server's stored config references environment variables the workspace or its owner has not
 * set. The author fixes it by setting them, so it is a {@link UserFailure}.
 */
export class McpMissingEnvVarsError extends UserFailure {
  /** Another person may still reach the server, so this must not mark it failing for everyone. */
  readonly callerSpecific: boolean

  constructor(
    missingVars: string[],
    { configuredBy }: Pick<AuthoredMcpServerConfig, 'configuredBy'>,
    identity: McpCredentialIdentity
  ) {
    const plural = missingVars.length > 1
    const remedy = missingVarsRemedy(plural, configuredBy, identity)
    super(
      `Missing required environment variable${plural ? 's' : ''}: ${missingVars.join(', ')}. ${remedy}`
    )
    this.name = 'McpMissingEnvVarsError'
    this.callerSpecific = identity.workspaceSecretsOnly || configuredBy !== identity.userId
  }
}

export interface McpServerSummary {
  id: string
  name: string
  url?: string
  transport?: McpTransport
  status: 'connected' | 'disconnected' | 'error'
  toolCount: number
  resourceCount?: number
  promptCount?: number
  lastSeen?: Date
  error?: string
}

/**
 * Callback invoked when an MCP server sends a `notifications/tools/list_changed` notification.
 */
export type McpToolsChangedCallback = (serverId: string) => void

/**
 * Options for creating an McpClient with notification support.
 */
export interface McpClientOptions {
  config: McpServerConfig
  securityPolicy?: McpSecurityPolicy
  onToolsChanged?: McpToolsChangedCallback
  /**
   * Address returned by `validateMcpServerSsrf` for this URL. A private/loopback
   * address (only permitted on a self-hosted deployment whose policy allows it)
   * pins every transport connection to it, so the name cannot rebind elsewhere
   * after validation. A public address or none leaves the transport on the SSRF
   * guard, which validates every connect and redirect hop itself.
   */
  resolvedIP?: string
  /**
   * SDK provider for an enrollment whose grant has not been persisted yet.
   * Persisted runtime grants must use oauthCredentials to coordinate refreshes.
   * Supply exactly one of these for an OAuth server.
   */
  authProvider?: import('@modelcontextprotocol/sdk/client/auth.js').OAuthClientProvider
  /** Runtime OAuth grants coordinate refreshes across clients using persisted credentials. */
  oauthCredentials?: import('@/lib/mcp/oauth/coordinated-fetch').McpOauthSession
  /** Encrypted-only provenance for Secrets-tab references resolved into this connection. */
  resolvedSecretTraceProvenance?: ResolvedSecretTraceProvenanceV1
}

export interface ToolsChangedEvent {
  serverId: string
  workspaceId: string
  timestamp: number
  /** The server was edited or deleted, so connections opened with its old settings must close. */
  settingsChanged?: boolean
}

export interface ManagedConnectionState {
  serverId: string
  serverName: string
  workspaceId: string
  userId: string
  connected: boolean
  supportsListChanged: boolean
  /** The stored settings it was opened with; see `McpConnectionManager.connect`. */
  settings: string
  reconnectAttempts: number
  lastActivity: number
}

export interface WorkflowToolsChangedEvent {
  serverId: string
  workspaceId: string
}

export interface McpApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
}

export interface McpToolDiscoveryResponse {
  tools: McpTool[]
  totalCount: number
  byServer: Record<string, number>
}

/**
 * MCP tool reference stored in workflow blocks (for validation).
 * Minimal version used for comparing against discovered tools.
 */
export interface StoredMcpToolReference {
  serverId: string
  serverUrl?: string
  toolName: string
  schema?: McpToolSchema
}

/**
 * Full stored MCP tool with workflow context (for API responses).
 * Extended version that includes which workflow the tool is used in.
 */
export interface StoredMcpTool extends StoredMcpToolReference {
  workflowId: string
  workflowName: string
}
