import { duoRequest } from '@/tools/duo/request'
import type { DuoDeleteDesktopAuthenticatorParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeleteDesktopAuthenticatorTool: ToolConfig<
  DuoDeleteDesktopAuthenticatorParams,
  ToolResponse
> = {
  id: 'duo_delete_desktop_authenticator',
  name: 'Duo Delete Desktop Authenticator',
  description: 'Remove a Duo Desktop authenticator from a user.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    dakey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Authenticator key from List User Desktop Authenticators',
    },
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/desktop_authenticators/${safeUrlPathSegment(params.dakey, 'dakey')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, dakey: params?.dakey ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the authenticator was deleted' },
    dakey: { type: 'string', description: 'Authenticator key', nullable: true },
  },
}
