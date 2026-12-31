import type {
  CrowdStrikeQueryHostsParams,
  CrowdStrikeQueryHostsResponse,
} from '@/tools/crowdstrike/types'
import {
  CROWDSTRIKE_CREDENTIAL_OAUTH,
  savedCredentialTokenParam,
} from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'

export const crowdstrikeQueryHostsTool: InternalToolConfig<
  CrowdStrikeQueryHostsParams,
  CrowdStrikeQueryHostsResponse
> = {
  id: 'crowdstrike_query_hosts',
  name: 'CrowdStrike Query Hosts',
  description:
    'Search CrowdStrike Falcon hosts by hostname, IP, platform, or any other Falcon Query Language filter and return their host agent IDs (GET /devices/queries/devices/v1). The IDs are the ones Perform Host Action accepts, for example to contain a host. Requires the "Hosts: Read" API scope.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: CROWDSTRIKE_CREDENTIAL_OAUTH,

  params: {
    clientId: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'CrowdStrike Falcon API client ID',
    },
    clientSecret: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'CrowdStrike Falcon API client secret',
    },
    cloud: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'CrowdStrike Falcon cloud region',
    },
    accessToken: savedCredentialTokenParam('CrowdStrike'),
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Falcon Query Language filter over host fields, for example hostname:'LAPTOP-123' or local_ip:'10.0.0.5'",
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of host agent IDs to return (1-5000)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Pagination offset for the host query',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort expression such as "hostname.asc" or "status.desc"',
    },
  },

  operation: {
    input: (params) => ({
      cloud: params.cloud,
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      accessToken: params.accessToken,
      filter: params.filter,
      limit: params.limit,
      offset: params.offset,
      operation: 'crowdstrike_query_hosts',
      sort: params.sort,
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (!response.ok || data.success === false) {
      throw new Error(data.error || 'Failed to query CrowdStrike hosts')
    }

    return {
      success: true,
      output: data.output,
    }
  },

  outputs: {
    deviceIds: {
      type: 'array',
      description: 'Host agent IDs (AIDs) matching the query',
      items: { type: 'string' },
    },
    count: {
      type: 'number',
      description: 'Number of host agent IDs returned',
    },
    pagination: {
      type: 'json',
      description: 'Pagination metadata (limit, offset, total)',
      nullable: true,
      properties: {
        limit: { type: 'number', description: 'Page size used for the query', nullable: true },
        offset: { type: 'number', description: 'Offset returned by CrowdStrike', nullable: true },
        total: { type: 'number', description: 'Total records available', nullable: true },
      },
    },
  },
}
