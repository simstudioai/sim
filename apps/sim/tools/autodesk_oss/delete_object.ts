import { AUTODESK_APP_OAUTH, autodeskHeaders } from '@/tools/autodesk/shared'
import type {
  AutodeskOssDeleteObjectResponse,
  AutodeskOssObjectParams,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  AUTODESK_OSS_OBJECT_KEY_PARAM,
  ossObjectUrl,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskOssDeleteObjectTool: ToolConfig<
  AutodeskOssObjectParams,
  AutodeskOssDeleteObjectResponse
> = {
  id: 'autodesk_oss_delete_object',
  name: 'Autodesk OSS Delete Object',
  description: 'Permanently delete an object from an Object Storage Service (OSS) bucket.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    objectKey: AUTODESK_OSS_OBJECT_KEY_PARAM,
  },

  request: {
    url: (params) => ossObjectUrl(params.bucketKey, params.objectKey),
    method: 'DELETE',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      deleted: true,
      bucketKey: params?.bucketKey.trim() ?? '',
      objectKey: params?.objectKey.trim() ?? '',
    },
  }),

  outputs: {
    deleted: { type: 'boolean', description: 'Whether the object was deleted' },
    bucketKey: { type: 'string', description: 'Bucket the object was in' },
    objectKey: { type: 'string', description: 'Key of the deleted object' },
  },
}
