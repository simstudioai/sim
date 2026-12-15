import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import type {
  BambooHRListDatasetFieldOptionsParams,
  BambooHRListDatasetFieldOptionsResponse,
} from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  bambooHRIdOrNull,
  bambooHRJsonHeaders,
  bambooHRUrl,
  parseBambooHRNames,
  parseBambooHRObject,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

function buildBody(params: BambooHRListDatasetFieldOptionsParams): Record<string, unknown> {
  const fields = parseBambooHRNames(params.fields)
  if (fields.length === 0) throw new Error('Name at least one dataset field')
  const filters = parseBambooHRObject(params.optionFilters, 'Option Filters')
  const dependentFields = parseBambooHRObject(params.dependentFields, 'Dependent Fields')
  return {
    fields,
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
    ...(Object.keys(dependentFields).length > 0 ? { dependentFields } : {}),
  }
}

export const bamboohrListDatasetFieldOptionsTool: ToolConfig<
  BambooHRListDatasetFieldOptionsParams,
  BambooHRListDatasetFieldOptionsResponse
> = {
  id: 'bamboohr_list_dataset_field_options',
  name: 'BambooHR List Dataset Field Options',
  description:
    'List the values a BambooHR dataset field can take, to use as filter values in Query Dataset.',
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
    fields: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Comma-separated dataset field names from List Dataset Fields, such as jobInformationDepartment. Employee field aliases such as department are not dataset field names, and BambooHR can answer an unknown name with a server error',
    },
    optionFilters: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only return options that exist for matching employees, as {"match": "all", "filters": [{"field": "status", "operator": "includes", "value": ["Active"]}]}. match is all or any',
    },
    dependentFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'For a requested field whose options depend on another field, that field and its chosen value, keyed by the requested field name: {"<requested field>": [{"field": "<other field>", "value": "<value>"}]}',
    },
  },

  request: {
    url: (params) =>
      bambooHRUrl(
        params,
        `/api/v1_2/datasets/${safeUrlPathSegment(params.dataset, 'dataset')}/field-options`
      ),
    method: 'POST',
    headers: bambooHRJsonHeaders,
    body: buildBody,
  },

  transformResponse: async (response) => {
    const body = toRecord(await response.json())
    return {
      success: true,
      output: {
        options: Object.fromEntries(
          Object.entries(body).map(([field, options]) => [
            field,
            toArray(options)
              .filter(isRecordLike)
              .map((option) => ({
                id: bambooHRIdOrNull(option.id),
                value: toStringOrNull(option.value),
              })),
          ])
        ),
      },
    }
  },

  outputs: {
    options: {
      type: 'json',
      description: 'Allowed values by field name, each a list of {id, value}',
    },
  },
}
