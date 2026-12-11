import { toBooleanFromInput, toNumberOrNull } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoSendActivationSmsParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoFields, duoInteger, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoSendActivationSmsTool: ToolConfig<DuoSendActivationSmsParams, ToolResponse> = {
  id: 'duo_send_activation_sms',
  name: 'Duo Text Activation Link',
  description: 'Text a Duo Mobile activation link to a phone.',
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
    validSecs: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Seconds the link works (default: 86400, one day)',
    },
    install: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also text a link to install Duo Mobile first (default: false)',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}/send_sms_activation`,
    body: duoFields({
      valid_secs: duoInteger(params.validSecs, 'Valid seconds', { min: 1 })?.toString(),
      install: toBooleanFromInput(params.install) === true ? '1' : undefined,
    }),
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return {
      success: true,
      output: { sent: true, validSecs: toNumberOrNull(record.valid_secs) },
    }
  },
  outputs: {
    sent: { type: 'boolean', description: 'Whether the text was sent' },
    validSecs: { type: 'number', description: 'Seconds the link works', optional: true },
  },
}
