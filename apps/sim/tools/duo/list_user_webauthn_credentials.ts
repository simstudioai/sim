import { DUO_USER_WEBAUTHN_PROPERTIES, mapDuoUserWebauthnCredential } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListUserWebauthnCredentialsParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoPage } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoListUserWebauthnCredentialsTool: ToolConfig<
  DuoListUserWebauthnCredentialsParams,
  ToolResponse
> = {
  id: 'duo_list_user_webauthn_credentials',
  name: 'Duo List User Security Keys',
  description: "List one user's security keys, passkeys, and platform authenticators.",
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
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/webauthncredentials`,
  })),
  transformResponse: async (response) => {
    const { items } = await readDuoPage(response)
    return { success: true, output: { credentials: items.map(mapDuoUserWebauthnCredential) } }
  },
  outputs: {
    credentials: {
      type: 'array',
      description: 'Security keys and passkeys',
      items: { type: 'object', properties: DUO_USER_WEBAUTHN_PROPERTIES },
    },
  },
}
