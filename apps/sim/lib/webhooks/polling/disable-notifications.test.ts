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

import { notifyWebhookAutoDisabled } from '@/lib/webhooks/polling/disable-notifications'

const sendEmailSpy = emailMailerMockFns.mockSendEmail
const renderSpy = emailTemplatesMockFns.mockRenderTriggerDisabledEmail

const WEBHOOK_ROW = {
  workflowId: 'wf-1',
  workflowName: 'Inbox triage',
  ownerUserId: 'owner-1',
  workspaceId: 'ws-1',
}

beforeAll(() => {
  urlsMockFns.mockGetBaseUrl.mockReturnValue('https://app.sim.ai')
  renderSpy.mockImplementation(() => Promise.resolve('<html></html>'))
  emailTemplatesMockFns.mockGetEmailSubject.mockImplementation(() => 'A trigger was turned off')
})

afterAll(() => {
  resetDbChainMock()
  resetUrlsMock()
})

describe('notifyWebhookAutoDisabled', () => {
  beforeEach(() => {
    resetDbChainMock()
    sendEmailSpy.mockReset()
    sendEmailSpy.mockImplementation(() => Promise.resolve({ success: true }))
    renderSpy.mockClear()
    permissionsMockFns.mockGetUsersWithPermissions.mockResolvedValue([
      { userId: 'admin-1', email: 'admin@example.com', name: 'Admin', permissionType: 'admin' },
    ])
  })

  it('keeps sending to the rest when one send fails, and never throws', async () => {
    queueTableRows(schemaMock.webhook, [WEBHOOK_ROW])
    queueTableRows(schemaMock.user, [{ email: 'owner@example.com', name: 'Ada' }])
    sendEmailSpy.mockRejectedValueOnce(new Error('mailer down'))

    await expect(
      notifyWebhookAutoDisabled({ webhookId: 'wh-1', reason: 'consecutive_failures' })
    ).resolves.toBeUndefined()

    expect(sendEmailSpy).toHaveBeenCalledTimes(2)
  })
})
