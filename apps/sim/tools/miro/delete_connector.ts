import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroConnectorParams, MiroDeleteResponse } from '@/tools/miro/types'
import {
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CONNECTOR_ID_PARAM,
  MIRO_OAUTH,
  miroBoardPath,
  miroHeaders,
  miroUrl,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroDeleteConnectorTool: ToolConfig<MiroConnectorParams, MiroDeleteResponse> = {
  id: 'miro_delete_connector',
  name: 'Miro Delete Connector',
  description: 'Delete a connector line from a board.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: { ...MIRO_AUTH_PARAMS, ...MIRO_BOARD_ID_PARAM, ...MIRO_CONNECTOR_ID_PARAM },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'connectors', ['connectorId', params.connectorId])),
    method: 'DELETE',
    headers: miroHeaders,
  },
  transformResponse: async () => ({ success: true, output: { deleted: true } }),
  outputs: {
    deleted: { type: 'boolean', description: 'True when the connector was deleted' },
  },
}
