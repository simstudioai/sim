import { QUALYS_KB_VULNERABILITY_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type {
  QualysGetKbVulnerabilitiesParams,
  QualysGetKbVulnerabilitiesResponse,
} from '@/tools/qualys/types'
import {
  createQualysTransformResponse,
  QUALYS_CREDENTIAL_OAUTH,
  QUALYS_CREDENTIAL_PARAMS,
} from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysGetKbVulnerabilitiesTool: InternalToolConfig<
  QualysGetKbVulnerabilitiesParams,
  QualysGetKbVulnerabilitiesResponse
> = {
  id: 'qualys_get_kb_vulnerabilities',
  name: 'Qualys Get Vulnerability Details',
  description:
    'Look up QIDs in the Qualys KnowledgeBase: title, severity, CVEs, CVSS, whether a patch exists, and whether the QID is in the CISA Known Exploited Vulnerabilities catalog.',
  version: '1.0.0',
  effect: 'read',

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    qids: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'QIDs, comma separated, ranges allowed (for example 105943,90000-90010)',
    },
    details: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Basic (default) or All; All adds diagnosis, consequence and solution text',
    },
  },

  operation: {
    input: (params) => ({
      operation: 'qualys_get_kb_vulnerabilities',
      accessToken: params.accessToken,
      domain: params.domain,
      qids: params.qids,
      details: params.details,
    }),
  },

  transformResponse: createQualysTransformResponse<QualysGetKbVulnerabilitiesResponse>(
    'Failed to get Qualys vulnerability details'
  ),

  outputs: {
    vulnerabilities: {
      type: 'array',
      description: 'One entry per QID found',
      items: { type: 'object', properties: QUALYS_KB_VULNERABILITY_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'QIDs returned' },
  },
}
