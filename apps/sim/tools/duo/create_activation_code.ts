import { toBooleanFromInput, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoCreateActivationCodeParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoFields, duoInteger, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoCreateActivationCodeTool: ToolConfig<DuoCreateActivationCodeParams, ToolResponse> =
  {
    id: 'duo_create_activation_code',
    name: 'Duo Create Activation Link',
    description:
      "Create a link and QR code that activate Duo Mobile on a phone. Whoever opens it can approve sign-ins for that phone's user.",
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
        description: 'Also include a link to install Duo Mobile (default: false)',
      },
    },
    request: duoRequest('POST', (params) => ({
      path: `/admin/v1/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}/activation_url`,
      body: duoFields({
        valid_secs: duoInteger(params.validSecs, 'Valid seconds', { min: 1 })?.toString(),
        install: toBooleanFromInput(params.install) === true ? '1' : undefined,
      }),
    })),
    transformResponse: async (response) => {
      const record = await readDuoRecord(response)
      if (typeof record.activation_url !== 'string') {
        throw new Error('Duo returned an unexpected response')
      }
      return {
        success: true,
        output: {
          activationLinkSecret: record.activation_url,
          activationQrCodeSecret: toStringOrNull(record.activation_barcode),
          installationUrl: toStringOrNull(record.installation_url),
          validSecs: toNumberOrNull(record.valid_secs),
        },
      }
    },
    outputs: {
      activationLinkSecret: {
        type: 'string',
        description:
          'Activation link. Hidden in run logs, but readable by later blocks and by an agent',
      },
      activationQrCodeSecret: {
        type: 'string',
        description: 'URL of a QR code with the same activation',
        optional: true,
      },
      installationUrl: {
        type: 'string',
        description: 'Link to install Duo Mobile, when requested',
        optional: true,
      },
      validSecs: { type: 'number', description: 'Seconds the link works', optional: true },
    },
  }
