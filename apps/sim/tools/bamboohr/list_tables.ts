import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { BambooHRAuthParams, BambooHRListTablesResponse } from '@/tools/bamboohr/types'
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

export const bamboohrListTablesTool: ToolConfig<BambooHRAuthParams, BambooHRListTablesResponse> = {
  id: 'bamboohr_list_tables',
  name: 'BambooHR List Tables',
  description:
    'List the employee tables in the BambooHR account and their columns, including custom tables.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: BAMBOOHR_ERROR_EXTRACTOR,
  oauth: BAMBOOHR_OAUTH,

  params: {
    ...BAMBOOHR_AUTH_PARAMS,
  },

  request: {
    url: (params) => bambooHRUrl(params, '/api/v1/meta/tables'),
    method: 'GET',
    headers: bambooHRHeaders,
    retry: BAMBOOHR_READ_RETRY,
  },

  transformResponse: async (response) => ({
    success: true,
    output: {
      tables: toArray(await response.json())
        .map(toRecord)
        .map((table) => ({
          alias: toStringOrNull(table.alias),
          fields: toArray(table.fields)
            .map(toRecord)
            .map((field) => ({
              id: bambooHRIdOrNull(field.id),
              name: toStringOrNull(field.name),
              alias: toStringOrNull(field.alias),
              type: toStringOrNull(field.type),
            })),
        })),
    },
  }),

  outputs: {
    tables: {
      type: 'array',
      description: 'Employee tables',
      items: {
        type: 'object',
        properties: {
          alias: {
            type: 'string',
            description: 'Table name, the one other operations use',
            nullable: true,
          },
          fields: {
            type: 'array',
            description: 'Columns: id, name, alias, and type',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Field ID', nullable: true },
                name: { type: 'string', description: 'Field name', nullable: true },
                alias: { type: 'string', description: 'Field alias', nullable: true },
                type: { type: 'string', description: 'Field type', nullable: true },
              },
            },
          },
        },
      },
    },
  },
}
