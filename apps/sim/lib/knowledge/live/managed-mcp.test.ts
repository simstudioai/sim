import { createDeferred } from '@sim/testing/helpers/deferred'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { mcpServiceMock, mcpServiceMockFns } from '@sim/testing/mocks/mcp-service.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { createManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'
import { managedMcpPayload } from '@/lib/knowledge/live/managed-mcp-payload'
import {
  withSearchDiagnostics,
  withSearchProviderDiagnostics,
} from '@/lib/knowledge/search/diagnostics'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'

vi.mock('@/lib/mcp/service', () => mcpServiceMock)
const runtime = (grantedAt = 0) => ({
  mcpServerId: 'server',
  mcpServerUrl: 'https://mcp.example.com/mcp',
  oauthConfigVersion: 1,
  grantedAt: new Date(grantedAt),
  scope: {},
})
const { mockLoadRuntime } = vi.hoisted(() => ({ mockLoadRuntime: vi.fn() }))
vi.mock('@/lib/knowledge/live/mcp-accounts', () => ({ loadOwnManagedMcpRuntime: mockLoadRuntime }))
vi.mock('@/lib/mcp/application/managed-auth-provider', () => ({
  createManagedMcpAuthProvider: vi.fn(),
}))

/** Failure modes: payloads exhaust memory or reflect sensitive provider errors. */
describe('managed search MCP read boundary', () => {
  it('rejects oversized and failed tool payloads without exposing provider errors', () => {
    expect(() =>
      managedMcpPayload(
        { content: [{ type: 'text', text: 'x'.repeat(4 * 1024 * 1024 + 1) }] },
        'Fireflies'
      )
    ).toThrow('size limit')
    expect(() =>
      managedMcpPayload(
        { isError: true, content: [{ type: 'text', text: 'secret token' }] },
        'Fireflies'
      )
    ).toThrow('could not complete')
  })

  it('makes a Granola OAuth account mismatch actionable without reflecting provider text', () => {
    let failure: unknown
    try {
      managedMcpPayload(
        {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Unauthorized: user has not created a Granola account yet. private-provider-detail',
            },
          ],
        },
        'Granola'
      )
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({ status: 'reconnect' })
    expect(failure).toBeInstanceOf(NativeSearchError)
    expect((failure as NativeSearchError).message).toContain('existing Granola account')
    expect((failure as NativeSearchError).message).not.toContain('private-provider-detail')
  })

  it('rejects escaped MCP payload overflow before allocating its JSON representation', () => {
    const result = { structuredContent: { ['\u0000'.repeat(800_000)]: 'value' } }
    const serialize = vi.spyOn(JSON, 'stringify').mockImplementation(() => {
      throw new Error('Oversized payload reached serialization')
    })
    try {
      expect(() => managedMcpPayload(result, 'Fireflies')).toThrow('size limit')
      expect(serialize).not.toHaveBeenCalled()
    } finally {
      serialize.mockRestore()
    }
  })

  it.each(['wide', 'deep'] as const)(
    'preserves byte-small %s MCP responses without imposing capture limits',
    (shape) => {
      let content: unknown = shape === 'wide' ? Array.from({ length: 100_000 }, () => 0) : 'leaf'
      if (shape === 'deep') {
        for (let index = 0; index < 128; index++) content = { child: content }
      }
      const result = { structuredContent: content }
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThan(4 * 1024 * 1024)
      expect(managedMcpPayload(result, 'Fireflies')).toEqual(content)
    }
  )
})

/**
 * Failure modes: a call waits for a list it could overlap; an early answer survives a failed list,
 * a missing tool or an incompatible schema; a provider that didn't ask for the overlap gets it.
 */
describe('managed search MCP tool list', () => {
  const searchTool = (type: string) => ({
    name: 'search',
    inputSchema: { type: 'object', properties: { query: { type } } },
  })
  const answer = { content: [{ type: 'text', text: '{"results":[]}' }] }

  /** Each client gets its own account, so no test shares another's Lucid pace. */
  let opened = 0
  function open(
    callWhileListing: boolean,
    {
      provider = 'lucid',
      credential = `credential-${++opened}`,
      searches,
    }: { provider?: 'coda' | 'lucid'; credential?: string; searches?: number } = {}
  ) {
    const listing = createDeferred<unknown[]>()
    const callTool = vi.fn(async () => answer)
    const disconnect = vi.fn(async () => {})
    const listTools = vi.fn((_signal: AbortSignal) => listing.promise)
    mcpServiceMockFns.mockOpenManagedMcpSession.mockResolvedValue({
      listTools,
      callTool,
      disconnect,
    })
    const client = createManagedSearchMcpClient(
      { organizationId: 'organization' },
      'user',
      credential,
      provider,
      new AbortController().signal,
      { callWhileListing, searches }
    )
    return { listing, listTools, callTool, disconnect, client }
  }

  beforeEach(() => mockLoadRuntime.mockImplementation(async () => runtime()))
  afterEach(() => mcpServiceMockFns.mockOpenManagedMcpSession.mockReset())

  it('sends a call while the list loads and answers only once the list confirms it', async () => {
    const { listing, callTool, client } = open(true)
    let settled = false
    const result = (await client).call('search', { query: 'topology' }).finally(() => {
      settled = true
    })
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce())
    await callTool.mock.results[0]?.value
    expect(settled).toBe(false)
    listing.resolve([searchTool('string')])
    await expect(result).resolves.toEqual({ results: [] })
  })

  it.each([
    ['the tool is gone', [], 'mcp_tool_unavailable'],
    ['its schema no longer fits', [searchTool('number')], 'mcp_schema_incompatible'],
  ])('drops an early answer when %s', async (_reason, tools, diagnosticCode) => {
    const { listing, callTool, client } = open(true)
    const result = (await client).call('search', { query: 'topology' })
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce())
    listing.resolve(tools)
    await expect(result).rejects.toMatchObject({ diagnosticCode })
  })

  it('reports the list failure over an early call that also failed', async () => {
    const { listing, callTool, client } = open(true)
    callTool.mockRejectedValue(new Error('call failed'))
    const result = (await client).call('search', { query: 'topology' })
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce())
    listing.reject(new Error('list failed'))
    await expect(result).rejects.toThrow('list failed')
  })

  it('cancels a list still loading when the client closes, before disconnecting', async () => {
    const { listTools, disconnect, client } = open(true)
    const listSignal = () => listTools.mock.calls[0]?.[0]
    disconnect.mockImplementation(async () => {
      expect(listSignal()?.aborted).toBe(true)
    })
    const opened = await client
    await vi.waitFor(() => expect(listTools).toHaveBeenCalledOnce())
    expect(listSignal()?.aborted).toBe(false)
    await opened.close()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('does not charge the request budget for a call the provider refused as rate limited', async () => {
    const { listing, callTool, client } = open(false, { provider: 'coda' })
    listing.resolve([searchTool('string')])
    const opened = await client
    callTool.mockResolvedValueOnce({
      isError: true,
      content: [{ type: 'text', text: 'Rate limit reached' }],
    } as never)
    const search = () => opened.call('search', { query: 'topology' })
    await expect(search()).rejects.toMatchObject({ status: 'rate_limited' })
    for (let sent = 0; sent < 12; sent++) await search()
    await expect(search()).rejects.toMatchObject({ diagnosticCode: 'request_budget_exceeded' })
  })

  it('starts at most twelve requests a second for one Lucid account, across its searches', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const credential = 'paced-account'
      const first = open(false, { credential })
      first.listing.resolve([searchTool('string')])
      const second = open(false, { credential })
      second.listing.resolve([searchTool('string')])
      const started = () =>
        [first, second].reduce(
          (sum, opened) =>
            sum + opened.listTools.mock.calls.length + opened.callTool.mock.calls.length,
          0
        )
      const clients = [await first.client, await second.client]
      const calls = Promise.all(
        clients.flatMap((client) =>
          Array.from({ length: 10 }, () => client.call('search', { query: 'topology' }))
        )
      )
      await vi.advanceTimersByTimeAsync(999)
      expect(started()).toBe(12)
      await vi.advanceTimersByTimeAsync(1)
      expect(started()).toBe(22)
      await calls
    } finally {
      vi.useRealTimers()
    }
  })

  it('records how long each Lucid call waited for a slot in its request diagnostics', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    try {
      const { listing, client } = open(false, { searches: 2 })
      listing.resolve([searchTool('string')])
      const opened = await client
      const diagnostics = getMockLogger('KnowledgeSearchDiagnostics')
      diagnostics.info.mockClear()
      const searched = withSearchDiagnostics({ surface: 'copilot' }, () =>
        withSearchProviderDiagnostics({ provider: 'lucid' }, () =>
          Promise.all(
            Array.from({ length: 13 }, () => opened.call('search', { query: 'topology' }))
          )
        )
      )
      await vi.advanceTimersByTimeAsync(1000)
      await searched
      const summary = diagnostics.info.mock.calls.find(
        ([message]) => message === 'Live search provider completed'
      )?.[1] as { requests?: Array<{ pacedMs?: number }> } | undefined
      const paced = summary?.requests?.map((request) => request.pacedMs) ?? []
      // The tool list took the first of the second's twelve slots.
      expect(paced).toHaveLength(13)
      expect(paced.slice(0, 11)).toEqual(Array(11).fill(0))
      for (const wait of paced.slice(11)) expect(wait).toBeGreaterThanOrEqual(1000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses a call whose grant was revoked while it waited for a Lucid slot', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const { listing, callTool, client } = open(false)
      listing.resolve([searchTool('string')])
      const opened = await client
      const admitted = Array.from({ length: 11 }, () =>
        opened.call('search', { query: 'topology' })
      )
      const waiting = opened.call('search', { query: 'topology' })
      waiting.catch(() => {})
      await vi.advanceTimersByTimeAsync(0)
      await Promise.all(admitted)
      mockLoadRuntime.mockImplementation(async () => runtime(1))
      await vi.advanceTimersByTimeAsync(1000)
      await expect(waiting).rejects.toMatchObject({ status: 'reconnect' })
      expect(callTool).toHaveBeenCalledTimes(11)
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens only after the list for every other provider, and disconnects when it fails', async () => {
    const { listing, disconnect, client } = open(false)
    let opened = false
    const opening = client.then(() => {
      opened = true
    })
    opening.catch(() => {})
    await vi.waitFor(() =>
      expect(mcpServiceMockFns.mockOpenManagedMcpSession).toHaveBeenCalledOnce()
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(opened).toBe(false)
    listing.reject(new Error('list failed'))
    await expect(opening).rejects.toThrow('list failed')
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('shares one connection check before concurrent calls but checks again after each answer', async () => {
    const { listing, callTool, client } = open(false)
    listing.resolve([searchTool('string')])
    const opened = await client
    mockLoadRuntime.mockClear()
    // A real check is a database read, which outlasts the paced calls' admission.
    mockLoadRuntime.mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve))
      return runtime()
    })
    await Promise.all([1, 2, 3].map(() => opened.call('search', { query: 'topology' })))
    expect(callTool).toHaveBeenCalledTimes(3)
    expect(mockLoadRuntime).toHaveBeenCalledTimes(1 + 3)
  })

  it('does not send a call once the connection was revoked after the previous answer', async () => {
    const { listing, callTool, client } = open(false)
    listing.resolve([searchTool('string')])
    const opened = await client
    await opened.call('search', { query: 'topology' })
    mockLoadRuntime.mockImplementation(async () => runtime(1))
    await expect(opened.call('search', { query: 'topology' })).rejects.toMatchObject({
      status: 'reconnect',
    })
    expect(callTool).toHaveBeenCalledOnce()
  })
})

/** SIM-2005 failure modes: a connect loads the grant twice; a challenge reuses a stale grant. */
describe('managed search MCP connect', () => {
  afterEach(() => mcpServiceMockFns.mockOpenManagedMcpSession.mockReset())

  it('connects with the grant it loaded and reloads it only for a challenge', async () => {
    mockLoadRuntime.mockReset()
    mockLoadRuntime.mockImplementation(async () => runtime())
    vi.mocked(createManagedMcpAuthProvider).mockImplementation(
      async (grant) => ({ grant }) as never
    )
    mcpServiceMockFns.mockOpenManagedMcpSession.mockResolvedValue({
      listTools: vi.fn(async () => []),
      callTool: vi.fn(),
      disconnect: vi.fn(async () => {}),
    })
    await createManagedSearchMcpClient(
      { organizationId: 'organization' },
      'user',
      'credential',
      'lucid',
      new AbortController().signal
    )
    expect(mockLoadRuntime).toHaveBeenCalledOnce()
    const auth = mcpServiceMockFns.mockOpenManagedMcpSession.mock.calls[0]?.[2]
    expect(auth.initialProvider).toEqual({ grant: await mockLoadRuntime.mock.results[0]?.value })
    mockLoadRuntime.mockImplementation(async () => runtime(1))
    await expect(auth.loadProvider()).rejects.toMatchObject({ status: 'reconnect' })
    expect(mockLoadRuntime).toHaveBeenCalledTimes(2)
  })
})
