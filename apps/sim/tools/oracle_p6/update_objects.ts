import { createInternalToolOperationInput } from '@/tools/operation-input'
import {
  ORACLE_P6_AUTH_PARAMS,
  ORACLE_P6_OAUTH,
  ORACLE_P6_OBJECT_TYPE_PARAM,
} from '@/tools/oracle_p6/shared'
import type {
  OracleP6UpdateObjectsParams,
  OracleP6UpdateObjectsResponse,
} from '@/tools/oracle_p6/types'
import { ORACLE_P6_MAX_WRITE_OBJECTS } from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6UpdateObjectsTool: InternalToolConfig<
  OracleP6UpdateObjectsParams,
  OracleP6UpdateObjectsResponse
> = {
  id: 'oracle_p6_update_objects',
  name: 'Oracle P6 Update Objects',
  description:
    'Update one or more P6 objects of one type by ObjectId, such as recording activity progress with actual dates and percent complete.',
  version: '1.0.0',
  effect: 'write',
  oauth: ORACLE_P6_OAUTH,
  params: {
    ...ORACLE_P6_AUTH_PARAMS,
    objectType: ORACLE_P6_OBJECT_TYPE_PARAM,
    objects: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description: `Objects to update (1 to ${ORACLE_P6_MAX_WRITE_OBJECTS}), each with its ObjectId and the P6 fields to change, e.g. [{"ObjectId":91022,"ActualStartDate":"2026-03-02T08:00:00"}]`,
      items: { type: 'object' },
      minItems: 1,
      maxItems: ORACLE_P6_MAX_WRITE_OBJECTS,
    },
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    updated: { type: 'boolean', description: 'Whether P6 reported the update as applied' },
  },
}
