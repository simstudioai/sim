import { describe, expect, it } from 'vitest'
import { searchTool } from '@/tools/serper/search'

/**
 * `transformResponse` selects its result branch from the last path segment of `response.url`, which
 * `new Response()` leaves empty — hence the override.
 */
function serperResponse(url: string, body: unknown): Response {
  const response = new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
  Object.defineProperty(response, 'url', { value: url })
  return response
}

describe('serper searchTool.transformResponse', () => {
  it('maps videos results instead of falling through to the organic branch', async () => {
    const response = serperResponse('https://google.serper.dev/videos', {
      videos: [
        {
          title: 'Build an agent in 10 minutes',
          link: 'https://youtube.com/watch?v=abc',
          snippet: 'A walkthrough',
          source: 'YouTube',
          duration: '10:30',
          date: '3 weeks ago',
        },
      ],
    })

    const result = await searchTool.transformResponse!(response, {} as never)

    expect(result.success).toBe(true)
    expect(result.output.searchResults).toHaveLength(1)
    expect(result.output.searchResults).toEqual([
      {
        title: 'Build an agent in 10 minutes',
        link: 'https://youtube.com/watch?v=abc',
        snippet: 'A walkthrough',
        position: 1,
        date: '3 weeks ago',
        source: 'YouTube',
        duration: '10:30',
      },
    ])
  })

  it('maps shopping results instead of falling through to the organic branch', async () => {
    const response = serperResponse('https://google.serper.dev/shopping', {
      shopping: [
        {
          title: 'Mechanical Keyboard',
          link: 'https://example.com/keyboard',
          snippet: '87-key hot-swappable',
          source: 'Example Store',
          price: '$19.99',
          imageUrl: 'https://example.com/keyboard.png',
        },
      ],
    })

    const result = await searchTool.transformResponse!(response, {} as never)

    expect(result.success).toBe(true)
    expect(result.output.searchResults).toHaveLength(1)
    expect(result.output.searchResults).toEqual([
      {
        title: 'Mechanical Keyboard',
        link: 'https://example.com/keyboard',
        snippet: '87-key hot-swappable',
        position: 1,
        source: 'Example Store',
        price: '$19.99',
        imageUrl: 'https://example.com/keyboard.png',
      },
    ])
  })

  it('rejects a user-supplied vertical the dispatch table cannot handle', async () => {
    const response = serperResponse('https://google.serper.dev/search', {
      organic: [{ title: 'Place', link: 'https://example.com/place' }],
    })

    await expect(
      searchTool.transformResponse!(response, { query: 'q', apiKey: 'k', type: 'maps' } as never)
    ).rejects.toThrow('Unsupported Serper search type "maps"')
  })

  it.each(['scholar', 'patents'])(
    'maps %s results through the organic key without a fabricated date',
    async (type) => {
      const response = serperResponse(`https://google.serper.dev/${type}`, {
        organic: [
          {
            title: 'A cited work',
            link: 'https://example.com/work',
            snippet: 'Abstract',
            year: 2019,
            citedBy: 42,
          },
        ],
      })

      const result = await searchTool.transformResponse!(response, {} as never)

      expect(result.success).toBe(true)
      expect(result.output.searchResults).toEqual([
        {
          title: 'A cited work',
          link: 'https://example.com/work',
          snippet: 'Abstract',
          position: 1,
        },
      ])
      expect(result.output.searchResults[0]).not.toHaveProperty('date')
    }
  )
})

describe('serper searchTool.transformResponse vertical dispatch', () => {
  const videosBody = {
    videos: [{ title: 'Clip', link: 'https://example.com/clip' }],
    organic: [{ title: 'Page', link: 'https://example.com/page' }],
  }

  it('dispatches on the validated params, not the server-controlled response URL', async () => {
    const response = serperResponse('https://google.serper.dev/search', videosBody)

    const result = await searchTool.transformResponse!(response, {
      query: 'q',
      apiKey: 'k',
      type: 'videos',
    })

    expect(result.output.searchResults).toEqual([
      { title: 'Clip', link: 'https://example.com/clip', position: 1 },
    ])
  })

  it('ignores a query string appended to the response URL instead of throwing', async () => {
    const response = serperResponse('https://google.serper.dev/videos?utm=1', videosBody)

    const result = await searchTool.transformResponse!(response, {} as never)

    expect(result.output.searchResults).toEqual([
      { title: 'Clip', link: 'https://example.com/clip', position: 1 },
    ])
  })

  it('falls back to the search vertical when the response URL names an unknown vertical', async () => {
    const response = serperResponse('https://google.serper.dev/maps', videosBody)

    const result = await searchTool.transformResponse!(response, {} as never)

    expect(result.output.searchResults).toEqual([
      { title: 'Page', link: 'https://example.com/page', position: 1 },
    ])
  })

  it('falls back to the search vertical when neither params nor URL name one', async () => {
    const response = new Response(JSON.stringify(videosBody), { status: 200 })

    const result = await searchTool.transformResponse!(response, {} as never)

    expect(result.output.searchResults).toEqual([
      { title: 'Page', link: 'https://example.com/page', position: 1 },
    ])
  })
})

describe('serper searchTool.request.url', () => {
  function url(type?: string): string {
    const build = searchTool.request.url as (params: Record<string, unknown>) => string
    return build({ query: 'q', apiKey: 'k', type })
  }

  it('rejects a path-traversing type instead of interpolating it into the URL', () => {
    expect(() => url('../v1/admin')).toThrow('Unsupported Serper search type')
  })
})
