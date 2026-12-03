/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest'
import {
  type ActivityBound,
  activityEntryKey,
  mergeActivityPage,
} from '@/lib/sim-search/live/activity-page'
import { atlassianActivity } from '@/lib/sim-search/live/atlassian'
import { githubActivity } from '@/lib/sim-search/live/github'
import { gitLabActivity, gitLabMemberActivity } from '@/lib/sim-search/live/gitlab-activity'
import { calendarActivity, driveActivity, gmailActivity } from '@/lib/sim-search/live/google'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import { linearActivity } from '@/lib/sim-search/live/linear'
import { slackActivity } from '@/lib/sim-search/live/slack'
import type { NativeActivityInput, NativeClient } from '@/lib/sim-search/live/types'

const WINDOW: NativeActivityInput = {
  start: '2026-11-01T00:00:00.000Z',
  end: '2026-11-08T00:00:00.000Z',
  windowEnd: '2026-11-08T00:00:00.000Z',
  limit: 20,
  scopes: ['search:read.public'],
}

/** Answers the paths a test names; any other request fails the test. */
function client(answer: (path: string, options?: { query?: Record<string, unknown> }) => unknown) {
  return {
    json: vi.fn(async (path: string, options?: { query?: Record<string, unknown> }) => {
      const value = answer(path, options)
      if (value === undefined) throw new Error(`Unexpected request: ${path}`)
      return value
    }),
    text: vi.fn(),
    bytes: vi.fn(),
  } satisfies NativeClient
}

describe('Slack activity', () => {
  const message = (ts: string, channel: string, extra: Record<string, unknown> = {}) => ({
    message_ts: ts,
    thread_ts: ts,
    channel_id: channel,
    channel_name: channel === 'C1' ? 'eng' : '',
    permalink: `https://acme.slack.com/archives/${channel}/p${ts}`,
    content: ts,
    ...extra,
  })
  const slack = (pages: Record<string, unknown>[]) =>
    client((path, options) => {
      if (path !== '/api/assistant.search.context') return undefined
      const cursor = (options as { body?: { cursor?: string } } | undefined)?.body?.cursor
      return pages[cursor ? Number(cursor) : 0]
    })

  it('names a reply, leaves out file hits, and follows the cursor to fill the page', async () => {
    const api = slack([
      {
        ok: true,
        results: {
          messages: [
            message('1762300000.000200', 'C1', { thread_ts: '1762290000.000100' }),
            message('1762200000.000100', 'C1'),
          ],
          files: [{ file_id: 'F1', title: 'notes', date_updated: 1762400000 }],
        },
        response_metadata: { next_cursor: '1' },
      },
      { ok: true, results: { messages: [message('1762100000.000100', 'C1')] } },
    ])
    const [stream] = (await slackActivity(api, WINDOW)).streams
    expect(stream?.events.map((event) => [event.document.id, event.action])).toEqual([
      ['1762300000.000200', 'replied'],
      ['1762200000.000100', 'sent'],
      ['1762100000.000100', 'sent'],
    ])
    expect(stream?.more).toBe(false)
  })

  it('keeps the pages it read when a later page is rate-limited, resuming below them', async () => {
    const api = slack([
      {
        ok: true,
        results: { messages: [message('1762200000.000100', 'C1')] },
        response_metadata: { next_cursor: '1' },
      },
      { ok: false, error: 'ratelimited' },
    ])
    const page = await slackActivity(api, WINDOW)
    expect(page.streams[0]).toMatchObject({
      more: true,
      scannedTo: new Date(1762200000000).toISOString(),
    })
    expect(page).toMatchObject({ partial: true, message: expect.stringContaining('rate-limited') })
  })

  it('includes a message posted at the exact instant a continuation resumes at', async () => {
    const posted = '1762200000.000000'
    const api = client((path, options) => {
      if (path !== '/api/assistant.search.context') return undefined
      const before = (options as { body?: { before?: number } } | undefined)?.body?.before
      return {
        ok: true,
        results: {
          messages: before !== undefined && Number(posted) < before ? [message(posted, 'C1')] : [],
        },
      }
    })
    const page = await slackActivity(api, { ...WINDOW, end: new Date(1762200000000).toISOString() })
    expect(page.streams[0]?.events.map((event) => event.document.id)).toEqual([posted])
  })

  it('names who a direct message was with', async () => {
    const api = client((path) => {
      if (path === '/api/assistant.search.context')
        return { ok: true, results: { messages: [message('1762200000.000100', 'D1')] } }
      if (path === '/api/auth.test') return { ok: true, user_id: 'UME' }
      if (path === '/api/conversations.members') return { ok: true, members: ['UME', 'U2'] }
      if (path === '/api/users.info')
        return { ok: true, user: { profile: { real_name: 'Ann Lee' } } }
      return undefined
    })
    const [event] = (await slackActivity(api, WINDOW)).streams[0]?.events ?? []
    expect(event).toMatchObject({
      document: { title: 'DM · Ann Lee' },
      collaborators: ['Ann Lee'],
    })
  })
  it('names no one in a direct message when Slack will not say who the member is', async () => {
    const api = client((path, options) => {
      if (path === '/api/assistant.search.context')
        return { ok: true, results: { messages: [message('1762200000.000100', 'D1')] } }
      if (path === '/api/auth.test') throw new NativeSearchError('unavailable', 'missing_scope')
      if (path === '/api/conversations.members') return { ok: true, members: ['UME', 'U2'] }
      if (path === '/api/users.info')
        return {
          ok: true,
          user: {
            profile: { real_name: options?.query?.user === 'UME' ? 'Me Myself' : 'Ann Lee' },
          },
        }
      return undefined
    })
    const [event] = (await slackActivity(api, WINDOW)).streams[0]?.events ?? []
    expect(event?.collaborators).not.toContain('Me Myself')
  })
})

describe('Gmail activity', () => {
  it('names mail answering another a reply and lists its recipients', async () => {
    const message = (id: string, headers: Record<string, string>, internalDate: number) => ({
      id,
      internalDate: String(internalDate),
      snippet: 'Hi',
      payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
    })
    const api = client((path) => {
      if (path === '/gmail/v1/users/me/messages') return { messages: [{ id: 'a' }, { id: 'b' }] }
      if (path === '/gmail/v1/users/me/messages/a')
        return message(
          'a',
          {
            Subject: 'Re: plan',
            To: 'Ann Lee <ann@example.com>, "Park, Bo" <bo@example.com>',
            Cc: 'cy@example.com',
            'In-Reply-To': '<x@example.com>',
          },
          1762300000000
        )
      if (path === '/gmail/v1/users/me/messages/b')
        return message('b', { Subject: 'Plan', To: 'ann@example.com' }, 1762200000000)
      return undefined
    })
    const [stream] = (await gmailActivity(api, WINDOW)).streams
    expect(
      stream?.events.map((event) => [event.document.id, event.action, event.collaborators])
    ).toEqual([
      ['a', 'replied', ['Ann Lee', 'Park, Bo', 'cy@example.com']],
      ['b', 'sent', ['ann@example.com']],
    ])
  })
})

describe('Gmail activity bounds', () => {
  it('includes mail sent at the exact instant a continuation resumes at', async () => {
    const sent = 1762200000000
    const api = client((path, options) => {
      if (path === '/gmail/v1/users/me/messages') {
        const before = Number(/before:(\d+)/.exec(String(options?.query?.q))?.[1])
        return { messages: sent / 1000 < before ? [{ id: 'edge' }] : [] }
      }
      if (path === '/gmail/v1/users/me/messages/edge')
        return {
          id: 'edge',
          internalDate: String(sent),
          payload: { headers: [{ name: 'Subject', value: 'Edge' }] },
        }
      return undefined
    })
    const [stream] = (await gmailActivity(api, { ...WINDOW, end: new Date(sent).toISOString() }))
      .streams
    expect(stream?.events.map((event) => event.document.id)).toEqual(['edge'])
  })
})

describe('Calendar activity', () => {
  it('counts only meetings the member organized or accepted with someone else, newest first', async () => {
    const self = (responseStatus: string) => ({ email: 'me@x.com', self: true, responseStatus })
    const other = { email: 'ann@x.com', displayName: 'Ann' }
    const event = (id: string, day: number, extra: Record<string, unknown>) => ({
      id,
      summary: id,
      start: { dateTime: `2026-11-0${day}T15:00:00Z` },
      end: { dateTime: `2026-11-0${day}T16:00:00Z` },
      ...extra,
    })
    const api = client((path) =>
      path === '/calendar/v3/calendars/primary/events'
        ? {
            items: [
              event('accepted', 2, { attendees: [self('accepted'), other] }),
              event('declined', 3, { attendees: [self('declined'), other] }),
              event('unanswered', 3, { attendees: [self('needsAction'), other] }),
              event('alone', 4, { organizer: { self: true }, attendees: [self('accepted')] }),
              event('room', 4, {
                organizer: { self: true },
                attendees: [self('accepted'), { email: 'room@x.com', resource: true }],
              }),
              event('focus', 4, {
                eventType: 'focusTime',
                organizer: { self: true },
                attendees: [self('accepted'), other],
              }),
              event('organized', 5, { organizer: { self: true }, attendees: [other] }),
            ],
          }
        : undefined
    )
    const [stream] = (await calendarActivity(api, WINDOW)).streams
    expect(stream?.events.map((entry) => [entry.document.id, entry.collaborators])).toEqual([
      ['organized', ['Ann']],
      ['accepted', ['Ann']],
    ])
    expect(stream?.events.every((entry) => entry.action === 'attended')).toBe(true)
  })
})

describe('Calendar activity paging', () => {
  it('returns only the newest meetings a page needs and resumes below them', async () => {
    const meeting = (id: string, day: number) => ({
      id,
      summary: id,
      start: { dateTime: `2026-11-0${day}T15:00:00Z` },
      end: { dateTime: `2026-11-0${day}T16:00:00Z` },
      organizer: { self: true },
      attendees: [{ email: 'ann@x.com' }],
    })
    const api = client((path) =>
      path === '/calendar/v3/calendars/primary/events'
        ? { items: [meeting('first', 2), meeting('second', 4), meeting('third', 6)] }
        : undefined
    )
    const [stream] = (await calendarActivity(api, { ...WINDOW, limit: 2 })).streams
    expect(stream?.events.map((event) => event.document.id)).toEqual(['third', 'second'])
    expect(stream).toMatchObject({ more: true, scannedTo: '2026-11-04T15:00:00.000Z' })
  })

  it('reads past meetings at the bound an earlier page may have returned', async () => {
    const meeting = (id: string, day: number) => ({
      id,
      summary: id,
      start: { dateTime: `2026-11-0${day}T15:00:00Z` },
      end: { dateTime: `2026-11-0${day}T16:00:00Z` },
      organizer: { self: true },
      attendees: [{ email: 'ann@x.com' }],
    })
    const api = client((path) =>
      path === '/calendar/v3/calendars/primary/events'
        ? { items: [meeting('older', 2), meeting('tied-a', 6), meeting('tied-b', 6)] }
        : undefined
    )
    const [stream] = (
      await calendarActivity(api, { ...WINDOW, end: '2026-11-06T15:00:00.000Z', limit: 2 })
    ).streams
    expect(stream?.events.map((event) => event.document.id)).toEqual(
      expect.arrayContaining(['tied-a', 'tied-b', 'older'])
    )
  })
})

describe('Calendar activity budget', () => {
  it('resumes a busy older week on the next page instead of calling it too full', async () => {
    const window = { ...WINDOW, start: '2026-10-25T00:00:00.000Z' }
    const api = client((path, options) => {
      if (path !== '/calendar/v3/calendars/primary/events') return undefined
      const timeMin = String(options?.query?.timeMin)
      /** The newest week holds one meeting; the older week pages on past the budget. */
      if (timeMin === '2026-11-01T00:00:01.000Z')
        return {
          items: [
            {
              id: 'recent',
              summary: 'recent',
              start: { dateTime: '2026-11-05T15:00:00Z' },
              organizer: { self: true },
              attendees: [{ email: 'ann@x.com' }],
            },
          ],
        }
      return { items: [], nextPageToken: 'more' }
    })
    const page = await calendarActivity(api, window)
    expect(page.partial).toBeUndefined()
    expect(page.streams[0]).toMatchObject({ more: true, scannedTo: '2026-11-01T00:00:01.000Z' })
  })
})

describe('Atlassian activity', () => {
  const site = { id: 'cloud', url: 'https://acme.atlassian.net' }

  it('places a page at the member’s own edit, leaving out pages they did not edit in the window', async () => {
    const page = (id: string, when: string, by: string, number: number) => ({
      content: { id, type: 'page', title: id, version: { when, number, by: { accountId: by } } },
    })
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/confluence/cloud/wiki/rest/api/user/current') return { accountId: 'me' }
      if (path === '/ex/confluence/cloud/wiki/api/v2/pages/shared/versions')
        return {
          results: [
            { number: 4, authorId: 'ann', createdAt: '2026-11-07T10:00:00.000Z' },
            { number: 3, authorId: 'me', createdAt: '2026-11-05T09:00:00.000Z' },
          ],
        }
      if (path === '/ex/confluence/cloud/wiki/api/v2/pages/old/versions')
        return {
          results: [
            { number: 2, authorId: 'ann', createdAt: '2026-11-06T10:00:00.000Z' },
            { number: 1, authorId: 'me', createdAt: '2026-10-01T09:00:00.000Z' },
          ],
        }
      if (path !== '/ex/confluence/cloud/wiki/rest/api/search') return undefined
      return String(options?.query?.cql).startsWith('type = comment')
        ? {
            results: [
              {
                content: {
                  id: 'c1',
                  type: 'comment',
                  container: { id: '42', type: 'page', title: 'Runbook' },
                  history: { createdDate: '2026-11-04T10:00:00.000Z' },
                  _links: { webui: '/spaces/ENG/pages/42?focusedCommentId=c1' },
                },
                excerpt: 'Agreed',
              },
            ],
            _links: {},
          }
        : {
            results: [
              page('shared', '2026-11-07T10:00:00.000Z', 'ann', 4),
              page('old', '2026-11-06T10:00:00.000Z', 'ann', 2),
              page('mine', '2026-11-03T10:00:00.000Z', 'me', 1),
            ],
            _links: {},
          }
    })
    const [pages, comments] = (await atlassianActivity(api, 'confluence', WINDOW)).streams
    expect(pages?.events.map((event) => [event.document.id, event.action, event.at])).toEqual([
      ['shared', 'edited', '2026-11-05T09:00:00.000Z'],
      ['mine', 'created', '2026-11-03T10:00:00.000Z'],
    ])
    expect(comments?.events).toEqual([
      expect.objectContaining({
        action: 'commented',
        document: expect.objectContaining({ id: '42', dedupeKey: 'comment:c1' }),
      }),
    ])
  })

  it('places a page at its latest edit in the whole window, so a later page never repeats it', async () => {
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/confluence/cloud/wiki/rest/api/user/current') return { accountId: 'me' }
      if (path === '/ex/confluence/cloud/wiki/api/v2/pages/twice/versions')
        return {
          results: [
            { number: 3, authorId: 'ann', createdAt: '2026-11-07T10:00:00.000Z' },
            { number: 2, authorId: 'me', createdAt: '2026-11-06T10:00:00.000Z' },
            { number: 1, authorId: 'me', createdAt: '2026-11-04T10:00:00.000Z' },
          ],
        }
      if (path !== '/ex/confluence/cloud/wiki/rest/api/search') return undefined
      return String(options?.query?.cql).startsWith('type = comment')
        ? {
            results: [
              {
                content: {
                  id: 'early',
                  type: 'comment',
                  container: { id: '42', type: 'page', title: 'Runbook' },
                  history: { createdDate: '2026-10-31T20:00:00.000Z' },
                },
              },
            ],
            _links: {},
          }
        : {
            results: [
              {
                content: {
                  id: 'twice',
                  type: 'page',
                  title: 'twice',
                  version: {
                    when: '2026-11-07T10:00:00.000Z',
                    number: 3,
                    by: { accountId: 'ann' },
                  },
                },
              },
            ],
            _links: {},
          }
    })
    const [pages, comments] = (
      await atlassianActivity(api, 'confluence', { ...WINDOW, end: '2026-11-05T00:00:00.000Z' })
    ).streams
    expect(pages?.events).toEqual([])
    expect(comments?.events).toEqual([])
  })

  it('continues comments past one read from the oldest comment it read', async () => {
    const comment = (id: string, created: string) => ({
      content: {
        id,
        type: 'comment',
        container: { id: '42', type: 'page', title: 'Runbook' },
        history: { createdDate: created },
      },
    })
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/confluence/cloud/wiki/rest/api/user/current') return { accountId: 'me' }
      if (path !== '/ex/confluence/cloud/wiki/rest/api/search') return undefined
      if (!String(options?.query?.cql).startsWith('type = comment'))
        return { results: [], _links: {} }
      const cursor = options?.query?.cursor
      return cursor
        ? {
            results: [comment('c2', '2026-11-05T10:00:00.000Z')],
            _links: { next: '/wiki/rest/api/search?cursor=3' },
          }
        : {
            results: [comment('c1', '2026-11-06T10:00:00.000Z')],
            _links: { next: '/wiki/rest/api/search?cursor=2' },
          }
    })
    const page = await atlassianActivity(api, 'confluence', WINDOW)
    expect(page.streams[1]).toMatchObject({ more: true, scannedTo: '2026-11-05T10:00:00.000Z' })
    expect(page.partial).toBeUndefined()
  })

  it('reads past comments newer than a continuation’s bound, which the time-zone margin returns', async () => {
    const comment = (id: string, created: string) => ({
      content: {
        id,
        type: 'comment',
        container: { id: '42', type: 'page', title: 'Runbook' },
        history: { createdDate: created },
      },
    })
    const pages = [
      comment('newer-1', '2026-11-05T10:00:00.000Z'),
      comment('newer-2', '2026-11-05T08:00:00.000Z'),
      comment('inside', '2026-11-04T10:00:00.000Z'),
    ]
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/confluence/cloud/wiki/rest/api/user/current') return { accountId: 'me' }
      if (path !== '/ex/confluence/cloud/wiki/rest/api/search') return undefined
      if (!String(options?.query?.cql).startsWith('type = comment'))
        return { results: [], _links: {} }
      const index = Number(options?.query?.cursor ?? 0)
      return {
        results: [pages[index]],
        _links:
          index + 1 < pages.length ? { next: `/wiki/rest/api/search?cursor=${index + 1}` } : {},
      }
    })
    const page = await atlassianActivity(api, 'confluence', {
      ...WINDOW,
      end: '2026-11-05T00:00:00.000Z',
    })
    expect(page.streams[1]?.events.map((event) => event.document.dedupeKey)).toEqual([
      'comment:inside',
    ])
    expect(page.streams[1]?.more).toBe(false)
  })

  it('says it could not read Confluence pages when Confluence names no account', async () => {
    const api = client((path) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/confluence/cloud/wiki/rest/api/user/current') return {}
      if (path === '/ex/confluence/cloud/wiki/rest/api/search') return { results: [], _links: {} }
      return undefined
    })
    const page = await atlassianActivity(api, 'confluence', WINDOW)
    expect(page).toMatchObject({
      partial: true,
      message: expect.stringContaining('Confluence did not return your account'),
    })
  })

  it('reports partial coverage when a page history is longer than one read', async () => {
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/confluence/cloud/wiki/rest/api/user/current') return { accountId: 'me' }
      if (path === '/ex/confluence/cloud/wiki/api/v2/pages/long/versions')
        return {
          results: [{ number: 90, authorId: 'ann', createdAt: '2026-11-07T10:00:00.000Z' }],
          _links: { next: '/wiki/api/v2/pages/long/versions?cursor=x' },
        }
      if (path !== '/ex/confluence/cloud/wiki/rest/api/search') return undefined
      return String(options?.query?.cql).startsWith('type = comment')
        ? { results: [], _links: {} }
        : {
            results: [
              {
                content: {
                  id: 'long',
                  type: 'page',
                  title: 'long',
                  version: {
                    when: '2026-11-07T10:00:00.000Z',
                    number: 90,
                    by: { accountId: 'ann' },
                  },
                },
              },
            ],
            _links: {},
          }
    })
    const page = await atlassianActivity(api, 'confluence', WINDOW)
    expect(page).toMatchObject({ partial: true })
  })

  it('reads every assignment in the window whatever page size the caller asks for', async () => {
    const assigned = ['ENG-1', 'ENG-2', 'ENG-3'].map((key, index) => ({
      key,
      fields: { summary: key, updated: '2026-11-07T09:00:00.000Z' },
      changelog: {
        histories: [
          {
            created: `2026-11-0${index + 2}T08:00:00.000Z`,
            items: [{ field: 'assignee', to: 'me' }],
          },
        ],
      },
    }))
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/jira/cloud/rest/api/3/myself') return { accountId: 'me' }
      if (path !== '/ex/jira/cloud/rest/api/3/search/jql') return undefined
      const body = (options as { body?: { jql?: string; maxResults?: number } } | undefined)?.body
      if (!body?.jql?.includes('assignee CHANGED TO "me"')) return { issues: [] }
      return { issues: assigned.slice(0, body.maxResults) }
    })
    const page = await atlassianActivity(api, 'jira', { ...WINDOW, limit: 2 })
    expect(
      page.streams.flatMap((stream) => stream.events.map((event) => event.document.id))
    ).toEqual(['ENG-3', 'ENG-2', 'ENG-1'])
  })

  it('reports a Jira issue at the moment it was assigned to the member, from its history', async () => {
    const api = client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/jira/cloud/rest/api/3/myself') return { accountId: 'me' }
      if (path !== '/ex/jira/cloud/rest/api/3/search/jql') return undefined
      const jql = String((options as { body?: { jql?: string } } | undefined)?.body?.jql)
      if (!jql.includes('assignee CHANGED TO "me"')) return { issues: [] }
      return {
        issues: [
          {
            key: 'ENG-2',
            fields: { summary: 'Fix login', updated: '2026-11-07T09:00:00.000Z' },
            changelog: {
              histories: [
                {
                  created: '2026-11-03T08:00:00.000Z',
                  items: [{ field: 'assignee', to: 'me' }],
                },
                { created: '2026-11-07T09:00:00.000Z', items: [{ field: 'status', to: '3' }] },
              ],
            },
          },
          {
            key: 'ENG-3',
            fields: { summary: 'No history', updated: '2026-11-06T09:00:00.000Z' },
            changelog: { histories: [] },
          },
        ],
      }
    })
    const page = await atlassianActivity(api, 'jira', WINDOW)
    expect(page.streams.flatMap((stream) => stream.events)).toEqual([
      expect.objectContaining({
        action: 'assigned',
        at: '2026-11-03T08:00:00.000Z',
        document: expect.objectContaining({ id: 'ENG-2' }),
      }),
    ])
    expect(page).toMatchObject({ partial: true })
  })
})

describe('Jira activity', () => {
  const site = { id: 'cloud', url: 'https://acme.atlassian.net' }
  const created = (key: string, at: string) => ({
    key,
    fields: { summary: key, created: at, creator: { accountId: 'me' } },
  })
  /**
   * Jira's search as its JQL reference documents it: the history operators (WAS, CHANGED) take
   * no functions such as currentUser(), and a query that uses one is a 400.
   */
  function jira(answer: (jql: string, cursor?: string) => unknown) {
    return client((path, options) => {
      if (path === '/oauth/token/accessible-resources') return [site]
      if (path === '/ex/jira/cloud/rest/api/3/myself') return { accountId: 'me' }
      if (path !== '/ex/jira/cloud/rest/api/3/search/jql') return undefined
      const body = (options as { body?: { jql?: string; nextPageToken?: string } } | undefined)
        ?.body
      const jql = String(body?.jql)
      if (/\b(?:CHANGED|WAS)\b[^()]*\b\w+\(\)/i.test(jql))
        throw new NativeSearchError(
          'unavailable',
          'The provider rejected this query (400).',
          undefined,
          400
        )
      return answer(jql, body?.nextPageToken)
    })
  }

  it('names the member by account in the assignment history query, as JQL requires', async () => {
    const api = jira((jql) =>
      jql.includes('assignee CHANGED TO "me"')
        ? {
            issues: [
              {
                key: 'ENG-2',
                fields: { summary: 'Fix login' },
                changelog: {
                  histories: [
                    {
                      created: '2026-11-03T08:00:00.000Z',
                      items: [{ field: 'assignee', to: 'me' }],
                    },
                  ],
                },
              },
            ],
          }
        : { issues: [created('ENG-1', '2026-11-02T08:00:00.000Z')] }
    )
    const page = await atlassianActivity(api, 'jira', WINDOW)
    expect(
      page.streams.flatMap((stream) =>
        stream.events.map((event) => [event.action, event.document.id])
      )
    ).toEqual([
      ['created', 'ENG-1'],
      ['assigned', 'ENG-2'],
    ])
    expect(page.partial).toBeUndefined()
  })

  it('keeps the issues the member created when the assignment listing is refused', async () => {
    const api = jira((jql) => {
      if (jql.includes('CHANGED'))
        throw new NativeSearchError(
          'unavailable',
          'The provider rejected this query (400).',
          undefined,
          400
        )
      return { issues: [created('ENG-1', '2026-11-02T08:00:00.000Z')] }
    })
    const page = await atlassianActivity(api, 'jira', WINDOW)
    expect(
      page.streams.flatMap((stream) => stream.events.map((event) => event.document.id))
    ).toEqual(['ENG-1'])
    expect(page).toMatchObject({
      partial: true,
      message: expect.stringContaining('issues assigned to you'),
    })
  })

  it('fails the account when a listing times out, so both listings are read again', async () => {
    const api = jira((jql) => {
      if (jql.includes('CHANGED'))
        throw new NativeSearchError('timeout', 'Provider search timed out.')
      return { issues: [created('ENG-1', '2026-11-02T08:00:00.000Z')] }
    })
    await expect(atlassianActivity(api, 'jira', WINDOW)).rejects.toThrow('timed out')
  })

  it('reads past a page of issues created in the minute after the bound', async () => {
    const after = Array.from({ length: WINDOW.limit }, (_, index) =>
      created(`BULK-${index}`, '2026-11-08T00:00:30.000Z')
    )
    const api = jira((jql, cursor) => {
      if (jql.includes('CHANGED')) return { issues: [] }
      return cursor
        ? { issues: [created('ENG-1', '2026-11-07T08:00:00.000Z')] }
        : { issues: after, nextPageToken: 'page-2' }
    })
    const page = await atlassianActivity(api, 'jira', {
      ...WINDOW,
      end: '2026-11-07T23:59:59.999Z',
    })
    const [createdStream] = page.streams
    expect(createdStream?.events.map((event) => event.document.id)).toContain('ENG-1')
    expect(createdStream?.scannedTo).toBe('2026-11-07T08:00:00.000Z')
  })
})

describe('GitHub activity', () => {
  it('reports what the member opened, committed and is involved in, each at its own moment', async () => {
    const api = client((path, options) => {
      if (path === '/user') return { login: 'octo' }
      if (path === '/user/orgs') return [{ login: 'acme' }]
      if (path === '/user/repos')
        return [{ owner: { login: 'friend', type: 'User' } }, { owner: { login: 'acme' } }]
      const q = String(options?.query?.q)
      /** As GitHub answers some connections: an unscoped search, or an issue search naming no type, is a 422. */
      if (!/ user:octo org:acme user:friend /.test(` ${q} `))
        throw new NativeSearchError('unavailable', 'The provider rejected this query (422).')
      if (path === '/search/issues' && !/ is:(issue|pull-request)( |$)/.test(q))
        throw new NativeSearchError('unavailable', 'The provider rejected this query (422).')
      if (path === '/search/commits')
        return {
          total_count: 1,
          items: [
            {
              sha: 'abc',
              html_url: 'https://github.com/acme/app/commit/abc',
              repository: { full_name: 'acme/app' },
              commit: { message: 'Fix login', author: { date: '2026-11-04T10:00:00Z' } },
            },
          ],
        }
      if (path !== '/search/issues') return undefined
      const issue = (number: number, extra: Record<string, unknown>) => ({
        number,
        title: `Issue ${number}`,
        html_url: `https://github.com/acme/app/pull/${number}`,
        repository_url: 'https://api.github.com/repos/acme/app',
        ...extra,
      })
      if (!q.includes('is:pull-request')) return { total_count: 0, items: [] }
      return q.startsWith('author:octo')
        ? { total_count: 1, items: [issue(7, { created_at: '2026-11-05T10:00:00Z' })] }
        : { total_count: 3, items: [issue(9, { updated_at: '2026-11-06T10:00:00Z' })] }
    })
    const page = await githubActivity(api, WINDOW)
    expect(
      page.streams.flatMap((stream) => stream.events.map((event) => [event.action, event.at]))
    ).toEqual([
      ['created', '2026-11-05T10:00:00.000Z'],
      ['committed', '2026-11-04T10:00:00.000Z'],
      ['involved', '2026-11-06T10:00:00.000Z'],
    ])
    expect(page.streams.map((stream) => stream.more)).toEqual([false, false, false, false, true])
    expect(page.partial).toBeUndefined()
  })

  it('reports a pull request the member opened in the window once, as created', async () => {
    const opened = {
      number: 7,
      title: 'Retry uploads',
      html_url: 'https://github.com/acme/app/pull/7',
      repository_url: 'https://api.github.com/repos/acme/app',
      user: { login: 'Octo' },
      created_at: '2026-11-05T10:00:00Z',
      updated_at: '2026-11-06T10:00:00Z',
    }
    const api = client((path, options) => {
      if (path === '/user') return { login: 'octo' }
      if (path === '/user/orgs') return [{ login: 'acme' }]
      if (path === '/user/repos') return []
      if (path === '/search/commits') return { total_count: 0, items: [] }
      if (path !== '/search/issues') return undefined
      const q = String(options?.query?.q)
      return q.includes('is:pull-request')
        ? { total_count: 1, items: [opened] }
        : { total_count: 0, items: [] }
    })
    const page = await githubActivity(api, WINDOW)
    expect(
      page.streams.flatMap((stream) => stream.events.map((event) => [event.action, event.at]))
    ).toEqual([['created', '2026-11-05T10:00:00.000Z']])
  })

  it('reports a partial listing when the owners it scopes to were capped', async () => {
    const api = client((path) => {
      if (path === '/user') return { login: 'octo' }
      if (path === '/user/orgs')
        return Array.from({ length: 100 }, (_, index) => ({ login: `org-${index}` }))
      if (path === '/user/repos') return []
      return { total_count: 0, items: [] }
    })
    const page = await githubActivity(api, WINDOW)
    expect(page).toMatchObject({
      partial: true,
      message: expect.stringContaining('Only some of the organizations'),
    })
  })
})

describe('Linear activity', () => {
  it('reports issues the member created at creation and those assigned to them as involved', async () => {
    const issue = (id: string, createdAt: string, updatedAt: string) => ({
      id,
      identifier: 'ENG-1',
      title: 'Fix login',
      url: 'https://linear.app/acme/issue/ENG-1',
      createdAt,
      updatedAt,
    })
    const api = client((path, options) => {
      if (path !== '/graphql') return undefined
      const filter = JSON.stringify(
        (options as { body?: { variables?: unknown } })?.body?.variables
      )
      return {
        data: {
          issues: {
            nodes: filter.includes('creator')
              ? [
                  issue(
                    '11111111-1111-1111-1111-111111111111',
                    '2026-11-03T10:00:00Z',
                    '2026-11-07T10:00:00Z'
                  ),
                ]
              : [
                  issue(
                    '22222222-2222-2222-2222-222222222222',
                    '2026-10-01T10:00:00Z',
                    '2026-11-06T10:00:00Z'
                  ),
                ],
            pageInfo: { hasNextPage: false },
          },
        },
      }
    })
    const page = await linearActivity(api, WINDOW)
    expect(
      page.streams.flatMap((stream) => stream.events.map((event) => [event.action, event.at]))
    ).toEqual([
      ['created', '2026-11-03T10:00:00.000Z'],
      ['involved', '2026-11-06T10:00:00.000Z'],
    ])
  })
})

describe('Drive activity', () => {
  it('lists files at the member’s own latest edit, stopping at the first edit before the window', async () => {
    const file = (id: string, edited: string | undefined, created: string, me = true) => ({
      id,
      name: id,
      modifiedTime: '2026-11-07T00:00:00Z',
      createdTime: created,
      ...(edited ? { modifiedByMeTime: edited } : {}),
      owners: [{ me, displayName: me ? 'Me' : 'Ann' }],
    })
    let reads = 0
    const api = client((path) => {
      if (path !== '/drive/v3/files') return undefined
      reads++
      return {
        files: [
          file('later', '2026-11-09T00:00:00Z', '2026-09-01T00:00:00Z'),
          file('new', '2026-11-05T10:00:00Z', '2026-11-05T10:00:00Z'),
          file('shared', '2026-11-03T10:00:00Z', '2026-09-01T00:00:00Z', false),
          file('old', '2026-10-20T10:00:00Z', '2026-09-01T00:00:00Z'),
        ],
        nextPageToken: 'more',
      }
    })
    const page = await driveActivity(api, WINDOW)
    expect(
      page.streams[0]?.events.map((event) => [event.document.id, event.action, event.collaborators])
    ).toEqual([
      ['new', 'created', []],
      ['shared', 'edited', ['Ann']],
    ])
    expect(reads).toBe(1)
    expect(page.partial).toBeUndefined()
  })
})

describe('Drive activity paging', () => {
  const file = (id: string, edited: string) => ({
    id,
    name: id,
    createdTime: '2026-09-01T00:00:00Z',
    modifiedByMeTime: edited,
    owners: [{ me: true }],
  })

  it('skips pages of edits made after the window instead of counting them toward the read', async () => {
    const pages = [
      ...Array.from({ length: 4 }, (_, index) => ({
        files: [file(`after-${index}`, '2026-11-20T00:00:00Z')],
        nextPageToken: String(index + 1),
      })),
      { files: [file('inside', '2026-11-04T00:00:00Z'), file('before', '2026-10-01T00:00:00Z')] },
    ]
    const api = client((path, options) =>
      path === '/drive/v3/files' ? pages[Number(options?.query?.pageToken ?? 0)] : undefined
    )
    const page = await driveActivity(api, WINDOW)
    expect(page.streams[0]?.events.map((event) => event.document.id)).toEqual(['inside'])
    expect(page.partial).toBeUndefined()
  })
  it('reads a few pages of in-window edits a call, then continues from the oldest edit it read', async () => {
    let reads = 0
    const api = client((path) => {
      if (path !== '/drive/v3/files') return undefined
      reads++
      return {
        files: [file(`edit-${reads}`, `2026-11-0${8 - reads}T00:00:00.000Z`)],
        nextPageToken: String(reads),
      }
    })
    const page = await driveActivity(api, WINDOW)
    expect(reads).toBe(3)
    expect(page.streams[0]).toMatchObject({ more: true, scannedTo: '2026-11-05T00:00:00.000Z' })
    expect(page.partial).toBeUndefined()
  })
  it('reaches the window past more than a thousand later edits', async () => {
    const edits = [
      ...Array.from({ length: 1500 }, (_, index) =>
        file(
          `after-${index}`,
          new Date(Date.parse('2026-11-30T00:00:00Z') - index * 60_000).toISOString()
        )
      ),
      file('inside', '2026-11-04T00:00:00Z'),
      file('before', '2026-10-01T00:00:00Z'),
    ]
    const api = client((path, options) => {
      if (path !== '/drive/v3/files') return undefined
      const offset = Number(options?.query?.pageToken ?? 0)
      const size = Number(options?.query?.pageSize)
      const next = offset + size
      return {
        files: edits.slice(offset, next),
        ...(next < edits.length ? { nextPageToken: String(next) } : {}),
      }
    })
    const page = await driveActivity(api, WINDOW)
    expect(page.streams[0]?.events.map((event) => event.document.id)).toEqual(['inside'])
    expect(page.partial).toBeUndefined()
  })
})

describe('Linear activity format', () => {
  it('fails the account on a response without issues rather than reporting no activity', async () => {
    const api = client((path) => (path === '/graphql' ? { data: { issues: {} } } : undefined))
    await expect(linearActivity(api, WINDOW)).rejects.toThrow('unsupported result format')
  })
})

describe('GitLab activity', () => {
  const event = (id: number, at: string, project: number, fields: Record<string, unknown>) => ({
    id,
    project_id: project,
    created_at: at,
    ...fields,
  })
  /** Answers the member's events a page at a time and each project's lookup. */
  const gitlab = (pages: Record<string, unknown>[][], projects: number[] = [42]) =>
    client((path, options) => {
      if (path === '/api/v4/user') return { id: 7 }
      if (path === '/api/v4/users/7/events') return pages[Number(options?.query?.page) - 1] ?? []
      const project = /^\/api\/v4\/projects\/(\d+)$/.exec(path)?.[1]
      if (project && projects.includes(Number(project)))
        return { web_url: `https://git.example.com/team/p${project}` }
      return undefined
    })

  it('reports what the member opened, commented on, approved and pushed, leaving out internal notes and diff comment text', async () => {
    const api = gitlab([
      [
        event(5, '2026-11-07T10:00:00Z', 42, {
          action_name: 'opened',
          target_type: 'MergeRequest',
          target_iid: 3,
          target_title: 'Retry uploads',
        }),
        event(4, '2026-11-06T10:00:00Z', 42, {
          action_name: 'commented on',
          target_type: 'DiffNote',
          target_title: 'Retry uploads',
          note: { body: 'Rename this file', noteable_type: 'MergeRequest', noteable_iid: 3 },
        }),
        event(3, '2026-11-05T10:00:00Z', 42, {
          action_name: 'commented on',
          target_type: 'Note',
          note: { body: 'Secret', noteable_type: 'Issue', noteable_iid: 9, internal: true },
        }),
        event(2, '2026-11-04T10:00:00Z', 42, {
          action_name: 'approved',
          target_type: 'MergeRequest',
          target_iid: 3,
        }),
        event(1, '2026-11-03T10:00:00Z', 42, {
          action_name: 'pushed',
          push_data: { ref_type: 'branch', commit_to: 'a'.repeat(40), commit_title: 'Fix' },
        }),
      ],
    ])
    const [stream] = (await gitLabMemberActivity(api, WINDOW)).streams
    expect(
      stream?.events.map(({ document, action }) => [
        document.kind,
        document.id,
        action,
        document.url,
      ])
    ).toEqual([
      ['merge_requests', '3', 'created', 'https://git.example.com/team/p42/-/merge_requests/3'],
      ['merge_requests', '3', 'commented', 'https://git.example.com/team/p42/-/merge_requests/3'],
      ['merge_requests', '3', 'edited', 'https://git.example.com/team/p42/-/merge_requests/3'],
      [
        'commits',
        'a'.repeat(40),
        'committed',
        `https://git.example.com/team/p42/-/commit/${'a'.repeat(40)}`,
      ],
    ])
    expect(stream?.events[1]?.document.content).not.toContain('Rename this file')
    expect(stream?.more).toBe(false)
  })

  /**
   * A GitLab events listing as the API serves it: newest first, `after` and `before` whole days
   * (exclusive), `per_page` rows of page `page`.
   */
  const eventsApi = (rows: Record<string, unknown>[]) => {
    const requests: string[] = []
    const api = client((path, options) => {
      requests.push(path)
      if (path === '/api/v4/user') return { id: 7 }
      const project = /^\/api\/v4\/projects\/(\d+)$/.exec(path)?.[1]
      if (project) return { web_url: `https://git.example.com/team/p${project}` }
      if (path !== '/api/v4/users/7/events') return undefined
      const query = options?.query ?? {}
      const after = Date.parse(`${query.after}T00:00:00Z`) + 86_400_000
      const before = Date.parse(`${query.before}T00:00:00Z`)
      const size = Number(query.per_page)
      return rows
        .filter((row) => {
          const time = Date.parse(String(row.created_at))
          return time >= after && time < before
        })
        .slice((Number(query.page) - 1) * size, Number(query.page) * size)
    })
    return { api, requests }
  }

  /** Follows the listing's continuation for one GitLab account, as `list_my_activity` does. */
  const pageAll = async (api: NativeClient, limit: number, topK: number, maxPages = 30) => {
    let bound: ActivityBound | undefined = { end: WINDOW.end, seen: [] }
    const returned: string[] = []
    const stopped: string[] = []
    for (let page = 0; bound && page < maxPages; page++) {
      const current: ActivityBound = bound
      const read = await gitLabMemberActivity(api, {
        ...WINDOW,
        end: current.end,
        seen: current.seen,
        limit,
      })
      const result = mergeActivityPage(
        [
          {
            accountId: 'gitlab',
            bound: current,
            read: true,
            streams: read.streams.map((stream) => ({
              more: stream.more,
              scannedTo: stream.scannedTo,
              entries: stream.events.map((entry) => ({
                at: entry.at,
                key: activityEntryKey(entry),
                id: `${entry.document.container}:${entry.document.id}`,
              })),
            })),
          },
        ],
        { start: WINDOW.start },
        topK
      )
      returned.push(...result.entries.map((entry) => entry.id))
      stopped.push(...result.stopped.map(({ reason }) => reason))
      bound = result.next?.gitlab
    }
    return { returned, stopped }
  }

  it('pages through a busy day to the end, returning every event exactly once', async () => {
    /** More events on one day than a GitLab page holds, two to a second so pages split an instant. */
    const rows = Array.from({ length: 150 }, (_, index) =>
      event(
        1000 - index,
        new Date(Date.parse('2026-11-05T20:00:00Z') - Math.floor(index / 2) * 1000).toISOString(),
        42,
        {
          action_name: 'opened',
          target_type: 'Issue',
          target_iid: index + 1,
        }
      )
    )
    const { api, requests } = eventsApi(rows)
    const { returned, stopped } = await pageAll(api, 15, 10, 40)
    expect(stopped).toEqual([])
    expect(returned).toHaveLength(150)
    expect(new Set(returned)).toEqual(new Set(rows.map((_, index) => `42:${index + 1}`)))
    expect(requests.filter((path) => path === '/api/v4/projects/42').length).toBeLessThanOrEqual(
      requests.filter((path) => path === '/api/v4/user').length
    )
  })

  it('passes over events at the bound an earlier page returned before looking up their projects', async () => {
    /** Six events at one instant in six projects: one more project than a call looks up. */
    const rows = [42, 43, 44, 45, 46, 47].map((project, index) =>
      event(100 - index, '2026-11-05T20:00:00Z', project, {
        action_name: 'opened',
        target_type: 'Issue',
        target_iid: index + 1,
      })
    )
    const { returned, stopped } = await pageAll(eventsApi(rows).api, 5, 5)
    expect(stopped).toEqual([])
    expect(returned).toHaveLength(6)
  })

  it('reports where it stopped past the bound when every page it may read is newer', async () => {
    const rows = Array.from({ length: 900 }, (_, index) =>
      event(
        5000 - index,
        new Date(Date.parse('2026-11-07T23:00:00Z') - index * 1000).toISOString(),
        42,
        {
          action_name: 'updated',
          target_type: 'Issue',
          target_iid: index,
        }
      )
    )
    const { api } = eventsApi(rows)
    const end = '2026-11-07T00:00:00.000Z'
    const [stream] = (await gitLabMemberActivity(api, { ...WINDOW, end, limit: 15 })).streams
    expect(stream?.events).toEqual([])
    expect(stream?.more).toBe(true)
    expect(Date.parse(stream?.scannedTo ?? '')).toBeGreaterThan(Date.parse(end))
  })

  it('stops at an event whose project it cannot look up yet, so the next page resumes there', async () => {
    const rows = [42, 43, 44, 45, 46, 47].map((project, index) =>
      event(10 - index, `2026-11-0${7 - index}T10:00:00Z`, project, {
        action_name: 'opened',
        target_type: 'Issue',
        target_iid: index + 1,
      })
    )
    const api = gitlab([rows], [42, 43, 44, 45, 46, 47])
    const [stream] = (await gitLabMemberActivity(api, WINDOW)).streams
    expect(stream?.events).toHaveLength(5)
    expect(stream).toMatchObject({ more: true, scannedTo: '2026-11-02T10:00:00.000Z' })
  })

  it('leaves out events in projects or collections an administrator source does not serve', async () => {
    const api = client((path) =>
      path === '/api/v4/users/7/events'
        ? [
            event(3, '2026-11-06T10:00:00Z', 42, {
              action_name: 'opened',
              target_type: 'Issue',
              target_iid: 1,
            }),
            event(2, '2026-11-05T10:00:00Z', 99, {
              action_name: 'opened',
              target_type: 'MergeRequest',
              target_iid: 2,
            }),
            event(1, '2026-11-04T10:00:00Z', 42, {
              action_name: 'opened',
              target_type: 'MergeRequest',
              target_iid: 3,
            }),
          ]
        : undefined
    )
    const [stream] = (
      await gitLabActivity(api, WINDOW, {
        path: '/api/v4/users/7/events',
        kinds: new Set(['merge_requests']),
        projectUrl: async (id) => (id === '42' ? 'https://git.example.com/team/p42' : undefined),
      })
    ).streams
    expect(stream?.events.map(({ document }) => [document.container, document.id])).toEqual([
      ['42', '3'],
    ])
  })
})
