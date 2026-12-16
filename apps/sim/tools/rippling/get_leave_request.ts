import type { RipplingGetLeaveRequestParams } from '@/tools/rippling/types'
import { LEAVE_REQUEST_OUTPUT_PROPERTIES } from '@/tools/rippling/types'
import { leaveRequestOutput } from '@/tools/rippling/utils'
import { RIPPLING_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const ripplingGetLeaveRequestTool: ToolConfig<RipplingGetLeaveRequestParams> = {
  id: 'rippling_get_leave_request',
  name: 'Rippling Get Leave Request',
  description:
    'Get one time-off request with its status, dates, and leave type. Needs the leave-requests.read scope.',
  version: '1.0.0',
  effect: 'read',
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
    expand: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated objects to expand, up to 10: worker, requester, reviewer, leave_type, or a nested field such as worker.manager',
    },
  },
  request: {
    url: (params) => {
      const base = `https://rest.ripplingapis.com/leave-requests/${safeUrlPathSegment(params.id, 'id')}/`
      return params.expand ? `${base}?expand=${encodeURIComponent(params.expand)}` : base
    },
    method: 'GET',
    headers: (params) => ({ Authorization: `Bearer ${params.apiKey}`, Accept: 'application/json' }),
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
