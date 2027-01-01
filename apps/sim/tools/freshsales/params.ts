import { toBooleanFromInput } from '@sim/utils/coerce'
import type {
  FreshsalesAccountFields,
  FreshsalesAppointmentFields,
  FreshsalesContactFields,
  FreshsalesDealFields,
  FreshsalesSalesActivityFields,
  FreshsalesTaskFields,
} from '@/tools/freshsales/types'
import { freshsalesIds, freshsalesNumber, freshsalesTargetableType } from '@/tools/freshsales/utils'
import { freshworksArray, freshworksBody, freshworksObject } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

type ParamMap = ToolConfig['params']

function text(description: string) {
  return { type: 'string', required: false, visibility: 'user-or-llm', description } as const
}

function number(description: string) {
  return { type: 'number', required: false, visibility: 'user-or-llm', description } as const
}

function json(description: string) {
  return { type: 'json', required: false, visibility: 'user-or-llm', description } as const
}

export function recordIdParam(description: string) {
  return { type: 'string', required: true, visibility: 'user-or-llm', description } as const
}

const CUSTOM_FIELD_PARAM = json(
  'Custom field values by internal name, such as {"cf_region": "EMEA"}. List Fields gives the names'
)

const LOCATION_PARAMS = {
  address: text('Street address'),
  city: text('City'),
  state: text('State'),
  zipcode: text('Zip code'),
  country: text('Country'),
} as const satisfies ParamMap

const SOCIAL_PARAMS = {
  facebook: text('Facebook username'),
  twitter: text('Twitter username'),
  linkedin: text('LinkedIn account'),
} as const satisfies ParamMap

/** Fields of contacts that Create, Update and Upsert share, as Update takes them. */
export const FRESHSALES_CONTACT_PARAMS = {
  firstName: text('First name'),
  lastName: text('Last name'),
  email: text('Primary email address. Freshsales marks this field deprecated in favor of emails'),
  emails: json(
    'Email addresses: [{"value": "jane@acme.com", "is_primary": true, "label": "Work"}]'
  ),
  mobileNumber: text('Mobile phone number'),
  workNumber: text('Work phone number'),
  externalId: text('External ID, unique per contact'),
  jobTitle: text('Job title'),
  ...LOCATION_PARAMS,
  timeZone: text('Time zone'),
  ownerId: number('ID of the user who owns the contact'),
  territoryId: number('Territory ID'),
  leadSourceId: number('Lead source ID'),
  campaignId: number('Campaign ID'),
  contactStatusId: number('Contact status ID'),
  lifecycleStageId: number('Lifecycle stage ID'),
  medium: text('Medium that brought the contact to your site'),
  keyword: text('Keyword the contact used to reach your site'),
  ...SOCIAL_PARAMS,
  salesAccounts: json(
    'Accounts to link, up to 10, exactly one primary: [{"id": 1, "is_primary": true}]'
  ),
  customField: CUSTOM_FIELD_PARAM,
} as const satisfies ParamMap

export function freshsalesContactBody(params: FreshsalesContactFields): Record<string, unknown> {
  return freshworksBody({
    first_name: params.firstName,
    last_name: params.lastName,
    email: params.email?.trim(),
    emails: freshworksArray(params.emails, 'emails'),
    mobile_number: params.mobileNumber,
    work_number: params.workNumber,
    external_id: params.externalId,
    job_title: params.jobTitle,
    address: params.address,
    city: params.city,
    state: params.state,
    zipcode: params.zipcode,
    country: params.country,
    time_zone: params.timeZone,
    owner_id: freshsalesNumber(params.ownerId, 'ownerId'),
    territory_id: freshsalesNumber(params.territoryId, 'territoryId'),
    lead_source_id: freshsalesNumber(params.leadSourceId, 'leadSourceId'),
    campaign_id: freshsalesNumber(params.campaignId, 'campaignId'),
    contact_status_id: freshsalesNumber(params.contactStatusId, 'contactStatusId'),
    lifecycle_stage_id: freshsalesNumber(params.lifecycleStageId, 'lifecycleStageId'),
    medium: params.medium,
    keyword: params.keyword,
    facebook: params.facebook,
    twitter: params.twitter,
    linkedin: params.linkedin,
    sales_accounts: freshworksArray(params.salesAccounts, 'salesAccounts'),
    custom_field: freshworksObject(params.customField, 'customField'),
  })
}

/** Fields of accounts that Create, Update and Upsert share, as Update takes them. */
export const FRESHSALES_ACCOUNT_PARAMS = {
  name: text('Account name'),
  website: text('Website'),
  phone: text('Phone number'),
  ...LOCATION_PARAMS,
  industryTypeId: number('Industry type ID'),
  businessTypeId: number('Business type ID'),
  numberOfEmployees: number(
    'Employee range code: 1 (1-10), 11 (11-50), 51 (51-200), 201 (201-500), 501 (501-1000), 1001 (1001-5000), 5001 (5001-10000) or 10001 (10000+)'
  ),
  annualRevenue: number('Annual revenue'),
  ownerId: number('ID of the user who owns the account'),
  territoryId: number('Territory ID'),
  parentSalesAccountId: number('ID of the parent account'),
  ...SOCIAL_PARAMS,
  customField: CUSTOM_FIELD_PARAM,
} as const satisfies ParamMap

/** The codes Freshsales stores for each employee-count range. */
const EMPLOYEE_RANGE_CODES = [1, 11, 51, 201, 501, 1001, 5001, 10001]

export function freshsalesAccountBody(params: FreshsalesAccountFields): Record<string, unknown> {
  const numberOfEmployees = freshsalesNumber(params.numberOfEmployees, 'numberOfEmployees')
  if (numberOfEmployees !== undefined && !EMPLOYEE_RANGE_CODES.includes(numberOfEmployees)) {
    throw new Error(`numberOfEmployees must be one of: ${EMPLOYEE_RANGE_CODES.join(', ')}`)
  }
  return freshworksBody({
    name: params.name,
    website: params.website,
    phone: params.phone,
    address: params.address,
    city: params.city,
    state: params.state,
    zipcode: params.zipcode,
    country: params.country,
    industry_type_id: freshsalesNumber(params.industryTypeId, 'industryTypeId'),
    business_type_id: freshsalesNumber(params.businessTypeId, 'businessTypeId'),
    number_of_employees: numberOfEmployees,
    annual_revenue: freshsalesNumber(params.annualRevenue, 'annualRevenue'),
    owner_id: freshsalesNumber(params.ownerId, 'ownerId'),
    territory_id: freshsalesNumber(params.territoryId, 'territoryId'),
    parent_sales_account_id: freshsalesNumber(params.parentSalesAccountId, 'parentSalesAccountId'),
    facebook: params.facebook,
    twitter: params.twitter,
    linkedin: params.linkedin,
    custom_field: freshworksObject(params.customField, 'customField'),
  })
}

/** Fields of deals that Create, Update and Upsert share, as Update takes them. */
export const FRESHSALES_DEAL_PARAMS = {
  name: text('Deal name'),
  amount: number('Deal value'),
  salesAccountId: number('ID of the account the deal belongs to'),
  salesAccountName: text(
    'Name of a new account to create with the deal, when salesAccountId is not given'
  ),
  currencyId: number('Currency ID'),
  dealPipelineId: number('Deal pipeline ID'),
  dealStageId: number('Deal stage ID'),
  dealReasonId: number('ID of the reason the deal was lost; only for a deal in a Lost stage'),
  dealTypeId: number('Deal type ID'),
  dealProductId: number('Deal product ID'),
  dealPaymentStatusId: number('Deal payment status ID'),
  ownerId: number('ID of the user who owns the deal'),
  territoryId: number('Territory ID'),
  leadSourceId: number('Lead source ID'),
  campaignId: number('Campaign ID'),
  probability: number('Chance of winning the deal, from 0 to 100'),
  expectedClose: text('Date the deal is expected to close, such as 2026-03-31'),
  closedDate: text('Date the deal closed, such as 2026-03-31'),
  contactIds: text('IDs of contacts to link to the deal, comma-separated'),
  customField: CUSTOM_FIELD_PARAM,
} as const satisfies ParamMap

export function freshsalesDealBody(params: FreshsalesDealFields): Record<string, unknown> {
  const salesAccountId = freshsalesNumber(params.salesAccountId, 'salesAccountId')
  const salesAccountName = params.salesAccountName?.trim()
  return freshworksBody({
    name: params.name,
    amount: freshsalesNumber(params.amount, 'amount'),
    sales_account_id: salesAccountId,
    sales_account:
      salesAccountId === undefined && salesAccountName ? { name: salesAccountName } : undefined,
    currency_id: freshsalesNumber(params.currencyId, 'currencyId'),
    deal_pipeline_id: freshsalesNumber(params.dealPipelineId, 'dealPipelineId'),
    deal_stage_id: freshsalesNumber(params.dealStageId, 'dealStageId'),
    deal_reason_id: freshsalesNumber(params.dealReasonId, 'dealReasonId'),
    deal_type_id: freshsalesNumber(params.dealTypeId, 'dealTypeId'),
    deal_product_id: freshsalesNumber(params.dealProductId, 'dealProductId'),
    deal_payment_status_id: freshsalesNumber(params.dealPaymentStatusId, 'dealPaymentStatusId'),
    owner_id: freshsalesNumber(params.ownerId, 'ownerId'),
    territory_id: freshsalesNumber(params.territoryId, 'territoryId'),
    lead_source_id: freshsalesNumber(params.leadSourceId, 'leadSourceId'),
    campaign_id: freshsalesNumber(params.campaignId, 'campaignId'),
    probability: freshsalesNumber(params.probability, 'probability'),
    expected_close: params.expectedClose,
    closed_date: params.closedDate,
    contacts_added_list: freshsalesIds(params.contactIds, 'contactIds'),
    custom_field: freshworksObject(params.customField, 'customField'),
  })
}

const TARGETABLE_PARAMS = {
  targetableType: text('Type of record it belongs to: Contact, SalesAccount or Deal'),
  targetableId: number('ID of the contact, account or deal it belongs to'),
} as const satisfies ParamMap

function targetable(params: { targetableType?: string; targetableId?: number | string }) {
  return {
    targetable_type: freshsalesTargetableType(params.targetableType),
    targetable_id: freshsalesNumber(params.targetableId, 'targetableId'),
  }
}

/** Fields of notes that Create and Update share, as Update takes them. */
export const FRESHSALES_NOTE_PARAMS = {
  description: text('Note text'),
  ...TARGETABLE_PARAMS,
} as const satisfies ParamMap

export function freshsalesNoteBody(params: {
  description?: string
  targetableType?: string
  targetableId?: number | string
}): Record<string, unknown> {
  return freshworksBody({ description: params.description, ...targetable(params) })
}

/** Fields of tasks that Create and Update share, as Update takes them. */
export const FRESHSALES_TASK_PARAMS = {
  title: text('Task title'),
  description: text('Task description'),
  dueDate: text('When the task is due, such as 2026-03-31T15:00:00Z'),
  ownerId: number('ID of the user the task is assigned to'),
  ...TARGETABLE_PARAMS,
  status: number('0 open or 1 completed'),
  outcomeId: number('Outcome ID'),
  taskTypeId: number('Task type ID'),
  collaboratorIds: text('IDs of users to add as collaborators, comma-separated'),
} as const satisfies ParamMap

export function freshsalesTaskBody(params: FreshsalesTaskFields): Record<string, unknown> {
  const status = freshsalesNumber(params.status, 'status')
  if (status !== undefined && status !== 0 && status !== 1) {
    throw new Error('status must be 0 (open) or 1 (completed)')
  }
  return freshworksBody({
    title: params.title,
    description: params.description,
    due_date: params.dueDate,
    owner_id: freshsalesNumber(params.ownerId, 'ownerId'),
    ...targetable(params),
    status,
    outcome_id: freshsalesNumber(params.outcomeId, 'outcomeId'),
    task_type_id: freshsalesNumber(params.taskTypeId, 'taskTypeId'),
    task_users_attributes: freshsalesIds(params.collaboratorIds, 'collaboratorIds')?.map(
      (userId) => ({ user_id: userId })
    ),
  })
}

/** Fields of appointments that Create and Update share, as Update takes them. */
export const FRESHSALES_APPOINTMENT_PARAMS = {
  title: text('Appointment title'),
  description: text('Appointment description'),
  fromDate: text('Start time, such as 2026-03-31T15:00:00Z, or a date for an all-day appointment'),
  endDate: text('End time, such as 2026-03-31T16:00:00Z, or a date for an all-day appointment'),
  timeZone: text('Time zone, such as Chennai or Arizona'),
  location: text('Location'),
  isAllday: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the appointment lasts all day; give dates instead of times',
  },
  ...TARGETABLE_PARAMS,
  outcomeId: number('Outcome ID'),
  attendeeUserIds: text('IDs of users attending, comma-separated'),
  attendeeContactIds: text('IDs of contacts attending, comma-separated'),
} as const satisfies ParamMap

export function freshsalesAppointmentBody(
  params: FreshsalesAppointmentFields
): Record<string, unknown> {
  const attendees = [
    ...(freshsalesIds(params.attendeeUserIds, 'attendeeUserIds') ?? []).map((id) => ({
      attendee_type: 'FdMultitenant::User',
      attendee_id: id,
    })),
    ...(freshsalesIds(params.attendeeContactIds, 'attendeeContactIds') ?? []).map((id) => ({
      attendee_type: 'Contact',
      attendee_id: id,
    })),
  ]
  return freshworksBody({
    title: params.title,
    description: params.description,
    from_date: params.fromDate,
    end_date: params.endDate,
    time_zone: params.timeZone,
    location: params.location,
    is_allday: toBooleanFromInput(params.isAllday),
    ...targetable(params),
    outcome_id: freshsalesNumber(params.outcomeId, 'outcomeId'),
    appointment_attendees_attributes: attendees.length > 0 ? attendees : undefined,
  })
}

/** Fields of sales activities that Create and Update share, as Update takes them. */
export const FRESHSALES_SALES_ACTIVITY_PARAMS = {
  title: text('Sales activity title'),
  salesActivityTypeId: number('Sales activity type ID'),
  salesActivityOutcomeId: number('Outcome ID'),
  startDate: text('Start time, such as 2026-03-31T15:00:00Z'),
  endDate: text('End time, such as 2026-03-31T15:30:00Z'),
  ownerId: number('ID of the user who owns the activity'),
  ...TARGETABLE_PARAMS,
  notes: text('Notes about the activity'),
  location: text('Location'),
  customField: CUSTOM_FIELD_PARAM,
} as const satisfies ParamMap

export function freshsalesSalesActivityBody(
  params: FreshsalesSalesActivityFields
): Record<string, unknown> {
  return freshworksBody({
    title: params.title,
    sales_activity_type_id: freshsalesNumber(params.salesActivityTypeId, 'salesActivityTypeId'),
    sales_activity_outcome_id: freshsalesNumber(
      params.salesActivityOutcomeId,
      'salesActivityOutcomeId'
    ),
    start_date: params.startDate,
    end_date: params.endDate,
    owner_id: freshsalesNumber(params.ownerId, 'ownerId'),
    ...targetable(params),
    notes: params.notes,
    location: params.location,
    custom_field: freshworksObject(params.customField, 'customField'),
  })
}

/** Fields that pick the record an upsert matches on. */
export const FRESHSALES_UPSERT_PARAMS = {
  uniqueField: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description:
      'Field to match on: id or a unique field, such as emails or external_id for contacts',
  },
  uniqueValue: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Value of that field on the record to update',
  },
} as const satisfies ParamMap

export function freshsalesUniqueIdentifier(params: {
  uniqueField: string
  uniqueValue: string | number
}): Record<string, string> {
  const name = String(params.uniqueField ?? '').trim()
  const value = String(params.uniqueValue ?? '').trim()
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    throw new Error('uniqueField must be a field name, such as emails or external_id')
  }
  // Freshsales no longer matches on the deprecated email attribute.
  if (name === 'email') throw new Error('Use emails, not email, as uniqueField')
  if (!value) throw new Error('uniqueValue is required')
  return { [name]: value }
}
