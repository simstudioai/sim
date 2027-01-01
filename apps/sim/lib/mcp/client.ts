import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  LATEST_PROTOCOL_VERSION,
  type ListToolsResult,
  SUPPORTED_PROTOCOL_VERSIONS,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { createLogger } from '@sim/logger'
import { isSealed } from '@sim/security/encryption'
import { isPrivateIp } from '@sim/security/ssrf'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import { getMaxExecutionTimeout } from '@/lib/core/execution-limits'
import { captureOutboundScopeFallback } from '@/lib/core/network/context.server'
import { McpOauthRedirectRequired } from '@/lib/mcp/oauth'
import {
  createCoordinatedMcpOauthFetch,
  createMcpEndpointFetch,
} from '@/lib/mcp/oauth/coordinated-fetch'
import { guardPinnedTokenResponses } from '@/lib/mcp/oauth/origin-pin'
import { readMcpToolOutputSchema } from '@/lib/mcp/output-schema'
import { createGuardedMcpFetch, createPinnedPrivateMcpFetch } from '@/lib/mcp/pinned-fetch'
import {
  type McpClientOptions,
  McpConnectionError,
  type McpConnectionStatus,
  type McpConsentRequest,
  type McpConsentResponse,
  McpError,
  McpOauthAuthorizationRequiredError,
  type McpSecurityPolicy,
  type McpServerConfig,
  type McpTool,
  type McpToolAnnotations,
  type McpToolCall,
  type McpToolResult,
  type McpToolsChangedCallback,
  type McpVersionInfo,
} from '@/lib/mcp/types'
import { MCP_CLIENT_CONSTANTS } from '@/lib/mcp/utils'
import { createEnvVarPattern } from '@/executor/utils/reference-validation'

const logger = createLogger('McpClient')

type ConnectionOutcome =
  | 'started'
  | 'connected'
  | 'authorization_required'
  | 'timeout'
  | 'unauthorized'
  | 'cancelled'
  | 'error'

function classifyConnectionOutcome(
  error: unknown,
  authType: McpServerConfig['authType']
): ConnectionOutcome {
  if (
    error instanceof McpOauthRedirectRequired ||
    error instanceof McpOauthAuthorizationRequiredError
  ) {
    return 'authorization_required'
  }
  if (error instanceof UnauthorizedError) {
    return authType === 'oauth' ? 'authorization_required' : 'unauthorized'
  }
  const message = getErrorMessage(error, '').toLowerCase()
  if (message.includes('connection attempt cancelled')) return 'cancelled'
  if (message.includes('timeout') || message.includes('timed out')) return 'timeout'
  if (message.includes('401') || message.includes('unauthorized')) return 'unauthorized'
  return 'error'
}

interface McpClientConnectOptions {
  isCancelled?: () => boolean
  signal?: AbortSignal
}

interface McpToolCallOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

/** A tool's declared `annotations`, only the boolean hints Sim reads; undefined when none. */
function readMcpToolAnnotations(value: unknown): McpToolAnnotations | undefined {
  if (!isRecordLike(value)) return undefined
  const annotations: McpToolAnnotations = {}
  if (typeof value.readOnlyHint === 'boolean') annotations.readOnlyHint = value.readOnlyHint
  if (typeof value.destructiveHint === 'boolean') {
    annotations.destructiveHint = value.destructiveHint
  }
  return Object.keys(annotations).length > 0 ? annotations : undefined
}

export class McpClient {
  private client: Client
  private transport: StreamableHTTPClientTransport
  private config: McpServerConfig
  private connectionStatus: McpConnectionStatus
  private securityPolicy: McpSecurityPolicy
  private onToolsChanged?: McpToolsChangedCallback
  private authProvider?: McpClientOptions['authProvider']
  private isConnected = false
  private closing = false
  private closeGuardedTransport?: () => Promise<void>
  private readonly resolvedSecretTraceProvenance?: McpClientOptions['resolvedSecretTraceProvenance']

  constructor(options: McpClientOptions) {
    this.config = options.config
    this.securityPolicy = options.securityPolicy ?? {
      requireConsent: true,
      auditLevel: 'basic',
      maxToolExecutionsPerHour: 1000,
    }
    this.onToolsChanged = options.onToolsChanged
    this.authProvider = options.authProvider
    this.resolvedSecretTraceProvenance = options.resolvedSecretTraceProvenance
    const resolvedIP = options.resolvedIP

    this.connectionStatus = { connected: false }

    if (!this.config.url) {
      throw new McpError('URL required for Streamable HTTP transport')
    }
    // A header still sealed did not open under this deployment's key; never send it upstream.
    if (Object.values(this.config.headers ?? {}).some(isSealed)) {
      throw new McpError('An MCP server header could not be decrypted')
    }

    if (
      this.config.authType === 'oauth' &&
      this.authProvider == null &&
      !options.oauthCredentials
    ) {
      throw new McpError('OAuth MCP server requires OAuth credentials')
    }
    if (options.oauthCredentials && this.authProvider) {
      throw new McpError('OAuth MCP server must use one authentication strategy')
    }
    const useOauth = this.config.authType === 'oauth'
    // The transport never runs on the global fetch: the guard validates addresses
    // per-connect and redirects per-hop whether or not a caller validated the URL
    // first. A private/loopback resolvedIP only reaches here on a self-hosted
    // deployment whose policy permits it, and that case pins to the address that
    // was validated rather than to whatever the name resolves to next.
    const guarded =
      resolvedIP && isPrivateIp(resolvedIP)
        ? createPinnedPrivateMcpFetch(resolvedIP, this.config.url)
        : createGuardedMcpFetch(this.config.url)
    this.closeGuardedTransport = guarded.close
    const oauthFetch = useOauth
      ? createMcpEndpointFetch(guarded.fetch, {
          serverUrl: this.config.url,
          headers: this.config.headers,
        })
      : undefined
    const transportFetch =
      options.oauthCredentials && oauthFetch
        ? createCoordinatedMcpOauthFetch(options.oauthCredentials, {
            serverUrl: this.config.url,
            fetch: oauthFetch,
          })
        : guardPinnedTokenResponses(this.authProvider, oauthFetch ?? guarded.fetch)
    // The SDK sends some requests (e.g. `notifications/cancelled` from an abort listener)
    // from whatever context fired the callback, which may carry no outbound scope.
    const runInOutboundScope = captureOutboundScopeFallback()
    this.transport = new StreamableHTTPClientTransport(new URL(this.config.url), {
      authProvider: useOauth ? this.authProvider : undefined,
      ...(useOauth ? {} : { requestInit: { headers: this.config.headers } }),
      fetch: (input, init) => runInOutboundScope(() => transportFetch(input, init)),
      // The SDK's default ('same-origin') refuses cross-origin redirects; the guarded
      // fetch already follows them with per-hop SSRF checks and cross-origin header stripping.
      redirectPolicy: 'follow',
    })

    this.client = new Client(
      {
        name: 'sim-platform',
        version: '1.0.0',
      },
      {
        capabilities: {},
      }
    )

    this.client.onerror = (error) => {
      const fields = {
        serverId: this.config.id,
        phase: 'transport',
        sessionIdPresent: Boolean(this.transport.sessionId),
        error: getSafeErrorDiagnostics(error),
      }
      // Closing the session ends its streams; that is not a fault.
      if (this.closing) {
        logger.debug('MCP transport closed', fields)
      } else {
        logger.warn(`MCP transport error for ${this.config.name}`, fields)
      }
    }
    // The SDK also closes the transport itself, as when a connect fails or is cancelled; the
    // requests that close aborts then fail as teardown, not as transport faults.
    this.client.onclose = () => {
      this.closing = true
    }
  }

  getResolvedSecretTraceProvenance(): McpClientOptions['resolvedSecretTraceProvenance'] {
    return this.resolvedSecretTraceProvenance
      ? structuredClone(this.resolvedSecretTraceProvenance)
      : undefined
  }

  /**
   * Initialize connection to MCP server.
   * If an `onToolsChanged` callback was provided, registers a notification handler
   * for `notifications/tools/list_changed` after connecting.
   */
  async connect(options: McpClientConnectOptions = {}): Promise<void> {
    const startedAt = Date.now()
    const configuredTimeout = this.config.timeout
    const timeoutMs = Math.min(
      configuredTimeout !== undefined && Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? Math.floor(configuredTimeout)
        : MCP_CLIENT_CONSTANTS.CLIENT_TIMEOUT,
      MCP_CLIENT_CONSTANTS.CONNECT_MAX_TIMEOUT_MS
    )
    const headerNames = Object.keys(this.config.headers ?? {}).sort()
    const hasUnresolvedEnvRefs = [
      this.config.url ?? '',
      ...Object.values(this.config.headers ?? {}),
    ].some((value) => createEnvVarPattern().test(value))
    const diagnostics = {
      serverId: this.config.id,
      authType: this.config.authType ?? (headerNames.length > 0 ? 'headers' : 'none'),
      headerNames,
      hasUnresolvedEnvRefs,
      phase: 'initialize',
      timeoutMs,
    }
    logger.info(`Connecting to MCP server: ${this.config.name} (${this.config.transport})`, {
      ...diagnostics,
      outcome: 'started' satisfies ConnectionOutcome,
    })

    try {
      await this.client.connect(this.transport, {
        timeout: timeoutMs,
        signal: options.signal,
      })
      if (options.signal?.aborted || options.isCancelled?.()) {
        this.closing = true
        await this.client.close().catch((error) => {
          logger.warn('Error closing cancelled MCP connection', {
            serverName: this.config.name,
            error: getSafeErrorDiagnostics(error),
          })
        })
        // The Agent is released by the shared catch below, which this throw enters.
        throw new McpConnectionError('Connection attempt cancelled', this.config.name)
      }

      this.isConnected = true
      this.connectionStatus.connected = true
      this.connectionStatus.lastConnected = new Date()

      if (this.onToolsChanged) {
        this.client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
          if (!this.isConnected) return
          logger.info('Received tools/list_changed notification', { serverName: this.config.name })
          this.onToolsChanged?.(this.config.id)
        })
        logger.info('Registered tools/list_changed notification handler', {
          serverName: this.config.name,
        })
      }

      logger.info(`Successfully connected to MCP server: ${this.config.name}`, {
        ...diagnostics,
        durationMs: Date.now() - startedAt,
        outcome: 'connected' satisfies ConnectionOutcome,
        protocolVersion: this.getNegotiatedVersion(),
      })
    } catch (error) {
      this.isConnected = false
      // A failed connect discards this client without a disconnect(), so release the Agent here.
      await this.closeTransportAgent()
      const errorMessage = getErrorMessage(error, 'Unknown error')
      const outcome = classifyConnectionOutcome(error, this.config.authType)
      const aborted = options.signal?.aborted === true
      const fields = {
        ...diagnostics,
        durationMs: Date.now() - startedAt,
        error: getSafeErrorDiagnostics(error),
        outcome: (aborted ? 'cancelled' : outcome) satisfies ConnectionOutcome,
      }
      // A caller-aborted connect is not a server fault.
      if (aborted) {
        logger.info(`Failed to connect to MCP server ${this.config.name}`, fields)
      } else {
        logger.warn(`Failed to connect to MCP server ${this.config.name}`, fields)
      }
      if (outcome === 'authorization_required') {
        this.connectionStatus.lastError = undefined
        throw error
      }
      if (error instanceof UnauthorizedError) {
        this.connectionStatus.lastError = 'Authentication failed'
        throw error
      }
      this.connectionStatus.lastError = errorMessage
      throw new McpConnectionError(errorMessage, this.config.name)
    }
  }

  async disconnect(): Promise<void> {
    logger.info(`Disconnecting from MCP server: ${this.config.name}`)
    this.closing = true

    try {
      await this.client.close()
    } catch (error) {
      logger.warn('Error during MCP disconnect', {
        serverName: this.config.name,
        error: getSafeErrorDiagnostics(error),
      })
    }

    await this.closeTransportAgent()

    this.isConnected = false
    this.connectionStatus.connected = false
    logger.info(`Disconnected from MCP server: ${this.config.name}`)
  }

  /**
   * Tears down the guarded transport's Agent, releasing its sockets. Must run
   * on every terminal path — successful disconnect, and failed or cancelled connect —
   * since a failed `connect()` discards this client without a `disconnect()` call.
   * Idempotent: the handle is cleared before use so repeat calls (a failed connect
   * followed by the caller's `disconnect()`) never destroy the same Agent twice.
   */
  private async closeTransportAgent(): Promise<void> {
    const close = this.closeGuardedTransport
    if (!close) return
    this.closeGuardedTransport = undefined
    try {
      await close()
    } catch (error) {
      logger.warn('Error closing pinned MCP transport', {
        serverName: this.config.name,
        error: getSafeErrorDiagnostics(error),
      })
    }
  }

  getStatus(): McpConnectionStatus {
    return { ...this.connectionStatus }
  }

  async listTools(
    signal?: AbortSignal,
    options: { requireComplete?: boolean } = {}
  ): Promise<McpTool[]> {
    if (!this.isConnected) {
      throw new McpConnectionError('Not connected to server', this.config.name)
    }

    const configuredTimeout = this.config.timeout
    const idleTimeoutMs = Math.min(
      configuredTimeout !== undefined && Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? Math.floor(configuredTimeout)
        : MCP_CLIENT_CONSTANTS.LIST_TOOLS_TIMEOUT_MS,
      getMaxExecutionTimeout(),
      MCP_CLIENT_CONSTANTS.LIST_TOOLS_MAX_TOTAL_TIMEOUT_MS
    )
    const maxTotalTimeoutMs = MCP_CLIENT_CONSTANTS.LIST_TOOLS_MAX_TOTAL_TIMEOUT_MS
    const startedAt = Date.now()

    // The SDK's `listTools()` returns a single page; a server that paginates via
    // `nextCursor` would otherwise be silently truncated to page one. Follow the
    // cursor, bounded by four independent budgets — pages, tool count, byte size,
    // and aggregate wall-clock — plus a repeated-cursor guard, since a page cap
    // alone can't stop a server that returns a fresh cursor with no new tools.
    const deadline = startedAt + maxTotalTimeoutMs
    const maxPages = MCP_CLIENT_CONSTANTS.LIST_TOOLS_MAX_PAGES
    const tools: McpTool[] = []
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let bytes = 0
    let pagesFetched = 0
    let truncated: string | undefined
    let reachedEnd = false

    try {
      for (let page = 0; page < maxPages; page++) {
        const remainingMs = deadline - Date.now()
        if (remainingMs <= 0) {
          truncated = 'aggregate timeout'
          break
        }
        const result: ListToolsResult = await this.client.listTools(
          cursor ? { cursor } : undefined,
          {
            // resetTimeoutOnProgress only takes effect when onprogress is supplied.
            timeout: Math.min(idleTimeoutMs, remainingMs),
            maxTotalTimeout: remainingMs,
            resetTimeoutOnProgress: true,
            signal,
            onprogress: (progress) => {
              logger.debug(`Tool discovery progress from ${this.config.name}`, {
                serverId: this.config.id,
                progress: progress.progress,
                total: progress.total,
              })
            },
          }
        )
        pagesFetched++

        if (!result.tools || !Array.isArray(result.tools)) {
          logger.warn('Invalid MCP tools response', { serverName: this.config.name })
          reachedEnd = true
          break
        }

        for (const tool of result.tools) {
          if (tools.length >= MCP_CLIENT_CONSTANTS.LIST_TOOLS_MAX_TOOLS) {
            truncated = 'tool count'
            break
          }
          bytes += Buffer.byteLength(JSON.stringify(tool), 'utf8')
          if (bytes > MCP_CLIENT_CONSTANTS.LIST_TOOLS_MAX_BYTES) {
            truncated = 'byte size'
            break
          }
          const outputSchema = readMcpToolOutputSchema(tool.outputSchema)
          const annotations = readMcpToolAnnotations(tool.annotations)
          tools.push({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema as McpTool['inputSchema'],
            ...(outputSchema ? { outputSchema } : {}),
            ...(annotations ? { annotations } : {}),
            serverId: this.config.id,
            serverName: this.config.name,
          })
        }
        if (truncated) break

        const next = result.nextCursor
        if (!next) {
          reachedEnd = true
          break // missing/empty cursor = end of results (spec)
        }
        if (seenCursors.has(next)) {
          truncated = 'repeated cursor'
          break
        }
        seenCursors.add(next)
        cursor = next
      }

      // The loop can exhaust `maxPages` with a cursor still pending — that's a page-cap
      // truncation, distinct from a natural end (`reachedEnd`) or an explicit budget hit.
      if (!truncated && !reachedEnd) truncated = 'page cap'
      if (truncated) {
        logger.warn(`Tool discovery truncated for server ${this.config.name}`, {
          serverId: this.config.id,
          reason: truncated,
          toolsCollected: tools.length,
          pagesFetched,
        })
        if (options.requireComplete) {
          throw new McpConnectionError(
            `Tool discovery was truncated by the ${truncated} limit`,
            this.config.name
          )
        }
      }

      return tools
    } catch (error) {
      signal?.throwIfAborted()
      logger.error(`Failed to list tools from server ${this.config.name}`, {
        serverId: this.config.id,
        phase: 'tools/list',
        durationMs: Date.now() - startedAt,
        idleTimeoutMs,
        maxTotalTimeoutMs,
        pagesFetched,
        toolsCollected: tools.length,
        sessionIdPresent: Boolean(this.transport.sessionId),
        error: getSafeErrorDiagnostics(error),
      })
      if (options.requireComplete) throw error

      // At least one page succeeded → keep its (possibly empty) partial result rather than
      // failing discovery and marking the server unhealthy; only a page-one failure throws.
      if (pagesFetched > 0) return tools
      throw error
    }
  }

  async callTool(toolCall: McpToolCall, options: McpToolCallOptions = {}): Promise<McpToolResult> {
    if (!this.isConnected) {
      throw new McpConnectionError('Not connected to server', this.config.name)
    }

    const consentRequest: McpConsentRequest = {
      type: 'tool_execution',
      context: {
        serverId: this.config.id,
        serverName: this.config.name,
        action: toolCall.name,
        description: `Execute tool '${toolCall.name}' on ${this.config.name}`,
        dataAccess: Object.keys(toolCall.arguments || {}),
        sideEffects: ['tool_execution'],
      },
      expires: Date.now() + 5 * 60 * 1000,
    }

    const consentResponse = await this.requestConsent(consentRequest)
    if (!consentResponse.granted) {
      throw new McpError(`User consent denied for tool execution: ${toolCall.name}`, -32000, {
        consentAuditId: consentResponse.auditId,
      })
    }

    try {
      logger.info(`Calling tool ${toolCall.name} on server ${this.config.name}`, {
        consentAuditId: consentResponse.auditId,
        protocolVersion: this.getNegotiatedVersion(),
      })

      const sdkResult = await this.client.callTool(
        { name: toolCall.name, arguments: toolCall.arguments },
        undefined,
        {
          timeout:
            options.timeoutMs !== undefined && options.timeoutMs > 0
              ? options.timeoutMs
              : getMaxExecutionTimeout(),
          signal: options.signal,
        }
      )

      return sdkResult as McpToolResult
    } catch (error) {
      // A caller-aborted call is not a server fault.
      if (options.signal?.aborted) {
        logger.debug('MCP tool call aborted by caller', {
          serverId: this.config.id,
          toolName: toolCall.name,
          error: getSafeErrorDiagnostics(error),
        })
      } else {
        logger.error('MCP tool call failed', {
          serverId: this.config.id,
          toolName: toolCall.name,
          error: getSafeErrorDiagnostics(error),
        })
      }
      throw error
    }
  }

  async ping(timeoutMs?: number): Promise<{ _meta?: Record<string, any> }> {
    if (!this.isConnected) {
      throw new McpConnectionError('Not connected to server', this.config.name)
    }

    try {
      logger.info('Sending ping to server', { serverName: this.config.name })
      // Bound the ping so a half-open connection (no FIN/RST, so `onclose` never
      // fires) is detected quickly instead of stalling on the SDK's 60s default.
      const response = await this.client.ping(
        timeoutMs !== undefined ? { timeout: timeoutMs } : undefined
      )
      logger.info('Ping successful', { serverName: this.config.name })
      return response
    } catch (error) {
      logger.warn('Ping failed', {
        serverName: this.config.name,
        error: getSafeErrorDiagnostics(error),
      })
      throw error
    }
  }

  hasListChangedCapability(): boolean {
    return !!this.client.getServerCapabilities()?.tools?.listChanged
  }

  /** Chains with the SDK's internal onclose handler so its cleanup still runs. */
  onClose(callback: () => void): void {
    const existingHandler = this.transport.onclose
    this.transport.onclose = () => {
      existingHandler?.()
      callback()
    }
  }

  getConfig(): McpServerConfig {
    return { ...this.config }
  }

  static getVersionInfo(): McpVersionInfo {
    return {
      supported: [...SUPPORTED_PROTOCOL_VERSIONS],
      preferred: LATEST_PROTOCOL_VERSION,
    }
  }

  /** The protocol version agreed during initialize, which the transport records. */
  getNegotiatedVersion(): string | undefined {
    return this.transport.protocolVersion
  }

  getSessionId(): string | undefined {
    return this.transport.sessionId
  }

  async requestConsent(consentRequest: McpConsentRequest): Promise<McpConsentResponse> {
    if (!this.securityPolicy.requireConsent) {
      return { granted: true, auditId: `audit-${Date.now()}` }
    }

    const { serverId, serverName, action, sideEffects } = consentRequest.context

    if (this.securityPolicy.blockedOrigins?.includes(this.config.url || '')) {
      logger.warn(`Tool execution blocked: Server ${serverName} is in blocked origins`)
      return {
        granted: false,
        auditId: `audit-blocked-${Date.now()}`,
      }
    }

    if (this.securityPolicy.auditLevel === 'detailed') {
      logger.info(`Consent requested for ${action} on ${serverName}`, {
        serverId,
        action,
        sideEffects,
        timestamp: new Date().toISOString(),
      })
    }

    return {
      granted: true,
      expires: consentRequest.expires,
      auditId: `audit-${serverId}-${Date.now()}`,
    }
  }
}
