import { describe, expect, it } from 'vitest'
import { brevoCreateContactTool } from '@/tools/brevo/create_contact'
import { brevoCreateTemplateTool } from '@/tools/brevo/create_template'
import { brevoGetListTool } from '@/tools/brevo/get_list'
import { brevoImportContactsTool } from '@/tools/brevo/import_contacts'
import { brevoListEmailCampaignsTool } from '@/tools/brevo/list_email_campaigns'
import { brevoListEmailEventsTool } from '@/tools/brevo/list_email_events'
import { brevoRemoveContactsFromListTool } from '@/tools/brevo/remove_contacts_from_list'
import { brevoUpdateContactTool } from '@/tools/brevo/update_contact'

const accessToken = 'key'

function bodyOf<P>(tool: { request: { body?: (params: P) => unknown } }, params: P): unknown {
  const body = tool.request.body
  if (!body) throw new Error('tool has no body')
  return body(params)
}

function urlOf<P>(tool: { request: { url: string | ((params: P) => string) } }, params: P): string {
  const { url } = tool.request
  return typeof url === 'string' ? url : url(params)
}

describe('Brevo request guards', () => {
  it('refuses to empty a whole list when contacts to remove are also given', () => {
    const params = { accessToken, listId: '7', all: true, emails: 'a@example.com' }
    expect(() => bodyOf(brevoRemoveContactsFromListTool, params)).toThrow(/not both/)
    expect(
      bodyOf(brevoRemoveContactsFromListTool, { accessToken, listId: '7', all: true })
    ).toEqual({ all: true })
  })

  it('refuses a contact update that would send an empty body', () => {
    expect(() =>
      bodyOf(brevoUpdateContactTool, { accessToken, identifier: 'a@example.com', forceMerge: true })
    ).toThrow(/at least one field/)
  })

  it('refuses one date of a pair before calling Brevo', () => {
    expect(() =>
      urlOf(brevoGetListTool, { accessToken, listId: '7', startDate: '2026-01-01T00:00:00.000Z' })
    ).toThrow(/together/)
  })

  it('refuses days together with a date range', () => {
    expect(() =>
      urlOf(brevoListEmailEventsTool, {
        accessToken,
        days: 7,
        startDate: '2026-01-01',
        endDate: '2026-01-31',
      })
    ).toThrow(/not both/)
  })

  it('refuses a date range on campaigns of a status other than sent', () => {
    const dates = { startDate: '2026-01-01T00:00:00.000Z', endDate: '2026-01-31T00:00:00.000Z' }
    expect(() =>
      urlOf(brevoListEmailCampaignsTool, { accessToken, status: 'draft', ...dates })
    ).toThrow(/sent campaigns only/)
    expect(urlOf(brevoListEmailCampaignsTool, { accessToken, status: 'sent', ...dates })).toContain(
      'startDate='
    )
  })

  it('refuses blocked senders on a create that cannot apply them', () => {
    const params = { accessToken, email: 'a@example.com', smtpBlacklistSender: 'b@example.com' }
    expect(() => bodyOf(brevoCreateContactTool, params)).toThrow(/updateEnabled/)
    expect(bodyOf(brevoCreateContactTool, { ...params, updateEnabled: true })).toMatchObject({
      smtpBlacklistSender: ['b@example.com'],
    })
  })

  it('refuses an import with two sources or erasing without updating', () => {
    const base = { accessToken, listIds: '2', fileUrl: 'https://example.com/c.csv' }
    expect(() =>
      bodyOf(brevoImportContactsTool, { ...base, jsonBody: '[{"email": "a@example.com"}]' })
    ).toThrow(/exactly one/)
    expect(() =>
      bodyOf(brevoImportContactsTool, {
        ...base,
        updateExistingContacts: false,
        emptyContactsAttributes: true,
      })
    ).toThrow(/updateExistingContacts/)
  })

  it('refuses a template given both inline HTML and an HTML URL', () => {
    expect(() =>
      bodyOf(brevoCreateTemplateTool, {
        accessToken,
        templateName: 'Welcome',
        subject: 'Hi',
        senderEmail: 'news@example.com',
        htmlContent: '<p>Hello there</p>',
        htmlUrl: 'https://example.com/email.html',
      })
    ).toThrow(/not both/)
  })
})
