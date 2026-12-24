import type { FakeProviders, FakeRequest } from '@/lib/mothership/sources/fixtures.test-helpers'

interface Message {
  ts: string
  user: string
  text: string
  thread_ts?: string
}

interface Channel {
  id: string
  name: string
  /** The tokens of those in a private channel; a public one has none. */
  members?: string[]
  isDirect?: boolean
  topic?: string
  /** What is said there, which the crawler must never read. */
  messages: Message[]
}

export const slackTime = (msAgo: number) => `${Math.floor((Date.now() - msAgo) / 1000)}.000100`

/** A Slack workspace that shows each person the channels Slack would, at Slack's own addresses. */
export class FakeSlack {
  channels: Channel[] = []
  /** Answers a call with this instead, or runs first when it answers nothing. */
  refuse?: (request: FakeRequest) => Response | undefined | Promise<Response | undefined>

  constructor(providers: FakeProviders) {
    providers.on(
      'slack.com',
      async (request) => (await this.refuse?.(request)) ?? this.answer(request)
    )
  }

  add(channel: Omit<Channel, 'messages'> & { messages?: Message[] }): Channel {
    const added = { messages: [], ...channel }
    this.channels.push(added)
    return added
  }

  private answer({ url, token }: FakeRequest): unknown {
    if (!url.pathname.endsWith('conversations.list')) return { ok: false, error: 'unknown_method' }
    const visible = this.channels.filter(({ members }) => !members || members.includes(token))
    /** A page at a time, as Slack gives them, the cursor being where the next one starts. */
    const start = Number(url.searchParams.get('cursor') ?? 0)
    const end = start + Number(url.searchParams.get('limit') ?? 100)
    return {
      ok: true,
      ...(end < visible.length && {
        response_metadata: { next_cursor: String(end) },
      }),
      channels: visible.slice(start, end).map(({ id, name, members, isDirect, topic }) => ({
        id,
        name,
        ...(topic && { topic: { value: topic } }),
        is_channel: !members,
        is_private: Boolean(members),
        is_im: isDirect ?? false,
        is_mpim: false,
        is_archived: false,
        updated: 1,
      })),
    }
  }
}
