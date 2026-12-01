/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from 'vitest'
import { atlassianActivity } from '@/lib/sim-search/live/atlassian'
import { calendarActivity, gmailActivity } from '@/lib/sim-search/live/google'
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
  it('names a message inside a thread it did not start a reply, and leaves out file hits', async () => {
    const api = client((path) =>
      path === '/api/assistant.search.context'
        ? {
            ok: true,
            results: {
              messages: [
                {
                  message_ts: '1762300000.000200',
                  thread_ts: '1762290000.000100',
                  channel_id: 'C1',
                  channel_name: 'eng',
                  permalink: 'https://acme.slack.com/archives/C1/p1',
                  content: 'Looks good',
                },
                {
                  message_ts: '1762200000.000100',
                  thread_ts: '1762200000.000100',
                  channel_id: 'C1',
                  channel_name: 'eng',
                  permalink: 'https://acme.slack.com/archives/C1/p2',
                  content: 'Starting the deploy',
                },
              ],
              files: [{ file_id: 'F1', title: 'notes', date_updated: 1762400000 }],
            },
            response_metadata: { next_cursor: 'next' },
          }
        : undefined
    )
    const page = await slackActivity(api, WINDOW)
    const [stream] = page.streams
    expect(stream?.events.map((event) => [event.document.id, event.action])).toEqual([
      ['1762300000.000200', 'replied'],
      ['1762200000.000100', 'sent'],
    ])
    expect(stream).toMatchObject({ more: true, scannedTo: new Date(1762200000000).toISOString() })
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
      if (!body?.jql?.includes('assignee CHANGED TO currentUser()')) return { issues: [] }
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
      if (!jql.includes('assignee CHANGED TO currentUser()')) return { issues: [] }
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
