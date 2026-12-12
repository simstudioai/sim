import { duoRequest } from '@/tools/duo/request'
import type { DuoDeleteWebauthnCredentialParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeleteWebauthnCredentialTool: ToolConfig<
  DuoDeleteWebauthnCredentialParams,
  ToolResponse
> = {
  id: 'duo_delete_webauthn_credential',
  name: 'Duo Delete Security Key',
  description: 'Remove a security key or passkey so it can no longer be used to sign in.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    webauthnKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Credential key from a List Security Keys operation',
    },
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/webauthncredentials/${safeUrlPathSegment(params.webauthnKey, 'webauthnKey')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, webauthnKey: params?.webauthnKey ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the credential was deleted' },
    webauthnKey: { type: 'string', description: 'Credential key', optional: true },
  },
}
