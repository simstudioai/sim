import type {
  MicrosoftAdListDeletedItemsParams,
  MicrosoftAdListDeletedItemsResponse,
} from '@/tools/microsoft_ad/types'
import { MEMBER_OUTPUT_PROPERTIES } from '@/tools/microsoft_ad/types'
import {
  buildGraphCollectionUrl,
  DIRECTORY_OBJECT_MEMBER_SELECT,
  mapDirectoryObjectMember,
} from '@/tools/microsoft_ad/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/** The OData casts `/directory/deletedItems` needs: Graph rejects the bare collection. */
const DELETED_ITEM_CASTS: Record<string, string> = {
  user: 'microsoft.graph.user',
  group: 'microsoft.graph.group',
}

export const listDeletedItemsTool: ToolConfig<
  MicrosoftAdListDeletedItemsParams,
  MicrosoftAdListDeletedItemsResponse
> = {
  id: 'microsoft_ad_list_deleted_items',
  name: 'List Azure AD Deleted Users or Groups',
  description:
    'List users or groups deleted in the last 30 days, which can still be restored in Azure AD (Microsoft Entra ID)',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Microsoft Graph API access token',
    },
    objectType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Which deleted objects to list: "user" (default) or "group"',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of deleted objects to return per page (default 100, max 999)',
    },
    nextLink: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Continuation URL from a previous response's 'nextLink' output, used to fetch the next page of results",
    },
  },
  request: {
    url: (params) => {
      const objectType = params.objectType?.trim() || 'user'
      const cast = DELETED_ITEM_CASTS[objectType]
      if (!cast) throw new Error('Object type must be "user" or "group"')
      if (params.nextLink) return assertGraphNextPageUrlForCollection(params.nextLink, [cast])
      return buildGraphCollectionUrl(`directory/deletedItems/${cast}`, {
        select: `${DIRECTORY_OBJECT_MEMBER_SELECT},deletedDateTime`,
        top: params.top,
      })
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const data = await response.json()
    const deletedItems = (data.value ?? []).map((item: Record<string, unknown>) => ({
      ...mapDirectoryObjectMember(item),
      deletedDateTime: item.deletedDateTime ?? null,
    }))
    return {
      success: true,
      output: {
        deletedItems,
        deletedItemCount: deletedItems.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    deletedItems: {
      type: 'array',
      description: 'Deleted users or groups that can still be restored',
      items: {
        type: 'object',
        properties: {
          ...MEMBER_OUTPUT_PROPERTIES,
          deletedDateTime: { type: 'string', description: 'When the object was deleted' },
        },
      },
    },
    deletedItemCount: { type: 'number', description: 'Number of deleted objects returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
