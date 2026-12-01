import { toArray } from '@sim/utils/object'
import type {
  TaplioListConnectionRequestsParams,
  TaplioListConnectionRequestsResponse,
} from '@/tools/taplio/types'
import { TAPLIO_CONNECTION_PROPERTIES } from '@/tools/taplio/types'
import {
  buildTaplioUrl,
  mapTaplioConnection,
  readTaplioData,
  TAPLIO_NEXT_CURSOR_OUTPUT,
  taplioAuthParams,
  taplioHeaders,
  taplioOAuth,
  taplioPageParams,
} from '@/tools/taplio/utils'
import type { ToolConfig } from '@/tools/types'

export const taplioListConnectionRequestsTool: ToolConfig<
  TaplioListConnectionRequestsParams,
  TaplioListConnectionRequestsResponse
> = {
  id: 'taplio_list_connection_requests',
  name: 'Taplio List Connection Requests',
  description: 'List the connection requests sent through Taplio, newest first.',
  version: '1.0.0',
  effect: 'read',
  oauth: taplioOAuth,
  params: {
    ...taplioAuthParams,
    ...taplioPageParams,
  },
  request: {
    url: (params) =>
      buildTaplioUrl('/connections', {
        limit: params.limit,
        cursor: params.cursor,
      }),
    method: 'GET',
    headers: (params) => taplioHeaders(params.accessToken),
  },
  transformResponse: async (response) => {
    const { data, nextCursor } = await readTaplioData(response)
    return {
      success: true,
      output: { connections: toArray(data).map(mapTaplioConnection), nextCursor },
    }
  },
  outputs: {
    connections: {
      type: 'array',
      description: 'Connection requests, newest first',
      items: { type: 'object', properties: TAPLIO_CONNECTION_PROPERTIES },
    },
    nextCursor: TAPLIO_NEXT_CURSOR_OUTPUT,
  },
}
