import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRGetReportParams, BambooHRGetReportResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_OAUTH,
  BAMBOOHR_PAGINATION_OUTPUT,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRId,
  bambooHRUrl,
  mapBambooHRPagination,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrGetReportTool: ToolConfig<BambooHRGetReportParams, BambooHRGetReportResponse> =
  {
    id: 'bamboohr_get_report',
    name: 'BambooHR Get Report',
    description:
      'Run a saved BambooHR report and get its rows. Every field saved in the report is returned and appears in run logs.',
    version: '1.0.0',
    effect: 'read',
    oauth: BAMBOOHR_OAUTH,

    params: {
      ...BAMBOOHR_AUTH_PARAMS,
      reportId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Report ID from List Reports',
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
        description: 'Items per page, up to 1000. Defaults to 500',
      },
    },

    request: {
      url: (params) =>
        bambooHRUrl(params, `/api/v1/custom-reports/${bambooHRId(params.reportId, 'Report ID')}`, {
          page: params.page,
          page_size: params.pageSize,
        }),
      method: 'GET',
      headers: bambooHRHeaders,
      retry: BAMBOOHR_READ_RETRY,
    },

    transformResponse: async (response) => {
      const { fields, data, pagination } = toRecord(await response.json())
      return {
        success: true,
        output: {
          fields: toArray(fields)
            .map(toRecord)
            .map(({ name, label }) => ({
              name: toStringOrNull(name),
              label: toStringOrNull(label),
            })),
          rows: toArray(data).map(toRecord),
          pagination: mapBambooHRPagination(pagination),
        },
      }
    },

    outputs: {
      fields: {
        type: 'array',
        description: 'Report columns',
        items: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: 'Field name, the key on each row',
              nullable: true,
            },
            label: { type: 'string', description: 'Column label', nullable: true },
          },
        },
      },
      rows: {
        type: 'array',
        description: 'Report rows on this page, keyed by field name',
        items: { type: 'object', open: true },
      },
      pagination: BAMBOOHR_PAGINATION_OUTPUT,
    },
  }
