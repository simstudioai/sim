import { createHmac } from 'node:crypto'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockOutboundFetch } = vi.hoisted(() => ({ mockOutboundFetch: vi.fn() }))
vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockOutboundFetch }))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)

import { getNotificationUrl } from '@/lib/webhooks/provider-subscription-utils'
import { projectDesiredWebhookProviderConfig } from '@/lib/webhooks/provider-subscriptions'
import { famulorHandler, validateFamulorSignature } from '@/lib/webhooks/providers/famulor'
import {
  famulorAddCampaignLeadsTool,
  famulorCreateCallTool,
  famulorCreateLeadTool,
  famulorDeleteLeadTool,
  famulorGetAssistantTool,
  famulorGetCallTool,
  famulorGetCampaignTool,
  famulorListAssistantsTool,
  famulorListCallsTool,
  famulorListCampaignLeadsTool,
  famulorListCampaignsTool,
  famulorListLeadsTool,
  famulorListPhoneNumbersTool,
} from '@/tools/famulor'
import { famulorHeaders, normalizeFamulorBaseUrl } from '@/tools/famulor/utils'
import type { ToolConfig } from '@/tools/types'

const AUTH = { accessToken: 'fam_test_key' }

function urlOf(tool: ToolConfig, params: Record<string, unknown>): string {
  const url = tool.request?.url
  if (typeof url === 'function') return url(params as never)
  if (typeof url === 'string') return url
  throw new Error('Expected a request URL')
}

function headersOf(tool: ToolConfig, params: Record<string, unknown>): Record<string, string> {
  const headers = tool.request?.headers
  if (typeof headers === 'function') return headers(params as never) as Record<string, string>
  return (headers ?? {}) as Record<string, string>
}

function bodyOf(tool: ToolConfig, params: Record<string, unknown>): unknown {
  const body = tool.request?.body
  if (typeof body !== 'function') throw new Error('Expected a body builder')
  return body(params as never)
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const ALL_TOOLS = [
  famulorListAssistantsTool,
  famulorGetAssistantTool,
  famulorListCallsTool,
  famulorGetCallTool,
  famulorCreateCallTool,
  famulorListCampaignsTool,
  famulorGetCampaignTool,
  famulorListLeadsTool,
  famulorListCampaignLeadsTool,
  famulorCreateLeadTool,
  famulorAddCampaignLeadsTool,
  famulorDeleteLeadTool,
  famulorListPhoneNumbersTool,
]

const REQUIRED_IDS: Record<string, Record<string, string>> = {
  famulor_get_assistant: { assistantId: 'a1' },
  famulor_get_call: { callId: 'c1' },
  famulor_create_call: { assistantId: 'a1', toNumber: '+493012345678' },
  famulor_get_campaign: { campaignId: 'k1' },
  famulor_list_campaign_leads: { campaignId: 'k1' },
  famulor_create_lead: { phone: '+493012345678' },
  famulor_add_campaign_leads: { campaignId: 'k1', phone: '+493012345678' },
  famulor_delete_lead: { campaignId: 'k1', leadId: 'l1' },
}

describe('Famulor authentication and base URL', () => {
  it('sends the API key as a bearer token on every tool', () => {
    for (const tool of ALL_TOOLS) {
      expect([tool.id, headersOf(tool, AUTH).Authorization]).toEqual([
        tool.id,
        'Bearer fam_test_key',
      ])
    }
  })

  it('uses https://app.famulor.io/api/v1 by default and never the legacy host', () => {
    expect(normalizeFamulorBaseUrl(undefined)).toBe('https://app.famulor.io/api/v1')
    expect(normalizeFamulorBaseUrl('  ')).toBe('https://app.famulor.io/api/v1')
    expect(urlOf(famulorListAssistantsTool, AUTH)).toBe('https://app.famulor.io/api/v1/assistants')
    expect(() => normalizeFamulorBaseUrl('https://app.famulor.de/api')).toThrow('legacy')
  })

  it('supports a white-label base URL from the credential', () => {
    expect(normalizeFamulorBaseUrl('voice.example.com')).toBe('https://voice.example.com/api/v1')
    expect(normalizeFamulorBaseUrl('https://voice.example.com/')).toBe(
      'https://voice.example.com/api/v1'
    )
    expect(normalizeFamulorBaseUrl('https://voice.example.com/api/v1/')).toBe(
      'https://voice.example.com/api/v1'
    )
    expect(urlOf(famulorListCallsTool, { ...AUTH, domain: 'https://voice.example.com' })).toBe(
      'https://voice.example.com/api/v1/calls'
    )
    expect(() => normalizeFamulorBaseUrl('http://voice.example.com')).toThrow('HTTPS')
    expect(() => normalizeFamulorBaseUrl('https://user:pw@voice.example.com')).toThrow(
      'credentials in URL'
    )
  })

  it('builds JSON headers for writes', () => {
    expect(famulorHeaders('k')).toEqual({ Authorization: 'Bearer k', Accept: 'application/json' })
    expect(headersOf(famulorCreateCallTool, AUTH)['Content-Type']).toBe('application/json')
  })

  it('never targets the legacy /api/user paths', () => {
    for (const tool of ALL_TOOLS) {
      const url = urlOf(tool, { ...AUTH, ...(REQUIRED_IDS[tool.id] ?? {}) })
      expect(url.startsWith('https://app.famulor.io/api/v1/')).toBe(true)
      expect(url).not.toContain('/api/user')
    }
  })
})

describe('Famulor assistants', () => {
  it('lists assistants with pagination', () => {
    expect(urlOf(famulorListAssistantsTool, { ...AUTH, limit: '10', offset: 20 })).toBe(
      'https://app.famulor.io/api/v1/assistants?limit=10&offset=20'
    )
    expect(() => urlOf(famulorListAssistantsTool, { ...AUTH, limit: 500 })).toThrow('at most 200')
  })

  it('maps the assistant list and pagination', async () => {
    const result = await famulorListAssistantsTool.transformResponse?.(
      json({
        data: [
          {
            id: 'a1',
            name: 'Support',
            tags: ['de'],
            is_active: true,
            mode: 'pipeline',
            system_prompt: 'Be helpful',
            first_message: 'Hallo',
            primary_language: 'de',
            created_at: 'c',
            updated_at: 'u',
          },
        ],
        meta: { pagination: { limit: 50, offset: 0, total: 1 } },
      }),
      AUTH
    )
    expect(result?.output).toEqual({
      assistants: [
        expect.objectContaining({
          id: 'a1',
          name: 'Support',
          tags: ['de'],
          isActive: true,
          mode: 'pipeline',
          systemPrompt: 'Be helpful',
          firstMessage: 'Hallo',
          outboundPhoneNumberId: null,
        }),
      ],
      pagination: { limit: 50, offset: 0, total: 1 },
    })
  })

  it('gets one assistant and encodes its ID', async () => {
    expect(urlOf(famulorGetAssistantTool, { ...AUTH, assistantId: 'a 1' })).toBe(
      'https://app.famulor.io/api/v1/assistants/a%201'
    )
    expect(() => urlOf(famulorGetAssistantTool, { ...AUTH, assistantId: '../me' })).toThrow(
      'assistantId cannot contain a path separator'
    )
    const result = await famulorGetAssistantTool.transformResponse?.(
      json({ data: { id: 'a1', name: 'Support' } }),
      { ...AUTH, assistantId: 'a1' }
    )
    expect(result?.output.assistant).toMatchObject({ id: 'a1', name: 'Support', tags: [] })
  })
})

describe('Famulor calls', () => {
  it('lists calls with every filter as a query parameter', () => {
    const url = new URL(
      urlOf(famulorListCallsTool, {
        ...AUTH,
        assistantId: 'a1',
        campaignId: 'k1',
        status: 'completed',
        direction: 'outbound',
        sort: 'updated_at',
        from: '2026-01-01',
        to: '2026-02-01',
        sentiment: 'positive',
        success: 'true',
        q: 'refund',
        limit: 5,
      })
    )
    expect(url.pathname).toBe('/api/v1/calls')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      assistant_id: 'a1',
      campaign_id: 'k1',
      status: 'completed',
      direction: 'outbound',
      sort: 'updated_at',
      from: '2026-01-01',
      to: '2026-02-01',
      sentiment: 'positive',
      success: 'true',
      q: 'refund',
      limit: '5',
    })
  })

  it('omits blank filters', () => {
    expect(urlOf(famulorListCallsTool, { ...AUTH, status: '', q: '  ' })).toBe(
      'https://app.famulor.io/api/v1/calls'
    )
  })

  it('maps listed calls', async () => {
    const result = await famulorListCallsTool.transformResponse?.(
      json({
        data: [{ id: 'c1', direction: 'outbound', status: 'completed', duration_sec: 42 }],
        meta: { pagination: { limit: 50, offset: 0, total: 1 } },
      }),
      AUTH
    )
    expect(result?.output.calls[0]).toMatchObject({
      id: 'c1',
      status: 'completed',
      durationSec: 42,
      summary: null,
    })
  })

  it('gets a call with transcript details', async () => {
    expect(urlOf(famulorGetCallTool, { ...AUTH, callId: 'c1' })).toBe(
      'https://app.famulor.io/api/v1/calls/c1'
    )
    const result = await famulorGetCallTool.transformResponse?.(
      json({
        data: {
          id: 'c1',
          status: 'completed',
          structured_transcript: 'ai: Hi\nhuman: Hello',
          transcript: { items: [], order_version: 2 },
          recording_url: 'https://example.com/r',
          events: [{ id: 'e1' }],
        },
      }),
      { ...AUTH, callId: 'c1' }
    )
    expect(result?.output.call).toMatchObject({
      id: 'c1',
      structuredTranscript: 'ai: Hi\nhuman: Hello',
      recordingUrl: 'https://example.com/r',
      events: [{ id: 'e1' }],
      contact: null,
    })
  })

  it('starts an outbound call with POST /calls', () => {
    expect(famulorCreateCallTool.request?.method).toBe('POST')
    expect(urlOf(famulorCreateCallTool, AUTH)).toBe('https://app.famulor.io/api/v1/calls')
    expect(
      bodyOf(famulorCreateCallTool, {
        ...AUTH,
        assistantId: 'a1',
        toNumber: '+49 30 1234 5678',
        phoneNumberId: 'p1',
        lead: '{"name": "Max"}',
        variables: { topic: 'demo' },
        waitForCapacity: 'true',
      })
    ).toEqual({
      assistant_id: 'a1',
      to_number: '+493012345678',
      phone_number_id: 'p1',
      lead: { name: 'Max' },
      variables: { topic: 'demo' },
      wait_for_capacity: true,
    })
    expect(
      bodyOf(famulorCreateCallTool, { ...AUTH, assistantId: 'a1', toNumber: '+493012345678' })
    ).toEqual({ assistant_id: 'a1', to_number: '+493012345678' })
  })

  it('refuses a destination that is not E.164', () => {
    expect(() =>
      bodyOf(famulorCreateCallTool, { ...AUTH, assistantId: 'a1', toNumber: '030 123456' })
    ).toThrow('E.164')
  })

  it('maps a created call and a capacity-queued response', async () => {
    const created = await famulorCreateCallTool.transformResponse?.(
      json({ data: { id: 'c9', status: 'queued', direction: 'outbound' } }, 201),
      { ...AUTH, assistantId: 'a1', toNumber: '+493012345678' }
    )
    expect(created?.output).toMatchObject({ queued: false, scheduledCallbackId: null })
    expect(created?.output.call).toMatchObject({ id: 'c9', status: 'queued' })

    const queued = await famulorCreateCallTool.transformResponse?.(
      json({ data: { queued: true, scheduled_callback_id: 's1' } }, 202),
      { ...AUTH, assistantId: 'a1', toNumber: '+493012345678' }
    )
    expect(queued?.output).toEqual({ call: null, queued: true, scheduledCallbackId: 's1' })
  })
})

describe('Famulor campaigns', () => {
  it('lists campaigns filtered by status', () => {
    expect(urlOf(famulorListCampaignsTool, { ...AUTH, status: 'running' })).toBe(
      'https://app.famulor.io/api/v1/campaigns?status=running'
    )
  })

  it('gets a campaign with total leads', async () => {
    expect(urlOf(famulorGetCampaignTool, { ...AUTH, campaignId: 'k1' })).toBe(
      'https://app.famulor.io/api/v1/campaigns/k1'
    )
    const result = await famulorGetCampaignTool.transformResponse?.(
      json({ data: { id: 'k1', name: 'Q1', status: 'running', total_leads: 12 } }),
      { ...AUTH, campaignId: 'k1' }
    )
    expect(result?.output.campaign).toMatchObject({ id: 'k1', name: 'Q1', totalLeads: 12 })
  })
})

describe('Famulor leads', () => {
  it('lists Audience contacts with filters', () => {
    const url = new URL(
      urlOf(famulorListLeadsTool, { ...AUTH, search: 'max', campaignId: 'none', dnc: false })
    )
    expect(url.pathname).toBe('/api/v1/leads')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      search: 'max',
      campaign_id: 'none',
      dnc: 'false',
    })
  })

  it('lists campaign leads', () => {
    expect(
      urlOf(famulorListCampaignLeadsTool, {
        ...AUTH,
        campaignId: 'k1',
        status: 'pending',
        displayStatus: 'created',
      })
    ).toBe('https://app.famulor.io/api/v1/campaigns/k1/leads?status=pending&display_status=created')
  })

  it('creates an Audience contact', async () => {
    expect(famulorCreateLeadTool.request?.method).toBe('POST')
    expect(urlOf(famulorCreateLeadTool, AUTH)).toBe('https://app.famulor.io/api/v1/leads')
    expect(
      bodyOf(famulorCreateLeadTool, {
        ...AUTH,
        phone: '+4915123456789',
        name: 'Max',
        tags: 'vip, demo',
        customFields: '{"company": "Beispiel"}',
      })
    ).toEqual({
      phone: '+4915123456789',
      name: 'Max',
      tags: ['vip', 'demo'],
      custom_fields: { company: 'Beispiel' },
    })
    expect(() => bodyOf(famulorCreateLeadTool, { ...AUTH, name: 'Max' })).toThrow(
      'phone number or an email'
    )
    const result = await famulorCreateLeadTool.transformResponse?.(
      json({ data: { id: 'l1', created: true } }, 201),
      AUTH
    )
    expect(result?.output).toEqual({ id: 'l1', created: true })
  })

  it('adds a single lead or a list of leads to a campaign', async () => {
    expect(urlOf(famulorAddCampaignLeadsTool, { ...AUTH, campaignId: 'k1' })).toBe(
      'https://app.famulor.io/api/v1/campaigns/k1/leads'
    )
    expect(
      bodyOf(famulorAddCampaignLeadsTool, {
        ...AUTH,
        campaignId: 'k1',
        phone: '+4915123456789',
        customFields: { city: 'Berlin' },
      })
    ).toEqual({ phone: '+4915123456789', custom_fields: { city: 'Berlin' } })
    expect(
      bodyOf(famulorAddCampaignLeadsTool, {
        ...AUTH,
        campaignId: 'k1',
        leads: '[{"phone": "+4915123456789", "name": "Max", "customFields": {"a": 1}}]',
      })
    ).toEqual([{ phone: '+4915123456789', name: 'Max', custom_fields: { a: 1 } }])
    expect(
      bodyOf(famulorAddCampaignLeadsTool, {
        ...AUTH,
        campaignId: 'k1',
        leads: '{"leads":[{"phone":"+4915123456789","name":"Max"}]}',
      })
    ).toEqual([{ phone: '+4915123456789', name: 'Max' }])
    expect(() =>
      bodyOf(famulorAddCampaignLeadsTool, {
        ...AUTH,
        campaignId: 'k1',
        leads: '{"phone":"+4915123456789"}',
      })
    ).toThrow('Leads must be a JSON array of lead objects')
    expect(() => bodyOf(famulorAddCampaignLeadsTool, { ...AUTH, campaignId: 'k1' })).toThrow(
      'phone number'
    )
    expect(() =>
      bodyOf(famulorAddCampaignLeadsTool, { ...AUTH, campaignId: 'k1', leads: '[{"name": "x"}]' })
    ).toThrow('needs a phone number')

    const single = await famulorAddCampaignLeadsTool.transformResponse?.(
      json({ data: { id: 'l1', phone: '+4915123456789' } }, 201),
      { ...AUTH, campaignId: 'k1' }
    )
    expect(single?.output).toMatchObject({ lead: { id: 'l1' }, leads: [] })

    const bulk = await famulorAddCampaignLeadsTool.transformResponse?.(
      json(
        { data: [{ id: 'l1' }, { id: 'l2' }], meta: { created: 2, dnc_flagged: 0, invalid: 1 } },
        201
      ),
      { ...AUTH, campaignId: 'k1' }
    )
    expect(bulk?.output).toMatchObject({ lead: null, created: 2, dncFlagged: 0, invalid: 1 })
    expect(bulk?.output.leads).toHaveLength(2)
  })

  it('removes a lead from a campaign', async () => {
    expect(famulorDeleteLeadTool.request?.method).toBe('DELETE')
    expect(urlOf(famulorDeleteLeadTool, { ...AUTH, campaignId: 'k1', leadId: 'l1' })).toBe(
      'https://app.famulor.io/api/v1/campaigns/k1/leads/l1'
    )
    const result = await famulorDeleteLeadTool.transformResponse?.(
      json({ data: { id: 'l1', campaign_id: 'k1', removed_from_campaign: true, deleted: false } }),
      { ...AUTH, campaignId: 'k1', leadId: 'l1' }
    )
    expect(result?.output).toEqual({
      id: 'l1',
      campaignId: 'k1',
      removedFromCampaign: true,
      deleted: false,
    })
  })
})

describe('Famulor phone numbers', () => {
  it('lists phone numbers with filters', async () => {
    expect(
      urlOf(famulorListPhoneNumbersTool, {
        ...AUTH,
        assistantId: 'a1',
        status: 'active',
        country: 'DE',
      })
    ).toBe('https://app.famulor.io/api/v1/phone-numbers?assistant_id=a1&status=active&country=DE')
    const result = await famulorListPhoneNumbersTool.transformResponse?.(
      json({
        data: [{ id: 'p1', number: '+493012345678', status: 'active', direction_outbound: true }],
        meta: { pagination: { limit: 50, offset: 0, total: 1 } },
      }),
      AUTH
    )
    expect(result?.output.phoneNumbers[0]).toMatchObject({
      id: 'p1',
      number: '+493012345678',
      directionOutbound: true,
      label: null,
    })
  })
})

describe('Famulor webhook signature', () => {
  const secret = 'a-strong-signing-secret'
  const body = JSON.stringify({ event: 'call.completed', data: { call_id: 'c1' } })
  const sign = (payload: string, key = secret) =>
    `sha256=${createHmac('sha256', key).update(payload).digest('hex')}`

  it('accepts a valid X-Famulor-Signature over the raw body', () => {
    expect(validateFamulorSignature(secret, sign(body), body)).toBe(true)
  })

  it('rejects a tampered body, a wrong secret, a missing prefix, and empty values', () => {
    expect(validateFamulorSignature(secret, sign(body), `${body} `)).toBe(false)
    expect(validateFamulorSignature(secret, sign(body, 'other-secret-value'), body)).toBe(false)
    expect(validateFamulorSignature(secret, sign(body).slice(7), body)).toBe(false)
    expect(validateFamulorSignature('', sign(body), body)).toBe(false)
    expect(validateFamulorSignature(secret, '', body)).toBe(false)
  })

  it('accepts a stored signing secret that still has surrounding whitespace', async () => {
    expect(validateFamulorSignature(`  ${secret}  `, sign(body), body)).toBe(true)
    const accepted = await famulorHandler.verifyAuth?.({
      request: createMockRequest('POST', JSON.parse(body), { 'X-Famulor-Signature': sign(body) }),
      rawBody: body,
      requestId: 'r1',
      providerConfig: { webhookSecret: `  ${secret}  ` },
      webhook: {},
      workflow: {},
    })
    expect(accepted).toBeNull()
  })

  it('trims a padded signing secret before it is saved', async () => {
    await expect(
      famulorHandler.prepareDeploymentConfig?.({
        providerConfig: { webhookSecret: `  ${secret}  ` },
        requestId: 'r1',
        triggerId: 'famulor_call_completed',
      })
    ).resolves.toEqual({ providerConfigUpdates: { webhookSecret: secret } })
  })

  it('keeps a user-supplied signing secret in credentialed registration identity', () => {
    const previous = {
      credentialId: 'cred-1',
      webhookSecret: 'old-signing-secret',
      triggerId: 'famulor_call_completed',
    }
    const next = { ...previous, webhookSecret: 'new-signing-secret' }
    expect(projectDesiredWebhookProviderConfig('famulor', previous).webhookSecret).toBe(
      'old-signing-secret'
    )
    expect(projectDesiredWebhookProviderConfig('famulor', next)).not.toEqual(
      projectDesiredWebhookProviderConfig('famulor', previous)
    )
  })

  it('only matches call.completed events and dedupes by event and call', () => {
    expect(famulorHandler.matchEvent?.({ body: { event: 'call.completed' } } as never)).toBe(true)
    expect(famulorHandler.matchEvent?.({ body: { event: 'booking.created' } } as never)).toBe(false)
    expect(
      famulorHandler.extractIdempotencyId?.({ event: 'call.completed', data: { call_id: 'c1' } })
    ).toBe('call.completed:c1')
  })

  it('formats the documented call.completed payload', async () => {
    const result = await famulorHandler.formatInput?.({
      body: {
        event: 'call.completed',
        timestamp: '2026-08-26T14:32:07.000Z',
        data: {
          call_id: 'c1',
          tenant_id: 't1',
          assistant_id: 'a1',
          direction: 'outbound',
          status: 'completed',
          duration_sec: 132,
          transcript: { items: [] },
          analysis: { summary: 'Booked' },
          qa_scorecard: null,
        },
      },
    } as never)
    expect(result?.input).toMatchObject({
      event: 'call.completed',
      callId: 'c1',
      assistantId: 'a1',
      tenantId: 't1',
      durationSec: 132,
      analysis: { summary: 'Booked' },
      qaScorecard: null,
      failure: null,
    })
  })
})

describe('Famulor webhook registration', () => {
  const secret = 'a-strong-signing-secret'

  beforeEach(() => {
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      credentialType: 'service_account',
      providerId: 'famulor-service-account',
    })
    authOAuthUtilsMockFns.mockResolveServiceAccountToken.mockResolvedValue({
      accessToken: 'fam_test_key',
    })
    mockOutboundFetch.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 'wh_1' } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    )
  })

  it('sends the trimmed signing secret to Famulor and stores that same value', async () => {
    const result = await famulorHandler.createSubscription?.({
      webhook: {
        path: 'famulor-hook',
        providerConfig: {
          credentialId: 'cred-1',
          webhookSecret: `  ${secret}  `,
        },
      },
      workflow: {},
      userId: 'user-1',
      requestId: 'r1',
      request: createMockRequest('POST'),
    })
    expect(result).toEqual({
      providerConfigUpdates: { externalId: 'wh_1', webhookSecret: secret },
    })
    const posted = mockOutboundFetch.mock.calls.find((call) => call[1]?.method === 'POST')
    expect(JSON.parse(String(posted?.[1]?.body))).toMatchObject({ secret })
  })

  it('registers the replacement signing secret when Famulor already has the webhook URL', async () => {
    mockOutboundFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'exists' } }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: 'wh_old', url: getNotificationUrl({ path: 'famulor-hook' }) }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { id: 'wh_new' } }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        })
      )

    const result = await famulorHandler.createSubscription?.({
      webhook: {
        path: 'famulor-hook',
        providerConfig: {
          credentialId: 'cred-1',
          webhookSecret: 'replacement-signing-secret',
        },
      },
      workflow: {},
      userId: 'user-1',
      requestId: 'r1',
      request: createMockRequest('POST'),
    })
    expect(result).toEqual({
      providerConfigUpdates: { externalId: 'wh_new', webhookSecret: 'replacement-signing-secret' },
    })
    const posts = mockOutboundFetch.mock.calls.filter((call) => call[1]?.method === 'POST')
    expect(JSON.parse(String(posts.at(-1)?.[1]?.body))).toMatchObject({
      secret: 'replacement-signing-secret',
    })
  })
})
