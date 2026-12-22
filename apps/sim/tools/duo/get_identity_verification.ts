import { toStringOrNull } from '@sim/utils/coerce'
import {
  DUO_IDENTITY_VERIFICATION_PROPERTIES,
  mapDuoIdentityVerification,
} from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetIdentityVerificationParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoOptionalText, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const NOT_FOUND = {
  found: false,
  verified: false,
  inquiryId: null,
  status: null,
  flowType: null,
  expiresAt: null,
  updatedAt: null,
  identifier: null,
}

export const duoGetIdentityVerificationTool: ToolConfig<
  DuoGetIdentityVerificationParams,
  ToolResponse
> = {
  id: 'duo_get_identity_verification',
  name: 'Duo Get Identity Verification',
  description:
    "Check a user's latest identity verification. found is false when they have none, or when it is not the one named.",
  version: '1.0.0',
  effect: 'read',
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
      required: false,
      visibility: 'user-or-llm',
      description: 'Only count this verification, from Start Identity Verification',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v2/identity_verification/${safeUrlPathSegment(params.userId, 'userId')}/status`,
  })),
  transformResponse: async (response, params) => {
    const record = await readDuoRecord(response)
    const expected = duoOptionalText(params?.inquiryId)
    if (Object.keys(record).length === 0 || (expected && record.inquiry_id !== expected)) {
      return { success: true, output: { ...NOT_FOUND } }
    }
    return {
      success: true,
      output: {
        found: true,
        ...mapDuoIdentityVerification(record),
        identifier: toStringOrNull(record.identifier),
      },
    }
  },
  outputs: {
    found: { type: 'boolean', description: 'Whether they have a recent verification' },
    ...DUO_IDENTITY_VERIFICATION_PROPERTIES,
    inquiryId: { type: 'string', description: 'Verification (Persona inquiry) ID', nullable: true },
    identifier: {
      type: 'string',
      description: 'Username the person entered at verify.duo.com (web flow only)',
      nullable: true,
    },
  },
  dryRunOutput: () => ({ ...NOT_FOUND }),
}
