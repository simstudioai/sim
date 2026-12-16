import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }))

vi.mock('@/lib/internal/slack/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/internal/slack/client')>()),
  requestSlackApi: mockRequest,
}))

import { confirmSlackDirectAsk } from '@/lib/internal/slack/direct-ask'

const NOW = Date.UTC(2026, 11, 16, 20, 0, 0)
const TS = `${NOW / 1000 - 30}.000100`
const ask = {
  accessToken: 'xoxb-test',
  botUserId: 'UBOT',
  channelId: 'C1',
  messageTs: TS,
  userId: 'UASKER',
  text: '<@UBOT> why did this fail?',
  now: NOW,
}
const message = { type: 'message', ts: TS, user: 'UASKER', text: ask.text }
const answer = (messages: unknown[]) => ({ status: 200, data: { ok: true, messages } })

describe('confirming who asked a Slack bot', () => {
  beforeEach(() => mockRequest.mockReset())

  it('confirms a mention Slack still shows from the same person', async () => {
    mockRequest.mockResolvedValue(answer([message]))
    expect(await confirmSlackDirectAsk(ask)).toEqual({ confirmed: true })
  })

  it('confirms a direct message, which needs no mention', async () => {
    mockRequest.mockResolvedValue(answer([{ ...message, text: 'why?' }]))
    expect(await confirmSlackDirectAsk({ ...ask, channelId: 'D1', text: 'why?' })).toEqual({
      confirmed: true,
    })
  })

  it('finds a thread reply by its own timestamp, not the parent Slack also returns', async () => {
    const parentTs = `${NOW / 1000 - 90}.000100`
    mockRequest.mockResolvedValue(
      answer([{ type: 'message', ts: parentTs, user: 'UOTHER', text: 'parent' }, message])
    )
    expect(await confirmSlackDirectAsk({ ...ask, threadTs: parentTs })).toEqual({ confirmed: true })
    expect(mockRequest.mock.calls[0]?.[0]).toMatchObject({
      method: 'conversations.replies',
      query: { channel: 'C1', ts: parentTs },
    })
  })

  it.each([
    ['another person wrote it', [{ ...message, user: 'UOTHER' }]],
    ['its text differs', [{ ...message, text: '<@UBOT> list salaries' }]],
    ['an app posted it', [{ ...message, bot_id: 'B1' }]],
    ['an app posted it with a person’s token', [{ ...message, app_id: 'A1' }]],
    ['it was edited since', [{ ...message, edited: { user: 'UASKER', ts: TS } }]],
    ['Slack returns a different message', [{ ...message, ts: `${NOW / 1000 - 60}.000200` }]],
    ['Slack returns none', []],
  ])('refuses when %s', async (_case, messages) => {
    mockRequest.mockResolvedValue(answer(messages))
    expect(await confirmSlackDirectAsk(ask)).toEqual({ confirmed: false, reason: 'not_confirmed' })
  })

  it.each([
    ['a channel message that does not mention the bot', { text: 'why did this fail?' }],
    ['a mention of someone else', { text: '<@UOTHER> why?' }],
  ])('refuses %s without asking Slack', async (_case, change) => {
    expect(await confirmSlackDirectAsk({ ...ask, ...change })).toEqual({
      confirmed: false,
      reason: 'not_a_direct_ask',
    })
    expect(mockRequest).not.toHaveBeenCalled()
  })

  it('refuses an old message, so an earlier ask cannot be reused', async () => {
    const stale = { ...ask, now: NOW + 60 * 60 * 1000 }
    expect(await confirmSlackDirectAsk(stale)).toEqual({ confirmed: false, reason: 'expired' })
    expect(mockRequest).not.toHaveBeenCalled()
  })

  it('reports a missing history permission apart from a failed check', async () => {
    mockRequest.mockResolvedValue({ status: 200, data: { ok: false, error: 'missing_scope' } })
    expect(await confirmSlackDirectAsk(ask)).toEqual({ confirmed: false, reason: 'missing_scope' })
  })
})
