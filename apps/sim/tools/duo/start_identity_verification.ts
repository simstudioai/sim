import { dryRunId } from '@/tools/dry-run'
import {
  DUO_IDENTITY_VERIFICATION_PROPERTIES,
  mapDuoIdentityVerification,
} from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoStartIdentityVerificationParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoStartIdentityVerificationTool: ToolConfig<
  DuoStartIdentityVerificationParams,
  ToolResponse
> = {
  id: 'duo_start_identity_verification',
  name: 'Duo Start Identity Verification',
  description:
    'Ask a user to prove their identity with a government ID through Persona, in Duo Mobile. Needs identity verification set up in Duo and Duo Mobile 4.123 or later. Check the result with Get Identity Verification. For a user without an eligible Duo Mobile device, use Start Identity Verification with Code.',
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
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v2/identity_verification/${safeUrlPathSegment(params.userId, 'userId')}/mobile_start`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: mapDuoIdentityVerification(record) }
  },
  outputs: {
    ...DUO_IDENTITY_VERIFICATION_PROPERTIES,
  },
  dryRunOutput: () => ({
    inquiryId: dryRunId('inquiry'),
    verified: false,
    status: 'created',
    flowType: 'mobile',
  }),
}
