import { createLogger } from '@sim/logger'
import { jsonResponse } from '@sim/testing/helpers/http'
import { idempotencyServiceMock } from '@sim/testing/mocks/idempotency-service.mock'
import {
  webhooksPollingUtilsMock,
  webhooksPollingUtilsMockFns,
} from '@sim/testing/mocks/webhooks-polling-utils.mock'
import {
  webhooksProcessorMock,
  webhooksProcessorMockFns,
} from '@sim/testing/mocks/webhooks-processor.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }))

vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockFetch }))
vi.mock('@/lib/core/idempotency/service', () => idempotencyServiceMock)
vi.mock('@/lib/webhooks/processor', () => webhooksProcessorMock)
vi.mock('@/lib/webhooks/polling/utils', () => webhooksPollingUtilsMock)

import { microsoftAdPollingHandler } from '@/lib/webhooks/polling/microsoft-ad'

const {
  mockUpdateWebhookProviderConfig: mockSave,
  mockResolveOAuthCredential,
  mockRecordPollSourceFailure: mockRecordFailure,
} = webhooksPollingUtilsMockFns
const mockProcess = webhooksProcessorMockFns.mockProcessPolledWebhookEvent

const LINK = 'https://graph.microsoft.com/v1.0/users/delta?$deltatoken='
const HOUR_MS = 60 * 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

const watching = (overrides: Record<string, unknown> = {}) => ({
  watchedResource: 'users',
  deltaResource: 'users',
  deltaCursor: `${LINK}start`,
  deltaCursorSavedAt: ago(60_000),
  watchingSince: ago(HOUR_MS),
  caughtUpAt: ago(60_000),
  ...overrides,
})

const respond = (body: unknown, status = 200) =>
  mockFetch.mockResolvedValueOnce(jsonResponse(body, { status }))

const poll = (providerConfig: Record<string, unknown>) =>
  microsoftAdPollingHandler.pollWebhook({
    webhookData: { id: 'webhook-1', providerConfig },
    workflowData: {},
    requestId: 'request-1',
    logger: createLogger('test'),
  } as unknown as Parameters<typeof microsoftAdPollingHandler.pollWebhook>[0])

const events = () => mockProcess.mock.calls.map(([, , payload]) => payload)

/** The provider config once every update a poll saved is merged over it. */
const saved = () => Object.assign({}, ...mockSave.mock.calls.map(([, updates]) => updates))

describe('microsoftAdPollingHandler', () => {
  beforeEach(() => {
    mockFetch.mockReset()
    mockProcess.mockReset().mockResolvedValue({ success: true })
    mockResolveOAuthCredential.mockResolvedValue('token')
  })

  it.each([
    ['no cursor is saved', { watchedResource: 'users' }],
    [
      'the cursor outlived the delta token',
      watching({ deltaCursorSavedAt: ago(7 * 24 * HOUR_MS) }),
    ],
    ['the cursor belongs to the other resource', watching({ deltaResource: 'groups' })],
  ])('starts from now without running anything when %s', async (_reason, config) => {
    respond({ value: [], '@odata.deltaLink': `${LINK}now` })

    expect(await poll(config)).toBe('success')
    expect(mockFetch.mock.calls[0][0]).toContain('$deltatoken=latest')
    expect(events()).toEqual([])
    expect(saved().deltaCursor).toBe(`${LINK}now`)
  })

  it('reports a new user as created once, then as updated', async () => {
    const user = { id: 'u1', createdDateTime: ago(60_000) }
    respond({ value: [user], '@odata.deltaLink': `${LINK}2` })
    await poll(watching())
    respond({ value: [user], '@odata.deltaLink': `${LINK}3` })
    await poll(watching(saved()))

    expect(events().map((event) => event.eventType)).toEqual(['created', 'updated'])
  })

  it('reports every user of a bulk import as created exactly once', async () => {
    const users = Array.from({ length: 2500 }, (_, index) => ({
      id: `u${index}`,
      createdDateTime: ago(60_000 + index),
    }))
    respond({ value: users.slice(0, 2400), '@odata.nextLink': `${LINK}2` })
    await poll(watching())
    respond({ value: [...users.slice(2400), users[0]], '@odata.deltaLink': `${LINK}3` })
    await poll(watching(saved()))

    const created = events().filter((event) => event.eventType === 'created')
    expect(created.map((event) => event.objectId)).toEqual(users.map((user) => user.id))
  })

  it('reports a user created before the trigger watched as updated', async () => {
    respond({
      value: [{ id: 'u1', createdDateTime: ago(2 * HOUR_MS) }],
      '@odata.deltaLink': `${LINK}2`,
    })
    await poll(watching())

    expect(events()[0].eventType).toBe('updated')
  })

  it('still reports a user as created when polling was paused for days', async () => {
    respond({
      value: [{ id: 'u1', createdDateTime: ago(48 * HOUR_MS) }],
      '@odata.nextLink': `${LINK}2`,
    })
    respond({
      value: [{ id: 'u2', createdDateTime: ago(48 * HOUR_MS) }],
      '@odata.deltaLink': `${LINK}3`,
    })
    const pausedAt = ago(72 * HOUR_MS)
    await poll(
      watching({
        watchingSince: ago(96 * HOUR_MS),
        caughtUpAt: pausedAt,
        deltaCursorSavedAt: pausedAt,
      })
    )

    expect(events().map((event) => event.eventType)).toEqual(['created', 'created'])
  })

  it('keeps the cursor on a page with a failed run so the change is not lost', async () => {
    respond({ value: [{ id: 'u1' }], '@odata.nextLink': `${LINK}page2` })
    respond({ value: [{ id: 'u2' }, { id: 'u3' }], '@odata.deltaLink': `${LINK}end` })
    mockProcess
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, statusCode: 500, error: 'boom' })
      .mockResolvedValueOnce({ success: true })

    expect(await poll(watching())).toBe('failure')
    expect(saved().deltaCursor).toBe(`${LINK}page2`)
  })

  it('resumes a page that admission refused midway without repeating what it delivered', async () => {
    respond({ value: [{ id: 'u1' }, { id: 'u2' }], '@odata.deltaLink': `${LINK}2` })
    mockProcess.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({
      success: false,
      statusCode: 429,
      retryable: true,
      error: 'Too many concurrent executions',
    })

    expect(await poll(watching())).toBe('skipped')
    expect(saved()).not.toHaveProperty('deltaCursor')

    mockProcess.mockClear()
    respond({ value: [{ id: 'u1' }, { id: 'u2' }], '@odata.deltaLink': `${LINK}2` })
    await poll(watching(saved()))
    expect(events().map((event) => event.objectId)).toEqual(['u2'])
  })

  it('does not report a user as created twice when they change while a page is held', async () => {
    const user = { id: 'u1', createdDateTime: ago(60_000) }
    respond({ value: [user, { id: 'u2' }], '@odata.deltaLink': `${LINK}2` })
    mockProcess
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, statusCode: 500, error: 'boom' })
    await poll(watching())
    respond({ value: [{ ...user, jobTitle: 'Lead' }], '@odata.deltaLink': `${LINK}2` })
    await poll(watching(saved()))

    expect(events().map((event) => event.eventType)).toEqual(['created', 'updated', 'updated'])
  })

  it('does not report a filtered-out creation as updated when its page is read again', async () => {
    const config = { changeTypeFilter: 'updated' }
    const page = [{ id: 'u1', createdDateTime: ago(60_000) }, { id: 'u2' }]
    respond({ value: page, '@odata.deltaLink': `${LINK}2` })
    mockProcess.mockResolvedValueOnce({ success: false, statusCode: 500, error: 'boom' })
    await poll(watching(config))
    respond({ value: page, '@odata.deltaLink': `${LINK}2` })
    await poll(watching({ ...config, ...saved() }))

    expect(events().map((event) => event.objectId)).toEqual(['u2', 'u2'])
  })

  it.each([
    [410, { error: { code: 'Gone' } }],
    [400, { error: { code: 'resyncRequired' } }],
    [404, { error: { code: 'syncStateNotFound' } }],
  ])('drops a cursor Graph rejects with %s without counting a failure', async (status, body) => {
    respond(body, status)

    expect(await poll(watching())).toBe('success')
    expect(saved()).toEqual({ deltaCursor: undefined })
    expect(mockRecordFailure).not.toHaveBeenCalled()
  })

  it('backs off on a permission error instead of dropping the cursor', async () => {
    respond({ error: { code: 'Authorization_RequestDenied' } }, 403)

    expect(await poll(watching())).toBe('failure')
    expect(mockRecordFailure).toHaveBeenCalledOnce()
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('never sends the access token to a host other than Graph', async () => {
    await poll(watching({ deltaCursor: 'https://attacker.example/users/delta?$deltatoken=x' }))

    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('splits group membership changes into added and removed', async () => {
    respond({
      value: [
        {
          id: 'g1',
          'members@delta': [{ id: 'a' }, { id: 'b', '@removed': { reason: 'deleted' } }],
        },
      ],
      '@odata.deltaLink': `${LINK}2`,
    })
    await poll(watching({ watchedResource: 'groups', deltaResource: 'groups' }))

    expect(events()[0]).toMatchObject({
      eventType: 'members_changed',
      user: null,
      group: { id: 'g1', membersAdded: ['a'], membersRemoved: ['b'] },
    })
  })

  it.each([
    ['updated', { id: 'g1', 'members@delta': [{ id: 'a' }] }],
    ['members_changed', { id: 'g1', createdDateTime: ago(60_000), 'members@delta': [{ id: 'a' }] }],
  ])(
    'does not lose a group entry with several changes under the %s filter',
    async (filter, entry) => {
      respond({ value: [entry], '@odata.deltaLink': `${LINK}2` })
      await poll(
        watching({ watchedResource: 'groups', deltaResource: 'groups', changeTypeFilter: filter })
      )

      expect(events()).toHaveLength(1)
    }
  )

  it('runs only for the selected change type and still advances', async () => {
    respond({
      value: [{ id: 'u1' }, { id: 'u2', '@removed': { reason: 'changed' } }],
      '@odata.deltaLink': `${LINK}2`,
    })
    await poll(watching({ changeTypeFilter: 'deleted' }))

    expect(events().map((event) => [event.eventType, event.objectId])).toEqual([['deleted', 'u2']])
    expect(saved().deltaCursor).toBe(`${LINK}2`)
  })
})
