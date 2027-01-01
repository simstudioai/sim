import type { RampGetDraftBillParams, RampGetDraftBillResponse } from '@/tools/ramp/types'
import { RAMP_DRAFT_BILL_PROPERTIES } from '@/tools/ramp/types'
import { buildRampHeaders, parseRampResponse, projectDraftBill } from '@/tools/ramp/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const rampGetDraftBillTool: ToolConfig<RampGetDraftBillParams, RampGetDraftBillResponse> = {
  id: 'ramp_get_draft_bill',
  name: 'Ramp Get Draft Bill',
  description: 'Fetch a draft bill in Ramp',
  version: '1.0.0',
  effect: 'read',
  oauth: { required: true, provider: 'ramp' },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Ramp OAuth access token',
    },
    draft_bill_id: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Draft bill id',
    },
  },
  request: {
    url: (params) =>
      `https://api.ramp.com/developer/v1/bills/drafts/${safeUrlPathSegment(params.draft_bill_id, 'draft_bill_id')}`,
    method: 'GET',
    headers: (params) => buildRampHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const data = await parseRampResponse(response)
    return { success: true, output: { draftBill: projectDraftBill(data) } }
  },
  outputs: {
    draftBill: {
      type: 'json',
      description: 'Draft bill details',
      properties: RAMP_DRAFT_BILL_PROPERTIES,
    },
  },
}
