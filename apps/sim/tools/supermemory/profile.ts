import { toRecord } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  SUPERMEMORY_PROFILE_MEMORY_PROPERTIES,
  type SupermemoryProfileParams,
  type SupermemoryProfileResponse,
} from '@/tools/supermemory/types'
import {
  mapSupermemoryProfileBuckets,
  mapSupermemoryProfileMemories,
  supermemoryHeaders,
  supermemoryNamespaceParams,
  supermemoryNamespaceUrl,
  supermemoryOAuth,
} from '@/tools/supermemory/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Reads the profile Supermemory maintains for a namespace. A documented read, sent as a POST.
 * @see https://supermemory.ai/docs/recall/user-profiles
 */
export const supermemoryProfileTool: ToolConfig<
  SupermemoryProfileParams,
  SupermemoryProfileResponse
> = {
  id: 'supermemory_profile',
  name: 'Supermemory Get Profile',
  description:
    'Get the profile Supermemory keeps for a namespace: lasting facts, recent context, and topic buckets such as preferences, with no search query needed.',
  version: '1.0.0',
  effect: 'read',
  oauth: supermemoryOAuth,
  errorExtractor: ErrorExtractorId.SUPERMEMORY_ERRORS,
  params: {
    ...supermemoryNamespaceParams,
  },
  request: {
    url: (params) => supermemoryNamespaceUrl(params.namespace, 'profile'),
    method: 'POST',
    headers: (params) => supermemoryHeaders(params.accessToken),
    body: () => ({}),
  },
  transformResponse: async (response) => {
    const profile = toRecord(toRecord(await response.json()).profile)
    return {
      success: true,
      output: {
        static: mapSupermemoryProfileMemories(profile.static),
        dynamic: mapSupermemoryProfileMemories(profile.dynamic),
        buckets: mapSupermemoryProfileBuckets(profile.buckets),
      },
    }
  },
  outputs: {
    static: {
      type: 'array',
      description: 'Lasting facts about the subject, such as identity or long-term preferences',
      items: { type: 'object', properties: SUPERMEMORY_PROFILE_MEMORY_PROPERTIES },
    },
    dynamic: {
      type: 'array',
      description:
        'Recent or changing context, such as current goals and projects. Individual memories start with a [YYYY-MM-DD] date',
      items: { type: 'object', properties: SUPERMEMORY_PROFILE_MEMORY_PROPERTIES },
    },
    buckets: {
      type: 'json',
      description:
        'Topic sections keyed by bucket name, such as the built-in preferences bucket, each a list of {id, memory} entries',
    },
  },
}
