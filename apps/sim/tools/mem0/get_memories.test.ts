import { describe, expect, it } from 'vitest'
import { mem0GetMemoriesTool } from '@/tools/mem0/get_memories'

interface Mem0GetParams {
  apiKey: string
  userId?: string
  memoryId?: string
  startDate?: string
  endDate?: string
  page?: number
  limit?: number
}

describe('mem0GetMemoriesTool', () => {
  const buildUrl = mem0GetMemoriesTool.request.url as (params: Mem0GetParams) => string
  const buildMethod = mem0GetMemoriesTool.request.method as (params: Mem0GetParams) => string
  const buildBody = mem0GetMemoriesTool.request.body!
  it('uses scoped v3 list memories requests', () => {
    const params = {
      apiKey: 'test-key',
      userId: 'user-123',
      page: 3,
      limit: 25,
    }

    expect(buildUrl(params)).toBe('https://api.mem0.ai/v3/memories/')
    expect(buildMethod(params)).toBe('POST')
    expect(buildBody(params)).toEqual({
      filters: {
        user_id: 'user-123',
      },
      page: 3,
      page_size: 25,
    })
  })

  it('keeps date filters inside the scoped filter object', () => {
    const body = buildBody({
      apiKey: 'test-key',
      userId: 'user-123',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    })

    expect(body).toEqual({
      filters: {
        user_id: 'user-123',
        created_at: {
          gte: '2026-01-01',
          lte: '2026-01-31',
        },
      },
      page: 1,
      page_size: 10,
    })
  })
})
