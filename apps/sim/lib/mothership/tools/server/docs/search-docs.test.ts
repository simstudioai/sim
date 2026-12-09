import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocsSearchOutcome } from '@/lib/mothership/docs/search'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const { mockSearchDocs } = vi.hoisted(() => ({
  mockSearchDocs: vi.fn(),
}))

vi.mock('@/lib/mothership/docs/search', () => ({
  searchDocs: mockSearchDocs,
}))

import { searchDocsServerTool } from '@/lib/mothership/tools/server/docs/search-docs'

function outcome(overrides: Partial<DocsSearchOutcome>): DocsSearchOutcome {
  return {
    results: [],
    candidatesConsidered: 0,
    droppedBelowThreshold: 0,
    droppedStale: 0,
    ...overrides,
  }
}

const RESULT = {
  path: 'docs/agents.mdx',
  url: 'https://docs.sim.ai/agents',
  title: 'Agents',
  content: 'body',
  similarity: 0.9,
}

describe('searchDocsServerTool', () => {
  beforeEach(() => {
    mockSearchDocs.mockReset()
  })

  it('projects resolved secrets before embedding or returning the query', async () => {
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'DOCS_QUERY',
        plaintext: 'private docs query',
        encryptedValue: 'ciphertext',
      },
    ])
    registry.recordResolved('DOCS_QUERY', 'private docs query')
    mockSearchDocs.mockResolvedValue(outcome({ results: [RESULT], candidatesConsidered: 1 }))

    const output = await searchDocsServerTool.execute(
      { query: 'private docs query' },
      { userId: 'user-1', resolvedSecretTraceRegistry: registry }
    )

    expect(mockSearchDocs).toHaveBeenCalledWith('{{DOCS_QUERY}}', {
      path: undefined,
      topK: undefined,
    })
    expect(output.query).toBe('{{DOCS_QUERY}}')
    expect(JSON.stringify(output)).not.toContain('private docs query')
  })

  it('fails closed when secret provenance is unavailable', async () => {
    await expect(searchDocsServerTool.execute({ query: 'query' })).rejects.toThrow(
      'Docs search query could not be processed safely'
    )
    expect(mockSearchDocs).not.toHaveBeenCalled()
  })
})
