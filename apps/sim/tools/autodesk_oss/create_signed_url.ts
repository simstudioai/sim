import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { AUTODESK_APP_OAUTH, autodeskHeaders } from '@/tools/autodesk/shared'
import type {
  AutodeskOssCreateSignedUrlParams,
  AutodeskOssCreateSignedUrlResponse,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  AUTODESK_OSS_OBJECT_KEY_PARAM,
  ossObjectUrl,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const ACCESS_VALUES = ['Read', 'Write', 'ReadWrite'] as const

function signedUrlMinutes(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const minutes = Number(value)
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    throw new Error('Expiration must be a whole number of minutes from 1 to 60')
  }
  return minutes
}

export const autodeskOssCreateSignedUrlTool: ToolConfig<
  AutodeskOssCreateSignedUrlParams,
  AutodeskOssCreateSignedUrlResponse
> = {
  id: 'autodesk_oss_create_signed_url',
  name: 'Autodesk OSS Create Signed URL',
  description:
    'Create a time-limited signed URL for an Object Storage Service (OSS) object that anyone holding it can use without a token: share a download, or hand Design Automation an input or output location. URLs expire after 2 minutes unless Minutes Expiration is set: a Design Automation output URL must outlive the whole WorkItem (queue plus processing), so set up to 60.',
  version: '1.0.0',
  effect: 'write',

  oauth: AUTODESK_APP_OAUTH,

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    bucketKey: AUTODESK_OSS_BUCKET_KEY_PARAM,
    objectKey: {
      ...AUTODESK_OSS_OBJECT_KEY_PARAM,
      description:
        'Object key. For Write or ReadWrite access the object may not exist yet (e.g., "results/output.pdf")',
    },
    access: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'What the URL allows: "Read" (download, the default), "Write" (upload), or "ReadWrite"',
    },
    minutesExpiration: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Minutes the URL stays valid, 1-60 (default 2). For a Design Automation input or output, set it to cover the whole WorkItem, e.g. 60',
    },
    singleUse: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Expire the URL after its first use (default false)',
    },
    useCdn: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Return a CloudFront URL instead of a developer.api.autodesk.com URL',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(ossObjectUrl(params.bucketKey, params.objectKey, '/signed'))
      const access = params.access?.trim() || 'Read'
      if (!(ACCESS_VALUES as readonly string[]).includes(access)) {
        throw new Error('Access must be Read, Write, or ReadWrite')
      }
      url.searchParams.set('access', access)
      if (params.useCdn === true) url.searchParams.set('useCdn', 'true')
      return url.toString()
    },
    method: 'POST',
    headers: (params) =>
      autodeskHeaders({
        accessToken: params.accessToken,
        regionHeader: false,
        contentType: 'application/json',
      }),
    body: (params) => {
      const minutesExpiration = signedUrlMinutes(params.minutesExpiration)
      return {
        ...(minutesExpiration !== undefined ? { minutesExpiration } : {}),
        ...(typeof params.singleUse === 'boolean' ? { singleUse: params.singleUse } : {}),
      }
    },
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        signedUrl: toStringOrNull(data?.signedUrl) ?? '',
        expiration: toNumberOrNull(data?.expiration),
        singleUse: toBooleanOrNull(data?.singleUse),
        allowedIpAddresses: toArray(data?.allowedIpAddresses).filter(
          (address): address is string => typeof address === 'string'
        ),
      },
    }
  },

  outputs: {
    signedUrl: {
      type: 'string',
      description: 'Signed URL that works without an Autodesk token until it expires',
    },
    expiration: {
      type: 'number',
      description: 'When the URL expires (Unix time, milliseconds)',
      nullable: true,
    },
    singleUse: {
      type: 'boolean',
      description: 'Whether the URL expires after one use',
      nullable: true,
    },
    allowedIpAddresses: {
      type: 'array',
      description: 'IP addresses allowed to use the URL, when restricted',
      items: { type: 'string' },
    },
  },
}
