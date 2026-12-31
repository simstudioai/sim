import type { RipplingCreateLeaveRequestParams } from '@/tools/rippling/types'
import { LEAVE_REQUEST_FIELD_PARAMS, LEAVE_REQUEST_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import {
  assertLeaveTypeOrPolicy,
  leaveRequestBody,
  leaveRequestOutput,
} from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

export const ripplingCreateLeaveRequestTool: ToolConfig<RipplingCreateLeaveRequestParams> = {
  id: 'rippling_create_leave_request',
  name: 'Rippling Create Leave Request',
  description:
    'Create a time-off request for a worker. A PENDING request goes through the approval chain; an APPROVED one records leave that was already approved and needs PTO admin or leave request manager access to the worker. Not idempotent: a retry can create a second request. Needs the leave-requests.read-write scope.',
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
    workerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the worker taking the leave',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'PENDING (default) or APPROVED',
    },
    startDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First day of leave (YYYY-MM-DD)',
    },
    endDate: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last day of leave (YYYY-MM-DD)',
    },
    requesterId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the worker submitting the request, if not the worker taking the leave',
    },
    ...LEAVE_REQUEST_FIELD_PARAMS,
  },
  request: {
    url: 'https://rest.ripplingapis.com/leave-requests/',
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      assertLeaveTypeOrPolicy(params)
      return {
        worker_id: params.workerId,
        ...(params.requesterId ? { requester_id: params.requesterId } : {}),
        ...leaveRequestBody({ ...params, status: params.status || 'PENDING' }),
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
