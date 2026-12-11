import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  autodeskApiUrl,
} from '@/tools/autodesk/shared'
import { objectIdToModelDerivativeUrn } from '@/tools/autodesk_model_derivative/urn'
import type {
  AutodeskOssBucket,
  AutodeskOssBucketSummary,
  AutodeskOssObject,
  AutodeskOssObjectDetails,
} from '@/tools/autodesk_oss/types'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** OSS bucket keys: 3-128 characters of lowercase letters, digits, `-`, `_`, and `.`. */
const BUCKET_KEY_PATTERN = /^[-_.a-z0-9]{3,128}$/

/** Params every OSS tool declares: the executor fills both from the selected credential. */
export const AUTODESK_OSS_AUTH_PARAMS = {
  accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
  credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
} as const satisfies ToolConfig['params']

export const AUTODESK_OSS_BUCKET_KEY_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description:
    'Bucket key: 3-128 lowercase letters, digits, hyphens, underscores, or periods (e.g., "my-app-models")',
} as const satisfies ToolConfig['params'][string]

export const AUTODESK_OSS_OBJECT_KEY_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Object key (the object name inside the bucket, e.g., "house.rvt")',
} as const satisfies ToolConfig['params'][string]

/** The validated, URL-encoded path segment for a bucket key. */
export function bucketKeySegment(bucketKey: string): string {
  const key = typeof bucketKey === 'string' ? bucketKey.trim() : ''
  if (!BUCKET_KEY_PATTERN.test(key)) {
    throw new Error(
      'Bucket key must be 3-128 characters of lowercase letters, digits, hyphens, underscores, or periods'
    )
  }
  return safeUrlPathSegment(key, 'bucketKey')
}

/** The URL-encoded path segment for an object key; a `/` inside the key is encoded, not split. */
export function objectKeySegment(objectKey: string, paramName = 'objectKey'): string {
  return safeUrlPathSegment(objectKey, paramName, { allowSeparators: true })
}

/** `https://developer.api.autodesk.com/oss/v2/buckets/{bucketKey}/objects/{objectKey}` plus a suffix. */
export function ossObjectUrl(bucketKey: string, objectKey: string, suffix = ''): string {
  return autodeskApiUrl(
    `/oss/v2/buckets/${bucketKeySegment(bucketKey)}/objects/${objectKeySegment(objectKey)}${suffix}`
  )
}

/**
 * A signed OSS URL with an `http:` Autodesk host moved to `https:`. The OSS spec's `fallback`
 * download example is `http://developer.api.autodesk.com/oss/v2/signedresources/…`; Autodesk's API
 * hosts serve HTTPS, and the URL carries its own signature, so only the scheme changes. Any other
 * URL is returned as is, for the caller's own checks to judge.
 */
export function upgradeAutodeskHttpUrl(value: string): string {
  if (!URL.canParse(value)) return value
  const url = new URL(value)
  const host = url.hostname.toLowerCase()
  if (url.protocol !== 'http:' || (host !== 'autodesk.com' && !host.endsWith('.autodesk.com'))) {
    return value
  }
  url.protocol = 'https:'
  return url.toString()
}

/** A page-size query value within OSS's documented 1-100 range, or undefined when unset. */
export function ossPageLimit(limit: unknown): number | undefined {
  if (limit === undefined || limit === null || limit === '') return undefined
  const value = Number(limit)
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new Error('Limit must be a whole number from 1 to 100')
  }
  return value
}

/**
 * The `startAt` value of an OSS `next` page URL, so a caller can pass it straight back as the
 * Start At param. Null when there is no next page or the URL carries no `startAt`.
 */
export function nextStartAtOf(next: string | null): string | null {
  if (!next || !URL.canParse(next)) return null
  return new URL(next).searchParams.get('startAt')
}

export function mapBucketSummary(value: unknown): AutodeskOssBucketSummary {
  const bucket = toRecord(value)
  return {
    bucketKey: toStringOrNull(bucket.bucketKey) ?? '',
    createdDate: toNumberOrNull(bucket.createdDate),
    policyKey: toStringOrNull(bucket.policyKey),
  }
}

export function mapBucket(value: unknown): AutodeskOssBucket {
  const bucket = toRecord(value)
  return {
    bucketKey: toStringOrNull(bucket.bucketKey) ?? '',
    bucketOwner: toStringOrNull(bucket.bucketOwner),
    createdDate: toNumberOrNull(bucket.createdDate),
    permissions: toArray(bucket.permissions).map((entry) => {
      const permission = toRecord(entry)
      return {
        authId: toStringOrNull(permission.authId) ?? '',
        access: toStringOrNull(permission.access) ?? '',
      }
    }),
    policyKey: toStringOrNull(bucket.policyKey),
  }
}

/** Maps an OSS `ObjectDetails` (or a completed upload) and derives its Model Derivative URN. */
export function mapObject(value: unknown): AutodeskOssObject {
  const object = toRecord(value)
  const objectId = toStringOrNull(object.objectId) ?? ''
  return {
    bucketKey: toStringOrNull(object.bucketKey) ?? '',
    objectId,
    objectKey: toStringOrNull(object.objectKey) ?? '',
    sha1: toStringOrNull(object.sha1),
    size: toNumberOrNull(object.size),
    contentType: toStringOrNull(object.contentType),
    location: toStringOrNull(object.location),
    urn: objectId ? objectIdToModelDerivativeUrn(objectId) : null,
  }
}

export function mapObjectDetails(value: unknown): AutodeskOssObjectDetails {
  const object = toRecord(value)
  return {
    ...mapObject(object),
    createdDate: toNumberOrNull(object.createdDate),
    lastAccessedDate: toNumberOrNull(object.lastAccessedDate),
    lastModifiedDate: toNumberOrNull(object.lastModifiedDate),
    userDefinedMetadata: toStringOrNull(object.userDefinedMetadata),
    blockSizes: toArray<unknown>(object.blockSizes).filter(
      (size): size is number => typeof size === 'number'
    ),
  }
}

export const BUCKET_SUMMARY_OUTPUT_PROPERTIES = {
  bucketKey: { type: 'string', description: 'Bucket key' },
  createdDate: {
    type: 'number',
    description: 'When the bucket was created (Unix time, milliseconds)',
    nullable: true,
  },
  policyKey: {
    type: 'string',
    description: 'Retention policy: transient (24 hours), temporary (30 days), or persistent',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const BUCKET_OUTPUT_PROPERTIES = {
  bucketKey: BUCKET_SUMMARY_OUTPUT_PROPERTIES.bucketKey,
  bucketOwner: {
    type: 'string',
    description: 'Client ID of the APS app that owns the bucket',
    nullable: true,
  },
  createdDate: BUCKET_SUMMARY_OUTPUT_PROPERTIES.createdDate,
  permissions: {
    type: 'array',
    description: 'Apps granted access to the bucket',
    items: {
      type: 'object',
      properties: {
        authId: { type: 'string', description: 'Client ID of the app' },
        access: { type: 'string', description: 'Access level: read, write, or full' },
      },
    },
  },
  policyKey: BUCKET_SUMMARY_OUTPUT_PROPERTIES.policyKey,
} as const satisfies Record<string, ToolOutputProperty>

export const OBJECT_OUTPUT_PROPERTIES = {
  bucketKey: { type: 'string', description: 'Bucket key' },
  objectId: {
    type: 'string',
    description: 'Object URN (urn:adsk.objects:os.object:<bucketKey>/<objectKey>)',
  },
  objectKey: { type: 'string', description: 'Object key' },
  sha1: { type: 'string', description: 'SHA-1 hash of the object', nullable: true },
  size: { type: 'number', description: 'Object size in bytes', nullable: true },
  contentType: { type: 'string', description: 'Object content type', nullable: true },
  location: { type: 'string', description: 'OSS URL of the object', nullable: true },
  urn: {
    type: 'string',
    description:
      'Base64url-encoded object ID, ready to pass to Autodesk Model Derivative to translate the file',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>
