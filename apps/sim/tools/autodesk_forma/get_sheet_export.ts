import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  AUTODESK_OAUTH,
} from '@/tools/autodesk/shared'
import {
  SHEET_EXPORT_ERROR_OUTPUT,
  SHEET_EXPORT_ID_OUTPUT,
  SHEET_EXPORT_SIGNED_URL_OUTPUT,
  SHEET_EXPORT_STATUS_OUTPUT,
} from '@/tools/autodesk_forma/outputs'
import { FORMA_ACT_AS_USER_PARAMS, FORMA_PROJECT_PARAMS } from '@/tools/autodesk_forma/params'
import type {
  AutodeskFormaGetSheetExportParams,
  AutodeskFormaSheetExportResponse,
} from '@/tools/autodesk_forma/types'
import {
  formaPathId,
  formaProjectUrl,
  mapSheetExport,
  sheetsHeaders,
} from '@/tools/autodesk_forma/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskFormaGetSheetExportTool: ToolConfig<
  AutodeskFormaGetSheetExportParams,
  AutodeskFormaSheetExportResponse
> = {
  id: 'autodesk_forma_get_sheet_export',
  name: 'Autodesk Forma Get Sheet Export',
  description:
    'Check a sheet PDF export job in an Autodesk Construction Cloud project and get its download URL once it succeeds. Only the user who started the export can get the URL.',
  version: '1.0.0',
  effect: 'read',
  oauth: AUTODESK_OAUTH,
  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    ...FORMA_PROJECT_PARAMS,
    ...FORMA_ACT_AS_USER_PARAMS,
    exportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Export job ID returned by Export Sheets',
    },
  },

  request: {
    url: (params) =>
      formaProjectUrl(
        '/construction/sheets/v1',
        params.projectId,
        `/exports/${formaPathId(params.exportId, 'Export ID')}`
      ),
    method: 'GET',
    headers: (params) => sheetsHeaders(params),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapSheetExport(data) }
  },

  outputs: {
    exportId: SHEET_EXPORT_ID_OUTPUT,
    status: SHEET_EXPORT_STATUS_OUTPUT,
    signedUrl: SHEET_EXPORT_SIGNED_URL_OUTPUT,
    exportError: SHEET_EXPORT_ERROR_OUTPUT,
  },
}
