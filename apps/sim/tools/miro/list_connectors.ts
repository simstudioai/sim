import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { MiroListConnectorsParams, MiroListConnectorsResponse } from '@/tools/miro/types'
import {
  mapMiroConnector,
  mapMiroCursorPage,
  MIRO_AUTH_PARAMS,
  MIRO_BOARD_ID_PARAM,
  MIRO_CONNECTOR_PROPERTIES,
  MIRO_CURSOR_PAGE_OUTPUTS,
  MIRO_OAUTH,
  MIRO_READ,
  miroBoardPath,
  miroText,
  miroUrl,
  miroWholeNumber,
} from '@/tools/miro/utils'
import type { ToolConfig } from '@/tools/types'

export const miroListConnectorsTool: ToolConfig<
  MiroListConnectorsParams,
  MiroListConnectorsResponse
> = {
  id: 'miro_list_connectors',
  name: 'Miro List Connectors',
  description:
    'List the connector lines on a board and the items they join. Returns one page; pass the returned cursor for the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: MIRO_OAUTH,
  params: {
    ...MIRO_AUTH_PARAMS,
    ...MIRO_BOARD_ID_PARAM,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Connectors per page, 10 to 50 (Miro default: 10)',
    },
    cursor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor from the previous page',
    },
  },
  request: {
    url: (params) =>
      miroUrl(miroBoardPath(params.boardId, 'connectors'), {
        limit: miroWholeNumber(params.limit, 'Limit', 10, 50),
        cursor: miroText(params.cursor),
      }),
    ...MIRO_READ,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { connectors: toArray(data.data).map(mapMiroConnector), ...mapMiroCursorPage(data) },
    }
  },
  outputs: {
    connectors: {
      type: 'array',
      description: 'Connectors in this page',
      items: { type: 'json', properties: MIRO_CONNECTOR_PROPERTIES },
    },
    ...MIRO_CURSOR_PAGE_OUTPUTS,
  },
}
