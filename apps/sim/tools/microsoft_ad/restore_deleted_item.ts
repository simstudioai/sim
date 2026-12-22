import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdRestoreDeletedItemParams,
  MicrosoftAdRestoreDeletedItemResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const restoreDeletedItemTool: ToolConfig<
  MicrosoftAdRestoreDeletedItemParams,
  MicrosoftAdRestoreDeletedItemResponse
> = {
  id: 'microsoft_ad_restore_deleted_item',
  name: 'Restore Azure AD Deleted User or Group',
  description:
    'Restore a user or group deleted in the last 30 days in Azure AD (Microsoft Entra ID). Restoring a user needs the User.DeleteRestore.All permission, so a Microsoft account connected before Sim requested it must be reconnected; the signed-in user needs User Administrator, Authentication Administrator or Privileged Authentication Administrator. Restoring a group needs Groups Administrator or User Administrator (Privileged Role Administrator for role-assignable groups).',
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
    deletedItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Object ID of the deleted user or group, from List Deleted Users or Groups',
    },
  },
  request: {
    url: (params) => {
      const deletedItemId = params.deletedItemId?.trim()
      if (!deletedItemId) throw new Error('Deleted item ID is required')
      return microsoftGraphUrl(
        `/v1.0/directory/deletedItems/${safeUrlPathSegment(deletedItemId, 'deletedItemId')}/restore`
      )
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const item = await response.json()
    return {
      success: true,
      output: {
        restored: true,
        id: item.id ?? null,
        displayName: item.displayName ?? null,
        odataType: item['@odata.type'] ?? null,
      },
    }
  },
  outputs: {
    restored: { type: 'boolean', description: 'Whether the object was restored' },
    id: { type: 'string', description: 'Object ID of the restored user or group' },
    displayName: { type: 'string', description: 'Display name of the restored object' },
    odataType: { type: 'string', description: 'Directory object type' },
  },
}
