import { ErrorExtractorId } from '@/tools/error-extractors'
import { QUALYS_CVE_SCORE_OUTPUT_PROPERTIES } from '@/tools/qualys/outputs'
import type { QualysGetCveScoresParams, QualysGetCveScoresResponse } from '@/tools/qualys/types'
import { QUALYS_CREDENTIAL_OAUTH, QUALYS_CREDENTIAL_PARAMS } from '@/tools/qualys/utils'
import type { InternalToolConfig } from '@/tools/types'

export const qualysGetCveScoresTool: InternalToolConfig<
  QualysGetCveScoresParams,
  QualysGetCveScoresResponse
> = {
  id: 'qualys_get_cve_scores',
  name: 'Qualys Get CVE Scores',
  description:
    'Get the Qualys Vulnerability Score (QVS) for CVEs, with CVSS, EPSS, exploit maturity, threat actors and the CISA Known Exploited Vulnerabilities flag.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: QUALYS_CREDENTIAL_OAUTH,

  params: {
    ...QUALYS_CREDENTIAL_PARAMS,
    cves: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'CVE IDs, comma separated, for example CVE-2021-44228,CVE-2023-4863',
    },
    details: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'All (default) includes the contributing factors; Basic returns the score only',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      domain: params.domain,
      cves: params.cves,
      details: params.details,
    }),
  },

  outputs: {
    scores: {
      type: 'array',
      description: 'One entry per CVE Qualys scored',
      items: { type: 'object', properties: QUALYS_CVE_SCORE_OUTPUT_PROPERTIES },
    },
    count: { type: 'number', description: 'CVEs returned' },
  },
}
