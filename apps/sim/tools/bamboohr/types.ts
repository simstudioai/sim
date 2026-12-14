import type { ToolResponse } from '@/tools/types'

export interface BambooHRAuthParams {
  accessToken: string
  domain: string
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
