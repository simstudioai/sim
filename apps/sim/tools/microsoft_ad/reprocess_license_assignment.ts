import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdReprocessLicenseAssignmentParams,
  MicrosoftAdReprocessLicenseAssignmentResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const reprocessLicenseAssignmentTool: ToolConfig<
  MicrosoftAdReprocessLicenseAssignmentParams,
  MicrosoftAdReprocessLicenseAssignmentResponse
> = {
  id: 'microsoft_ad_reprocess_license_assignment',
  name: 'Reprocess Azure AD License Assignment',
  description:
    "Re-apply a user's group-based licenses, for example after fixing a license error or a missing usage location. The signed-in user needs License Administrator, User Administrator or Directory Writers.",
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
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID or user principal name',
    },
  },
  request: {
    url: (params) => {
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return microsoftGraphUrl(
        `/v1.0/users/${safeUrlPathSegment(userId, 'userId')}/reprocessLicenseAssignment`
      )
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const user = await response.json()
    return {
      success: true,
      output: {
        reprocessed: true,
        userId: user.id ?? null,
      },
    }
  },
  outputs: {
    reprocessed: { type: 'boolean', description: 'Whether the license assignment was reprocessed' },
    userId: { type: 'string', description: 'ID of the user whose licenses were reprocessed' },
  },
}
