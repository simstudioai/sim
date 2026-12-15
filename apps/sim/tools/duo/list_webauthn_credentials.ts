import { DUO_WEBAUTHN_PROPERTIES, mapDuoWebauthnCredential } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListWebauthnCredentialsParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListWebauthnCredentialsTool: ToolConfig<
  DuoListWebauthnCredentialsParams,
  ToolResponse
> = {
  id: 'duo_list_webauthn_credentials',
  name: 'Duo List Security Keys',
  description: 'List every security key, passkey, and platform authenticator registered in Duo.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Records per page, 1 to 500 (default: 100)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Offset to start from, taken from nextOffset of the previous page',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/admin/v1/webauthncredentials',
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { credentials: items.map(mapDuoWebauthnCredential), nextOffset, totalObjects },
    }
  },
  outputs: {
    credentials: {
      type: 'array',
      description: 'Security keys and passkeys',
      items: { type: 'object', properties: DUO_WEBAUTHN_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
