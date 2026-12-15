import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH, autodeskApiUrl, autodeskHeaders } from '@/tools/autodesk/shared'
import type {
  AutodeskOssListObjectsParams,
  AutodeskOssListObjectsResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  bucketKeySegment,
  mapObject,
  nextStartAtOf,
  OBJECT_OUTPUT_PROPERTIES,
  ossPageLimit,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskOssListObjectsTool: ToolConfig<
  AutodeskOssListObjectsParams,
  AutodeskOssListObjectsResponse
> = {
  id: 'autodesk_oss_list_objects',
  name: 'Autodesk OSS List Objects',
  description:
    'List the objects in an Object Storage Service (OSS) bucket, optionally filtered by key prefix, one page at a time. Each object includes its Model Derivative URN.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    beginsWith: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return objects whose key starts with this prefix (e.g., "models/")',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Objects per page, 1-100 (default 10)',
    },
    startAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Object key to start the page at: the nextStartAt value of the previous page',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        autodeskApiUrl(`/oss/v2/buckets/${bucketKeySegment(params.bucketKey)}/objects`)
      )
      const limit = ossPageLimit(params.limit)
      if (limit !== undefined) url.searchParams.set('limit', String(limit))
      const beginsWith = params.beginsWith?.trim()
      if (beginsWith) url.searchParams.set('beginsWith', beginsWith)
      const startAt = params.startAt?.trim()
      if (startAt) url.searchParams.set('startAt', startAt)
      return url.toString()
    },
    method: 'GET',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    const next = toStringOrNull(data?.next)
    return {
      success: true,
      output: {
        objects: toArray(data?.items).map(mapObject),
        next,
        nextStartAt: nextStartAtOf(next),
      },
    }
  },

  outputs: {
    objects: {
      type: 'array',
      description: 'Objects in the bucket',
      items: { type: 'object', properties: OBJECT_OUTPUT_PROPERTIES },
    },
    next: {
      type: 'string',
      description: 'URL of the next page, or null on the last page',
      nullable: true,
    },
    nextStartAt: {
      type: 'string',
      description: 'Start At value for the next page, or null on the last page',
      nullable: true,
    },
  },
}
