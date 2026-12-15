import { QUALYS_HOST_OUTPUT_PROPERTIES, QUALYS_HOST_PAGE_OUTPUTS } from '@/tools/qualys/outputs'
import type { QualysListHostsParams, QualysListHostsResponse } from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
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

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    ids: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only these VMDR host IDs, comma separated, ranges allowed',
    },
    idMin: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Start from this host ID; pass the previous page's nextIdMin",
    },
    osPattern: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only hosts whose operating system matches this regular expression, for example ^Windows',
    },
    tagNames: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only hosts with these asset tags, comma separated tag names',
    },
    tagMatch: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'With tagNames: any (default) or all',
    },
    truncationLimit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Hosts per page, 1 to 1000 (default 100)',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_list_hosts',
      accessToken: params.accessToken,
      domain: params.domain,
      ids: params.ids,
      idMin: params.idMin,
      osPattern: params.osPattern,
      tagNames: params.tagNames,
      tagMatch: params.tagMatch,
      truncationLimit: params.truncationLimit,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysListHostsResponse>(
    'Failed to list Qualys hosts'
  ),

  outputs: {
    hosts: {
      type: 'array',
      description: 'Hosts in this page',
      items: { type: 'object', properties: QUALYS_HOST_OUTPUT_PROPERTIES },
    },
    ...QUALYS_HOST_PAGE_OUTPUTS,
  },
}
