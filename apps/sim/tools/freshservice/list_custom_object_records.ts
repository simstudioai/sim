import { toArray, toRecord } from '@sim/utils/object'
import type {
  FreshserviceCustomObjectRecordsResponse,
  FreshserviceListCustomObjectRecordsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNumber,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

/** The `next_page_link` value in a URL, or the value itself when it is not a URL. */
function pageLinkValue(value: string): string | null {
  const query = value.includes('?') ? value.slice(value.indexOf('?') + 1) : ''
  return new URLSearchParams(query).get('next_page_link') ?? (value.includes('?') ? null : value)
}

/**
 * Freshservice takes `next_page_link` to fetch the next page but does not document where a
 * response carries it, so the meta, the body and the `link` header are each read.
 */
function customObjectNextPageLink(
  data: Record<string, unknown>,
  response: Response
): string | null {
  const header = /<([^>]+)>\s*;\s*rel="?next"?/.exec(response.headers.get('link') ?? '')?.[1]
  for (const value of [toRecord(data.meta).next_page_link, data.next_page_link, header]) {
    const link = typeof value === 'string' ? pageLinkValue(value.trim()) : null
    if (link) return link
  }
  return null
}

export const freshserviceListCustomObjectRecordsTool: ToolConfig<
  FreshserviceListCustomObjectRecordsParams,
  FreshserviceCustomObjectRecordsResponse
> = {
  id: 'freshservice_list_custom_object_records',
  name: 'Freshservice List Custom Object Records',
  description: 'List the records of a custom object, optionally filtered by a query.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    customObjectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Custom object ID, from List Custom Objects',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Conditions joined by AND, such as category_dd1 : 'Hardware' AND bo_display_id :> 5. Values are numbers, null or text in single quotes; dates in UTC, such as '2026-01-31T00:00:00Z'",
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of records to return',
    },
    nextPageLink: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextPageLink from the previous call, to get the next page',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/objects/${freshserviceId(params.customObjectId, 'customObjectId')}/records`,
        {
          query: params.query?.trim() || undefined,
          page_size: freshserviceNumber(params.pageSize, 'pageSize'),
          next_page_link: params.nextPageLink?.trim() || undefined,
        }
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    const total = toRecord(data.meta).total_records
    return {
      success: true,
      output: {
        records: toArray(data.records).map((entry) => toRecord(toRecord(entry).data)),
        totalRecords: typeof total === 'number' ? total : null,
        nextPageLink: customObjectNextPageLink(data, response),
      },
    }
  },
  outputs: {
    records: {
      type: 'array',
      description:
        'Records, each a map of field name to value; bo_display_id is the record ID and lookup fields are {id, value}',
      items: { type: 'json' },
    },
    totalRecords: {
      type: 'number',
      description: 'Number of matching records',
      nullable: true,
    },
    nextPageLink: {
      type: 'string',
      description: 'Pass as nextPageLink to get the next page, or null on the last page',
      nullable: true,
    },
  },
}
