import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsRenameItemParams,
  AutodeskDocsRenameItemResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  dataManagementHeaders,
  dataManagementUrl,
  ITEM_ID_PARAM,
  ITEM_OUTPUT_PROPERTIES,
  includedOf,
  isBim360ProjectId,
  JSON_API_VERSION,
  mapItem,
  PROJECT_ID_PARAM,
  projectPath,
  requireUrn,
  resourceOf,
  urnSegment,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Autodesk does not support renaming an item in BIM 360 or ACC (`b.` projects): its docs say to
 * upload a new version under the new name instead, so the call is refused before it is sent.
 */
function requireRenamableProject(projectId: string): string {
  if (isBim360ProjectId(projectId)) {
    throw new Error(
      'Autodesk does not support renaming files in ACC or BIM 360 projects. Upload a new version of the file with the new name instead (Upload File with an Item ID and a File Name).'
    )
  }
  return projectPath(projectId)
}

export const autodeskDocsRenameItemTool: ToolConfig<
  AutodeskDocsRenameItemParams,
  AutodeskDocsRenameItemResponse
> = {
  id: 'autodesk_docs_rename_item',
  name: 'Autodesk Docs Rename Item',
  description:
    'Rename a file (item) in a Fusion Team, BIM 360 Team, or A360 project. Not available in ACC or BIM 360 Docs projects; there, upload a new version with the new name.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    itemId: ITEM_ID_PARAM,
    displayName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'New name for the item, 1 to 255 characters',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(
        `${requireRenamableProject(params.projectId)}/items/${urnSegment(params.itemId, 'itemId')}`
      ),
    method: 'PATCH',
    headers: (params) => dataManagementHeaders(params, { json: true }),
    body: (params) => {
      const displayName = params.displayName?.trim()
      if (!displayName) throw new Error('New name is required')
      return {
        jsonapi: JSON_API_VERSION,
        data: {
          type: 'items',
          id: requireUrn(params.itemId, 'itemId'),
          attributes: { displayName },
        },
      }
    },
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    return { success: true, output: { item: mapItem(resourceOf(body), includedOf(body)) } }
  },
  outputs: {
    item: { type: 'json', description: 'The renamed item', properties: ITEM_OUTPUT_PROPERTIES },
  },
}
