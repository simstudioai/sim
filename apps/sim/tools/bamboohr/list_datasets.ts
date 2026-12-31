import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRAuthParams, BambooHRListDatasetsResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListDatasetsTool: ToolConfig<
  BambooHRAuthParams,
  BambooHRListDatasetsResponse
> = {
  id: 'bamboohr_list_datasets',
  name: 'BambooHR List Datasets',
  description: 'List the BambooHR reporting datasets you can query.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1_2/datasets'),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      datasets: toArray(toRecord(await response.json()).datasets)
        .map(toRecord)
        .map(({ name, label }) => ({ name: toStringOrNull(name), label: toStringOrNull(label) })),
    },
  }),

  outputs: {
    datasets: {
      type: 'array',
      description: 'Datasets',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Dataset name', nullable: true },
          label: { type: 'string', description: 'Dataset label', nullable: true },
        },
      },
    },
  },
}
