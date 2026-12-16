import { createInternalToolOperationInput } from '@/tools/operation-input'
import {
  ORACLE_P6_ACTIVITY_PROPERTIES,
  ORACLE_P6_AUTH_PARAMS,
  ORACLE_P6_OAUTH,
  ORACLE_P6_PAGE_OUTPUTS,
  ORACLE_P6_READ_PARAMS,
} from '@/tools/oracle_p6/shared'
import type {
  OracleP6ListActivitiesParams,
  OracleP6ListActivitiesResponse,
} from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6ListActivitiesTool: InternalToolConfig<
  OracleP6ListActivitiesParams,
  OracleP6ListActivitiesResponse
> = {
  id: 'oracle_p6_list_activities',
  name: 'Oracle P6 List Activities',
  description:
    'List activities with their status, dates, progress, and float, optionally for one project. Filter with a P6 filter expression.',
  version: '1.0.0',
  effect: 'read',
  oauth: ORACLE_P6_OAUTH,
  params: {
    ...ORACLE_P6_AUTH_PARAMS,
    projectObjectId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'ObjectId of the project whose activities to list, from List Projects',
    },
    ...ORACLE_P6_READ_PARAMS,
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    activities: {
      type: 'array',
      description: 'Matching activities',
      items: { type: 'object', properties: ORACLE_P6_ACTIVITY_PROPERTIES },
    },
    ...ORACLE_P6_PAGE_OUTPUTS,
  },
}
