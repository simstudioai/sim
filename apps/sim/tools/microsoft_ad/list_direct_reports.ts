import type {
  MicrosoftAdListDirectReportsParams,
  MicrosoftAdListDirectReportsResponse,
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

export const listDirectReportsTool: ToolConfig<
  MicrosoftAdListDirectReportsParams,
  MicrosoftAdListDirectReportsResponse
> = {
  id: 'microsoft_ad_list_direct_reports',
  name: 'List Azure AD Direct Reports',
  description:
    'List the users and contacts who report directly to a user in Azure AD (Microsoft Entra ID)',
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
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'User ID or user principal name of the manager. Required unless continuing from a nextLink.',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of direct reports to return per page (default 100, max 999)',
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
        return assertGraphNextPageUrlForCollection(params.nextLink, ['directReports'])
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return buildGraphCollectionUrl(
        `users/${safeUrlPathSegment(userId, 'userId')}/directReports`,
        {
          select: DIRECTORY_OBJECT_MEMBER_SELECT,
          top: params.top,
        }
      )
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const data = await response.json()
    const directReports = (data.value ?? []).map(mapDirectoryObjectMember)
    return {
      success: true,
      output: {
        directReports,
        directReportCount: directReports.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    directReports: {
      type: 'array',
      description: 'Users and contacts who report directly to the user',
      items: {
        type: 'object',
        properties: MEMBER_OUTPUT_PROPERTIES,
      },
    },
    directReportCount: { type: 'number', description: 'Number of direct reports returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
