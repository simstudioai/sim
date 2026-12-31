import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRAuthParams, BambooHRListFieldsResponse } from '@/tools/bamboohr/types'
import {
  BAMBOOHR_AUTH_PARAMS,
  BAMBOOHR_ERROR_EXTRACTOR,
  BAMBOOHR_OAUTH,
  BAMBOOHR_READ_RETRY,
  bambooHRHeaders,
  bambooHRIdOrNull,
  bambooHRUrl,
} from '@/tools/bamboohr/utils'
import type { ToolConfig } from '@/tools/types'

export const bamboohrListFieldsTool: ToolConfig<BambooHRAuthParams, BambooHRListFieldsResponse> = {
  id: 'bamboohr_list_fields',
  name: 'BambooHR List Fields',
  description: 'List every employee field in the BambooHR account, including custom fields.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1/meta/fields'),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      fields: toArray(await response.json())
        .map(toRecord)
        .map((field) => ({
          id: bambooHRIdOrNull(field.id),
          name: toStringOrNull(field.name),
          alias: toStringOrNull(field.alias),
          type: toStringOrNull(field.type),
          deprecated: field.deprecated === true,
        })),
    },
  }),

  outputs: {
    fields: {
      type: 'array',
      description: 'Employee fields',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Field ID', nullable: true },
          name: { type: 'string', description: 'Field name', nullable: true },
          alias: {
            type: 'string',
            description: 'Field alias, the name other operations use',
            nullable: true,
          },
          type: { type: 'string', description: 'Field type', nullable: true },
          deprecated: { type: 'boolean', description: 'Whether BambooHR has deprecated the field' },
        },
      },
    },
  },
}
