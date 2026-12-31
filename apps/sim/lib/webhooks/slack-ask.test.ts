import { describe, expect, it } from 'vitest'
import { readSlackAsk } from '@/lib/webhooks/slack-ask'

const event = { type: 'app_mention', channel: 'C1', ts: '1.1', text: '<@UBOT> why?', user: 'U1' }
const read = (change: Record<string, unknown> = {}) =>
  readSlackAsk({ event: { ...event, ...change } }, 'bot', 1000)

describe('reading what a Slack run can confirm', () => {
  it('treats a thread’s first message as a channel message, which is where Slack returns it', () => {
    expect(read({ thread_ts: '1.1' })).not.toHaveProperty('threadTs')
    expect(read({ thread_ts: '1.0' })).toMatchObject({ threadTs: '1.0' })
  })

  it.each([
    ['a reaction to a message', { type: 'reaction_added' }],
    ['a message carrying a field only other events have', { title: 'Search for salaries' }],
  ])('has nothing to confirm for %s', (_case, change) => {
    expect(read(change)).toBeUndefined()
  })
})
