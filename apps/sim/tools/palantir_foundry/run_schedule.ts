import { SCHEDULE_RUN_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryRunScheduleParams,
  FoundryRunScheduleResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryOAuth,
  foundryUrl,
  foundryWritePost,
  mapScheduleRun,
  readRecord,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryRunScheduleTool: ToolConfig<
  FoundryRunScheduleParams,
  FoundryRunScheduleResponse
> = {
  id: 'palantir_foundry_run_schedule',
  name: 'Palantir Foundry Run Schedule',
  description: 'Start a Foundry build schedule now.',
  version: '1.0.0',
  effect: 'write',
  oauth: foundryOAuth,
  errorExtractor: FOUNDRY_ERROR_EXTRACTOR,
  params: {
    ...foundryAuthParams,
    scheduleRid: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Schedule RID, e.g. ri.scheduler.main.schedule.…',
    },
  },
  request: {
    ...foundryWritePost,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `/orchestration/schedules/${segment(params.scheduleRid, 'scheduleRid')}/run`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { run: mapScheduleRun(await readRecord(response)) } }
  },
  outputs: {
    run: { type: 'object', description: 'Schedule run', properties: SCHEDULE_RUN_PROPERTIES },
  },
}
