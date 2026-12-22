import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import {
  AUTODESK_APP_OAUTH,
  AUTODESK_REGION_PARAM,
  autodeskApiUrl,
  autodeskHeaders,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type {
  AutodeskOssListBucketsParams,
  AutodeskOssListBucketsResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  BUCKET_SUMMARY_OUTPUT_PROPERTIES,
  mapBucketSummary,
  nextStartAtOf,
  ossPageLimit,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskOssListBucketsTool: ToolConfig<
  AutodeskOssListBucketsParams,
  AutodeskOssListBucketsResponse
> = {
  id: 'autodesk_oss_list_buckets',
  name: 'Autodesk OSS List Buckets',
  description:
    'List the Object Storage Service (OSS) buckets owned by the APS app in one region, one page at a time.',
  version: '1.0.0',
  effect: 'read',

  oauth: { ...AUTODESK_APP_OAUTH, requiredScopes: ['bucket:read'] },

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    region: AUTODESK_REGION_PARAM,
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Buckets per page, 1-100 (default 10)',
    },
    startAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Bucket key to start the page at: the nextStartAt value of the previous page',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(autodeskApiUrl('/oss/v2/buckets'))
      url.searchParams.set('region', resolveAutodeskRegion(params.region, params.credentialRegion))
      const limit = ossPageLimit(params.limit)
      if (limit !== undefined) url.searchParams.set('limit', String(limit))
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
        buckets: toArray(data?.items).map(mapBucketSummary),
        next,
        nextStartAt: nextStartAtOf(next),
      },
    }
  },

  outputs: {
    buckets: {
      type: 'array',
      description: 'Buckets owned by the app in the region',
      items: { type: 'object', properties: BUCKET_SUMMARY_OUTPUT_PROPERTIES },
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
