/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { zendeskCreateTicketTool } from '@/tools/zendesk/create_ticket'

const params = {
  email: 'agent@example.com',
  apiToken: 'token',
  subdomain: 'acme',
  subject: 'Printer down',
  description: 'It will not print',
  requesterId: '11111',
}

describe('Zendesk create ticket organization', () => {
  it('files the ticket under the chosen organization', () => {
    expect(
      zendeskCreateTicketTool.request.body?.({ ...params, organizationId: '67890' })
    ).toMatchObject({ ticket: { requester_id: '11111', organization_id: '67890' } })
  })
})
