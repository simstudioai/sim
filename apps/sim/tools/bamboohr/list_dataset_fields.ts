import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListDatasetFieldsParams,
  BambooHRListDatasetFieldsResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_PAGINATION_OUTPUT,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRUrl,
  mapBambooHRPagination,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const bamboohrListDatasetFieldsTool: ToolConfig<
  BambooHRListDatasetFieldsParams,
  BambooHRListDatasetFieldsResponse
> = {
  id: 'bamboohr_list_dataset_fields',
  name: 'BambooHR List Dataset Fields',
  description: 'List the fields of a BambooHR dataset.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
    dataset: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Dataset name from List Datasets, such as employee',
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
      bambooHRUrl(
        params,
        `/api/v1_2/datasets/${safeUrlPathSegment(params.dataset, 'dataset')}/fields`,
        {
          page: params.page,
          page_size: params.pageSize,
        }
      ),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => {
    const { fields, pagination } = toRecord(await response.json())
    return {
      success: true,
      output: {
        fields: toArray(fields)
          .map(toRecord)
          .map(({ name, label, parentType, parentName, entityName }) => ({
            name: toStringOrNull(name),
            label: toStringOrNull(label),
            parentType: toStringOrNull(parentType),
            parentName: toStringOrNull(parentName),
            entityName: toStringOrNull(entityName),
          })),
        pagination: mapBambooHRPagination(pagination),
      },
    }
  },

  outputs: {
    fields: {
      type: 'array',
      description: 'Fields on this page',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Field name', nullable: true },
          label: { type: 'string', description: 'Field label', nullable: true },
          parentType: {
            type: 'string',
            description: 'Type of the section the field belongs to',
            nullable: true,
          },
          parentName: {
            type: 'string',
            description: 'Section the field belongs to',
            nullable: true,
          },
          entityName: {
            type: 'string',
            description: 'Entity the field belongs to',
            nullable: true,
          },
        },
      },
    },
    pagination: BAMBOOHR_PAGINATION_OUTPUT,
  },
}
