import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_APPROVAL_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceApprovalResponse,
  FreshserviceCancelApprovalParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceApprovalPath,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCancelApprovalTool: ToolConfig<
  FreshserviceCancelApprovalParams,
  FreshserviceApprovalResponse
> = {
  id: 'freshservice_cancel_approval',
  name: 'Freshservice Cancel Approval',
  description:
    'Cancel a pending approval. Approving and rejecting are only possible in Freshservice.',
  version: '1.0.0',
  effect: 'write',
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
    approvalId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Approval ID',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `${freshserviceApprovalPath(params)}/approvals/${freshserviceId(params.approvalId, 'approvalId')}`
      ),
    method: 'PUT',
    body: () => ({ approval_status: { id: 3 } }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { approval: mapFreshservice(data.approval, FRESHSERVICE_APPROVAL_PROPERTIES) },
    }
  },
  outputs: {
    approval: {
      type: 'object',
      description: 'The approval',
      properties: FRESHSERVICE_APPROVAL_PROPERTIES,
    },
  },
}
