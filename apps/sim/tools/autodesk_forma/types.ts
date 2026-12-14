import type { FormaPagination } from '@/tools/autodesk_forma/utils'
import type { ToolResponse } from '@/tools/types'

type FormaRecord = Record<string, unknown>

/** Params every user-only (3-legged) Forma tool takes. */
interface AutodeskFormaUserParams {
  accessToken: string
  region?: string
}

/** Params every Forma tool that also accepts an app-only credential takes. */
interface AutodeskFormaAppParams extends AutodeskFormaUserParams {
  credentialRegion?: string
}

interface AutodeskFormaProjectParams extends AutodeskFormaUserParams {
  projectId: string
}

interface AutodeskFormaPageParams {
  limit?: number
  offset?: number
}

export interface AutodeskFormaListIssuesParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  status?: string
  issueTypeId?: string
  issueSubtypeId?: string
  assignedTo?: string
  rootCauseId?: string
  locationId?: string
  search?: string
  displayId?: string | number
  dueDate?: string
  createdAt?: string
  updatedAt?: string
  deleted?: boolean
  sortBy?: string
  issueIds?: string
  subLocationId?: string
  createdBy?: string
  startDate?: string
  closedAt?: string
  placementLineageUrn?: string
  customAttributeFilters?: unknown
}

export interface AutodeskFormaIssueParams extends AutodeskFormaProjectParams {
  issueId: string
}

interface AutodeskFormaIssueWriteParams extends AutodeskFormaProjectParams {
  title?: string
  issueSubtypeId?: string
  status?: string
  description?: string
  assignedTo?: string
  assignedToType?: string
  dueDate?: string
  startDate?: string
  locationId?: string
  locationDetails?: string
  rootCauseId?: string
  published?: boolean
  watchers?: string
  customAttributes?: unknown
}

export interface AutodeskFormaCreateIssueParams extends AutodeskFormaIssueWriteParams {
  title: string
  issueSubtypeId: string
  status: string
}

export interface AutodeskFormaUpdateIssueParams extends AutodeskFormaIssueWriteParams {
  issueId: string
  unassign?: boolean
}

export interface AutodeskFormaListIssueTypesParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  includeSubtypes?: boolean
  isActive?: boolean
}

export interface AutodeskFormaListAttributeDefinitionsParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  dataType?: string
}

export interface AutodeskFormaListAttributeMappingsParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  attributeDefinitionId?: string
  mappedItemId?: string
}

export interface AutodeskFormaListRfiTypesParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  rfiTypeStatus?: string
}

export interface AutodeskFormaListSubmittalPackagesParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  search?: string
  sort?: string
  specId?: string
}

export interface AutodeskFormaListSubmittalSpecsParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  search?: string
  sort?: string
}

/** Params of the project-scoped `users/me` lookups (Issues and RFIs). */
export type AutodeskFormaProjectUserParams = AutodeskFormaProjectParams

export interface AutodeskFormaListRootCausesParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {}

export interface AutodeskFormaListIssueCommentsParams
  extends AutodeskFormaIssueParams,
    AutodeskFormaPageParams {
  sortBy?: string
}

export interface AutodeskFormaAddIssueCommentParams extends AutodeskFormaIssueParams {
  commentText: string
}

export interface AutodeskFormaSearchRfisParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  search?: string
  status?: string
  assignedTo?: string
  priority?: string
  dueDate?: string
  createdAt?: string
  updatedAt?: string
  sortField?: string
  sortOrder?: string
  filter?: unknown
}

export interface AutodeskFormaRfiParams extends AutodeskFormaProjectParams {
  rfiId: string
}

interface AutodeskFormaRfiWriteParams extends AutodeskFormaProjectParams {
  title?: string
  status?: string
  question?: string
  suggestedAnswer?: string
  assignedTo?: string
  dueDate?: string
  priority?: string
  costImpact?: string
  scheduleImpact?: string
  locationDescription?: string
  locations?: string
  reference?: string
  discipline?: string
  category?: string
  coReviewers?: unknown
  watchers?: unknown
}

export interface AutodeskFormaCreateRfiParams extends AutodeskFormaRfiWriteParams {
  title: string
  status: string
}

export interface AutodeskFormaUpdateRfiParams extends AutodeskFormaRfiWriteParams {
  rfiId: string
  officialResponse?: string
  officialResponseStatus?: string
}

export interface AutodeskFormaListSubmittalItemsParams
  extends AutodeskFormaProjectParams,
    AutodeskFormaPageParams {
  search?: string
  sort?: string
  statusId?: string
  stateId?: string
  specId?: string
  packageId?: string
  ballInCourtUsers?: string
  dueDate?: string
  updatedAt?: string
}

export interface AutodeskFormaGetSubmittalItemParams extends AutodeskFormaProjectParams {
  itemId: string
}

interface AutodeskFormaSheetsParams extends AutodeskFormaAppParams {
  projectId: string
  userId?: string
}

export interface AutodeskFormaListSheetsParams
  extends AutodeskFormaSheetsParams,
    AutodeskFormaPageParams {
  versionSetId?: string
  currentOnly?: boolean
  searchText?: string
  tags?: string
  withAllTags?: boolean
  isDeleted?: boolean
  collectionId?: string
}

export interface AutodeskFormaListVersionSetsParams
  extends AutodeskFormaSheetsParams,
    AutodeskFormaPageParams {
  sort?: string
  collectionId?: string
}

export interface AutodeskFormaExportSheetsParams extends AutodeskFormaSheetsParams {
  sheetIds: string
  outputFileName?: string
  includeStandardMarkups?: boolean
  includeIssueMarkups?: boolean
  includePhotoMarkups?: boolean
  waitForCompletion?: boolean
}

export interface AutodeskFormaGetSheetExportParams extends AutodeskFormaSheetsParams {
  exportId: string
}

interface AutodeskFormaAdminParams extends AutodeskFormaAppParams, AutodeskFormaPageParams {
  sort?: string
}

export interface AutodeskFormaListAccountProjectsParams extends AutodeskFormaAdminParams {
  hubId: string
  name?: string
  status?: string
  platform?: string
  classification?: string
  filterTextMatch?: string
}

export interface AutodeskFormaListProjectUsersParams extends AutodeskFormaAdminParams {
  projectId: string
  name?: string
  email?: string
  userStatus?: string
  companyId?: string
  filterTextMatch?: string
}

export interface AutodeskFormaListCompaniesParams extends AutodeskFormaAdminParams {
  hubId: string
  name?: string
  trade?: string
  filterTextMatch?: string
}

interface PageOutput {
  pagination: FormaPagination
  nextOffset: number | null
}

export interface AutodeskFormaListIssuesResponse extends ToolResponse {
  output: PageOutput & { issues: FormaRecord[] }
}

export interface AutodeskFormaIssueResponse extends ToolResponse {
  output: { issue: FormaRecord }
}

export interface AutodeskFormaListIssueTypesResponse extends ToolResponse {
  output: PageOutput & { issueTypes: FormaRecord[] }
}

export interface AutodeskFormaListAttributeMappingsResponse extends ToolResponse {
  output: PageOutput & { attributeMappings: FormaRecord[] }
}

export interface AutodeskFormaIssueUserProfileResponse extends ToolResponse {
  output: FormaRecord
}

export interface AutodeskFormaListRfiTypesResponse extends ToolResponse {
  output: PageOutput & { rfiTypes: FormaRecord[] }
}

export interface AutodeskFormaRfiUserProfileResponse extends ToolResponse {
  output: FormaRecord
}

export interface AutodeskFormaListSubmittalPackagesResponse extends ToolResponse {
  output: PageOutput & { packages: FormaRecord[] }
}

export interface AutodeskFormaListSubmittalSpecsResponse extends ToolResponse {
  output: PageOutput & { specs: FormaRecord[] }
}

export interface AutodeskFormaListAttributeDefinitionsResponse extends ToolResponse {
  output: PageOutput & { attributeDefinitions: FormaRecord[] }
}

export interface AutodeskFormaListRootCausesResponse extends ToolResponse {
  output: PageOutput & { rootCauseCategories: FormaRecord[] }
}

export interface AutodeskFormaListIssueCommentsResponse extends ToolResponse {
  output: PageOutput & { comments: FormaRecord[] }
}

export interface AutodeskFormaAddIssueCommentResponse extends ToolResponse {
  output: { comment: FormaRecord }
}

export interface AutodeskFormaSearchRfisResponse extends ToolResponse {
  output: PageOutput & { rfis: FormaRecord[] }
}

export interface AutodeskFormaRfiResponse extends ToolResponse {
  output: { rfi: FormaRecord }
}

export interface AutodeskFormaListSubmittalItemsResponse extends ToolResponse {
  output: PageOutput & { submittalItems: FormaRecord[] }
}

export interface AutodeskFormaGetSubmittalItemResponse extends ToolResponse {
  output: { submittalItem: FormaRecord }
}

export interface AutodeskFormaListSheetsResponse extends ToolResponse {
  output: PageOutput & { sheets: FormaRecord[] }
}

export interface AutodeskFormaListVersionSetsResponse extends ToolResponse {
  output: PageOutput & { versionSets: FormaRecord[] }
}

export interface AutodeskFormaSheetExportResponse extends ToolResponse {
  output: {
    exportId: string | null
    status: string | null
    signedUrl?: string | null
    exportError?: FormaRecord | null
    file?: unknown
  }
}

export interface AutodeskFormaListAccountProjectsResponse extends ToolResponse {
  output: PageOutput & { projects: FormaRecord[] }
}

export interface AutodeskFormaListProjectUsersResponse extends ToolResponse {
  output: PageOutput & { users: FormaRecord[] }
}

export interface AutodeskFormaListCompaniesResponse extends ToolResponse {
  output: PageOutput & { companies: FormaRecord[] }
}
