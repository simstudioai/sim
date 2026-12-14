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

const TEXT_FIELDS = new Set(['short-input', 'long-input', 'code'])

/**
 * What the editor stores for an operation's fields before anyone fills them in: a dropdown's default
 * or first option, and an empty string for text that was typed and cleared.
 */
function untouchedValues(operation: string): Record<string, unknown> {
  const values: Record<string, unknown> = { operation }
  for (const { id, type, options, value, condition, emptyIsValid } of FreshserviceBlock.subBlocks) {
    const shown = typeof condition === 'object' && [condition.value].flat().includes(operation)
    if (!shown) continue
    if (TEXT_FIELDS.has(type) || emptyIsValid) values[id] = ''
    else if (Array.isArray(options)) values[id] = value?.({}) ?? options[0].id
  }
  return values
}

/** Inputs as the executor hands them to a tool: a key the mapper leaves out keeps its stored value. */
function mapped(inputs: Record<string, unknown>): Record<string, unknown> {
  return { ...inputs, ...FreshserviceBlock.tools.config?.params?.(inputs) }
}

type Params = Record<string, unknown>

describe('Freshservice updates from an untouched form', () => {
  it.each([
    {
      operation: 'update_ticket',
      filled: { subject: 'New' },
      expected: { subject: 'New' },
      body: (params: Params) =>
        freshserviceUpdateTicketTool.request.body?.({ ...AUTH, ticketId: '12', ...params }),
    },
    {
      operation: 'update_task',
      filled: { title: 'New' },
      expected: { title: 'New' },
      body: (params: Params) =>
        freshserviceUpdateTaskTool.request.body?.({
          ...AUTH,
          recordId: '1',
          taskId: '2',
          ...params,
        }),
    },
    {
      operation: 'update_requested_item',
      filled: { quantity: '2' },
      expected: { quantity: 2 },
      body: (params: Params) =>
        freshserviceUpdateRequestedItemTool.request.body?.({
          ...AUTH,
          ticketId: '1',
          requestedItemId: '2',
          ...params,
        }),
    },
    {
      operation: 'update_problem',
      filled: { subject: 'New' },
      expected: { subject: 'New' },
      body: (params: Params) =>
        freshserviceUpdateProblemTool.request.body?.({ ...AUTH, problemId: '1', ...params }),
    },
    {
      operation: 'update_change',
      filled: { subject: 'New' },
      expected: { subject: 'New' },
      body: (params: Params) =>
        freshserviceUpdateChangeTool.request.body?.({ ...AUTH, changeId: '1', ...params }),
    },
    {
      operation: 'update_release',
      filled: { subject: 'New' },
      expected: { subject: 'New' },
      body: (params: Params) =>
        freshserviceUpdateReleaseTool.request.body?.({ ...AUTH, releaseId: '1', ...params }),
    },
    {
      operation: 'update_asset',
      filled: { name: 'New' },
      expected: { name: 'New' },
      body: (params: Params) =>
        freshserviceUpdateAssetTool.request.body?.({ ...AUTH, assetId: '1', ...params }),
    },
    {
      operation: 'update_requester',
      filled: { jobTitle: 'New' },
      expected: { job_title: 'New' },
      body: (params: Params) =>
        freshserviceUpdateRequesterTool.request.body?.({ ...AUTH, ...params, requesterId: '1' }),
    },
    {
      operation: 'update_article',
      filled: { articleTitle: 'New' },
      expected: { title: 'New' },
      body: (params: Params) =>
        freshserviceUpdateArticleTool.request.body?.({ ...AUTH, articleId: '1', ...params }),
    },
  ])(
    '$operation sends only the field the user filled in',
    ({ operation, filled, expected, body }) => {
      expect(body(mapped({ ...untouchedValues(operation), ...filled }))).toEqual(expected)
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
  it.each(['file_123', '[{ "name": "cut off'])(
    'passes %s on instead of sending without the file',
    (files) => {
      expect(mapped({ operation: 'reply_to_ticket', files }).files).toBe(files)
    }
  )
})
