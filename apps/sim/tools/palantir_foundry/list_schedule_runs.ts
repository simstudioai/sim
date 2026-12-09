import { NEXT_PAGE_OUTPUT, SCHEDULE_RUN_PROPERTIES } from '@/tools/palantir_foundry/outputs'
import type {
  FoundryListScheduleRunsParams,
  FoundryListScheduleRunsResponse,
} from '@/tools/palantir_foundry/types'
import {
  FOUNDRY_ERROR_EXTRACTOR,
  foundryAuthParams,
  foundryGet,
  foundryOAuth,
  foundryUrl,
  mapScheduleRun,
  pagination,
  paginationParams,
  readPage,
  segment,
} from '@/tools/palantir_foundry/utils'
import type { ToolConfig } from '@/tools/types'

export const palantirFoundryListScheduleRunsTool: ToolConfig<
  FoundryListScheduleRunsParams,
  FoundryListScheduleRunsResponse
> = {
  id: 'palantir_foundry_list_schedule_runs',
  name: 'Palantir Foundry List Schedule Runs',
  description: 'List the most recent runs of a Foundry build schedule and the builds they started.',
  version: '1.0.0',
  effect: 'read',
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
    ...paginationParams,
  },
  request: {
    ...foundryGet,
    url: (params) =>
      foundryUrl(
        params.instanceUrl,
        `/orchestration/schedules/${segment(params.scheduleRid, 'scheduleRid')}/runs`,
        pagination(params)
      ),
  },
  transformResponse: async (response) => {
    const { data, nextPageToken } = await readPage(response)
    return { success: true, output: { runs: data.map(mapScheduleRun), nextPageToken } }
  },
  outputs: {
    runs: {
      type: 'array',
      description: 'Schedule runs on this page',
      items: { type: 'object', properties: SCHEDULE_RUN_PROPERTIES },
    },
    nextPageToken: NEXT_PAGE_OUTPUT,
  },
}
