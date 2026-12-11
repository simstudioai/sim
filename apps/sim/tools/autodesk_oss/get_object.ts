import { AUTODESK_APP_OAUTH, autodeskHeaders } from '@/tools/autodesk/shared'
import type {
  AutodeskOssGetObjectParams,
  AutodeskOssGetObjectResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  AUTODESK_OSS_OBJECT_KEY_PARAM,
  mapObjectDetails,
  OBJECT_OUTPUT_PROPERTIES,
  ossObjectUrl,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const WITH_VALUES = ['createdDate', 'lastAccessedDate', 'lastModifiedDate', 'userDefinedMetadata']

export const autodeskOssGetObjectTool: ToolConfig<
  AutodeskOssGetObjectParams,
  AutodeskOssGetObjectResponse
> = {
  id: 'autodesk_oss_get_object',
  name: 'Autodesk OSS Get Object',
  description:
    'Get the details of an object in an Object Storage Service (OSS) bucket: object ID, size, SHA-1, content type, and its Model Derivative URN for translation.',
  version: '1.0.0',
  effect: 'read',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    objectKey: AUTODESK_OSS_OBJECT_KEY_PARAM,
    with: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Extra field to include: "createdDate", "lastAccessedDate", "lastModifiedDate", or "userDefinedMetadata"',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(ossObjectUrl(params.bucketKey, params.objectKey, '/details'))
      const extra = params.with?.trim()
      if (extra) {
        if (!WITH_VALUES.includes(extra)) {
          throw new Error(`Include must be one of ${WITH_VALUES.join(', ')}`)
        }
        url.searchParams.set('with', extra)
      }
      return url.toString()
    },
    method: 'GET',
    headers: (params) => autodeskHeaders({ accessToken: params.accessToken, regionHeader: false }),
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapObjectDetails(data) }
  },

  outputs: {
    ...OBJECT_OUTPUT_PROPERTIES,
    createdDate: {
      type: 'number',
      description: 'When the object was created (Unix time, milliseconds); only with Include',
      optional: true,
      nullable: true,
    },
    lastAccessedDate: {
      type: 'number',
      description: 'When the object was last read (Unix time, milliseconds); only with Include',
      optional: true,
      nullable: true,
    },
    lastModifiedDate: {
      type: 'number',
      description: 'When the object was last changed (Unix time, milliseconds); only with Include',
      optional: true,
      nullable: true,
    },
    userDefinedMetadata: {
      type: 'string',
      description: 'User-defined metadata saved with the object; only with Include',
      optional: true,
      nullable: true,
    },
    blockSizes: {
      type: 'array',
      description: 'Sizes in bytes of the chunks the object was uploaded in',
      items: { type: 'number' },
    },
  },
}
