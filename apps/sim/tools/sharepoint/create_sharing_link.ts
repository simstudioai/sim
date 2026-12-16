import { PERMISSION_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointPermissionResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl, mapPermission, oneOf, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/** `embed` links and link passwords are OneDrive Personal only, so neither is offered here. */
const LINK_TYPES = ['view', 'edit'] as const
const LINK_SCOPES = ['anonymous', 'organization', 'users'] as const

export const createSharingLinkTool: ToolConfig<SharepointToolParams, SharepointPermissionResponse> =
  {
    id: 'sharepoint_create_sharing_link',
    name: 'Create SharePoint Sharing Link',
    description: 'Create a view or edit sharing link for a file or folder in a SharePoint library',
    version: '1.0.0',
    effect: 'write',

    oauth: {
      required: true,
      provider: 'sharepoint',
    },

    params: {
      accessToken: {
        type: 'string',
        required: true,
        visibility: 'hidden',
        description: 'The access token for the SharePoint API',
      },
      driveId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'The ID of the document library (drive). Example: b!abc123def456',
      },
      driveItemId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'The ID of the file or folder to share',
      },
      linkType: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Link type: "view" (read-only, default) or "edit"',
      },
      linkScope: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Who can use the link: "anonymous" (anyone), "organization" (people in the tenant) or "users" (only people given access, for example with Grant Access). Omit to use the organization default',
      },
      expirationDateTime: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'When the link expires, in ISO 8601 format. Example: 2026-12-31T23:59:59Z',
      },
    },

    request: {
      url: (params) => `${driveItemUrl(params.driveId, params.driveItemId)}/createLink`,
      method: 'POST',
      headers: (params) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }),
      body: (params) => {
        const scope = oneOf(params.linkScope, LINK_SCOPES, 'linkScope')
        const expirationDateTime = optionalTrim(params.expirationDateTime)
        return {
          type: oneOf(params.linkType, LINK_TYPES, 'linkType') ?? 'view',
          ...(scope ? { scope } : {}),
          ...(expirationDateTime ? { expirationDateTime } : {}),
        }
      },
    },

    transformResponse: async (response: Response) => {
      const data: Record<string, unknown> = await response.json()
      return { success: true, output: { permission: mapPermission(data) } }
    },

    outputs: {
      permission: {
        type: 'object',
        description: 'The sharing permission; link.webUrl is the URL to share',
        properties: PERMISSION_OUTPUT_PROPERTIES,
      },
    },
  }
