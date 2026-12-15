import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminListDevicesParams,
  type GoogleWorkspaceAdminListMobileDevicesResponse,
  MOBILE_DEVICES_OUTPUT,
  NEXT_PAGE_TOKEN_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  devicesPath,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapMobileDevice,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listMobileDevicesTool: ToolConfig<
  GoogleWorkspaceAdminListDevicesParams,
  GoogleWorkspaceAdminListMobileDevicesResponse
> = {
  id: 'google_workspace_admin_list_mobile_devices',
  name: 'Google Workspace List Mobile Devices',
  description:
    'List the phones and tablets Google Workspace manages, such as the devices a departing user still syncs',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.mobileDevicesRead],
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
        'Search with field:value pairs separated by spaces, such as "email:jane@example.com" or "status:approved type:android". email: matches by prefix, so "email:joe@example.com" also matches joe.sabia@example.com; check the email list on each device',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Devices per page, 1 to 100. Defaults to 100',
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
      const url = new URL(devicesPath(params.customerId, 'mobile'))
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
        mobileDevices: toArray(data.mobiledevices).map(mapMobileDevice),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    mobileDevices: MOBILE_DEVICES_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
