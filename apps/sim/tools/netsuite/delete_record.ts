import type { NetSuiteDeleteRecordParams, NetSuiteResponse } from '@/tools/netsuite/types'
import { NETSUITE_OAUTH, netsuiteAuthParamFields } from '@/tools/netsuite/utils'
import { createInternalToolOperationInput } from '@/tools/operation-input'
import type { InternalToolConfig } from '@/tools/types'

export const netsuiteDeleteRecordTool: InternalToolConfig<
  NetSuiteDeleteRecordParams,
  NetSuiteResponse
> = {
  id: 'netsuite_delete_record',
  name: 'NetSuite Delete Record',
  description: 'Delete one NetSuite record by internal or external ID.',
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
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'NetSuite internal ID or an external-ID reference beginning with eid:',
    },
  },
  operation: {
    input: createInternalToolOperationInput,
  },
  outputs: {
    status: { type: 'number', description: 'HTTP status returned by NetSuite' },
    data: {
      type: 'json',
      description: 'Empty: NetSuite returns no response body for this action',
      nullable: true,
    },
  },
}
