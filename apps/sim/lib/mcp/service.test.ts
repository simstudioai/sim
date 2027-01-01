import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { dbChainMockFns, loggerMock, resetDbChainMock } from '@sim/testing'
import {
  mcpOauthMock,
  mcpOauthMockFns,
  McpOauthRedirectRequiredMock,
} from '@sim/testing/mocks/mcp-oauth.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  MockMcpClient,
  mockListTools,
  mockConnect,
  mockDisconnect,
  mockGetWorkspaceServersRows,
  mockResolveEnvVars,
  mockFindMissingEnvVars,
  mockValidateDomain,
  mockValidateSsrf,
  mockIsDomainAllowed,
  mockCacheAdapter,
} = vi.hoisted(() => {
  const mockListTools = vi.fn()
  const mockConnect = vi.fn()
  const mockDisconnect = vi.fn()
  // In-memory cache adapter so the service never touches the real Redis the
  // local .env points at (unreachable in CI/sandbox → hangs). Honors TTL via
  // an expiry timestamp so negative-cache assertions behave like production.
  const cacheStore = new Map<string, { tools: unknown[]; expiry: number }>()
  const mockCacheAdapter = {
    get: vi.fn(async (key: string) => {
      const entry = cacheStore.get(key)
      if (!entry) return null
      if (entry.expiry <= Date.now()) {
        cacheStore.delete(key)
        return null
      }
      return entry
    }),
    set: vi.fn(async (key: string, tools: unknown[], ttlMs: number) => {
      cacheStore.set(key, { tools, expiry: Date.now() + ttlMs })
    }),
    delete: vi.fn(async (key: string) => {
      cacheStore.delete(key)
    }),
    clear: vi.fn(async () => {
      cacheStore.clear()
    }),
    dispose: () => {},
  }
  return {
    mockCacheAdapter,
    MockMcpClient: vi.fn().mockImplementation(
      class {
        constructor() {
          Object.assign(this, {
            connect: mockConnect,
            disconnect: mockDisconnect,
            listTools: mockListTools,
            hasListChangedCapability: vi.fn(() => false),
            onClose: vi.fn(),
            getNegotiatedVersion: vi.fn(() => '2025-06-18'),
          })
        }
      }
    ),
    mockListTools,
    mockConnect,
    mockDisconnect,
    mockGetWorkspaceServersRows: vi.fn(),
    mockResolveEnvVars: vi.fn(),
    mockFindMissingEnvVars: vi.fn(),
    mockValidateDomain: vi.fn(),
    mockValidateSsrf: vi.fn(),
    mockIsDomainAllowed: vi.fn(() => true),
  }
})

/**
 * Routes every select chain to `mockGetWorkspaceServersRows`: `where(...)`
 * resolves the workspace's rows AND exposes `.limit()` for chains like
 * `getServerConfig` that do `select().from().where().limit(1)`.
 */
function wireSelectsToWorkspaceRows() {
  dbChainMockFns.from.mockImplementation(() => {
    const rows = Promise.resolve(mockGetWorkspaceServersRows())
    return {
      where: () =>
        Object.assign(rows, {
          limit: (n: number) => rows.then((r: unknown[]) => r.slice(0, n)),
        }),
    }
  })
}

vi.mock('@/lib/mcp/client', () => ({
  McpClient: MockMcpClient,
}))

vi.mock('@/lib/mcp/connection-manager', () => ({
  mcpConnectionManager: null,
}))

vi.mock('@/lib/mcp/domain-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/domain-check')>()),
  isMcpDomainAllowed: (...args: unknown[]) => mockIsDomainAllowed(...args),
  validateMcpDomain: (...args: unknown[]) => mockValidateDomain(...args),
  validateMcpServerSsrf: (...args: unknown[]) => mockValidateSsrf(...args),
}))

vi.mock('@/lib/mcp/oauth', () => mcpOauthMock)

vi.mock('@/lib/mcp/resolve-config', () => ({
  resolveMcpConfigEnvVars: (...args: unknown[]) => mockResolveEnvVars(...args),
  findMissingMcpConfigEnvVars: (...args: unknown[]) => mockFindMissingEnvVars(...args),
}))

vi.mock('@/lib/mcp/storage', () => ({
  createMcpCacheAdapter: () => mockCacheAdapter,
}))

import { MAX_MCP_LAST_ERROR_LENGTH } from '@/lib/mcp/constants'
import { McpDomainNotAllowedError, McpSsrfError } from '@/lib/mcp/domain-check'
import { mcpService } from '@/lib/mcp/service'
import {
  McpMissingEnvVarsError,
  McpOauthAuthorizationRequiredError,
  McpServerUrlRefusedError,
} from '@/lib/mcp/types'
import { MCP_CONSTANTS } from '@/lib/mcp/utils'

const mockLogger = vi.mocked(loggerMock.createLogger).mock.results.at(-1)?.value

const WORKSPACE_ID = 'workspace-test'
const USER_ID = 'user-test'
const ACTING_USER = { userId: USER_ID, workspaceSecretsOnly: false }

function dbRow(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    description: null,
    transport: 'streamable-http',
    url: `https://${id}.example.com/mcp`,
    authType: 'headers',
    workspaceId: WORKSPACE_ID,
    headers: {},
    timeout: 30000,
    retries: 3,
    enabled: true,
    deletedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

function tool(name: string, serverId: string) {
  return {
    name,
    description: name,
    inputSchema: { type: 'object' },
    serverId,
    serverName: serverId,
  }
}

/**
 * Renders a mocked drizzle `sql` fragment, recursing into nested fragments.
 *
 * The failure status write computes the consecutive-failure counter in SQL
 * rather than reading it, adding one and writing it back, so its
 * `connectionStatus` and `statusConfig` arrive as expressions. Rendering them is
 * the only way to assert the increment and the error threshold without a live
 * database — and asserting on a literal object would be asserting the old
 * read-modify-write back into existence.
 */
function renderSql(fragment: unknown): string {
  const node = fragment as { strings?: readonly string[]; values?: readonly unknown[] }
  if (!node?.strings) return String(fragment)
  return node.strings.reduce<string>(
    (rendered, chunk, index) =>
      index === 0 ? chunk : `${rendered}${renderSql(node.values?.[index - 1])}${chunk}`,
    ''
  )
}

/** The values written by the failure branch of the discovery status write. */
function failureStatusWrite(lastError: string): Record<string, unknown> {
  const call = dbChainMockFns.set.mock.calls.find(
    ([values]) => (values as Record<string, unknown> | undefined)?.lastError === lastError
  )
  expect(call, `no status write carried lastError ${lastError}`).toBeDefined()
  return (call as unknown[])[0] as Record<string, unknown>
}

/**
 * Pins the failure write's SQL: the counter is incremented from the stored blob
 * in the same statement, and the row flips to `error` at the threshold.
 */
function expectSqlSideFailureIncrement(values: Record<string, unknown>): void {
  const statusConfig = renderSql(values.statusConfig)
  expect(statusConfig).toContain("'consecutiveFailures'")
  expect(statusConfig).toContain("->> 'consecutiveFailures')::int, 0) + 1")
  expect(statusConfig).toContain("-> 'lastSuccessfulDiscovery'")

  const connectionStatus = renderSql(values.connectionStatus)
  expect(connectionStatus).toContain(') + 1 >= ')
  expect(connectionStatus).toContain(String(MCP_CONSTANTS.MAX_CONSECUTIVE_FAILURES))
  expect(connectionStatus).toContain("THEN 'error' ELSE 'disconnected' END")
}

describe('McpService.discoverTools per-server caching', () => {
  beforeEach(async () => {
    resetDbChainMock()
    wireSelectsToWorkspaceRows()
    dbChainMockFns.returning.mockResolvedValue([{ id: 'server-1' }])
    // `clearAllMocks` does not drain `.mockResolvedValueOnce` queues; reset
    // listTools so a previous test's unconsumed mock doesn't leak into the next.
    mockListTools.mockReset()
    mockIsDomainAllowed.mockReturnValue(true)
    mockValidateSsrf.mockResolvedValue('1.2.3.4')
    mockValidateDomain.mockImplementation(() => undefined)
    mockResolveEnvVars.mockImplementation((config: { url: string }) =>
      Promise.resolve({ config: { ...config, url: config.url }, missingVars: [] })
    )
    mockConnect.mockResolvedValue(undefined)
    mockDisconnect.mockResolvedValue(undefined)
    // The McpService singleton holds cache state across imports.
    await mcpService.clearCache()
  })

  afterAll(() => {
    resetDbChainMock()
  })

  it('OAuth-pending is treated as a soft skip without poisoning cache', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A'), dbRow('mcp-b', 'B')])
    mockListTools
      .mockResolvedValueOnce([tool('a1', 'mcp-a')])
      .mockRejectedValueOnce(new McpOauthAuthorizationRequiredError('mcp-b', 'B'))

    const first = await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(first.map((t) => t.name)).toEqual(['a1'])

    mockListTools.mockClear()
    mockListTools.mockRejectedValueOnce(new McpOauthAuthorizationRequiredError('mcp-b', 'B'))

    await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(mockListTools).toHaveBeenCalledTimes(1)
  })

  it('isolates caches across workspaces', async () => {
    const otherWorkspaceId = 'workspace-other'
    mockGetWorkspaceServersRows
      .mockResolvedValueOnce([dbRow('mcp-a', 'A')])
      .mockResolvedValueOnce([dbRow('mcp-a', 'A', { workspaceId: otherWorkspaceId })])

    mockListTools
      .mockResolvedValueOnce([tool('a1', 'mcp-a')])
      .mockResolvedValueOnce([tool('a-other', 'mcp-a')])

    const first = await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    const second = await mcpService.discoverTools(ACTING_USER, otherWorkspaceId)

    expect(first.map((t) => t.name)).toEqual(['a1'])
    expect(second.map((t) => t.name)).toEqual(['a-other'])
    expect(mockListTools).toHaveBeenCalledTimes(2)
  })

  it('negative-caches a failed server so the next discoverTools skips it', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A'), dbRow('mcp-b', 'B')])
    mockListTools
      .mockResolvedValueOnce([tool('a1', 'mcp-a')])
      .mockRejectedValueOnce(new Error('Request timed out'))

    await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(mockListTools).toHaveBeenCalledTimes(2)

    mockListTools.mockClear()
    // Second call: a1 is success-cached, b is failure-cached. Neither should
    // hit the live transport — the slow server no longer blocks the response.
    const second = await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(second.map((t) => t.name)).toEqual(['a1'])
    expect(mockListTools).not.toHaveBeenCalled()
  })

  it('persists and negative-caches UnauthorizedError for a headers-auth server', async () => {
    const reflectedCredential = 'Bearer static-secret-for-bulk-discovery'
    mockGetWorkspaceServersRows.mockResolvedValue([
      dbRow('mcp-a', 'A', {
        statusConfig: { consecutiveFailures: 0, lastSuccessfulDiscovery: null },
      }),
    ])
    mockListTools.mockRejectedValue(
      new UnauthorizedError(`Rejected Authorization: ${reflectedCredential}`)
    )

    const first = await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(first).toEqual([])

    await vi.waitFor(() => {
      expectSqlSideFailureIncrement(failureStatusWrite('Authentication failed'))
      expect(mockCacheAdapter.set).toHaveBeenCalledWith(
        `workspace:${WORKSPACE_ID}:server:mcp-a:failure`,
        [],
        expect.any(Number)
      )
    })
    expect(JSON.stringify(dbChainMockFns.set.mock.calls)).not.toContain(reflectedCredential)
    expect(JSON.stringify(mockCacheAdapter.set.mock.calls)).not.toContain(reflectedCredential)
    expect(JSON.stringify(mockLogger?.warn.mock.calls)).not.toContain(reflectedCredential)

    mockListTools.mockClear()
    const second = await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(second).toEqual([])
    expect(mockListTools).not.toHaveBeenCalled()
  })

  it('keeps UnauthorizedError soft-pending for an OAuth server', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A', { authType: 'oauth' })])
    mockResolveEnvVars.mockRejectedValue(new UnauthorizedError('OAuth token rejected'))

    const first = await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(first).toEqual([])

    await vi.waitFor(() => {
      expect(dbChainMockFns.set).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionStatus: 'disconnected',
          lastError: null,
        })
      )
    })
    expect(mockCacheAdapter.set).not.toHaveBeenCalledWith(
      `workspace:${WORKSPACE_ID}:server:mcp-a:failure`,
      [],
      expect.any(Number)
    )

    mockResolveEnvVars.mockClear()
    await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)
    expect(mockResolveEnvVars).toHaveBeenCalledTimes(1)
  })

  /**
   * A refresh that fails sends the SDK to the browser authorization step, which
   * Sim's provider refuses by throwing. That is the same stale grant as above, so
   * it must not negative-cache the server: the cooldown would hide the reauth prompt.
   */
  it('keeps a grant that needs a fresh authorization redirect soft-pending', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A', { authType: 'oauth' })])
    mockResolveEnvVars.mockRejectedValue(
      new McpOauthRedirectRequiredMock('https://auth.example.com/authorize')
    )

    expect(await mcpService.discoverTools(ACTING_USER, WORKSPACE_ID)).toEqual([])

    await vi.waitFor(() => {
      expect(dbChainMockFns.set).toHaveBeenCalledWith(
        expect.objectContaining({ connectionStatus: 'disconnected', lastError: null })
      )
    })
    expect(mockCacheAdapter.set).not.toHaveBeenCalledWith(
      `workspace:${WORKSPACE_ID}:server:mcp-a:failure`,
      [],
      expect.any(Number)
    )
  })

  it.each([
    [
      'environment variables the requester has not set',
      () =>
        mockResolveEnvVars.mockRejectedValue(
          new McpMissingEnvVarsError(
            ['TOKEN'],
            { configuredBy: 'user-1' },
            { userId: 'user-1', workspaceSecretsOnly: false }
          )
        ),
      McpMissingEnvVarsError,
    ],
    [
      'a stored URL the egress policy refuses',
      () => mockValidateSsrf.mockRejectedValue(new McpSsrfError('resolves to a private address')),
      McpServerUrlRefusedError,
    ],
    [
      'a stored URL the domain allowlist no longer admits',
      () => {
        mockIsDomainAllowed.mockReturnValue(false)
        mockValidateDomain.mockImplementation(() => {
          throw new McpDomainNotAllowedError('removed.example.com')
        })
      },
      McpServerUrlRefusedError,
    ],
  ])(
    'answers a retry for %s with the same refusal, not a cooldown outage',
    async (_, arrange, refusal) => {
      mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
      arrange()

      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(
          mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
        ).rejects.toBeInstanceOf(refusal)
      }
      expect(mockCacheAdapter.set).not.toHaveBeenCalledWith(
        `workspace:${WORKSPACE_ID}:server:mcp-a:failure`,
        expect.anything(),
        expect.any(Number)
      )
    }
  )

  it('still cools down a server whose own reply points at a refused URL', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools.mockRejectedValue(
      new McpSsrfError('redirect target resolves to a private address')
    )

    await expect(
      mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
    ).rejects.toThrow()

    await vi.waitFor(() =>
      expect(mockCacheAdapter.set).toHaveBeenCalledWith(
        `workspace:${WORKSPACE_ID}:server:mcp-a:failure`,
        expect.anything(),
        expect.any(Number)
      )
    )
  })

  it('retries a transient tools/list timeout and succeeds on the second attempt', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools
      .mockRejectedValueOnce(new Error('Request timed out'))
      .mockResolvedValueOnce([tool('a1', 'mcp-a')])

    const tools = await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)

    expect(tools.map((t) => t.name)).toEqual(['a1'])
    expect(mockListTools).toHaveBeenCalledTimes(2)
  })

  it('recovers a rotated headers-auth credential via a single discovery retry', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    // Stale key 401s once, then the retry re-resolves and succeeds.
    mockListTools
      .mockRejectedValueOnce(new UnauthorizedError('stale key'))
      .mockResolvedValueOnce([tool('a1', 'mcp-a')])

    const tools = await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)

    expect(tools).toHaveLength(1)
    expect(mockListTools).toHaveBeenCalledTimes(2)
  })

  /**
   * The counter used to be read, incremented in JS, and written back. Two
   * concurrent failures both read N and wrote N+1, losing a count, so a flapping
   * server could sit below the threshold forever and never flip to `error`. The
   * increment and the threshold comparison now happen in the one statement that
   * writes them.
   */
  it('promotes to error by incrementing the failure counter in the write itself', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([
      dbRow('mcp-a', 'A', {
        statusConfig: { consecutiveFailures: 2, lastSuccessfulDiscovery: null },
      }),
    ])
    mockListTools.mockRejectedValueOnce(new Error('Connection refused'))

    await expect(
      mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
    ).rejects.toThrow('Connection refused')

    expectSqlSideFailureIncrement(failureStatusWrite('Connection refused'))
  })

  /**
   * A URL that is not an MCP endpoint answers the discovery POST with whatever
   * it serves, and the transport folds that body verbatim into the error. The
   * unbounded message used to land in `last_error`, which both `list` and `get`
   * republish, so one misconfigured URL could persist and re-serve an entire
   * remote document.
   */
  it('bounds the persisted lastError instead of storing a whole remote body', async () => {
    const remoteBody = `<!doctype html><html><body>${'x'.repeat(20000)}</body></html>`
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools.mockRejectedValueOnce(new Error(remoteBody))

    await expect(
      mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
    ).rejects.toThrow()

    const write = dbChainMockFns.set.mock.calls
      .map(([values]) => values as Record<string, unknown> | undefined)
      .find((values) => typeof values?.lastError === 'string' && values.lastError !== null)
    expect(write, 'no status write carried a lastError').toBeDefined()
    const lastError = write?.lastError as string
    expect(lastError.length).toBeLessThanOrEqual(MAX_MCP_LAST_ERROR_LENGTH + 3)
    expect(lastError.endsWith('...')).toBe(true)
    expect(lastError).toContain('<!doctype html>')
  })

  /**
   * A discovery that started before a newer attempt landed must not overwrite
   * it, and neither outcome may write onto a foreign or soft-deleted row. The
   * success branch used to guard on the id alone.
   */
  it('guards the success status write with workspace, liveness and staleness', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])

    await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)

    const guard = JSON.stringify(dbChainMockFns.where.mock.calls)
    expect(guard).toContain('deletedAt')
    expect(guard).toContain('lastConnected')
    expect(guard).toContain(WORKSPACE_ID)
  })

  it('does not negative-cache a failure older than a successful discovery', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools.mockRejectedValueOnce(new Error('Older request failed'))
    dbChainMockFns.returning.mockResolvedValueOnce([])

    await expect(
      mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
    ).rejects.toThrow('Older request failed')

    mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])
    const tools = await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)

    expect(tools.map((tool) => tool.name)).toEqual(['a1'])
    expect(mockListTools).toHaveBeenCalledTimes(2)
  })
})

/**
 * A server's status, failure count, cooldown and OAuth row are shared by the workspace, but
 * credentials resolve per requester. Discovery a member never asked for (an untagged server in
 * a broad catalog query) must neither mark the server failing for everyone nor connect with
 * credentials the requester lacks.
 */
describe('McpService best-effort discovery', () => {
  const MEMBER_B = 'user-b'

  beforeEach(async () => {
    resetDbChainMock()
    wireSelectsToWorkspaceRows()
    dbChainMockFns.returning.mockResolvedValue([{ id: 'mcp-a' }])
    mockListTools.mockReset()
    mockConnect.mockReset()
    mockConnect.mockResolvedValue(undefined)
    mockDisconnect.mockResolvedValue(undefined)
    mockIsDomainAllowed.mockReturnValue(true)
    mockValidateSsrf.mockResolvedValue('1.2.3.4')
    mockValidateDomain.mockImplementation(() => undefined)
    mockResolveEnvVars.mockImplementation((config: { url: string }) =>
      Promise.resolve({ config: { ...config }, missingVars: [] })
    )
    mockFindMissingEnvVars.mockReset()
    mockFindMissingEnvVars.mockResolvedValue([])
    mcpOauthMockFns.mockLoadOauthRow.mockReset()
    mcpOauthMockFns.mockHasDecryptableOauthTokens.mockReset()
    mcpOauthMockFns.mockGetOrCreateOauthRow.mockReset()
    await mcpService.clearCache()
    mockCacheAdapter.set.mockClear()
    mockCacheAdapter.delete.mockClear()
  })

  function expectNoSharedStateWrites() {
    expect(dbChainMockFns.set).not.toHaveBeenCalled()
    expect(mockCacheAdapter.set).not.toHaveBeenCalledWith(
      `workspace:${WORKSPACE_ID}:server:mcp-a:failure`,
      expect.anything(),
      expect.any(Number)
    )
    expect(mockCacheAdapter.delete).not.toHaveBeenCalled()
  }

  it("leaves status and cooldown alone on failure, so another member's targeted discovery still runs", async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools.mockRejectedValueOnce(new Error('Connection refused'))

    await expect(
      mcpService.discoverServerTools(
        { userId: MEMBER_B, workspaceSecretsOnly: false },
        'mcp-a',
        WORKSPACE_ID,
        'cache-aside',
        undefined,
        {
          bestEffort: true,
        }
      )
    ).rejects.toThrow('Connection refused')
    expectNoSharedStateWrites()

    mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])
    const tools = await mcpService.discoverServerTools(
      ACTING_USER,
      'mcp-a',
      WORKSPACE_ID,
      'cache-aside',
      undefined,
      { requireComplete: true }
    )
    expect(tools.map((t) => t.name)).toEqual(['a1'])
  })

  it('skips a server whose variables the requester lacks without connecting, even when cached', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([
      dbRow('mcp-a', 'A', { headers: { Authorization: 'Bearer {{MY_TOKEN}}' } }),
    ])
    mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])
    expect(await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)).toHaveLength(1)
    resetDbChainMock()
    wireSelectsToWorkspaceRows()
    mockCacheAdapter.set.mockClear()
    mockCacheAdapter.delete.mockClear()
    mockListTools.mockClear()
    mockConnect.mockClear()

    mockFindMissingEnvVars.mockImplementation(
      async (_config: unknown, { userId }: { userId: string }) =>
        userId === MEMBER_B ? ['MY_TOKEN'] : []
    )
    await expect(
      mcpService.discoverServerTools(
        { userId: MEMBER_B, workspaceSecretsOnly: false },
        'mcp-a',
        WORKSPACE_ID,
        'cache-aside',
        undefined,
        {
          bestEffort: true,
        }
      )
    ).rejects.toThrow('MY_TOKEN')
    expect(mockConnect).not.toHaveBeenCalled()
    expect(mockListTools).not.toHaveBeenCalled()
    expectNoSharedStateWrites()

    const tools = await mcpService.discoverServerTools(
      ACTING_USER,
      'mcp-a',
      WORKSPACE_ID,
      'cache-aside',
      undefined,
      { bestEffort: true }
    )
    expect(tools.map((t) => t.name)).toEqual(['a1'])
  })

  it.each([
    ['a best-effort', { bestEffort: true }],
    ['a read-only', { readOnly: true }],
  ])(
    'skips an OAuth server nobody authorized in %s discovery without creating its OAuth row or marking it pending',
    async (_kind, options) => {
      mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A', { authType: 'oauth' })])
      mcpOauthMockFns.mockHasDecryptableOauthTokens.mockResolvedValue(false)

      await expect(
        mcpService.discoverServerTools(
          { userId: MEMBER_B, workspaceSecretsOnly: false },
          'mcp-a',
          WORKSPACE_ID,
          'cache-aside',
          undefined,
          options
        )
      ).rejects.toBeInstanceOf(McpOauthAuthorizationRequiredError)
      expect(mcpOauthMockFns.mockGetOrCreateOauthRow).not.toHaveBeenCalled()
      // loadOauthRow clears a column it cannot decrypt; the gate must not risk that.
      expect(mcpOauthMockFns.mockLoadOauthRow).not.toHaveBeenCalled()
      expect(mockConnect).not.toHaveBeenCalled()
      expectNoSharedStateWrites()
    }
  )

  it.each([
    ['a best-effort', { bestEffort: true }],
    ['a read-only', { readOnly: true }],
  ])(
    'connects an authorized OAuth server in %s discovery with a grant-preserving provider and writes nothing when it is rejected',
    async (_kind, options) => {
      mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A', { authType: 'oauth' })])
      mcpOauthMockFns.mockHasDecryptableOauthTokens.mockResolvedValue(true)
      mcpOauthMockFns.mockGetOrCreateOauthRow.mockResolvedValue({
        id: 'oauth-row-1',
        tokens: { access_token: 'expired', token_type: 'bearer' },
      })
      mockListTools.mockRejectedValueOnce(new UnauthorizedError('refresh rejected'))
      MockMcpClient.mockClear()

      await expect(
        mcpService.discoverServerTools(
          { userId: MEMBER_B, workspaceSecretsOnly: false },
          'mcp-a',
          WORKSPACE_ID,
          'cache-aside',
          undefined,
          options
        )
      ).rejects.toThrow('refresh rejected')

      expect(MockMcpClient.mock.calls[0]?.[0]).toMatchObject({
        oauthCredentials: { initialProvider: { preserveGrant: true } },
      })
      expectNoSharedStateWrites()
    }
  )

  it('warms the shared tool cache on success without stamping status', async () => {
    mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
    mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])

    await mcpService.discoverServerTools(
      { userId: MEMBER_B, workspaceSecretsOnly: false },
      'mcp-a',
      WORKSPACE_ID,
      'cache-aside',
      undefined,
      {
        bestEffort: true,
      }
    )

    expect(dbChainMockFns.set).not.toHaveBeenCalled()
    expect(mockCacheAdapter.set).toHaveBeenCalledWith(
      `workspace:${WORKSPACE_ID}:server:mcp-a`,
      [tool('a1', 'mcp-a')],
      expect.any(Number)
    )
  })

  describe('read-only, as a dry run checks a call', () => {
    it('leaves status, cooldown and the cached tools as they were when discovery fails', async () => {
      mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
      mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])
      await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
      resetDbChainMock()
      wireSelectsToWorkspaceRows()
      mockCacheAdapter.set.mockClear()
      mockCacheAdapter.delete.mockClear()
      mockListTools.mockReset()
      mockListTools.mockRejectedValueOnce(new Error('Connection refused'))

      await expect(
        mcpService.discoverServerTools(
          ACTING_USER,
          'mcp-a',
          WORKSPACE_ID,
          'skip-cache',
          undefined,
          {
            requireComplete: true,
            readOnly: true,
          }
        )
      ).rejects.toThrow('Connection refused')

      expectNoSharedStateWrites()
      const cached = await mcpService.discoverServerTools(ACTING_USER, 'mcp-a', WORKSPACE_ID)
      expect(cached.map((t) => t.name)).toEqual(['a1'])
      expect(mockListTools).toHaveBeenCalledOnce()
    })

    it('neither caches the tools it finds nor stamps status', async () => {
      mockGetWorkspaceServersRows.mockResolvedValue([dbRow('mcp-a', 'A')])
      mockListTools.mockResolvedValueOnce([tool('a1', 'mcp-a')])

      await mcpService.discoverServerTools(
        ACTING_USER,
        'mcp-a',
        WORKSPACE_ID,
        'skip-cache',
        undefined,
        {
          requireComplete: true,
          readOnly: true,
        }
      )

      expect(dbChainMockFns.set).not.toHaveBeenCalled()
      expect(mockCacheAdapter.set).not.toHaveBeenCalled()
    })
  })
})
