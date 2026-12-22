import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruGetDeviceResponse, IruUpdateDeviceParams } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_DEVICE_PROPERTIES,
  IRU_OAUTH,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  mapIruDevice,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

/** Iru's documented way to clear each field: `null` for the user and asset tag, `[]` for tags. */
const CLEARED_VALUES = { user: null, asset_tag: null, tags: [] } as const

type IruClearableField = keyof typeof CLEARED_VALUES

function isClearableField(value: string): value is IruClearableField {
  return Object.hasOwn(CLEARED_VALUES, value)
}

function splitList(value: string | string[] | undefined): string[] {
  if (value === undefined || value === null) return []
  const items = Array.isArray(value) ? value : String(value).split(',')
  return items.map((item) => String(item).trim()).filter(Boolean)
}

function parseClearFields(value: IruUpdateDeviceParams['clearFields']): IruClearableField[] {
  return splitList(value).map((field) => {
    if (!isClearableField(field)) {
      throw new Error(`Clear Fields takes user, asset_tag, or tags, not "${field}"`)
    }
    return field
  })
}

/** Sends only the fields given or cleared, so Iru leaves every other device attribute as it is. */
function buildIruUpdateDeviceBody(params: IruUpdateDeviceParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const blueprintId = params.newBlueprintId?.trim()
  const userId = params.newUserId?.trim()
  const assetTag = params.newAssetTag?.trim()
  const tags = splitList(params.tags)
  if (blueprintId) body.blueprint_id = blueprintId
  if (userId) body.user = userId
  if (assetTag) body.asset_tag = assetTag
  if (tags.length > 0) body.tags = tags
  for (const field of parseClearFields(params.clearFields)) {
    if (field in body) throw new Error(`Either set or clear ${field}, not both`)
    body[field] = CLEARED_VALUES[field]
  }
  if (Object.keys(body).length === 0) {
    throw new Error(
      'Provide a blueprint ID, user ID, asset tag, or tags to set, or a field to clear'
    )
  }
  return body
}

export const iruUpdateDeviceTool: ToolConfig<IruUpdateDeviceParams, IruGetDeviceResponse> = {
  id: 'iru_update_device',
  name: 'Iru Update Device',
  description:
    "Change an Iru device's blueprint, assigned user, asset tag, or tags, or clear its assigned user, asset tag, or tags. Fields left blank are not changed; tags given replace the device's tags.",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    ...IRU_DEVICE_ID_PARAM,
    newBlueprintId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Blueprint ID to move the device to, as returned by List Blueprints',
    },
    newUserId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the directory user to assign, as returned by List Users',
    },
    newAssetTag: {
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
    clearFields: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Fields to clear: user (unassigns the user), asset_tag, and/or tags (removes every tag)',
      items: { type: 'string' },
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
