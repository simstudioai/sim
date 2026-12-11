import type {
  MicrosoftAdListGroupOwnersParams,
  MicrosoftAdListGroupOwnersResponse,
} from '@/tools/microsoft_ad/types'
import { MEMBER_OUTPUT_PROPERTIES } from '@/tools/microsoft_ad/types'
import {
  buildGraphCollectionUrl,
  DIRECTORY_OBJECT_MEMBER_SELECT,
  mapDirectoryObjectMember,
} from '@/tools/microsoft_ad/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listGroupOwnersTool: ToolConfig<
  MicrosoftAdListGroupOwnersParams,
  MicrosoftAdListGroupOwnersResponse
> = {
  id: 'microsoft_ad_list_group_owners',
  name: 'List Azure AD Group Owners',
  description: 'List the owners of a group in Azure AD (Microsoft Entra ID)',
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
    groupId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Group ID. Not needed when Next Page is provided to fetch a later page.',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of owners to return (default 100, max 999)',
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
      if (params.nextLink) return assertGraphNextPageUrlForCollection(params.nextLink, ['owners'])
      const groupId = params.groupId?.trim()
      if (!groupId) throw new Error('Group ID is required')
      return buildGraphCollectionUrl(`groups/${safeUrlPathSegment(groupId, 'groupId')}/owners`, {
        select: DIRECTORY_OBJECT_MEMBER_SELECT,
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
    const owners = (data.value ?? []).map(mapDirectoryObjectMember)
    return {
      success: true,
      output: {
        owners,
        ownerCount: owners.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    owners: {
      type: 'array',
      description: 'Owners of the group',
      items: {
        type: 'object',
        properties: MEMBER_OUTPUT_PROPERTIES,
      },
    },
    ownerCount: { type: 'number', description: 'Number of owners returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
