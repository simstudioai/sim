import { member, outboxEvent, permissionAccessRequest, user, workspace } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { resetUrlsMock, urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEventContext } from '@/lib/core/outbox/service'

const { mockRender, mockMembership, mockEnabled } = vi.hoisted(() => ({
  mockRender: vi.fn(),
  mockMembership: vi.fn(),
  mockEnabled: vi.fn(),
}))

vi.mock('@/components/emails/render', () => ({
  renderPermissionAccessRequestEmail: mockRender,
}))
vi.mock('@/components/emails/subjects', () => ({ getEmailSubject: (kind: string) => kind }))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/access-requests/application/authorization', () => ({
  loadAccessRequestMembership: mockMembership,
}))
vi.mock('@/lib/access-requests/settings', () => ({
  isAccessRequestEnabled: mockEnabled,
}))

import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
  PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT,
} from '@/lib/access-requests/notification-events'
import { permissionAccessRequestOutboxHandlers } from '@/lib/access-requests/notifications'

const { mockSendEmail: mockSend, mockHasEmailService } = emailMailerMockFns

urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.example')
afterAll(resetUrlsMock)

const request = {
  id: 'request-one',
  requesterId: 'requester-one',
  organizationId: 'organization-one',
  workspaceId: 'workspace-one',
  status: 'pending',
  membershipId: '[null,"grant-one"]',
  filedByUserId: null as string | null,
  decidedBy: null as string | null,
}
const adminEvent = 'permission-access-request.notify-admin'
const createdHandler =
  permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_CREATED_EVENT]
const decidedHandler =
  permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_DECIDED_EVENT]
const adminHandler = permissionAccessRequestOutboxHandlers[adminEvent]
const filerHandler =
  permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT]

function context(): OutboxEventContext {
  return {
    eventId: 'event-one',
    eventType: PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
    attempts: 0,
    maxAttempts: 10,
    signal: new AbortController().signal,
    checkpointPayload: vi.fn().mockResolvedValue(undefined),
  }
}

function queueWorkspaceRequest(overrides: Partial<typeof request> = {}) {
  queueTableRows(permissionAccessRequest, [{ ...request, ...overrides }])
  queueTableRows(workspace, [{ organizationId: request.organizationId }])
}

beforeEach(() => {
  resetDbChainMock()
  mockRender.mockResolvedValue('<html>Authenticated request link</html>')
  mockSend.mockResolvedValue({ success: true })
  mockHasEmailService.mockReturnValue(true)
  mockMembership.mockResolvedValue({ role: 'read', membershipId: request.membershipId })
  mockEnabled.mockResolvedValue(true)
})

describe('access request administrator notifications', () => {
  it('bounds fan-out to one page and checkpoints durable progress', async () => {
    queueWorkspaceRequest()
    const recipients = Array.from({ length: 50 }, (_, index) => ({
      id: `member-${index}`,
      userId: `admin-${index}`,
    }))
    queueTableRows(member, recipients)
    const eventContext = context()

    const result = await createdHandler({ requestId: request.id }, eventContext)

    expect(dbChainMockFns.limit).toHaveBeenCalledWith(50)
    expect(dbChainMockFns.insert).toHaveBeenCalledExactlyOnceWith(outboxEvent)
    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      recipients.map((recipient) => ({
        id: `${adminEvent}:${request.id}:${recipient.userId}`,
        eventType: adminEvent,
        payload: { requestId: request.id, recipientUserId: recipient.userId },
      }))
    )
    expect(dbChainMockFns.onConflictDoNothing).toHaveBeenCalledWith({ target: outboxEvent.id })
    expect(eventContext.checkpointPayload).toHaveBeenCalledWith({ afterMemberId: 'member-49' })
    expect(result).toMatchObject({ outcome: 'deferred', consumeAttempt: false })
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('resumes after the saved member cursor and terminates after a partial page', async () => {
    queueWorkspaceRequest()
    queueTableRows(member, [{ id: 'member-60', userId: 'admin-60' }])

    await expect(
      createdHandler({ requestId: request.id, afterMemberId: 'member-59' }, context())
    ).resolves.toBeUndefined()

    expect(dbChainMockFns.where).toHaveBeenCalledWith(
      expect.objectContaining({
        conditions: expect.arrayContaining([{ type: 'gt', left: member.id, right: 'member-59' }]),
      })
    )
  })

  it('reuses child event IDs when a crash interrupts checkpointing', async () => {
    const failedContext = context()
    vi.mocked(failedContext.checkpointPayload).mockRejectedValueOnce(new Error('lease lost'))
    queueWorkspaceRequest()
    queueTableRows(member, [{ id: 'member-one', userId: 'admin-one' }])

    await expect(createdHandler({ requestId: request.id }, failedContext)).rejects.toThrow(
      'lease lost'
    )

    queueWorkspaceRequest()
    queueTableRows(member, [{ id: 'member-one', userId: 'admin-one' }])
    await createdHandler({ requestId: request.id }, context())

    expect(dbChainMockFns.values.mock.calls[0][0]).toEqual(dbChainMockFns.values.mock.calls[1][0])
    expect(dbChainMockFns.onConflictDoNothing).toHaveBeenCalledTimes(2)
  })

  it('does not email a former administrator', async () => {
    queueWorkspaceRequest()
    queueTableRows(user, [{ email: 'former-admin@example.com' }])
    queueTableRows(member, [])

    await adminHandler({ requestId: request.id, recipientUserId: 'former-admin' }, context())

    expect(mockSend).not.toHaveBeenCalled()
    expect(dbChainMockFns.where).toHaveBeenCalledWith(
      expect.objectContaining({
        conditions: expect.arrayContaining([
          { type: 'eq', left: member.userId, right: 'former-admin' },
          { type: 'eq', left: member.organizationId, right: request.organizationId },
          { type: 'inArray', column: member.role, values: ['admin', 'owner'] },
        ]),
      })
    )
  })

  it.each([
    { banned: true, banExpires: null, suspendedAt: null },
    { banned: true, banExpires: new Date('2099-01-01'), suspendedAt: null },
    { banned: false, banExpires: null, suspendedAt: new Date() },
  ])('does not email a recipient whose account is currently blocked', async (account) => {
    queueWorkspaceRequest()
    queueTableRows(user, [{ email: 'admin@example.com', ...account }])

    await adminHandler({ requestId: request.id, recipientUserId: 'admin-one' }, context())

    expect(mockSend).not.toHaveBeenCalled()
  })

  it('discards stale creation notifications after a request is resolved', async () => {
    queueTableRows(permissionAccessRequest, [{ ...request, status: 'fulfilled' }])

    await adminHandler({ requestId: request.id, recipientUserId: 'admin-one' }, context())

    expect(mockSend).not.toHaveBeenCalled()
  })

  it('refuses a caller-provided destination or URL in the durable payload', async () => {
    await expect(
      adminHandler(
        { requestId: request.id, recipientUserId: 'admin-one', email: 'attacker@example.com' },
        context()
      )
    ).rejects.toThrow()
    expect(mockSend).not.toHaveBeenCalled()
  })
})

describe('access request requester notifications', () => {
  it('encodes a canonical workspace identifier as one path segment', async () => {
    queueWorkspaceRequest({ status: 'fulfilled', workspaceId: 'workspace/with?characters' })
    queueTableRows(user, [{ email: 'requester@example.com' }])

    await decidedHandler({ requestId: request.id }, context())

    expect(mockRender).toHaveBeenCalledExactlyOnceWith({
      kind: 'decided',
      requestLink:
        'https://sim.example/workspace/workspace%2Fwith%3Fcharacters/settings/requests?view=requests&requestId=request-one',
    })
  })

  it('does not tell the requester about a request they ended themselves', async () => {
    queueWorkspaceRequest({ status: 'cancelled', decidedBy: request.requesterId })
    queueTableRows(user, [{ email: 'requester@example.com' }])

    await decidedHandler({ requestId: request.id }, context())

    expect(mockSend).not.toHaveBeenCalled()
  })

  it('skips delivery after the requester loses workspace access', async () => {
    queueWorkspaceRequest({ status: 'fulfilled' })
    mockMembership.mockResolvedValueOnce(null)

    await decidedHandler({ requestId: request.id }, context())

    expect(mockSend).not.toHaveBeenCalled()
  })

  it('stops before email delivery when its outbox lease has expired', async () => {
    queueWorkspaceRequest({ status: 'fulfilled' })
    queueTableRows(user, [{ email: 'requester@example.com' }])
    const eventContext = context()
    eventContext.signal = AbortSignal.abort(new Error('lease expired'))

    await expect(decidedHandler({ requestId: request.id }, eventContext)).rejects.toThrow(
      'lease expired'
    )
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('does not revive an old notification after the requester is removed and reinvited', async () => {
    queueWorkspaceRequest({ status: 'fulfilled' })
    mockMembership.mockResolvedValueOnce({ role: 'read', membershipId: '[null,"new-grant"]' })

    await decidedHandler({ requestId: request.id }, context())

    expect(mockSend).not.toHaveBeenCalled()
  })
})

describe('access request filer notifications', () => {
  const filed = { filedByUserId: 'filer' }
  const filerEventInserted = () =>
    dbChainMockFns.values.mock.calls.some(
      ([values]) =>
        (values as { eventType?: string }).eventType ===
        PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT
    )

  it('does not ask the filer to review the request they filed', async () => {
    queueWorkspaceRequest(filed)
    queueTableRows(user, [{ email: 'filer@example.com' }])
    queueTableRows(member, [{ id: 'filer-membership' }])

    await adminHandler({ requestId: request.id, recipientUserId: 'filer' }, context())

    expect(mockSend).not.toHaveBeenCalled()
  })

  it('tells the filer once when another administrator decides', async () => {
    queueWorkspaceRequest({ ...filed, status: 'fulfilled', decidedBy: 'other-admin' })
    queueTableRows(user, [{ email: 'requester@example.com' }])

    await decidedHandler({ requestId: request.id }, context())

    expect(dbChainMockFns.values).toHaveBeenCalledWith({
      id: `${PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT}:${request.id}`,
      eventType: PERMISSION_ACCESS_REQUEST_NOTIFY_FILER_EVENT,
      payload: { requestId: request.id },
    })
    expect(dbChainMockFns.onConflictDoNothing).toHaveBeenCalledWith({ target: outboxEvent.id })

    mockRender.mockClear()
    mockSend.mockClear()
    queueTableRows(permissionAccessRequest, [
      { ...request, ...filed, status: 'fulfilled', decidedBy: 'other-admin' },
    ])
    queueTableRows(user, [{ email: 'filer@example.com' }])
    queueTableRows(member, [{ id: 'filer-membership' }])

    await filerHandler({ requestId: request.id }, context())

    expect(mockRender).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'filed-decided' })
    )
    expect(mockSend).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ to: 'filer@example.com' })
    )
  })

  it('does not tell the filer about a decision they made themselves', async () => {
    queueWorkspaceRequest({ ...filed, status: 'declined', decidedBy: 'filer' })
    queueTableRows(user, [{ email: 'requester@example.com' }])

    await decidedHandler({ requestId: request.id }, context())

    expect(filerEventInserted()).toBe(false)
  })
})
