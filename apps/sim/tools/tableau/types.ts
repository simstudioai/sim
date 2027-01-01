import type { ToolFileData, ToolResponse } from '@/tools/types'

/** Page sizes the PDF export accepts. Tableau defaults to Legal. */
export const TABLEAU_PDF_PAGE_TYPES = [
  'A3',
  'A4',
  'A5',
  'B5',
  'Executive',
  'Folio',
  'Ledger',
  'Legal',
  'Letter',
  'Note',
  'Quarto',
  'Tabloid',
] as const

export const TABLEAU_PDF_ORIENTATIONS = ['Portrait', 'Landscape'] as const

/** Filled from the selected credential: the session token, server origin, and site ID. */
export interface TableauAuthParams {
  accessToken: string
  instanceUrl: string
  providerWorkspaceId: string
}

export interface TableauPageParams {
  pageSize?: number
  pageNumber?: number
}

export interface TableauFilterSortParams {
  filter?: string
  sort?: string
}

export interface TableauPagination {
  pageNumber: number | null
  pageSize: number | null
  totalAvailable: number | null
}

export interface TableauProject {
  id: string
  name: string | null
  description: string | null
  parentProjectId: string | null
  contentPermissions: string | null
  controllingPermissionsProjectId: string | null
  topLevelProject: boolean | null
  writeable: boolean | null
  createdAt: string | null
  updatedAt: string | null
  ownerId: string | null
  ownerName: string | null
  projectCount: number | null
  workbookCount: number | null
  viewCount: number | null
  datasourceCount: number | null
}

export interface TableauView {
  id: string
  name: string | null
  contentUrl: string | null
  viewUrlName: string | null
  createdAt: string | null
  updatedAt: string | null
  workbookId: string | null
  ownerId: string | null
  projectId: string | null
  totalViewCount: number | null
  tags: string[]
}

export interface TableauWorkbook {
  id: string
  name: string | null
  description: string | null
  contentUrl: string | null
  webpageUrl: string | null
  showTabs: boolean | null
  size: number | null
  createdAt: string | null
  updatedAt: string | null
  encryptExtracts: boolean | null
  defaultViewId: string | null
  projectId: string | null
  projectName: string | null
  ownerId: string | null
  ownerName: string | null
  tags: string[]
}

export interface TableauDataSource {
  id: string
  name: string | null
  description: string | null
  type: string | null
  contentUrl: string | null
  webpageUrl: string | null
  size: number | null
  createdAt: string | null
  updatedAt: string | null
  encryptExtracts: boolean | null
  hasExtracts: boolean | null
  isCertified: boolean | null
  certificationNote: string | null
  useRemoteQueryAgent: boolean | null
  projectId: string | null
  projectName: string | null
  ownerId: string | null
  tags: string[]
}

export interface TableauJob {
  id: string
  mode: string | null
  type: string | null
  progress: number | null
  finishCode: number | null
  createdAt: string | null
  updatedAt: string | null
  completedAt: string | null
  statusNotes: { type: string | null; value: string | null; text: string | null }[]
}

export interface TableauBackgroundJob {
  id: string
  status: string | null
  jobType: string | null
  priority: number | null
  createdAt: string | null
  startedAt: string | null
  endedAt: string | null
}

export interface TableauUser {
  id: string
  name: string | null
  fullName: string | null
  email: string | null
  siteRole: string | null
  lastLogin: string | null
  externalAuthUserId: string | null
  authSetting: string | null
  idpConfigurationId: string | null
  language: string | null
  locale: string | null
  domainName: string | null
}

export interface TableauGroup {
  id: string
  name: string | null
  domainName: string | null
  importDomainName: string | null
  minimumSiteRole: string | null
  grantLicenseMode: string | null
}

export interface TableauListProjectsParams
  extends TableauAuthParams, TableauPageParams, TableauFilterSortParams {}

export interface TableauListProjectsResponse extends ToolResponse {
  output: { projects: TableauProject[]; pagination: TableauPagination }
}

export interface TableauListWorkbooksParams
  extends TableauAuthParams, TableauPageParams, TableauFilterSortParams {}

export interface TableauListWorkbooksResponse extends ToolResponse {
  output: { workbooks: TableauWorkbook[]; pagination: TableauPagination }
}

export interface TableauWorkbookParams extends TableauAuthParams {
  workbookId: string
}

export interface TableauGetWorkbookResponse extends ToolResponse {
  output: { workbook: TableauWorkbook; views: TableauView[] }
}

export interface TableauListWorkbookViewsParams extends TableauWorkbookParams {
  includeUsageStatistics?: boolean
}

export interface TableauListWorkbookViewsResponse extends ToolResponse {
  output: { views: TableauView[] }
}

export interface TableauRefreshResponse extends ToolResponse {
  output: {
    job: TableauJob
    targetId: string | null
    targetName: string | null
  }
}

export interface TableauListViewsParams
  extends TableauAuthParams, TableauPageParams, TableauFilterSortParams {
  includeUsageStatistics?: boolean
}

export interface TableauListViewsResponse extends ToolResponse {
  output: { views: TableauView[]; pagination: TableauPagination }
}

interface TableauViewParams extends TableauAuthParams {
  viewId: string
}

export interface TableauGetViewParams extends TableauViewParams {
  includeUsageStatistics?: boolean
}

export interface TableauGetViewResponse extends ToolResponse {
  output: { view: TableauView }
}

export interface TableauGetViewDataParams extends TableauViewParams {
  viewFilters?: Record<string, unknown> | string
}

export interface TableauGetViewDataResponse extends ToolResponse {
  output: { csv: string }
}

export interface TableauGetViewImageParams extends TableauViewParams {
  viewFilters?: Record<string, unknown> | string
  resolution?: string
  maxAge?: number
}

export interface TableauGetViewPdfParams extends TableauViewParams {
  viewFilters?: Record<string, unknown> | string
  pageType?: string
  orientation?: string
  maxAge?: number
}

export interface TableauFileResponse extends ToolResponse {
  output: { file: ToolFileData }
}

export interface TableauListDataSourcesParams
  extends TableauAuthParams, TableauPageParams, TableauFilterSortParams {}

export interface TableauListDataSourcesResponse extends ToolResponse {
  output: { dataSources: TableauDataSource[]; pagination: TableauPagination }
}

export interface TableauDataSourceParams extends TableauAuthParams {
  dataSourceId: string
}

export interface TableauGetDataSourceResponse extends ToolResponse {
  output: { dataSource: TableauDataSource }
}

export interface TableauJobParams extends TableauAuthParams {
  jobId: string
}

export interface TableauGetJobResponse extends ToolResponse {
  output: { job: TableauJob }
}

export interface TableauListJobsParams extends TableauAuthParams, TableauPageParams {
  filter?: string
}

export interface TableauListJobsResponse extends ToolResponse {
  output: { jobs: TableauBackgroundJob[]; pagination: TableauPagination }
}

export interface TableauCancelJobResponse extends ToolResponse {
  output: { jobId: string }
}

export interface TableauListUsersParams
  extends TableauAuthParams, TableauPageParams, TableauFilterSortParams {}

export interface TableauListUsersResponse extends ToolResponse {
  output: { users: TableauUser[]; pagination: TableauPagination }
}

export interface TableauGetUserParams extends TableauAuthParams {
  userId: string
}

export interface TableauGetUserResponse extends ToolResponse {
  output: { user: TableauUser }
}

export interface TableauListGroupsParams
  extends TableauAuthParams, TableauPageParams, TableauFilterSortParams {}

export interface TableauListGroupsResponse extends ToolResponse {
  output: { groups: TableauGroup[]; pagination: TableauPagination }
}

export interface TableauListGroupUsersParams extends TableauAuthParams, TableauPageParams {
  groupId: string
}

export interface TableauMetadataQueryParams extends TableauAuthParams {
  query: string
  variables?: Record<string, unknown> | string
}

export interface TableauMetadataQueryResponse extends ToolResponse {
  output: {
    data: Record<string, unknown> | null
    errors: { message: string | null }[]
  }
}
