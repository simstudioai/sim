import type { TaplioConnectionResponse, TaplioUsernameParams } from '@/tools/taplio/types'
import { TAPLIO_CONNECTION_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioConnection,
  readTaplioData,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const taplioGetConnectionRequestTool: ToolConfig<
  TaplioUsernameParams,
  TaplioConnectionResponse
> = {
  id: 'taplio_get_connection_request',
  name: 'Taplio Get Connection Request',
  description: 'Get a connection request sent through Taplio with its status.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    username: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'LinkedIn username, the part after linkedin.com/in/ (jane-doe for linkedin.com/in/jane-doe)',
    },
  },
  request: {
    url: (params) =>
      buildTaplioUrl(`/connections/${safeUrlPathSegment(params.username, 'username')}`),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data } = await readTaplioData(response)
    return { success: true, output: { connection: mapTaplioConnection(data) } }
  },
  outputs: {
    connection: {
      type: 'json',
      description: 'Connection request',
      properties: TAPLIO_CONNECTION_PROPERTIES,
    },
  },
}
