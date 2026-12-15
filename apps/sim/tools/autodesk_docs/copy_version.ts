import { AUTODESK_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskDocsCopyVersionParams,
  AutodeskDocsCopyVersionResponse,
} from '@/tools/autodesk_docs/types'
import {
  AUTODESK_DOCS_BASE_PARAMS,
  copyableProjectPath,
  dataManagementHeaders,
  dataManagementUrl,
  ITEM_OUTPUT_PROPERTIES,
  includedOf,
  JSON_API_VERSION,
  mapItem,
  mapVersion,
  PROJECT_ID_PARAM,
  requireUrn,
  resourceOf,
  VERSION_OUTPUT_PROPERTIES,
  validDataManagementName,
} from '@/tools/autodesk_docs/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

/**
 * Copies a version onto an existing item as its new tip version (`POST versions?copyFrom=`, the
 * reference's "Successful Copy of a Version" example).
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/reference/http/projects-project_id-versions-POST/
 */
export const autodeskDocsCopyVersionTool: ToolConfig<
  AutodeskDocsCopyVersionParams,
  AutodeskDocsCopyVersionResponse
> = {
  id: 'autodesk_docs_copy_version',
  name: 'Autodesk Docs Copy Version',
  description:
    "Copy a version of a file onto another existing file in the same ACC or BIM 360 project, as that file's new latest version. Files in Project Files copy only to Project Files or below; Plans files only to Plans or below.",
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,
  params: {
    ...AUTODESK_DOCS_BASE_PARAMS,
    projectId: PROJECT_ID_PARAM,
    versionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Version to copy (e.g., "urn:adsk.wipprod:fs.file:vf.abc123?version=2"); use an item tip version ID to copy the latest',
    },
    itemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Existing file (item) that receives the copy as its new version (e.g., "urn:adsk.wipprod:dm.lineage:abc123")',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Name for the new version (defaults to the source version name); a different name renames the file',
    },
  },
  request: {
    url: (params) =>
      dataManagementUrl(`${copyableProjectPath(params.projectId)}/versions`, {
        copyFrom: requireUrn(params.versionId, 'versionId'),
      }),
    method: 'POST',
    headers: (params) => dataManagementHeaders(params, { json: true }),
    body: (params) => {
      const fileName = params.fileName?.trim()
      return {
        jsonapi: JSON_API_VERSION,
        data: {
          type: 'versions',
          attributes: {
            ...(fileName ? { name: validDataManagementName(fileName, 'File name') } : {}),
            extension: { version: '1.0' },
          },
          relationships: {
            item: { data: { type: 'items', id: requireUrn(params.itemId, 'itemId') } },
          },
        },
      }
    },
  },
  transformResponse: async (response) => {
    const body: unknown = await response.json()
    const version = resourceOf(body)
    const item = includedOf(body).find((entry) => entry.type === 'items')
    return {
      success: true,
      output: {
        item: item ? mapItem(item, [version]) : null,
        version: mapVersion(version),
      },
    }
  },
  outputs: {
    item: {
      type: 'json',
      description:
        'The file that received the new version, or null when Autodesk does not return it',
      nullable: true,
      properties: ITEM_OUTPUT_PROPERTIES,
    },
    version: {
      type: 'json',
      description: 'The new version',
      properties: VERSION_OUTPUT_PROPERTIES,
    },
  },
}
