import { describe, expect, it } from 'vitest'
import { mem0SearchMemoriesTool } from '@/tools/mem0/search_memories'

describe('mem0SearchMemoriesTool', () => {
  const buildBody = mem0SearchMemoriesTool.request.body!
  it('builds the documented search request body', () => {
    const body = buildBody({
      apiKey: 'test-key',
      userId: ' alice ',
      query: 'where does the user live?',
      limit: 20,
    })

    expect(body).toEqual({
      query: 'where does the user live?',
      filters: {
        user_id: 'alice',
      },
      top_k: 20,
    })
  })
})
