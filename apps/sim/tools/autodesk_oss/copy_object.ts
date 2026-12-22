import { AUTODESK_APP_OAUTH, autodeskHeaders } from '@/tools/autodesk/shared'
import type {
  AutodeskOssCopyObjectParams,
  AutodeskOssCopyObjectResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  AUTODESK_OSS_OBJECT_KEY_PARAM,
  mapObject,
  OBJECT_OUTPUT_PROPERTIES,
  objectKeySegment,
  ossObjectUrl,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

export const autodeskOssCopyObjectTool: ToolConfig<
  AutodeskOssCopyObjectParams,
  AutodeskOssCopyObjectResponse
> = {
  id: 'autodesk_oss_copy_object',
  name: 'Autodesk OSS Copy Object',
  description:
    'Copy an object to a new key in the same Object Storage Service (OSS) bucket, e.g. to give a Model Derivative or Design Automation input a new name. Returns the copy and its Model Derivative URN.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    objectKey: AUTODESK_OSS_OBJECT_KEY_PARAM,
    newObjectKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Key for the copy in the same bucket (e.g., "house-copy.rvt")',
    },
  },

  request: {
    url: (params) =>
      ossObjectUrl(
        params.bucketKey,
        params.objectKey,
        `/copyto/${objectKeySegment(params.newObjectKey, 'newObjectKey')}`
      ),
    method: 'PUT',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapObject(data) }
  },

  outputs: OBJECT_OUTPUT_PROPERTIES,
}
