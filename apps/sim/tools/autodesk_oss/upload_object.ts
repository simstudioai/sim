import { AUTODESK_APP_OAUTH } from '@/tools/autodesk/shared'
import type {
  AutodeskOssUploadObjectParams,
  AutodeskOssUploadObjectResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  OBJECT_OUTPUT_PROPERTIES,
} from '@/tools/autodesk_oss/utils'
import type { InternalToolConfig } from '@/tools/types'

export const autodeskOssUploadObjectTool: InternalToolConfig<
  AutodeskOssUploadObjectParams,
  AutodeskOssUploadObjectResponse
> = {
  id: 'autodesk_oss_upload_object',
  name: 'Autodesk OSS Upload Object',
  description:
    'Upload a file (up to 100 MB) to an Object Storage Service (OSS) bucket, replacing any object with the same key. Returns the object ID and the Model Derivative URN to translate it.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    file: {
      type: 'file',
      required: true,
      visibility: 'user-or-llm',
      description: 'The file to upload (a Sim file from an upload or an earlier block)',
    },
    objectKey: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Object key to store the file under (defaults to the file name, e.g., "house.rvt")',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      bucketKey: params.bucketKey,
      objectKey: params.objectKey,
      file: params.file,
    }),
  },

  outputs: OBJECT_OUTPUT_PROPERTIES,
}
