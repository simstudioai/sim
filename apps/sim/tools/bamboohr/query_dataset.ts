import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRQueryDatasetParams,
  BambooHRQueryDatasetResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_PAGINATION_OUTPUT,
  BAMBOOHR_READ_RETRY,
  bambooHRJsonHeaders,
  bambooHRUrl,
  parseBambooHRNames,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bamboohrQueryDatasetTool: ToolConfig<
  BambooHRQueryDatasetParams,
  BambooHRQueryDatasetResponse
> = {
  id: 'bamboohr_query_dataset',
  name: 'BambooHR Query Dataset',
  description:
    'Query a BambooHR reporting dataset for chosen fields across many employees, with filters such as upcoming hire dates.',
  version: '1.0.0',
  effect: 'read',
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    dataset: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Dataset name from List Datasets, such as employee',
    },
    fields: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Fields to return, comma-separated, named as in List Dataset Fields. Only name what you need: values appear in run logs',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "OData filter using only and, or only or, such as status eq 'Active' and hireDate ge duration'-P30D'",
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort rules such as lastName asc, hireDate desc. Each field must also be in Fields',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rows per page, up to 1000. Defaults to 100',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(params, `/api/v2/datasets/${safeUrlPathSegment(params.dataset, 'dataset')}/data`),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: (params) => ({
      fields: parseBambooHRNames(params.fields),
      ...(params.filter?.trim() ? { filter: params.filter.trim() } : {}),
      ...(params.orderBy?.trim() ? { orderBy: params.orderBy.trim() } : {}),
      ...(params.page ? { page: params.page } : {}),
      ...(params.pageSize ? { pageSize: params.pageSize } : {}),
    }),
    /** A read, though a POST, so it is safe to send again. */
    retry: { ...BAMBOOHR_READ_RETRY, retryIdempotentOnly: false },
  },

  transformResponse: async (response) => {
    const { data, meta } = toRecord(await response.json())
    const { page, totalPages, totalItems } = toRecord(meta)
    return {
      success: true,
      output: {
        rows: toArray(data)
          .map(toRecord)
          .map((row) => ({
            fields: toRecord(row.fields),
            restrictedFields: toArray(row._restrictedFields).map(String),
          })),
        pagination: {
          page: toNumberOrNull(page),
          totalPages: toNumberOrNull(totalPages),
          totalItems: toNumberOrNull(totalItems),
        },
      },
    }
  },

  outputs: {
    rows: {
      type: 'array',
      description: 'Rows on this page',
      items: {
        type: 'object',
        properties: {
          fields: { type: 'json', description: 'Values by field name' },
          restrictedFields: {
            type: 'array',
            description: 'Fields your BambooHR access hides in this row',
            items: { type: 'string' },
          },
        },
      },
    },
    pagination: BAMBOOHR_PAGINATION_OUTPUT,
  },
}
