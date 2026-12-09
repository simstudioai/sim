import { describe, expect, it } from 'vitest'
import { zohoDeskUpdateTicketTool } from '@/tools/zoho_desk/update_ticket'

describe('zohoDeskUpdateTicketTool request body', () => {
  const base = { accessToken: 'tok', orgId: '700', ticketId: '123' }
  const buildBody = zohoDeskUpdateTicketTool.request.body as (p: Record<string, unknown>) => unknown

  // The workflow serializer initializes every untouched subBlock to `null` (not
  // `undefined`) and writes those nulls into tool params, so this is the shape
  // the block actually produces. A status-only edit must not post `subject: null` and blank the ticket.
  it('drops untouched fields that arrive as null from the serializer', () => {
    const serializedParams = {
      ...base,
      subject: null,
      status: 'Closed',
      priority: null,
      assigneeId: null,
      departmentId: null,
      category: null,
      subCategory: null,
      dueDate: null,
      description: null,
      resolution: null,
      classification: null,
      customFields: null,
    }
    expect(buildBody(serializedParams)).toEqual({ status: 'Closed' })
  })

  // Zoho documents "" as its clear-a-field idiom (its own PATCH sample carries
  // `"classification": ""`), so an emptied box must reach the API rather than be
  // collapsed into "leave unchanged" - otherwise no scalar field is clearable.
  it('forwards an empty string so a field can be cleared', () => {
    expect(buildBody({ ...base, status: 'Closed', classification: '' })).toEqual({
      status: 'Closed',
      classification: '',
    })
  })

  // The empty-PATCH guard must be reachable from the real serializer shape.
  it('throws when every updatable field is null', () => {
    expect(() => buildBody({ ...base, subject: null, status: null, priority: null })).toThrow(
      /no fields to update/i
    )
  })
})
