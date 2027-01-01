import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  LookerRunScheduledPlanOnceParams,
  LookerScheduledPlanResponse,
} from '@/tools/looker/types'
import {
  LOOKER_SCHEDULED_PLAN_PROPERTIES,
  lookerAuthParams,
  lookerOAuth,
  lookerSegment,
  lookerUrl,
  lookerWriteRequest,
  mapLookerScheduledPlan,
  readLookerRecord,
} from '@/tools/looker/utils'
import { readJsonObject } from '@/tools/shared/json-param'
import type { ToolConfig } from '@/tools/types'

/**
 * Copies a scheduled plan, applies any overrides to the copy, and runs the copy now; the original
 * plan is not changed.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/ScheduledPlan/scheduled_plan_run_once_by_id
 */
export const lookerRunScheduledPlanOnceTool: ToolConfig<
  LookerRunScheduledPlanOnceParams,
  LookerScheduledPlanResponse
> = {
  id: 'looker_run_scheduled_plan_once',
  name: 'Looker Run Scheduled Plan Once',
  description:
    'Deliver a scheduled plan now, optionally with changes such as other recipients or filters, without changing the saved schedule',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: lookerOAuth,
  params: {
    ...lookerAuthParams,
    scheduledPlanId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the scheduled plan to copy and run',
    },
    overrides: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Scheduled plan properties to change on the copy before it runs, in Looker field names (e.g. {"filters_string": "?Status=complete", "scheduled_plan_destination": [{"type": "email", "format": "csv", "address": "ops@example.com"}]})',
    },
  },
  request: {
    ...lookerWriteRequest,
    url: (params) =>
      lookerUrl(
        params.instanceUrl,
        `/scheduled_plans/${lookerSegment(params.scheduledPlanId, 'Scheduled plan ID')}/run_once`
      ),
    body: (params) =>
      readJsonObject(
        params.overrides,
        'Overrides must be a JSON object of scheduled plan fields'
      ) ?? {},
  },
  transformResponse: async (response) => ({
    success: true,
    output: { scheduledPlan: mapLookerScheduledPlan(await readLookerRecord(response)) },
  }),
  outputs: {
    scheduledPlan: {
      type: 'object',
      description: 'The run-once copy that was created and run',
      properties: LOOKER_SCHEDULED_PLAN_PROPERTIES,
    },
  },
}
