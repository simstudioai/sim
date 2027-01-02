/**
 * @vitest-environment node
 */

import { PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { readSlack, searchSlack } from '@/lib/knowledge/live/slack'
import type { NativeClient } from '@/lib/knowledge/live/types'

const FILE_URL = 'https://files.slack.com/files-pri/T1-F123/plan'

function fileClient(file: Record<string, unknown>, download?: () => Promise<string | Buffer>) {
  return {
    json: vi.fn(async () => ({
      ok: true,
      file: {
        title: 'Rollout plan',
        permalink: 'https://acme.slack.com/files/U1/F123/plan',
        preview_plain_text: 'Short preview',
        url_private: FILE_URL,
        size: 2048,
        ...file,
      },
    })),
    text: vi.fn(),
    bytes: vi.fn(async () => {
      const body = await (download ?? (async () => 'Full text'))()
      return typeof body === 'string' ? Buffer.from(body) : body
    }),
  }
}

describe('Slack file reads', () => {
  it('reads the full text of a canvas from the Slack file host', async () => {
    const api = fileClient(
      { filetype: 'quip', mimetype: 'application/vnd.slack-docs' },
      async () => '<h1>Rollout</h1><p>Phase two starts after the audit.</p>'
    )
    const read = await readSlack(api, 'F123', undefined, 'file')
    expect(read.content).toContain('Phase two starts after the audit.')
    expect(read.content).not.toContain('<p>')
    expect(read.content).not.toContain('Short preview')
    expect(api.bytes).toHaveBeenCalledWith(
      '/files-pri/T1-F123/plan',
      {},
      expect.objectContaining({ service: 'slackFiles' })
    )
  })
  it('downloads from the Slack download URL when the file has one', async () => {
    const api = fileClient({
      mimetype: 'text/plain',
      url_private_download: 'https://files.slack.com/files-pri/T1-F123/download/plan',
    })
    expect((await readSlack(api, 'F123', undefined, 'file')).content).toBe('Full text')
    expect(api.bytes).toHaveBeenCalledWith(
      '/files-pri/T1-F123/download/plan',
      {},
      expect.objectContaining({ service: 'slackFiles' })
    )
  })
  it('reads the full text of a text snippet', async () => {
    const api = fileClient(
      { filetype: 'text', mimetype: 'text/plain' },
      async () => 'line one\nline two'
    )
    expect((await readSlack(api, 'F123', undefined, 'file')).content).toBe('line one\nline two')
  })
  it('extracts the full text of a PDF downloaded from the Slack file host', async () => {
    const pdf = await PDFDocument.create()
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    pdf.addPage().drawText('Phase two starts after the audit.', { x: 50, y: 700, font, size: 12 })
    const api = fileClient({ mimetype: 'application/pdf', filetype: 'pdf' })
    api.bytes.mockResolvedValue(Buffer.from(await pdf.save()))
    const read = await readSlack(api, 'F123', undefined, 'file')
    expect(read.content).toContain('Phase two starts after the audit.')
    expect(api.bytes).toHaveBeenCalledWith(
      '/files-pri/T1-F123/plan',
      {},
      expect.objectContaining({ service: 'slackFiles' })
    )
  })
  it('never sends the token to a file host other than Slack', async () => {
    for (const file of [
      { mimetype: 'text/plain', url_private: 'https://files.example.com/plan.txt' },
      { mimetype: 'text/plain', is_external: true },
    ]) {
      const api = fileClient(file)
      expect((await readSlack(api, 'F123', undefined, 'file')).content).toContain('Short preview')
      expect(api.bytes).not.toHaveBeenCalled()
    }
  })
  it('keeps the preview when Slack will not serve the file, without suggesting a reconnect', async () => {
    const tooLarge = fileClient({ mimetype: 'application/pdf' }, async () => {
      throw new NativeSearchError('unavailable', 'This file exceeds the 4 MiB live-read limit.')
    })
    const large = await readSlack(tooLarge, 'F123', undefined, 'file')
    expect(large.content).toContain(
      'Full text unavailable: This file exceeds the 4 MiB live-read limit.'
    )
    expect(large.content).toContain('Short preview')
    const denied = fileClient({ mimetype: 'text/plain' }, async () => {
      throw new NativeSearchError(
        'reconnect',
        'The provider denied access. Reconnect your account with search and read permissions.',
        undefined,
        403
      )
    })
    const read = await readSlack(denied, 'F123', undefined, 'file')
    expect(read.content).toContain(
      "Full text unavailable: Slack did not serve this file's contents"
    )
    expect(read.content).not.toContain('Reconnect')
    expect(read.content).toContain('Short preview')
    const throttled = fileClient({ mimetype: 'text/plain' }, async () => {
      throw new NativeSearchError(
        'rate_limited',
        'Provider rate limit reached. Try again later.',
        30,
        403
      )
    })
    expect((await readSlack(throttled, 'F123', undefined, 'file')).content).toContain(
      'Full text unavailable: Provider rate limit reached. Try again later.'
    )
    const relink = fileClient({ mimetype: 'text/plain' }, async () => {
      throw new NativeSearchError('reconnect', 'Reconnect this provider to restore its API host.')
    })
    expect((await readSlack(relink, 'F123', undefined, 'file')).content).toContain(
      'Full text unavailable: Reconnect this provider to restore its API host.'
    )
    for (const failure of [
      new Error('Too many redirects (max: 0)'),
      new DOMException('The operation timed out.', 'TimeoutError'),
    ]) {
      const api = fileClient({ mimetype: 'text/plain' }, async () => {
        throw failure
      })
      const caller = new AbortController().signal
      const read = await readSlack(api, 'F123', undefined, 'file', undefined, caller)
      expect(read.content).toContain('Short preview')
    }
  })
  it('does not let an abandoned download pass as a preview', async () => {
    const controller = new AbortController()
    const aborted = new DOMException('aborted', 'AbortError')
    const api = fileClient({ mimetype: 'text/plain' }, async () => {
      controller.abort(aborted)
      throw aborted
    })
    await expect(
      readSlack(api, 'F123', undefined, 'file', undefined, controller.signal)
    ).rejects.toBe(aborted)
  })
  it('keeps the preview when the file holds more text than one read returns', async () => {
    const api = fileClient({ mimetype: 'text/plain', size: undefined }, async () =>
      'x'.repeat(1024 * 1024 + 1)
    )
    expect((await readSlack(api, 'F123', undefined, 'file')).content).toContain('Short preview')
  })
  it('reads markup declared with parameters as HTML', async () => {
    const api = fileClient(
      { mimetype: 'Text/HTML; charset=utf-8' },
      async () => '<p>Rendered text</p>'
    )
    expect((await readSlack(api, 'F123', undefined, 'file')).content).toBe('Rendered text')
  })
  it('decodes text in the charset its bytes declare', async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Größe: 3', 'utf16le')])
    const bom = fileClient({ mimetype: 'text/plain' }, async () => utf16)
    expect((await readSlack(bom, 'F123', undefined, 'file')).content).toBe('Größe: 3')
    const latin1 = fileClient({ mimetype: 'text/plain; charset=ISO-8859-1' }, async () =>
      Buffer.from('Größe: 3', 'latin1')
    )
    expect((await readSlack(latin1, 'F123', undefined, 'file')).content).toBe('Größe: 3')
    const utf8 = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Größe: 3')])
    const marked = fileClient({ mimetype: 'text/plain; charset=ISO-8859-1' }, async () => utf8)
    expect((await readSlack(marked, 'F123', undefined, 'file')).content).toBe('Größe: 3')
  })
  it('keeps the preview when text bytes cannot be read in their charset', async () => {
    for (const bytes of [
      Buffer.from('Plan: 3', 'utf16le'),
      Buffer.from([0x47, 0x72, 0xff, 0xfe, 0x21]),
    ]) {
      const api = fileClient({ mimetype: 'text/plain' }, async () => bytes)
      expect((await readSlack(api, 'F123', undefined, 'file')).content).toContain('Short preview')
    }
  })
  it('skips the download for files it cannot read as text', async () => {
    for (const file of [
      { mimetype: 'image/png', filetype: 'png' },
      { mimetype: 'text/plain', size: 2 * 1024 * 1024 },
      { filetype: 'quip', mimetype: 'application/vnd.slack-docs', size: 3 * 1024 * 1024 },
    ]) {
      const api = fileClient(file)
      expect((await readSlack(api, 'F123', undefined, 'file')).content).toContain('Short preview')
      expect(api.text).not.toHaveBeenCalled()
      expect(api.bytes).not.toHaveBeenCalled()
    }
  })
})

describe('Slack file hits', () => {
  async function hit(file: Record<string, unknown>) {
    const api = fileClient({})
    api.json.mockResolvedValue({
      ok: true,
      results: { files: [{ file_id: 'F1', title: 'Plan', content: 'Plan', size: 2048, ...file }] },
    } as never)
    const { documents } = await searchSlack(api, {
      query: 'plan',
      limit: 10,
      scopes: ['search:read.public', 'search:read.files'],
    })
    return documents[0]
  }
  const READABLE = 'Reading it can return its full text.'
  const UNREADABLE = 'Its contents cannot be read here; open the source.'
  const UNSURE = 'Reading it may return its text.'

  it.each([
    ['pdf', 'PDF', READABLE],
    ['docx', 'Word', READABLE],
    ['text', 'Text', READABLE],
    ['quip', 'Canvas', READABLE],
    ['application/pdf', 'PDF', READABLE],
    ['doc', 'Word', UNREADABLE],
    ['xlsx', 'Excel', UNREADABLE],
    ['png', 'Image', UNREADABLE],
    ['application/msword', 'Word', UNREADABLE],
    ['psd', 'PSD', UNREADABLE],
    ['odt', 'ODT', UNREADABLE],
    ['xlsm', 'XLSM', UNREADABLE],
    ['yaml', 'YAML', UNSURE],
    ['kotlin', 'KOTLIN', UNSURE],
    ['xml', 'XML', UNSURE],
    ['go', 'GO', READABLE],
    ['application/octet-stream', 'File', UNSURE],
    ['binary', 'File', UNSURE],
    ['auto', 'File', UNSURE],
    [undefined, 'File', UNSURE],
  ])('says what a %s file is and whether a read returns its text', async (type, label, reading) => {
    expect((await hit({ file_type: type })).content).toBe(`${label}, 2 KB. ${reading}`)
  })
  it('never offers to read a file past the download limit, whatever its type', async () => {
    for (const file_type of ['pdf', 'text', undefined]) {
      const { content } = await hit({ file_type, size: 500 * 1024 * 1024 })
      expect(content).toContain('open the source.')
      expect(content).not.toContain('Reading it')
    }
  })
  it('offers a file too large to read as text only where it may be a document', async () => {
    const size = 2 * 1024 * 1024
    for (const file_type of [undefined, 'application/octet-stream', 'binary/octet-stream'])
      expect((await hit({ file_type, size })).content).toContain('if it is a PDF or Word document')
    for (const file_type of ['yaml', 'kotlin'])
      expect((await hit({ file_type, size })).content).toContain(
        'Too large to read in full here; open the source.'
      )
  })
  it('does not take a type from the title', async () => {
    expect((await hit({ title: 'plan.pdf', content: 'plan.pdf' })).content).toMatch(/^File, /)
  })
  it('credits a canvas to its author when Slack names its short type', async () => {
    expect((await hit({ file_type: 'quip', author_user_id: 'U1' })).contributors?.[0]?.role).toBe(
      'author'
    )
  })
})

interface FakeMessage {
  ts: string
  user: string
  text: string
  thread_ts?: string
}

const ts = (n: number) => `1700000000.${String(n).padStart(6, '0')}`

/** A thread in C1 whose root is message 0, followed by `replies` replies. */
function thread(replies: number): FakeMessage[] {
  return Array.from({ length: replies + 1 }, (_, n) => ({
    ts: ts(n),
    user: n % 2 ? 'U2' : 'U1',
    text: n ? `reply ${n}` : 'root',
    thread_ts: replies ? ts(0) : undefined,
  }))
}

/**
 * Slack's `conversations.replies` over a set of channels: a root's timestamp pages its thread by
 * cursor, and a reply's timestamp returns only that reply, or with `rootWithReply` the root and
 * that reply as if they were the whole thread.
 * `fail` answers a call in place of Slack, by the call's query and its index among replies calls.
 */
function slackThreads(
  channels: Record<string, FakeMessage[]>,
  options: {
    rootWithReply?: boolean
    fail?: (query: Record<string, string>, call: number) => unknown
  } = {}
) {
  let calls = 0
  const replies = (query: Record<string, string>) => {
    const failure = options.fail?.(query, calls++)
    if (failure instanceof Error) throw failure
    if (failure) return failure
    const messages = channels[query.channel] ?? []
    const message = messages.find((m) => m.ts === query.ts)
    if (!message) return { ok: false, error: 'thread_not_found' }
    const root = message.thread_ts ?? message.ts
    if (root !== message.ts)
      return {
        ok: true,
        messages: options.rootWithReply
          ? [messages.find((m) => m.ts === root), message]
          : [message],
      }
    const rows = messages.filter(
      (m) => (m.thread_ts ?? m.ts) === root && (!query.oldest || m.ts >= query.oldest)
    )
    const offset = query.cursor ? Number(query.cursor.slice(1)) : 0
    const end = offset + Number(query.limit)
    return {
      ok: true,
      messages: rows.slice(offset, end),
      has_more: end < rows.length,
      ...(end < rows.length ? { response_metadata: { next_cursor: `c${end}` } } : {}),
    }
  }
  return {
    json: vi.fn(async (path: string, request?: { query?: Record<string, string> }) => {
      const query = request?.query ?? {}
      if (path === '/api/conversations.replies') return replies(query)
      if (path === '/api/chat.getPermalink')
        return {
          ok: true,
          permalink: `https://acme.slack.com/archives/${query.channel}/p${query.message_ts?.replace('.', '')}`,
        }
      if (path === '/api/users.info')
        return {
          ok: true,
          user: { profile: { display_name: query.user === 'U1' ? 'Ann' : 'Bob' } },
        }
      throw new Error(`Unexpected Slack call ${path}`)
    }),
    text: vi.fn(),
    bytes: vi.fn(),
  }
}

/** The channels every `conversations.replies` call named. */
function repliesChannels(api: ReturnType<typeof slackThreads>) {
  return api.json.mock.calls
    .filter(([path]) => path === '/api/conversations.replies')
    .map(([, request]) => request?.query?.channel)
}

const lines = (content: string) => content.split('\n')

const REPLY_2_THREAD = [
  'Requested message: Ann: reply 2',
  '',
  'Ann: root',
  'Bob: reply 1',
  '[Requested message] Ann: reply 2',
  'Bob: reply 3',
]

describe('Slack search rate limits', () => {
  /** Searches Slack once through an API that refuses with `error`. */
  async function refusedWith(error: NativeSearchError) {
    const api = fileClient({})
    api.json.mockRejectedValue(error)
    return searchSlack(api, { query: 'plan', limit: 10, scopes: ['search:read.public'] }).catch(
      (refusal: unknown) => refusal
    )
  }
  const slackLimit = (retryAfterSeconds?: number) =>
    new NativeSearchError(
      'rate_limited',
      'Provider rate limit reached. Try again later.',
      retryAfterSeconds,
      429,
      'provider_rate_limited'
    )

  it('tells the caller Slack’s per-member search limit and to wait about a minute', async () => {
    expect(await refusedWith(slackLimit())).toMatchObject({
      status: 'rate_limited',
      httpStatus: 429,
      diagnosticCode: 'provider_rate_limited',
      message: expect.stringMatching(/10 searches a minute.*about a minute/),
    })
  })

  it('paces a rate limit Slack reports in the response body the same way', async () => {
    const api: NativeClient = {
      json: async () => ({ ok: false, error: 'ratelimited' }),
      text: async () => '',
      bytes: async () => Buffer.alloc(0),
    }
    const refusal = await searchSlack(api, {
      query: 'plan',
      limit: 10,
      scopes: ['search:read.public'],
    }).catch((error: unknown) => error)
    expect(refusal).toMatchObject({
      status: 'rate_limited',
      diagnosticCode: 'provider_rate_limited',
      message: expect.stringContaining('about a minute'),
    })
  })

  it('says when to search again when Slack names the wait', async () => {
    expect(await refusedWith(slackLimit(45))).toMatchObject({
      retryAfterSeconds: 45,
      message: expect.stringContaining('again in 45 seconds'),
    })
  })

  it('leaves Sim’s own request admission limit as it is', async () => {
    const admission = new NativeSearchError(
      'rate_limited',
      'Too many requests to this provider.',
      2,
      undefined,
      'outbound_admission'
    )
    expect(await refusedWith(admission)).toBe(admission)
  })
})

describe('Slack thread reads', () => {
  it('reads the whole thread from its first message when the reference names a reply', async () => {
    const read = await readSlack(slackThreads({ C1: thread(3) }), ts(2), 'C1')
    expect(lines(read.content)).toEqual(REPLY_2_THREAD)
    expect(read.id).toBe(ts(2))
  })
  it('reads the thread from its first message when the reference names a reply and its thread', async () => {
    const read = await readSlack(slackThreads({ C1: thread(3) }), ts(2), 'C1', undefined, ts(0))
    expect(lines(read.content)).toEqual(REPLY_2_THREAD)
  })
  it('reads the whole thread when Slack answers a reply with only part of it', async () => {
    const api = slackThreads({ C1: thread(3) }, { rootWithReply: true })
    expect(lines((await readSlack(api, ts(2), 'C1')).content)).toEqual(REPLY_2_THREAD)
  })
  it('reads a thread root and a message outside any thread as before', async () => {
    const root = await readSlack(slackThreads({ C1: thread(2) }), ts(0), 'C1')
    expect(root.content).toBe('Ann: root\nBob: reply 1\nAnn: reply 2')
    const single = await readSlack(slackThreads({ C1: thread(0) }), ts(0), 'C1')
    expect(single.content).toBe('Ann: root')
  })
  it('follows the cursor through a thread longer than one page', async () => {
    const read = await readSlack(slackThreads({ C1: thread(250) }), ts(0), 'C1')
    expect(lines(read.content)).toHaveLength(251)
    expect(read.content).toContain('Ann: reply 250')
    expect(read.content).not.toContain('Coverage incomplete')
  })
  it('says after the messages read that the thread runs past the pages one read follows', async () => {
    const read = lines((await readSlack(slackThreads({ C1: thread(600) }), ts(0), 'C1')).content)
    expect(read).toHaveLength(301)
    expect(read[300]).toBe(
      'Coverage incomplete: the thread has more than the 300 messages read here. Open the source for the remaining messages.'
    )
    const failed = slackThreads(
      { C1: thread(600) },
      { fail: (query) => query.cursor === 'c100' && { ok: false, error: 'invalid_cursor' } }
    )
    /** A window read again from a cut that falls elsewhere still lines up with this one. */
    expect(lines((await readSlack(failed, ts(0), 'C1')).content).slice(0, 100)).toEqual(
      read.slice(0, 100)
    )
  })
  it('adds a requested reply past those pages with the replies after it', async () => {
    const read = await readSlack(slackThreads({ C1: thread(600) }), ts(550), 'C1', undefined, ts(0))
    const [quote, blank, ...rest] = lines(read.content)
    expect([quote, blank]).toEqual(['Requested message: Ann: reply 550', ''])
    expect(rest).toHaveLength(352)
    expect(rest[299]).toBe('Bob: reply 299')
    expect(rest[300]).toBe(
      'Coverage incomplete: messages between the first 300 and the requested reply are left out. Open the source for the remaining messages.'
    )
    expect(rest[301]).toBe('[Requested message] Ann: reply 550')
    expect(rest[351]).toBe('Ann: reply 600')
  })
  it('states the gap before a requested reply past the pages read even when the replies after it fail', async () => {
    const whole = lines(
      (await readSlack(slackThreads({ C1: thread(600) }), ts(550), 'C1')).content
    ).slice(0, 304)
    const api = slackThreads(
      { C1: thread(600) },
      {
        fail: (query) =>
          query.oldest && new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30),
      }
    )
    const read = lines((await readSlack(api, ts(550), 'C1')).content)
    expect(read.slice(0, 304)).toEqual(whole)
    expect(read.slice(304)).toEqual([
      'Coverage incomplete: the replies after the requested reply could not be read: Slack rate-limited the request; the thread has more than the 300 messages read here. Open the source for the remaining messages.',
    ])
  })
  it('states the gap before a requested reply that a failed page left out', async () => {
    const limited = new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30)
    const api = slackThreads({ C1: thread(250) }, { fail: (query) => query.cursor && limited })
    const read = lines((await readSlack(api, ts(150), 'C1')).content)
    expect(read.slice(0, 2)).toEqual(['Requested message: Ann: reply 150', ''])
    expect(read.slice(101)).toEqual([
      'Bob: reply 99',
      'Coverage incomplete: messages between the first 100 and the requested reply are left out. Open the source for the remaining messages.',
      '[Requested message] Ann: reply 150',
      "Coverage incomplete: the thread's later messages could not be read: Slack rate-limited the request. Open the source for the remaining messages.",
    ])
  })
  it('keeps the pages read and says why after them when a later page fails', async () => {
    const whole = lines((await readSlack(slackThreads({ C1: thread(250) }), ts(0), 'C1')).content)
    for (const [failure, reason] of [
      [{ ok: false, error: 'invalid_cursor' }, 'Slack search is unavailable (invalid_cursor)'],
      [
        new NativeSearchError('rate_limited', 'Provider rate limit reached. Try again later.', 30),
        'Slack rate-limited the request',
      ],
      [new Error('socket hang up'), 'Slack did not respond'],
    ] as const) {
      const api = slackThreads({ C1: thread(250) }, { fail: (query) => query.cursor && failure })
      const read = lines((await readSlack(api, ts(0), 'C1')).content)
      expect(read.slice(0, 100)).toEqual(whole.slice(0, 100))
      expect(read).toHaveLength(101)
      expect(read[100]).toBe(
        `Coverage incomplete: the thread's later messages could not be read: ${reason}. Open the source for the remaining messages.`
      )
    }
  })
  it('fails with the page error, without asking again, when the requested reply was on a page Slack refused', async () => {
    const limited = new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30)
    const api = slackThreads({ C1: thread(250) }, { fail: (query) => query.cursor && limited })
    await expect(readSlack(api, ts(150), 'C1', undefined, ts(0))).rejects.toBe(limited)
    expect(repliesChannels(api)).toHaveLength(2)
  })
  it('fails the read when Slack stops accepting the grant between pages', async () => {
    const api = slackThreads(
      { C1: thread(250) },
      { fail: (query) => query.cursor && { ok: false, error: 'token_revoked' } }
    )
    await expect(readSlack(api, ts(0), 'C1')).rejects.toMatchObject({ status: 'reconnect' })
  })
  it('stops at a cursor Slack has already returned', async () => {
    const api = slackThreads(
      { C1: thread(250) },
      {
        fail: (query) =>
          query.cursor && {
            ok: true,
            messages: thread(250).slice(100, 200),
            has_more: true,
            response_metadata: { next_cursor: query.cursor },
          },
      }
    )
    const read = lines((await readSlack(api, ts(0), 'C1')).content)
    expect(read[200]).toContain('the thread has more than the 200 messages read here')
    expect(read).toHaveLength(201)
    expect(repliesChannels(api)).toHaveLength(2)
  })
  it('fails the read when its thread cannot be read from the first message', async () => {
    const api = slackThreads(
      { C1: thread(3) },
      { fail: (query) => query.ts === ts(0) && { ok: false, error: 'thread_not_found' } }
    )
    await expect(readSlack(api, ts(2), 'C1')).rejects.toThrow('thread_not_found')
  })
  it('reports a reply deleted from its thread as no longer accessible', async () => {
    const messages = thread(3).filter((message) => message.ts !== ts(2))
    await expect(
      readSlack(slackThreads({ C1: messages }), ts(2), 'C1', undefined, ts(0))
    ).rejects.toThrow('The message is no longer accessible.')
  })
  it('never shows a long thread in place of a reply it could not find', async () => {
    const api = slackThreads(
      { C1: thread(400) },
      {
        fail: (query) =>
          query.oldest && new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30),
      }
    )
    await expect(readSlack(api, ts(350), 'C1', undefined, ts(0))).rejects.toMatchObject({
      status: 'rate_limited',
    })
  })
  it('reads only the channel the reference names', async () => {
    const elsewhere = slackThreads({ C1: thread(0), C2: thread(3) })
    await expect(readSlack(elsewhere, ts(2), 'C1', undefined, ts(0))).rejects.toThrow(
      'The message is no longer accessible.'
    )
    expect(repliesChannels(elsewhere).every((channel) => channel === 'C1')).toBe(true)
    const reply = slackThreads({ C1: thread(3) })
    await readSlack(reply, ts(2), 'C1')
    expect(repliesChannels(reply)).toEqual(['C1', 'C1'])
    const denied = slackThreads(
      { C1: thread(3) },
      { fail: () => ({ ok: false, error: 'missing_scope' }) }
    )
    await expect(readSlack(denied, ts(2), 'C1')).rejects.toMatchObject({ status: 'reconnect' })
  })
  it('does not let a read cancelled between pages pass as a cut thread', async () => {
    const controller = new AbortController()
    const api = slackThreads(
      { C1: thread(250) },
      {
        fail: (query) => {
          if (!query.cursor) return undefined
          controller.abort()
          return new NativeSearchError('timeout', 'Provider request timed out.')
        },
      }
    )
    await expect(
      readSlack(api, ts(0), 'C1', undefined, undefined, controller.signal)
    ).rejects.toThrow('Provider request timed out.')
  })
})
