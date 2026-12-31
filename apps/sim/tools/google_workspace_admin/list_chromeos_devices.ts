import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  CHROME_OS_DEVICES_OUTPUT,
  type GoogleWorkspaceAdminListChromeOsDevicesResponse,
  type GoogleWorkspaceAdminListDevicesParams,
  NEXT_PAGE_TOKEN_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  devicesPath,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapChromeOsDevice,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listChromeOsDevicesTool: ToolConfig<
  GoogleWorkspaceAdminListDevicesParams,
  GoogleWorkspaceAdminListChromeOsDevicesResponse
> = {
  id: 'google_workspace_admin_list_chromeos_devices',
  name: 'Google Workspace List ChromeOS Devices',
  description:
    'List the ChromeOS devices enrolled in Google Workspace, with their recent users, status, and update support',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.chromeOsDevicesRead],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    customerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Customer ID of the account. Leave blank for your own account',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Search with field:value pairs, such as "recent_user:jane@example.com", "user:jane", or "status:provisioned"',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Devices per page, 1 to 300. Defaults to 100',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Token from a previous call, to read the next page',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(devicesPath(params.customerId, 'chromeos'))
      setQueryParams(url, {
        projection: 'FULL',
        query: params.query?.trim(),
        maxResults: params.maxResults,
        pageToken: params.pageToken?.trim(),
      })
      return url.toString()
    },
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return {
      success: true,
      output: {
        chromeOsDevices: toArray(data.chromeosdevices).map(mapChromeOsDevice),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    chromeOsDevices: CHROME_OS_DEVICES_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
