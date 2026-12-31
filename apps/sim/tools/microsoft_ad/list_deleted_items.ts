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

/**
 * The OData cast `/directory/deletedItems` needs (Graph rejects the bare collection) and the
 * properties to select: `userPrincipalName` exists only on users, so a group query must omit it.
 */
const DELETED_ITEM_TYPES: Record<string, { cast: string; select: string }> = {
  user: {
    cast: 'microsoft.graph.user',
    select: `${DIRECTORY_OBJECT_MEMBER_SELECT},deletedDateTime`,
  },
  group: { cast: 'microsoft.graph.group', select: 'id,displayName,mail,deletedDateTime' },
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
      const objectType = params.objectType?.trim()
      if (params.nextLink) {
        const casts = objectType
          ? [DELETED_ITEM_TYPES[objectType]?.cast].filter((cast): cast is string => Boolean(cast))
          : Object.values(DELETED_ITEM_TYPES).map((type) => type.cast)
        if (casts.length === 0) throw new Error('Object type must be "user" or "group"')
        return assertGraphNextPageUrlForCollection(params.nextLink, casts)
      }
      const type = DELETED_ITEM_TYPES[objectType || 'user']
      if (!type) throw new Error('Object type must be "user" or "group"')
      return buildGraphCollectionUrl(`directory/deletedItems/${type.cast}`, {
        select: type.select,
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
