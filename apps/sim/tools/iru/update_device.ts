import type { IruGetDeviceResponse, IruUpdateDeviceParams } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_PROPERTIES,
  IRU_OAUTH,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  mapIruDevice,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

/** Tags arrive as an array or a comma-separated string; blanks are dropped. */
function parseTags(value: IruUpdateDeviceParams['tags']): string[] | undefined {
  if (value === undefined || value === null) return undefined
  const items = Array.isArray(value) ? value : String(value).split(',')
  const tags = items.map((tag) => String(tag).trim()).filter(Boolean)
  return tags.length > 0 ? tags : undefined
}

/** Sends only the fields given, so Iru leaves every other device attribute as it is. */
function buildIruUpdateDeviceBody(params: IruUpdateDeviceParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const blueprintId = params.blueprintId?.trim()
  const userId = params.userId?.trim()
  const assetTag = params.assetTag?.trim()
  const tags = parseTags(params.tags)
  if (blueprintId) body.blueprint_id = blueprintId
  if (userId) body.user = userId
  if (assetTag) body.asset_tag = assetTag
  if (tags) body.tags = tags
  if (Object.keys(body).length === 0) {
    throw new Error('Provide a blueprint ID, user ID, asset tag, or tags to update')
  }
  return body
}

export const iruUpdateDeviceTool: ToolConfig<IruUpdateDeviceParams, IruGetDeviceResponse> = {
  id: 'iru_update_device',
  name: 'Iru Update Device',
  description:
    "Change an Iru device's blueprint, assigned user, asset tag, or tags. Fields left blank are not changed; tags given replace the device's tags.",
  version: '1.0.0',
  effect: 'write',
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    deviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Iru device ID, as returned by List Devices',
    },
    blueprintId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Blueprint ID to move the device to',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the directory user to assign, as returned by List Users',
    },
    assetTag: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New asset tag',
    },
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Comma-separated tag names that replace the device's tags",
    },
  },
  request: {
    url: (params) => iruUrl(params, iruDevicePath(params.deviceId)),
    method: 'PATCH',
    headers: iruHeaders,
    body: buildIruUpdateDeviceBody,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: { enabled: false },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { device: mapIruDevice(await response.json()) },
  }),
  outputs: {
    device: {
      type: 'json',
      description: 'Device record after the update',
      properties: IRU_DEVICE_PROPERTIES,
    },
  },
}
