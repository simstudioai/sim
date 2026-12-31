import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudSearchCommandResultsResponse,
  JumpCloudSearchParams,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_COMMAND_RESULT_PROPERTIES,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudSearchBody,
  jumpcloudV1Url,
  mapJumpCloudCommandResult,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * JumpCloud documents this route's filter as `field:$operator:value` text, while its other search
 * routes take JSON; both are accepted, and text is sent as given.
 */
function buildCommandResultsBody(params: JumpCloudSearchParams): Record<string, unknown> {
  const filter = typeof params.filter === 'string' ? params.filter.trim() : params.filter
  if (typeof filter !== 'string' || !filter || filter.startsWith('{') || filter.startsWith('[')) {
    return jumpcloudSearchBody(params, ['name'])
  }
  return { ...jumpcloudSearchBody({ ...params, filter: undefined }, ['name']), filter }
}

export const jumpcloudSearchCommandResultsTool: ToolConfig<
  JumpCloudSearchParams,
  JumpCloudSearchCommandResultsResponse
> = {
  id: 'jumpcloud_search_command_results',
  name: 'JumpCloud Search Command Results',
  description:
    'Find the results of commands run on JumpCloud devices, such as every result of one Run Command call by its workflowInstanceId. Output and errors are cut to their first 40 characters; read one result with Get Command Result for the full output. Returns one page; use skip to read the next.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    searchTerm: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Text to match partially, such as part of a command name',
    },
    searchFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated fields the search term is matched against. Defaults to name',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter as field:$operator:value, such as workflowInstanceId:$eq:62f3c599ec4e928499069c7f, or an exact-match JSON filter',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) => jumpcloudV1Url(params, '/search/commandresults', jumpcloudPageQuery(params)),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: buildCommandResultsBody,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        results: toArray(data.results).map(mapJumpCloudCommandResult),
        totalCount: toNumberOrNull(data.totalCount),
      },
    }
  },
  outputs: {
    results: {
      type: 'array',
      description: 'Command results on this page',
      items: { type: 'json', properties: JUMPCLOUD_COMMAND_RESULT_PROPERTIES },
    },
    totalCount: {
      type: 'number',
      description: 'Total command results matching the search',
      nullable: true,
    },
  },
}
