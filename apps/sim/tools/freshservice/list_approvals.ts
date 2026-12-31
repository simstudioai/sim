import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_APPROVAL_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceApprovalsSearchResponse,
  FreshserviceListApprovalsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPageOf,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

function approvalFilter(params: FreshserviceListApprovalsParams) {
  const filter = {
    status: params.status,
    approver_id: freshserviceNumber(params.approverId, 'approverId'),
    parent_id: params.parentId ? freshserviceId(params.parentId, 'parentId') : undefined,
    delegatee_id: freshserviceNumber(params.delegateeId, 'delegateeId'),
  }
  if (Object.values(filter).every((value) => value === undefined || value === '')) {
    throw new Error('Set at least one of status, approverId, parentId or delegateeId')
  }
  return {
    parent: params.parent,
    ...filter,
    level: freshserviceNumber(params.level, 'level'),
    page: freshservicePage(params).page,
  }
}

export const freshserviceListApprovalsTool: ToolConfig<
  FreshserviceListApprovalsParams,
  FreshserviceApprovalsSearchResponse
> = {
  id: 'freshservice_list_approvals',
  name: 'Freshservice List Approvals',
  description:
    'Find approval requests across tickets or changes. Returns up to 30 per page. Set at least one of status, approverId, parentId or delegateeId.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    parent: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Where to look: ticket or change',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'requested, approved, rejected or cancelled',
    },
    approverId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the approver',
    },
    parentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the ticket or change',
    },
    delegateeId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID of the person approving on their behalf',
    },
    level: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Approval level',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) => freshserviceUrl(params.domain, '/approvals', approvalFilter(params)),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        approvals: toArray(data.approvals).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_APPROVAL_PROPERTIES)
        ),
        total: typeof data.total === 'number' ? data.total : null,
        nextPage: freshserviceNextPageOf(data.total, params?.page),
      },
    }
  },
  outputs: {
    approvals: {
      type: 'array',
      description: 'Approvals on this page',
      items: { type: 'object', properties: FRESHSERVICE_APPROVAL_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of matches', nullable: true },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
