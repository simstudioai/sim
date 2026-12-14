import { isMicrosoftContentUrl } from '@/lib/core/security/input-validation'
import { microsoftGraphOrigin } from '@/lib/credentials/microsoft-endpoints'
import type { OneDriveCopyStatusResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import type { ToolConfig } from '@/tools/types'

/**
 * Copy monitor URLs live on the deployment's Microsoft Graph origin, OneDrive, or SharePoint
 * (sovereign clouds included). Anything else is refused so the tool cannot be pointed elsewhere.
 */
function assertCopyMonitorUrl(monitorUrl: string | undefined): string {
  const trimmed = monitorUrl?.trim()
  if (!trimmed) throw new Error('monitorUrl is required')
  const url = new URL(trimmed)
  const allowed = url.origin === microsoftGraphOrigin() || isMicrosoftContentUrl(trimmed)
  if (url.protocol !== 'https:' || !allowed) {
    throw new Error('monitorUrl must be the monitorUrl returned by Copy File')
  }
  return url.toString()
}

/**
 * Polls the monitor URL a copy returned. The URL is short-lived and pre-authorized, so no token is
 * sent with it.
 *
 * @see https://learn.microsoft.com/en-us/graph/long-running-actions-overview
 */
export const getCopyStatusTool: ToolConfig<OneDriveToolParams, OneDriveCopyStatusResponse> = {
  id: 'onedrive_get_copy_status',
  name: 'Get OneDrive Copy Status',
  description: 'Check the progress of a OneDrive copy started with Copy File',
  version: '1.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'onedrive',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the OneDrive API (not sent to the monitor URL)',
    },
    monitorUrl: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The monitorUrl returned by Copy File',
    },
  },

  request: {
    url: (params) => assertCopyMonitorUrl(params.monitorUrl),
    method: 'GET',
    headers: () => ({}),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const percentage = data.percentageComplete ?? data.percentComplete
    return {
      success: true,
      output: {
        status: typeof data.status === 'string' ? data.status : 'unknown',
        percentageComplete: typeof percentage === 'number' ? percentage : null,
        resourceId: typeof data.resourceId === 'string' ? data.resourceId : null,
        failureReason: typeof data.error?.message === 'string' ? data.error.message : null,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the status was read' },
    status: {
      type: 'string',
      description: 'Copy status (e.g., notStarted, inProgress, completed, failed)',
    },
    percentageComplete: {
      type: 'number',
      description: 'How much of the copy is done, 0-100',
      nullable: true,
    },
    resourceId: {
      type: 'string',
      description: 'ID of the new copy, once completed',
      nullable: true,
    },
    failureReason: {
      type: 'string',
      description: 'Why the copy failed, if it did',
      nullable: true,
    },
  },
}
