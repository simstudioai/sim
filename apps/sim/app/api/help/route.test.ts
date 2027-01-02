import { createRouteContext } from '@sim/testing/helpers/http'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)

import { POST } from '@/app/api/help/route'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

function helpRequest(image: File): NextRequest {
  const form = new FormData()
  form.set('subject', 'Something broke')
  form.set('message', 'The canvas stopped loading after an update.')
  form.set('type', 'bug')
  form.set('workspaceId', 'workspace-1')
  form.set('image_0', image)
  return new NextRequest('http://localhost/api/help', { method: 'POST', body: form })
}

describe('POST /api/help', () => {
  beforeEach(() => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'user-1', email: 'person@example.test' },
    })
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
  })

  it('refuses an attachment declared as an image whose bytes are not one', async () => {
    const page = new File(['<!doctype html><script>alert(1)</script>'], 'shot.png', {
      type: 'image/png',
    })

    const response = await POST(helpRequest(page), createRouteContext({}))

    expect(response.status).toBe(400)
    expect(emailMailerMockFns.mockSendEmail).not.toHaveBeenCalled()
  })

  it('forwards a real image under the type and extension its bytes show', async () => {
    const image = new File([PNG], 'screenshot.exe', { type: 'application/octet-stream' })

    const response = await POST(helpRequest(image), createRouteContext({}))

    expect(response.status).toBe(200)
    const [helpEmail] = emailMailerMockFns.mockSendEmail.mock.calls[0]
    expect(helpEmail.attachments).toEqual([
      expect.objectContaining({ filename: 'screenshot.png', contentType: 'image/png' }),
    ])
  })
})
