import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskOssDownloadObjectParams,
  AutodeskOssDownloadObjectResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  AUTODESK_OSS_OBJECT_KEY_PARAM,
} from '@/tools/autodesk_oss/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskOssDownloadObjectTool: InternalToolConfig<
  AutodeskOssDownloadObjectParams,
  AutodeskOssDownloadObjectResponse
> = {
  id: 'autodesk_oss_download_object',
  name: 'Autodesk OSS Download Object',
  description:
    'Download an object (up to 100 MB) from an Object Storage Service (OSS) bucket as a file.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    objectKey: AUTODESK_OSS_OBJECT_KEY_PARAM,
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'File name for the downloaded file (defaults to the last segment of the object key)',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      bucketKey: params.bucketKey,
      objectKey: params.objectKey,
      fileName: params.fileName,
    }),
  },

  outputs: {
    file: { type: 'file', description: 'Downloaded object stored in execution files' },
    size: { type: 'number', description: 'Object size in bytes' },
    sha1: { type: 'string', description: 'SHA-1 hash of the object', nullable: true },
  },
}
