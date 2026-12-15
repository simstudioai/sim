import { queueTableRows, resetDbChainMock, schemaMock, urlsMockFns } from '@sim/testing'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock, emailTemplatesMockFns } from '@sim/testing/mocks/email-templates.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { redisConfigMockFns, resetRedisConfigMock } from '@sim/testing/mocks/redis-config.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

import { notifyDeprecatedModelUsed } from '@/lib/workflows/notifications/deprecated-model'

const sendEmailSpy = emailMailerMockFns.mockSendEmail
const acquireLockMock = redisConfigMockFns.mockAcquireLock
const extendLockMock = redisConfigMockFns.mockExtendLock
const releaseLockMock = redisConfigMockFns.mockReleaseLock

const WORKFLOW_ROW = { name: 'Support triage', userId: 'owner-1', workspaceId: 'ws-1' }
const OWNER = { email: 'owner@example.com', name: 'Ada' }
const NOTICE = { workflowId: 'wf-1', model: 'claude-sonnet-4-5', successor: 'claude-sonnet-4-6' }

describe('notifyDeprecatedModelUsed', () => {
  beforeEach(() => {
    resetDbChainMock()
    resetRedisConfigMock()
    sendEmailSpy.mockReset().mockResolvedValue({ success: true })
    emailTemplatesMockFns.mockRenderDeprecatedModelEmail.mockResolvedValue('<html></html>')
    urlsMockFns.mockGetBaseUrl.mockReturnValue('https://app.sim.ai')
    permissionsMockFns.mockGetUsersWithPermissions.mockResolvedValue([
      { userId: 'u-a', email: 'admin@example.com', name: 'Admin', permissionType: 'admin' },
      { userId: 'u-w', email: 'writer@example.com', name: 'Writer', permissionType: 'write' },
    ])
  })

  it('emails the owner and workspace admins once the notice is claimed', async () => {
    queueTableRows(schemaMock.workflow, [WORKFLOW_ROW])
    queueTableRows(schemaMock.user, [OWNER])

    await notifyDeprecatedModelUsed(NOTICE)

    expect(sendEmailSpy.mock.calls.map(([options]) => (options as { to: string }).to)).toEqual([
      'owner@example.com',
      'admin@example.com',
    ])
    expect(extendLockMock).toHaveBeenCalledWith(
      'deprecated-model-notice:v1:wf-1:claude-sonnet-4-5',
      expect.any(String),
      30 * 24 * 60 * 60
    )
    expect(releaseLockMock).not.toHaveBeenCalled()
  })

  it('releases the claim so a later run retries when no email is delivered', async () => {
    queueTableRows(schemaMock.workflow, [WORKFLOW_ROW])
    queueTableRows(schemaMock.user, [OWNER])
    sendEmailSpy.mockResolvedValue({ success: false, message: 'provider down' })

    await notifyDeprecatedModelUsed(NOTICE)

    expect(releaseLockMock).toHaveBeenCalledWith(
      'deprecated-model-notice:v1:wf-1:claude-sonnet-4-5',
      acquireLockMock.mock.calls[0][1]
    )
    expect(extendLockMock).not.toHaveBeenCalled()
  })

  it('keeps the monthly claim when only some recipients were reached', async () => {
    queueTableRows(schemaMock.workflow, [WORKFLOW_ROW])
    queueTableRows(schemaMock.user, [OWNER])
    sendEmailSpy
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false, message: 'provider down' })

    await notifyDeprecatedModelUsed(NOTICE)

    expect(extendLockMock).toHaveBeenCalledTimes(1)
    expect(releaseLockMock).not.toHaveBeenCalled()
  })

  it('re-claims the month when the sending claim lapsed mid-send', async () => {
    queueTableRows(schemaMock.workflow, [WORKFLOW_ROW])
    queueTableRows(schemaMock.user, [OWNER])
    extendLockMock.mockResolvedValue(false)

    await notifyDeprecatedModelUsed(NOTICE)

    expect(acquireLockMock).toHaveBeenLastCalledWith(
      'deprecated-model-notice:v1:wf-1:claude-sonnet-4-5',
      acquireLockMock.mock.calls[0][1],
      30 * 24 * 60 * 60
    )
  })

  it('sends nothing while an earlier notice for the same workflow and model is live', async () => {
    acquireLockMock.mockResolvedValue(false)
    queueTableRows(schemaMock.workflow, [WORKFLOW_ROW])

    await notifyDeprecatedModelUsed(NOTICE)

    expect(sendEmailSpy).not.toHaveBeenCalled()
  })

  it('never throws into the model call when Redis fails', async () => {
    acquireLockMock.mockRejectedValue(new Error('redis down'))

    await expect(notifyDeprecatedModelUsed(NOTICE)).resolves.toBeUndefined()
    expect(sendEmailSpy).not.toHaveBeenCalled()
  })

  it('releases the claim without an error when the workflow no longer exists', async () => {
    queueTableRows(schemaMock.workflow, [])

    await notifyDeprecatedModelUsed(NOTICE)

    expect(sendEmailSpy).not.toHaveBeenCalled()
    expect(releaseLockMock).toHaveBeenCalled()
    expect(getMockLogger('DeprecatedModelNotifications').error).not.toHaveBeenCalled()
  })
})
