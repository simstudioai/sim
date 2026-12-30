import { expectLinearGrowth } from '@sim/testing/helpers/scaling'
import { describe, expect, it } from 'vitest'
import { formatEmailAsMessage } from '@/lib/mothership/inbox/format'
import type { InboxTask } from '@/lib/mothership/inbox/types'

function htmlEmail(bodyHtml: string): InboxTask {
  return {
    id: 'task-1',
    workspaceId: 'workspace-1',
    fromEmail: 'ada@example.com',
    senderAuthenticated: true,
    fromName: null,
    subject: '(no subject)',
    bodyPreview: null,
    bodyText: null,
    bodyHtml,
    emailMessageId: null,
    inReplyTo: null,
    responseMessageId: null,
    agentmailMessageId: null,
    status: 'received',
    chatId: null,
    triggerJobId: null,
    resultSummary: null,
    errorMessage: null,
    rejectionReason: null,
    hasAttachments: false,
    ccRecipients: null,
    createdAt: new Date(0),
    processingStartedAt: null,
    completedAt: null,
  }
}

describe('formatEmailAsMessage', () => {
  it.each([
    ['tags', '<'],
    ['style elements', '<style>'],
    ['script elements', '<script>'],
  ])('reads an HTML email of unclosed %s in linear time', (_name, unit) => {
    expectLinearGrowth((n) => {
      const task = htmlEmail(unit.repeat(n))
      return () => formatEmailAsMessage(task)
    }, 1000)
  })

  it('keeps the text after openers that never close', () => {
    const html = '<style>p {}</style><p>Done?</p><script>x()</script><script><b>Yes</b> <style'
    expect(formatEmailAsMessage(htmlEmail(html))).toBe('Done?\n\nYes <style')
  })
})
