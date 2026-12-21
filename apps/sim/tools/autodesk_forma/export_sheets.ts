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
  AutodeskFormaExportSheetsParams,
  AutodeskFormaSheetExportResponse,
} from '@/tools/autodesk_forma/types'
import { buildSheetExportBody, optionalBoolean } from '@/tools/autodesk_forma/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskFormaExportSheetsTool: InternalToolConfig<
  AutodeskFormaExportSheetsParams,
  AutodeskFormaSheetExportResponse
> = {
  id: 'autodesk_forma_export_sheets',
  name: 'Autodesk Forma Export Sheets',
  description:
    'Export Autodesk Construction Cloud sheets to one PDF. Optionally waits for the export and saves the PDF as a file; otherwise returns the export ID to check with Get Sheet Export.',
  version: '1.0.0',
  effect: 'write',
  oauth: AUTODESK_OAUTH,

  params: {
    accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
    credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
    ...FORMA_PROJECT_PARAMS,
    ...FORMA_ACT_AS_USER_PARAMS,
    sheetIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated sheet IDs to export (up to 1,000), from List Sheets',
    },
    outputFileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name of the PDF without the extension (max 255 characters)',
    },
    includeStandardMarkups: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Include published and unpublished standard markups (the API includes them by default)',
    },
    includeIssueMarkups: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include published and unpublished issue markups (off by default)',
    },
    includePhotoMarkups: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include published and unpublished photo markups (off by default)',
    },
    waitForCompletion: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Wait for the export to finish and save the PDF as a file (default true). When false, returns the export ID right away',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      projectId: params.projectId,
      userId: params.userId,
      body: buildSheetExportBody(params),
      outputFileName: params.outputFileName,
      waitForCompletion: optionalBoolean(params.waitForCompletion) ?? true,
    }),
  },

  outputs: {
    exportId: SHEET_EXPORT_ID_OUTPUT,
    status: SHEET_EXPORT_STATUS_OUTPUT,
    signedUrl: SHEET_EXPORT_SIGNED_URL_OUTPUT,
    exportError: SHEET_EXPORT_ERROR_OUTPUT,
    file: {
      type: 'file',
      description: 'The exported PDF, when the tool waited for the export to succeed',
      optional: true,
    },
  },
}
