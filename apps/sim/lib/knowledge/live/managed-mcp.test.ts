import { createDeferred } from '@sim/testing/helpers/deferred'
import { mcpServiceMock, mcpServiceMockFns } from '@sim/testing/mocks/mcp-service.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { createManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'
import { managedMcpPayload } from '@/lib/knowledge/live/managed-mcp-payload'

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

  function open(callWhileListing: boolean) {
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
      'credential',
      'lucid',
      new AbortController().signal,
      { callWhileListing }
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
    expect(listSignal()?.aborted).toBe(false)
    await opened.close()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('does not charge the request budget for a call the provider refused as rate limited', async () => {
    const { listing, callTool, client } = open(false)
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
    await Promise.all([1, 2, 3].map(() => opened.call('search', { query: 'topology' })))
    expect(callTool).toHaveBeenCalledTimes(3)
    expect(mockLoadRuntime).toHaveBeenCalledTimes(1 + 3)
  })

  it('drops the answer of a call sent on a reused check once the connection was revoked', async () => {
    const { listing, callTool, client } = open(false)
    listing.resolve([searchTool('string')])
    const opened = await client
    vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    await opened.call('search', { query: 'topology' })
    mockLoadRuntime.mockImplementation(async () => runtime(1))
    await expect(opened.call('search', { query: 'topology' })).rejects.toMatchObject({
      status: 'reconnect',
    })
    expect(callTool).toHaveBeenCalledTimes(2)
  })

  it('does not send once the connection was revoked after the last check went stale', async () => {
    const { listing, callTool, client } = open(false)
    listing.resolve([searchTool('string')])
    const opened = await client
    await opened.call('search', { query: 'topology' })
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 1_000)
    mockLoadRuntime.mockImplementation(async () => runtime(1))
    await expect(opened.call('search', { query: 'topology' })).rejects.toMatchObject({
      status: 'reconnect',
    })
    expect(callTool).toHaveBeenCalledOnce()
  })
})
