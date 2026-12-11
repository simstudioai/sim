import { AUTODESK_APP_OAUTH, autodeskApiUrl, autodeskHeaders } from '@/tools/autodesk/shared'
import type { AutodeskOssBucketParams, AutodeskOssBucketResponse } from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  BUCKET_OUTPUT_PROPERTIES,
  bucketKeySegment,
  mapBucket,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskOssGetBucketTool: ToolConfig<
  AutodeskOssBucketParams,
  AutodeskOssBucketResponse
> = {
  id: 'autodesk_oss_get_bucket',
  name: 'Autodesk OSS Get Bucket',
  description:
    'Get an Object Storage Service (OSS) bucket: owner, creation date, retention policy, and the apps granted access. Only the app that owns the bucket can read it.',
  version: '1.0.0',
  effect: 'read',

  oauth: { ...AUTODESK_APP_OAUTH, requiredScopes: ['bucket:read', 'viewables:read'] },

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
  },

  request: {
    url: (params) =>
      autodeskApiUrl(`/oss/v2/buckets/${bucketKeySegment(params.bucketKey)}/details`),
    method: 'GET',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapBucket(data) }
  },

  outputs: BUCKET_OUTPUT_PROPERTIES,
}
