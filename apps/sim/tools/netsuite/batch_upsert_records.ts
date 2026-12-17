import type { NetSuiteBatchWriteParams, NetSuiteResponse } from '@/tools/netsuite/types'
import { NETSUITE_OAUTH, netsuiteAuthParamFields } from '@/tools/netsuite/utils'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import type { InternalToolConfig } from '@/tools/types'

export const netsuiteBatchUpsertRecordsTool: InternalToolConfig<
  NetSuiteBatchWriteParams,
  NetSuiteResponse
> = {
  id: 'netsuite_batch_upsert_records',
  name: 'NetSuite Batch Upsert Records',
  description:
    'Submit an asynchronous batch that creates or updates up to 100 records by external ID.',
  version: '1.0.0',
  effect: 'write',
  oauth: NETSUITE_OAUTH,
  params: {
    ...netsuiteAuthParamFields,
    recordType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'NetSuite REST record type script ID, such as customer or salesOrder',
    },
    items: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description: 'Array of 1-100 records; every item must include externalId',
      items: { type: 'object', additionalProperties: true },
    },
    idempotencyKey: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional unique idempotency key for retrying the batch',
    },
  },
  operation: {
    input: createInternalToolOperationInput,
  },
  outputs: {
    status: { type: 'number', description: 'HTTP status returned by NetSuite' },
    data: {
      type: 'json',
      description: 'Empty: NetSuite accepts the batch and processes it asynchronously',
      nullable: true,
    },
    location: {
      type: 'string',
      description: 'Asynchronous job URL from the Location response header',
      optional: true,
    },
    jobId: {
      type: 'string',
      description: 'Asynchronous job ID parsed from the Location header',
      optional: true,
    },
  },
}
