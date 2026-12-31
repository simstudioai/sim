import { ErrorExtractorId } from '@/tools/error-extractors'
import type { QualysListReportsParams, QualysListReportsResponse } from '@/tools/qualys/types'
import { QUALYS_CREDENTIAL_OAUTH, QUALYS_CREDENTIAL_PARAMS } from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysPmListReportsTool: InternalToolConfig<
  QualysListReportsParams,
  QualysListReportsResponse
> = {
  id: 'qualys_pm_list_reports',
  name: 'Qualys List Reports',
  description:
    'List recent Qualys Patch Management reports with their status. Qualys allows this call only 10 times an hour for the whole subscription, so call it once after waiting several minutes for a report, never in a polling loop.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Reports to return, 1 to 100',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      limit: params.limit,
    }),
  },

  outputs: {
    reports: {
      type: 'array',
      description: 'Reports, newest first',
      items: {
        type: 'object',
        properties: {
          reportId: { type: 'string', nullable: true, description: 'Report ID' },
          type: {
            type: 'string',
            nullable: true,
            description: 'Report type, such as JOB_PROGRESS',
          },
          name: { type: 'string', nullable: true, description: 'Report name' },
          description: { type: 'string', nullable: true, description: 'Report description' },
          status: {
            type: 'number',
            nullable: true,
            description: 'Report status code as Qualys sends it',
          },
          platform: { type: 'string', nullable: true, description: 'Windows or Linux' },
          query: { type: 'string', nullable: true, description: 'Query the report was built from' },
          createdDate: {
            type: 'number',
            nullable: true,
            description: 'When the report was requested, in epoch milliseconds',
          },
          expirationDate: {
            type: 'number',
            nullable: true,
            description: 'When the report expires, in epoch milliseconds',
          },
          fileSize: { type: 'string', nullable: true, description: 'File size' },
        },
      },
    },
    count: { type: 'number', description: 'Reports returned' },
  },
}
