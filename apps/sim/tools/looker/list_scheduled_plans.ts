import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  LookerListScheduledPlansParams,
  LookerListScheduledPlansResponse,
} from '@/tools/looker/types'
import {
  LOOKER_SCHEDULED_PLAN_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerText,
  lookerUrl,
  mapLookerScheduledPlan,
  readLookerRecords,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/ScheduledPlan/all_scheduled_plans */
export const lookerListScheduledPlansTool: ToolConfig<
  LookerListScheduledPlansParams,
  LookerListScheduledPlansResponse
> = {
  id: 'looker_list_scheduled_plans',
  name: 'Looker List Scheduled Plans',
  description:
    "List schedules that deliver Looks and dashboards: the API user's own by default, another user's, or everyone's",
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Return this user's schedules instead of the API user's own",
    },
    allUsers: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Return every user's schedules (needs the see_schedules permission)",
    },
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(params.instanceUrl, '/scheduled_plans', {
        user_id: lookerText(params.userId),
        all_users: toBooleanFromInput(params.allUsers),
      }),
  },
  transformResponse: async (response) => {
    const scheduledPlans = (await readLookerRecords(response)).map(mapLookerScheduledPlan)
    return { success: true, output: { scheduledPlans, count: scheduledPlans.length } }
  },
  outputs: {
    scheduledPlans: {
      type: 'array',
      description: 'Scheduled plans',
      items: { type: 'object', properties: LOOKER_SCHEDULED_PLAN_PROPERTIES },
    },
    count: { type: 'number', description: 'Number of scheduled plans returned' },
  },
}
