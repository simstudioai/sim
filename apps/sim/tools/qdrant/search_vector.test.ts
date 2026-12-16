import { describe, expect, it } from 'vitest'
import { searchVectorTool } from '@/tools/qdrant/search_vector'

/**
 * Builds a `Response` carrying a Qdrant REST envelope.
 * @see https://api.qdrant.tech/
 */
function qdrantResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

describe('qdrant_search_vector transformResponse', () => {
  it('unwraps result.points into the declared array output', async () => {
    const response = qdrantResponse({
      usage: { cpu: 1, payload_io_read: 0, payload_io_write: 0 },
      time: 0.002,
      status: 'ok',
      result: {
        points: [
          {
            id: 'point-1',
            version: 3,
            score: 0.87,
            payload: { title: 'first' },
          },
        ],
      },
    })

    const result = await searchVectorTool.transformResponse!(response, {} as never)

    expect(result.success).toBe(true)
    expect(Array.isArray(result.output.data)).toBe(true)
    expect(result.output.data).toHaveLength(1)
    expect(result.output.data[0].score).toBe(0.87)
    expect(result.output.data[0].id).toBe('point-1')
    expect(result.output.status).toBe('ok')
  })
})

describe('qdrant_search_vector request', () => {
  it('targets the /points/query endpoint the result.points envelope comes from', () => {
    const url = (searchVectorTool.request!.url as (params: never) => string)({
      url: 'https://cluster.qdrant.io/',
      collection: 'my collection',
    } as never)

    expect(url).toBe('https://cluster.qdrant.io/collections/my%20collection/points/query')
  })
})
