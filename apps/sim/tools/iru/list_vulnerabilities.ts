import { toRecord } from '@sim/utils/object'
import { normalizeStringArray } from '@/lib/core/utils/arrays'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  IruListVulnerabilitiesParams,
  IruListVulnerabilitiesResponse,
} from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  IRU_VULNERABILITY_PAGE_PARAMS,
  IRU_VULNERABILITY_PROPERTIES,
  iruHeaders,
  iruUrl,
  iruVulnerabilityQuery,
  mapIruVulnerability,
  readIruVulnerabilityPage,
  textOrNull,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruListVulnerabilitiesTool: ToolConfig<
  IruListVulnerabilitiesParams,
  IruListVulnerabilitiesResponse
> = {
  id: 'iru_list_vulnerabilities',
  name: 'Iru List Vulnerabilities',
  description:
    'List the vulnerabilities Iru found across the fleet, one per CVE. Needs Iru Vulnerability Management.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    vulnerabilityFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON filter on cve_id, software, severity, first_detection_date, or status, such as {"severity":{"in":["High"]}}',
    },
    vulnerabilitySort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort field: age, cve_id, cvss_score, device_count, known_exploit, software, severity, or status',
    },
    ...IRU_VULNERABILITY_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      iruUrl(params, '/vulnerability-management/vulnerabilities', iruVulnerabilityQuery(params)),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response, params) => {
    const { results, count, hasMore } = readIruVulnerabilityPage(await response.json(), params)
    return {
      success: true,
      output: {
        vulnerabilities: results.map((value) => {
          const data = toRecord(value)
          return {
            ...mapIruVulnerability(data),
            software: normalizeStringArray(data.software),
            status: textOrNull(data.status),
          }
        }),
        count,
        hasMore,
      },
    }
  },
  outputs: {
    vulnerabilities: {
      type: 'array',
      description: 'Vulnerabilities on this page',
      items: {
        type: 'json',
        properties: {
          ...IRU_VULNERABILITY_PROPERTIES,
          software: { type: 'array', description: 'Affected software', items: { type: 'string' } },
          status: { type: 'string', description: 'Status, such as Active', nullable: true },
        },
      },
    },
    count: { type: 'number', description: 'Total matching vulnerabilities', nullable: true },
    hasMore: { type: 'boolean', description: 'Whether another page follows' },
  },
}
