import type { RawFileInput } from '@/lib/uploads/utils/file-schemas'
import type { ToolResponse } from '@/tools/types'

interface FoundryAuthParams {
  accessToken: string
  instanceUrl: string
}

interface FoundryPageParams {
  pageSize?: number
  pageToken?: string
}

interface FoundryOntologyParams extends FoundryAuthParams {
  ontology: string
}

interface FoundryObjectTypeParams extends FoundryOntologyParams {
  objectType: string
}

interface FoundryObjectParams extends FoundryObjectTypeParams {
  primaryKey: string
}

interface FoundryDatasetParams extends FoundryAuthParams {
  datasetRid: string
}

interface FoundryReadOptions extends FoundryPageParams {
  select?: string
  orderBy?: string
}

export type FoundryListOntologiesParams = FoundryAuthParams
export type FoundryListObjectTypesParams = FoundryOntologyParams & FoundryPageParams
export type FoundryGetObjectTypeParams = FoundryObjectTypeParams
export type FoundryListLinkTypesParams = FoundryObjectTypeParams & FoundryPageParams
export type FoundryListActionTypesParams = FoundryOntologyParams & FoundryPageParams
export type FoundryListQueryTypesParams = FoundryOntologyParams & FoundryPageParams
export type FoundryListObjectsParams = FoundryObjectTypeParams & FoundryReadOptions

export interface FoundryGetActionTypeParams extends FoundryOntologyParams {
  actionType: string
}

export interface FoundryGetQueryTypeParams extends FoundryOntologyParams {
  queryName: string
  version?: string
}

export interface FoundrySearchObjectsParams extends FoundryObjectTypeParams, FoundryReadOptions {
  where?: unknown
}

export interface FoundryGetObjectParams extends FoundryObjectParams {
  select?: string
}

export interface FoundryListLinkedObjectsParams extends FoundryObjectParams, FoundryReadOptions {
  linkType: string
}

export interface FoundryAggregateObjectsParams extends FoundryObjectTypeParams {
  aggregation: unknown
  groupBy?: unknown
  where?: unknown
  accuracy?: string
}

export interface FoundryValidateActionParams extends FoundryOntologyParams {
  actionType: string
  parameters?: unknown
}

export interface FoundryApplyActionParams extends FoundryValidateActionParams {
  returnEdits?: boolean
}

export interface FoundryApplyActionBatchParams extends FoundryOntologyParams {
  actionType: string
  requests: unknown
  returnEdits?: boolean
}

export interface FoundryExecuteQueryParams extends FoundryGetQueryTypeParams {
  parameters?: unknown
}

export interface FoundryLoadObjectSetParams extends FoundryOntologyParams, FoundryReadOptions {
  objectSet: unknown
}

export interface FoundryListObjectEditsParams extends FoundryObjectTypeParams, FoundryPageParams {
  objectPrimaryKey?: unknown
  sortOrder?: string
}

export interface FoundryGetLatestPointParams extends FoundryObjectParams {
  timeSeriesProperty: string
}

export interface FoundryListAttachmentsParams extends FoundryObjectParams {
  attachmentProperty: string
}

export interface FoundryDownloadAttachmentParams extends FoundryListAttachmentsParams {
  attachmentRid?: string
  fileName?: string
}

export interface FoundryUploadAttachmentParams extends FoundryAuthParams {
  file: RawFileInput
  fileName?: string
}

export type FoundryGetDatasetParams = FoundryDatasetParams

export interface FoundryGetDatasetSchemaParams extends FoundryDatasetParams {
  branchName?: string
}

export interface FoundryReadDatasetParams extends FoundryGetDatasetSchemaParams {
  columns?: string
  rowLimit?: number
}

export interface FoundryListDatasetFilesParams
  extends FoundryGetDatasetSchemaParams,
    FoundryPageParams {
  pathPrefix?: string
}

export interface FoundryDownloadDatasetFileParams extends FoundryGetDatasetSchemaParams {
  filePath: string
}

export interface FoundryUploadDatasetFileParams extends FoundryDownloadDatasetFileParams {
  file: RawFileInput
  transactionType?: string
}

export interface FoundryRunScheduleParams extends FoundryAuthParams {
  scheduleRid: string
}

export type FoundryListScheduleRunsParams = FoundryRunScheduleParams & FoundryPageParams

export interface FoundryGetBuildParams extends FoundryAuthParams {
  buildRid: string
}

export interface FoundryCreateBuildParams extends FoundryAuthParams {
  datasetRids: string
  branchName?: string
  forceBuild?: boolean
}

export type FoundryCancelBuildParams = FoundryGetBuildParams

export interface FoundryGetUserParams extends FoundryAuthParams {
  userId: string
}

export interface FoundryOntology {
  apiName: string | null
  rid: string | null
  displayName: string | null
  description: string | null
}

export interface FoundryObjectType extends FoundryOntology {
  pluralDisplayName: string | null
  status: string | null
  visibility: string | null
  primaryKey: string | null
  titleProperty: string | null
}

interface FoundryProperty {
  apiName: string
  displayName: string | null
  description: string | null
  dataType: unknown
}

export interface FoundryLinkType {
  apiName: string | null
  displayName: string | null
  status: string | null
  objectTypeApiName: string | null
  cardinality: string | null
  foreignKeyPropertyApiName: string | null
}

export interface FoundryParameter {
  name: string
  displayName: string | null
  description: string | null
  required: boolean
  dataType: unknown
}

export interface FoundryActionType extends FoundryOntology {
  status: string | null
  parameters: FoundryParameter[]
}

export interface FoundryQueryType extends FoundryOntology {
  version: string | null
  parameters: FoundryParameter[]
  output: unknown
}

export interface FoundryValidation {
  result: string | null
  failedCriteria: string[]
  invalidParameters: { name: string; required: boolean; constraints: unknown }[]
}

export interface FoundryEdits {
  type: string | null
  edits: Record<string, unknown>[]
  addedObjectCount: number | null
  modifiedObjectsCount: number | null
  deletedObjectsCount: number | null
  addedLinksCount: number | null
  deletedLinksCount: number | null
  editedObjectTypes: string[]
}

export interface FoundryAttachment {
  rid: string | null
  filename: string | null
  sizeBytes: number | null
  mediaType: string | null
}

export interface FoundryDatasetFile {
  path: string | null
  transactionRid: string | null
  sizeBytes: number | null
  updatedTime: string | null
}

export interface FoundryBuild {
  rid: string | null
  status: string | null
  branchName: string | null
  createdTime: string | null
  createdBy: string | null
  finishedTime: string | null
  scheduleRid: string | null
}

export interface FoundryObjectEdit {
  type: string | null
  objectPrimaryKey: Record<string, unknown>
  timestamp: string | null
  userId: string | null
  actionTypeRid: string | null
  operationId: string | null
  properties: Record<string, unknown> | null
  previousProperties: Record<string, unknown> | null
}

export interface FoundryScheduleRun {
  rid: string | null
  scheduleRid: string | null
  createdTime: string | null
  createdBy: string | null
  result: string | null
  buildRid: string | null
  errorName: string | null
  errorDescription: string | null
}

type FoundryObject = Record<string, unknown>

interface FoundryPageOutput {
  nextPageToken: string | null
}

export interface FoundryListOntologiesResponse extends ToolResponse {
  output: { ontologies: FoundryOntology[] }
}

export interface FoundryListObjectTypesResponse extends ToolResponse {
  output: FoundryPageOutput & { objectTypes: FoundryObjectType[] }
}

export interface FoundryGetObjectTypeResponse extends ToolResponse {
  output: { objectType: FoundryObjectType & { properties: FoundryProperty[] } }
}

export interface FoundryListLinkTypesResponse extends ToolResponse {
  output: FoundryPageOutput & { linkTypes: FoundryLinkType[] }
}

export interface FoundryListActionTypesResponse extends ToolResponse {
  output: FoundryPageOutput & { actionTypes: FoundryActionType[] }
}

export interface FoundryGetActionTypeResponse extends ToolResponse {
  output: { actionType: FoundryActionType }
}

export interface FoundryListQueryTypesResponse extends ToolResponse {
  output: FoundryPageOutput & { queryTypes: FoundryQueryType[] }
}

export interface FoundryGetQueryTypeResponse extends ToolResponse {
  output: { queryType: FoundryQueryType }
}

export interface FoundryListObjectsResponse extends ToolResponse {
  output: FoundryPageOutput & { objects: FoundryObject[]; totalCount: number | null }
}

export interface FoundrySearchObjectsResponse extends ToolResponse {
  output: FoundryPageOutput & { objects: FoundryObject[]; totalCount: number | null }
}

export interface FoundryGetObjectResponse extends ToolResponse {
  output: { object: FoundryObject }
}

export interface FoundryListLinkedObjectsResponse extends ToolResponse {
  output: FoundryPageOutput & { objects: FoundryObject[] }
}

export interface FoundryLoadObjectSetResponse extends ToolResponse {
  output: FoundryPageOutput & { objects: FoundryObject[]; totalCount: number | null }
}

export interface FoundryListObjectEditsResponse extends ToolResponse {
  output: FoundryPageOutput & { objectEdits: FoundryObjectEdit[] }
}

export interface FoundryGetLatestPointResponse extends ToolResponse {
  output: { point: { time: string | null; value: unknown } | null }
}

export interface FoundryAggregateObjectsResponse extends ToolResponse {
  output: {
    groups: { group: FoundryObject; metrics: { name: string; value: unknown }[] }[]
    accuracy: string | null
    excludedItems: number | null
  }
}

export interface FoundryValidateActionResponse extends ToolResponse {
  output: { valid: boolean; validation: FoundryValidation }
}

export interface FoundryApplyActionResponse extends ToolResponse {
  output: {
    operationId: string | null
    validation: FoundryValidation | null
    edits: FoundryEdits | null
    returnValue: unknown
  }
}

export interface FoundryApplyActionBatchResponse extends ToolResponse {
  output: { edits: FoundryEdits | null }
}

export interface FoundryExecuteQueryResponse extends ToolResponse {
  output: { value: unknown }
}

export interface FoundryListAttachmentsResponse extends ToolResponse {
  output: { attachments: FoundryAttachment[]; hasMore: boolean }
}

export interface FoundryDownloadAttachmentResponse<File> extends ToolResponse {
  output: { file: File }
}

export interface FoundryUploadAttachmentResponse extends ToolResponse {
  output: { attachment: FoundryAttachment }
}

export interface FoundryGetDatasetResponse extends ToolResponse {
  output: {
    dataset: { rid: string | null; name: string | null; parentFolderRid: string | null }
  }
}

export interface FoundryGetDatasetSchemaResponse extends ToolResponse {
  output: {
    columns: { name: string | null; type: string | null; nullable: boolean }[]
    branchName: string | null
  }
}

export interface FoundryReadDatasetResponse extends ToolResponse {
  output: { csv: string }
}

export interface FoundryListDatasetFilesResponse extends ToolResponse {
  output: FoundryPageOutput & { files: FoundryDatasetFile[] }
}

export interface FoundryDownloadDatasetFileResponse<File> extends ToolResponse {
  output: { file: File }
}

export interface FoundryUploadDatasetFileResponse extends ToolResponse {
  output: { datasetFile: FoundryDatasetFile }
}

export interface FoundryRunScheduleResponse extends ToolResponse {
  output: { run: FoundryScheduleRun }
}

export interface FoundryListScheduleRunsResponse extends ToolResponse {
  output: FoundryPageOutput & { runs: FoundryScheduleRun[] }
}

export interface FoundryGetBuildResponse extends ToolResponse {
  output: { build: FoundryBuild }
}

export interface FoundryCreateBuildResponse extends ToolResponse {
  output: { build: FoundryBuild }
}

export interface FoundryCancelBuildResponse extends ToolResponse {
  output: { cancelRequested: boolean }
}

export interface FoundryGetUserResponse extends ToolResponse {
  output: {
    user: {
      id: string | null
      username: string | null
      givenName: string | null
      familyName: string | null
      email: string | null
      status: string | null
    }
  }
}
