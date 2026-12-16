import { RipplingIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta, SubBlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  defaultFor,
  isToolCall,
  mapperOperation,
  parseOptionalBooleanInput,
  withSavedCredential,
} from '@/blocks/utils'

/** Operations that support the filter query parameter */
const FILTER_OPS = [
  'list_workers',
  'list_business_partners',
  'list_supergroups',
  'list_leave_requests',
  'list_leave_balances',
  'list_leave_types',
] as const

/** Operations that support the expand query parameter */
const EXPAND_OPS = [
  'list_workers',
  'list_worker_changes',
  'list_leave_requests',
  'list_leave_balances',
  'list_business_partners',
  'list_business_partner_groups',
  'list_companies',
  'list_departments',
  'list_teams',
  'list_supergroup_members',
  'list_supergroup_inclusion_members',
  'list_supergroup_exclusion_members',
  'get_worker',
  'get_worker_change',
  'get_leave_request',
  'get_business_partner',
  'get_business_partner_group',
  'get_current_user',
  'get_department',
  'get_team',
] as const

/** Operations that support the order_by query parameter */
const ORDER_BY_OPS = [
  'list_workers',
  'list_leave_requests',
  'list_leave_balances',
  'list_leave_types',
  'list_business_partners',
  'list_business_partner_groups',
  'list_companies',
  'list_custom_fields',
  'list_custom_settings',
  'list_departments',
  'list_employment_types',
  'list_job_functions',
  'list_supergroups',
  'list_teams',
  'list_titles',
  'list_users',
  'list_work_locations',
  'list_supergroup_members',
  'list_supergroup_inclusion_members',
  'list_supergroup_exclusion_members',
] as const

/** Operations that support cursor pagination */
const CURSOR_OPS = [
  'list_workers',
  'list_worker_changes',
  'list_worker_change_fields',
  'list_leave_requests',
  'list_leave_balances',
  'list_leave_types',
  'list_business_partners',
  'list_business_partner_groups',
  'list_companies',
  'list_custom_fields',
  'list_custom_settings',
  'list_departments',
  'list_employment_types',
  'list_job_functions',
  'list_teams',
  'list_titles',
  'list_users',
  'list_work_locations',
  'query_custom_object_records',
  'list_custom_objects',
  'list_custom_object_fields',
  'list_custom_object_records',
  'list_object_categories',
  'list_supergroups',
  'list_supergroup_members',
  'list_supergroup_inclusion_members',
  'list_supergroup_exclusion_members',
] as const

/**
 * Query params each tied to the operations whose tools accept them. The fields are advanced, so the
 * serializer keeps a value saved under one operation after the user switches to another.
 */
const QUERY_PARAM_OPS = [
  ['filter', FILTER_OPS],
  ['expand', EXPAND_OPS],
  ['orderBy', ORDER_BY_OPS],
  ['cursor', CURSOR_OPS],
] as const satisfies ReadonlyArray<readonly [string, readonly string[]]>

/** Leave request create and update, which share the leave request fields */
const LEAVE_REQUEST_WRITE_OPS = ['create_leave_request', 'update_leave_request'] as const

/** Leave list operations, which take a page size */
const LEAVE_LIST_OPS = ['list_leave_requests', 'list_leave_balances', 'list_leave_types'] as const

/** Operations that require a resource ID */
const ID_OPS = [
  'get_worker',
  'get_worker_change',
  'get_leave_request',
  'update_leave_request',
  'get_user',
  'get_department',
  'update_department',
  'get_team',
  'get_employment_type',
  'get_title',
  'update_title',
  'delete_title',
  'get_job_function',
  'get_work_location',
  'update_work_location',
  'delete_work_location',
  'get_business_partner',
  'delete_business_partner',
  'get_business_partner_group',
  'delete_business_partner_group',
  'get_supergroup',
  'list_supergroup_members',
  'list_supergroup_inclusion_members',
  'list_supergroup_exclusion_members',
  'update_supergroup_inclusion_members',
  'update_supergroup_exclusion_members',
  'get_custom_object',
  'update_custom_object',
  'delete_custom_object',
  'get_custom_object_field',
  'update_custom_object_field',
  'delete_custom_object_field',
  'get_custom_object_record',
  'update_custom_object_record',
  'delete_custom_object_record',
  'get_custom_app',
  'update_custom_app',
  'delete_custom_app',
  'get_custom_page',
  'update_custom_page',
  'delete_custom_page',
  'get_custom_setting',
  'update_custom_setting',
  'delete_custom_setting',
  'get_object_category',
  'update_object_category',
  'delete_object_category',
  'get_report_run',
  'trigger_report_run',
] as const

/** Operations that accept a name field */
const NAME_OPS = [
  'create_department',
  'update_department',
  'create_title',
  'update_title',
  'create_work_location',
  'update_work_location',
  'create_business_partner_group',
  'create_custom_object',
  'update_custom_object',
  'create_custom_object_field',
  'update_custom_object_field',
  'create_custom_app',
  'update_custom_app',
  'create_custom_page',
  'update_custom_page',
  'create_object_category',
  'update_object_category',
] as const

/** Operations that require customObjectId */
const CUSTOM_OBJECT_ID_OPS = [
  'list_custom_object_fields',
  'get_custom_object_field',
  'create_custom_object_field',
  'update_custom_object_field',
  'delete_custom_object_field',
  'list_custom_object_records',
  'get_custom_object_record',
  'get_custom_object_record_by_external_id',
  'query_custom_object_records',
  'create_custom_object_record',
  'update_custom_object_record',
  'delete_custom_object_record',
  'bulk_create_custom_object_records',
  'bulk_update_custom_object_records',
  'bulk_delete_custom_object_records',
] as const

/** Operations that accept a description field */
const DESCRIPTION_OPS = [
  'create_custom_object',
  'update_custom_object',
  'create_custom_object_field',
  'update_custom_object_field',
  'create_custom_app',
  'update_custom_app',
  'create_object_category',
  'update_object_category',
] as const

/** Operations for work location address fields */
const WORK_LOCATION_WRITE_OPS = ['create_work_location', 'update_work_location'] as const

/** Operations for custom object create/update */
const CUSTOM_OBJECT_WRITE_OPS = ['create_custom_object', 'update_custom_object'] as const

/** Operations for custom object field configuration */
const CUSTOM_OBJECT_FIELD_WRITE_OPS = [
  'create_custom_object_field',
  'update_custom_object_field',
] as const

/**
 * A Yes/No custom object field setting. Create defaults to No; every other context (an update, an
 * agent tool row with no operation) leads with "No change" so an update does not resend it.
 */
const customObjectFieldFlag = (
  id: 'isUnique' | 'enableHistory',
  title: string
): SubBlockConfig => ({
  id,
  title,
  type: 'dropdown',
  options: ({ values } = { values: {} }) => [
    ...(values?.operation === 'create_custom_object_field' ? [] : [{ label: 'No change', id: '' }]),
    { label: 'No', id: 'false' },
    { label: 'Yes', id: 'true' },
  ],
  value: (p) =>
    p?.operation === 'create_custom_object_field'
      ? 'false'
      : p?.operation === 'update_custom_object_field'
        ? ''
        : undefined,
  dependsOn: ['operation'],
  mode: 'advanced',
  condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
})

/** Operations for custom setting fields */
const CUSTOM_SETTING_WRITE_OPS = ['create_custom_setting', 'update_custom_setting'] as const

/** Operations where data JSON is passed through directly (not spread) */
const DATA_PASSTHROUGH_OPS = [
  'create_custom_object_record',
  'update_custom_object_record',
  'create_draft_hires',
  'update_supergroup_inclusion_members',
  'update_supergroup_exclusion_members',
] as const

export const RipplingBlock: BlockConfig = {
  type: 'rippling',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'rippling_v2' },
  name: 'Rippling',
  description: 'Manage workers, departments, custom objects, and company data in Rippling',
  longDescription:
    'Manage workers, users, departments, teams, titles, work locations, business partners, supergroups, custom objects, custom apps, custom pages, custom settings, object categories, reports, and draft hires. Read worker change events (hires, changes, offboardings) and leave requests, balances, and types.',
  docsLink: 'https://docs.sim.ai/integrations/rippling',
  category: 'tools',
  integrationType: IntegrationType.HR,
  bgColor: '#502D3C',
  icon: RipplingIcon,
  authMode: AuthMode.ApiKey,
  canvasPresentation: {
    defaultTitle: 'Rippling',
    sentences: {
      byOperation: {
        list_workers: [
          'List workers',
          { text: ', matching', field: 'filter' },
          { text: ', sorted by', field: 'orderBy' },
        ],
        get_worker: [{ text: 'Fetch worker', field: 'id', core: true }],
        list_worker_changes: [
          'List worker changes',
          { text: ', saved since', field: 'since' },
          { text: ', of type', field: 'eventType' },
          { text: ', for worker', field: 'workerId' },
        ],
        get_worker_change: [{ text: 'Fetch worker change event', field: 'id', core: true }],
        list_worker_change_fields: ['List fields tracked by worker changes'],
        list_leave_requests: [
          'List leave requests',
          { text: ', matching', field: 'filter' },
          { text: ', sorted by', field: 'orderBy' },
        ],
        get_leave_request: [{ text: 'Fetch leave request', field: 'id', core: true }],
        create_leave_request: [
          { text: 'Request leave for worker', field: 'workerId', core: true },
          { text: ' from', field: 'leaveStartDate', core: true },
          { text: ' to', field: 'leaveEndDate', core: true },
        ],
        update_leave_request: [
          { text: 'Update leave request', field: 'id', core: true },
          { text: ', setting status to', field: 'leaveStatus' },
        ],
        list_leave_balances: ['List leave balances', { text: ', matching', field: 'filter' }],
        list_leave_types: ['List leave types', { text: ', matching', field: 'filter' }],
        list_users: ['List users', { text: ', sorted by', field: 'orderBy' }],
        get_user: [{ text: 'Fetch user', field: 'id', core: true }],
        list_companies: ['List companies', { text: ', sorted by', field: 'orderBy' }],
        get_current_user: ['Read SSO details for the current user'],
        list_entitlements: ['List entitlements'],
        list_departments: ['List departments', { text: ', sorted by', field: 'orderBy' }],
        get_department: [{ text: 'Fetch department', field: 'id', core: true }],
        create_department: [
          { text: 'Create department', field: 'name', core: true },
          { text: ', under parent', field: 'parentId' },
        ],
        update_department: [
          { text: 'Update department', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', under parent', field: 'parentId' },
        ],
        list_teams: ['List teams', { text: ', sorted by', field: 'orderBy' }],
        get_team: [{ text: 'Fetch team', field: 'id', core: true }],
        list_employment_types: ['List employment types', { text: ', sorted by', field: 'orderBy' }],
        get_employment_type: [{ text: 'Fetch employment type', field: 'id', core: true }],
        list_titles: ['List job titles', { text: ', sorted by', field: 'orderBy' }],
        get_title: [{ text: 'Fetch job title', field: 'id', core: true }],
        create_title: [{ text: 'Create job title', field: 'name', core: true }],
        update_title: [
          { text: 'Update job title', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
        ],
        delete_title: [{ text: 'Delete job title', field: 'id', core: true }],
        list_custom_fields: ['List custom fields', { text: ', sorted by', field: 'orderBy' }],
        list_job_functions: ['List job functions', { text: ', sorted by', field: 'orderBy' }],
        get_job_function: [{ text: 'Fetch job function', field: 'id', core: true }],
        list_work_locations: ['List work locations', { text: ', sorted by', field: 'orderBy' }],
        get_work_location: [{ text: 'Fetch work location', field: 'id', core: true }],
        create_work_location: [
          { text: 'Create work location', field: 'name', core: true },
          { text: 'at', field: 'streetAddress' },
          { text: 'in', field: 'locality' },
        ],
        update_work_location: [
          { text: 'Update work location', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', at', field: 'streetAddress' },
        ],
        delete_work_location: [{ text: 'Delete work location', field: 'id', core: true }],
        list_business_partners: [
          'List business partners',
          { text: ', matching', field: 'filter' },
          { text: ', sorted by', field: 'orderBy' },
        ],
        get_business_partner: [{ text: 'Fetch business partner', field: 'id', core: true }],
        create_business_partner: [
          { text: 'Make worker', field: 'workerId', core: true },
          { text: 'a business partner in group', field: 'businessPartnerGroupId' },
        ],
        delete_business_partner: [{ text: 'Delete business partner', field: 'id', core: true }],
        list_business_partner_groups: [
          'List business partner groups',
          { text: ', sorted by', field: 'orderBy' },
        ],
        get_business_partner_group: [
          { text: 'Fetch business partner group', field: 'id', core: true },
        ],
        create_business_partner_group: [
          { text: 'Create business partner group', field: 'name', core: true },
          { text: ', for domain', field: 'domain' },
        ],
        delete_business_partner_group: [
          { text: 'Delete business partner group', field: 'id', core: true },
        ],
        list_supergroups: [
          'List supergroups',
          { text: ', matching', field: 'filter' },
          { text: ', sorted by', field: 'orderBy' },
        ],
        get_supergroup: [{ text: 'Fetch supergroup', field: 'id', core: true }],
        list_supergroup_members: [{ text: 'List members of supergroup', field: 'id', core: true }],
        list_supergroup_inclusion_members: [
          { text: 'List inclusion members of supergroup', field: 'id', core: true },
        ],
        list_supergroup_exclusion_members: [
          { text: 'List exclusion members of supergroup', field: 'id', core: true },
        ],
        update_supergroup_inclusion_members: [
          { text: 'Update inclusion members of supergroup', field: 'id', core: true },
          { text: ', with', field: 'data' },
        ],
        update_supergroup_exclusion_members: [
          { text: 'Update exclusion members of supergroup', field: 'id', core: true },
          { text: ', with', field: 'data' },
        ],
        list_custom_objects: ['List custom objects'],
        get_custom_object: [{ text: 'Fetch custom object', field: 'id', core: true }],
        create_custom_object: [
          { text: 'Create custom object', field: 'name', core: true },
          { text: ', in category', field: 'category' },
        ],
        update_custom_object: [
          { text: 'Update custom object', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
          { text: ', in category', field: 'category' },
        ],
        delete_custom_object: [{ text: 'Delete custom object', field: 'id', core: true }],
        list_custom_object_fields: [
          { text: 'List fields of custom object', field: 'customObjectId', core: true },
        ],
        get_custom_object_field: [
          { text: 'Fetch field', field: 'id', core: true },
          { text: 'of custom object', field: 'customObjectId' },
        ],
        create_custom_object_field: [
          { text: 'Create field', field: 'name', core: true },
          { text: 'on custom object', field: 'customObjectId' },
        ],
        update_custom_object_field: [
          { text: 'Update field', field: 'id', core: true },
          { text: 'on custom object', field: 'customObjectId' },
          { text: ', renaming to', field: 'name' },
        ],
        delete_custom_object_field: [
          { text: 'Delete field', field: 'id', core: true },
          { text: 'from custom object', field: 'customObjectId' },
        ],
        list_custom_object_records: [
          { text: 'List records of custom object', field: 'customObjectId', core: true },
        ],
        get_custom_object_record: [
          { text: 'Fetch record', field: 'id', core: true },
          { text: 'from custom object', field: 'customObjectId' },
        ],
        get_custom_object_record_by_external_id: [
          { text: 'Fetch the record with external ID', field: 'externalId', core: true },
          { text: 'from custom object', field: 'customObjectId' },
        ],
        query_custom_object_records: [
          { text: 'Query records of custom object', field: 'customObjectId', core: true },
          { text: ', where', field: 'query' },
          { text: ', up to', field: 'limit', after: 'records' },
        ],
        create_custom_object_record: [
          { text: 'Create a record in custom object', field: 'customObjectId', core: true },
          { text: ', with', field: 'data' },
        ],
        update_custom_object_record: [
          { text: 'Update record', field: 'id', core: true },
          { text: 'in custom object', field: 'customObjectId' },
          { text: ', setting', field: 'data' },
        ],
        delete_custom_object_record: [
          { text: 'Delete record', field: 'id', core: true },
          { text: 'from custom object', field: 'customObjectId' },
        ],
        bulk_create_custom_object_records: [
          { text: 'Bulk create', field: 'records', core: true },
          { text: 'in custom object', field: 'customObjectId', core: true },
        ],
        bulk_update_custom_object_records: [
          { text: 'Bulk update', field: 'records', core: true },
          { text: 'in custom object', field: 'customObjectId', core: true },
        ],
        bulk_delete_custom_object_records: [
          { text: 'Bulk delete', field: 'records', core: true },
          { text: 'from custom object', field: 'customObjectId', core: true },
        ],
        list_custom_apps: ['List custom apps'],
        get_custom_app: [{ text: 'Fetch custom app', field: 'id', core: true }],
        create_custom_app: [
          { text: 'Create custom app', field: 'name', core: true },
          { text: ', with API name', field: 'apiName' },
        ],
        update_custom_app: [
          { text: 'Update custom app', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
        ],
        delete_custom_app: [{ text: 'Delete custom app', field: 'id', core: true }],
        list_custom_pages: ['List custom pages'],
        get_custom_page: [{ text: 'Fetch custom page', field: 'id', core: true }],
        create_custom_page: [{ text: 'Create custom page', field: 'name', core: true }],
        update_custom_page: [
          { text: 'Update custom page', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
        ],
        delete_custom_page: [{ text: 'Delete custom page', field: 'id', core: true }],
        list_custom_settings: ['List custom settings', { text: ', sorted by', field: 'orderBy' }],
        get_custom_setting: [{ text: 'Fetch custom setting', field: 'id', core: true }],
        create_custom_setting: [
          { text: 'Create custom setting', field: 'displayName', core: true },
          { text: ', of type', field: 'settingDataType' },
        ],
        update_custom_setting: [
          { text: 'Update custom setting', field: 'id', core: true },
          { text: ', renaming to', field: 'displayName' },
        ],
        delete_custom_setting: [{ text: 'Delete custom setting', field: 'id', core: true }],
        list_object_categories: ['List object categories'],
        get_object_category: [{ text: 'Fetch object category', field: 'id', core: true }],
        create_object_category: [
          { text: 'Create object category', field: 'name', core: true },
          { text: ', described as', field: 'description' },
        ],
        update_object_category: [
          { text: 'Update object category', field: 'id', core: true },
          { text: ', renaming to', field: 'name' },
        ],
        delete_object_category: [{ text: 'Delete object category', field: 'id', core: true }],
        get_report_run: [{ text: 'Fetch report run', field: 'id', core: true }],
        trigger_report_run: [
          { text: 'Run report', field: 'id', core: true },
          { text: ', output as', field: 'outputType' },
        ],
        create_draft_hires: [{ text: 'Create draft hires from', field: 'data', core: true }],
      },
    },
  },

  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Workers', id: 'list_workers' },
        { label: 'Get Worker', id: 'get_worker' },
        { label: 'List Worker Changes', id: 'list_worker_changes' },
        { label: 'Get Worker Change', id: 'get_worker_change' },
        { label: 'List Worker Change Fields', id: 'list_worker_change_fields' },
        { label: 'List Leave Requests', id: 'list_leave_requests' },
        { label: 'Get Leave Request', id: 'get_leave_request' },
        { label: 'Create Leave Request', id: 'create_leave_request' },
        { label: 'Update Leave Request', id: 'update_leave_request' },
        { label: 'List Leave Balances', id: 'list_leave_balances' },
        { label: 'List Leave Types', id: 'list_leave_types' },
        { label: 'List Users', id: 'list_users' },
        { label: 'Get User', id: 'get_user' },
        { label: 'List Companies', id: 'list_companies' },
        { label: 'Get Current User', id: 'get_current_user' },
        { label: 'List Entitlements', id: 'list_entitlements' },
        { label: 'List Departments', id: 'list_departments' },
        { label: 'Get Department', id: 'get_department' },
        { label: 'Create Department', id: 'create_department' },
        { label: 'Update Department', id: 'update_department' },
        { label: 'List Teams', id: 'list_teams' },
        { label: 'Get Team', id: 'get_team' },
        { label: 'List Employment Types', id: 'list_employment_types' },
        { label: 'Get Employment Type', id: 'get_employment_type' },
        { label: 'List Titles', id: 'list_titles' },
        { label: 'Get Title', id: 'get_title' },
        { label: 'Create Title', id: 'create_title' },
        { label: 'Update Title', id: 'update_title' },
        { label: 'Delete Title', id: 'delete_title' },
        { label: 'List Custom Fields', id: 'list_custom_fields' },
        { label: 'List Job Functions', id: 'list_job_functions' },
        { label: 'Get Job Function', id: 'get_job_function' },
        { label: 'List Work Locations', id: 'list_work_locations' },
        { label: 'Get Work Location', id: 'get_work_location' },
        { label: 'Create Work Location', id: 'create_work_location' },
        { label: 'Update Work Location', id: 'update_work_location' },
        { label: 'Delete Work Location', id: 'delete_work_location' },
        { label: 'List Business Partners', id: 'list_business_partners' },
        { label: 'Get Business Partner', id: 'get_business_partner' },
        { label: 'Create Business Partner', id: 'create_business_partner' },
        { label: 'Delete Business Partner', id: 'delete_business_partner' },
        { label: 'List Business Partner Groups', id: 'list_business_partner_groups' },
        { label: 'Get Business Partner Group', id: 'get_business_partner_group' },
        { label: 'Create Business Partner Group', id: 'create_business_partner_group' },
        { label: 'Delete Business Partner Group', id: 'delete_business_partner_group' },
        { label: 'List Supergroups', id: 'list_supergroups' },
        { label: 'Get Supergroup', id: 'get_supergroup' },
        { label: 'List Supergroup Members', id: 'list_supergroup_members' },
        { label: 'List Supergroup Inclusion Members', id: 'list_supergroup_inclusion_members' },
        { label: 'List Supergroup Exclusion Members', id: 'list_supergroup_exclusion_members' },
        {
          label: 'Update Supergroup Inclusion Members',
          id: 'update_supergroup_inclusion_members',
        },
        {
          label: 'Update Supergroup Exclusion Members',
          id: 'update_supergroup_exclusion_members',
        },
        { label: 'List Custom Objects', id: 'list_custom_objects' },
        { label: 'Get Custom Object', id: 'get_custom_object' },
        { label: 'Create Custom Object', id: 'create_custom_object' },
        { label: 'Update Custom Object', id: 'update_custom_object' },
        { label: 'Delete Custom Object', id: 'delete_custom_object' },
        { label: 'List Custom Object Fields', id: 'list_custom_object_fields' },
        { label: 'Get Custom Object Field', id: 'get_custom_object_field' },
        { label: 'Create Custom Object Field', id: 'create_custom_object_field' },
        { label: 'Update Custom Object Field', id: 'update_custom_object_field' },
        { label: 'Delete Custom Object Field', id: 'delete_custom_object_field' },
        { label: 'List Custom Object Records', id: 'list_custom_object_records' },
        { label: 'Get Custom Object Record', id: 'get_custom_object_record' },
        {
          label: 'Get Custom Object Record by External ID',
          id: 'get_custom_object_record_by_external_id',
        },
        { label: 'Query Custom Object Records', id: 'query_custom_object_records' },
        { label: 'Create Custom Object Record', id: 'create_custom_object_record' },
        { label: 'Update Custom Object Record', id: 'update_custom_object_record' },
        { label: 'Delete Custom Object Record', id: 'delete_custom_object_record' },
        {
          label: 'Bulk Create Custom Object Records',
          id: 'bulk_create_custom_object_records',
        },
        {
          label: 'Bulk Update Custom Object Records',
          id: 'bulk_update_custom_object_records',
        },
        {
          label: 'Bulk Delete Custom Object Records',
          id: 'bulk_delete_custom_object_records',
        },
        { label: 'List Custom Apps', id: 'list_custom_apps' },
        { label: 'Get Custom App', id: 'get_custom_app' },
        { label: 'Create Custom App', id: 'create_custom_app' },
        { label: 'Update Custom App', id: 'update_custom_app' },
        { label: 'Delete Custom App', id: 'delete_custom_app' },
        { label: 'List Custom Pages', id: 'list_custom_pages' },
        { label: 'Get Custom Page', id: 'get_custom_page' },
        { label: 'Create Custom Page', id: 'create_custom_page' },
        { label: 'Update Custom Page', id: 'update_custom_page' },
        { label: 'Delete Custom Page', id: 'delete_custom_page' },
        { label: 'List Custom Settings', id: 'list_custom_settings' },
        { label: 'Get Custom Setting', id: 'get_custom_setting' },
        { label: 'Create Custom Setting', id: 'create_custom_setting' },
        { label: 'Update Custom Setting', id: 'update_custom_setting' },
        { label: 'Delete Custom Setting', id: 'delete_custom_setting' },
        { label: 'List Object Categories', id: 'list_object_categories' },
        { label: 'Get Object Category', id: 'get_object_category' },
        { label: 'Create Object Category', id: 'create_object_category' },
        { label: 'Update Object Category', id: 'update_object_category' },
        { label: 'Delete Object Category', id: 'delete_object_category' },
        { label: 'Get Report Run', id: 'get_report_run' },
        { label: 'Trigger Report Run', id: 'trigger_report_run' },
        { label: 'Create Draft Hires', id: 'create_draft_hires' },
      ],
      value: () => 'list_workers',
    },
    {
      id: 'id',
      title: 'Resource ID',
      type: 'short-input',
      placeholder: 'Enter the resource ID',
      condition: { field: 'operation', value: [...ID_OPS] },
      required: { field: 'operation', value: [...ID_OPS] },
    },
    {
      id: 'customObjectId',
      title: 'Custom Object API Name',
      type: 'short-input',
      placeholder: 'Enter the custom object API name (e.g. my_object__c)',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_ID_OPS] },
      required: { field: 'operation', value: [...CUSTOM_OBJECT_ID_OPS] },
    },
    {
      id: 'externalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'Enter the external ID',
      condition: {
        field: 'operation',
        value: [
          'get_custom_object_record_by_external_id',
          'create_custom_object_record',
          'update_custom_object_record',
        ],
      },
      required: { field: 'operation', value: 'get_custom_object_record_by_external_id' },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Enter the resource name',
      condition: { field: 'operation', value: [...NAME_OPS] },
      required: {
        field: 'operation',
        value: [
          'create_department',
          'create_title',
          'create_work_location',
          'create_business_partner_group',
          'create_custom_object',
          'create_custom_object_field',
          'create_custom_app',
          'create_custom_page',
          'create_object_category',
        ],
      },
    },
    {
      id: 'parentId',
      title: 'Parent ID',
      type: 'short-input',
      placeholder: 'Enter the parent resource ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_department', 'update_department'],
      },
    },
    {
      id: 'referenceCode',
      title: 'Reference Code',
      type: 'short-input',
      placeholder: 'Enter reference code',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_department', 'update_department'],
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Enter a description',
      mode: 'advanced',
      condition: { field: 'operation', value: [...DESCRIPTION_OPS] },
    },
    {
      id: 'apiName',
      title: 'API Name',
      type: 'short-input',
      placeholder: 'Enter the API name (e.g. my_app)',
      condition: { field: 'operation', value: ['create_custom_app', 'update_custom_app'] },
      required: { field: 'operation', value: 'create_custom_app' },
    },
    {
      id: 'businessPartnerGroupId',
      title: 'Business Partner Group ID',
      type: 'short-input',
      placeholder: 'Enter the business partner group ID',
      condition: { field: 'operation', value: 'create_business_partner' },
      required: { field: 'operation', value: 'create_business_partner' },
    },
    {
      id: 'workerId',
      title: 'Worker ID',
      type: 'short-input',
      placeholder: 'Enter the worker ID',
      condition: {
        field: 'operation',
        value: ['create_business_partner', 'list_worker_changes', ...LEAVE_REQUEST_WRITE_OPS],
      },
      required: { field: 'operation', value: ['create_business_partner', 'create_leave_request'] },
    },
    {
      id: 'leaveStatus',
      title: 'Status',
      type: 'dropdown',
      description:
        "Approve, reject or cancel on its own, with Worker ID, Start Date and End Date set to the request's current values",
      /** Create leads with Pending, the tool's default; an update leads with "No change". */
      options: ({ values } = { values: {} }) =>
        values?.operation === 'create_leave_request'
          ? [
              { label: 'Pending (default)', id: '' },
              { label: 'Approved', id: 'APPROVED' },
            ]
          : [
              { label: 'No change', id: '' },
              { label: 'Pending', id: 'PENDING' },
              { label: 'Approved', id: 'APPROVED' },
              { label: 'Rejected', id: 'REJECTED' },
              { label: 'Canceled', id: 'CANCELED' },
            ],
      value: () => '',
      dependsOn: ['operation'],
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'leaveStartDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
      required: { field: 'operation', value: 'create_leave_request' },
    },
    {
      id: 'leaveEndDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
      required: { field: 'operation', value: 'create_leave_request' },
    },
    {
      id: 'leaveTypeId',
      title: 'Leave Type ID',
      type: 'short-input',
      placeholder: 'From List Leave Types; set this or Leave Policy ID',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'leavePolicyId',
      title: 'Leave Policy ID',
      type: 'short-input',
      placeholder: 'Set this or Leave Type ID',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'comments',
      title: 'Comments',
      type: 'long-input',
      placeholder: 'Comments on the request',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'requesterId',
      title: 'Requester ID',
      type: 'short-input',
      placeholder: 'Worker submitting the request, if not the worker taking the leave',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_leave_request' },
    },
    {
      id: 'startTime',
      title: 'Start Time',
      type: 'short-input',
      placeholder: 'Start time on the start date, for a partial day',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'endTime',
      title: 'End Time',
      type: 'short-input',
      placeholder: 'End time on the end date, for a partial day',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'startDateCustomHours',
      title: 'Start Date Hours',
      type: 'short-input',
      placeholder: 'Hours off on the start date, for a partial day',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'endDateCustomHours',
      title: 'End Date Hours',
      type: 'short-input',
      placeholder: 'Hours off on the end date, for a partial day',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'reasonForLeave',
      title: 'Reason for Leave',
      type: 'short-input',
      placeholder: 'Reason for the leave',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'leaveEventId',
      title: 'Leave Event ID',
      type: 'short-input',
      placeholder: 'Leave event the request belongs to, if any',
      mode: 'advanced',
      condition: { field: 'operation', value: [...LEAVE_REQUEST_WRITE_OPS] },
    },
    {
      id: 'since',
      title: 'Saved Since',
      type: 'short-input',
      placeholder: 'e.g., 2026-01-01T00:00:00Z',
      description:
        'Only changes Rippling saved or approved at or after this time (applied_on, UTC). Includes future-dated changes. Beta: needs the Worker Changes API entitlement from Rippling.',
      condition: { field: 'operation', value: 'list_worker_changes' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an ISO 8601 date-time in UTC (YYYY-MM-DDTHH:MM:SSZ). Return ONLY the date-time string.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'eventType',
      title: 'Event Type',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Hire', id: 'HIRE' },
        { label: 'Change', id: 'CHANGE' },
        { label: 'Scheduled Change', id: 'SCHEDULED_CHANGE' },
        { label: 'Offboard', id: 'OFFBOARD' },
        { label: 'Scheduled Offboard', id: 'SCHEDULED_OFFBOARD' },
        { label: 'Import', id: 'IMPORT' },
        { label: 'Undo', id: 'UNDO' },
        { label: 'Effective Date Amendment', id: 'EFFECTIVE_DATE_AMENDMENT' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'list_worker_changes' },
    },
    {
      id: 'fieldKey',
      title: 'Field Key',
      type: 'short-input',
      placeholder: 'e.g., title (from List Worker Change Fields)',
      condition: { field: 'operation', value: 'list_worker_changes' },
      mode: 'advanced',
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'dropdown',
      options: [
        { label: 'HR', id: 'HR' },
        { label: 'IT', id: 'IT' },
        { label: 'Finance', id: 'FINANCE' },
        { label: 'Recruiting', id: 'RECRUITING' },
        { label: 'Other', id: 'OTHER' },
      ],
      fillWhenShown: 'HR',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_business_partner_group' },
    },
    {
      id: 'defaultBusinessPartnerId',
      title: 'Default Business Partner ID',
      type: 'short-input',
      placeholder: 'Enter the default business partner worker ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_business_partner_group' },
    },
    {
      id: 'streetAddress',
      title: 'Street Address',
      type: 'short-input',
      placeholder: 'Enter the street address',
      condition: { field: 'operation', value: [...WORK_LOCATION_WRITE_OPS] },
      required: { field: 'operation', value: 'create_work_location' },
    },
    {
      id: 'locality',
      title: 'City',
      type: 'short-input',
      placeholder: 'Enter the city',
      mode: 'advanced',
      condition: { field: 'operation', value: [...WORK_LOCATION_WRITE_OPS] },
    },
    {
      id: 'region',
      title: 'State/Region',
      type: 'short-input',
      placeholder: 'Enter the state or region',
      mode: 'advanced',
      condition: { field: 'operation', value: [...WORK_LOCATION_WRITE_OPS] },
    },
    {
      id: 'postalCode',
      title: 'Postal Code',
      type: 'short-input',
      placeholder: 'Enter the postal code',
      mode: 'advanced',
      condition: { field: 'operation', value: [...WORK_LOCATION_WRITE_OPS] },
    },
    {
      id: 'addressCountry',
      title: 'Country',
      type: 'short-input',
      placeholder: 'Enter the country code (e.g. US)',
      mode: 'advanced',
      condition: { field: 'operation', value: [...WORK_LOCATION_WRITE_OPS] },
    },
    {
      id: 'addressType',
      title: 'Address Type',
      type: 'dropdown',
      /** Only create seeds Home; an update leads with "No change" so it does not resend a type. */
      options: ({ values } = { values: {} }) => [
        ...(values?.operation === 'create_work_location' ? [] : [{ label: 'No change', id: '' }]),
        { label: 'Home', id: 'HOME' },
        { label: 'Work', id: 'WORK' },
        { label: 'Other', id: 'OTHER' },
      ],
      value: (p) =>
        p?.operation === 'create_work_location'
          ? 'HOME'
          : p?.operation === 'update_work_location'
            ? ''
            : undefined,
      dependsOn: ['operation'],
      mode: 'advanced',
      condition: { field: 'operation', value: [...WORK_LOCATION_WRITE_OPS] },
    },
    {
      id: 'category',
      title: 'Category',
      type: 'short-input',
      placeholder: 'Enter the category ID',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_WRITE_OPS] },
    },
    {
      id: 'pluralLabel',
      title: 'Plural Label',
      type: 'short-input',
      placeholder: 'Enter the plural label',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_custom_object' },
    },
    {
      id: 'ownerRole',
      title: 'Owner Role',
      type: 'short-input',
      placeholder: 'Enter the owner role',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_custom_object' },
    },
    {
      id: 'dataType',
      title: 'Data Type',
      type: 'long-input',
      placeholder: '{ "type": "TEXT" }',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
      required: { field: 'operation', value: 'create_custom_object_field' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for a Rippling custom object field data type based on the user's description.
Common types: TEXT, NUMBER, BOOLEAN, DATE, DATETIME, LOOKUP, FORMULA, ROLLUP.
Examples:
- "text field" -> { "type": "TEXT" }
- "number field" -> { "type": "NUMBER" }
- "date field" -> { "type": "DATE" }
- "lookup to workers" -> { "type": "LOOKUP", "referenced_object": "worker" }
Return ONLY the JSON - no explanations, no extra text.`,
        placeholder: 'Describe the field type',
      },
    },
    {
      id: 'fieldRequired',
      title: 'Required',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      fillWhenShown: defaultFor(['create_custom_object_field'], 'false'),
      dependsOn: ['operation'],
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
    },
    customObjectFieldFlag('isUnique', 'Unique'),
    customObjectFieldFlag('enableHistory', 'Enable History'),
    {
      id: 'rqlDefinition',
      title: 'RQL Definition',
      type: 'long-input',
      placeholder: '{ ... }',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
    },
    {
      id: 'formulaAttrMetas',
      title: 'Formula Attr Metas',
      type: 'long-input',
      placeholder: '{ ... }',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
    },
    {
      id: 'fieldSection',
      title: 'Section',
      type: 'long-input',
      placeholder: '{ ... }',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
    },
    {
      id: 'derivedFieldFormula',
      title: 'Derived Field Formula',
      type: 'short-input',
      placeholder: 'Enter the formula expression',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_OBJECT_FIELD_WRITE_OPS] },
    },
    {
      id: 'derivedAggregatedField',
      title: 'Derived Aggregated Field',
      type: 'long-input',
      placeholder: '{ ... }',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_custom_object_field' },
    },
    {
      id: 'nameFieldDetails',
      title: 'Name Field Details',
      type: 'long-input',
      placeholder: '{ ... }',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_custom_object_field' },
    },
    {
      id: 'displayName',
      title: 'Display Name',
      type: 'short-input',
      placeholder: 'Enter the display name',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'settingApiName',
      title: 'Setting API Name',
      type: 'short-input',
      placeholder: 'Enter the unique API name',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'settingDataType',
      title: 'Setting Data Type',
      type: 'short-input',
      placeholder: 'Enter the data type',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'secretValue',
      title: 'Secret Value',
      type: 'short-input',
      placeholder: 'Enter the secret value',
      password: true,
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'stringValue',
      title: 'String Value',
      type: 'short-input',
      placeholder: 'Enter the string value',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'settingNumberValue',
      title: 'Number Value',
      type: 'short-input',
      placeholder: 'Enter the number value',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'settingBooleanValue',
      title: 'Boolean Value',
      type: 'dropdown',
      options: [
        { label: 'False', id: 'false' },
        { label: 'True', id: 'true' },
      ],
      fillWhenShown: defaultFor(['create_custom_setting'], 'false'),
      dependsOn: ['operation'],
      mode: 'advanced',
      condition: { field: 'operation', value: [...CUSTOM_SETTING_WRITE_OPS] },
    },
    {
      id: 'includeObjectIds',
      title: 'Include Object IDs',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      fillWhenShown: 'false',
      mode: 'advanced',
      condition: { field: 'operation', value: 'trigger_report_run' },
    },
    {
      id: 'includeTotalRows',
      title: 'Include Total Rows',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      fillWhenShown: 'false',
      mode: 'advanced',
      condition: { field: 'operation', value: 'trigger_report_run' },
    },
    {
      id: 'formatDateFields',
      title: 'Format Date Fields',
      type: 'long-input',
      placeholder: '{ "date_format": "ISO_8601" }',
      mode: 'advanced',
      condition: { field: 'operation', value: 'trigger_report_run' },
    },
    {
      id: 'formatCurrencyFields',
      title: 'Format Currency Fields',
      type: 'long-input',
      placeholder: '{ ... }',
      mode: 'advanced',
      condition: { field: 'operation', value: 'trigger_report_run' },
    },
    {
      id: 'outputType',
      title: 'Output Type',
      type: 'dropdown',
      options: [
        { label: 'JSON', id: 'JSON' },
        { label: 'CSV', id: 'CSV' },
      ],
      fillWhenShown: 'JSON',
      mode: 'advanced',
      condition: { field: 'operation', value: 'trigger_report_run' },
    },
    {
      id: 'data',
      title: 'Data',
      canvasNoun: 'a payload',
      type: 'long-input',
      placeholder: '{ "key": "value" }',
      condition: { field: 'operation', value: [...DATA_PASSTHROUGH_OPS] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for a Rippling API request based on the user's description.
For custom object records: { "field_name": "value", ... }
For draft hires, the array only: [{ "personal_info": { "name": { "first": "", "last": "" }, "invite_email": "" }, "employment_info": { "employment_type_id": "", "title": "", "start_date": "" }, "work_location_info": { "location_id": "" } }]
For supergroup member updates, the operations array only: [{ "op": "add", "value": [{ "id": "member_id" }] }] (op is "add" or "remove")
Return ONLY the JSON - no explanations, no extra text.`,
        placeholder: 'Describe the data to send',
      },
      required: {
        field: 'operation',
        value: [
          'create_custom_object_record',
          'create_draft_hires',
          'update_supergroup_inclusion_members',
          'update_supergroup_exclusion_members',
        ],
      },
    },
    {
      id: 'records',
      title: 'Records',
      type: 'long-input',
      placeholder:
        'Create: [{ "external_id": "x", "name": "..." }] · Update: [{ "id": "...", "name": "..." }] · Delete: ["record_id", ...]',
      condition: {
        field: 'operation',
        value: [
          'bulk_create_custom_object_records',
          'bulk_update_custom_object_records',
          'bulk_delete_custom_object_records',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'bulk_create_custom_object_records',
          'bulk_update_custom_object_records',
          'bulk_delete_custom_object_records',
        ],
      },
    },
    {
      id: 'allOrNothing',
      title: 'All Or Nothing',
      type: 'dropdown',
      options: [
        { label: 'No (partial success allowed)', id: 'false' },
        { label: 'Yes (fail entire batch on any error)', id: 'true' },
      ],
      value: () => 'false',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'bulk_create_custom_object_records',
          'bulk_update_custom_object_records',
          'bulk_delete_custom_object_records',
        ],
      },
    },
    {
      id: 'query',
      title: 'Query',
      type: 'long-input',
      placeholder: 'Enter query expression',
      condition: { field: 'operation', value: 'query_custom_object_records' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a query expression for the Rippling Custom Object Records Query API based on the user's description.
The query should filter custom object records by their field values.
Return ONLY the query expression - no explanations, no extra text.`,
        placeholder: 'Describe which records to find',
      },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Max results to return',
      mode: 'advanced',
      condition: { field: 'operation', value: ['query_custom_object_records', ...LEAVE_LIST_OPS] },
    },
    {
      id: 'filter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'OData filter expression',
      mode: 'advanced',
      condition: { field: 'operation', value: [...FILTER_OPS] },
      wandConfig: {
        enabled: true,
        prompt: `Generate an OData filter expression for the Rippling API based on the user's description.
Examples:
- "active workers" -> status eq 'ACTIVE'
- "workers with a given work email" -> work_email eq 'jane@example.com'
- "created after January" -> created_at gt '2024-01-01'
Return ONLY the filter expression - no explanations, no extra text.`,
        placeholder: 'Describe what to filter for',
      },
    },
    {
      id: 'expand',
      title: 'Expand',
      type: 'short-input',
      placeholder: 'Fields to expand',
      mode: 'advanced',
      condition: { field: 'operation', value: [...EXPAND_OPS] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of fields to expand for a Rippling API request based on the user's description.
Common expandable fields: department, parent, worker, business_partner_group, client_group, parent_legal_entity, legal_entities, department_hierarchy.
Return ONLY the comma-separated field names - no explanations, no extra text.`,
        placeholder: 'Describe which related data to include',
      },
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'short-input',
      placeholder: 'e.g., name asc',
      mode: 'advanced',
      condition: { field: 'operation', value: [...ORDER_BY_OPS] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a sort expression for the Rippling API based on the user's description.
Format: comma-separated field names, ascending by default; append " desc" for descending. Common fields: id, created_at, updated_at, name.
Examples:
- "newest first" -> created_at desc
- "alphabetical" -> name
- "recently updated" -> updated_at desc
Return ONLY the sort expression - no explanations, no extra text.`,
        placeholder: 'Describe how to sort results',
      },
    },
    {
      id: 'queryOrderBy',
      title: 'Order By',
      type: 'short-input',
      placeholder: 'e.g., name desc',
      mode: 'advanced',
      condition: { field: 'operation', value: 'query_custom_object_records' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a sort expression for the Rippling custom object records query based on the user's description.
Format: exactly one field API name, optionally followed by " asc" or " desc" (ascending by default). Multiple fields and nested paths are not supported.
Examples:
- "newest first" -> created_at desc
- "alphabetical" -> name
Return ONLY the sort expression - no explanations, no extra text.`,
        placeholder: 'Describe how to sort results',
      },
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder:
        'nextCursor output of the previous page (cursor for Query Custom Object Records)',
      mode: 'advanced',
      condition: { field: 'operation', value: [...CURSOR_OPS] },
    },
    {
      id: 'apiKey',
      title: 'API Key',
      type: 'short-input',
      placeholder: 'Enter your Rippling API key',
      required: true,
      password: true,
    },
  ],

  tools: {
    access: [
      'rippling_list_workers',
      'rippling_get_worker',
      'rippling_list_worker_changes',
      'rippling_get_worker_change',
      'rippling_list_worker_change_fields',
      'rippling_list_leave_requests',
      'rippling_get_leave_request',
      'rippling_create_leave_request',
      'rippling_update_leave_request',
      'rippling_list_leave_balances',
      'rippling_list_leave_types',
      'rippling_list_users',
      'rippling_get_user',
      'rippling_list_companies',
      'rippling_get_current_user',
      'rippling_list_entitlements',
      'rippling_list_departments',
      'rippling_get_department',
      'rippling_create_department',
      'rippling_update_department',
      'rippling_list_teams',
      'rippling_get_team',
      'rippling_list_employment_types',
      'rippling_get_employment_type',
      'rippling_list_titles',
      'rippling_get_title',
      'rippling_create_title',
      'rippling_update_title',
      'rippling_delete_title',
      'rippling_list_custom_fields',
      'rippling_list_job_functions',
      'rippling_get_job_function',
      'rippling_list_work_locations',
      'rippling_get_work_location',
      'rippling_create_work_location',
      'rippling_update_work_location',
      'rippling_delete_work_location',
      'rippling_list_business_partners',
      'rippling_get_business_partner',
      'rippling_create_business_partner',
      'rippling_delete_business_partner',
      'rippling_list_business_partner_groups',
      'rippling_get_business_partner_group',
      'rippling_create_business_partner_group',
      'rippling_delete_business_partner_group',
      'rippling_list_supergroups',
      'rippling_get_supergroup',
      'rippling_list_supergroup_members',
      'rippling_list_supergroup_inclusion_members',
      'rippling_list_supergroup_exclusion_members',
      'rippling_update_supergroup_inclusion_members',
      'rippling_update_supergroup_exclusion_members',
      'rippling_list_custom_objects',
      'rippling_get_custom_object',
      'rippling_create_custom_object',
      'rippling_update_custom_object',
      'rippling_delete_custom_object',
      'rippling_list_custom_object_fields',
      'rippling_get_custom_object_field',
      'rippling_create_custom_object_field',
      'rippling_update_custom_object_field',
      'rippling_delete_custom_object_field',
      'rippling_list_custom_object_records',
      'rippling_get_custom_object_record',
      'rippling_get_custom_object_record_by_external_id',
      'rippling_query_custom_object_records',
      'rippling_create_custom_object_record',
      'rippling_update_custom_object_record',
      'rippling_delete_custom_object_record',
      'rippling_bulk_create_custom_object_records',
      'rippling_bulk_update_custom_object_records',
      'rippling_bulk_delete_custom_object_records',
      'rippling_list_custom_apps',
      'rippling_get_custom_app',
      'rippling_create_custom_app',
      'rippling_update_custom_app',
      'rippling_delete_custom_app',
      'rippling_list_custom_pages',
      'rippling_get_custom_page',
      'rippling_create_custom_page',
      'rippling_update_custom_page',
      'rippling_delete_custom_page',
      'rippling_list_custom_settings',
      'rippling_get_custom_setting',
      'rippling_create_custom_setting',
      'rippling_update_custom_setting',
      'rippling_delete_custom_setting',
      'rippling_list_object_categories',
      'rippling_get_object_category',
      'rippling_create_object_category',
      'rippling_update_object_category',
      'rippling_delete_object_category',
      'rippling_get_report_run',
      'rippling_trigger_report_run',
      'rippling_create_draft_hires',
    ],
    config: {
      tool: (params) => `rippling_${params.operation}`,
      params: (params, context) => {
        const mapped: Record<string, unknown> = {}
        if (params.apiKey !== undefined) mapped.apiKey = params.apiKey
        const op = mapperOperation(params, context)
        /** A dropdown `'true'` or a model's `true` sets the flag; false or blank leaves it out. */
        const setFlag = (key: string, value: unknown) => {
          if (parseOptionalBooleanInput(value) === true) mapped[key] = true
        }
        /**
         * A Yes/No field whose id is the tool's own param: a `'false'` left unmapped would reach the
         * tool as text, so both answers are sent as booleans and "No change" (`''`) sends nothing.
         */
        const setBoolean = (key: string, value: unknown) => {
          const flag = parseOptionalBooleanInput(value)
          if (flag !== undefined) mapped[key] = flag
          else if (value === '') mapped[key] = undefined
        }
        const isSettingWrite = (CUSTOM_SETTING_WRITE_OPS as readonly string[]).includes(op)

        if (params.id != null && params.id !== '') mapped.id = params.id
        if (params.customObjectId != null && params.customObjectId !== '')
          mapped.customObjectId = params.customObjectId
        if (params.externalId != null && params.externalId !== '')
          mapped.externalId = params.externalId
        if (params.name != null && params.name !== '') mapped.name = params.name
        if (params.parentId != null && params.parentId !== '') mapped.parentId = params.parentId
        if (params.referenceCode != null && params.referenceCode !== '')
          mapped.referenceCode = params.referenceCode
        if (params.description != null && params.description !== '')
          mapped.description = params.description
        if (params.apiName != null && params.apiName !== '') mapped.apiName = params.apiName

        if (params.businessPartnerGroupId != null && params.businessPartnerGroupId !== '')
          mapped.businessPartnerGroupId = params.businessPartnerGroupId
        if (params.workerId != null && params.workerId !== '') mapped.workerId = params.workerId
        if (op === 'list_worker_changes') {
          if (params.since != null && params.since !== '') mapped.since = params.since
          if (params.eventType != null && params.eventType !== '')
            mapped.eventType = params.eventType
          if (params.fieldKey != null && params.fieldKey !== '') mapped.fieldKey = params.fieldKey
        }
        if ((LEAVE_REQUEST_WRITE_OPS as readonly string[]).includes(op)) {
          if (params.leaveStatus != null && params.leaveStatus !== '')
            mapped.status = params.leaveStatus
          const leaveDates = {
            startDate: blockFieldOrToolArg(context, params.leaveStartDate, params.startDate),
            endDate: blockFieldOrToolArg(context, params.leaveEndDate, params.endDate),
          }
          for (const [key, value] of Object.entries(leaveDates)) {
            if (value != null && value !== '') mapped[key] = value
          }
          for (const key of [
            'leaveTypeId',
            'leavePolicyId',
            'comments',
            'requesterId',
            'startTime',
            'endTime',
            'reasonForLeave',
            'leaveEventId',
          ] as const) {
            if (params[key] != null && params[key] !== '') mapped[key] = params[key]
          }
          /** Assigned even when blank: the executor merges the raw whitespace otherwise. */
          for (const key of ['startDateCustomHours', 'endDateCustomHours'] as const) {
            mapped[key] = String(params[key] ?? '').trim() === '' ? undefined : params[key]
          }
        }

        if (params.domain != null && params.domain !== '') mapped.domain = params.domain
        if (params.defaultBusinessPartnerId != null && params.defaultBusinessPartnerId !== '')
          mapped.defaultBusinessPartnerId = params.defaultBusinessPartnerId

        if (params.streetAddress != null && params.streetAddress !== '')
          mapped.streetAddress = params.streetAddress
        if (params.locality != null && params.locality !== '') mapped.locality = params.locality
        if (params.region != null && params.region !== '') mapped.region = params.region
        if (params.postalCode != null && params.postalCode !== '')
          mapped.postalCode = params.postalCode
        if (params.addressCountry != null && params.addressCountry !== '')
          mapped.country = params.addressCountry
        /** Assigned even when blank: the executor merges the raw `''` of "No change" otherwise. */
        if (params.addressType != null) mapped.addressType = params.addressType || undefined

        if (params.category != null && params.category !== '') mapped.category = params.category
        if (params.pluralLabel != null && params.pluralLabel !== '')
          mapped.pluralLabel = params.pluralLabel
        if (params.ownerRole != null && params.ownerRole !== '') mapped.ownerRole = params.ownerRole

        if (
          (CUSTOM_OBJECT_FIELD_WRITE_OPS as readonly string[]).includes(op) &&
          params.dataType != null &&
          params.dataType !== ''
        ) {
          try {
            mapped.dataType =
              typeof params.dataType === 'string' ? JSON.parse(params.dataType) : params.dataType
          } catch {
            throw new Error(
              'Invalid JSON in "Data Type" field. Expected a valid JSON object like { "type": "TEXT" }.'
            )
          }
        }
        setFlag('required', params.fieldRequired)
        setBoolean('isUnique', params.isUnique)
        setBoolean('enableHistory', params.enableHistory)
        if (params.rqlDefinition != null && params.rqlDefinition !== '') {
          try {
            mapped.rqlDefinition =
              typeof params.rqlDefinition === 'string'
                ? JSON.parse(params.rqlDefinition)
                : params.rqlDefinition
          } catch {
            throw new Error('Invalid JSON in "RQL Definition" field.')
          }
        }
        if (params.formulaAttrMetas != null && params.formulaAttrMetas !== '') {
          try {
            mapped.formulaAttrMetas =
              typeof params.formulaAttrMetas === 'string'
                ? JSON.parse(params.formulaAttrMetas)
                : params.formulaAttrMetas
          } catch {
            throw new Error('Invalid JSON in "Formula Attr Metas" field.')
          }
        }
        if (params.fieldSection != null && params.fieldSection !== '') {
          try {
            mapped.section =
              typeof params.fieldSection === 'string'
                ? JSON.parse(params.fieldSection)
                : params.fieldSection
          } catch {
            throw new Error('Invalid JSON in "Section" field.')
          }
        }
        if (params.derivedFieldFormula != null && params.derivedFieldFormula !== '')
          mapped.derivedFieldFormula = params.derivedFieldFormula
        if (params.derivedAggregatedField != null && params.derivedAggregatedField !== '') {
          try {
            mapped.derivedAggregatedField =
              typeof params.derivedAggregatedField === 'string'
                ? JSON.parse(params.derivedAggregatedField)
                : params.derivedAggregatedField
          } catch {
            throw new Error('Invalid JSON in "Derived Aggregated Field" field.')
          }
        }
        if (params.nameFieldDetails != null && params.nameFieldDetails !== '') {
          try {
            mapped.nameFieldDetails =
              typeof params.nameFieldDetails === 'string'
                ? JSON.parse(params.nameFieldDetails)
                : params.nameFieldDetails
          } catch {
            throw new Error('Invalid JSON in "Name Field Details" field.')
          }
        }

        if (params.displayName != null && params.displayName !== '')
          mapped.displayName = params.displayName
        if (isSettingWrite && params.settingApiName != null && params.settingApiName !== '')
          mapped.apiName = params.settingApiName
        if (isSettingWrite && params.settingDataType != null && params.settingDataType !== '')
          mapped.dataType = params.settingDataType
        if (params.secretValue != null && params.secretValue !== '')
          mapped.secretValue = params.secretValue
        if (params.stringValue != null && params.stringValue !== '')
          mapped.stringValue = params.stringValue
        if (params.settingNumberValue != null && params.settingNumberValue !== '')
          mapped.numberValue = Number(params.settingNumberValue)
        if (params.settingBooleanValue != null && params.settingBooleanValue !== '')
          mapped.booleanValue = params.settingBooleanValue === 'true'

        setBoolean('includeObjectIds', params.includeObjectIds)
        setBoolean('includeTotalRows', params.includeTotalRows)
        if (params.formatDateFields != null && params.formatDateFields !== '') {
          try {
            mapped.formatDateFields =
              typeof params.formatDateFields === 'string'
                ? JSON.parse(params.formatDateFields)
                : params.formatDateFields
          } catch {
            throw new Error('Invalid JSON in "Format Date Fields" field.')
          }
        }
        if (params.formatCurrencyFields != null && params.formatCurrencyFields !== '') {
          try {
            mapped.formatCurrencyFields =
              typeof params.formatCurrencyFields === 'string'
                ? JSON.parse(params.formatCurrencyFields)
                : params.formatCurrencyFields
          } catch {
            throw new Error('Invalid JSON in "Format Currency Fields" field.')
          }
        }
        if (params.outputType != null && params.outputType !== '')
          mapped.outputType = params.outputType

        setBoolean('allOrNothing', params.allOrNothing)

        for (const [key, ops] of QUERY_PARAM_OPS) {
          const value = params[key]
          if ((ops as readonly string[]).includes(op)) {
            if (value != null && value !== '') mapped[key] = value
          } else if (value != null && !isToolCall(context)) {
            mapped[key] = undefined
          }
        }

        if (
          op === 'query_custom_object_records' &&
          params.queryOrderBy != null &&
          params.queryOrderBy !== ''
        )
          mapped.orderBy = params.queryOrderBy

        if (params.query != null && params.query !== '') mapped.query = params.query
        if (params.limit != null && params.limit !== '') mapped.limit = Number(params.limit)

        if (params.data != null && params.data !== '') {
          try {
            mapped.data = typeof params.data === 'string' ? JSON.parse(params.data) : params.data
          } catch {
            throw new Error('Invalid JSON in "Data (JSON)" field.')
          }
        }

        if (params.records != null && params.records !== '') {
          try {
            mapped.records =
              typeof params.records === 'string' ? JSON.parse(params.records) : params.records
          } catch {
            throw new Error('Invalid JSON in "Records (JSON)" field.')
          }
        }

        // Custom object tools expect customObjectApiName, not customObjectId
        if (mapped.customObjectId != null) {
          mapped.customObjectApiName = mapped.customObjectId
          mapped.customObjectId = undefined
        }

        // Supergroup member tools expect groupId, not id
        if (
          [
            'list_supergroup_members',
            'list_supergroup_inclusion_members',
            'list_supergroup_exclusion_members',
            'update_supergroup_inclusion_members',
            'update_supergroup_exclusion_members',
          ].includes(op)
        ) {
          if (mapped.id != null) {
            mapped.groupId = mapped.id
            mapped.id = undefined
          }
        }

        // Custom object get/update/delete expect customObjectApiName for the object itself
        if (['get_custom_object', 'update_custom_object', 'delete_custom_object'].includes(op)) {
          if (mapped.id != null) {
            mapped.customObjectApiName = mapped.id
            mapped.id = undefined
          }
        }

        // Custom object field tools expect fieldApiName, not id
        if (
          [
            'get_custom_object_field',
            'update_custom_object_field',
            'delete_custom_object_field',
          ].includes(op)
        ) {
          if (mapped.id != null) {
            mapped.fieldApiName = mapped.id
            mapped.id = undefined
          }
        }

        // Custom object record tools expect codrId, not id
        if (
          [
            'get_custom_object_record',
            'update_custom_object_record',
            'delete_custom_object_record',
          ].includes(op)
        ) {
          if (mapped.id != null) {
            mapped.codrId = mapped.id
            mapped.id = undefined
          }
        }

        if (op === 'get_report_run') {
          if (mapped.id != null) {
            mapped.runId = mapped.id
            mapped.id = undefined
          }
        }
        if (op === 'trigger_report_run') {
          if (mapped.id != null) {
            mapped.reportId = mapped.id
            mapped.id = undefined
          }
        }

        if (op === 'bulk_create_custom_object_records' && mapped.records != null) {
          mapped.rowsToWrite = mapped.records
          mapped.records = undefined
        }
        if (op === 'bulk_update_custom_object_records' && mapped.records != null) {
          mapped.rowsToUpdate = mapped.records
          mapped.records = undefined
        }
        if (op === 'bulk_delete_custom_object_records' && mapped.records != null) {
          mapped.rowsToDelete = mapped.records
          mapped.records = undefined
        }

        if (op === 'create_draft_hires' && mapped.data != null) {
          mapped.draftHires = mapped.data
          mapped.data = undefined
        }

        if (
          ['update_supergroup_inclusion_members', 'update_supergroup_exclusion_members'].includes(
            op
          ) &&
          mapped.data != null
        ) {
          mapped.operations = mapped.data
          mapped.data = undefined
        }

        return mapped
      },
    },
  },

  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    id: { type: 'string', description: 'Resource ID' },
    customObjectId: { type: 'string', description: 'Custom object API name' },
    externalId: { type: 'string', description: 'External ID' },
    name: { type: 'string', description: 'Resource name' },
    parentId: { type: 'string', description: 'Parent resource ID' },
    referenceCode: { type: 'string', description: 'Reference code' },
    description: { type: 'string', description: 'Resource description' },
    apiName: { type: 'string', description: 'API name for custom app' },
    businessPartnerGroupId: {
      type: 'string',
      description: 'Business partner group ID',
    },
    workerId: { type: 'string', description: 'Worker ID' },
    since: {
      type: 'string',
      description: 'List worker changes saved at or after this ISO 8601 date-time',
    },
    eventType: { type: 'string', description: 'Worker change event type' },
    fieldKey: { type: 'string', description: 'Worker change field key' },
    leaveStatus: {
      type: 'string',
      description: 'Leave request status: PENDING, APPROVED, REJECTED, or CANCELED',
    },
    leaveStartDate: { type: 'string', description: 'First day of leave (YYYY-MM-DD)' },
    leaveEndDate: { type: 'string', description: 'Last day of leave (YYYY-MM-DD)' },
    leaveTypeId: { type: 'string', description: 'Leave type ID' },
    leavePolicyId: { type: 'string', description: 'Leave policy ID' },
    comments: { type: 'string', description: 'Comments on the leave request' },
    requesterId: { type: 'string', description: 'Worker submitting the leave request' },
    startTime: { type: 'string', description: 'Start time for a partial-day leave' },
    endTime: { type: 'string', description: 'End time for a partial-day leave' },
    startDateCustomHours: { type: 'number', description: 'Hours off on the start date' },
    endDateCustomHours: { type: 'number', description: 'Hours off on the end date' },
    reasonForLeave: { type: 'string', description: 'Reason for the leave' },
    leaveEventId: { type: 'string', description: 'Leave event ID' },
    domain: { type: 'string', description: 'Business partner group domain' },
    defaultBusinessPartnerId: { type: 'string', description: 'Default business partner ID' },
    streetAddress: { type: 'string', description: 'Street address' },
    locality: { type: 'string', description: 'City' },
    region: { type: 'string', description: 'State/Region' },
    postalCode: { type: 'string', description: 'Postal code' },
    addressCountry: { type: 'string', description: 'Country code' },
    addressType: { type: 'string', description: 'Address type' },
    category: { type: 'string', description: 'Category' },
    pluralLabel: { type: 'string', description: 'Plural label' },
    ownerRole: { type: 'string', description: 'Owner role' },
    dataType: { type: 'json', description: 'Data type configuration' },
    fieldRequired: { type: 'boolean', description: 'Whether the field is required' },
    isUnique: { type: 'boolean', description: 'Whether the field is unique' },
    enableHistory: { type: 'boolean', description: 'Enable history tracking' },
    rqlDefinition: { type: 'json', description: 'RQL definition' },
    formulaAttrMetas: { type: 'json', description: 'Formula attribute metadata' },
    fieldSection: { type: 'json', description: 'Section configuration' },
    derivedFieldFormula: { type: 'string', description: 'Derived field formula' },
    derivedAggregatedField: { type: 'json', description: 'Derived aggregated field' },
    nameFieldDetails: { type: 'json', description: 'Name field details' },
    displayName: { type: 'string', description: 'Display name' },
    settingApiName: { type: 'string', description: 'Setting API name' },
    settingDataType: { type: 'string', description: 'Setting data type' },
    secretValue: { type: 'string', description: 'Secret value' },
    stringValue: { type: 'string', description: 'String value' },
    settingNumberValue: { type: 'number', description: 'Number value' },
    settingBooleanValue: { type: 'boolean', description: 'Boolean value' },
    includeObjectIds: { type: 'boolean', description: 'Include object IDs in report' },
    includeTotalRows: { type: 'boolean', description: 'Include total row count' },
    formatDateFields: { type: 'json', description: 'Date field formatting' },
    formatCurrencyFields: { type: 'json', description: 'Currency field formatting' },
    outputType: { type: 'string', description: 'Report output type' },
    data: { type: 'json', description: 'JSON data for custom object records' },
    records: { type: 'json', description: 'JSON array for bulk operations' },
    allOrNothing: { type: 'boolean', description: 'Fail entire batch on any error' },
    query: { type: 'string', description: 'Query expression' },
    limit: { type: 'number', description: 'Max results' },
    filter: { type: 'string', description: 'OData filter expression' },
    expand: { type: 'string', description: 'Fields to expand' },
    orderBy: { type: 'string', description: 'Ordering expression' },
    queryOrderBy: {
      type: 'string',
      description: 'Custom object records query ordering: one field with optional asc or desc',
    },
    cursor: { type: 'string', description: 'Pagination cursor' },
    apiKey: { type: 'string', description: 'Rippling API key' },
  },

  outputs: {
    id: { type: 'string', description: 'Resource ID' },
    name: { type: 'string', description: 'Resource name' },
    status: { type: 'string', description: 'Resource status' },
    created_at: { type: 'string', description: 'Creation timestamp' },
    updated_at: { type: 'string', description: 'Last update timestamp' },
    workers: { type: 'array', description: 'List of workers' },
    workerChanges: { type: 'array', description: 'Worker change events' },
    workerChangeFields: {
      type: 'array',
      description: 'Fields that can appear in worker change events',
    },
    leaveRequests: { type: 'array', description: 'Leave requests' },
    worker_id: { type: 'string', description: 'Worker the leave request or change event is for' },
    start_date: { type: 'string', description: 'First day of leave' },
    end_date: { type: 'string', description: 'Last day of leave' },
    leave_type_id: { type: 'string', description: 'Leave type ID' },
    days_take_off: {
      type: 'array',
      description: 'Each date off and the minutes taken off that day',
    },
    event_type: { type: 'string', description: 'Worker change event type' },
    applied_on: { type: 'string', description: 'When Rippling saved the worker change' },
    effective_on: { type: 'string', description: 'When the worker change takes effect' },
    changes: { type: 'array', description: 'Field-level changes in the worker change event' },
    leaveBalances: { type: 'array', description: 'Leave balances' },
    leaveTypes: { type: 'array', description: 'Leave types' },
    users: { type: 'array', description: 'List of users' },
    companies: { type: 'array', description: 'List of companies' },
    departments: { type: 'array', description: 'List of departments' },
    teams: { type: 'array', description: 'List of teams' },
    titles: { type: 'array', description: 'List of titles' },
    workLocations: { type: 'array', description: 'List of work locations' },
    employmentTypes: { type: 'array', description: 'List of employment types' },
    jobFunctions: { type: 'array', description: 'List of job functions' },
    entitlements: { type: 'array', description: 'List of entitlements' },
    customFields: { type: 'array', description: 'List of custom fields' },
    supergroups: { type: 'array', description: 'List of supergroups' },
    members: { type: 'array', description: 'List of group members' },
    businessPartners: { type: 'array', description: 'List of business partners' },
    businessPartnerGroups: { type: 'array', description: 'List of business partner groups' },
    customObjects: { type: 'array', description: 'List of custom objects' },
    fields: { type: 'array', description: 'List of custom object fields' },
    records: { type: 'array', description: 'List of custom object records' },
    customApps: { type: 'array', description: 'List of custom apps' },
    customPages: { type: 'array', description: 'List of custom pages' },
    customSettings: { type: 'array', description: 'List of custom settings' },
    objectCategories: { type: 'array', description: 'List of object categories' },
    totalCount: { type: 'number', description: 'Total number of items returned' },
    nextLink: { type: 'string', description: 'URL or cursor for the next page of results' },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page; pass it back in the Cursor field',
    },
    cursor: { type: 'string', description: 'Cursor for next page of query results' },
    deleted: { type: 'boolean', description: 'Whether the resource was deleted' },
    deletedRecordIds: {
      type: 'array',
      description: 'Record IDs whose bulk deletion was applied',
    },
    createdRecords: { type: 'array', description: 'Bulk created custom object records' },
    updatedRecords: { type: 'array', description: 'Bulk updated custom object records' },
    report_id: { type: 'string', description: 'Report ID' },
    file_url: { type: 'string', description: 'URL to download the report file' },
    expires_at: { type: 'string', description: 'Expiration timestamp for the file URL' },
    output_type: { type: 'string', description: 'Report output format (JSON or CSV)' },
    invalidItems: { type: 'array', description: 'Invalid items from draft hires' },
    successfulResults: { type: 'array', description: 'Successful draft hire results' },
    totalInvalid: { type: 'number', description: 'Count of invalid items' },
    totalSuccessful: { type: 'number', description: 'Count of successful items' },
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    ok: { type: 'boolean', description: 'Whether the supergroup member update succeeded' },
    data: { type: 'json', description: 'Record data including custom fields' },
    __meta: { type: 'json', description: 'Metadata including redacted_fields' },
  },
}

export const RipplingBlockMeta = {
  tags: ['hiring'],
  url: 'https://www.rippling.com',
  templates: [
    {
      icon: RipplingIcon,
      title: 'Rippling new-hire provisioning',
      prompt:
        'Build a scheduled workflow that polls Rippling for new workers, creates accounts in the matching downstream tools, drops each new hire into the right Slack channels, books day-one onboarding via Google Calendar, and writes provisioning status to a tracking table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation', 'team'],
      alsoIntegrations: ['slack', 'google_calendar'],
    },
    {
      icon: RipplingIcon,
      title: 'Rippling departure offboarder',
      prompt:
        'Create a scheduled workflow that polls Rippling for workers transitioning out, gathers their owned resources, deactivates downstream accounts, schedules data handoff meetings, posts a structured offboarding checklist to a table, and notifies the people team in Slack.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise', 'compliance'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: RipplingIcon,
      title: 'Rippling org chart export',
      prompt:
        'Build a scheduled weekly workflow that pulls Rippling workers, departments, teams, and titles, writes an updated org chart file, diffs against last week to find structural changes, and Slacks people operations any unexpected moves for review.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: RipplingIcon,
      title: 'Rippling custom object sync',
      prompt:
        'Create a workflow that reads rows from a Sim table representing custom Rippling objects — perks, equipment, allowances — and upserts them into Rippling so HR can manage company-specific data with the same governance as core worker records.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'sync', 'automation'],
    },
    {
      icon: RipplingIcon,
      title: 'Rippling team and title audit',
      prompt:
        'Build a scheduled monthly workflow that lists Rippling teams, titles, and job functions, flags duplicates, unused values, and inconsistent naming, writes a cleanup report file, and opens a Linear task for the people operations owner of each issue.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise', 'analysis'],
      alsoIntegrations: ['linear'],
    },
    {
      icon: RipplingIcon,
      title: 'Rippling manager change alerts',
      prompt:
        'Create a scheduled workflow that polls Rippling workers for manager reassignments, notifies the worker and the new manager via email, schedules a thirty-minute intro on Google Calendar, and logs the transition in a tracking table for HR visibility.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'team', 'communication'],
      alsoIntegrations: ['gmail', 'google_calendar'],
    },
    {
      icon: RipplingIcon,
      title: 'Rippling headcount digest',
      prompt:
        'Build a scheduled weekly workflow that pulls Rippling workers grouped by department and employment type, computes headcount, open requisitions, and growth versus the prior week, writes a narrative summary, and emails it to department heads.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'reporting', 'enterprise'],
    },
  ],
  skills: [
    {
      name: 'lookup-employee-profile',
      description: 'Find a Rippling worker and return their role, department, and team details.',
      content:
        '# Lookup Employee Profile\n\nRetrieve a complete profile for an employee.\n\n## Steps\n1. Run list_workers filtered by name or attributes to find the worker, or list_users if you have a user id.\n2. Run get_worker for the full record once identified.\n3. Enrich with get_department, get_team, and get_title as needed for context.\n4. Assemble the profile.\n\n## Output\nReturn the worker name, title, department, team, and employment type. Note any field that is unavailable.',
    },
    {
      name: 'department-headcount-report',
      description: 'Group Rippling workers by department and employment type to report headcount.',
      content:
        '# Department Headcount Report\n\nBuild a headcount snapshot across the org.\n\n## Steps\n1. Run list_departments to enumerate departments.\n2. Run list_workers and group by department and employment type.\n3. Compute headcount per group and compare against a prior snapshot for growth.\n4. Write a narrative summary of the changes.\n\n## Output\nReturn headcount per department and employment type, plus week-over-week change where available.',
    },
    {
      name: 'manage-department',
      description: 'Create or update a department record in Rippling for an org change.',
      content:
        '# Manage Department\n\nKeep the Rippling org structure current.\n\n## Steps\n1. Run list_departments to check whether the department already exists.\n2. If new, run create_department with the name and parent details.\n3. If it exists, run update_department to adjust the record.\n4. Confirm with get_department.\n\n## Output\nReturn the department id and whether it was created or updated.',
    },
    {
      name: 'sync-custom-object-records',
      description:
        'Push external data (training, licenses, assets) onto Rippling custom object records.',
      content:
        '# Sync Custom Object Records\n\nWrite product data onto Rippling profiles via custom objects.\n\n## Steps\n1. Run list_custom_objects to find the target object, then list_custom_object_fields to confirm its schema.\n2. Build the records to write (for example training completion dates, license assignments, or asset ids).\n3. Use create_custom_object_record or update_custom_object_record for single writes, or bulk_create_custom_object_records and bulk_update_custom_object_records for batches.\n4. Verify with query_custom_object_records or get_custom_object_record_by_external_id.\n\n## Output\nReturn the count of records created or updated and flag any that failed validation.',
    },
    {
      name: 'run-rippling-report',
      description: 'Trigger a Rippling report run and retrieve the completed results.',
      content:
        '# Run Rippling Report\n\nGenerate and collect a Rippling report for downstream analysis.\n\n## Steps\n1. Run trigger_report_run for the target report id to start a run.\n2. Capture the returned run id.\n3. Poll get_report_run until the run completes.\n4. Pass the results downstream to a table or summary.\n\n## Output\nReturn the report run id, completion status, and a summary of the returned rows.',
    },
  ],
} as const satisfies BlockMeta

export const RipplingV2Block: BlockConfig = {
  ...RipplingBlock,
  type: 'rippling_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(RipplingBlock, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'rippling',
    title: 'Rippling Credential',
  }),
}
