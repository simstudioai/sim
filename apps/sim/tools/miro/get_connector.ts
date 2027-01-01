import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroConnectorParams, MiroConnectorResponse } from '@/tools/miro/types'
import {
  mapMiroConnector,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CONNECTOR_ID_PARAM,
  MIRO_CONNECTOR_PROPERTIES,
  MIRO_OAUTH,
  MIRO_READ,
  miroBoardPath,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroGetConnectorTool: ToolConfig<MiroConnectorParams, MiroConnectorResponse> = {
  id: 'miro_get_connector',
  name: 'Miro Get Connector',
  description: 'Read a connector line: the items it joins, its captions, and its style.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_CONNECTOR_ID_PARAM },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'connectors', ['connectorId', params.connectorId])),
    ...MIRO_READ,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { connector: mapMiroConnector(await response.json()) },
  }),
  outputs: {
    connector: {
      type: 'json',
      description: 'The connector',
      properties: MIRO_CONNECTOR_PROPERTIES,
    },
  },
}
