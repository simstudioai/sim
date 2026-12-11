import { duoRequest } from '@/tools/duo/request'
import type { DuoGetVerificationPushParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_OUTCOME_OUTPUTS,
  duoText,
  readDuoRecord,
} from '@/tools/duo/utils'
import { readPushOutcome } from '@/tools/duo/verification'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetVerificationPushTool: ToolConfig<DuoGetVerificationPushParams, ToolResponse> = {
  id: 'duo_get_verification_push',
  name: 'Duo Get Verification Push',
  description:
    'Read the answer to a verification push. Duo keeps it for 120 seconds after sending, then reports it as not found.',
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
    pushId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Push ID from Send Verification Push',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/verification_push_response`,
    query: { push_id: duoText(params.pushId, 'pushId') },
  })),
  transformResponse: async (response, params) => {
    const record = await readDuoRecord(response)
    return { success: true, output: readPushOutcome(record, duoText(params?.pushId, 'pushId')) }
  },
  outputs: {
    ...DUO_OUTCOME_OUTPUTS,
    pushId: { type: 'string', description: 'Push ID' },
  },
  dryRunOutput: () => ({ verified: false, result: 'waiting' }),
}
