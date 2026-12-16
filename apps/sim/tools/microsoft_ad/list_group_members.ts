import type {
  MicrosoftAdListGroupMembersParams,
  MicrosoftAdListGroupMembersResponse,
} from '@/tools/microsoft_ad/types'
import { MEMBER_OUTPUT_PROPERTIES } from '@/tools/microsoft_ad/types'
import {
  buildGraphCollectionUrl,
  DIRECTORY_OBJECT_MEMBER_SELECT,
  isTrueFlag,
  mapDirectoryObjectMember,
} from '@/tools/microsoft_ad/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listGroupMembersTool: ToolConfig<
  MicrosoftAdListGroupMembersParams,
  MicrosoftAdListGroupMembersResponse
> = {
  id: 'microsoft_ad_list_group_members',
  name: 'List Azure AD Group Members',
  description: 'List members of a group in Azure AD (Microsoft Entra ID)',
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
    transitive: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Include members of nested groups (transitiveMembers). Defaults to direct members only.',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of members to return (default 100, max 999)',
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
      if (params.nextLink)
        return assertGraphNextPageUrlForCollection(params.nextLink, [
          'members',
          'transitiveMembers',
        ])
      const groupId = params.groupId?.trim()
      if (!groupId) throw new Error('Group ID is required')
      const relationship = isTrueFlag(params.transitive) ? 'transitiveMembers' : 'members'
      return buildGraphCollectionUrl(
        `groups/${safeUrlPathSegment(groupId, 'groupId')}/${relationship}`,
        { select: DIRECTORY_OBJECT_MEMBER_SELECT, top: params.top }
      )
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const data = await response.json()
    const members = (data.value ?? []).map(mapDirectoryObjectMember)
    return {
      success: true,
      output: {
        members,
        memberCount: members.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    members: {
      type: 'array',
      description: 'List of group members',
      items: {
        type: 'object',
        properties: MEMBER_OUTPUT_PROPERTIES,
      },
    },
    memberCount: { type: 'number', description: 'Number of members returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
