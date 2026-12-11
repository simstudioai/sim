import { toStringOrNull } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoSendVerificationPushParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoText, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoSendVerificationPushTool: ToolConfig<DuoSendVerificationPushParams, ToolResponse> =
  {
    id: 'duo_send_verification_push',
    name: 'Duo Send Verification Push',
    description:
      "Send a help-desk verification push to one of a user's phones. The push shows the returned code so the person can match it. Needs an Admin API credential.",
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
      phoneId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Duo phone ID, starting with DP',
      },
    },
    request: duoRequest('POST', (params) => ({
      path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/send_verification_push`,
      body: { phone_id: duoText(params.phoneId, 'phoneId') },
    })),
    transformResponse: async (response) => {
      const record = await readDuoRecord(response)
      if (typeof record.push_id !== 'string' || !record.push_id) {
        throw new Error('Duo returned an unexpected response without a push ID')
      }
      return {
        success: true,
        output: {
          pushId: record.push_id,
          confirmationCode: toStringOrNull(record.confirmation_code),
        },
      }
    },
    outputs: {
      pushId: { type: 'string', description: 'Push ID, readable for 120 seconds' },
      confirmationCode: { type: 'string', description: 'Code shown in the push', optional: true },
    },
  }
