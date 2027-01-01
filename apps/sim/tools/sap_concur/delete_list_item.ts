import type { DeleteListItemParams, SapConcurResponse } from '@/tools/sap_concur/types'
import {
  baseSapConcurInput,
  SAP_CONCUR_AUTH_PARAMS,
  transformSapConcurResponse,
} from '@/tools/sap_concur/utils'
import type { InternalToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteListItemTool: InternalToolConfig<DeleteListItemParams, SapConcurResponse> = {
  id: 'sap_concur_delete_list_item',
  name: 'SAP Concur Delete List Item',
  description:
    'Delete a list item. Without listId it is removed from every list that contains it, along with its children (DELETE /list/v4/items/{itemId}); with listId it is removed from that one list only (DELETE /list/v4/lists/{listId}/items/{itemId}).',
  version: '1.0.0',
  effect: 'write',
  params: {
    ...SAP_CONCUR_AUTH_PARAMS,
    itemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'List item UUID',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Optional list UUID. When set, the item is removed from this list only, so an item shared with other lists stays in them.',
    },
  },
  operation: {
    input: (params) => {
      const itemSegment = safeUrlPathSegment(params.itemId, 'itemId')
      const listId = typeof params.listId === 'string' ? params.listId.trim() : params.listId
      return {
        ...baseSapConcurInput(params),
        path: listId
          ? `/list/v4/lists/${safeUrlPathSegment(listId, 'listId')}/items/${itemSegment}`
          : `/list/v4/items/${itemSegment}`,
        method: 'DELETE',
      }
    },
  },
  transformResponse: transformSapConcurResponse,
  outputs: {
    status: { type: 'number', description: 'HTTP status code returned by Concur' },
    data: {
      type: 'json',
      description:
        'Empty body on success (HTTP 204 No Content). Error details when status is non-2xx',
    },
  },
}
