import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { mcpOauthMock, mcpOauthMockFns } from '@sim/testing/mocks/mcp-oauth.mock'
import { mcpPubsubMock } from '@sim/testing/mocks/mcp-pubsub.mock'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface MockMcpClient {
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  hasListChangedCapability: ReturnType<typeof vi.fn>
  onClose: ReturnType<typeof vi.fn>
}

function serverConfig(id: string, name = `Server ${id}`) {
  return {
    id,
    name,
    transport: 'streamable-http' as const,
    url: `https://${id}.example.com/mcp`,
  }
}

const {
  MockMcpClientConstructor,
  mockValidateMcpDomain,
  mockValidateMcpServerSsrf,
  mockWithResourceOutboundScope,
} = vi.hoisted(() => ({
  mockWithResourceOutboundScope: vi.fn(),
  MockMcpClientConstructor: vi.fn(),
  mockValidateMcpDomain: vi.fn(),
  mockValidateMcpServerSsrf: vi.fn(),
}))

vi.mock('@/lib/core/network/resource-scope.server', () => ({
  withResourceOutboundScope: mockWithResourceOutboundScope,
}))

vi.mock('@/lib/mcp/pubsub', () => mcpPubsubMock)
vi.mock('@/lib/mcp/client', () => ({
  McpClient: MockMcpClientConstructor,
}))
vi.mock('@/lib/mcp/domain-check', () => ({
  validateMcpDomain: mockValidateMcpDomain,
  validateMcpServerSsrf: mockValidateMcpServerSsrf,
}))
vi.mock('@/lib/mcp/oauth', () => mcpOauthMock)

import { McpConnectionManager } from '@/lib/mcp/connection-manager'
import type { McpClientOptions } from '@/lib/mcp/types'

const mockGetOrCreateOauthRow = mcpOauthMockFns.mockGetOrCreateOauthRow

/** Every client the manager opens connects and supports listChanged, except as `client` says. */
function mockClients(client: (options: McpClientOptions) => Partial<MockMcpClient>): void {
  function build(options: McpClientOptions): MockMcpClient {
    return {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      hasListChangedCapability: vi.fn().mockReturnValue(true),
      onClose: vi.fn(),
      ...client(options),
    }
  }
  MockMcpClientConstructor.mockImplementation(build)
}

beforeAll(() => {
  setEnvFlags({ isTest: false })
})

afterAll(resetEnvFlagsMock)

describe('McpConnectionManager', () => {
  let manager: McpConnectionManager | null = null

  beforeEach(() => {
    mockWithResourceOutboundScope.mockImplementation((_owner, run) => run())
    mockValidateMcpServerSsrf.mockResolvedValue('93.184.216.34')
    mockGetOrCreateOauthRow.mockResolvedValue({
      id: 'oauth-row-1',
      mcpServerId: 'server-oauth',
      userId: 'authorizer-1',
      workspaceId: 'ws-1',
      clientInformation: null,
      tokens: { access_token: 'workspace-token', token_type: 'Bearer' },
      codeVerifier: null,
      state: null,
      updatedAt: new Date(),
    })
  })

  afterEach(() => {
    manager?.dispose()
    manager = null
    vi.useRealTimers()
  })

  function createFreshManager(): McpConnectionManager {
    const mgr = new McpConnectionManager()
    manager = mgr
    return mgr
  }

  describe('concurrent connect() guard', () => {
    it('allows retrying a connection after workspace ownership resolution fails', async () => {
      const connect = vi.fn().mockResolvedValue(undefined)
      MockMcpClientConstructor.mockImplementation(
        class {
          connect = connect
          disconnect = vi.fn().mockResolvedValue(undefined)
          hasListChangedCapability = () => true
          onClose = vi.fn()
        }
      )
      const mgr = createFreshManager()
      const config = serverConfig('server-retry')
      mockWithResourceOutboundScope.mockRejectedValueOnce(new Error('Workspace unavailable'))

      await expect(mgr.connect(config, 'user-1', 'ws-1', 'settings')).rejects.toThrow(
        'Workspace unavailable'
      )
      expect(MockMcpClientConstructor).not.toHaveBeenCalled()
      await expect(mgr.connect(config, 'user-1', 'ws-1', 'settings')).resolves.toEqual({
        supportsListChanged: true,
      })
      expect(connect).toHaveBeenCalledOnce()
    })

    it('creates only one client when two connect() calls race for the same serverId', async () => {
      const deferred = createDeferred<void>()
      const instances: MockMcpClient[] = []

      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            const instance: MockMcpClient = {
              connect: vi.fn().mockImplementation(() => deferred.promise),
              disconnect: vi.fn().mockResolvedValue(undefined),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn(),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )

      const mgr = createFreshManager()

      const config = serverConfig('server-1')

      const p1 = mgr.connect(config, 'user-1', 'ws-1', 'settings')
      const p2 = mgr.connect(config, 'user-1', 'ws-1', 'settings')

      deferred.resolve()
      const [r1, r2] = await Promise.all([p1, p2])

      expect(instances).toHaveLength(1)
      expect(r1.supportsListChanged).toBe(true)
      expect(r2.supportsListChanged).toBe(false)
    })

    it('shares OAuth managed connections across workspace users for the same server', async () => {
      const instances: MockMcpClient[] = []

      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            const instance: MockMcpClient = {
              connect: vi.fn().mockResolvedValue(undefined),
              disconnect: vi.fn().mockResolvedValue(undefined),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn(),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )

      const mgr = createFreshManager()
      const config = { ...serverConfig('server-oauth'), authType: 'oauth' as const }

      const r1 = await mgr.connect(config, 'user-1', 'ws-1', 'settings')
      const r2 = await mgr.connect(config, 'user-2', 'ws-1', 'settings')

      expect(instances).toHaveLength(1)
      expect(r1.supportsListChanged).toBe(true)
      expect(r2.supportsListChanged).toBe(true)
      expect(mockGetOrCreateOauthRow).toHaveBeenCalledTimes(1)
      expect(mockGetOrCreateOauthRow).toHaveBeenCalledWith({
        mcpServerId: 'server-oauth',
        userId: 'user-1',
        workspaceId: 'ws-1',
      })
      const options: McpClientOptions = MockMcpClientConstructor.mock.calls[0][0]
      expect(options.authProvider).toBeUndefined()
      expect(options.oauthCredentials?.credentialId).toBe('server-oauth')
      await options.oauthCredentials?.loadProvider()
      expect(mockGetOrCreateOauthRow).toHaveBeenCalledTimes(2)
    })

    it('cleans up connectingServers when connect() throws', async () => {
      let callCount = 0
      const instances: MockMcpClient[] = []

      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            callCount++
            const instance: MockMcpClient = {
              connect:
                callCount === 1
                  ? vi.fn().mockRejectedValue(new Error('Connection refused'))
                  : vi.fn().mockResolvedValue(undefined),
              disconnect: vi.fn().mockResolvedValue(undefined),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn(),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )

      const mgr = createFreshManager()

      const config = serverConfig('server-3')

      const r1 = await mgr.connect(config, 'user-1', 'ws-1', 'settings')
      expect(r1.supportsListChanged).toBe(false)

      const r2 = await mgr.connect(config, 'user-1', 'ws-1', 'settings')
      expect(r2.supportsListChanged).toBe(true)
      expect(instances).toHaveLength(2)
    })

    it('marks timed-out connect attempts as cancelled for late completions', async () => {
      vi.useFakeTimers()
      const deferred = createDeferred<void>()
      const instances: MockMcpClient[] = []

      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            const instance: MockMcpClient = {
              connect: vi.fn().mockImplementation(() => deferred.promise),
              disconnect: vi.fn().mockResolvedValue(undefined),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn(),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )

      const mgr = createFreshManager()
      const resultPromise = mgr.connect(
        serverConfig('server-timeout'),
        'user-1',
        'ws-1',
        'settings'
      )

      await vi.advanceTimersByTimeAsync(15_000)
      const result = await resultPromise
      const connectOptions = instances[0].connect.mock.calls[0][0]

      expect(result.supportsListChanged).toBe(false)
      expect(connectOptions.isCancelled()).toBe(true)
      expect(instances[0].disconnect).toHaveBeenCalled()

      deferred.resolve()
    })
  })

  describe('destination validation', () => {
    function mockClients(closeHandlers: Array<() => void> = []): MockMcpClient[] {
      const instances: MockMcpClient[] = []
      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            const instance: MockMcpClient = {
              connect: vi.fn().mockResolvedValue(undefined),
              disconnect: vi.fn().mockResolvedValue(undefined),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn().mockImplementation((handler: () => void) => {
                closeHandlers.push(handler)
              }),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )
      return instances
    }

    it('never constructs a client for a refused destination and releases the connecting slot', async () => {
      const instances = mockClients()
      mockValidateMcpServerSsrf.mockRejectedValueOnce(new Error('refused by egress policy'))
      const mgr = createFreshManager()
      const config = serverConfig('server-refused')

      await expect(mgr.connect(config, 'user-1', 'ws-1', 'settings')).rejects.toThrow(
        'refused by egress policy'
      )
      expect(instances).toHaveLength(0)

      const retry = await mgr.connect(config, 'user-1', 'ws-1', 'settings')
      expect(retry.supportsListChanged).toBe(true)
      expect(instances).toHaveLength(1)
    })

    it('re-validates the destination before every reconnect', async () => {
      vi.useFakeTimers()
      const closeHandlers: Array<() => void> = []
      const instances = mockClients(closeHandlers)
      const mgr = createFreshManager()
      const config = serverConfig('server-reconnect')

      await mgr.connect(config, 'user-1', 'ws-1', 'settings')
      mockValidateMcpServerSsrf.mockRejectedValueOnce(new Error('refused by egress policy'))
      mockValidateMcpServerSsrf.mockResolvedValueOnce('93.184.216.35')

      closeHandlers[0]()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(mockValidateMcpServerSsrf).toHaveBeenCalledTimes(2)
      expect(instances).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(5_000)
      expect(mockValidateMcpServerSsrf).toHaveBeenCalledTimes(3)
      expect(instances).toHaveLength(2)
      const options: McpClientOptions = MockMcpClientConstructor.mock.calls[1][0]
      expect(options.resolvedIP).toBe('93.184.216.35')
      expect(mgr.hasConnection('server-reconnect')).toBe(true)
    })
  })

  describe('dispose', () => {
    it('rejects new connections after dispose', async () => {
      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            Object.assign(this, {
              connect: vi.fn().mockResolvedValue(undefined),
              disconnect: vi.fn().mockResolvedValue(undefined),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn(),
            })
          }
        }
      )

      const mgr = createFreshManager()

      mgr.dispose()

      const result = await mgr.connect(serverConfig('server-4'), 'user-1', 'ws-1', 'settings')
      expect(result.supportsListChanged).toBe(false)
    })
  })

  describe('intentional disconnect cleanup', () => {
    it('does not reconnect when disconnectServer closes a managed client', async () => {
      vi.useFakeTimers()
      let closeHandler: (() => void) | undefined
      const instances: MockMcpClient[] = []

      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            const instance: MockMcpClient = {
              connect: vi.fn().mockResolvedValue(undefined),
              disconnect: vi.fn().mockImplementation(async () => {
                closeHandler?.()
              }),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn().mockImplementation((handler: () => void) => {
                closeHandler = handler
              }),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )

      const mgr = createFreshManager()
      await mgr.connect(serverConfig('server-5'), 'user-1', 'ws-1', 'settings')

      await mgr.disconnectServer('server-5')
      await vi.advanceTimersByTimeAsync(2_000)

      expect(instances).toHaveLength(1)
      expect(mgr.hasConnection('server-5')).toBe(false)
    })

    it('closes a connection that finishes opening after its server was disconnected', async () => {
      const connected = createDeferred<void>()
      const disconnect = vi.fn().mockResolvedValue(undefined)
      mockClients(() => ({ connect: vi.fn().mockReturnValue(connected.promise), disconnect }))

      const mgr = createFreshManager()
      const connecting = mgr.connect(serverConfig('server-7'), 'user-1', 'ws-1', 'settings')
      await vi.waitFor(() => expect(MockMcpClientConstructor).toHaveBeenCalled())
      await mgr.disconnectServer('server-7')
      connected.resolve()

      expect(await connecting).toEqual({ supportsListChanged: false })
      expect(disconnect).toHaveBeenCalledOnce()
      expect(mgr.hasConnection('server-7')).toBe(false)
    })

    it('replaces a connection opened with settings the server no longer has', async () => {
      const clients: { url: string; disconnect: ReturnType<typeof vi.fn> }[] = []
      mockClients(({ config }) => {
        const disconnect = vi.fn().mockResolvedValue(undefined)
        clients.push({ url: config.url ?? '', disconnect })
        return { disconnect }
      })
      const mgr = createFreshManager()
      const config = serverConfig('server-9')
      const moved = { ...config, url: 'https://moved.example.com/mcp' }

      await mgr.connect(config, 'user-1', 'ws-1', 'before')
      await mgr.connect(moved, 'user-1', 'ws-1', 'after')
      await mgr.connect(moved, 'user-1', 'ws-1', 'after')

      expect(clients.map(({ url }) => url)).toEqual([config.url, moved.url])
      expect(clients[0].disconnect).toHaveBeenCalledOnce()
      expect(clients[1].disconnect).not.toHaveBeenCalled()
    })

    it('drops a connect still in flight with settings the server no longer has', async () => {
      const connected = createDeferred<void>()
      const disconnect = vi.fn().mockResolvedValue(undefined)
      mockClients(() => ({ connect: vi.fn().mockReturnValue(connected.promise), disconnect }))
      const mgr = createFreshManager()
      const config = serverConfig('server-11')

      const outdated = mgr.connect(config, 'user-1', 'ws-1', 'before')
      await vi.waitFor(() => expect(MockMcpClientConstructor).toHaveBeenCalled())
      await mgr.connect(config, 'user-1', 'ws-1', 'after')
      connected.resolve()
      await outdated

      expect(disconnect).toHaveBeenCalledOnce()
      expect(mgr.hasConnection('server-11')).toBe(false)
    })

    it('keeps retrying when its attempt finds another connect in flight that then fails', async () => {
      vi.useFakeTimers()
      let closeHandler: (() => void) | undefined
      const inFlight = createDeferred<void>()
      const connect = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(inFlight.promise)
        .mockResolvedValue(undefined)
      mockClients(() => ({
        connect,
        onClose: vi.fn((handler: () => void) => {
          closeHandler = handler
        }),
      }))
      const mgr = createFreshManager()
      const config = serverConfig('server-10')
      await mgr.connect(config, 'user-1', 'ws-1', 'settings')
      closeHandler?.()
      const discovery = mgr.connect(config, 'user-1', 'ws-1', 'settings')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(connect).toHaveBeenCalledTimes(2)

      inFlight.reject(new Error('refused'))
      await discovery
      await vi.advanceTimersByTimeAsync(10_000)

      expect(connect).toHaveBeenCalledTimes(3)
    })

    it('stops retrying when its server is disconnected during a reconnect', async () => {
      vi.useFakeTimers()
      let closeHandler: (() => void) | undefined
      const reconnect = createDeferred<void>()
      const connect = vi.fn().mockResolvedValueOnce(undefined).mockReturnValue(reconnect.promise)
      mockClients(() => ({
        connect,
        onClose: vi.fn((handler: () => void) => {
          closeHandler = handler
        }),
      }))

      const mgr = createFreshManager()
      await mgr.connect(serverConfig('server-8'), 'user-1', 'ws-1', 'settings')
      closeHandler?.()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(connect).toHaveBeenCalledTimes(2)

      await mgr.disconnectServer('server-8')
      reconnect.reject(new Error('refused'))
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)

      expect(connect).toHaveBeenCalledTimes(2)
      expect(mgr.hasConnection('server-8')).toBe(false)
    })

    it('does not reconnect idle connections after cleanup disconnects them', async () => {
      vi.useFakeTimers()
      const closeHandlers: Array<() => void> = []
      const instances: MockMcpClient[] = []

      MockMcpClientConstructor.mockImplementation(
        class {
          constructor() {
            const instance: MockMcpClient = {
              connect: vi.fn().mockResolvedValue(undefined),
              disconnect: vi.fn().mockImplementation(async () => {
                closeHandlers.at(-1)?.()
              }),
              hasListChangedCapability: vi.fn().mockReturnValue(true),
              onClose: vi.fn().mockImplementation((handler: () => void) => {
                closeHandlers.push(handler)
              }),
            }
            instances.push(instance)
            Object.assign(this, instance)
          }
        }
      )

      const mgr = createFreshManager()
      await mgr.connect(serverConfig('server-6'), 'user-1', 'ws-1', 'settings')

      await vi.advanceTimersByTimeAsync(35 * 60 * 1000)

      expect(instances).toHaveLength(1)
      expect(mgr.hasConnection('server-6')).toBe(false)
    })
  })
})
