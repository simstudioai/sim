import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { IruDeviceParams, IruGetDeviceStatusResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruGetDeviceStatusTool: ToolConfig<IruDeviceParams, IruGetDeviceStatusResponse> = {
  id: 'iru_get_device_status',
  name: 'Iru Get Device Status',
  description:
    'Read the pass or fail status of every library item and compliance parameter on one Iru device.',
  version: '1.0.0',
  effect: 'read',
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    deviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Iru device ID, as returned by List Devices',
    },
  },
  request: {
    url: (params) => iruUrl(params, iruDevicePath(params.deviceId, 'status')),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        deviceId: params?.deviceId.trim() ?? '',
        libraryItems: toArray(data.library_items).map((value) => {
          const item = toRecord(value)
          return {
            itemId: toStringOrNull(item.item_id),
            name: toStringOrNull(item.name),
            type: toStringOrNull(item.type),
            status: toStringOrNull(item.status),
            reportedAt: toStringOrNull(item.reported_at),
            log: toStringOrNull(item.log),
            lastAuditLog: toStringOrNull(item.last_audit_log),
          }
        }),
        parameters: toArray(data.parameters).map((value) => {
          const parameter = toRecord(value)
          return {
            itemId: toStringOrNull(parameter.item_id),
            name: toStringOrNull(parameter.name),
            category: toStringOrNull(parameter.category),
            subcategory: toStringOrNull(parameter.subcategory),
            status: toStringOrNull(parameter.status),
          }
        }),
      },
    }
  },
  outputs: {
    deviceId: { type: 'string', description: 'Iru device ID' },
    libraryItems: {
      type: 'array',
      description: 'Library items on the device and their latest result',
      items: {
        type: 'json',
        properties: {
          itemId: { type: 'string', description: 'Library item ID', nullable: true },
          name: { type: 'string', description: 'Library item name', nullable: true },
          type: { type: 'string', description: 'Library item type', nullable: true },
          status: { type: 'string', description: 'Status, such as PASS', nullable: true },
          reportedAt: {
            type: 'string',
            description: 'When the status was reported',
            nullable: true,
          },
          log: { type: 'string', description: 'Latest run log', nullable: true },
          lastAuditLog: { type: 'string', description: 'Latest audit log', nullable: true },
        },
      },
    },
    parameters: {
      type: 'array',
      description: 'Compliance parameters on the device and their latest result',
      items: {
        type: 'json',
        properties: {
          itemId: { type: 'string', description: 'Parameter ID', nullable: true },
          name: { type: 'string', description: 'Parameter name', nullable: true },
          category: { type: 'string', description: 'Parameter category', nullable: true },
          subcategory: { type: 'string', description: 'Parameter subcategory', nullable: true },
          status: { type: 'string', description: 'Status, such as PASS', nullable: true },
        },
      },
    },
  },
}
