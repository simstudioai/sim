import type { RipplingListWorkerChangeFieldsParams } from '@/tools/rippling/types'
import { WORKER_CHANGE_FIELD_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import { cursorQuery, nextCursorFromLink, pickOutputFields } from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const ripplingListWorkerChangeFieldsTool: ToolConfig<RipplingListWorkerChangeFieldsParams> =
  {
    id: 'rippling_list_worker_change_fields',
    name: 'Rippling List Worker Change Fields',
    description:
      'List the worker fields that can appear in worker change events, with their keys, types, and categories. Beta: needs the Worker Changes API entitlement from Rippling and the worker-change-fields.read scope.',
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
      cursor: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Pagination cursor: the nextCursor output of the previous page',
      },
    },
    request: {
      url: (params) =>
        `https://rest.ripplingapis.com/worker-change-fields/${cursorQuery(params.cursor)}`,
      method: 'GET',
      headers: (params) => ({
        Authorization: `Bearer ${params.apiKey}`,
        Accept: 'application/json',
      }),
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
          workerChangeFields: results.map((item: Record<string, unknown>) =>
            pickOutputFields(item, WORKER_CHANGE_FIELD_OUTPUT_PROPERTIES)
          ),
          totalCount: results.length,
          nextLink: (data.next_link as string) ?? null,
          nextCursor: nextCursorFromLink(data.next_link),
        },
      }
    },
    outputs: {
      workerChangeFields: {
        type: 'array',
        description: 'Fields that can appear in worker change events',
        items: { type: 'object', properties: WORKER_CHANGE_FIELD_OUTPUT_PROPERTIES },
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
