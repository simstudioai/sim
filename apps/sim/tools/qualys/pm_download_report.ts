import { ErrorExtractorId } from '@/tools/error-extractors'
import { QUALYS_REASON_CODE_OUTPUT } from '@/tools/qualys/outputs'
import type { QualysDownloadReportParams, QualysDownloadReportResponse } from '@/tools/qualys/types'
import { QUALYS_CREDENTIAL_OAUTH, QUALYS_CREDENTIAL_PARAMS } from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmDownloadReportTool: InternalToolConfig<
  QualysDownloadReportParams,
  QualysDownloadReportResponse
> = {
  id: 'qualys_pm_download_report',
  name: 'Qualys Download Report',
  description:
    'Download a ready Qualys Patch Management report as a CSV file, with the table of patch failure reason codes it can contain. Qualys allows this call only 10 times an hour for the whole subscription, so call it once, several minutes after creating the report, never in a retry loop.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Report ID, from Create Job Progress Report or List Reports',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      reportId: params.reportId,
    }),
  },

  outputs: {
    file: { type: 'file', description: 'The report CSV, stored in execution files' },
    reportId: { type: 'string', description: 'Report ID' },
    name: { type: 'string', description: 'File name' },
    size: { type: 'number', description: 'File size in bytes' },
    compression: {
      type: 'string',
      description: 'How Qualys sent the file before Sim unpacked it: gzip, zip or none',
    },
    reasonCodes: QUALYS_REASON_CODE_OUTPUT,
  },
}
