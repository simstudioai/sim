import { toBooleanFromInput } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoSetPhoneQuarantineParams } from '@/tools/duo/types'
import {
  assertDuoSuccess,
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  duoFields,
  quarantineStatus,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoSetPhoneQuarantineTool: ToolConfig<DuoSetPhoneQuarantineParams, ToolResponse> = {
  id: 'duo_set_phone_quarantine',
  name: 'Duo Quarantine Phone',
  description:
    'Block a phone from being used to sign in, or restore it. Needs Duo Advantage or Premier.',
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
    quarantined: {
      type: 'boolean',
      required: true,
      visibility: 'user-or-llm',
      description: 'True to block the phone, false to restore it',
    },
    reason: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reason, up to 1024 characters',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v2/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}/quarantine_status`,
    body: duoFields({
      quarantine_status: quarantineStatus(params.quarantined),
      quarantine_status_reason: params.reason,
    }),
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: {
        phoneId: params?.phoneId ?? null,
        quarantined: toBooleanFromInput(params?.quarantined) ?? null,
      },
    }
  },
  outputs: {
    phoneId: { type: 'string', description: 'Phone ID', optional: true },
    quarantined: {
      type: 'boolean',
      description: 'Whether the phone is now blocked',
      optional: true,
    },
  },
}
