import { duoRequest } from '@/tools/duo/request'
import type { DuoCancelIdentityVerificationParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH, duoText } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoCancelIdentityVerificationTool: ToolConfig<
  DuoCancelIdentityVerificationParams,
  ToolResponse
> = {
  id: 'duo_cancel_identity_verification',
  name: 'Duo Cancel Identity Verification',
  description: 'Cancel an identity verification in progress.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo user ID, starting with DU',
    },
    inquiryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Inquiry ID from Start or Get Identity Verification',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v2/identity_verification/${safeUrlPathSegment(params.userId, 'userId')}/cancel`,
    body: { inquiry_id: duoText(params.inquiryId, 'inquiryId') },
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: {
        canceled: true,
        userId: params?.userId ?? null,
        inquiryId: params?.inquiryId ?? null,
      },
    }
  },
  outputs: {
    canceled: { type: 'boolean', description: 'Whether it was canceled' },
    userId: { type: 'string', description: 'User ID', optional: true },
    inquiryId: { type: 'string', description: 'Inquiry ID', optional: true },
  },
}
