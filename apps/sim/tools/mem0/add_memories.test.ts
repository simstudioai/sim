import { describe, expect, it } from 'vitest'
import { mem0AddMemoriesTool } from '@/tools/mem0/add_memories'
import type { Mem0AddMemoriesParams } from '@/tools/mem0/types'

describe('mem0AddMemoriesTool', () => {
  const buildBody = mem0AddMemoriesTool.request.body!

  it('accepts JSON string messages from the block code input', () => {
    const params: Mem0AddMemoriesParams = {
      apiKey: 'test-key',
      userId: 'alice',
      messages: JSON.stringify([{ role: 'assistant', content: 'I will remember that.' }]),
    }

    expect(buildBody(params)).toEqual({
      messages: [{ role: 'assistant', content: 'I will remember that.' }],
      user_id: 'alice',
    })
  })
})
