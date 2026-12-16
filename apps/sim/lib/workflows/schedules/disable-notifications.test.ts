import {
  queueTableRows,
  resetDbChainMock,
  resetUrlsMock,
  schemaMock,
  urlsMockFns,
} from '@sim/testing'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock, emailTemplatesMockFns } from '@sim/testing/mocks/email-templates.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

const { mockEmitScheduleDisabledEvent } = vi.hoisted(() => ({
  mockEmitScheduleDisabledEvent: vi.fn(() => Promise.resolve()),
}))
vi.mock('@/lib/workspace-events/emitter', () => ({
  emitScheduleDisabledEvent: mockEmitScheduleDisabledEvent,
}))

import { notifyScheduleAutoDisabled } from '@/lib/workflows/schedules/disable-notifications'

const sendEmailSpy = emailMailerMockFns.mockSendEmail
sendEmailSpy.mockImplementation(() => Promise.resolve({ success: true }))
emailTemplatesMockFns.mockRenderScheduleDisabledEmail.mockImplementation(() =>
  Promise.resolve('<html></html>')
)
emailTemplatesMockFns.mockGetEmailSubject.mockImplementation(() => 'A schedule was turned off')

const getUsersWithPermissionsMock = permissionsMockFns.mockGetUsersWithPermissions

const WORKFLOW_SCHEDULE_ROW = {
  sourceType: 'workflow',
  jobTitle: null,
  failedCount: 100,
  sourceUserId: null,
  sourceWorkspaceId: null,
  workflowId: 'wf-1',
  workflowName: 'Daily digest',
  workflowUserId: 'creator-1',
  workflowWorkspaceId: 'ws-1',
}

const CREATOR = { email: 'creator@example.com', name: 'Ada' }

function admin(email: string, name = 'Admin') {
  return { userId: `u-${email}`, email, name, permissionType: 'admin' }
}

beforeAll(() => {
  urlsMockFns.mockGetBaseUrl.mockReturnValue('https://app.sim.ai')
})

afterAll(() => {
  resetDbChainMock()
  resetUrlsMock()
})

describe('notifyScheduleAutoDisabled', () => {
  beforeEach(() => {
    resetDbChainMock()
    getUsersWithPermissionsMock.mockResolvedValue([])
  })

  it('raises the schedule_disabled workspace event for a workflow schedule', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    queueTableRows(schemaMock.user, [CREATOR])

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'paid_plan_required' })

    expect(mockEmitScheduleDisabledEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workflowId: 'wf-1',
        workspaceId: 'ws-1',
        scheduleId: 's-1',
        disabledReason: 'paid_plan_required',
      })
    )
  })

  it("reports the disabling write's snapshot, not a row re-enabled since", async () => {
    const disabledAt = new Date('2026-01-01T00:00:00.000Z')
    queueTableRows(schemaMock.workflowSchedule, [
      {
        ...WORKFLOW_SCHEDULE_ROW,
        failedCount: 0,
        disabledAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    ])
    queueTableRows(schemaMock.user, [CREATOR])

    await notifyScheduleAutoDisabled({
      scheduleId: 's-1',
      reason: 'consecutive_failures',
      snapshot: { failedCount: 100, disabledAt },
    })

    expect(mockEmitScheduleDisabledEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ failedCount: 100, disabledAt })
    )
  })

  it('raises the event but sends no email when the caller has used up its email budget', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    getUsersWithPermissionsMock.mockResolvedValue([admin('admin@example.com')])

    await notifyScheduleAutoDisabled({
      scheduleId: 's-1',
      reason: 'consecutive_failures',
      email: false,
    })

    expect(mockEmitScheduleDisabledEvent).toHaveBeenCalledTimes(1)
    expect(sendEmailSpy).not.toHaveBeenCalled()
  })

  it('raises no workspace event for a scheduled job, which has no workflow to watch', async () => {
    queueTableRows(schemaMock.workflowSchedule, [
      {
        ...WORKFLOW_SCHEDULE_ROW,
        sourceType: 'job',
        jobTitle: 'Weekly report',
        sourceUserId: 'creator-1',
        sourceWorkspaceId: 'ws-1',
        workflowId: null,
        workflowName: null,
        workflowUserId: null,
        workflowWorkspaceId: null,
      },
    ])

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'consecutive_failures' })

    expect(mockEmitScheduleDisabledEvent).not.toHaveBeenCalled()
  })

  it('emails the creator and the workspace admins, one send per address', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    queueTableRows(schemaMock.user, [CREATOR])
    getUsersWithPermissionsMock.mockResolvedValue([
      admin('admin-a@example.com'),
      admin('admin-b@example.com'),
    ])

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'consecutive_failures' })

    expect(sendEmailSpy).toHaveBeenCalledTimes(3)
    for (const call of sendEmailSpy.mock.calls) {
      // Never a `to` array — prepare.ts only checks to[0] for unsubscribe.
      expect(typeof (call[0] as { to: unknown }).to).toBe('string')
      expect(call[0]).toMatchObject({ emailType: 'notifications' })
    }
  })

  it('sends once when the creator is also a workspace admin', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    queueTableRows(schemaMock.user, [CREATOR])
    getUsersWithPermissionsMock.mockResolvedValue([admin('CREATOR@example.com')])

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'consecutive_failures' })

    expect(sendEmailSpy).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when the workflow row is gone (404 disable)', async () => {
    queueTableRows(schemaMock.workflowSchedule, [
      {
        ...WORKFLOW_SCHEDULE_ROW,
        workflowName: null,
        workflowUserId: null,
        workflowWorkspaceId: null,
      },
    ])

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'workflow_not_found' })

    expect(sendEmailSpy).not.toHaveBeenCalled()
  })

  it('caps the fan-out at 20 recipients', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    queueTableRows(schemaMock.user, [CREATOR])
    getUsersWithPermissionsMock.mockResolvedValue(
      Array.from({ length: 40 }, (_, i) => admin(`admin-${i}@example.com`))
    )

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'consecutive_failures' })

    expect(sendEmailSpy).toHaveBeenCalledTimes(20)
    expect(sendEmailSpy).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'creator@example.com' })
    )
  })

  it('keeps sending after one recipient fails', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    queueTableRows(schemaMock.user, [CREATOR])
    getUsersWithPermissionsMock.mockResolvedValue([admin('admin-a@example.com')])
    sendEmailSpy.mockRejectedValueOnce(new Error('smtp down'))

    await notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'consecutive_failures' })

    expect(sendEmailSpy).toHaveBeenCalledTimes(2)
  })

  it('still emails the creator when the admin lookup fails', async () => {
    queueTableRows(schemaMock.workflowSchedule, [WORKFLOW_SCHEDULE_ROW])
    queueTableRows(schemaMock.user, [CREATOR])
    getUsersWithPermissionsMock.mockRejectedValue(new Error('db down'))

    await expect(
      notifyScheduleAutoDisabled({ scheduleId: 's-1', reason: 'consecutive_failures' })
    ).resolves.toBeUndefined()

    expect(sendEmailSpy).toHaveBeenCalledTimes(1)
    expect(sendEmailSpy).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'creator@example.com' })
    )
  })
})
