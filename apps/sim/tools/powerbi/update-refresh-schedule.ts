import { filterUndefined } from '@sim/utils/object'
import type {
  PowerBIUpdateRefreshScheduleParams,
  PowerBIUpdateResponse,
} from '@/tools/powerbi/types'
import {
  discardPowerBIBody,
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_DATASET_ID_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBIEnum,
  powerBIHeaders,
  powerBIList,
  powerBIUrl,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const SCHEDULE_NOTIFY_OPTIONS = ['NoNotification', 'MailOnFailure']

function scheduleBody(params: PowerBIUpdateRefreshScheduleParams): Record<string, unknown> {
  const days = powerBIList(params.days)?.map((day) => powerBIEnum(day, DAYS, 'days'))
  const notifyOption = params.notifyOption?.trim() || undefined
  if (notifyOption && !SCHEDULE_NOTIFY_OPTIONS.includes(notifyOption)) {
    throw new Error('notifyOption must be NoNotification or MailOnFailure')
  }
  const changes = {
    days,
    times: powerBIList(params.times),
    localTimeZoneId: params.localTimeZoneId?.trim() || undefined,
    notifyOption,
  }
  const value: Record<string, unknown> = filterUndefined(changes)
  if (typeof params.enabled === 'boolean') {
    if (!params.enabled && Object.keys(value).length > 0) {
      throw new Error('A request that disables the refresh schedule must contain no other changes')
    }
    value.enabled = params.enabled
  }
  if (Object.keys(value).length === 0) {
    throw new Error('Provide at least one refresh schedule change')
  }
  return { value }
}

export const powerbiUpdateRefreshScheduleTool: ToolConfig<
  PowerBIUpdateRefreshScheduleParams,
  PowerBIUpdateResponse
> = {
  id: 'powerbi_update_refresh_schedule',
  name: 'Power BI Update Refresh Schedule',
  description:
    'Change the scheduled refresh of an Import-mode semantic model: enable or disable it, or set its days, times, time zone, or failure notification. Only the fields you provide change. The caller must own the semantic model, and a request that disables the schedule must contain no other changes.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    datasetId: POWERBI_DATASET_ID_PARAM,
    enabled: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether scheduled refresh is enabled; omit to leave it unchanged',
    },
    days: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      items: { type: 'string' },
      description:
        'Days to refresh on: Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, or Sunday',
    },
    times: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      items: { type: 'string' },
      description:
        'Times of day to refresh, in hh:mm, e.g. ["07:00", "16:30"]; the number of slots allowed depends on the capacity',
    },
    localTimeZoneId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Time zone ID for the schedule, e.g. UTC or Pacific Standard Time',
    },
    notifyOption: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Notification when a scheduled refresh fails: NoNotification or MailOnFailure. App credentials support only NoNotification',
    },
  },
  request: {
    url: (params) =>
      powerBIUrl(['groups', params.groupId, 'datasets', params.datasetId, 'refreshSchedule']),
    method: 'PATCH',
    headers: (params) => powerBIHeaders(params.accessToken),
    body: scheduleBody,
  },
  transformResponse: (response) => discardPowerBIBody(response, { updated: true }),
  outputs: {
    updated: { type: 'boolean', description: 'Whether Power BI accepted the schedule change' },
  },
}
