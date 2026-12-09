import { createInternalToolOperationInput } from '@/tools/operation-input'
import {
  ORACLE_P6_AUTH_PARAMS,
  ORACLE_P6_OAUTH,
  ORACLE_P6_OBJECT_TYPE_PARAM,
} from '@/tools/oracle_p6/shared'
import type {
  OracleP6DeleteObjectParams,
  OracleP6DeleteObjectResponse,
} from '@/tools/oracle_p6/types'
import type { InternalToolConfig } from '@/tools/types'

export const oracleP6DeleteObjectTool: InternalToolConfig<
  OracleP6DeleteObjectParams,
  OracleP6DeleteObjectResponse
> = {
  id: 'oracle_p6_delete_object',
  name: 'Oracle P6 Delete Object',
  description: 'Delete one P6 object by ObjectId.',
  version: '1.0.0',
  effect: 'write',
  oauth: ORACLE_P6_OAUTH,
  params: {
    ...ORACLE_P6_AUTH_PARAMS,
    objectType: ORACLE_P6_OBJECT_TYPE_PARAM,
    objectId: {
      type: 'number',
      required: true,
      visibility: 'user-or-llm',
      description: 'ObjectId of the object to delete',
    },
  },
  operation: { input: createInternalToolOperationInput },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether P6 reported the object as deleted' },
  },
}
