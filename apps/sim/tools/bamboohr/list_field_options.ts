import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRAuthParams, BambooHRListFieldOptionsResponse } from '@/tools/bamboohr/types'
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

export const bamboohrListFieldOptionsTool: ToolConfig<
  BambooHRAuthParams,
  BambooHRListFieldOptionsResponse
> = {
  id: 'bamboohr_list_field_options',
  name: 'BambooHR List Field Options',
  description:
    'List the allowed values of every BambooHR list field, such as departments, job titles, and locations.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1/meta/lists'),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      lists: toArray(await response.json())
        .map(toRecord)
        .map((list) => ({
          fieldId: bambooHRIdOrNull(list.fieldId),
          name: toStringOrNull(list.name),
          alias: toStringOrNull(list.alias),
          multiple: list.multiple === 'yes',
          options: toArray(list.options)
            .map(toRecord)
            .map((option) => ({
              id: bambooHRIdOrNull(option.id),
              name: toStringOrNull(option.name),
              archived: option.archived === 'yes',
            })),
        })),
    },
  }),

  outputs: {
    lists: {
      type: 'array',
      description: 'List fields',
      items: {
        type: 'object',
        properties: {
          fieldId: { type: 'string', description: 'Field ID', nullable: true },
          name: { type: 'string', description: 'Field name', nullable: true },
          alias: { type: 'string', description: 'Field alias', nullable: true },
          multiple: { type: 'boolean', description: 'Whether the field can hold several values' },
          options: {
            type: 'array',
            description: 'Allowed values',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Option ID', nullable: true },
                name: { type: 'string', description: 'Option name', nullable: true },
                archived: { type: 'boolean', description: 'Whether the option is archived' },
              },
            },
          },
        },
      },
    },
  },
}
