import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_RELEASE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceGetReleaseParams,
  FreshserviceReleaseResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetReleaseTool: ToolConfig<
  FreshserviceGetReleaseParams,
  FreshserviceReleaseResponse
> = {
  id: 'freshservice_get_release',
  name: 'Freshservice Get Release',
  description: 'Read a release by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    releaseId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Release ID',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, `/releases/${freshserviceId(params.releaseId, 'releaseId')}`),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { release: mapFreshservice(data.release, FRESHSERVICE_RELEASE_PROPERTIES) },
    }
  },
  outputs: {
    release: {
      type: 'object',
      description: 'The release',
      properties: FRESHSERVICE_RELEASE_PROPERTIES,
    },
  },
}
