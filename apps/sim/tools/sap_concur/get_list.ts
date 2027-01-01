import type { GetListParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getListTool: InternalToolConfig<GetListParams, SapConcurResponse> = {
  id: 'sap_concur_get_list',
  name: 'SAP Concur Get List',
  description: 'Get a single custom list (GET /list/v4/lists/{listId}).',
  version: '1.0.0',
  effect: 'read',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'List ID',
    },
  },
  operation: {
    input: (params) => ({
      ...baseSapConcurInput(params),
      path: `/list/v4/lists/${safeUrlPathSegment(params.listId, 'listId')}`,
      method: 'GET',
    }),
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description: 'List detail payload',
      properties: {
        id: { type: 'string', description: 'Unique identifier (UUID) of the list', optional: true },
        value: { type: 'string', description: 'Name of the list', optional: true },
        levelCount: {
          type: 'number',
          description: 'Number of levels in the list',
          optional: true,
        },
        searchCriteria: {
          type: 'string',
          description: 'Search attribute (TEXT or CODE)',
          optional: true,
        },
        displayFormat: {
          type: 'string',
          description: 'Display order ((CODE) TEXT or TEXT (CODE))',
          optional: true,
        },
        category: {
          type: 'json',
          description: 'List category',
          optional: true,
          properties: {
            id: { type: 'string', description: 'Category UUID', optional: true },
            type: { type: 'string', description: 'Category type', optional: true },
          },
        },
        isReadOnly: {
          type: 'boolean',
          description: 'Whether the list is read-only',
          optional: true,
        },
        isDeleted: {
          type: 'boolean',
          description: 'Whether the list has been deleted',
          optional: true,
        },
        managedBy: {
          type: 'string',
          description: 'Identifier of the managing application or service',
          optional: true,
        },
        externalThreshold: {
          type: 'number',
          description: 'Threshold from where the level starts being external',
          optional: true,
        },
      },
    },
  },
}
