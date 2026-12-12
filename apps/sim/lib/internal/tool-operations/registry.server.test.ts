import { describe, expect, it, vi } from 'vitest'
import { DATABASE_CONNECTION_DESCRIPTORS } from '@/lib/credentials/database-connections/descriptors'
import { EMBEDDINGS_TOOL_PROVIDERS } from '@/lib/internal/embeddings/execute-tool'
import {
  AWS_CREDENTIAL_OPERATION_TOOL_IDS,
  getInternalToolOperationHandler,
  isInternalToolOperationRegistered,
  SAVED_DATABASE_CONNECTION_TOOL_SERVICES,
} from '@/lib/internal/tool-operations/registry.server'
import { getToolMetadata } from '@/tools/metadata'
import {
  AWS_SESSION_SIGNED_TOOL_IDS,
  OPERATION_RESOLVED_CREDENTIAL_PROVIDERS,
} from '@/tools/shared/saved-credentials'
import { getToolIds } from '@/tools/tool-ids'

// The saved-credential routing checks read real tool policies.
vi.unmock('@/tools/metadata')

describe('internal tool operation registry', () => {
  /** An embeddings tool its handler maps but the registry omits fails every run with no handler. */
  it('registers every embeddings tool the embeddings handler serves', () => {
    for (const toolId of Object.keys(EMBEDDINGS_TOOL_PROVIDERS)) {
      expect(isInternalToolOperationRegistered(toolId), toolId).toBe(true)
    }
  })

  it('loads dynamic MCP operations without an HTTP route', async () => {
    expect(isInternalToolOperationRegistered('mcp-server-id-tool-name')).toBe(true)
    expect(await getInternalToolOperationHandler('mcp-server-id-tool-name')).toBeTypeOf('function')
  })

  /**
   * A tool that authorizes saved AWS credentials but neither runs in a wrapped
   * family nor signs with the session token would receive no keys and fail at
   * run time with AWS's signature error.
   */
  it('routes every AWS-credential tool through a path that resolves the credential', () => {
    const awsTools = getToolIds().filter(
      (toolId) => getToolMetadata(toolId)?.oauth?.provider === 'aws'
    )

    expect(awsTools.length).toBeGreaterThan(0)
    for (const toolId of awsTools) {
      expect(
        AWS_CREDENTIAL_OPERATION_TOOL_IDS.has(toolId) || AWS_SESSION_SIGNED_TOOL_IDS.has(toolId),
        toolId
      ).toBe(true)
    }
    for (const toolId of AWS_SESSION_SIGNED_TOOL_IDS) {
      expect(isInternalToolOperationRegistered(toolId), toolId).toBe(false)
    }
  })

  /**
   * The saved-credential contract check skips operation-resolved providers, so
   * a tool that names a saved database connection but runs outside a wrapped
   * family would pass it and still run on the call's inline fields.
   */
  it('routes every saved-database-connection tool through a family that loads its connection', () => {
    const databaseServices = new Set<string>(
      Object.values(DATABASE_CONNECTION_DESCRIPTORS).map(({ service }) => service)
    )
    const databaseTools = getToolIds().filter((toolId) => {
      const provider = getToolMetadata(toolId)?.oauth?.provider
      return provider !== undefined && databaseServices.has(provider)
    })

    for (const service of databaseServices) {
      expect(OPERATION_RESOLVED_CREDENTIAL_PROVIDERS.has(service), service).toBe(true)
    }
    expect(databaseTools.length).toBeGreaterThan(0)
    for (const toolId of databaseTools) {
      expect(SAVED_DATABASE_CONNECTION_TOOL_SERVICES.get(toolId), toolId).toBe(
        getToolMetadata(toolId)?.oauth?.provider
      )
    }
  })
})
