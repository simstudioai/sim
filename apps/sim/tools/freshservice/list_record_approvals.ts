import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_APPROVAL_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceApprovalsResponse,
  FreshserviceListRecordApprovalsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceApprovalPath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListRecordApprovalsTool: ToolConfig<
  FreshserviceListRecordApprovalsParams,
  FreshserviceApprovalsResponse
> = {
  id: 'freshservice_list_record_approvals',
  name: 'Freshservice List Record Approvals',
  description: 'List the approvals on a service request or change.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    recordType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Record type: ticket (default) or change',
    },
    recordId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the record, such as 12 or INC-12',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `${freshserviceApprovalPath(params)}/approvals`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        approvals: toArray(data.approvals).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_APPROVAL_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    approvals: {
      type: 'array',
      description: 'Approvals on the record',
      items: { type: 'object', properties: FRESHSERVICE_APPROVAL_PROPERTIES },
    },
  },
}
