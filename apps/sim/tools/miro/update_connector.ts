import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroConnectorResponse, MiroUpdateConnectorParams } from '@/tools/miro/types'
import {
  mapMiroConnector,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CONNECTOR_ID_PARAM,
  MIRO_CONNECTOR_PROPERTIES,
  MIRO_CONNECTOR_STYLE_PARAMS,
  MIRO_OAUTH,
  miroBoardPath,
  miroConnectorBody,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroUpdateConnectorTool: ToolConfig<MiroUpdateConnectorParams, MiroConnectorResponse> =
  {
    id: 'miro_update_connector',
    name: 'Miro Update Connector',
    description:
      'Reattach a connector to other items, or change its line path, captions, color, or arrowheads.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: MIRO_OAUTH,
    params: {
      ...MIRO_AUTH_PARAMS,
      ...MIRO_BOARD_ID_PARAM,
      ...MIRO_CONNECTOR_ID_PARAM,
      startItemId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'ID of the new start item',
      },
      endItemId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'ID of the new end item; must differ from the start item',
      },
      ...MIRO_CONNECTOR_STYLE_PARAMS,
    },
    request: {
      url: (params) =>
        miroUrl(miroBoardPath(params.boardId, 'connectors', ['connectorId', params.connectorId])),
      method: 'PATCH',
      headers: miroHeaders,
      body: (params) => {
        const body = miroConnectorBody(params)
        if (!body) throw new Error('Provide at least one connector field to change')
        return body
      },
    },
    transformResponse: async (response) => ({
      success: true,
      output: { connector: mapMiroConnector(await response.json()) },
    }),
    outputs: {
      connector: {
        type: 'json',
        description: 'The updated connector',
        properties: MIRO_CONNECTOR_PROPERTIES,
      },
    },
  }
