import { toBooleanFromInput, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_BRANCHES_OUTPUT, mapFigmaBranch } from '@/tools/figma/outputs'
import type { FigmaGetFileParams, FigmaGetFileResponse } from '@/tools/figma/types'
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

export const figmaGetFileTool: ToolConfig<FigmaGetFileParams, FigmaGetFileResponse> = {
  id: 'figma_get_file',
  name: 'Figma Get File',
  description:
    'Read a Figma file as JSON: its document tree, components, component sets and styles. Large files can be very big, so limit the result with depth or node IDs.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
    version: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Version ID to read, from Get File Versions. Defaults to the current version',
    },
    ids: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated node IDs, such as 1:2,1:3. Only those nodes, their children and their ancestors are returned',
    },
    depth: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How deep into the document tree to go: 1 returns only pages, 2 pages and their top-level objects. Defaults to the whole tree',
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
        'Comma-separated plugin IDs and/or "shared", to include data those plugins wrote to the document',
    },
    branchData: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: "Include the file's branches, or its main file key when it is a branch",
    },
  },
  request: {
    ...FIGMA_READ,
    url: (params) =>
      figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}`, {
        version: params.version?.trim(),
        ids: figmaNodeIds(params.ids),
        depth: figmaInteger(params.depth, 'depth', { min: 1 }),
        geometry: params.geometry?.trim(),
        plugin_data: figmaList(params.pluginData),
        branch_data: toBooleanFromInput(params.branchData),
      }),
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
        linkAccess: toStringOrNull(data.linkAccess),
        schemaVersion: toNumberOrNull(data.schemaVersion),
        mainFileKey: toStringOrNull(data.mainFileKey),
        document: toRecordOrNull(data.document),
        components: toRecord(data.components),
        componentSets: toRecord(data.componentSets),
        styles: toRecord(data.styles),
        branches: toArray(data.branches).map(mapFigmaBranch),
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
    linkAccess: {
      type: 'string',
      description: 'Share permission of the file link',
      nullable: true,
    },
    schemaVersion: { type: 'number', description: 'File schema version' },
    mainFileKey: {
      type: 'string',
      description: 'Key of the main file, when this file is a branch',
      nullable: true,
    },
    document: {
      type: 'json',
      description:
        'Root DOCUMENT node. Each node has id, name, type and children; other fields depend on the node type',
    },
    components: {
      type: 'json',
      description: 'Components used in the file, keyed by node ID (key, name, description, ...)',
    },
    componentSets: {
      type: 'json',
      description: 'Component sets used in the file, keyed by node ID (key, name, description)',
    },
    styles: {
      type: 'json',
      description: 'Styles used in the file, keyed by style ID (key, name, styleType, description)',
    },
    branches: FIGMA_BRANCHES_OUTPUT,
  },
}
