import type { PowerBIExportReportParams, PowerBIExportReportResponse } from '@/tools/powerbi/types'
import { POWERBI_ACCESS_TOKEN_PARAM, POWERBI_GROUP_ID_PARAM } from '@/tools/powerbi/utils'
import type { InternalToolConfig } from '@/tools/types'

export const powerbiExportReportTool: InternalToolConfig<
  PowerBIExportReportParams,
  PowerBIExportReportResponse
> = {
  id: 'powerbi_export_report',
  name: 'Power BI Export Report',
  description:
    'Export a report to a file and return it in execution files: Power BI reports as PDF, PowerPoint, or PNG; paginated reports as PDF, PowerPoint, XLSX, DOCX, CSV, XML, MHTML, IMAGE (TIFF), or ACCESSIBLEPDF. Paginated report parameters and identities are not supported, so a paginated report that requires them fails. Waits for the export and its download, up to the timeout; the file can be at most 100 MB. The workspace must be on Premium, Embedded, or Fabric capacity: shared (Pro) capacity is not supported, and Premium Per User supports only paginated reports, one export per five minutes. PNG needs the tenant setting "Export reports as image files", and a multi-page PNG export arrives as a .zip of pages.',
  version: '1.0.0',
  effect: 'write',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    reportId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Power BI report ID',
    },
    format: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'PDF or PPTX for any report; PNG for Power BI reports only; XLSX, DOCX, CSV, XML, MHTML, IMAGE (TIFF), or ACCESSIBLEPDF for paginated reports only',
    },
    pageNames: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      items: { type: 'string' },
      description:
        'Page names (the ReportSection IDs, not display names) to export; omit to export every visible page',
    },
    reportLevelFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Report-level filter in URL filter syntax, e.g. Store/Territory eq 'NC'",
    },
    locale: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Locale to render the report in, e.g. en-us',
    },
    includeHiddenPages: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether to include hidden pages when no page names are given',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the exported file; defaults to the report name',
    },
    timeoutSeconds: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How long to wait for the export and its download, from 30 to 3300 seconds; defaults to 600',
    },
  },
  operation: {
    input: (params) => params,
  },
  outputs: {
    file: { type: 'file', description: 'The exported report, stored in execution files' },
    exportId: { type: 'string', description: 'Power BI export job ID' },
    reportName: { type: 'string', nullable: true, description: 'Report name, when supplied' },
    format: { type: 'string', description: 'Export format that was requested' },
  },
}
