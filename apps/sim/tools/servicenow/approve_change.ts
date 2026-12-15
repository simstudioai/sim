import { ErrorExtractorId } from '@/tools/error-extractors'
import { APPROVAL_STATE } from '@/tools/servicenow/constants'
import { authParams } from '@/tools/servicenow/params'
import type {
  ServiceNowApproveChangeParams,
  ServiceNowApproveChangeResponse,
} from '@/tools/servicenow/types'
import {
  buildServiceNowHeaders,
  normalizeInstanceUrl,
  parseServiceNowResponse,
  readChangeSysId,
  toRecordArray,
} from '@/tools/servicenow/utils'
import { SERVICENOW_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const ALLOWED_DECISIONS = new Set<string>([APPROVAL_STATE.APPROVED, APPROVAL_STATE.REJECTED])

export const approveChangeTool: ToolConfig<
  ServiceNowApproveChangeParams,
  ServiceNowApproveChangeResponse
> = {
  id: 'servicenow_approve_change',
  name: 'Approve or Reject ServiceNow Change',
  description:
    "Approve or reject a change request as the authenticated user, through the Change Management API. Records the decision on that user's pending approval for the change, so no approval record sys_id is needed. A rejection requires comments. Fails when the user has no approval to give on the change.",
  version: '1.0.0',
  effect: 'write',
  oauth: SERVICENOW_CREDENTIAL_OAUTH,
  errorExtractor: ErrorExtractorId.SERVICENOW_ERRORS,

  params: {
    ...authParams,
    changeSysId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'sys_id of the change request to approve or reject.',
    },
    decision: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Decision to record: "approved" or "rejected".',
    },
    comments: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reason for the decision. Required when rejecting.',
    },
  },

  request: {
    url: (params) => {
      const baseUrl = normalizeInstanceUrl(params.instanceUrl)
      return `${baseUrl}/api/sn_chg_rest/change/${safeUrlPathSegment(params.changeSysId, 'changeSysId')}/approvals`
    },
    method: 'PATCH',
    headers: (params) => buildServiceNowHeaders(params, { json: true }),
    body: (params) => {
      const decision = String(params.decision ?? '')
        .trim()
        .toLowerCase()
      if (!ALLOWED_DECISIONS.has(decision)) {
        throw new Error(
          `decision must be "${APPROVAL_STATE.APPROVED}" or "${APPROVAL_STATE.REJECTED}"`
        )
      }
      const comments = params.comments?.trim()
      if (decision === APPROVAL_STATE.REJECTED && !comments) {
        throw new Error('comments are required when rejecting a change')
      }
      return comments ? { state: decision, comments } : { state: decision }
    },
  },

  /** The documented sample wraps the change in a one-element array; the parameter table does not. */
  transformResponse: async (response: Response) => {
    const data = await parseServiceNowResponse(response)
    const record = toRecordArray(data.result)[0] ?? null

    return {
      success: true,
      output: {
        sysId: readChangeSysId(record),
        record,
      },
    }
  },

  outputs: {
    sysId: {
      type: 'string',
      description: 'Sys_id of the change request',
      nullable: true,
    },
    record: {
      type: 'json',
      description:
        'The change request after the decision, including its state and type. Its columns depend on the instance; every field is an object of the form {value, display_value}',
      nullable: true,
    },
  },
}
