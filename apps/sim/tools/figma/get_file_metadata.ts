import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { FIGMA_USER_PROPERTIES, mapFigmaUser } from '@/tools/figma/outputs'
import type { FigmaFileKeyParams, FigmaGetFileMetadataResponse } from '@/tools/figma/types'
import {
  FIGMA_AUTH_PARAMS,
  FIGMA_FILE_KEY_PARAM,
  FIGMA_OAUTH,
  FIGMA_READ,
  figmaUrl,
} from '@/tools/figma/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const figmaGetFileMetadataTool: ToolConfig<
  FigmaFileKeyParams,
  FigmaGetFileMetadataResponse
> = {
  id: 'figma_get_file_metadata',
  name: 'Figma Get File Metadata',
  description:
    'Read the name, folder, creator, last editor, link access and version of a Figma file without loading its contents.',
  version: '1.0.0',
  effect: 'read',
  oauth: FIGMA_OAUTH,
  errorExtractor: ErrorExtractorId.FIGMA_ERRORS,
  params: {
    ...FIGMA_AUTH_PARAMS,
    ...FIGMA_FILE_KEY_PARAM,
  },
  request: {
    ...FIGMA_READ,
    url: (params) => figmaUrl(`/v1/files/${safeUrlPathSegment(params.fileKey, 'fileKey')}/meta`),
  },
  transformResponse: async (response) => {
    const file = toRecord(toRecord(await response.json()).file)
    return {
      success: true,
      output: {
        name: toStringOrNull(file.name),
        folderName: toStringOrNull(file.folder_name),
        lastTouchedAt: toStringOrNull(file.last_touched_at),
        creator: mapFigmaUser(file.creator),
        lastTouchedBy: mapFigmaUser(file.last_touched_by),
        thumbnailUrl: toStringOrNull(file.thumbnail_url),
        editorType: toStringOrNull(file.editorType),
        role: toStringOrNull(file.role),
        linkAccess: toStringOrNull(file.link_access),
        url: toStringOrNull(file.url),
        version: toStringOrNull(file.version),
      },
    }
  },
  outputs: {
    name: { type: 'string', description: 'File name' },
    folderName: {
      type: 'string',
      description: 'Name of the folder (project) holding the file',
      nullable: true,
    },
    lastTouchedAt: {
      type: 'string',
      description: 'When the file contents were last modified (ISO 8601)',
    },
    creator: {
      type: 'object',
      description: 'Who created the file',
      properties: FIGMA_USER_PROPERTIES,
    },
    lastTouchedBy: {
      type: 'object',
      description: 'Who last modified the file contents',
      nullable: true,
      properties: FIGMA_USER_PROPERTIES,
    },
    thumbnailUrl: { type: 'string', description: 'URL of a thumbnail', nullable: true },
    editorType: {
      type: 'string',
      description: 'Editor the file belongs to: figma, figjam, slides, buzz, sites or make',
    },
    role: {
      type: 'string',
      description: 'Your role on the file: owner, editor or viewer',
      nullable: true,
    },
    linkAccess: {
      type: 'string',
      description: 'Who can open the file link: view, edit, org_view, org_edit or inherit',
      nullable: true,
    },
    url: { type: 'string', description: 'URL of the file', nullable: true },
    version: { type: 'string', description: 'Current version number of the file', nullable: true },
  },
}
