import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FigmaGetFileNodesParams, FigmaGetFileNodesResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaInteger,
  figmaList,
  figmaNodeIds,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetFileNodesTool: ToolConfig<FigmaGetFileNodesParams, FigmaGetFileNodesResponse> =
  {
    id: 'figma_get_file_nodes',
    name: 'Figma Get File Nodes',
    description:
      'Read specific nodes of a Figma file, such as frames or layers, with their subtrees. A node ID is the node-id in a Figma URL, written with a colon (1:2).',
    version: '1.0.0',
    effect: 'read',
    oauth: FIGMA_OAUTH,
    errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
    params: {
      ...FIGMA_AUTH_PARAMS,
      ...FIGMA_FILE_KEY_PARAM,
      ids: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Comma-separated node IDs to read, such as 1:2,1:3',
      },
      version: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Version ID to read, from Get File Versions. Defaults to the current version',
      },
      depth: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description:
          'How deep below each node to go: 1 returns only its direct children. Defaults to the whole subtree',
      },
      geometry: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Set to paths to include vector data',
      },
      pluginData: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Comma-separated plugin IDs and/or "shared", to include data those plugins wrote to the nodes',
      },
    },
    request: {
      ...FIGMA_READ,
      url: (params) => {
        const ids = figmaNodeIds(params.ids)
        if (!ids) throw new Error('ids is required')
        return figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/nodes`, {
          ids,
          version: params.version?.trim(),
          depth: figmaInteger(params.depth, 'depth', { min: 1 }),
          geometry: params.geometry?.trim(),
          plugin_data: figmaList(params.pluginData),
        })
      },
    },
    transformResponse: async (response) => {
      const data = toRecord(await response.json())
      return {
        success: true,
        output: {
          name: toStringOrNull(data.name),
          role: toStringOrNull(data.role),
          lastModified: toStringOrNull(data.lastModified),
          editorType: toStringOrNull(data.editorType),
          thumbnailUrl: toStringOrNull(data.thumbnailUrl),
          version: toStringOrNull(data.version),
          nodes: toRecord(data.nodes),
        },
      }
    },
    outputs: {
      name: { type: 'string', description: 'File name' },
      role: { type: 'string', description: 'Your role on the file: owner, editor or viewer' },
      lastModified: { type: 'string', description: 'When the file was last modified (ISO 8601)' },
      editorType: { type: 'string', description: 'Editor the file belongs to: figma or figjam' },
      thumbnailUrl: { type: 'string', description: 'URL of a thumbnail', nullable: true },
      version: { type: 'string', description: 'Current version number of the file' },
      nodes: {
        type: 'json',
        description:
          'Requested nodes keyed by node ID. Each holds document (the node tree), components, componentSets, styles and schemaVersion; a node that does not exist is null',
      },
    },
  }
