import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import { sendPasswordResetEmail } from '@/lib/auth/password-reset-email'

const { mockHasEmailService, mockSendEmail } = emailMailerMockFns

const resetRequest = {
  user: { name: 'Ada', email: 'ada@example.com' },
  url: 'https://sim.example.com/reset-password?token=abc',
}

describe('sendPasswordResetEmail', () => {
  beforeEach(() => {
    mockSendEmail.mockResolvedValue({
      success: true,
      message: 'Email logging successful (no email service configured)',
      data: { id: 'mock-email-id' },
    })
  })

  it('fails when the deployment has no email service, instead of reporting a link was sent', async () => {
    mockHasEmailService.mockReturnValue(false)

    await expect(sendPasswordResetEmail(resetRequest)).rejects.toThrow(/no email service/i)
    expect(mockSendEmail).not.toHaveBeenCalled()
  })

  it('fails when the provider does not deliver', async () => {
    mockHasEmailService.mockReturnValue(true)
    mockSendEmail.mockResolvedValue({ success: false, message: 'provider down' })

    await expect(sendPasswordResetEmail(resetRequest)).rejects.toThrow(/provider down/)
  })

  it('sends the reset link when an email service is configured', async () => {
    mockHasEmailService.mockReturnValue(true)

    await expect(sendPasswordResetEmail(resetRequest)).resolves.toBeUndefined()
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'ada@example.com', emailType: 'transactional' })
    )
  })
})
