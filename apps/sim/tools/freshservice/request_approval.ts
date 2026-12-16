import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_APPROVAL_GROUP_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceApprovalGroupResponse,
  FreshserviceRequestApprovalParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceApprovalPath,
  freshserviceBody,
  freshserviceIds,
  freshserviceNumber,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceRequestApprovalTool: ToolConfig<
  FreshserviceRequestApprovalParams,
  FreshserviceApprovalGroupResponse
> = {
  id: 'freshservice_request_approval',
  name: 'Freshservice Request Approval',
  description:
    'Ask a group of people to approve a service request or change. Only the approvers can approve or reject it, in Freshservice.',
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
    groupName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name of the approval group',
    },
    approverIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated user IDs of the approvers',
    },
    approvalType: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Who must approve: 1 everyone (default), 2 anyone, 3 majority, 4 first responder',
    },
    emailContent: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'HTML of the email to send; the account default when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(params.domain, `${freshserviceApprovalPath(params)}/approval-groups`),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        name: params.groupName,
        approval_type: freshserviceNumber(params.approvalType, 'approvalType') ?? 1,
        approver_ids: freshserviceIds(params.approverIds, 'approverIds'),
        email_content: params.emailContent,
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        approvalGroup: mapFreshservice(data.approval_group, FRESHSERVICE_APPROVAL_GROUP_PROPERTIES),
      },
    }
  },
  outputs: {
    approvalGroup: {
      type: 'object',
      description: 'The approval group',
      properties: FRESHSERVICE_APPROVAL_GROUP_PROPERTIES,
    },
  },
}
