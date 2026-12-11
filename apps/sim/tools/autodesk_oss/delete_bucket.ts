import { AUTODESK_APP_OAUTH, autodeskApiUrl, autodeskHeaders } from '@/tools/autodesk/shared'
import type {
  AutodeskOssBucketParams,
  AutodeskOssDeleteBucketResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  bucketKeySegment,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskOssDeleteBucketTool: ToolConfig<
  AutodeskOssBucketParams,
  AutodeskOssDeleteBucketResponse
> = {
  id: 'autodesk_oss_delete_bucket',
  name: 'Autodesk OSS Delete Bucket',
  description:
    'Permanently delete an Object Storage Service (OSS) bucket and every object in it. Only the owning app can delete it, and the bucket key is not reusable right away.',
  version: '1.0.0',
  effect: 'write',

  oauth: { ...AUTODESK_APP_OAUTH, requiredScopes: ['bucket:delete'] },

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
  },

  request: {
    url: (params) => autodeskApiUrl(`/oss/v2/buckets/${bucketKeySegment(params.bucketKey)}`),
    method: 'DELETE',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (_response, params) => ({
    success: true,
    output: { deleted: true, bucketKey: params?.bucketKey.trim() ?? '' },
  }),

  outputs: {
    deleted: { type: 'boolean', description: 'Whether APS accepted the deletion request' },
    bucketKey: { type: 'string', description: 'Key of the deleted bucket' },
  },
}
