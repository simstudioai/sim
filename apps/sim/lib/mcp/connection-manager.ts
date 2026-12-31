import { createLogger } from '@sim/logger'
/**
 * MCP Connection Manager
 *
 * Maintains persistent connections to MCP servers that support
 * `notifications/tools/list_changed`. When a notification arrives,
 * the manager invalidates the tools cache and emits a ToolsChangedEvent
 * so the frontend SSE endpoint can push updates to browsers.
 *
 * Servers that do not support `listChanged` fall back to the existing
 * stale-time cache approach — no persistent connection is kept.
 */
import { toError } from '@sim/utils/errors'
import { backoffWithJitter } from '@sim/utils/retry'
import { isTest } from '@/lib/core/config/env-flags'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import { McpClient } from '@/lib/mcp/client'
import { validateMcpDomain, validateMcpServerSsrf } from '@/lib/mcp/domain-check'
import { getOrCreateOauthRow, loadPreregisteredClient, SimMcpOauthProvider } from '@/lib/mcp/oauth'
import { mcpPubSub } from '@/lib/mcp/pubsub'
import {
  type ManagedConnectionState,
  type McpClientOptions,
  McpOauthAuthorizationRequiredError,
  type McpServerConfig,
  type McpToolsChangedCallback,
  type ToolsChangedEvent,
} from '@/lib/mcp/types'

const logger = createLogger('McpConnectionManager')

const MAX_CONNECTIONS = 50
const MAX_RECONNECT_ATTEMPTS = 10
const BASE_RECONNECT_DELAY_MS = 1000
const CONNECT_TIMEOUT_MS = 15_000
const IDLE_TIMEOUT_MS = 30 * 60 * 1000 // 30 minutes
const IDLE_CHECK_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes

type ToolsChangedListener = (event: ToolsChangedEvent) => void

async function withConnectTimeout(client: McpClient, serverName: string): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const connectPromise = client.connect({ isCancelled: () => timedOut })
  try {
    await Promise.race([
      connectPromise,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true
          reject(new Error(`Timed out connecting to MCP server ${serverName}`))
        }, CONNECT_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    if (timedOut) {
      void connectPromise.catch(() => {})
    }
    await client.disconnect().catch(() => {})
    throw error
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

/**
 * Cache key for managed connections.
 * MCP servers are workspace-owned, so OAuth/header/no-auth connections are
 * keyed by server and share the same workspace-scoped server credentials.
 */
function connectionKey(config: McpServerConfig): string {
  return config.id
}

export class McpConnectionManager {
  private connections = new Map<string, McpClient>()
  private states = new Map<string, ManagedConnectionState>()
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private listeners = new Set<ToolsChangedListener>()
  /** Connects in flight, marked `stale` when the server's settings change before they finish. */
  private connectingServers = new Map<string, { settings: string; stale: boolean }>()
  private idleCheckTimer: ReturnType<typeof setInterval> | null = null
  private disposed = false
  private unsubscribePubSub?: () => void

  /**
   * Subscribe to tools-changed events from any managed connection.
   * Returns an unsubscribe function.
   */
  subscribe(listener: ToolsChangedListener): () => void {
    this.joinCrossProcessEvents()
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Joins the cross-process tools-changed channel on the first subscriber rather than at
   * construction: the manager is built at import, which `next build` runs without REDIS_URL.
   * A subscriber that arrives before Redis is reachable is still served locally, and the
   * next subscriber tries again.
   */
  private joinCrossProcessEvents(): void {
    if (this.disposed || this.unsubscribePubSub) return
    try {
      this.unsubscribePubSub = mcpPubSub.onToolsChanged((event) => {
        this.notifyLocalListeners(event)
      })
    } catch (error) {
      logger.warn('Could not join the MCP tools-changed channel; retrying on the next subscriber', {
        error: toError(error).message,
      })
    }
  }

  /**
   * Establish a persistent connection to an MCP server.
   * If the server supports `listChanged`, the connection is kept alive
   * and notifications are forwarded to subscribers.
   *
   * If the server does NOT support `listChanged`, the client is disconnected
   * immediately — there's nothing to listen for.
   *
   * `config` must already have its env-var references resolved. The destination
   * is validated here on every dial, including reconnects, so the address is
   * never carried over from an earlier resolution.
   *
   * `settings` identifies the stored settings `config` was resolved from. A connection opened
   * with different ones is replaced, so one that outlived an edit ends at the next connect.
   *
   * @throws McpDomainNotAllowedError when the domain is not allowlisted
   * @throws McpSsrfError when the egress policy refuses the destination
   * @throws McpDnsResolutionError when the hostname cannot be resolved
   */
  async connect(
    config: McpServerConfig,
    userId: string,
    workspaceId: string,
    settings: string
  ): Promise<{ supportsListChanged: boolean }> {
    if (this.disposed) {
      logger.warn('Connection manager is disposed, ignoring connect request')
      return { supportsListChanged: false }
    }

    const key = connectionKey(config)
    const previous = this.connectingServers.get(key) ?? this.states.get(key)
    if (previous && previous.settings !== settings) await this.disconnectServer(config.id)

    if (this.connections.has(key) || this.connectingServers.has(key)) {
      logger.info('Already has a managed connection or is connecting, skipping', {
        serverName: config.name,
      })
      const state = this.states.get(key)
      return { supportsListChanged: Boolean(state?.connected && state.supportsListChanged) }
    }

    if (this.connections.size >= MAX_CONNECTIONS) {
      logger.warn(`Max connections (${MAX_CONNECTIONS}) reached, cannot connect to ${config.name}`)
      return { supportsListChanged: false }
    }

    const connecting = { settings, stale: false }
    this.connectingServers.set(key, connecting)

    try {
      return await withResourceOutboundScope({ workspaceId }, async () => {
        const onToolsChanged: McpToolsChangedCallback = () => {
          this.handleToolsChanged(key)
        }

        let oauthCredentials: McpClientOptions['oauthCredentials']
        if (config.authType === 'oauth') {
          const serverUrl = config.url
          if (!serverUrl) throw new Error('OAuth MCP server requires a URL')
          const row = await getOrCreateOauthRow({
            mcpServerId: config.id,
            userId,
            workspaceId,
          })
          if (!row.tokens) {
            logger.info(
              'OAuth server has no workspace tokens — skipping persistent connection until authorized',
              { serverName: config.name }
            )
            return { supportsListChanged: false }
          }
          oauthCredentials = {
            credentialId: config.id,
            initialProvider: new SimMcpOauthProvider({
              row,
              serverUrl,
              preregistered: await loadPreregisteredClient(config.id, serverUrl),
            }),
            loadProvider: async () => {
              const current = await getOrCreateOauthRow({
                mcpServerId: config.id,
                userId,
                workspaceId,
              })
              if (!current.tokens) {
                throw new McpOauthAuthorizationRequiredError(config.id, config.name)
              }
              const preregistered = await loadPreregisteredClient(config.id, serverUrl)
              return new SimMcpOauthProvider({ row: current, serverUrl, preregistered })
            },
          }
        }

        validateMcpDomain(config.url)
        const resolvedIP = await validateMcpServerSsrf(config.url)

        const client = new McpClient({
          config,
          securityPolicy: {
            requireConsent: false,
            auditLevel: 'basic',
            maxToolExecutionsPerHour: 1000,
          },
          onToolsChanged,
          resolvedIP: resolvedIP ?? undefined,
          oauthCredentials,
        })

        try {
          await withConnectTimeout(client, config.name)
        } catch (error) {
          logger.error('Failed to connect for persistent monitoring:', error, {
            serverName: config.name,
          })
          return { supportsListChanged: false }
        }

        const supportsListChanged = client.hasListChangedCapability()

        if (!supportsListChanged) {
          logger.info('Server does not support listChanged — disconnecting (fallback to cache)', {
            serverName: config.name,
          })
          await client.disconnect()
          return { supportsListChanged: false }
        }

        if (connecting.stale) {
          await client.disconnect()
          return { supportsListChanged: false }
        }

        this.clearReconnectTimer(key)

        this.connections.set(key, client)
        this.states.set(key, {
          serverId: config.id,
          serverName: config.name,
          workspaceId,
          userId,
          connected: true,
          supportsListChanged: true,
          settings,
          reconnectAttempts: 0,
          lastActivity: Date.now(),
        })

        client.onClose(() => {
          this.handleDisconnect(config, userId, workspaceId)
        })

        this.ensureIdleCheck()

        logger.info('Persistent connection established (listChanged supported)', {
          serverName: config.name,
        })
        return { supportsListChanged: true }
      })
    } finally {
      this.connectingServers.delete(key)
    }
  }

  /**
   * Disconnect a managed connection by internal cache key.
   */
  private async disconnectByKey(key: string): Promise<void> {
    this.clearReconnectTimer(key)

    const client = this.connections.get(key)
    if (client) {
      this.connections.delete(key)
      this.states.delete(key)
      try {
        await client.disconnect()
      } catch (error) {
        logger.warn(`Error disconnecting managed client ${key}:`, error)
      }
    } else {
      this.states.delete(key)
    }

    logger.info(`Managed connection removed: ${key}`)
  }

  /**
   * Disconnect the managed connection for the given server, including one still connecting or
   * waiting to reconnect, so nothing keeps using the settings it was opened with.
   */
  async disconnectServer(serverId: string): Promise<void> {
    const connecting = this.connectingServers.get(serverId)
    if (connecting) connecting.stale = true
    if (this.states.has(serverId)) await this.disconnectByKey(serverId)
  }

  /**
   * Check whether a managed connection exists for the given server.
   */
  hasConnection(serverId: string): boolean {
    for (const state of this.states.values()) {
      if (state.serverId === serverId) return true
    }
    return false
  }

  /**
   * Get all managed connection states (for diagnostics).
   */
  getAllStates(): ManagedConnectionState[] {
    return [...this.states.values()]
  }

  /**
   * Dispose all connections and timers.
   */
  dispose(): void {
    this.disposed = true

    this.unsubscribePubSub?.()

    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer)
    }
    this.reconnectTimers.clear()

    if (this.idleCheckTimer) {
      clearInterval(this.idleCheckTimer)
      this.idleCheckTimer = null
    }

    const disconnects = [...this.connections.entries()].map(async ([id, client]) => {
      try {
        await client.disconnect()
      } catch (error) {
        logger.warn(`Error disconnecting ${id} during dispose:`, error)
      }
    })

    Promise.allSettled(disconnects).then(() => {
      logger.info('Connection manager disposed')
    })

    this.connections.clear()
    this.states.clear()
    this.listeners.clear()
    this.connectingServers.clear()
  }

  /**
   * Notify only process-local listeners.
   * Called by the pub/sub subscription (receives events from all processes).
   */
  private notifyLocalListeners(event: ToolsChangedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        logger.error('Error in tools-changed listener:', error)
      }
    }
  }

  /**
   * Handle a tools/list_changed notification from an external MCP server.
   * Publishes to pub/sub so all processes are notified.
   */
  private handleToolsChanged(key: string): void {
    const state = this.states.get(key)
    if (!state) return

    state.lastActivity = Date.now()

    const event: ToolsChangedEvent = {
      serverId: state.serverId,
      workspaceId: state.workspaceId,
      timestamp: Date.now(),
    }

    logger.info('Tools changed — publishing to pub/sub', { serverName: state.serverName })

    mcpPubSub.publishToolsChanged(event)
  }

  private handleDisconnect(config: McpServerConfig, userId: string, workspaceId: string): void {
    const key = connectionKey(config)
    const state = this.states.get(key)

    if (!state || this.disposed) return

    state.connected = false
    this.connections.delete(key)

    logger.warn('Persistent connection lost, scheduling reconnect', { serverName: config.name })

    this.scheduleReconnect(config, userId, workspaceId)
  }

  private scheduleReconnect(config: McpServerConfig, userId: string, workspaceId: string): void {
    const key = connectionKey(config)
    const state = this.states.get(key)

    if (!state || this.disposed) return

    if (state.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      logger.error(`Max reconnect attempts (${MAX_RECONNECT_ATTEMPTS}) reached — giving up`, {
        serverName: config.name,
      })
      this.states.delete(key)
      return
    }

    state.reconnectAttempts++
    const delay = backoffWithJitter(state.reconnectAttempts, null, {
      baseMs: BASE_RECONNECT_DELAY_MS,
      maxMs: 60_000,
    })

    logger.info(
      `Reconnecting in ${delay}ms (attempt ${state.reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS})`,
      { serverName: config.name }
    )

    this.clearReconnectTimer(key)

    const timer = setTimeout(async () => {
      this.reconnectTimers.delete(key)

      if (this.disposed) return

      const currentState = this.states.get(key)
      if (currentState?.connected) {
        logger.info('Connection already re-established externally, skipping reconnect', {
          serverName: config.name,
        })
        return
      }

      this.connections.delete(key)

      try {
        const result = await this.connect(config, userId, workspaceId, state.settings)
        if (result.supportsListChanged) {
          logger.info('Reconnected successfully', { serverName: config.name })
          return
        }
      } catch (error) {
        logger.error('Reconnect failed:', error, { serverName: config.name })
      }
      // Gone when the server was disconnected during the attempt, which ends the retries.
      if (this.states.get(key) !== state) return
      state.lastActivity = Date.now()
      this.scheduleReconnect(config, userId, workspaceId)
    }, delay)

    this.reconnectTimers.set(key, timer)
  }

  private clearReconnectTimer(key: string): void {
    const timer = this.reconnectTimers.get(key)
    if (timer) {
      clearTimeout(timer)
      this.reconnectTimers.delete(key)
    }
  }

  private ensureIdleCheck(): void {
    if (this.idleCheckTimer) return

    this.idleCheckTimer = setInterval(() => {
      const now = Date.now()
      for (const [key, state] of this.states) {
        if (now - state.lastActivity > IDLE_TIMEOUT_MS) {
          logger.info('Idle timeout reached, disconnecting managed connection', {
            serverName: state.serverName,
          })
          this.disconnectByKey(key)
        }
      }

      if (this.states.size === 0 && this.idleCheckTimer) {
        clearInterval(this.idleCheckTimer)
        this.idleCheckTimer = null
      }
    }, IDLE_CHECK_INTERVAL_MS)
  }
}

type McpManagerGlobal = typeof globalThis & {
  _mcpConnectionManager?: McpConnectionManager | null
}

const _g = globalThis as McpManagerGlobal
if (!('_mcpConnectionManager' in _g)) {
  _g._mcpConnectionManager = isTest ? null : new McpConnectionManager()
}

export const mcpConnectionManager: McpConnectionManager | null = _g._mcpConnectionManager ?? null
