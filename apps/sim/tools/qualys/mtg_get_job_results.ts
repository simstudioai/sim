import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  QUALYS_MITIGATION_DEVICE_RESULT_OUTPUT_PROPERTIES,
  qualysJobResultsOutputs,
} from '@/tools/qualys/outputs'
import type {
  QualysGetMitigationJobResultsParams,
  QualysGetMitigationJobResultsResponse,
} from '@/tools/qualys/types'
import { QUALYS_CREDENTIAL_OAUTH, QUALYS_CREDENTIAL_PARAMS } from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysMtgGetJobResultsTool: InternalToolConfig<
  QualysGetMitigationJobResultsParams,
  QualysGetMitigationJobResultsResponse
> = {
  id: 'qualys_mtg_get_job_results',
  name: 'Qualys Get Mitigation Job Results',
  description:
    'Get per-device results of a Qualys mitigation job, one page at a time, with each status explained. Paging stops after 10,000 records in all; narrow the query to reach more.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    jobId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Mitigation job ID, from List Mitigation Jobs',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "QQL filter on device results, for example assetName:'web-01'",
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort as JSON, for example [{"status":"asc"}]',
    },
    pageNumber: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page to return, counting from 0 (default 0)',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Rows per page, 1 to 1000 (default 10)',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      jobId: params.jobId,
      query: params.query,
      sort: params.sort,
      pageNumber: params.pageNumber,
      pageSize: params.pageSize,
    }),
  },

  outputs: {
    ...qualysJobResultsOutputs(QUALYS_MITIGATION_DEVICE_RESULT_OUTPUT_PROPERTIES),
  },
}
