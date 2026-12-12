import { describe, expect, it } from 'vitest'
import { FreshserviceBlock } from '@/blocks/blocks/freshservice'
import {
  freshserviceUpdateArticleTool,
  freshserviceUpdateAssetTool,
  freshserviceUpdateChangeTool,
  freshserviceUpdateProblemTool,
  freshserviceUpdateReleaseTool,
  freshserviceUpdateRequestedItemTool,
  freshserviceUpdateRequesterTool,
  freshserviceUpdateTaskTool,
  freshserviceUpdateTicketTool,
} from '@/tools/freshservice'

const AUTH = { accessToken: 'key', domain: 'acme.freshservice.com' }

/** What the editor stores for an operation's dropdowns and comboboxes before anyone touches them. */
function untouchedValues(operation: string): Record<string, unknown> {
  const values: Record<string, unknown> = { operation }
  for (const { id, type, options, value, condition, emptyIsValid } of FreshserviceBlock.subBlocks) {
    if (id === 'operation' || !Array.isArray(options)) continue
    if (type !== 'dropdown' && (type !== 'combobox' || emptyIsValid)) continue
    const shown = typeof condition === 'object' && [condition.value].flat().includes(operation)
    if (shown) values[id] = value?.({}) ?? options[0].id
  }
  return values
}

function mapped(values: Record<string, unknown>): Record<string, unknown> {
  return FreshserviceBlock.tools.config?.params?.(values) ?? values
}

describe('Freshservice updates from an untouched form', () => {
  it('changes only the ticket fields the user filled in', () => {
    const params = mapped({ ...untouchedValues('update_ticket'), ticketId: '12', subject: 'New' })
    const body = freshserviceUpdateTicketTool.request?.body?.({
      ...AUTH,
      ticketId: '12',
      ...params,
    })
    expect(body).toEqual({ subject: 'New' })
  })

  it('does not reopen a task', () => {
    const params = mapped({
      ...untouchedValues('update_task'),
      recordId: '1',
      taskId: '2',
      title: 'New',
    })
    const body = freshserviceUpdateTaskTool.request?.body?.({
      ...AUTH,
      recordId: '1',
      taskId: '2',
      ...params,
    })
    expect(body).toEqual({ title: 'New' })
  })

  it('does not reset the stage of a requested item', () => {
    const params = mapped({ ...untouchedValues('update_requested_item'), quantity: '2' })
    const body = freshserviceUpdateRequestedItemTool.request?.body?.({
      ...AUTH,
      ticketId: '1',
      requestedItemId: '2',
      ...params,
    })
    expect(body).toEqual({ quantity: 2 })
  })
})

describe('Freshservice record updates from an untouched form', () => {
  it.each([
    [
      'update_problem',
      freshserviceUpdateProblemTool,
      { problemId: '1' },
      'subject',
      { subject: 'New' },
    ],
    [
      'update_change',
      freshserviceUpdateChangeTool,
      { changeId: '1' },
      'subject',
      { subject: 'New' },
    ],
    [
      'update_release',
      freshserviceUpdateReleaseTool,
      { releaseId: '1' },
      'subject',
      { subject: 'New' },
    ],
    ['update_asset', freshserviceUpdateAssetTool, { assetId: '1' }, 'name', { name: 'New' }],
    [
      'update_requester',
      freshserviceUpdateRequesterTool,
      { personId: '1' },
      'jobTitle',
      { job_title: 'New' },
    ],
    [
      'update_article',
      freshserviceUpdateArticleTool,
      { articleId: '1' },
      'articleTitle',
      { title: 'New' },
    ],
  ] as const)(
    '%s sends only the field the user filled in',
    (operation, tool, ids, field, expected) => {
      const params = mapped({ ...untouchedValues(operation), ...ids, [field]: 'New' })
      const body = tool.request?.body?.({ ...AUTH, ...params } as never)
      expect(body).toEqual(expected)
    }
  )
})

describe('Freshservice tool calls', () => {
  it.each(['create_task', 'request_approval'])(
    'keeps the record type the model asked for in %s',
    (operation) => {
      const params = FreshserviceBlock.tools.config?.params?.(
        { ...untouchedValues(operation), recordType: 'change', recordId: '5' },
        { operation }
      )
      expect(params?.recordType).toBe('change')
    }
  )
})

describe('Freshservice attachments', () => {
  it('passes a file ID on instead of sending without the file', () => {
    expect(mapped({ operation: 'reply_to_ticket', files: 'file_123' }).files).toBe('file_123')
  })
})
