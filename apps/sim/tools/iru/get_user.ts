import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruGetUserParams, IruGetUserResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  IRU_USER_PROPERTIES,
  iruHeaders,
  iruUrl,
  mapIruUser,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const iruGetUserTool: ToolConfig<IruGetUserParams, IruGetUserResponse> = {
  id: 'iru_get_user',
  name: 'Iru Get User',
  description: 'Read one Iru directory user, including how many devices are assigned to them.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID, as returned by List Users',
    },
  },
  request: {
    url: (params) => iruUrl(params, `/users/${safeUrlPathSegment(params.userId, 'userId')}`),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { user: mapIruUser(await response.json()) },
  }),
  outputs: {
    user: { type: 'json', description: 'Directory user', properties: IRU_USER_PROPERTIES },
  },
}
