import {
  DUO_DESKTOP_AUTHENTICATOR_PROPERTIES,
  mapDuoDesktopAuthenticator,
} from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListUserDesktopAuthenticatorsParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoListUserDesktopAuthenticatorsTool: ToolConfig<
  DuoListUserDesktopAuthenticatorsParams,
  ToolResponse
> = {
  id: 'duo_list_user_desktop_authenticators',
  name: 'Duo List User Desktop Authenticators',
  description: 'List the computers where a user signs in with Duo Desktop.',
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
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/desktopauthenticators`,
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { authenticators: items.map(mapDuoDesktopAuthenticator), nextOffset, totalObjects },
    }
  },
  outputs: {
    authenticators: {
      type: 'array',
      description: 'Desktop authenticators',
      items: { type: 'object', properties: DUO_DESKTOP_AUTHENTICATOR_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
