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

export const duoStartIdentityVerificationWithCodeTool: ToolConfig<
  DuoStartIdentityVerificationParams,
  ToolResponse
> = {
  id: 'duo_start_identity_verification_with_code',
  name: 'Duo Start Identity Verification with Code',
  description:
    'Create an access code a user enters at verify.duo.com to prove their identity with a government ID through Persona, in a browser. Works without Duo Mobile. Give the code only to that user; it expires after five minutes. Needs identity verification set up in Duo. Check the result with Get Identity Verification.',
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
    path: `/admin/v2/identity_verification/${safeUrlPathSegment(params.userId, 'userId')}/start`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    if (typeof record.access_code !== 'string' || !record.access_code) {
      throw new Error('Duo returned an unexpected response')
    }
    return {
      success: true,
      output: {
        ...mapDuoIdentityVerification(record),
        accessCodeSecret: record.access_code,
      },
    }
  },
  outputs: {
    ...DUO_IDENTITY_VERIFICATION_PROPERTIES,
    accessCodeSecret: {
      type: 'string',
      description:
        'Code the user enters at verify.duo.com. Hidden in run logs, but readable by later blocks and by an agent',
    },
  },
  dryRunOutput: () => ({
    inquiryId: dryRunId('inquiry'),
    verified: false,
    status: 'created',
    flowType: 'web',
  }),
}
