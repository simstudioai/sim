import { describe, expect, it } from 'vitest'
import { sequenzyAddTagTool } from '@/tools/sequenzy/add_tag'
import { sequenzyCreateSubscriberTool } from '@/tools/sequenzy/create_subscriber'
import { sequenzyGetSubscriberTool } from '@/tools/sequenzy/get_subscriber'
import { sequenzyRemoveTagTool } from '@/tools/sequenzy/remove_tag'
import { sequenzySendEmailTool } from '@/tools/sequenzy/send_email'
import { sequenzyTriggerEventTool } from '@/tools/sequenzy/trigger_event'
import type {
  SequenzyCreateSubscriberParams,
  SequenzySendEmailParams,
  SequenzyTriggerEventParams,
} from '@/tools/sequenzy/types'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function sendEmailBody(params: Partial<SequenzySendEmailParams>) {
  const builder = sequenzySendEmailTool.request.body
  if (!builder) throw new Error('sequenzy_send_email has no body builder')
  return builder({
    accessToken: 'seq_live_test',
    to: 'ada@example.com',
    ...params,
  })
}

function createSubscriberBody(params: Partial<SequenzyCreateSubscriberParams>) {
  const builder = sequenzyCreateSubscriberTool.request.body
  if (!builder) throw new Error('sequenzy_create_subscriber has no body builder')
  return builder({
    accessToken: 'seq_live_test',
    email: 'ada@example.com',
    ...params,
  })
}

function triggerEventBody(params: Partial<SequenzyTriggerEventParams>) {
  const builder = sequenzyTriggerEventTool.request.body
  if (!builder) throw new Error('sequenzy_trigger_event has no body builder')
  return builder({
    accessToken: 'seq_live_test',
    event: 'trial.started',
    ...params,
  })
}

describe('Sequenzy send email tool', () => {
  it('builds a slug-based request with Bearer auth and optional Idempotency-Key header', () => {
    const body = sendEmailBody({
      to: 'ada@example.com',
      slug: 'welcome-email',
      variables: '{"firstName":"Ada"}',
    })
    expect(body).toEqual({
      to: 'ada@example.com',
      slug: 'welcome-email',
      variables: { firstName: 'Ada' },
    })

    const headers = sequenzySendEmailTool.request.headers({
      accessToken: 'seq_live_test',
      to: 'ada@example.com',
      slug: 'welcome-email',
      idempotencyKey: '  idem-123  ',
    })
    expect(headers).toEqual({
      Authorization: 'Bearer seq_live_test',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'idem-123',
    })
  })

  it('splits comma-separated recipients into arrays when multiple addresses are given', () => {
    const body = sendEmailBody({
      to: 'ada@example.com, grace@example.com',
      cc: 'cc1@example.com, cc2@example.com',
      subject: 'Hello',
      body: '<p>Hi there</p>',
      trackAs: 'weekly-digest',
    })
    expect(body).toEqual({
      to: ['ada@example.com', 'grace@example.com'],
      cc: ['cc1@example.com', 'cc2@example.com'],
      subject: 'Hello',
      body: '<p>Hi there</p>',
      trackAs: 'weekly-digest',
    })
  })

  it('rejects requests missing both slug and direct subject/body, or combining slug with trackAs', () => {
    expect(() => sendEmailBody({ subject: 'Only subject' })).toThrow('template slug')
    expect(() => sendEmailBody({ slug: 'welcome', trackAs: 'weekly-digest' })).toThrow('trackAs')
  })

  it('accepts response only when success === true and emailSendId is non-empty', async () => {
    const transform = sequenzySendEmailTool.transformResponse
    if (!transform) throw new Error('missing transformResponse')

    const okResult = await transform(
      jsonResponse({
        success: true,
        emailSendId: 'es_123',
        emailType: 'transactional',
        jobId: 'transactional-send-es_123',
        to: 'ada@example.com',
        transactional: { id: 'tx_1', slug: 'welcome', name: 'Welcome' },
      })
    )
    expect(okResult).toEqual({
      success: true,
      output: {
        success: true,
        emailSendId: 'es_123',
        emailType: 'transactional',
        jobId: 'transactional-send-es_123',
        to: ['ada@example.com'],
        captured: false,
        idempotentReplay: false,
        transactional: { id: 'tx_1', slug: 'welcome', name: 'Welcome' },
      },
    })

    const missingId = await transform(jsonResponse({ success: true, emailType: 'transactional' }))
    expect(missingId.success).toBe(false)
    expect(missingId.error).toContain('emailSendId')

    const failedResult = await transform(
      jsonResponse({ success: false, error: 'Domain not verified' })
    )
    expect(failedResult.success).toBe(false)
    expect(failedResult.error).toBe('Domain not verified')
  })
})

describe('Sequenzy subscriber tools', () => {
  it('parses comma-separated tags, JSON array lists, and customAttributes on create', () => {
    const body = createSubscriberBody({
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      tags: 'trial, saas',
      lists: '["list_1", "list_2"]',
      customAttributes: '{"plan":"pro","seats":5}',
      duplicateStrategy: 'merge',
      enrollInSequences: false,
    })

    expect(body).toEqual({
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      tags: ['trial', 'saas'],
      lists: ['list_1', 'list_2'],
      customAttributes: { plan: 'pro', seats: 5 },
      duplicateStrategy: 'merge',
      enrollInSequences: false,
    })
  })

  it('rejects malformed JSON in customAttributes or non-object payloads', () => {
    expect(() => createSubscriberBody({ customAttributes: '{bad' })).toThrow(
      'customAttributes must be valid JSON'
    )
    expect(() => createSubscriberBody({ customAttributes: '[1, 2]' })).toThrow(
      'customAttributes must be a JSON object'
    )
  })

  it('percent-encodes subscriber emails and rejects path traversal in get_subscriber URL', () => {
    const urlBuilder = sequenzyGetSubscriberTool.request.url
    if (typeof urlBuilder !== 'function') throw new Error('get_subscriber url is not a builder')

    expect(urlBuilder({ accessToken: 'seq_live_test', email: 'ada+test@example.com' })).toBe(
      'https://api.sequenzy.com/api/v1/subscribers/ada%2Btest%40example.com'
    )

    expect(() => urlBuilder({ accessToken: 'seq_live_test', email: '../me' })).toThrow()
    expect(() => urlBuilder({ accessToken: 'seq_live_test', email: 'a/b@example.com' })).toThrow()
  })

  it('maps nullable fields cleanly on get_subscriber transformResponse', async () => {
    const transform = sequenzyGetSubscriberTool.transformResponse
    if (!transform) throw new Error('missing transformResponse')

    const result = await transform(
      jsonResponse({
        success: true,
        subscriber: {
          id: 'sub_1',
          email: 'ada@example.com',
          status: 'active',
          tags: ['vip'],
          lists: [
            {
              id: 'list_1',
              name: 'Newsletter',
              description: null,
              isPrivate: false,
              subscribedAt: '2026-01-01T00:00:00Z',
              unsubscribedAt: null,
            },
          ],
          customAttributes: { plan: 'pro' },
        },
      })
    )

    expect(result).toEqual({
      success: true,
      output: {
        success: true,
        subscriber: {
          id: 'sub_1',
          email: 'ada@example.com',
          externalId: null,
          firstName: null,
          lastName: null,
          timezone: null,
          status: 'active',
          phone: null,
          smsStatus: null,
          tags: ['vip'],
          lists: [
            {
              id: 'list_1',
              name: 'Newsletter',
              description: null,
              isPrivate: false,
              subscribedAt: '2026-01-01T00:00:00Z',
              unsubscribedAt: null,
            },
          ],
          customAttributes: { plan: 'pro' },
          createdAt: null,
          updatedAt: null,
          unsubscribedAt: null,
        },
      },
    })
  })
})

describe('Sequenzy event and tag tools', () => {
  it('requires either email or externalId when triggering an event', () => {
    expect(() => triggerEventBody({})).toThrow('email or externalId')

    expect(
      triggerEventBody({
        externalId: 'usr_42',
        eventId: 'evt_42',
        properties: '{"amount":99}',
      })
    ).toEqual({
      event: 'trial.started',
      externalId: 'usr_42',
      eventId: 'evt_42',
      properties: { amount: 99 },
    })
  })

  it('handles add_tag and remove_tag responses including subscriberFound: false', async () => {
    const addBody = sequenzyAddTagTool.request.body?.({
      accessToken: 'seq_live_test',
      email: ' ada@example.com ',
      tag: ' pro ',
    })
    expect(addBody).toEqual({ email: 'ada@example.com', tag: 'pro' })

    const addResult = await sequenzyAddTagTool.transformResponse?.(
      jsonResponse({
        success: true,
        subscriber: { id: 'sub_1', email: 'ada@example.com', tags: ['pro'], created: false },
        tag: { name: 'pro', created: true },
      })
    )
    expect(addResult).toEqual({
      success: true,
      output: {
        success: true,
        subscriber: {
          id: 'sub_1',
          email: 'ada@example.com',
          externalId: null,
          tags: ['pro'],
          created: false,
        },
        tag: { name: 'pro', created: true },
      },
    })

    const removeResult = await sequenzyRemoveTagTool.transformResponse?.(
      jsonResponse({
        success: true,
        subscriber: { id: '', email: 'missing@example.com', tags: [], created: false },
        tag: { name: 'pro', removed: false },
        subscriberFound: false,
      })
    )
    expect(removeResult).toEqual({
      success: true,
      output: {
        success: true,
        subscriber: {
          id: '',
          email: 'missing@example.com',
          externalId: null,
          tags: [],
          created: false,
        },
        tag: { name: 'pro', removed: false },
        subscriberFound: false,
      },
    })
  })
})
