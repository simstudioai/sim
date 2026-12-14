import { describe, expect, it } from 'vitest'
import { createEventInviteeTool } from '@/tools/calendly/create_event_invitee'
import { getScheduledEventTool } from '@/tools/calendly/get_scheduled_event'
import { listEventTypesTool } from '@/tools/calendly/list_event_types'
import { listWebhooksTool } from '@/tools/calendly/list_webhooks'
import { toResourceUri, toStringArray, toUuid } from '@/tools/calendly/utils'

function buildUrl(tool: { request: { url: unknown } }, params: Record<string, unknown>): string {
  const url = tool.request.url
  return typeof url === 'function' ? url(params) : (url as string)
}

function buildBody(tool: { request: { body?: unknown } }, params: Record<string, unknown>) {
  const body = tool.request.body as (p: Record<string, unknown>) => Record<string, unknown>
  return body(params)
}

describe('calendly resource identifiers', () => {
  it('extracts the trailing uuid from a nested invitee uri', () => {
    expect(
      toUuid('https://api.calendly.com/scheduled_events/event-1/invitees/invitee-2', 'id')
    ).toBe('invitee-2')
  })

  it('expands a bare uuid into a canonical uri and passes a full uri through', () => {
    expect(toResourceUri(' user-1 ', 'users')).toBe('https://api.calendly.com/users/user-1')
    expect(toResourceUri('https://api.calendly.com/users/user-1', 'users')).toBe(
      'https://api.calendly.com/users/user-1'
    )
  })

  it('rejects a json array param that is not an array', () => {
    expect(() => toStringArray('{"a":1}', 'eventGuests')).toThrow(/array of strings/)
    expect(() => toStringArray('not json', 'eventGuests')).toThrow(/Invalid JSON input/)
  })
})

describe('calendly list tools', () => {
  it('always sends the scope required by the webhook subscriptions endpoint', () => {
    const url = buildUrl(listWebhooksTool, {
      apiKey: 'k',
      organization: 'org-1',
      scope: 'organization',
    })

    expect(url).toContain('scope=organization')
    expect(url).toContain(
      `organization=${encodeURIComponent('https://api.calendly.com/organizations/org-1')}`
    )
  })

  it('sends active=false so inactive event types can be listed', () => {
    expect(buildUrl(listEventTypesTool, { apiKey: 'k', user: 'user-1', active: false })).toContain(
      'active=false'
    )
    expect(buildUrl(listEventTypesTool, { apiKey: 'k', user: 'user-1', active: true })).toContain(
      'active=true'
    )
  })

  it('requires a user or organization scope for event types', () => {
    expect(() => buildUrl(listEventTypesTool, { apiKey: 'k' })).toThrow(/"user" or "organization"/)
  })

  it('omits the active filter entirely when it is not set', () => {
    expect(buildUrl(listEventTypesTool, { apiKey: 'k', user: 'user-1' })).not.toContain('active=')
  })
})

describe('calendly booking', () => {
  const bookingParams = {
    apiKey: 'k',
    eventTypeUri: 'event-type-1',
    startTime: '2024-01-15T09:00:00Z',
    inviteeEmail: 'invitee@example.com',
    inviteeTimezone: 'America/New_York',
    inviteeName: 'Jane Doe',
  }

  it('sends the location and booking answers typed as json text', () => {
    const body = buildBody(createEventInviteeTool, {
      ...bookingParams,
      location: '{"kind":"outbound_call","location":"+14155551234"}',
      questionsAndAnswers: '[{"question":"Company","answer":"Acme","position":0}]',
    })

    expect(body.location).toEqual({ kind: 'outbound_call', location: '+14155551234' })
    expect(body.questions_and_answers).toEqual([
      { question: 'Company', answer: 'Acme', position: 0 },
    ])
  })

  it('sends a location and booking answers a model passes as objects', () => {
    const body = buildBody(createEventInviteeTool, {
      ...bookingParams,
      location: { kind: 'zoom_conference' },
      questionsAndAnswers: [{ question: 'Company', answer: 'Acme', position: 0 }],
    })

    expect(body.location).toEqual({ kind: 'zoom_conference' })
    expect(body.questions_and_answers).toEqual([
      { question: 'Company', answer: 'Acme', position: 0 },
    ])
  })

  it('leaves location and answers out when the fields are blank', () => {
    const body = buildBody(createEventInviteeTool, {
      ...bookingParams,
      location: '',
      questionsAndAnswers: '  ',
    })

    expect(body).not.toHaveProperty('location')
    expect(body).not.toHaveProperty('questions_and_answers')
  })
})

describe('calendly path segments', () => {
  it('encodes an id so it cannot add a query string to the request path', () => {
    const url = buildUrl(getScheduledEventTool, { apiKey: 'k', eventUuid: 'e-1?x=1#frag' })
    expect(url).toBe('https://api.calendly.com/scheduled_events/e-1%3Fx%3D1%23frag')
  })

  it('rejects a dot segment that would walk up the request path', () => {
    expect(() => buildUrl(getScheduledEventTool, { apiKey: 'k', eventUuid: '..' })).toThrow(
      /path traversal/
    )
  })
})
