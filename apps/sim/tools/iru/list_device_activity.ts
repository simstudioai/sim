import { toNumberOrNull } from '@sim/utils/coerce'
import { toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruDevicePageParams, IruListDeviceActivityResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  iruWholeNumber,
  readIruPage,
  textOrNull,
  withoutIruSecrets,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

const MAX_ACTIVITY_PER_PAGE = 300

export const iruListDeviceActivityTool: ToolConfig<
  IruDevicePageParams,
  IruListDeviceActivityResponse
> = {
  id: 'iru_list_device_activity',
  name: 'Iru List Device Activity',
  description:
    'List the activity history of one Iru device, such as enrollment, blueprint changes, and policy updates. Fields named as a PIN, passcode, recovery key, or enrollment code are removed.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    ...IRU_DEVICE_ID_PARAM,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Entries per page, 1 to ${MAX_ACTIVITY_PER_PAGE}`,
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of entries to skip, for paging',
    },
  },
  request: {
    url: (params) =>
      iruUrl(params, iruDevicePath(params.deviceId, 'activity'), {
        limit: iruWholeNumber(params.limit, 'Limit', 1, MAX_ACTIVITY_PER_PAGE),
        offset: iruWholeNumber(params.offset, 'Offset', 0),
      }),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response) => {
    const page = readIruPage(toRecord(await response.json()).activity)
    return {
      success: true,
      output: {
        activity: page.results.map((value) => {
          const entry = toRecord(value)
          const blueprint = toRecordOrNull(entry.blueprint)
          return {
            id: toNumberOrNull(entry.id),
            createdAt: textOrNull(entry.created_at),
            actionType: textOrNull(entry.action_type),
            details: withoutIruSecrets(entry.details),
            blueprint: blueprint
              ? { id: textOrNull(blueprint.id), name: textOrNull(blueprint.name) }
              : null,
          }
        }),
        count: page.count,
        hasMore: page.hasMore,
      },
    }
  },
  outputs: {
    activity: {
      type: 'array',
      description: 'Activity entries on this page',
      items: {
        type: 'json',
        properties: {
          id: { type: 'number', description: 'Activity entry ID', nullable: true },
          createdAt: { type: 'string', description: 'When it happened', nullable: true },
          actionType: {
            type: 'string',
            description: 'Kind of activity, such as enrollment',
            nullable: true,
          },
          details: {
            type: 'json',
            description:
              'Details for this kind of activity, without fields named as a PIN, passcode, recovery key, or enrollment code',
            nullable: true,
          },
          blueprint: {
            type: 'json',
            description: 'Blueprint involved, or null for blueprint routing entries',
            nullable: true,
            properties: {
              id: { type: 'string', description: 'Blueprint ID', nullable: true },
              name: { type: 'string', description: 'Blueprint name', nullable: true },
            },
          },
        },
      },
    },
    count: { type: 'number', description: 'Total activity entries', nullable: true },
    hasMore: { type: 'boolean', description: 'Whether more entries follow this page' },
  },
}
