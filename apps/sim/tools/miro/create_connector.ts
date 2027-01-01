import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroConnectorResponse, MiroCreateConnectorParams } from '@/tools/miro/types'
import {
  mapMiroConnector,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CONNECTOR_PROPERTIES,
  MIRO_CONNECTOR_STYLE_PARAMS,
  MIRO_OAUTH,
  miroBoardPath,
  miroConnectorBody,
  miroHeaders,
  miroText,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroCreateConnectorTool: ToolConfig<MiroCreateConnectorParams, MiroConnectorResponse> =
  {
    id: 'miro_create_connector',
    name: 'Miro Create Connector',
    description:
      'Draw a connector line between two items on a board, with optional captions and arrowheads. Frames cannot be connected.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: MIRO_OAUTH,
    params: {
      ...MIRO_AUTH_PARAMS,
      ...MIRO_BOARD_ID_PARAM,
      startItemId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the item the connector starts at',
      },
      endItemId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the item the connector ends at; must differ from the start item',
      },
      ...MIRO_CONNECTOR_STYLE_PARAMS,
    },
    request: {
      url: (params) => miroUrl(miroBoardPath(params.boardId, 'connectors')),
      method: 'POST',
      headers: miroHeaders,
      body: (params) => {
        if (!miroText(params.startItemId) || !miroText(params.endItemId)) {
          throw new Error('Start item and end item are required')
        }
        return miroConnectorBody(params) ?? {}
      },
    },
    transformResponse: async (response) => ({
      success: true,
      output: { connector: mapMiroConnector(await response.json()) },
    }),
    outputs: {
      connector: {
        type: 'json',
        description: 'The created connector',
        properties: MIRO_CONNECTOR_PROPERTIES,
      },
    },
  }
