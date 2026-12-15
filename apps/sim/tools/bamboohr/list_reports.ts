import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRListReportsResponse, BambooHRPageParams } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_PAGINATION_OUTPUT,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
  mapBambooHRPagination,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListReportsTool: ToolConfig<BambooHRPageParams, BambooHRListReportsResponse> =
  {
    id: 'bamboohr_list_reports',
    name: 'BambooHR List Reports',
    description: 'List the saved custom reports in BambooHR.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
    oauth: BAMBOOHR_OAUTH,

    params: {
      ...BAMBOOHR_AUTH_PARAMS,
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
        bambooHRUrl(params, '/api/v1/custom-reports', {
          page: params.page,
          page_size: params.pageSize,
        }),
      method: 'GET',
      headers: bambooHRHeaders,
      retry: BAMBOOHR_READ_RETRY,
    },

    transformResponse: async (response) => {
      const { reports, pagination } = toRecord(await response.json())
      return {
        success: true,
        output: {
          reports: toArray(reports)
            .map(toRecord)
            .map(({ id, name }) => ({ id: bambooHRIdOrNull(id), name: toStringOrNull(name) })),
          pagination: mapBambooHRPagination(pagination),
        },
      }
    },

    outputs: {
      reports: {
        type: 'array',
        description: 'Reports on this page',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Report ID', nullable: true },
            name: { type: 'string', description: 'Report name', nullable: true },
          },
        },
      },
      pagination: BAMBOOHR_PAGINATION_OUTPUT,
    },
  }
