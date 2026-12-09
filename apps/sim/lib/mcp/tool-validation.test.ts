import { describe, expect, it } from 'vitest'
import {
  type DiscoveredTool,
  getMcpToolIssue,
  hasSchemaChanged,
  type ServerState,
} from './tool-validation'
import type { StoredMcpToolReference } from './types'

describe('hasSchemaChanged', () => {
  it.concurrent('returns false when only description differs', () => {
    const stored = {
      type: 'object' as const,
      properties: { name: { type: 'string' } },
      description: 'Old description',
    }
    const server = {
      type: 'object' as const,
      properties: { name: { type: 'string' } },
      description: 'New description',
    }
    expect(hasSchemaChanged(stored, server)).toBe(false)
  })
})

describe('getMcpToolIssue', () => {
  const createStoredTool = (
    overrides?: Partial<StoredMcpToolReference>
  ): StoredMcpToolReference => ({
    serverId: 'server-1',
    serverUrl: 'https://api.example.com/mcp',
    toolName: 'test-tool',
    schema: { type: 'object' },
    ...overrides,
  })

  const createServerState = (overrides?: Partial<ServerState>): ServerState => ({
    id: 'server-1',
    url: 'https://api.example.com/mcp',
    connectionStatus: 'connected',
    ...overrides,
  })

  const createDiscoveredTool = (overrides?: Partial<DiscoveredTool>): DiscoveredTool => ({
    serverId: 'server-1',
    name: 'test-tool',
    inputSchema: { type: 'object' },
    ...overrides,
  })

  describe('server_error', () => {
    it.concurrent('returns server_error when server is disconnected', () => {
      const storedTool = createStoredTool()
      const servers = [createServerState({ connectionStatus: 'disconnected' })]
      const tools: DiscoveredTool[] = []

      const result = getMcpToolIssue(storedTool, servers, tools)

      expect(result).toEqual({ type: 'server_error', message: 'Server not connected' })
    })
  })

  describe('url_changed', () => {
    it.concurrent('does not return url_changed when stored URL is undefined', () => {
      const storedTool = createStoredTool({ serverUrl: undefined })
      const servers = [createServerState({ url: 'https://new.example.com/mcp' })]
      const tools = [createDiscoveredTool()]

      const result = getMcpToolIssue(storedTool, servers, tools)

      expect(result).toBeNull()
    })
  })

  describe('schema_changed', () => {
    it.concurrent('returns schema_changed when tool schema has changed', () => {
      const storedTool = createStoredTool({
        schema: { type: 'object', properties: { name: { type: 'string' } } },
      })
      const servers = [createServerState()]
      const tools = [
        createDiscoveredTool({
          inputSchema: { type: 'object', properties: { id: { type: 'number' } } },
        }),
      ]

      const result = getMcpToolIssue(storedTool, servers, tools)

      expect(result).toEqual({ type: 'schema_changed', message: 'Tool schema changed' })
    })
  })
})
