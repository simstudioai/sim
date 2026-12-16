import { createInternalToolOperationInput } from '@/tools/operation-input'
import {
  ORACLE_P6_AUTH_PARAMS,
  ORACLE_P6_OAUTH,
  ORACLE_P6_OBJECT_TYPE_PARAM,
  ORACLE_P6_PAGE_OUTPUTS,
  ORACLE_P6_READ_PARAMS,
} from '@/tools/oracle_p6/shared'
import type {
  OracleP6QueryObjectsParams,
  OracleP6QueryObjectsResponse,
} from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6QueryObjectsTool: InternalToolConfig<
  OracleP6QueryObjectsParams,
  OracleP6QueryObjectsResponse
> = {
  id: 'oracle_p6_query_objects',
  name: 'Oracle P6 Query Objects',
  description:
    'Read any P6 object type (WBS, resources, assignments, relationships, codes, UDFs, and more), returning the P6 fields you name.',
  version: '1.0.0',
  effect: 'read',
  oauth: ORACLE_P6_OAUTH,
  params: {
    ...ORACLE_P6_AUTH_PARAMS,
    objectType: ORACLE_P6_OBJECT_TYPE_PARAM,
    fields: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated P6 field names to return, e.g. ObjectId,Code,Name',
    },
    ...ORACLE_P6_READ_PARAMS,
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    objects: {
      type: 'array',
      description: 'Matching objects, keyed by the P6 field names requested',
      items: { type: 'object' },
    },
    ...ORACLE_P6_PAGE_OUTPUTS,
  },
}
