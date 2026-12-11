import type { ToolResponse } from '@/tools/types'

/** Credential params every OSS tool receives from the executor. */
interface AutodeskOssAuthParams {
  accessToken: string
  credentialRegion?: string
}

export type AutodeskOssPolicyKey = 'transient' | 'temporary' | 'persistent'

export interface AutodeskOssListBucketsParams extends AutodeskOssAuthParams {
  region?: string
  limit?: number
  startAt?: string
}

export interface AutodeskOssCreateBucketParams extends AutodeskOssAuthParams {
  region?: string
  bucketKey: string
  policyKey?: AutodeskOssPolicyKey
  allow?: unknown
}

export interface AutodeskOssBucketParams extends AutodeskOssAuthParams {
  bucketKey: string
}

export interface AutodeskOssListObjectsParams extends AutodeskOssAuthParams {
  bucketKey: string
  beginsWith?: string
  limit?: number
  startAt?: string
}

export interface AutodeskOssObjectParams extends AutodeskOssAuthParams {
  bucketKey: string
  objectKey: string
}

export interface AutodeskOssCopyObjectParams extends AutodeskOssObjectParams {
  newObjectKey: string
}

export interface AutodeskOssGetObjectParams extends AutodeskOssObjectParams {
  with?: string
}

export interface AutodeskOssUploadObjectParams extends AutodeskOssAuthParams {
  bucketKey: string
  objectKey?: string
  file?: unknown
}

export interface AutodeskOssDownloadObjectParams extends AutodeskOssObjectParams {
  fileName?: string
}

export interface AutodeskOssCreateSignedUrlParams extends AutodeskOssObjectParams {
  access?: 'Read' | 'Write' | 'ReadWrite'
  minutesExpiration?: number
  singleUse?: boolean
  useCdn?: boolean
}

export interface AutodeskOssBucketSummary {
  bucketKey: string
  createdDate: number | null
  policyKey: string | null
}

export interface AutodeskOssPermission {
  authId: string
  access: string
}

export interface AutodeskOssBucket {
  bucketKey: string
  bucketOwner: string | null
  createdDate: number | null
  permissions: AutodeskOssPermission[]
  policyKey: string | null
}

export interface AutodeskOssObject {
  bucketKey: string
  objectId: string
  objectKey: string
  sha1: string | null
  size: number | null
  contentType: string | null
  location: string | null
  urn: string | null
}

export interface AutodeskOssObjectDetails extends AutodeskOssObject {
  createdDate: number | null
  lastAccessedDate: number | null
  lastModifiedDate: number | null
  userDefinedMetadata: string | null
  blockSizes: number[]
}

export interface AutodeskOssListBucketsResponse extends ToolResponse {
  output: {
    buckets: AutodeskOssBucketSummary[]
    next: string | null
    nextStartAt: string | null
  }
}

export interface AutodeskOssBucketResponse extends ToolResponse {
  output: AutodeskOssBucket
}

export interface AutodeskOssDeleteBucketResponse extends ToolResponse {
  output: { deleted: boolean; bucketKey: string }
}

export interface AutodeskOssListObjectsResponse extends ToolResponse {
  output: {
    objects: AutodeskOssObject[]
    next: string | null
    nextStartAt: string | null
  }
}

export interface AutodeskOssGetObjectResponse extends ToolResponse {
  output: AutodeskOssObjectDetails
}

export interface AutodeskOssCopyObjectResponse extends ToolResponse {
  output: AutodeskOssObject
}

export interface AutodeskOssUploadObjectResponse extends ToolResponse {
  output: AutodeskOssObject
}

export interface AutodeskOssDownloadObjectResponse extends ToolResponse {
  output: { file: unknown; size: number | null; sha1: string | null }
}

export interface AutodeskOssDeleteObjectResponse extends ToolResponse {
  output: { deleted: boolean; bucketKey: string; objectKey: string }
}

export interface AutodeskOssCreateSignedUrlResponse extends ToolResponse {
  output: {
    signedUrl: string
    expiration: number | null
    singleUse: boolean | null
    allowedIpAddresses: string[]
  }
}
