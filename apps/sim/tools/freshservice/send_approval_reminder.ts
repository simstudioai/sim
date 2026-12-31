import type {
  FreshserviceApprovalIdResponse,
  FreshserviceSendApprovalReminderParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceApprovalPath,
  freshserviceId,
  freshserviceUrl,
  parseFreshserviceId,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceSendApprovalReminderTool: ToolConfig<
  FreshserviceSendApprovalReminderParams,
  FreshserviceApprovalIdResponse
> = {
  id: 'freshservice_send_approval_reminder',
  name: 'Freshservice Send Approval Reminder',
  description: 'Remind an approver about a pending approval.',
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
        `${freshserviceApprovalPath(params)}/approvals/${freshserviceId(params.approvalId, 'approvalId')}/remind`
      ),
    method: 'PUT',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { approvalId: parseFreshserviceId(params?.approvalId) ?? '' },
  }),
  outputs: {
    approvalId: { type: 'string', description: 'ID of the approval' },
  },
}
