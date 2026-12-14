import { createInternalToolOperationInput } from '@/tools/operation-input'
import {
  ORACLE_P6_AUTH_PARAMS,
  ORACLE_P6_OAUTH,
  ORACLE_P6_OBJECT_TYPE_PARAM,
} from '@/tools/oracle_p6/shared'
import type {
  OracleP6CreateObjectsParams,
  OracleP6CreateObjectsResponse,
} from '@/tools/oracle_p6/types'
import { ORACLE_P6_MAX_WRITE_OBJECTS } from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6CreateObjectsTool: InternalToolConfig<
  OracleP6CreateObjectsParams,
  OracleP6CreateObjectsResponse
> = {
  id: 'oracle_p6_create_objects',
  name: 'Oracle P6 Create Objects',
  description:
    'Create one or more P6 objects of one type, such as activities, relationships, or resource assignments.',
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
      description: `Objects to create (1 to ${ORACLE_P6_MAX_WRITE_OBJECTS}), keyed by P6 field name, e.g. [{"ProjectObjectId":4521,"WBSObjectId":8810,"Id":"A1010","Name":"Pour footings"}]`,
      items: { type: 'object' },
      minItems: 1,
      maxItems: ORACLE_P6_MAX_WRITE_OBJECTS,
    },
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    objectIds: {
      type: 'array',
      description: 'ObjectIds of the created objects, in request order',
      items: { type: 'string' },
    },
  },
}
