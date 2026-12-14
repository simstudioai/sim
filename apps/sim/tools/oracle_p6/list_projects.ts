import { createInternalToolOperationInput } from '@/tools/operation-input'
import {
  ORACLE_P6_AUTH_PARAMS,
  ORACLE_P6_OAUTH,
  ORACLE_P6_PAGE_OUTPUTS,
  ORACLE_P6_PROJECT_PROPERTIES,
  ORACLE_P6_READ_PARAMS,
} from '@/tools/oracle_p6/shared'
import type {
  OracleP6ListProjectsParams,
  OracleP6ListProjectsResponse,
} from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6ListProjectsTool: InternalToolConfig<
  OracleP6ListProjectsParams,
  OracleP6ListProjectsResponse
> = {
  id: 'oracle_p6_list_projects',
  name: 'Oracle P6 List Projects',
  description:
    'List projects in the P6 database with their status, data date, and key dates. Filter with a P6 filter expression.',
  version: '1.0.0',
  effect: 'read',
  oauth: ORACLE_P6_OAUTH,
  params: { ...ORACLE_P6_AUTH_PARAMS, ...ORACLE_P6_READ_PARAMS },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    projects: {
      type: 'array',
      description: 'Matching projects',
      items: { type: 'object', properties: ORACLE_P6_PROJECT_PROPERTIES },
    },
    ...ORACLE_P6_PAGE_OUTPUTS,
  },
}
