import { describe, expect, it } from 'vitest'
import { deleteAgentV2Tool } from '@/tools/cursor/delete_agent'

describe('cursor agent path segments', () => {
  const deleteUrl = (agentId: string) => {
    const url = deleteAgentV2Tool.request.url
    if (typeof url !== 'function') throw new Error('expected a url builder')
    return url({ apiKey: 'k', agentId })
  }

  it.each(['..', '.', 'bc_1/../me'])(
    'rejects agent id %j before a DELETE can leave the agent route',
    (id) => {
      expect(() => deleteUrl(id)).toThrow(/agentId/)
    }
  )
})
