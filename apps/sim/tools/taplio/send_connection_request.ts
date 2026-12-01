import type { TaplioConnectionResponse, TaplioUsernameParams } from '@/tools/taplio/types'
import { TAPLIO_CONNECTION_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioConnection,
  readTaplioData,
  requiredText,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioSendConnectionRequestTool: ToolConfig<
  TaplioUsernameParams,
  TaplioConnectionResponse
> = {
  id: 'taplio_send_connection_request',
  name: 'Taplio Send Connection Request',
  description:
    "Queue a LinkedIn connection request without a note. Taplio sends it on the account's sending schedule, and it can be cancelled until then.",
  version: '1.0.0',
  effect: 'write',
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
    url: () => buildTaplioUrl('/connections'),
    method: 'POST',
    headers: (params) => taplioHeaders(params.accessToken, true),
    body: (params) => ({
      username: requiredText(params.username, 'Username'),
    }),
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
