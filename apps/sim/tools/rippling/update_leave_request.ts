import type { RipplingUpdateLeaveRequestParams } from '@/tools/rippling/types'
import { LEAVE_REQUEST_FIELD_PARAMS, LEAVE_REQUEST_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import {
  assertStatusChangeAlone,
  leaveRequestBody,
  leaveRequestOutput,
} from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ripplingUpdateLeaveRequestTool: ToolConfig<RipplingUpdateLeaveRequestParams> = {
  id: 'rippling_update_leave_request',
  name: 'Rippling Update Leave Request',
  description:
    "Edit a pending time-off request, or change its status: APPROVED or REJECTED approves or rejects a pending request (needs PTO admin or leave request manager access to the worker), CANCELED cancels one that was not rejected. Approve, reject or cancel on its own, with workerId, startDate and endDate set to the request's current values; PENDING can go with other edits. Once a request is approved, rejected or canceled only its comments can change. Needs the leave-requests.read-write scope.",
  version: '1.0.0',
  effect: 'write',
  oauth: RIPPLING_CREDENTIAL_OAUTH,
  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Rippling API key',
    },
    id: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Leave request ID',
    },
    workerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the worker taking the leave; required by Rippling on a status change',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New status: PENDING, APPROVED, REJECTED, or CANCELED',
    },
    startDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'First day of leave (YYYY-MM-DD)',
    },
    endDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Last day of leave (YYYY-MM-DD)',
    },
    ...LEAVE_REQUEST_FIELD_PARAMS,
  },
  request: {
    url: (params) =>
      `https://rest.ripplingapis.com/leave-requests/${safeUrlPathSegment(params.id, 'id')}/`,
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      assertStatusChangeAlone(params)
      return {
        ...(params.workerId ? { worker_id: params.workerId } : {}),
        ...leaveRequestBody(params),
      }
    },
  },
  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Rippling API error (${response.status}): ${errorText}`)
    }
    return { success: true, output: leaveRequestOutput(await response.json()) }
  },
  outputs: {
    ...LEAVE_REQUEST_OUTPUT_PROPERTIES,
    __meta: { type: 'json', description: 'Metadata including redacted_fields', optional: true },
  },
}
