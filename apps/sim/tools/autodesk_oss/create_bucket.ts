import { isRecordLike } from '@sim/utils/object'
import {
  AUTODESK_APP_OAUTH,
  AUTODESK_REGION_PARAM,
  autodeskApiUrl,
  autodeskHeaders,
  resolveAutodeskRegion,
} from '@/tools/autodesk/shared'
import type {
  AutodeskOssBucketResponse,
  AutodeskOssCreateBucketParams,
  AutodeskOssPermission,
  AutodeskOssPolicyKey,
} from '@/tools/autodesk_oss/types'
import {
  AUTODESK_OSS_AUTH_PARAMS,
  AUTODESK_OSS_BUCKET_KEY_PARAM,
  BUCKET_OUTPUT_PROPERTIES,
  bucketKeySegment,
  mapBucket,
} from '@/tools/autodesk_oss/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig } from '@/tools/types'

const POLICY_KEYS: readonly AutodeskOssPolicyKey[] = ['transient', 'temporary', 'persistent']
const ACCESS_LEVELS = ['read', 'write', 'full']
/** OSS allows the owner plus 59 other apps. */
const MAX_ALLOWED_APPS = 59

function parseAllowList(value: unknown): AutodeskOssPermission[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('Allowed apps must be a JSON array of { "authId", "access" } objects')
    }
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Allowed apps must be a JSON array of { "authId", "access" } objects')
  }
  if (parsed.length > MAX_ALLOWED_APPS) {
    throw new Error(`Allowed apps can list at most ${MAX_ALLOWED_APPS} apps`)
  }
  return parsed.map((entry) => {
    if (
      !isRecordLike(entry) ||
      typeof entry.authId !== 'string' ||
      !entry.authId.trim() ||
      typeof entry.access !== 'string' ||
      !ACCESS_LEVELS.includes(entry.access)
    ) {
      throw new Error(
        'Each allowed app needs an "authId" (client ID) and an "access" of read, write, or full'
      )
    }
    return { authId: entry.authId.trim(), access: entry.access }
  })
}

export const autodeskOssCreateBucketTool: ToolConfig<
  AutodeskOssCreateBucketParams,
  AutodeskOssBucketResponse
> = {
  id: 'autodesk_oss_create_bucket',
  name: 'Autodesk OSS Create Bucket',
  description:
    'Create an Object Storage Service (OSS) bucket owned by the APS app, with a retention policy and data center region. Not for BIM 360 or ACC document storage.',
  version: '1.0.0',
  effect: 'write',

  oauth: { ...AUTODESK_APP_OAUTH, requiredScopes: ['bucket:create'] },

  params: {
    ...AUTODESK_OSS_AUTH_PARAMS,
    region: AUTODESK_REGION_PARAM,
    bucketKey: {
      ...AUTODESK_OSS_BUCKET_KEY_PARAM,
      description:
        'Bucket key, unique across all APS apps and regions and fixed once created: 3-128 lowercase letters, digits, hyphens, underscores, or periods (e.g., "acme-models-2026")',
    },
    policyKey: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Retention policy: "transient" (objects kept 24 hours, the default), "temporary" (30 days), or "persistent" (until deleted)',
    },
    allow: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Other APS apps to grant access, as a JSON array (e.g., [{"authId": "<client ID>", "access": "read"}]); access is read, write, or full',
    },
  },

  request: {
    url: () => autodeskApiUrl('/oss/v2/buckets'),
    method: 'POST',
    headers: (params) =>
      autodeskHeaders({
        accessToken: params.accessToken,
        region: resolveAutodeskRegion(params.region, params.credentialRegion),
        regionHeader: 'x-ads-region',
        contentType: 'application/json',
      }),
    body: (params) => {
      const policyKey = (params.policyKey?.trim() || 'transient') as AutodeskOssPolicyKey
      if (!POLICY_KEYS.includes(policyKey)) {
        throw new Error('Policy must be transient, temporary, or persistent')
      }
      bucketKeySegment(params.bucketKey)
      const allow = parseAllowList(params.allow)
      return {
        bucketKey: params.bucketKey.trim(),
        policyKey,
        ...(allow ? { allow } : {}),
      }
    },
  },

  errorExtractor: ErrorExtractorId.AUTODESK_ERRORS,

  transformResponse: async (response) => {
    const data = await response.json()
    return { success: true, output: mapBucket(data) }
  },

  outputs: BUCKET_OUTPUT_PROPERTIES,
}
