import { describe, expect, it } from 'vitest'
import { RoamBlock } from '@/blocks/blocks/roam'

function mapParams(params: Record<string, unknown>, operation?: string) {
  const map = RoamBlock.tools.config?.params
  if (!map) throw new Error('Roam block has no params mapper')
  return map(params, operation ? { operation } : undefined)
}

/** Runs the mapper the way an Agent tool call does: its result is spread over the merged args. */
function toolCall(args: Record<string, unknown>, operation: string) {
  return { ...args, ...mapParams(args, operation) }
}

describe('RoamBlock agent tool calls', () => {
  it.each(['roam_search_meetings', 'roam_search_chat'])(
    'keeps the date limits the model sent to %s',
    (operation) => {
      expect(
        toolCall({ query: 'launch', after: '2026-12-01', before: '2026-12-08' }, operation)
      ).toMatchObject({ after: '2026-12-01', before: '2026-12-08' })
    }
  )

  it('keeps an explicit newest-first order', () => {
    expect(
      toolCall({ chatId: 'c1', after: '2026-12-01', ascending: false }, 'roam_get_chat_history')
    ).toMatchObject({ ascending: false })
  })
})

describe('RoamBlock canvas runs', () => {
  it('searches by the date fields, not a time range saved for another operation', () => {
    expect(
      mapParams({
        operation: 'roam_search_meetings',
        afterDate: '2026-12-01',
        after: '2026-01-01T00:00:00Z',
      })
    ).toMatchObject({ after: '2026-12-01', before: undefined })
  })

  it('leaves the order to Roam while the switch is off', () => {
    expect(
      mapParams({ operation: 'roam_get_chat_history', ascending: false }).ascending
    ).toBeUndefined()
    expect(mapParams({ operation: 'roam_get_chat_history', ascending: true }).ascending).toBe(true)
  })
})
