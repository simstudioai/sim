import { createInternalToolOperationInput } from '@/tools/operation-input'
import { ORACLE_P6_AUTH_PARAMS, ORACLE_P6_OAUTH } from '@/tools/oracle_p6/shared'
import type {
  OracleP6ScheduleProjectParams,
  OracleP6ScheduleProjectResponse,
} from '@/tools/oracle_p6/types'
import { ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS } from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6ScheduleProjectTool: InternalToolConfig<
  OracleP6ScheduleProjectParams,
  OracleP6ScheduleProjectResponse
> = {
  id: 'oracle_p6_schedule_project',
  name: 'Oracle P6 Schedule Project',
  description:
    'Run the P6 scheduler on a project, optionally moving its data date, and return the scheduling job status.',
  version: '1.0.0',
  effect: 'write',
  oauth: ORACLE_P6_OAUTH,
  params: {
    ...ORACLE_P6_AUTH_PARAMS,
    projectObjectId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ObjectId of the project to schedule, from List Projects',
    },
    dataDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'New data date to schedule from, e.g. 2026-03-02T08:00:00; omit to keep the current one',
    },
    waitSeconds: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Seconds P6 waits for the job to finish before answering, 0 to ${ORACLE_P6_MAX_SCHEDULE_WAIT_SECONDS} (default 0 returns at once)`,
    },
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    jobId: { type: 'string', description: 'ID of the scheduling job', nullable: true },
    jobStatus: { type: 'string', description: 'Status P6 reported for the job', nullable: true },
  },
}
