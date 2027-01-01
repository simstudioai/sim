import type { ToolResponse } from '@/tools/types'

export interface FreshsalesAuthParams {
  accessToken: string
  domain: string
}

type FreshsalesRecord = Record<string, unknown>

interface FreshsalesTargetable {
  targetableType?: string
  targetableId?: number
}

export interface FreshsalesContactFields {
  firstName?: string
  lastName?: string
  email?: string
  emails?: unknown
  mobileNumber?: string
  workNumber?: string
  externalId?: string
  jobTitle?: string
  address?: string
  city?: string
  state?: string
  zipcode?: string
  country?: string
  timeZone?: string
  ownerId?: number
  territoryId?: number
  leadSourceId?: number
  campaignId?: number
  contactStatusId?: number
  lifecycleStageId?: number
  medium?: string
  keyword?: string
  facebook?: string
  twitter?: string
  linkedin?: string
  salesAccounts?: unknown
  customField?: unknown
}

export interface FreshsalesAccountFields {
  name?: string
  website?: string
  phone?: string
  address?: string
  city?: string
  state?: string
  zipcode?: string
  country?: string
  industryTypeId?: number
  businessTypeId?: number
  numberOfEmployees?: number
  annualRevenue?: number
  ownerId?: number
  territoryId?: number
  parentSalesAccountId?: number
  facebook?: string
  twitter?: string
  linkedin?: string
  customField?: unknown
}

export interface FreshsalesDealFields {
  name?: string
  amount?: number
  salesAccountId?: number
  salesAccountName?: string
  currencyId?: number
  dealPipelineId?: number
  dealStageId?: number
  dealReasonId?: number
  dealTypeId?: number
  dealProductId?: number
  dealPaymentStatusId?: number
  ownerId?: number
  territoryId?: number
  leadSourceId?: number
  campaignId?: number
  probability?: number
  expectedClose?: string
  closedDate?: string
  contactIds?: string
  customField?: unknown
}

export interface FreshsalesTaskFields extends FreshsalesTargetable {
  title?: string
  description?: string
  dueDate?: string
  ownerId?: number
  status?: number
  outcomeId?: number
  taskTypeId?: number
  collaboratorIds?: string
}

export interface FreshsalesAppointmentFields extends FreshsalesTargetable {
  title?: string
  description?: string
  fromDate?: string
  endDate?: string
  timeZone?: string
  location?: string
  isAllday?: boolean
  outcomeId?: number
  attendeeUserIds?: string
  attendeeContactIds?: string
}

export interface FreshsalesSalesActivityFields extends FreshsalesTargetable {
  title?: string
  salesActivityTypeId?: number
  salesActivityOutcomeId?: number
  startDate?: string
  endDate?: string
  ownerId?: number
  notes?: string
  location?: string
  customField?: unknown
}

interface FreshsalesNoteFields extends FreshsalesTargetable {
  description?: string
}

interface FreshsalesUpsertFields {
  uniqueField: string
  uniqueValue: string
}

interface FreshsalesViewListParams extends FreshsalesAuthParams {
  viewId: string
  page?: number
  sort?: string
  sortType?: string
}

export type FreshsalesCreateContactParams = FreshsalesAuthParams & FreshsalesContactFields

export interface FreshsalesUpdateContactParams
  extends FreshsalesAuthParams, FreshsalesContactFields {
  contactId: string
}

export type FreshsalesUpsertContactParams = FreshsalesAuthParams &
  FreshsalesContactFields &
  FreshsalesUpsertFields

export interface FreshsalesContactIdParams extends FreshsalesAuthParams {
  contactId: string
}

export type FreshsalesListContactsParams = FreshsalesViewListParams

export interface FreshsalesListContactActivitiesParams extends FreshsalesContactIdParams {
  limit?: number
}

export interface FreshsalesCreateAccountParams
  extends FreshsalesAuthParams, FreshsalesAccountFields {
  name: string
}

export interface FreshsalesUpdateAccountParams
  extends FreshsalesAuthParams, FreshsalesAccountFields {
  accountId: string
}

export type FreshsalesUpsertAccountParams = FreshsalesAuthParams &
  FreshsalesAccountFields &
  FreshsalesUpsertFields

export interface FreshsalesAccountIdParams extends FreshsalesAuthParams {
  accountId: string
}

export interface FreshsalesDeleteAccountParams extends FreshsalesAccountIdParams {
  deleteAssociatedContactsDeals?: boolean
}

export type FreshsalesListAccountsParams = FreshsalesViewListParams

export interface FreshsalesCreateDealParams extends FreshsalesAuthParams, FreshsalesDealFields {
  name: string
  amount: number
}

export interface FreshsalesUpdateDealParams extends FreshsalesAuthParams, FreshsalesDealFields {
  dealId: string
  removeContactIds?: string
}

export type FreshsalesUpsertDealParams = FreshsalesAuthParams &
  FreshsalesDealFields &
  FreshsalesUpsertFields

export interface FreshsalesDealIdParams extends FreshsalesAuthParams {
  dealId: string
}

export type FreshsalesListDealsParams = FreshsalesViewListParams

export interface FreshsalesListViewsParams extends FreshsalesAuthParams {
  entityType: string
}

export interface FreshsalesListFieldsParams extends FreshsalesAuthParams {
  entityType: string
}

export interface FreshsalesCreateNoteParams extends FreshsalesAuthParams, FreshsalesNoteFields {
  description: string
  targetableType: string
  targetableId: number
}

export interface FreshsalesUpdateNoteParams extends FreshsalesAuthParams, FreshsalesNoteFields {
  noteId: string
}

export interface FreshsalesNoteIdParams extends FreshsalesAuthParams {
  noteId: string
}

export interface FreshsalesCreateTaskParams extends FreshsalesAuthParams, FreshsalesTaskFields {
  title: string
  dueDate: string
  ownerId: number
  targetableType: string
  targetableId: number
}

export interface FreshsalesUpdateTaskParams extends FreshsalesAuthParams, FreshsalesTaskFields {
  taskId: string
}

export interface FreshsalesTaskIdParams extends FreshsalesAuthParams {
  taskId: string
}

export interface FreshsalesListTasksParams extends FreshsalesAuthParams {
  filter?: string
  page?: number
}

export interface FreshsalesCreateAppointmentParams
  extends FreshsalesAuthParams, FreshsalesAppointmentFields {
  title: string
  fromDate: string
  endDate: string
}

export interface FreshsalesUpdateAppointmentParams
  extends FreshsalesAuthParams, FreshsalesAppointmentFields {
  appointmentId: string
}

export interface FreshsalesAppointmentIdParams extends FreshsalesAuthParams {
  appointmentId: string
}

export interface FreshsalesListAppointmentsParams extends FreshsalesAuthParams {
  filter?: string
  page?: number
}

export interface FreshsalesCreateSalesActivityParams
  extends FreshsalesAuthParams, FreshsalesSalesActivityFields {
  title: string
  salesActivityTypeId: number
  startDate: string
  endDate: string
  ownerId: number
  targetableType: string
  targetableId: number
}

export interface FreshsalesUpdateSalesActivityParams
  extends FreshsalesAuthParams, FreshsalesSalesActivityFields {
  salesActivityId: string
}

export interface FreshsalesSalesActivityIdParams extends FreshsalesAuthParams {
  salesActivityId: string
}

export interface FreshsalesListSalesActivitiesParams extends FreshsalesAuthParams {
  page?: number
  perPage?: number
}

export interface FreshsalesSearchParams extends FreshsalesAuthParams {
  query: string
  entities: string
  perPage?: number
}

export interface FreshsalesLookupContactsParams extends FreshsalesAuthParams {
  query: string
  field: string
}

export interface FreshsalesContactResponse extends ToolResponse {
  output: { contact: FreshsalesRecord }
}

export interface FreshsalesUpsertContactResponse extends ToolResponse {
  output: { contact: FreshsalesRecord; created: boolean }
}

export interface FreshsalesContactsPageResponse extends ToolResponse {
  output: { contacts: FreshsalesRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshsalesContactActivitiesResponse extends ToolResponse {
  output: { activities: FreshsalesRecord[] }
}

export interface FreshsalesAccountResponse extends ToolResponse {
  output: { account: FreshsalesRecord }
}

export interface FreshsalesUpsertAccountResponse extends ToolResponse {
  output: { account: FreshsalesRecord; created: boolean }
}

export interface FreshsalesAccountsPageResponse extends ToolResponse {
  output: { accounts: FreshsalesRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshsalesDealResponse extends ToolResponse {
  output: { deal: FreshsalesRecord }
}

export interface FreshsalesUpsertDealResponse extends ToolResponse {
  output: { deal: FreshsalesRecord; created: boolean }
}

export interface FreshsalesDealsPageResponse extends ToolResponse {
  output: { deals: FreshsalesRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshsalesViewsResponse extends ToolResponse {
  output: { views: FreshsalesRecord[] }
}

export interface FreshsalesFieldsResponse extends ToolResponse {
  output: { fields: FreshsalesRecord[] }
}

export interface FreshsalesNoteResponse extends ToolResponse {
  output: { note: FreshsalesRecord }
}

export interface FreshsalesTaskResponse extends ToolResponse {
  output: { task: FreshsalesRecord }
}

export interface FreshsalesTasksPageResponse extends ToolResponse {
  output: { tasks: FreshsalesRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshsalesAppointmentResponse extends ToolResponse {
  output: { appointment: FreshsalesRecord }
}

export interface FreshsalesAppointmentsPageResponse extends ToolResponse {
  output: { appointments: FreshsalesRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshsalesSalesActivityResponse extends ToolResponse {
  output: { salesActivity: FreshsalesRecord }
}

export interface FreshsalesSalesActivitiesPageResponse extends ToolResponse {
  output: { salesActivities: FreshsalesRecord[]; total: number | null; nextPage: number | null }
}

export interface FreshsalesSearchResponse extends ToolResponse {
  output: { results: FreshsalesRecord[] }
}

export interface FreshsalesLookupContactsResponse extends ToolResponse {
  output: { contacts: FreshsalesRecord[] }
}

export interface FreshsalesDeletedResponse extends ToolResponse {
  output: { deleted: boolean; id: string }
}
