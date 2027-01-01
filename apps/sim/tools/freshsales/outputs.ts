import type { OutputProperty } from '@/tools/types'

/**
 * A record field. Freshsales returns blank fields as null, and its list and create responses carry
 * fewer fields than a full record, so every field but the ID may be missing or null.
 */
function field(type: 'string' | 'number' | 'boolean' | 'json' | 'array', description: string) {
  return { type, description, optional: true, nullable: true } as const
}

const ID_LIST = { type: 'number' } as const

export const FRESHSALES_CONTACT_PROPERTIES = {
  id: { type: 'number', description: 'Contact ID' },
  firstName: field('string', 'First name'),
  lastName: field('string', 'Last name'),
  displayName: field('string', 'Full name as Freshsales shows it'),
  email: field('string', 'Primary email address'),
  emails: field('json', 'Email addresses (id, value, is_primary, label)'),
  jobTitle: field('string', 'Job title'),
  workNumber: field('string', 'Work phone number'),
  mobileNumber: field('string', 'Mobile phone number'),
  externalId: field('string', 'External ID'),
  address: field('string', 'Street address'),
  city: field('string', 'City'),
  state: field('string', 'State'),
  zipcode: field('string', 'Zip code'),
  country: field('string', 'Country'),
  timeZone: field('string', 'Time zone'),
  ownerId: field('number', 'ID of the user who owns the contact'),
  territoryId: field('number', 'Territory ID'),
  leadSourceId: field('number', 'Lead source ID'),
  campaignId: field('number', 'Campaign ID'),
  contactStatusId: field('number', 'Contact status ID'),
  lifecycleStageId: field('number', 'Lifecycle stage ID'),
  leadScore: field('number', 'Lead score'),
  medium: field('string', 'Medium that brought the contact to your site'),
  keyword: field('string', 'Keyword the contact used to reach your site'),
  facebook: field('string', 'Facebook username'),
  twitter: field('string', 'Twitter username'),
  linkedin: field('string', 'LinkedIn account'),
  avatar: field('string', 'Avatar image URL'),
  openDealsAmount: field('string', 'Value of open deals, as decimal text'),
  lastContacted: field('string', 'When the contact was last contacted'),
  lastContactedMode: field('string', 'How the contact was last contacted, such as email_outgoing'),
  lastSeen: field('string', 'When the contact was last seen on your site'),
  salesAccounts: field('json', 'Accounts the contact belongs to (id, name, is_primary)'),
  customField: field('json', 'Custom field values by internal name, such as cf_is_active'),
  createdAt: field('string', 'When the contact was created'),
  updatedAt: field('string', 'When the contact was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_ACCOUNT_PROPERTIES = {
  id: { type: 'number', description: 'Account ID' },
  name: field('string', 'Account name'),
  address: field('string', 'Street address'),
  city: field('string', 'City'),
  state: field('string', 'State'),
  zipcode: field('string', 'Zip code'),
  country: field('string', 'Country'),
  industryTypeId: field('number', 'Industry type ID'),
  businessTypeId: field('number', 'Business type ID'),
  numberOfEmployees: field('number', 'Employee range code, such as 11 for 11-50'),
  annualRevenue: field('string', 'Annual revenue'),
  website: field('string', 'Website'),
  phone: field('string', 'Phone number'),
  ownerId: field('number', 'ID of the user who owns the account'),
  territoryId: field('number', 'Territory ID'),
  parentSalesAccountId: field('number', 'ID of the parent account'),
  facebook: field('string', 'Facebook username'),
  twitter: field('string', 'Twitter username'),
  linkedin: field('string', 'LinkedIn account'),
  avatar: field('string', 'Avatar image URL'),
  openDealsAmount: field('string', 'Value of open deals, as decimal text'),
  openDealsCount: field('number', 'Number of open deals'),
  lastContacted: field('string', 'When the account was last contacted'),
  lastContactedMode: field('string', 'How the account was last contacted, such as email_outgoing'),
  customField: field('json', 'Custom field values by internal name, such as cf_domain_name'),
  createdAt: field('string', 'When the account was created'),
  updatedAt: field('string', 'When the account was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_DEAL_PROPERTIES = {
  id: { type: 'number', description: 'Deal ID' },
  name: field('string', 'Deal name'),
  amount: field('string', 'Deal value, as decimal text'),
  baseCurrencyAmount: field('string', 'Deal value in the base currency, as decimal text'),
  currencyId: field('number', 'Currency ID'),
  salesAccountId: field('number', 'ID of the account the deal belongs to'),
  dealPipelineId: field('number', 'Deal pipeline ID'),
  dealStageId: field('number', 'Deal stage ID'),
  dealReasonId: field('number', 'ID of the reason the deal was lost'),
  dealTypeId: field('number', 'Deal type ID'),
  dealProductId: field('number', 'Deal product ID'),
  dealPaymentStatusId: field('number', 'Deal payment status ID'),
  ownerId: field('number', 'ID of the user who owns the deal'),
  territoryId: field('number', 'Territory ID'),
  leadSourceId: field('number', 'Lead source ID'),
  campaignId: field('number', 'Campaign ID'),
  probability: field('number', 'Chance of winning the deal, from 0 to 100'),
  expectedClose: field('string', 'Date the deal is expected to close'),
  closedDate: field('string', 'Date the deal closed'),
  stageUpdatedTime: field('string', 'When the deal last changed stage'),
  age: field('number', 'Age of the deal'),
  createrId: field('number', 'ID of the user who created the deal'),
  customField: field('json', 'Custom field values by internal name'),
  createdAt: field('string', 'When the deal was created'),
  updatedAt: field('string', 'When the deal was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_NOTE_PROPERTIES = {
  id: { type: 'number', description: 'Note ID' },
  description: field('string', 'Note text'),
  createdAt: field('string', 'When the note was created'),
  updatedAt: field('string', 'When the note was last updated'),
} as const satisfies Record<string, OutputProperty>

const TARGETABLE_OUTPUT = field('json', 'Record the item belongs to (type, id)')

export const FRESHSALES_TASK_PROPERTIES = {
  id: { type: 'number', description: 'Task ID' },
  title: field('string', 'Title'),
  description: field('string', 'Description'),
  status: field('number', '0 open, 1 completed'),
  dueDate: field('string', 'When the task is due'),
  ownerId: field('number', 'ID of the user the task is assigned to'),
  createrId: field('number', 'ID of the user who created the task'),
  targetableId: field('number', 'ID of the contact, account or deal'),
  targetableType: field('string', 'Contact, SalesAccount or Deal'),
  targetable: TARGETABLE_OUTPUT,
  outcomeId: field('number', 'Outcome ID'),
  taskTypeId: field('number', 'Task type ID'),
  userIds: { ...field('array', 'IDs of the collaborators'), items: ID_LIST },
  createdAt: field('string', 'When the task was created'),
  updatedAt: field('string', 'When the task was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_APPOINTMENT_PROPERTIES = {
  id: { type: 'number', description: 'Appointment ID' },
  title: field('string', 'Title'),
  description: field('string', 'Description'),
  fromDate: field('string', 'Start time, or start date of an all-day appointment'),
  endDate: field('string', 'End time, or end date of an all-day appointment'),
  timeZone: field('string', 'Time zone'),
  location: field('string', 'Location'),
  isAllday: field('boolean', 'Whether the appointment lasts all day'),
  createrId: field('number', 'ID of the user who created the appointment'),
  targetableId: field('number', 'ID of the contact, account or deal'),
  targetableType: field('string', 'Contact, SalesAccount or Deal'),
  targetable: TARGETABLE_OUTPUT,
  outcomeId: field('number', 'Outcome ID'),
  latitude: field('string', 'Latitude of the check-in'),
  longitude: field('string', 'Longitude of the check-in'),
  checkedinAt: field('string', 'When someone checked in'),
  appointmentAttendeeIds: {
    ...field('array', 'IDs of the attendee entries'),
    items: ID_LIST,
  },
  createdAt: field('string', 'When the appointment was created'),
  updatedAt: field('string', 'When the appointment was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_SALES_ACTIVITY_PROPERTIES = {
  id: { type: 'number', description: 'Sales activity ID' },
  title: field('string', 'Title'),
  salesActivityTypeId: field('number', 'Sales activity type ID'),
  salesActivityOutcomeId: field('number', 'Outcome ID'),
  startDate: field('string', 'Start time'),
  endDate: field('string', 'End time'),
  notes: field('string', 'Notes'),
  ownerId: field('number', 'ID of the user who owns the activity'),
  createrId: field('number', 'ID of the user who created the activity'),
  updaterId: field('number', 'ID of the user who last updated the activity'),
  targetableId: field('number', 'ID of the contact, account or deal'),
  targetableType: field('string', 'Contact, SalesAccount or Deal'),
  conversationTime: field('string', 'When the conversation happened'),
  location: field('string', 'Location'),
  latitude: field('string', 'Latitude of the check-in'),
  longitude: field('string', 'Longitude of the check-in'),
  checkedinAt: field('string', 'When someone checked in'),
  customField: field('json', 'Custom field values by internal name'),
  createdAt: field('string', 'When the activity was created'),
  updatedAt: field('string', 'When the activity was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_VIEW_PROPERTIES = {
  id: { type: 'number', description: 'View ID, for the List tools' },
  name: field('string', 'View name'),
  modelClassName: field('string', 'Contact, SalesAccount or Deal'),
  userId: field('number', 'ID of the user who made the view, or -1 for a built-in view'),
  isDefault: field('boolean', 'Whether it is a built-in view'),
  isPublic: field('boolean', 'Whether everyone can see the view'),
  updatedAt: field('string', 'When the view was last updated'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_FIELD_PROPERTIES = {
  id: { type: 'number', description: 'Field ID' },
  label: field('string', 'Label shown in Freshsales'),
  name: field('string', 'Internal name to use in requests, such as cf_region'),
  type: field('string', 'Field type, such as text or dropdown'),
  default: field('boolean', 'Whether it is a built-in field'),
  actionable: field('boolean', 'Whether the field can be changed'),
  position: field('number', 'Position in the form'),
  required: field('boolean', 'Whether the field is required'),
  baseModel: field('string', 'Record type the field belongs to'),
  choices: {
    ...field('array', 'Choices of a dropdown field'),
    items: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'Choice ID' },
        value: { type: 'string', description: 'Choice label' },
        position: { type: 'number', description: 'Position', optional: true },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_ACTIVITY_PROPERTIES = {
  compositeId: field('string', 'Activity ID'),
  actionType: field('string', 'What happened, such as STAGE_CHANGE or APPOINTMENT_CREATED'),
  actionData: field('json', 'Details of the action; fields depend on actionType'),
  userActivity: field('boolean', 'Whether a user did it'),
  userId: field('number', 'ID of the user who did it'),
  targetableType: field('string', 'Type of the record it happened to'),
  targetableId: field('number', 'ID of the record it happened to'),
  targetableName: field('string', 'Name of the record it happened to'),
  actionableType: field('string', 'Type of the item it is about, such as Appointment'),
  actionableId: field('number', 'ID of the item it is about'),
  createdAt: field('string', 'When it happened'),
} as const satisfies Record<string, OutputProperty>

export const FRESHSALES_SEARCH_RESULT_PROPERTIES = {
  id: { type: 'string', description: 'Record ID' },
  type: { type: 'string', description: 'contact, sales_account, deal, user or a custom module' },
  name: field('string', 'Name'),
  email: field('string', 'Email address, for contacts and users'),
  avatar: field('string', 'Avatar image URL'),
} as const satisfies Record<string, OutputProperty>
