import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdAssignGroupLicenseParams,
  MicrosoftAdAssignGroupLicenseResponse,
} from '@/tools/microsoft_ad/types'
import { buildAssignLicenseBody } from '@/tools/microsoft_ad/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const assignGroupLicenseTool: ToolConfig<
  MicrosoftAdAssignGroupLicenseParams,
  MicrosoftAdAssignGroupLicenseResponse
> = {
  id: 'microsoft_ad_assign_group_license',
  name: 'Assign Azure AD Group License',
  description:
    'Add or remove licenses on a group so every member inherits them (group-based licensing). Microsoft applies the change to members in the background. The signed-in user needs License Administrator, Groups Administrator, User Administrator or Directory Writers.',
  version: '1.0.0',
  effect: 'write',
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
      required: true,
      visibility: 'user-or-llm',
      description: 'Group ID',
    },
    addSkuIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated SKU IDs (GUIDs) of the licenses to assign. Leave empty to only remove licenses.',
    },
    removeSkuIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated SKU IDs (GUIDs) of the licenses to remove. Leave empty to only add licenses.',
    },
    disabledPlanIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated service plan IDs (GUIDs) to disable on every license being assigned',
    },
  },
  request: {
    url: (params) => {
      const groupId = params.groupId?.trim()
      if (!groupId) throw new Error('Group ID is required')
      return microsoftGraphUrl(
        `/v1.0/groups/${safeUrlPathSegment(groupId, 'groupId')}/assignLicense`
      )
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => buildAssignLicenseBody(params),
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdAssignGroupLicenseParams) => {
    return {
      success: true,
      output: {
        accepted: true,
        groupId: params?.groupId ?? '',
      },
    }
  },
  outputs: {
    accepted: {
      type: 'boolean',
      description: 'Whether Microsoft accepted the license change for background processing',
    },
    groupId: { type: 'string', description: 'ID of the group whose licenses changed' },
  },
}
