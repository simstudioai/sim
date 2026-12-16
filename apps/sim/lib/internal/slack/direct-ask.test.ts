import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SlackAsk } from '@/executor/types'

const { mockRequest } = vi.hoisted(() => ({ mockRequest: vi.fn() }))

vi.mock('@/lib/internal/slack/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/internal/slack/client')>()),
  requestSlackApi: mockRequest,
}))

import { confirmSlackDirectAsk, slackMessageHash } from '@/lib/internal/slack/direct-ask'

const RECEIVED_AT = Date.UTC(2026, 11, 16, 20, 0, 0)
const secondsBefore = (seconds: number) => `${RECEIVED_AT / 1000 - seconds}.000100`
const TEXT = '<@UBOT> why did this fail?'
const FILE = { id: 'F1', name: 'log.txt', url_private: 'https://files.slack.com/log' }
const message = {
  type: 'message',
  ts: secondsBefore(30),
  user: 'UASKER',
  text: TEXT,
  files: [FILE],
}
const ask = (change: Partial<SlackAsk> = {}): SlackAsk => ({
  credentialId: 'bot',
  channelId: 'C1',
  messageTs: message.ts,
  contentHash: slackMessageHash(message),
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
    answer({ ...message, text: 'why?', files: undefined })
    expect(
      await confirm({ channelId: 'D1', contentHash: slackMessageHash({ text: 'why?' }) })
    ).toBe('confirmed')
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
    [
      'its file was swapped',
      { files: [{ ...FILE, url_private: 'https://files.slack.com/other' }] },
    ],
    ['it has a file the run was not given', { files: [FILE, FILE] }],
    ['it lost its file', { files: undefined }],
    ['Slack returns a different message', { ts: secondsBefore(60) }],
  ])('refuses when %s', async (_case, change) => {
    answer({ ...message, ...change })
    expect(await confirm()).toBe('not_confirmed')
  })

  it.each([
    ['mentions nobody', 'why did this fail?'],
    ['mentions someone else', '<@UOTHER> why?'],
  ])('does not count a channel message that %s as asking the bot', async (_case, text) => {
    answer({ ...message, text, files: undefined })
    expect(await confirm({ contentHash: slackMessageHash({ text }) })).toBe('not_a_direct_ask')
  })

  it.each([
    ['an old message, so an earlier ask cannot be reused', secondsBefore(3600)],
    ['a message dated in the future', secondsBefore(-3600)],
    ['an unreadable timestamp', 'soon'],
  ])('refuses %s', async (_case, messageTs) => {
    answer({ ...message, ts: messageTs })
    expect(await confirm({ messageTs })).toBe('not_confirmed')
  })

  it('refuses a person’s own token, so a message to them is not an ask', async () => {
    respond({ ok: true, messages: [message] }, { ...BOT, bot_id: undefined })
    expect(await confirm()).toBe('not_confirmed')
  })

  it('refuses someone from another Slack workspace, where the same ID can be someone else', async () => {
    respond({ ok: true, messages: [message] }, { ...BOT, team_id: 'T2' })
    expect(await confirm()).toBe('other_workspace')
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
