import type { ToolResponse } from '@/tools/types'

/** The partner credentials the executor fills from the selected Expensify credential. */
export interface ExpensifyAuthParams {
  /** Partner user secret. */
  accessToken: string
  /** Partner user ID. */
  providerWorkspaceId: string
}

export interface ExpensifyListPoliciesParams extends ExpensifyAuthParams {
  adminOnly?: boolean
  userEmail?: string
}

interface ExpensifyPolicySummary {
  id: string | null
  name: string | null
  type: string | null
  role: string | null
  owner: string | null
  outputCurrency: string | null
}

export interface ExpensifyListPoliciesResponse extends ToolResponse {
  output: { policies: ExpensifyPolicySummary[] }
}

export interface ExpensifyGetPolicyParams extends ExpensifyAuthParams {
  policyIds: string
  fields?: string
  userEmail?: string
}

interface ExpensifyPolicyDetails {
  policyId: string
  categories: Record<string, unknown>[] | null
  tags: Record<string, unknown>[] | null
  reportFields: Record<string, unknown>[] | null
  tax: Record<string, unknown> | null
  employees: Record<string, unknown>[] | null
}

export interface ExpensifyGetPolicyResponse extends ToolResponse {
  output: { policyDetails: ExpensifyPolicyDetails[] }
}

export interface ExpensifyListDomainCardsParams extends ExpensifyAuthParams {
  domain: string
}

interface ExpensifyDomainCard {
  cardId: number | null
  cardName: string | null
  cardNumber: string | null
  bank: string | null
  email: string | null
  externalEmployeeId: string | null
  created: string | null
  lastImport: string | null
  lastImportResult: number | null
  reimbursable: boolean | null
  scrapeMinDate: string | null
}

export interface ExpensifyListDomainCardsResponse extends ToolResponse {
  output: { cards: ExpensifyDomainCard[] }
}

export interface ExpensifyCreateExpensesParams extends ExpensifyAuthParams {
  employeeEmail: string
  expenses: unknown
}

interface ExpensifyCreatedExpense {
  transactionId: string | null
  amount: number | null
  currency: string | null
  merchant: string | null
  created: string | null
}

export interface ExpensifyCreateExpensesResponse extends ToolResponse {
  output: { transactions: ExpensifyCreatedExpense[] }
}

export interface ExpensifyCreateReportParams extends ExpensifyAuthParams {
  employeeEmail: string
  policyId: string
  title: string
  reportFields?: unknown
  expenses: unknown
}

export interface ExpensifyCreateReportResponse extends ToolResponse {
  output: { reportId: string; reportName: string | null }
}

export interface ExpensifyCreatePolicyParams extends ExpensifyAuthParams {
  policyName: string
  plan?: string
}

export interface ExpensifyCreatePolicyResponse extends ToolResponse {
  output: { policyId: string; policyName: string | null }
}

export interface ExpensifyUpdatePolicyParams extends ExpensifyAuthParams {
  policyIds: string
  categoriesAction?: string
  categories?: unknown
  tags?: unknown
  reportFieldsAction?: string
  reportFields?: unknown
}

export interface ExpensifyUpdatePolicyResponse extends ToolResponse {
  output: { policyIds: string[] }
}

export interface ExpensifyUpdateTagApproversParams extends ExpensifyAuthParams {
  policyId: string
  tagApprovers: unknown
}

export interface ExpensifyUpdateTagApproversResponse extends ToolResponse {
  output: { policyId: string }
}

export interface ExpensifyUpdateEmployeesParams extends ExpensifyAuthParams {
  employees: unknown
  dryRun?: boolean
  setEmployeePrimaryPolicy?: string
  shouldFixApprovalChains?: boolean
  shouldSkipNotificationEmail?: boolean
  fixFirstLevelManagersOnly?: boolean
  isPartialData?: boolean
  defaultAdditionalPolicyIDRole?: string
  defaultCrossPolicyApproverRole?: string
  terminatedGracePeriodDays?: number | string
  emailRecipients?: string
}

export interface ExpensifyUpdateEmployeesResponse extends ToolResponse {
  output: {
    dryRun: boolean | null
    updatedEmployeesCount: number | null
    diff: { diffToAdd: Record<string, unknown>; diffToRemove: Record<string, unknown> }
    securityGroupEmployeesMap: Record<string, unknown>
    skippedEmployees: Record<string, unknown>[]
    roleAdjustments: Record<string, unknown>[]
    skippedMemberships: Record<string, unknown>[]
    pendingRemovals: Record<string, unknown>[]
  }
}

export interface ExpensifyMarkReportsReimbursedParams extends ExpensifyAuthParams {
  reportIds?: string
  startDate?: string
  endDate?: string
  paymentSource?: string
}

interface ExpensifyReportProblem {
  reportId: string | null
  reason: string | null
}

export interface ExpensifyMarkReportsReimbursedResponse extends ToolResponse {
  output: {
    reportIds: string[]
    skippedReports: ExpensifyReportProblem[]
    failedReports: ExpensifyReportProblem[]
  }
}

export interface ExpensifyExportReportsParams extends ExpensifyAuthParams {
  reportIds?: string
  policyIds?: string
  startDate?: string
  endDate?: string
  approvedAfter?: string
  markedAsExported?: string
  reportStates?: string
  limit?: number | string
  employeeEmail?: string
  fileExtension: string
  fileBasename?: string
  template?: string
  markAsExportedLabel?: string
  emailRecipients?: string
  emailMessage?: string
  test?: boolean
}

export interface ExpensifyExportReconciliationParams extends ExpensifyAuthParams {
  domain: string
  startDate: string
  endDate: string
  cardScope: string
  feed?: string
  fileExtension?: string
  template?: string
  emailRecipients?: string
}

export interface ExpensifyExportResponse extends ToolResponse {
  output: { fileName: string }
}

export interface ExpensifyDownloadFileParams extends ExpensifyAuthParams {
  fileName: string
  fileSystem?: string
}

export interface ExpensifyDownloadFileResponse extends ToolResponse {
  output: {
    file: { name: string; mimeType: string; data: Buffer; size: number }
  }
}
