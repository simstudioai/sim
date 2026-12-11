import { duoRequest } from '@/tools/duo/request'
import type { DuoSendSmsPasscodesParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoSendSmsPasscodesTool: ToolConfig<DuoSendSmsPasscodesParams, ToolResponse> = {
  id: 'duo_send_sms_passcodes',
  name: 'Duo Text Passcodes',
  description: 'Text a new batch of passcodes to a phone.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    phoneId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo phone ID, starting with DP',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}/send_sms_passcodes`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { sent: true, phoneId: params?.phoneId ?? null } }
  },
  outputs: {
    sent: { type: 'boolean', description: 'Whether the passcodes were sent' },
    phoneId: { type: 'string', description: 'Phone ID', optional: true },
  },
}
