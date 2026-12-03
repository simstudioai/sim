import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { describe, expect, it, vi } from 'vitest'
import {
  withSearchDiagnostics,
  withSearchProviderDiagnostics,
} from '@/lib/knowledge/search/diagnostics'
import { readGitHub, searchGitHub } from '@/lib/sim-search/live/github'
import { searchCalendar, searchDrive, searchGmail } from '@/lib/sim-search/live/google'
import { defaultLiveSearchPolicy } from '@/lib/sim-search/live/policy-schema'
import { filtersByPerson } from '@/lib/sim-search/live/providers'
import { searchSlack } from '@/lib/sim-search/live/slack'
import type { NativeClient } from '@/lib/sim-search/live/types'

function client() {
  return {
    json: vi.fn<NativeClient['json']>(),
    text: vi.fn<NativeClient['text']>(),
    bytes: vi.fn<NativeClient['bytes']>(),
  }
}
const input = { query: 'launch', limit: 20, scopes: [] }

describe('native search endpoints', () => {
  it('uses escaped Drive fullText and includes shared-drive results without an index', async () => {
    const api = client()
    api.json.mockResolvedValue({
      files: [{ id: 'doc', name: 'Launch', mimeType: 'application/vnd.google-apps.document' }],
      nextPageToken: 'next',
      incompleteSearch: true,
    })
    const result = await searchDrive(api, { ...input, query: "owner's \\ launch" })
    expect(api.json).toHaveBeenCalledWith(
      '/drive/v3/files',
      expect.objectContaining({
        query: expect.objectContaining({
          q: "trashed = false and (fullText contains 'owner\\'s \\\\ launch')",
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        }),
      })
    )
    expect(result).toMatchObject({ nextCursor: 'next', partial: true, documents: [{ id: 'doc' }] })
  })
  it('marks a meeting shared across calendars as one item, primary calendar first', async () => {
    const api = client()
    const shared = (calendar: string, dateTime: string) => ({
      id: 'meeting',
      iCalUID: 'meeting@google.com',
      summary: 'Pilot planning',
      htmlLink: `https://calendar.google.com/${calendar}`,
      start: { dateTime },
    })
    api.json
      .mockResolvedValueOnce({
        items: [{ id: 'teammate@example.com' }, { id: 'member@example.com', primary: true }],
      })
      .mockResolvedValueOnce({ items: [shared('me', '2026-09-24T09:00:00-07:00')] })
      .mockResolvedValueOnce({ items: [shared('emir', '2026-09-24T12:00:00-04:00')] })
    const result = await searchCalendar(api, input)
    expect(result.documents.map((item) => item.container)).toEqual([
      'member@example.com',
      'teammate@example.com',
    ])
    expect(new Set(result.documents.map((item) => item.dedupeKey)).size).toBe(1)
    expect(api.json.mock.calls[1][0]).toContain('member%40example.com')
  })
  it('interleaves GitHub kinds before batches so one kind cannot crowd out another', async () => {
    const api = client()
    const repositories = Array.from({ length: 100 }, (_, index) => ({
      full_name: `simstudioai/repository-with-a-long-name-${index}`,
    }))
    api.json.mockImplementation(async (path) => {
      if (path === '/user/repos') return repositories
      return path === '/search/code'
        ? { items: [{ path: 'src/a.ts', repository: { full_name: 'org/repo' } }], total_count: 1 }
        : { items: [{ number: 1, title: 'Issue' }], total_count: 1 }
    })
    const result = await searchGitHub(api, input)
    const count = (path: string) => api.json.mock.calls.filter(([called]) => called === path).length
    expect(count('/search/code')).toBeGreaterThan(count('/search/issues') / 2)
    expect(result.documents.slice(0, 2).map(({ kind }) => kind)).toEqual(['issues', 'code'])
  })
  it("explains GitHub's search text limit instead of sending an oversized query", async () => {
    const api = client()
    await expect(
      searchGitHub(api, {
        ...input,
        native: { provider: 'github', query: `repo:org/repo ${'word '.repeat(60)}`, kind: 'code' },
      })
    ).rejects.toThrow('limited to 256 characters')
    expect(api.json).not.toHaveBeenCalled()
  })
  it('keeps GitHub qualifiers outside the grouped text of a dated search', async () => {
    const api = client()
    api.json.mockImplementation(async (path) =>
      path === '/user/repos' ? [{ full_name: 'org/repo' }] : { items: [], total_count: 0 }
    )
    await searchGitHub(api, {
      ...input,
      filters: { startDate: '2026-09-20T00:00:00Z', endDate: '2026-09-24T00:00:00Z' },
    })
    const searches = api.json.mock.calls.filter(([path]) => path.startsWith('/search/'))
    expect(searches.map(([path]) => path)).toEqual(['/search/issues', '/search/issues'])
    expect(searches.map(([, options]) => options?.query?.q)).toEqual([
      '(launch) repo:org/repo is:issue updated:2026-09-20T00:00:00.000Z..2026-09-24T00:00:00.000Z',
      '(launch) repo:org/repo is:pull-request updated:2026-09-20T00:00:00.000Z..2026-09-24T00:00:00.000Z',
    ])
  })
  it('refuses a person filter beside a native involves: that GitHub would OR into a wider search', async () => {
    const api = client()
    await expect(
      searchGitHub(api, {
        ...input,
        involving: 'me',
        native: { provider: 'github', query: 'repo:org/repo involves:octocat', kind: 'issues' },
      })
    ).rejects.toThrow('ORs repeated involves:')
    expect(api.json.mock.calls.some(([path]) => path.startsWith('/search/'))).toBe(false)
  })
  it('keeps a Gmail person group intact when the address holds Gmail operator characters', async () => {
    const api = client()
    api.json.mockResolvedValue({ messages: [] })
    await searchGmail(api, { ...input, query: '', involving: 'a}{b|c@example.com' })
    const address = '"a}{b|c@example.com"'
    expect(api.json.mock.calls[0]?.[1]?.query?.q).toBe(
      `{from:${address} to:${address} cc:${address}}`
    )
  })
  it('skips Slack for a person found by email unless the account can look members up by email', () => {
    expect(filtersByPerson('slack', 'me', [])).toBe(true)
    expect(filtersByPerson('slack', 'jane@example.com', [])).toBe(false)
    expect(filtersByPerson('slack', 'jane@example.com', ['users:read.email'])).toBe(true)
  })
  it('keeps only calendar events a person organizes or attends without declining', async () => {
    const api = client()
    const event = (id: string, extra: Record<string, unknown>) => ({
      id,
      summary: id,
      start: { dateTime: '2026-09-24T09:00:00Z' },
      ...extra,
    })
    const me = 'member@example.com'
    api.json.mockImplementation(async (path) => {
      if (path.endsWith('/calendarList')) return { items: [{ id: me, primary: true }] }
      if (path.endsWith('/calendars/primary')) return { id: me }
      return {
        items: [
          event('organized', { organizer: { email: me } }),
          event('attended', { attendees: [{ email: me, responseStatus: 'accepted' }] }),
          event('declined', { attendees: [{ email: me, responseStatus: 'declined' }] }),
          // A shared calendar's own copy marks its owner, not the caller, as self.
          event('shared', { organizer: { self: true, email: 'jane@example.com' } }),
        ],
      }
    })
    const result = await searchCalendar(api, { ...input, query: '', involving: 'me' })
    expect(result.documents.map(({ id }) => id)).toEqual(['organized', 'attended'])
  })
  it('bounds GitHub commit search dates to one author-date range', async () => {
    const api = client()
    api.json.mockResolvedValue({ items: [], total_count: 0 })
    await searchGitHub(api, {
      ...input,
      native: { provider: 'github', query: 'repo:org/repo author:octocat', kind: 'commits' },
      filters: { startDate: '2026-09-20T00:00:00Z', endDate: '2026-09-24T00:00:00Z' },
    })
    expect(api.json.mock.calls[0][1]?.query?.q).toBe(
      'repo:org/repo author:octocat author-date:2026-09-20T00:00:00.000Z..2026-09-24T00:00:00.000Z'
    )
  })
  it.each(['main', '../abc1234', 'abc12'])('rejects the GitHub commit reference %s', async (id) => {
    const api = client()
    await expect(readGitHub(api, id, 'org/repo', 'commits')).rejects.toThrow(
      'Invalid GitHub commit reference'
    )
    expect(api.json).not.toHaveBeenCalled()
  })
  it('calls Slack RTS with only channel types granted by the user token', async () => {
    const api = client()
    api.json.mockResolvedValue({
      ok: true,
      results: {
        messages: [
          {
            message_ts: '123.456',
            channel_id: 'C1',
            channel_name: 'team',
            content: 'Launch',
            permalink: 'https://team.slack.com/archives/C1/p123456',
          },
        ],
      },
      response_metadata: { next_cursor: 'next' },
    })
    const result = await searchSlack(api, {
      ...input,
      limit: 50,
      scopes: ['search:read.public', 'search:read.im'],
      native: {
        provider: 'slack',
        query: 'launch',
        termClauses: ['launch OR release'],
        keywordOnly: true,
      },
    })
    expect(api.json).toHaveBeenCalledWith('/api/assistant.search.context', {
      body: {
        query: 'launch',
        channel_types: ['public_channel', 'im'],
        include_archived_channels: true,
        content_types: ['messages', 'channels'],
        include_context_messages: true,
        limit: 20,
        term_clauses: ['launch OR release'],
        disable_semantic_search: true,
      },
    })
    expect(result.nextCursor).toBe('next')
  })
  it('scopes ordinary GitHub code and issue searches to affiliated repositories and separates PRs', async () => {
    const api = client()
    api.json.mockImplementation(async (path) =>
      path === '/user/repos' ? [{ full_name: 'my-org/repo' }] : { items: [], total_count: 0 }
    )
    await searchGitHub(api, input)
    const searches = api.json.mock.calls.filter(([path]) => path.startsWith('/search/'))
    expect(searches).toHaveLength(3)
    expect(searches.every(([, options]) => options?.query?.q?.includes('repo:my-org/repo'))).toBe(
      true
    )
    expect(
      searches.filter(([path]) => path === '/search/issues').map(([, options]) => options?.query?.q)
    ).toEqual(['launch repo:my-org/repo is:issue', 'launch repo:my-org/repo is:pull-request'])
    expect(searches.some(([path]) => path === '/search/code')).toBe(true)
  })
  it('never falls back to public GitHub when the connection has no repositories', async () => {
    const api = client()
    api.json.mockResolvedValue([])
    expect((await searchGitHub(api, input)).documents).toEqual([])
    expect(api.json).toHaveBeenCalledTimes(1)
  })
  it('never replaces missing Slack RTS consent with a bot or indexed lookup', async () => {
    const api = client()
    await expect(searchSlack(api, input)).rejects.toMatchObject({ status: 'reconnect' })
    expect(api.json).not.toHaveBeenCalled()
  })
})

describe('Slack file hits', () => {
  const fileHits = async (files: Record<string, unknown>[]) => {
    const api = client()
    api.json.mockResolvedValue({ ok: true, results: { files } })
    const { documents } = await searchSlack(api, {
      ...input,
      scopes: ['search:read.public', 'search:read.files'],
    })
    return documents.map(({ content }) => content)
  }
  const hit = (fields: Record<string, unknown>) => ({
    file_id: 'F1',
    title: 'Q3 plan',
    content: 'Q3 plan',
    permalink: 'https://team.slack.com/files/U1/F1',
    ...fields,
  })

  it('says what each file is and whether a read can return its text, instead of echoing its title', async () => {
    expect(
      await fileHits([
        hit({ file_type: 'application/pdf', size: 245760 }),
        hit({ file_type: 'application/vnd.slack-docs' }),
        hit({ file_type: 'text/csv; charset=utf-8' }),
        hit({ file_type: 'image/png' }),
        hit({ file_type: 'application/vnd.slack-list' }),
      ])
    ).toEqual([
      'PDF, 240 KB. Reading it can return its full text.',
      'Canvas. Reading it can return its full text.',
      'CSV. Reading it can return its full text.',
      'Image. Its contents cannot be read here; open the source.',
      'List. Its contents cannot be read here; open the source.',
    ])
  })

  it('keeps text Slack returns beyond the title and describes a file of unknown type plainly', async () => {
    expect(
      await fileHits([
        hit({ file_type: 'application/pdf', content: 'Revenue grew 12% in Q3' }),
        hit({ content: '' }),
        hit({ file_type: 'application/x-unknown', title: 'Plan v2.1 final', content: '' }),
      ])
    ).toEqual([
      'PDF. Reading it can return its full text.\nRevenue grew 12% in Q3',
      'File. Its contents cannot be read here; open the source.',
      'File. Its contents cannot be read here; open the source.',
    ])
  })

  it('offers no full text for a file above the read limit or an empty one', async () => {
    expect(
      await fileHits([
        hit({ file_type: 'application/pdf', size: 5 * 1024 * 1024 }),
        hit({ file_type: 'text/plain', size: 0 }),
      ])
    ).toEqual([
      'PDF, 5 MB. Too large to read in full here; open the source.',
      'Text, 0 Bytes. The file is empty.',
    ])
  })
})

describe('Slack RTS pages', () => {
  const scopes = ['search:read.public']
  const slackPage = (first: number, count: number, nextCursor?: string) => ({
    ok: true,
    results: {
      messages: Array.from({ length: count }, (_, index) => ({
        message_ts: `${first + index}.000100`,
        channel_id: 'C1',
        channel_name: 'team',
        content: 'Launch',
        permalink: `https://team.slack.com/archives/C1/p${first + index}000100`,
      })),
    },
    response_metadata: { next_cursor: nextCursor ?? '' },
  })
  const sentBodies = (api: ReturnType<typeof client>) =>
    api.json.mock.calls.map(([, options]) => options?.body as Record<string, unknown>)

  it('follows the cursor until a native Slack query fills its limit', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(slackPage(1, 20, 'page-2'))
      .mockResolvedValueOnce(slackPage(21, 20, 'page-3'))
    const result = await searchSlack(api, {
      ...input,
      limit: 30,
      scopes,
      native: { provider: 'slack', query: 'launch' },
    })
    expect(sentBodies(api).map(({ cursor, limit }) => ({ cursor, limit }))).toEqual([
      { cursor: undefined, limit: 20 },
      { cursor: 'page-2', limit: 10 },
    ])
    expect(result.documents).toHaveLength(40)
    expect(result.nextCursor).toBe('page-3')
    expect(result.partial).toBeUndefined()
  })

  it('pages a plain query scoped to the Slack source', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(slackPage(1, 20, 'page-2'))
      .mockResolvedValueOnce(slackPage(21, 5))
    const result = await searchSlack(api, {
      ...input,
      limit: 50,
      scopes,
      filters: { source: 'slack' },
    })
    expect(api.json).toHaveBeenCalledTimes(2)
    expect(result.documents).toHaveLength(25)
    expect(result.nextCursor).toBeUndefined()
  })

  it('reads one page for a search across every source, whatever its limit', async () => {
    const api = client()
    api.json.mockResolvedValue(slackPage(1, 20, 'page-2'))
    const result = await searchSlack(api, { ...input, limit: 30, scopes })
    expect(api.json).toHaveBeenCalledTimes(1)
    expect(result.nextCursor).toBe('page-2')
  })

  it('stops when Slack reports no further page', async () => {
    const api = client()
    api.json.mockResolvedValue(slackPage(1, 12))
    await searchSlack(api, {
      ...input,
      limit: 50,
      scopes,
      native: { provider: 'slack', query: 'launch' },
    })
    expect(api.json).toHaveBeenCalledTimes(1)
  })

  it('reads at most three pages', async () => {
    const api = client()
    api.json.mockImplementation(async (_path, options) => {
      const cursor = (options?.body as { cursor?: string }).cursor
      const index = cursor ? Number(cursor) : 0
      return slackPage(index * 20 + 1, 1, String(index + 1))
    })
    const result = await searchSlack(api, {
      ...input,
      limit: 100,
      scopes,
      native: { provider: 'slack', query: 'launch' },
    })
    expect(api.json).toHaveBeenCalledTimes(3)
    expect(result.nextCursor).toBe('3')
  })

  it('stops once matched files fill the limit alongside messages', async () => {
    const api = client()
    const withFiles = slackPage(1, 20, 'page-2')
    api.json.mockResolvedValue({
      ...withFiles,
      results: {
        ...withFiles.results,
        files: Array.from({ length: 10 }, (_, index) => ({
          file_id: `F${index}`,
          title: 'Launch plan',
          permalink: `https://team.slack.com/files/F${index}`,
        })),
      },
    })
    const result = await searchSlack(api, {
      ...input,
      limit: 30,
      scopes: [...scopes, 'search:read.files'],
      native: { provider: 'slack', query: 'launch' },
    })
    expect(api.json).toHaveBeenCalledTimes(1)
    expect(result.documents).toHaveLength(30)
  })

  it('keeps earlier pages and the unread cursor when a later page fails', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(slackPage(1, 20, 'page-2'))
      .mockResolvedValueOnce({ ok: false, error: 'ratelimited' })
    const result = await searchSlack(api, {
      ...input,
      limit: 50,
      scopes,
      native: { provider: 'slack', query: 'launch' },
    })
    expect(result.documents).toHaveLength(20)
    expect(result.nextCursor).toBe('page-2')
    expect(result.partial).toBe(true)
    expect(result.message).toContain('nextCursor')
  })

  it('keeps earlier pages when a later page fails outside the Slack API', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(slackPage(1, 20, 'page-2'))
      .mockRejectedValueOnce(new Error('socket hang up'))
    const result = await searchSlack(api, {
      ...input,
      limit: 50,
      scopes,
      native: { provider: 'slack', query: 'launch' },
    })
    expect(result.documents).toHaveLength(20)
    expect(result.nextCursor).toBe('page-2')
    expect(result.partial).toBe(true)
  })

  it('stops paging once the caller cancels the search', async () => {
    const api = client()
    const cancelled = new AbortController()
    api.json.mockResolvedValueOnce(slackPage(1, 20, 'page-2')).mockImplementationOnce(async () => {
      cancelled.abort()
      throw new Error('aborted')
    })
    await expect(
      searchSlack(api, {
        ...input,
        limit: 50,
        scopes,
        signal: cancelled.signal,
        native: { provider: 'slack', query: 'launch' },
      })
    ).rejects.toThrow('aborted')
  })

  it('keeps paging past short pages that still carry a cursor', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(slackPage(1, 10, 'page-2'))
      .mockResolvedValueOnce(slackPage(11, 10, 'page-3'))
      .mockResolvedValueOnce(slackPage(21, 10))
    const result = await searchSlack(api, {
      ...input,
      limit: 30,
      scopes,
      native: { provider: 'slack', query: 'launch' },
    })
    expect(api.json).toHaveBeenCalledTimes(3)
    expect(result.documents).toHaveLength(30)
  })

  it('still fails when the first page fails', async () => {
    const api = client()
    api.json.mockResolvedValue({ ok: false, error: 'ratelimited' })
    await expect(
      searchSlack(api, {
        ...input,
        limit: 50,
        scopes,
        native: { provider: 'slack', query: 'launch' },
      })
    ).rejects.toMatchObject({ status: 'rate_limited' })
  })
})

describe('Slack channels', () => {
  const scopes = ['search:read.public', 'search:read.private']
  const channel = (id: string, name: string, archived = false) => ({
    name,
    is_archived: archived,
    permalink: `https://team.slack.com/archives/${id}`,
  })
  const rts = (channels: unknown[], messages: unknown[] = []) => ({
    ok: true,
    results: { messages, channels },
  })

  it('names the channels a query matches that the source settings let it search', async () => {
    const api = client()
    api.json.mockResolvedValue(
      rts([
        channel('C1', 'announcements'),
        channel('G2', 'announce-leads'),
        channel('C3', 'announce-old', true),
      ])
    )
    const result = await searchSlack(api, {
      ...input,
      scopes,
      policy: { ...defaultLiveSearchPolicy('slack'), excluded: ['G2'], includeArchived: false },
      native: { provider: 'slack', query: 'announcements' },
    })
    expect(result.message).toContain('Channels matching the query: #announcements (in:<#C1>).')
    expect(result.message).not.toContain('announce-leads')
    expect(result.message).not.toContain('announce-old')
  })

  it('says a filtered channel exists when none of its messages match', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce(rts([channel('C9', 'launch-team'), channel('C8', 'launch-team-ops')]))
    const result = await searchSlack(api, {
      ...input,
      query: '',
      scopes,
      filters: { startDate: '2026-10-30T00:00:00Z' },
      native: { provider: 'slack', query: '', modifiers: 'in:#Launch-Team' },
    })
    expect(result.documents).toEqual([])
    expect(result.message).toContain(
      '#launch-team (in:<#C9>) exists; none of its messages matched this query and date window.'
    )
  })

  it('says no channel has the filtered name and names the similar ones', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce(rts([channel('C7', 'company-announcements')]))
    const result = await searchSlack(api, {
      ...input,
      query: '',
      scopes,
      filters: { startDate: '2026-10-30T00:00:00Z' },
      native: { provider: 'slack', query: '', modifiers: 'in:#announcements' },
    })
    expect(result.message).toContain('No channel named #announcements can be searched here.')
    expect(result.message).toContain(
      'Channels with similar names: #company-announcements (in:<#C7>).'
    )
  })

  it('does not call a channel missing while the lookup has more channels to return', async () => {
    const api = client()
    api.json.mockResolvedValueOnce(rts([])).mockResolvedValueOnce({
      ...rts([channel('C7', 'company-announcements')]),
      response_metadata: { next_cursor: 'more' },
    })
    const result = await searchSlack(api, {
      ...input,
      query: '',
      scopes,
      filters: { startDate: '2026-10-30T00:00:00Z' },
      native: { provider: 'slack', query: '', modifiers: 'in:#announcements' },
    })
    expect(api.json.mock.calls[1]?.[1]?.body).toMatchObject({ limit: 20 })
    expect(result.message).not.toContain('No channel named')
    expect(result.message).toContain('Channels with similar names: #company-announcements')
  })

  it('says nothing about the filtered channel while Slack has another page of results', async () => {
    const api = client()
    api.json.mockResolvedValueOnce({ ...rts([]), response_metadata: { next_cursor: 'page-2' } })
    const result = await searchSlack(api, {
      ...input,
      query: '',
      scopes,
      filters: { startDate: '2026-10-30T00:00:00Z' },
      native: { provider: 'slack', query: '', modifiers: 'in:#announcements' },
    })
    expect(result.message).not.toContain('#announcements')
  })

  it('looks up no channel when the query is already scoped to a channel ID', async () => {
    const api = client()
    api.json.mockResolvedValue(rts([]))
    const result = await searchSlack(api, {
      ...input,
      scopes,
      native: { provider: 'slack', query: 'launch in:<#C1>', modifiers: 'in:#announcements' },
    })
    expect(api.json).toHaveBeenCalledTimes(1)
    expect(result.message).not.toContain('#announcements')
  })

  it.each([
    ['in:#launch-team.', 'launch-team'],
    ['in:#équipe_ventes,', 'équipe_ventes'],
    ['in:#हिंदी-टीम', 'हिंदी-टीम'],
  ])('looks up the whole channel name in %s', async (modifiers, name) => {
    const api = client()
    api.json.mockResolvedValue(rts([]))
    await searchSlack(api, {
      ...input,
      query: '',
      scopes,
      filters: { startDate: '2026-10-30T00:00:00Z' },
      native: { provider: 'slack', query: '', modifiers },
    })
    expect(api.json.mock.calls[1]?.[1]?.body).toMatchObject({
      query: name,
      content_types: ['channels'],
    })
  })

  it('counts what each channel lookup concluded on the Slack provider summary', async () => {
    const api = client()
    const filtered = (modifiers: string) =>
      searchSlack(api, {
        ...input,
        query: '',
        scopes,
        filters: { startDate: '2026-10-30T00:00:00Z' },
        native: { provider: 'slack', query: '', modifiers },
      })
    api.json
      .mockResolvedValueOnce(rts([channel('C1', 'launch-team'), channel('C2', 'launch-ops')]))
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce(rts([channel('C1', 'launch-team')]))
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce({ ...rts([]), response_metadata: { next_cursor: 'more' } })
      .mockResolvedValueOnce(rts([]))
      .mockRejectedValueOnce(new Error('lookup failed'))
    await withSearchDiagnostics({ surface: 'mcp' }, () =>
      withSearchProviderDiagnostics({ provider: 'slack', accountIndex: 0 }, async () => {
        await searchSlack(api, { ...input, scopes, native: { provider: 'slack', query: 'launch' } })
        await filtered('in:#launch-team')
        await filtered('in:#launch-tem')
        await filtered('in:#launch')
        await filtered('in:#launch-crew')
      })
    )
    const summary = getMockLogger('KnowledgeSearchDiagnostics').info.mock.calls.find(
      ([message]) => message === 'Live search provider completed'
    )?.[1]
    expect(summary?.signals).toEqual({
      'slack.channels_listed': 2,
      'slack.channel_filter_exists': 1,
      'slack.channel_filter_missing': 1,
      'slack.channel_filter_unresolved': 1,
      'slack.channel_lookup_failed': 1,
    })
  })

  it('keeps the empty search when the channel lookup fails', async () => {
    const api = client()
    api.json
      .mockResolvedValueOnce(rts([]))
      .mockResolvedValueOnce({ ok: false, error: 'ratelimited' })
    const result = await searchSlack(api, {
      ...input,
      query: '',
      scopes,
      filters: { startDate: '2026-10-30T00:00:00Z' },
      native: { provider: 'slack', query: '', modifiers: 'in:#announcements' },
    })
    expect(result.documents).toEqual([])
    expect(result.message).not.toContain('#announcements')
  })
})

describe('who a source vouches for, for expert search', () => {
  const contributors = (documents: { contributors?: readonly unknown[] }[]) =>
    documents.map((document) => document.contributors ?? [])

  it('names a GitHub commit author without identifying an account, since the git email links it', async () => {
    const api = client()
    api.json.mockResolvedValue({
      total_count: 1,
      items: [
        {
          sha: 'abc1234def',
          html_url: 'https://github.com/org/repo/commit/abc1234def',
          repository: { full_name: 'org/repo' },
          author: { login: 'octocat' },
          commit: { message: 'Launch', author: { name: 'Octo Cat', date: '2026-09-20T00:00:00Z' } },
        },
      ],
    })
    const { documents } = await searchGitHub(api, {
      ...input,
      native: { provider: 'github', query: 'repo:org/repo launch', kind: 'commits' },
    })
    expect(contributors(documents)).toEqual([[{ role: 'author', name: 'octocat' }]])
  })

  it('names the sender of mail the account sent or whose domain passed DMARC at Gmail, and no one else', async () => {
    const api = client()
    const message = (
      id: string,
      headers: { name: string; value: string }[],
      labelIds = ['INBOX']
    ) => ({
      id,
      labelIds,
      payload: { headers: [{ name: 'Subject', value: 'ISO 27001 audit' }, ...headers] },
    })
    api.json
      .mockResolvedValueOnce({
        messages: [{ id: 'sent' }, { id: 'aligned' }, { id: 'forged' }, { id: 'plain' }],
      })
      .mockResolvedValueOnce(
        message('sent', [{ name: 'From', value: 'Ada Lead <ada@example.com>' }], ['SENT'])
      )
      .mockResolvedValueOnce(
        message('aligned', [
          { name: 'From', value: 'Grace <grace@example.com>' },
          {
            name: 'Authentication-Results',
            value:
              'mx.google.com; dkim=pass header.i=@example.com; dmarc=pass (p=REJECT) header.from=example.com',
          },
        ])
      )
      .mockResolvedValueOnce(
        message('forged', [
          { name: 'From', value: 'Grace <grace@example.com>' },
          {
            name: 'Authentication-Results',
            value:
              'mx.google.com; spf=pass smtp.mailfrom=dmarc=pass@evil.test; dmarc=fail header.from=example.com',
          },
          {
            name: 'Authentication-Results',
            value: 'mx.google.com; dmarc=pass header.from=example.com',
          },
        ])
      )
      .mockResolvedValueOnce(message('plain', [{ name: 'From', value: 'grace@example.com' }]))
    const { documents } = await searchGmail(api, { ...input, contributors: true })
    expect(contributors(documents)).toEqual([
      [{ role: 'author', name: 'Ada Lead', email: 'ada@example.com' }],
      [{ role: 'author', name: 'Grace', email: 'grace@example.com' }],
      [],
      [],
    ])
    expect(api.json.mock.calls[1][1]?.query?.metadataHeaders).toContain('Authentication-Results')
  })

  it('trusts DMARC only from a server identified exactly as mx.google.com, not one whose name starts with it', async () => {
    const api = client()
    const message = (id: string, server: string) => ({
      id,
      labelIds: ['INBOX'],
      payload: {
        headers: [
          { name: 'Subject', value: 'ISO 27001 audit' },
          { name: 'From', value: 'Grace <grace@example.com>' },
          {
            name: 'Authentication-Results',
            value: `${server}; dmarc=pass header.from=example.com`,
          },
        ],
      },
    })
    api.json
      .mockResolvedValueOnce({ messages: [{ id: 'gmail' }, { id: 'lookalike' }] })
      .mockResolvedValueOnce(message('gmail', 'mx.google.com'))
      .mockResolvedValueOnce(message('lookalike', 'mx.google.com.evil.test'))
    const { documents } = await searchGmail(api, { ...input, contributors: true })
    expect(contributors(documents)).toEqual([
      [{ role: 'author', name: 'Grace', email: 'grace@example.com' }],
      [],
    ])
  })

  it('names an event organizer only when its own account created the event, whatever calendar the copy is on', async () => {
    const api = client()
    const event = (id: string, organizer: Record<string, unknown>, creator: string) => ({
      id,
      summary: 'ISO 27001 audit',
      start: { dateTime: '2026-11-02T10:00:00Z' },
      organizer,
      creator: { email: creator },
    })
    api.json
      .mockResolvedValueOnce({ items: [{ id: 'member@example.com', primary: true }] })
      .mockResolvedValueOnce({
        items: [
          event('own', { email: 'member@example.com', self: true }, 'member@example.com'),
          event('shared', { email: 'boss@example.com', self: true }, 'member@example.com'),
          event(
            'created',
            { email: 'Grace@example.com', displayName: 'Grace' },
            'grace@example.com'
          ),
          event('imported', { email: 'grace@example.com' }, 'member@example.com'),
        ],
      })
    const { documents } = await searchCalendar(api, input)
    expect(contributors(documents)).toEqual([
      [{ role: 'organizer', email: 'member@example.com' }],
      [],
      [{ role: 'organizer', name: 'Grace', email: 'grace@example.com' }],
      [],
    ])
  })

  it('counts a Drive upload or a posted Slack file as shared, a Google Sheet or canvas as written, and a folder as nothing', async () => {
    const drive = client()
    const owner = [{ displayName: 'Ada', emailAddress: 'ada@example.com' }]
    drive.json.mockResolvedValue({
      files: [
        {
          id: 'doc',
          name: 'Audit plan',
          mimeType: 'application/vnd.google-apps.spreadsheet',
          owners: owner,
          lastModifyingUser: owner[0],
        },
        {
          id: 'msa',
          name: 'MSA.pdf',
          mimeType: 'application/pdf',
          owners: owner,
          lastModifyingUser: owner[0],
        },
        { id: 'dir', name: 'Audit', mimeType: 'application/vnd.google-apps.folder', owners: owner },
        {
          id: 'notes',
          name: 'Audit sync - 2026/11/02 09:00 PST - Notes by Gemini',
          mimeType: 'application/vnd.google-apps.document',
          owners: owner,
        },
        {
          id: 'transcript',
          name: 'Audit sync (2026-11-02 09:00 GMT-8) - Transcript',
          mimeType: 'application/vnd.google-apps.document',
          owners: owner,
        },
        {
          id: 'interview',
          name: 'Interview Transcript',
          mimeType: 'application/vnd.google-apps.document',
          owners: owner,
        },
        {
          id: 'drawing',
          name: 'Audit flow',
          mimeType: 'application/vnd.google-apps.drawing',
          owners: owner,
        },
      ],
    })
    const driveRoles = (await searchDrive(drive, input)).documents.map((document) =>
      (document.contributors ?? []).map((contributor) => contributor.role)
    )
    expect(driveRoles).toEqual([
      ['owner', 'editor'],
      ['sharer', 'sharer'],
      [],
      ['sharer'],
      ['sharer'],
      ['owner'],
      ['owner'],
    ])
    const slack = client()
    slack.json.mockResolvedValue({
      ok: true,
      results: {
        files: [
          {
            file_id: 'F1',
            title: 'Audit',
            file_type: 'application/vnd.slack-docs',
            author_user_id: 'U1',
          },
          { file_id: 'F2', title: 'Audit', file_type: 'image/png', author_user_id: 'U1' },
        ],
      },
    })
    const { documents } = await searchSlack(slack, {
      ...input,
      scopes: ['search:read.public', 'search:read.files'],
    })
    expect(documents.map((document) => document.contributors?.[0]?.role)).toEqual([
      'author',
      'sharer',
    ])
  })
})
