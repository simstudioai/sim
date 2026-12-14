/**
 * The namespace is the only user value that becomes part of a Supermemory URL, so it is the
 * boundary that keeps a tool on its own route. The request bodies must match the documented
 * schemas (a blank `id`, a metadata string, or a `null` number is rejected with a 400), and the
 * responses must map memory and chunk results, which each leave out the other's text.
 */
import { jsonResponse } from '@sim/testing'
import { describe, expect, it } from 'vitest'
import { ErrorExtractorId, extractErrorMessage } from '@/tools/error-extractors'
import { supermemoryAddTool } from '@/tools/supermemory/add'
import { supermemoryProfileTool } from '@/tools/supermemory/profile'
import { supermemorySearchTool } from '@/tools/supermemory/search'
import type { ToolConfig } from '@/tools/types'

const TOOLS: Array<[string, ToolConfig, string]> = [
  ['supermemory_add', supermemoryAddTool as ToolConfig, 'document'],
  ['supermemory_search', supermemorySearchTool as ToolConfig, 'search'],
  ['supermemory_profile', supermemoryProfileTool as ToolConfig, 'profile'],
]

function requestUrl(tool: ToolConfig, params: Record<string, unknown>): string {
  const url = tool.request.url
  return typeof url === 'function' ? url(params) : url
}

function requestBody(tool: ToolConfig, params: Record<string, unknown>) {
  const body = tool.request.body
  if (typeof body !== 'function') throw new Error(`${tool.id} has no request body`)
  return body({ accessToken: 'sm_test', namespace: 'user_123', ...params })
}

async function transform(tool: ToolConfig, data: unknown) {
  if (!tool.transformResponse) throw new Error(`${tool.id} has no transformResponse`)
  return tool.transformResponse(jsonResponse(data), {} as never)
}

describe('Supermemory namespace routes', () => {
  it.each(TOOLS)('%s keeps a hierarchical namespace on its own route', (_id, tool, route) => {
    expect(requestUrl(tool, { namespace: ' org:acme:user:john ' })).toBe(
      `https://api.supermemory.ai/ns/org:acme:user:john/${route}`
    )
  })

  it.each(
    TOOLS.flatMap(([id, tool]) =>
      ['../namespaces', 'user_123/../../namespaces', 'user 123', '%2e%2e', '', 'a'.repeat(101)].map(
        (namespace) => [id, namespace, tool] as const
      )
    )
  )('%s rejects the namespace %j before it reaches a path', (_id, namespace, tool) => {
    expect(() => requestUrl(tool, { namespace })).toThrow('Namespace must be')
  })
})

describe('Supermemory add body', () => {
  it('sends only content when the optional fields are blank', () => {
    expect(
      requestBody(supermemoryAddTool as ToolConfig, {
        content: 'Prefers email over calls',
        documentId: '  ',
        metadata: '  ',
        dreaming: '',
      })
    ).toEqual({ content: 'Prefers email over calls' })
  })

  it('maps the document ID to id and parses metadata from the JSON field', () => {
    expect(
      requestBody(supermemoryAddTool as ToolConfig, {
        content: 'Prefers email over calls',
        documentId: ' conv_42 ',
        metadata: '{"source": "slack", "tags": ["vip"]}',
        dreaming: 'instant',
      })
    ).toEqual({
      content: 'Prefers email over calls',
      id: 'conv_42',
      metadata: { source: 'slack', tags: ['vip'] },
      dreaming: 'instant',
    })
  })

  it.each([
    ['an array', '["slack"]'],
    ['invalid JSON', '{source: slack}'],
  ])('rejects metadata that is %s', (_name, metadata) => {
    expect(() =>
      requestBody(supermemoryAddTool as ToolConfig, { content: 'note', metadata })
    ).toThrow('Metadata must be a JSON object')
  })
})

describe('Supermemory search body', () => {
  it('sends a threshold of 0 instead of dropping it as unset', () => {
    expect(
      requestBody(supermemorySearchTool as ToolConfig, { query: 'delivery', threshold: 0 })
    ).toEqual({ query: 'delivery', threshold: 0 })
  })

  it('omits options an agent sends as null', () => {
    expect(
      requestBody(supermemorySearchTool as ToolConfig, {
        query: 'delivery',
        searchMode: null,
        limit: null,
        threshold: null,
      })
    ).toEqual({ query: 'delivery' })
  })
})

describe('Supermemory responses', () => {
  it('maps memory and chunk results, which each leave out the other text', async () => {
    const result = await transform(supermemorySearchTool as ToolConfig, {
      results: [
        {
          id: 'mem_1',
          memory: 'Prefers email over calls',
          metadata: { source: 'slack' },
          similarity: 0.91,
          isLatest: true,
          isInference: false,
          system: { updatedAt: '2026-01-02T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' },
        },
        {
          id: 'chunk_1',
          chunk: 'Please email me, I never pick up calls.',
          metadata: {},
          similarity: 0.62,
          isLatest: true,
          isInference: false,
          system: { updatedAt: '2026-01-01T00:00:00Z' },
        },
      ],
      searchTime: 41,
    })

    expect(result.output.searchTime).toBe(41)
    expect(result.output.results).toEqual([
      {
        id: 'mem_1',
        memory: 'Prefers email over calls',
        chunk: null,
        similarity: 0.91,
        metadata: { source: 'slack' },
        isLatest: true,
        isInference: false,
        system: { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' },
      },
      {
        id: 'chunk_1',
        memory: null,
        chunk: 'Please email me, I never pick up calls.',
        similarity: 0.62,
        metadata: {},
        isLatest: true,
        isInference: false,
        system: { createdAt: null, updatedAt: '2026-01-01T00:00:00Z' },
      },
    ])
  })

  it('unwraps the profile and keeps each custom bucket', async () => {
    const result = await transform(supermemoryProfileTool as ToolConfig, {
      profile: {
        static: [{ id: 'mem_1', memory: 'Lives in Toronto' }],
        dynamic: [{ id: 'aggregated_1', memory: 'Planning a move to a new apartment' }],
        buckets: { preferences: [{ id: 'mem_2', memory: 'Prefers email over calls' }] },
      },
    })

    expect(result.output).toEqual({
      static: [{ id: 'mem_1', memory: 'Lives in Toronto' }],
      dynamic: [{ id: 'aggregated_1', memory: 'Planning a move to a new apartment' }],
      buckets: { preferences: [{ id: 'mem_2', memory: 'Prefers email over calls' }] },
    })
  })
})

describe('supermemory-errors', () => {
  it('keeps the details Supermemory sends with an error', () => {
    expect(
      extractErrorMessage(
        { status: 403, data: { error: 'Forbidden', details: 'Key cannot access namespace' } },
        ErrorExtractorId.SUPERMEMORY_ERRORS
      )
    ).toBe('Forbidden: Key cannot access namespace')
  })

  it('names each invalid field and never repeats the echoed input', () => {
    const data = {
      success: false,
      error: [
        { message: 'Expected number, received string', path: ['limit'] },
        { message: 'Invalid metadata value', path: ['metadata', 'owner'] },
      ],
      data: { query: 'private customer note' },
    }

    const message = extractErrorMessage({ status: 400, data }, ErrorExtractorId.SUPERMEMORY_ERRORS)
    expect(message).toBe(
      'Invalid request: limit: Expected number, received string; metadata.owner: Invalid metadata value'
    )
    expect(message).not.toContain('private customer note')
  })
})
