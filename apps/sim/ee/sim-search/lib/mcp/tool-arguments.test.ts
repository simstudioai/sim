/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { toolCallInputIssues } from '@/ee/sim-search/lib/mcp/tool-arguments'

const toolCall = (name: string, args: Record<string, unknown>) => ({
  jsonrpc: '2.0',
  id: 1,
  method: 'tools/call',
  params: { name, arguments: args },
})
const searchCall = (args: Record<string, unknown>) => toolCall('search', args)
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

describe('toolCallInputIssues', () => {
  it('names the fields a native query carries that the schema does not know', () => {
    const issues = toolCallInputIssues(
      searchCall({
        query: 'roadmap',
        nativeQueries: [{ provider: 'jira', query: 'roadmap', limit: 5 }],
      })
    )
    expect(issues?.issues).toContainEqual({
      code: 'unrecognized_keys',
      path: 'nativeQueries.0',
      keys: ['limit'],
    })
  })

  it.each(['list_my_activity', 'list_my_chat_history', 'search_experts'])(
    'logs a %s window longer than 92 days, startDate alone counting up to now',
    (name) => {
      const issues = toolCallInputIssues(
        toolCall(name, {
          ...(name === 'search_experts' ? { query: 'billing' } : {}),
          startDate: daysAgo(100),
        })
      )
      expect(issues).toEqual({
        toolName: name,
        issues: [{ code: 'custom', path: 'startDate' }],
      })
    }
  )

  it.each(['list_my_activity', 'list_my_chat_history', 'search_experts'])(
    'reads a %s date without an offset as UTC',
    (name) => {
      expect(
        toolCallInputIssues(
          toolCall(name, {
            ...(name === 'search_experts' ? { query: 'billing' } : {}),
            startDate: daysAgo(3).replace('Z', ''),
          })
        )
      ).toBeUndefined()
    }
  )
})
