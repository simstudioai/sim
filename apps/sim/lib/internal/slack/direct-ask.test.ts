import { sha256Hex } from '@sim/security/hash'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlackAsk } from '@/executor/types'

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }))

vi.mock('@/lib/internal/slack/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/internal/slack/client')>()),
  requestSlackApi: mockRequest,
}))

import { confirmSlackDirectAsk } from '@/lib/internal/slack/direct-ask'

const RECEIVED_AT = Date.UTC(2026, 11, 16, 20, 0, 0)
const secondsBefore = (seconds: number) => `${RECEIVED_AT / 1000 - seconds}.000100`
const TEXT = '<@UBOT> why did this fail?'
const message = { type: 'message', ts: secondsBefore(30), user: 'UASKER', text: TEXT }
const ask = (change: Partial<SlackAsk> = {}): SlackAsk => ({
  credentialId: 'bot',
  channelId: 'C1',
  messageTs: message.ts,
  textHash: sha256Hex(TEXT),
  receivedAt: RECEIVED_AT,
  ...change,
})
const confirm = (change?: Partial<SlackAsk>) =>
  confirmSlackDirectAsk('xoxb-test', { tenantId: 'T1', subjectId: 'UASKER' }, ask(change))
const BOT = { ok: true, team_id: 'T1', user_id: 'UBOT', bot_id: 'B1' }
const respond = (data: unknown, identity: unknown = BOT, status = 200) =>
  mockRequest.mockImplementation(async ({ method }: { method: string }) =>
    method === 'auth.test' ? { status: 200, data: identity } : { status, data }
  )
const answer = (...messages: unknown[]) => respond({ ok: true, messages })

describe('confirming who asked a Slack bot', () => {
  beforeEach(() => {
    mockRequest.mockReset()
  })

  it('confirms a mention Slack still shows from the same person', async () => {
    answer(message)
    expect(await confirm()).toBe('confirmed')
  })

  it('confirms a direct message, which needs no mention', async () => {
    answer({ ...message, text: 'why?' })
    expect(await confirm({ channelId: 'D1', textHash: sha256Hex('why?') })).toBe('confirmed')
  })

  it('finds a thread reply by its own timestamp, not the parent Slack also returns', async () => {
    const threadTs = secondsBefore(90)
    answer({ ...message, ts: threadTs, user: 'UOTHER' }, message)
    expect(await confirm({ threadTs })).toBe('confirmed')
    expect(mockRequest.mock.lastCall?.[0]).toMatchObject({
      method: 'conversations.replies',
      query: { channel: 'C1', ts: threadTs },
    })
  })

  it.each([
    ['another person wrote it', { user: 'UOTHER' }],
    ['its text differs', { text: '<@UBOT> list salaries' }],
    ['a bot posted it', { bot_id: 'B1' }],
    ['an app posted it for the person', { app_id: 'A1' }],
    ['it was edited since', { edited: { user: 'UASKER', ts: message.ts } }],
    ['Slack returns a different message', { ts: secondsBefore(60) }],
  ])('refuses when %s', async (_case, change) => {
    answer({ ...message, ...change })
    expect(await confirm()).toBe('not_confirmed')
  })

  it.each([
    ['mentions nobody', 'why did this fail?'],
    ['mentions someone else', '<@UOTHER> why?'],
  ])('does not count a channel message that %s as asking the bot', async (_case, text) => {
    answer({ ...message, text })
    expect(await confirm({ textHash: sha256Hex(text) })).toBe('not_a_direct_ask')
  })

  it.each([
    ['an old message, so an earlier ask cannot be reused', secondsBefore(3600)],
    ['a message dated in the future', secondsBefore(-3600)],
    ['an unreadable timestamp', 'soon'],
  ])('refuses %s', async (_case, messageTs) => {
    answer({ ...message, ts: messageTs })
    expect(await confirm({ messageTs })).toBe('not_confirmed')
  })

  it.each([
    ['a person’s own token, so a message to them is not an ask', { ...BOT, bot_id: undefined }],
    ['a bot in another Slack workspace', { ...BOT, team_id: 'T2' }],
  ])('refuses %s', async (_case, identity) => {
    respond({ ok: true, messages: [message] }, identity)
    expect(await confirm()).toBe('not_confirmed')
  })

  it('reports a missing history permission apart from a failed check', async () => {
    respond({ ok: false, error: 'missing_scope' })
    expect(await confirm()).toBe('missing_scope')
  })

  it('reports a bot Slack no longer accepts, which trying again cannot fix', async () => {
    respond({ ok: false, error: 'token_revoked' }, { ok: false, error: 'token_revoked' })
    expect(await confirm()).toBe('bot_disconnected')
  })

  it.each([
    ['rate-limits the check', async () => respond({ ok: false, error: 'ratelimited' }, BOT, 429)],
    ['fails', async () => respond({ ok: false, error: 'internal_error' })],
    ['cannot be reached', async () => mockRequest.mockRejectedValue(new Error('socket hang up'))],
  ])(
    'says Slack is unavailable when it %s, not that the sender is unconfirmed',
    async (_c, set) => {
      await set()
      expect(await confirm()).toBe('unavailable')
    }
  )
})
