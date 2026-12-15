import { ErrorExtractorId } from '@/tools/error-extractors'
import { QUALYS_HOST_OUTPUT_PROPERTIES, QUALYS_HOST_PAGE_OUTPUTS } from '@/tools/qualys/outputs'
import type { QualysListHostsParams, QualysListHostsResponse } from '@/tools/qualys/types'
import {
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
  QUALYS_HOST_FILTER_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysListHostsTool: InternalToolConfig<
  QualysListHostsParams,
  QualysListHostsResponse
> = {
  id: 'qualys_list_hosts',
  name: 'Qualys List Hosts',
  description:
    'List hosts from Qualys VMDR with TruRisk score, asset criticality, agent status and last scan and activity dates. Returns one page; pass nextIdMin back as idMin for the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    ...QUALYS_HOST_FILTER_PARAMS,
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      hostIds: params.hostIds,
      idMin: params.idMin,
      osPattern: params.osPattern,
      tagNames: params.tagNames,
      tagMatch: params.tagMatch,
      truncationLimit: params.truncationLimit,
    }),
  },

  outputs: {
    hosts: {
      type: 'array',
      description: 'Hosts in this page',
      items: { type: 'object', properties: QUALYS_HOST_OUTPUT_PROPERTIES },
    },
    ...QUALYS_HOST_PAGE_OUTPUTS,
  },
}
