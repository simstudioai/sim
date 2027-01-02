import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  LookerGetScheduledPlanParams,
  LookerScheduledPlanResponse,
} from '@/tools/looker/types'
import {
  LOOKER_SCHEDULED_PLAN_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerReadRequest,
  lookerSegment,
  lookerUrl,
  mapLookerScheduledPlan,
  readLookerRecord,
} from '@/tools/looker/utils'
import type { ToolConfig } from '@/tools/types'

/** @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/ScheduledPlan/scheduled_plan */
export const lookerGetScheduledPlanTool: ToolConfig<
  LookerGetScheduledPlanParams,
  LookerScheduledPlanResponse
> = {
  id: 'looker_get_scheduled_plan',
  name: 'Looker Get Scheduled Plan',
  description: 'Read a schedule: what it delivers, when, to whom, and how its last run went',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    scheduledPlanId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Scheduled plan ID, from List Scheduled Plans',
    },
  },
  request: {
    ...lookerReadRequest,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/scheduled_plans/${lookerSegment(params.scheduledPlanId, 'Scheduled plan ID')}`
      ),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { scheduledPlan: mapLookerScheduledPlan(await readLookerRecord(response)) },
  }),
  outputs: {
    scheduledPlan: {
      type: 'object',
      description: 'The scheduled plan',
      properties: LOOKER_SCHEDULED_PLAN_PROPERTIES,
    },
  },
}
