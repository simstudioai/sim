/**
 * @vitest-environment node
 */
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createUserTool } from '@/tools/microsoft_ad/create_user'
import { readChatTool } from '@/tools/microsoft_teams/read_chat'
import { getCopyStatusTool } from '@/tools/onedrive/get_copy_status'
import { outlookCalendarListEventsTool } from '@/tools/outlook/calendar_list_events'
import { outlookReplyTool } from '@/tools/outlook/reply'
import { assertGraphNextPageUrl } from '@/tools/sharepoint/utils'

type UrlBuilder = (params: unknown) => string

function urlOf(tool: { request: { url: unknown } }, params: unknown): string {
  const { url } = tool.request
  return typeof url === 'function' ? (url as UrlBuilder)(params) : String(url)
}

describe('Microsoft tools with no cloud configured', () => {
  afterEach(resetEnvMock)

  it('keep calling and accepting only the global Graph', () => {
    setEnv({ MICROSOFT_CLOUD: undefined })
    expect(urlOf(createUserTool, { accessToken: 't' })).toBe(
      'https://graph.microsoft.com/v1.0/users'
    )
    expect(() =>
      assertGraphNextPageUrl('https://graph.microsoft.us/v1.0/sites?$skiptoken=abc')
    ).toThrow('Microsoft Graph @odata.nextLink')
  })
})

describe('Microsoft tools in a US Government (GCC High) deployment', () => {
  beforeEach(() => setEnv({ MICROSOFT_CLOUD: 'usgov' }))
  afterEach(resetEnvMock)

  it('sends Outlook replies and lists calendar events on the US Government Graph', () => {
    expect(urlOf(outlookReplyTool, { accessToken: 't', messageId: 'm1', comment: 'hi' })).toBe(
      'https://graph.microsoft.us/v1.0/me/messages/m1/reply'
    )
    expect(
      urlOf(outlookCalendarListEventsTool, {
        accessToken: 't',
        startDateTime: '2025-06-03T00:00:00Z',
        endDateTime: '2025-06-10T00:00:00Z',
      })
    ).toMatch(/^https:\/\/graph\.microsoft\.us\/v1\.0\/me\/calendarView\?/)
  })

  it('resolves a fixed Graph URL when the tool runs, not when it is imported', () => {
    expect(urlOf(createUserTool, { accessToken: 't' })).toBe(
      'https://graph.microsoft.us/v1.0/users'
    )
  })

  it('reads Teams chats on the US Government Graph and pages only from it', async () => {
    expect(urlOf(readChatTool, { accessToken: 't', chatId: 'c1' })).toMatch(
      /^https:\/\/graph\.microsoft\.us\/v1\.0\/chats\/c1\/messages\?/
    )

    const nextPageToken = async (nextLink: string) => {
      const response = new Response(JSON.stringify({ value: [], '@odata.nextLink': nextLink }))
      const result = await readChatTool.transformResponse?.(response, {
        accessToken: 't',
        chatId: 'c1',
      })
      return result?.output.nextPageToken
    }
    expect(
      await nextPageToken('https://graph.microsoft.us/v1.0/chats/c1/messages?$skiptoken=abc')
    ).toBe('abc')
    expect(
      await nextPageToken('https://graph.microsoft.com/v1.0/chats/c1/messages?$skiptoken=abc')
    ).toBeNull()
  })

  it('follows a continuation link only on the deployment Graph', () => {
    const usGov = 'https://graph.microsoft.us/v1.0/sites?$skiptoken=abc'
    expect(assertGraphNextPageUrl(usGov)).toBe(usGov)
    for (const foreign of [
      'https://graph.microsoft.com/v1.0/sites?$skiptoken=abc',
      'https://dod-graph.microsoft.us/v1.0/sites?$skiptoken=abc',
      'https://graph.microsoft.us.evil.example/v1.0/sites?$skiptoken=abc',
      'http://graph.microsoft.us/v1.0/sites?$skiptoken=abc',
    ]) {
      expect(() => assertGraphNextPageUrl(foreign)).toThrow('Microsoft Graph @odata.nextLink')
    }

    expect(() =>
      urlOf(outlookCalendarListEventsTool, {
        accessToken: 't',
        pageToken: 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=10',
      })
    ).toThrow('Microsoft Graph @odata.nextLink')
    expect(
      urlOf(outlookCalendarListEventsTool, {
        accessToken: 't',
        pageToken: 'https://graph.microsoft.us/v1.0/me/calendarView?$skip=10',
      })
    ).toBe('https://graph.microsoft.us/v1.0/me/calendarView?$skip=10')
  })

  it('polls a copy monitor on the deployment Graph or SharePoint, never the global Graph', () => {
    const monitor = (monitorUrl: string) =>
      urlOf(getCopyStatusTool, { accessToken: 't', monitorUrl })
    expect(monitor('https://graph.microsoft.us/v1.0/monitor/abc')).toBe(
      'https://graph.microsoft.us/v1.0/monitor/abc'
    )
    expect(monitor('https://contoso.sharepoint.us/_api/v2.0/monitor/abc')).toBe(
      'https://contoso.sharepoint.us/_api/v2.0/monitor/abc'
    )
    expect(() => monitor('https://graph.microsoft.com/v1.0/monitor/abc')).toThrow(
      'monitorUrl must be'
    )
    expect(() => monitor('https://evil.example/monitor/abc')).toThrow('monitorUrl must be')
  })
})
