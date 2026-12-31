import type { RipplingListWorkerChangesParams } from '@/tools/rippling/types'
import { WORKER_CHANGE_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import { nextCursorFromLink, pickOutputFields, workerChangesFilter } from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const ripplingListWorkerChangesTool: ToolConfig<RipplingListWorkerChangesParams> = {
  id: 'rippling_list_worker_changes',
  name: 'Rippling List Worker Changes',
  description:
    'List worker change events (hires, field changes, scheduled changes, offboardings), optionally only those saved since a time. Beta: needs the Worker Changes API entitlement from Rippling and the worker-changes.read scope.',
  version: '1.0.0',
  effect: 'read',
  oauth: RIPPLING_CREDENTIAL_OAUTH,
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Rippling API key',
    },
    since: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only events Rippling saved or approved at or after this ISO 8601 date-time (applied_on, UTC when no offset is given)',
    },
    workerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only events for this worker ID',
    },
    eventType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only events of this type: HIRE, CHANGE, SCHEDULED_CHANGE, OFFBOARD, SCHEDULED_OFFBOARD, IMPORT, UNDO, or EFFECTIVE_DATE_AMENDMENT',
    },
    fieldKey: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only events that changed this field (a field_key from List Worker Change Fields, e.g. title)',
    },
    expand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated objects to expand: worker, changed_by',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination cursor: the nextCursor output of the previous page',
    },
  },
  request: {
    url: (params) => {
      const query = new URLSearchParams()
      const filter = workerChangesFilter(params)
      if (filter) query.set('filter', filter)
      if (params.expand) query.set('expand', params.expand)
      if (params.cursor) query.set('cursor', params.cursor)
      const qs = query.toString()
      return `https://rest.ripplingapis.com/worker-changes/${qs ? `?${qs}` : ''}`
    },
    method: 'GET',
    headers: (params) => ({ Authorization: `Bearer ${params.apiKey}`, Accept: 'application/json' }),
  },
  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Rippling API error (${response.status}): ${errorText}`)
    }
    const data = await response.json()
    const results = data.results ?? []
    return {
      success: true,
      output: {
        workerChanges: results.map((item: Record<string, unknown>) => ({
          ...pickOutputFields(item, WORKER_CHANGE_OUTPUT_PROPERTIES),
          changes: Array.isArray(item.changes) ? item.changes : [],
        })),
        totalCount: results.length,
        nextLink: (data.next_link as string) ?? null,
        nextCursor: nextCursorFromLink(data.next_link),
      },
    }
  },
  outputs: {
    workerChanges: {
      type: 'array',
      description: 'Worker change events',
      items: { type: 'object', properties: WORKER_CHANGE_OUTPUT_PROPERTIES },
    },
    totalCount: { type: 'number', description: 'Number of items returned' },
    nextLink: { type: 'string', description: 'Link to next page of results', optional: true },
    nextCursor: {
      type: 'string',
      description:
        'Cursor for the next page; pass it back as the cursor param (null on the last page)',
      optional: true,
      nullable: true,
    },
  },
}
