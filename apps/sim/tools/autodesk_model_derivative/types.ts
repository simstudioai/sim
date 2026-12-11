import type { ToolResponse } from '@/tools/types'

/** Credential and region params every Model Derivative tool receives. */
interface AutodeskModelDerivativeAuthParams {
  accessToken: string
  credentialRegion?: string
  region?: string
}

export interface AutodeskModelDerivativeListFormatsParams {
  accessToken: string
  credentialRegion?: string
}

export interface AutodeskModelDerivativeUrnParams extends AutodeskModelDerivativeAuthParams {
  urn: string
}

export interface AutodeskModelDerivativeTranslateParams extends AutodeskModelDerivativeUrnParams {
  outputType?: string
  views?: string
  thumbnailSize?: number | string
  stlFormat?: string
  exportColor?: boolean
  exportFileStructure?: string
  unit?: string
  modelGuid?: string
  objectIds?: unknown
  applicationProtocol?: string
  tolerance?: number | string
  surfaceType?: string
  sheetType?: string
  solidType?: string
  exportSettingName?: string
  advancedOptions?: unknown
  rootFilename?: string
  compressedUrn?: boolean
  checkReferences?: boolean
  force?: boolean
  derivativeFormat?: string
  webhookWorkflow?: string
  webhookWorkflowAttribute?: unknown
  waitForCompletion?: boolean
}

export interface AutodeskModelDerivativeObjectTreeParams extends AutodeskModelDerivativeUrnParams {
  modelGuid: string
  objectId?: number | string
  forceReparse?: boolean
  derivativeFormat?: string
}

export interface AutodeskModelDerivativeQueryPropertiesParams
  extends AutodeskModelDerivativeUrnParams {
  modelGuid: string
  query: unknown
  fields?: unknown
  offset?: number | string
  limit?: number | string
  payload?: string
  derivativeFormat?: string
}

export interface AutodeskModelDerivativeThumbnailParams extends AutodeskModelDerivativeUrnParams {
  width?: number | string
}

export interface AutodeskModelDerivativeDownloadParams extends AutodeskModelDerivativeUrnParams {
  derivativeUrn: string
  fileName?: string
}

export interface AutodeskModelDerivativeSpecifyReferencesParams
  extends AutodeskModelDerivativeUrnParams {
  filename: string
  references: unknown
}

export interface AutodeskModelDerivativeCheckDerivativeParams
  extends AutodeskModelDerivativeUrnParams {
  derivativeUrn: string
}

export interface AutodeskManifestMessage {
  type: string | null
  code: string | null
  message: string | null
}

export interface AutodeskManifestDerivative {
  name: string | null
  outputType: string | null
  status: string | null
  progress: string | null
  hasThumbnail: boolean
  messages: AutodeskManifestMessage[]
  properties: Record<string, unknown> | null
  children: unknown[]
}

export interface AutodeskManifestResource {
  guid: string | null
  type: string | null
  role: string | null
  mime: string | null
  name: string | null
  urn: string
  status: string | null
  outputType: string | null
  resolution: number[] | null
  viewableID: string | null
}

export interface AutodeskManifest {
  urn: string | null
  status: string | null
  progress: string | null
  hasThumbnail: boolean
  region: string | null
  version: string | null
  derivatives: AutodeskManifestDerivative[]
  resources: AutodeskManifestResource[]
}

export interface AutodeskModelDerivativeListFormatsResponse extends ToolResponse {
  output: { formats: Record<string, string[]> }
}

export interface AutodeskModelDerivativeTranslateResponse extends ToolResponse {
  output: {
    urn: string
    result: string | null
    acceptedJobs: Record<string, unknown> | null
    registerKeys: string[]
    alreadyTranslated: boolean
    manifest?: AutodeskManifest
  }
}

export interface AutodeskModelDerivativeManifestResponse extends ToolResponse {
  output: AutodeskManifest
}

export interface AutodeskModelDerivativeDeleteManifestResponse extends ToolResponse {
  output: { result: string | null; urn: string }
}

interface AutodeskModelView {
  name: string | null
  guid: string
  role: string | null
  isMasterView: boolean | null
}

export interface AutodeskModelDerivativeModelViewsResponse extends ToolResponse {
  output: { views: AutodeskModelView[] }
}

export interface AutodeskModelDerivativeObjectTreeResponse extends ToolResponse {
  output: { objects: unknown[] }
}

export interface AutodeskModelObjectProperties {
  objectid: number | null
  name: string | null
  externalId: string | null
  properties: Record<string, unknown>
}

export interface AutodeskModelDerivativePropertiesResponse extends ToolResponse {
  output: { collection: AutodeskModelObjectProperties[] }
}

export interface AutodeskModelDerivativeQueryPropertiesResponse extends ToolResponse {
  output: {
    collection: AutodeskModelObjectProperties[]
    pagination: { limit: number | null; offset: number | null; totalResults: number | null }
    nextOffset: number | null
  }
}

export interface AutodeskModelDerivativeFileResponse extends ToolResponse {
  output: { file: unknown }
}

export interface AutodeskModelDerivativeSpecifyReferencesResponse extends ToolResponse {
  output: { result: string | null; urn: string | null }
}

export interface AutodeskModelDerivativeCheckDerivativeResponse extends ToolResponse {
  output: { ready: boolean; size: number | null }
}
