import type { ToolFileData, ToolResponse } from '@/tools/types'

export interface BambooHRAuthParams {
  accessToken: string
  domain: string
  /** Set only by credential resolution: `service_account` for an API key, else an OAuth token. */
  credentialType?: string
}

export interface BambooHRPagination {
  page: number | null
  totalPages: number | null
  totalItems: number | null
}

export interface BambooHREmployee {
  employeeId: string | null
  firstName: string | null
  lastName: string | null
  preferredName: string | null
  jobTitleName: string | null
  status: string | null
  fields: Record<string, unknown>
  restrictedFields: string[]
}

export interface BambooHRListEmployeesParams extends BambooHRAuthParams {
  filters?: string | Record<string, unknown>
  fields?: string | string[]
  sort?: string
  limit?: number
  after?: string
}

export interface BambooHRListEmployeesResponse extends ToolResponse {
  output: { employees: BambooHREmployee[]; total: number | null; nextCursor: string | null }
}

export interface BambooHRGetEmployeeParams extends BambooHRAuthParams {
  employeeId: string
  fields: string | string[]
  includeFuture?: boolean
}

export interface BambooHRGetEmployeeResponse extends ToolResponse {
  output: {
    employeeId: string | null
    employee: Record<string, unknown>
    missingFields: string[]
  }
}

export interface BambooHRCreateEmployeeParams extends BambooHRAuthParams {
  firstName: string
  lastName: string
  values?: string | Record<string, unknown>
}

export interface BambooHRUpdateEmployeeParams extends BambooHRAuthParams {
  employeeId: string
  values: string | Record<string, unknown>
}

export interface BambooHREmployeeWriteResponse extends ToolResponse {
  output: { employeeId: string }
}

interface BambooHRChangedParams extends BambooHRAuthParams {
  since: string
}

export interface BambooHRListChangedEmployeesParams extends BambooHRChangedParams {
  changeType?: string
}

export interface BambooHRListChangedEmployeesResponse extends ToolResponse {
  output: {
    latest: string | null
    changes: { employeeId: string; action: string | null; lastChanged: string | null }[]
  }
}

export interface BambooHRGetTableRowsParams extends BambooHRAuthParams {
  employeeId: string
  table: string
  fields?: string
}

export interface BambooHRRowsResponse extends ToolResponse {
  output: { rows: Record<string, unknown>[] }
}

export interface BambooHRCreateTableRowParams extends Omit<BambooHRGetTableRowsParams, 'fields'> {
  values: string | Record<string, unknown>
}

export interface BambooHRUpdateTableRowParams extends BambooHRCreateTableRowParams {
  rowId: string
}

export interface BambooHRTableWriteResponse extends ToolResponse {
  output: { employeeId: string; table: string }
}

export interface BambooHRListChangedTableRowsParams extends BambooHRChangedParams {
  table: string
  fields?: string
}

export interface BambooHRListChangedTableRowsResponse extends ToolResponse {
  output: {
    employees: {
      employeeId: string
      lastChanged: string | null
      rows: Record<string, unknown>[]
    }[]
  }
}

export interface BambooHRGetDirectoryParams extends BambooHRAuthParams {
  includeFuture?: boolean
  fields?: string
}

export interface BambooHRGetDirectoryResponse extends ToolResponse {
  output: {
    fields: { id: string | null; name: string | null; type: string | null }[]
    missingFields: string[]
    employees: Record<string, unknown>[]
  }
}

export interface BambooHRQueryDatasetParams extends BambooHRAuthParams {
  dataset: string
  fields: string | string[]
  filter?: string
  orderBy?: string
  page?: number
  pageSize?: number
}

export interface BambooHRQueryDatasetResponse extends ToolResponse {
  output: {
    rows: { fields: Record<string, unknown>; restrictedFields: string[] }[]
    pagination: BambooHRPagination
  }
}

export interface BambooHRListDatasetsResponse extends ToolResponse {
  output: { datasets: { name: string | null; label: string | null }[] }
}

export interface BambooHRPageParams extends BambooHRAuthParams {
  page?: number
  pageSize?: number
}

export interface BambooHRListDatasetFieldsParams extends BambooHRPageParams {
  dataset: string
}

export interface BambooHRListDatasetFieldsResponse extends ToolResponse {
  output: {
    fields: {
      name: string | null
      label: string | null
      parentType: string | null
      parentName: string | null
      entityName: string | null
    }[]
    pagination: BambooHRPagination
  }
}

export interface BambooHRListReportsResponse extends ToolResponse {
  output: {
    reports: { id: string | null; name: string | null }[]
    pagination: BambooHRPagination
  }
}

export interface BambooHRGetReportParams extends BambooHRPageParams {
  reportId: string
  fields?: string
}

export interface BambooHRGetReportResponse extends ToolResponse {
  output: {
    fields: { name: string | null; label: string | null }[]
    missingFields: string[]
    rows: Record<string, unknown>[]
    pagination: BambooHRPagination
  }
}

interface BambooHRField {
  id: string | null
  name: string | null
  alias: string | null
  type: string | null
}

export interface BambooHRListFieldsResponse extends ToolResponse {
  output: { fields: (BambooHRField & { deprecated: boolean })[] }
}

export interface BambooHRListTablesResponse extends ToolResponse {
  output: { tables: { alias: string | null; fields: BambooHRField[] }[] }
}

export interface BambooHRListFieldOptionsResponse extends ToolResponse {
  output: {
    lists: {
      fieldId: string | null
      name: string | null
      alias: string | null
      multiple: boolean
      options: { id: string | null; name: string | null; archived: boolean }[]
    }[]
  }
}

export interface BambooHRListUsersParams extends BambooHRAuthParams {
  userStatus?: string
}

export interface BambooHRListUsersResponse extends ToolResponse {
  output: {
    users: {
      id: string | null
      employeeId: string | null
      firstName: string | null
      lastName: string | null
      email: string | null
      status: string | null
      lastLogin: string | null
    }[]
  }
}

export interface BambooHRTimeOffRequest {
  id: string | null
  employeeId: string | null
  categoryId: string | null
  startDate: string | null
  endDate: string | null
  amount: number | null
  unit: string | null
  status: string | null
  requestedAt: string | null
  statusUpdatedAt: string | null
  employeeNote?: string | null
  managerNote?: string | null
}

export interface BambooHRListTimeOffRequestsParams extends BambooHRPageParams {
  filter?: string
  orderBy?: string
  includeNotes?: boolean
}

export interface BambooHRListTimeOffRequestsResponse extends ToolResponse {
  output: { requests: BambooHRTimeOffRequest[]; pagination: BambooHRPagination }
}

export interface BambooHRCreateTimeOffRequestParams extends BambooHRAuthParams {
  employeeId: string
  categoryId: string
  startDate: string
  endDate: string
  amount?: number
  dailyAmounts?: string | { date: string; amount: number }[]
  employeeNote?: string
}

export interface BambooHRTimeOffRequestResponse extends ToolResponse {
  output: { request: BambooHRTimeOffRequest }
}

export interface BambooHRTimeOffRequestIdParams extends BambooHRAuthParams {
  timeOffRequestId: string
}

export interface BambooHRDenyTimeOffRequestParams extends BambooHRTimeOffRequestIdParams {
  managerNote?: string
  bypass?: boolean
}

export type BambooHRApproveTimeOffRequestParams = BambooHRDenyTimeOffRequestParams

export interface BambooHRGetTimeOffRequestParams extends BambooHRTimeOffRequestIdParams {
  includeNotes?: boolean
}

export interface BambooHRUpdateTimeOffRequestParams extends BambooHRTimeOffRequestIdParams {
  categoryId?: string
  startDate?: string
  endDate?: string
  dailyAmounts?: string | { date: string; amount: number }[]
  employeeNote?: string
  clearEmployeeNote?: boolean
}

export interface BambooHRTimeOffRequestComment {
  id: string | null
  employeeId: string | null
  comment: string | null
  createdAt: string | null
}

export interface BambooHRListTimeOffRequestCommentsResponse extends ToolResponse {
  output: { comments: BambooHRTimeOffRequestComment[] }
}

export interface BambooHRAddTimeOffRequestCommentParams extends BambooHRTimeOffRequestIdParams {
  comment: string
}

export interface BambooHRAddTimeOffRequestCommentResponse extends ToolResponse {
  output: { comment: BambooHRTimeOffRequestComment }
}

export interface BambooHRListWhosOutParams extends BambooHRPageParams {
  startDate: string
  endDate: string
  filter?: string
  directReportsOnly?: boolean
}

export interface BambooHRListWhosOutResponse extends ToolResponse {
  output: {
    entries: {
      id: string | null
      employeeId: string | null
      displayName: string | null
      timeOffTypeId: string | null
      start: string | null
      end: string | null
    }[]
    pagination: BambooHRPagination
  }
}

export interface BambooHRGetTimeOffBalancesParams extends BambooHRAuthParams {
  employeeId: string
  asOfDate?: string
}

export interface BambooHRGetTimeOffBalancesResponse extends ToolResponse {
  output: {
    balances: {
      timeOffTypeId: string | null
      name: string | null
      units: string | null
      balance: number | null
      usedYearToDate: number | null
      policyType: string | null
      asOf: string | null
    }[]
  }
}

export interface BambooHRListTimeOffTypesParams extends BambooHRAuthParams {
  requestableOnly?: boolean
}

export interface BambooHRListTimeOffTypesResponse extends ToolResponse {
  output: {
    types: { id: string | null; name: string | null; units: string | null; source: string | null }[]
  }
}

export interface BambooHRListEmployeeFilesParams extends BambooHRAuthParams {
  employeeId: string
}

export interface BambooHRListEmployeeFilesResponse extends ToolResponse {
  output: {
    categories: {
      id: string | null
      name: string | null
      canUploadFiles: boolean
      files: {
        id: string | null
        name: string | null
        originalFileName: string | null
        size: number | null
        dateCreated: string | null
        sharedWithEmployee: boolean
      }[]
    }[]
  }
}

export interface BambooHRGetEmployeeFileParams extends BambooHRAuthParams {
  employeeId: string
  fileId: string
}

export interface BambooHRGetEmployeeFileResponse extends ToolResponse {
  output: { file: ToolFileData }
}

export interface BambooHRUploadEmployeeFileParams extends BambooHRAuthParams {
  employeeId: string
  fileCategoryId: string
  file?: unknown
  fileName?: string
  share?: boolean
}

export interface BambooHRUploadEmployeeFileResponse extends ToolResponse {
  output: { fileId: string | null }
}

export interface BambooHRListJobsParams extends BambooHRAuthParams {
  statusGroups?: string
  sortBy?: string
  sortOrder?: string
}

export interface BambooHRListJobsResponse extends ToolResponse {
  output: {
    jobs: {
      id: string | null
      title: string | null
      status: string | null
      postedDate: string | null
      newApplicants: number | null
      activeApplicants: number | null
      totalApplicants: number | null
      postingUrl: string | null
    }[]
  }
}

export interface BambooHRApplication {
  id: string | null
  appliedDate: string | null
  statusId: string | null
  status: string | null
  rating: number | null
  jobId: string | null
  jobTitle: string | null
  applicantId: string | null
  firstName: string | null
  lastName: string | null
  email: string | null
  source: string | null
}

export interface BambooHRListApplicationsParams extends BambooHRAuthParams {
  page?: number
  jobId?: string
  applicationStatus?: string
  searchString?: string
  newSince?: string
  sortBy?: string
  sortOrder?: string
}

export interface BambooHRListApplicationsResponse extends ToolResponse {
  output: { applications: BambooHRApplication[]; nextPage: number | null }
}

export interface BambooHRGetApplicationParams extends BambooHRAuthParams {
  applicationId: string
  includeDetails?: boolean
}

export interface BambooHRGetApplicationResponse extends ToolResponse {
  output: {
    application: BambooHRApplication & {
      resumeFileId: string | null
      details?: Record<string, unknown>
    }
  }
}

export interface BambooHRUpdateApplicationStatusParams extends BambooHRAuthParams {
  applicationId: string
  statusId: string
}

export interface BambooHRUpdateApplicationStatusResponse extends ToolResponse {
  output: { applicationId: string; statusId: string }
}

export interface BambooHRListApplicantStatusesResponse extends ToolResponse {
  output: {
    statuses: { id: string | null; code: string | null; name: string | null; enabled: boolean }[]
  }
}

export interface BambooHRAddApplicationCommentParams extends BambooHRAuthParams {
  applicationId: string
  comment: string
}

export interface BambooHRAddApplicationCommentResponse extends ToolResponse {
  output: { applicationId: string; commentId: string | null }
}

export interface BambooHRDeleteTableRowParams extends BambooHRAuthParams {
  employeeId: string
  table: string
  rowId: string
}

export interface BambooHRDeleteTableRowResponse extends ToolResponse {
  output: { employeeId: string; table: string; rowId: string; deleted: boolean }
}

export interface BambooHRListDatasetFieldOptionsParams extends BambooHRAuthParams {
  dataset: string
  fields: string | string[]
  optionFilters?: string | Record<string, unknown>
  dependentFields?: string | Record<string, unknown>
}

export interface BambooHRListDatasetFieldOptionsResponse extends ToolResponse {
  output: { options: Record<string, { id: string | null; value: string | null }[]> }
}
