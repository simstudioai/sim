import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruListDevicesParams, IruListDevicesResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_PROPERTIES,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruHeaders,
  iruUrl,
  iruWholeNumber,
  mapIruDevice,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_DEVICES_PER_PAGE = 300

export const iruListDevicesTool: ToolConfig<IruListDevicesParams, IruListDevicesResponse> = {
  id: 'iru_list_devices',
  name: 'Iru List Devices',
  description:
    'List devices in an Iru (formerly Kandji) tenant, optionally filtered by serial number, name, platform, blueprint, user, asset tag, tag, or FileVault state.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    serialNumber: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Serial number, or part of one',
    },
    deviceName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Device name to match',
    },
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Platform: Mac, iPhone, iPad, AppleTV, Android, or Windows',
    },
    blueprintId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Blueprint ID the devices are assigned to',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Exact ID of the assigned user',
    },
    userEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Assigned user email, or part of one',
    },
    assetTag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Asset tag',
    },
    tagName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tag name (case sensitive)',
    },
    filevaultEnabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only Macs with FileVault on (true) or off (false)',
    },
    ordering: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated sort fields, such as -last_check_in or serial_number,platform (prefix - for descending)',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Devices per page, 1 to ${MAX_DEVICES_PER_PAGE} (default ${MAX_DEVICES_PER_PAGE})`,
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of devices to skip, for paging',
    },
  },
  request: {
    url: (params) =>
      iruUrl(params, '/devices', {
        serial_number: params.serialNumber,
        device_name: params.deviceName,
        platform: params.platform,
        blueprint_id: params.blueprintId,
        user_id: params.userId,
        user_email: params.userEmail,
        asset_tag: params.assetTag,
        tag_name: params.tagName,
        filevault_enabled: toBooleanFromInput(params.filevaultEnabled),
        ordering: params.ordering,
        limit:
          iruWholeNumber(params.limit, 'Limit', 1, MAX_DEVICES_PER_PAGE) ?? MAX_DEVICES_PER_PAGE,
        offset: iruWholeNumber(params.offset, 'Offset', 0),
      }),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response, params) => {
    const data: unknown = await response.json()
    if (!Array.isArray(data)) throw new Error('Iru returned an unexpected device list')
    const limit =
      iruWholeNumber(params?.limit, 'Limit', 1, MAX_DEVICES_PER_PAGE) ?? MAX_DEVICES_PER_PAGE
    return {
      success: true,
      output: {
        devices: data.map(mapIruDevice),
        count: data.length,
        hasMore: data.length >= limit,
      },
    }
  },
  outputs: {
    devices: {
      type: 'array',
      description: 'Devices on this page',
      items: { type: 'json', properties: IRU_DEVICE_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of devices on this page' },
    hasMore: {
      type: 'boolean',
      description:
        'Whether a full page came back, so more devices may follow at the next offset (Iru returns no total)',
    },
  },
}
