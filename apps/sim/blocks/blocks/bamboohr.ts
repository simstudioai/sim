import { BambooHRIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import {
  mapperOperation,
  normalizeFileInput,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

const EMPLOYEE_ID_OPERATIONS = [
  'bamboohr_create_time_off_request',
  'bamboohr_get_time_off_balances',
  'bamboohr_list_employee_files',
  'bamboohr_get_employee_file',
  'bamboohr_upload_employee_file',
  'bamboohr_get_employee',
  'bamboohr_update_employee',
  'bamboohr_get_table_rows',
  'bamboohr_create_table_row',
  'bamboohr_update_table_row',
  'bamboohr_delete_table_row',
]
const TABLE_OPERATIONS = [
  'bamboohr_get_table_rows',
  'bamboohr_create_table_row',
  'bamboohr_update_table_row',
  'bamboohr_delete_table_row',
  'bamboohr_list_changed_table_rows',
]
const ROW_ID_OPERATIONS = ['bamboohr_update_table_row', 'bamboohr_delete_table_row']
const VALUES_OPERATIONS = [
  'bamboohr_update_employee',
  'bamboohr_create_table_row',
  'bamboohr_update_table_row',
]
const SINCE_OPERATIONS = ['bamboohr_list_changed_employees', 'bamboohr_list_changed_table_rows']
const DATASET_OPERATIONS = [
  'bamboohr_query_dataset',
  'bamboohr_list_dataset_fields',
  'bamboohr_list_dataset_field_options',
]
const FUTURE_OPERATIONS = ['bamboohr_get_employee', 'bamboohr_get_directory']
const REVIEW_OPERATIONS = ['bamboohr_approve_time_off_request', 'bamboohr_deny_time_off_request']
const TIME_OFF_REQUEST_ID_OPERATIONS = [
  ...REVIEW_OPERATIONS,
  'bamboohr_get_time_off_request',
  'bamboohr_update_time_off_request',
  'bamboohr_cancel_time_off_request',
  'bamboohr_list_time_off_request_comments',
  'bamboohr_add_time_off_request_comment',
]
const DATE_RANGE_OPERATIONS = ['bamboohr_create_time_off_request', 'bamboohr_list_whos_out']
const TIME_OFF_WRITE_OPERATIONS = [
  'bamboohr_create_time_off_request',
  'bamboohr_update_time_off_request',
]
const NOTES_OPERATIONS = ['bamboohr_list_time_off_requests', 'bamboohr_get_time_off_request']
const APPLICATION_ID_OPERATIONS = [
  'bamboohr_get_application',
  'bamboohr_update_application_status',
  'bamboohr_add_application_comment',
]
const COMMENT_OPERATIONS = [
  'bamboohr_add_time_off_request_comment',
  'bamboohr_add_application_comment',
]
const SORTED_ATS_OPERATIONS = ['bamboohr_list_jobs', 'bamboohr_list_applications']
const PAGE_OPERATIONS = [
  'bamboohr_list_time_off_requests',
  'bamboohr_list_whos_out',
  'bamboohr_query_dataset',
  'bamboohr_list_dataset_fields',
  'bamboohr_list_reports',
  'bamboohr_get_report',
]

export const BambooHRBlock: BlockConfig = {
  type: 'bamboohr',
  name: 'BambooHR',
  description: 'Read and update employees in BambooHR',
  longDescription:
    'Read, create, and update BambooHR employees and their job and status history, find recent changes, query reports and datasets, manage time off, employee files, and job applications. Start workflows when employees are created, updated, or deleted.',
  docsLink: 'https://docs.sim.ai/integrations/bamboohr',
  category: 'tools',
  integrationType: IntegrationType.HR,
  authMode: AuthMode.OAuth,
  bgColor: '#73C41D',
  icon: BambooHRIcon,
  canvasPresentation: {
    defaultTitle: 'BambooHR',
    sentences: {
      byOperation: {
        bamboohr_list_employees: ['List employees', { text: 'matching', field: 'filters' }],
        bamboohr_get_employee: [{ text: 'Read employee', field: 'employeeId', core: true }],
        bamboohr_create_employee: [
          { text: 'Create employee', field: 'firstName', core: true },
          { field: 'lastName' },
        ],
        bamboohr_update_employee: [{ text: 'Update employee', field: 'employeeId', core: true }],
        bamboohr_list_changed_employees: [
          { text: 'List employees changed since', field: 'since', core: true },
        ],
        bamboohr_get_table_rows: [
          { text: 'Read rows of', field: 'table', core: true },
          { text: 'for employee', field: 'employeeId' },
        ],
        bamboohr_create_table_row: [
          { text: 'Add a row to', field: 'table', core: true },
          { text: 'for employee', field: 'employeeId' },
        ],
        bamboohr_update_table_row: [
          { text: 'Update a row of', field: 'table', core: true },
          { text: 'for employee', field: 'employeeId' },
        ],
        bamboohr_delete_table_row: [
          { text: 'Delete a row of', field: 'table', core: true },
          { text: 'for employee', field: 'employeeId' },
        ],
        bamboohr_list_changed_table_rows: [
          { text: 'List rows of', field: 'table', core: true },
          { text: 'changed since', field: 'since' },
        ],
        bamboohr_get_directory: ['Read the company directory'],
        bamboohr_query_dataset: [
          { text: 'Query', field: 'dataset', core: true },
          { text: 'where', field: 'filter' },
        ],
        bamboohr_list_datasets: ['List datasets'],
        bamboohr_list_dataset_fields: [{ text: 'List fields of', field: 'dataset', core: true }],
        bamboohr_list_dataset_field_options: [
          { text: 'List the allowed values of', field: 'fields', core: true },
          { text: 'in', field: 'dataset', core: true },
        ],
        bamboohr_list_reports: ['List saved reports'],
        bamboohr_get_report: [{ text: 'Run report', field: 'reportId', core: true }],
        bamboohr_list_fields: ['List employee fields'],
        bamboohr_list_tables: ['List employee tables'],
        bamboohr_list_field_options: ['List the allowed values of every list field'],
        bamboohr_list_users: ['List users', { text: 'that are', field: 'userStatus' }],
        bamboohr_list_time_off_requests: [
          'List time off requests',
          { text: 'where', field: 'filter' },
        ],
        bamboohr_create_time_off_request: [
          { text: 'Request time off for employee', field: 'employeeId', core: true },
          { text: 'from', field: 'startDate', core: true },
          { text: 'to', field: 'endDate', core: true },
        ],
        bamboohr_get_time_off_request: [
          { text: 'Read time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_update_time_off_request: [
          { text: 'Update time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_approve_time_off_request: [
          { text: 'Approve time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_deny_time_off_request: [
          { text: 'Deny time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_cancel_time_off_request: [
          { text: 'Cancel time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_list_time_off_request_comments: [
          { text: 'List comments on time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_add_time_off_request_comment: [
          { text: 'Comment on time off request', field: 'timeOffRequestId', core: true },
        ],
        bamboohr_list_whos_out: [
          { text: "List who's out from", field: 'startDate', core: true },
          { text: 'to', field: 'endDate', core: true },
        ],
        bamboohr_get_time_off_balances: [
          { text: 'Read time off balances of employee', field: 'employeeId', core: true },
        ],
        bamboohr_list_time_off_types: ['List time off types'],
        bamboohr_list_employee_files: [
          { text: 'List files of employee', field: 'employeeId', core: true },
        ],
        bamboohr_get_employee_file: [
          { text: 'Download file', field: 'fileId', core: true },
          { text: 'of employee', field: 'employeeId' },
        ],
        bamboohr_upload_employee_file: [
          { text: 'Upload a file for employee', field: 'employeeId', core: true },
        ],
        bamboohr_list_jobs: ['List job openings', { text: 'in', field: 'statusGroups' }],
        bamboohr_list_applications: ['List applications', { text: 'for job', field: 'jobId' }],
        bamboohr_get_application: [
          { text: 'Read application', field: 'applicationId', core: true },
        ],
        bamboohr_update_application_status: [
          { text: 'Move application', field: 'applicationId', core: true },
          { text: 'to status', field: 'statusId' },
        ],
        bamboohr_add_application_comment: [
          { text: 'Comment on application', field: 'applicationId', core: true },
        ],
        bamboohr_list_applicant_statuses: ['List application statuses'],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Employees', id: 'bamboohr_list_employees' },
        { label: 'Get Employee', id: 'bamboohr_get_employee' },
        { label: 'Create Employee', id: 'bamboohr_create_employee' },
        { label: 'Update Employee', id: 'bamboohr_update_employee' },
        { label: 'List Changed Employees', id: 'bamboohr_list_changed_employees' },
        { label: 'Get Table Rows', id: 'bamboohr_get_table_rows' },
        { label: 'Create Table Row', id: 'bamboohr_create_table_row' },
        { label: 'Update Table Row', id: 'bamboohr_update_table_row' },
        { label: 'Delete Table Row', id: 'bamboohr_delete_table_row' },
        { label: 'List Changed Table Rows', id: 'bamboohr_list_changed_table_rows' },
        { label: 'Get Directory', id: 'bamboohr_get_directory' },
        { label: 'Query Dataset', id: 'bamboohr_query_dataset' },
        { label: 'List Datasets', id: 'bamboohr_list_datasets' },
        { label: 'List Dataset Fields', id: 'bamboohr_list_dataset_fields' },
        { label: 'List Dataset Field Options', id: 'bamboohr_list_dataset_field_options' },
        { label: 'List Reports', id: 'bamboohr_list_reports' },
        { label: 'Get Report', id: 'bamboohr_get_report' },
        { label: 'List Fields', id: 'bamboohr_list_fields' },
        { label: 'List Tables', id: 'bamboohr_list_tables' },
        { label: 'List Field Options', id: 'bamboohr_list_field_options' },
        { label: 'List Users', id: 'bamboohr_list_users' },
        { label: 'List Time Off Requests', id: 'bamboohr_list_time_off_requests' },
        { label: 'Get Time Off Request', id: 'bamboohr_get_time_off_request' },
        { label: 'Create Time Off Request', id: 'bamboohr_create_time_off_request' },
        { label: 'Update Time Off Request', id: 'bamboohr_update_time_off_request' },
        { label: 'Approve Time Off Request', id: 'bamboohr_approve_time_off_request' },
        { label: 'Deny Time Off Request', id: 'bamboohr_deny_time_off_request' },
        { label: 'Cancel Time Off Request', id: 'bamboohr_cancel_time_off_request' },
        {
          label: 'List Time Off Request Comments',
          id: 'bamboohr_list_time_off_request_comments',
        },
        { label: 'Add Time Off Request Comment', id: 'bamboohr_add_time_off_request_comment' },
        { label: "List Who's Out", id: 'bamboohr_list_whos_out' },
        { label: 'Get Time Off Balances', id: 'bamboohr_get_time_off_balances' },
        { label: 'List Time Off Types', id: 'bamboohr_list_time_off_types' },
        { label: 'List Employee Files', id: 'bamboohr_list_employee_files' },
        { label: 'Get Employee File', id: 'bamboohr_get_employee_file' },
        { label: 'Upload Employee File', id: 'bamboohr_upload_employee_file' },
        { label: 'List Jobs', id: 'bamboohr_list_jobs' },
        { label: 'List Applications', id: 'bamboohr_list_applications' },
        { label: 'Get Application', id: 'bamboohr_get_application' },
        { label: 'Update Application Status', id: 'bamboohr_update_application_status' },
        { label: 'Add Application Comment', id: 'bamboohr_add_application_comment' },
        { label: 'List Applicant Statuses', id: 'bamboohr_list_applicant_statuses' },
      ],
      value: () => 'bamboohr_list_employees',
    },
    {
      id: 'credential',
      title: 'BambooHR Account',
      type: 'oauth-input',
      serviceId: 'bamboohr',
      credentialKind: 'any',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      requiredScopes: getScopesForService('bamboohr'),
      placeholder: 'Select BambooHR account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'BambooHR Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'employeeId',
      title: 'Employee ID',
      type: 'short-input',
      placeholder: 'Enter the internal employee ID, like 123',
      condition: { field: 'operation', value: EMPLOYEE_ID_OPERATIONS },
      required: { field: 'operation', value: EMPLOYEE_ID_OPERATIONS },
    },
    {
      id: 'firstName',
      title: 'First Name',
      type: 'short-input',
      placeholder: 'Enter first name',
      condition: { field: 'operation', value: 'bamboohr_create_employee' },
      required: { field: 'operation', value: 'bamboohr_create_employee' },
    },
    {
      id: 'lastName',
      title: 'Last Name',
      type: 'short-input',
      placeholder: 'Enter last name',
      condition: { field: 'operation', value: 'bamboohr_create_employee' },
      required: { field: 'operation', value: 'bamboohr_create_employee' },
    },
    {
      id: 'table',
      title: 'Table',
      canvasNoun: 'a table',
      type: 'short-input',
      placeholder: 'jobInfo or employmentStatus',
      condition: { field: 'operation', value: TABLE_OPERATIONS },
      required: { field: 'operation', value: TABLE_OPERATIONS },
    },
    {
      id: 'rowId',
      title: 'Row ID',
      type: 'short-input',
      placeholder: 'Enter the row ID from Get Table Rows',
      condition: { field: 'operation', value: ROW_ID_OPERATIONS },
      required: { field: 'operation', value: ROW_ID_OPERATIONS },
    },
    {
      id: 'values',
      title: 'Values',
      type: 'code',
      language: 'json',
      placeholder: '{"workEmail": "ana@acme.com", "department": "Sales"}',
      condition: {
        field: 'operation',
        value: ['bamboohr_create_employee', ...VALUES_OPERATIONS],
      },
      required: { field: 'operation', value: VALUES_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object of BambooHR field names and values for an employee record or table row. Use dates in YYYY-MM-DD format. Return ONLY the JSON object.',
        placeholder: 'Describe the values to set...',
        generationType: 'json-object',
      },
    },
    {
      id: 'dataset',
      title: 'Dataset',
      type: 'short-input',
      placeholder: 'employee',
      condition: { field: 'operation', value: DATASET_OPERATIONS },
      required: { field: 'operation', value: DATASET_OPERATIONS },
    },
    {
      id: 'reportId',
      title: 'Report ID',
      type: 'short-input',
      placeholder: 'Enter the report ID from List Reports',
      condition: { field: 'operation', value: 'bamboohr_get_report' },
      required: { field: 'operation', value: 'bamboohr_get_report' },
    },
    {
      id: 'since',
      title: 'Changed Since',
      canvasNoun: 'a time',
      type: 'short-input',
      placeholder: '2026-01-31T00:00:00Z',
      condition: { field: 'operation', value: SINCE_OPERATIONS },
      required: { field: 'operation', value: SINCE_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an ISO 8601 UTC timestamp for the time described. Return ONLY the timestamp string.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'fields',
      title: 'Fields',
      type: 'short-input',
      placeholder: 'Enter field names, comma-separated',
      description:
        'Query Dataset and List Dataset Field Options take dataset field names from List Dataset Fields, such as jobInformationDepartment. Get Report takes its column names, and the other operations take employee field names from List Fields, such as workEmail. The values appear in run logs, so list only what you need. Left blank, Get Report returns every column saved in the report, and the other reads return a few work fields.',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_list_employees',
          'bamboohr_get_employee',
          'bamboohr_query_dataset',
          'bamboohr_get_directory',
          'bamboohr_get_report',
          'bamboohr_get_table_rows',
          'bamboohr_list_changed_table_rows',
          'bamboohr_list_dataset_field_options',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'bamboohr_get_employee',
          'bamboohr_query_dataset',
          'bamboohr_list_dataset_field_options',
        ],
      },
    },
    {
      id: 'filters',
      title: 'Filters',
      type: 'code',
      language: 'json',
      placeholder: '{"status": "active"}',
      description:
        'Text fields such as workEmail and names match any value that contains the text, so {"workEmail": "jo@acme.com"} also finds bojo@acme.com. Each filtered field that BambooHR can return comes back with the employee. Before a workflow acts on a match, such as ending employment, compare that field for an exact match.',
      condition: { field: 'operation', value: 'bamboohr_list_employees' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object of BambooHR employee filters, all of which must match, such as {"status": "active", "departmentName": "Sales"}. Text fields such as workEmail, displayName, and employeeNumber match any value that contains the text, case-insensitively, and each filtered field comes back with the employee, so a workflow must compare that field for an exact match before acting on a result. Return ONLY the JSON object.',
        placeholder: 'Describe the employees to find...',
        generationType: 'json-object',
      },
    },
    {
      id: 'optionFilters',
      title: 'Option Filters',
      type: 'code',
      language: 'json',
      placeholder:
        '{"match": "all", "filters": [{"field": "status", "operator": "includes", "value": ["Active"]}]}',
      condition: { field: 'operation', value: 'bamboohr_list_dataset_field_options' },
      mode: 'advanced',
    },
    {
      id: 'dependentFields',
      title: 'Dependent Fields',
      type: 'code',
      language: 'json',
      placeholder: '{"<requested field>": [{"field": "<other field>", "value": "<value>"}]}',
      condition: { field: 'operation', value: 'bamboohr_list_dataset_field_options' },
      mode: 'advanced',
    },
    {
      id: 'filter',
      title: 'Filter',
      type: 'short-input',
      placeholder: "status eq 'approved'",
      condition: {
        field: 'operation',
        value: [
          'bamboohr_query_dataset',
          'bamboohr_list_time_off_requests',
          'bamboohr_list_whos_out',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'userStatus',
      title: 'User Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Enabled', id: 'enabled' },
        { label: 'Disabled', id: 'disabled' },
      ],
      condition: { field: 'operation', value: 'bamboohr_list_users' },
      mode: 'advanced',
    },
    {
      id: 'changeType',
      title: 'Change Type',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Inserted', id: 'inserted' },
        { label: 'Updated', id: 'updated' },
        { label: 'Deleted', id: 'deleted' },
      ],
      condition: { field: 'operation', value: 'bamboohr_list_changed_employees' },
      mode: 'advanced',
    },
    {
      id: 'includeFuture',
      title: 'Include Future-Dated',
      type: 'switch',
      condition: { field: 'operation', value: FUTURE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'short-input',
      placeholder: 'lastName, -status',
      condition: { field: 'operation', value: 'bamboohr_list_employees' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Defaults to 250, up to 2500',
      condition: { field: 'operation', value: 'bamboohr_list_employees' },
      mode: 'advanced',
    },
    {
      id: 'after',
      title: 'Next Page Cursor',
      type: 'short-input',
      placeholder: 'nextCursor from the previous page',
      condition: { field: 'operation', value: 'bamboohr_list_employees' },
      mode: 'advanced',
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'short-input',
      placeholder: 'lastName asc',
      condition: {
        field: 'operation',
        value: ['bamboohr_query_dataset', 'bamboohr_list_time_off_requests'],
      },
      mode: 'advanced',
    },
    {
      id: 'timeOffRequestId',
      title: 'Time Off Request ID',
      type: 'short-input',
      placeholder: 'Enter the time off request ID',
      condition: { field: 'operation', value: TIME_OFF_REQUEST_ID_OPERATIONS },
      required: { field: 'operation', value: TIME_OFF_REQUEST_ID_OPERATIONS },
    },
    {
      id: 'categoryId',
      title: 'Time Off Category ID',
      type: 'short-input',
      placeholder: 'Enter the time off category ID',
      condition: { field: 'operation', value: TIME_OFF_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'bamboohr_create_time_off_request' },
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: '2026-04-01',
      condition: {
        field: 'operation',
        value: [...DATE_RANGE_OPERATIONS, 'bamboohr_update_time_off_request'],
      },
      required: { field: 'operation', value: DATE_RANGE_OPERATIONS },
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: '2026-04-03',
      condition: {
        field: 'operation',
        value: [...DATE_RANGE_OPERATIONS, 'bamboohr_update_time_off_request'],
      },
      required: { field: 'operation', value: DATE_RANGE_OPERATIONS },
    },
    {
      id: 'amount',
      title: 'Amount',
      type: 'short-input',
      placeholder: 'Total in the category unit, like 16',
      condition: { field: 'operation', value: 'bamboohr_create_time_off_request' },
    },
    {
      id: 'dailyAmounts',
      title: 'Daily Amounts',
      type: 'code',
      language: 'json',
      placeholder: '[{"date": "2026-04-01", "amount": 8}]',
      condition: { field: 'operation', value: TIME_OFF_WRITE_OPERATIONS },
    },
    {
      id: 'employeeNote',
      title: 'Note',
      type: 'long-input',
      placeholder: 'Optional note from the requester',
      condition: { field: 'operation', value: TIME_OFF_WRITE_OPERATIONS },
    },
    {
      id: 'clearEmployeeNote',
      title: 'Clear Note',
      type: 'switch',
      condition: { field: 'operation', value: 'bamboohr_update_time_off_request' },
      mode: 'advanced',
    },
    {
      id: 'managerNote',
      title: 'Note',
      type: 'long-input',
      placeholder: 'Optional note recorded on the request',
      condition: { field: 'operation', value: REVIEW_OPERATIONS },
    },
    {
      id: 'bypass',
      title: 'Bypass Approvers',
      type: 'switch',
      condition: { field: 'operation', value: REVIEW_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'includeNotes',
      title: 'Include Notes',
      type: 'switch',
      condition: { field: 'operation', value: NOTES_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'comment',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Enter the comment',
      condition: { field: 'operation', value: COMMENT_OPERATIONS },
      required: { field: 'operation', value: COMMENT_OPERATIONS },
    },
    {
      id: 'directReportsOnly',
      title: 'Direct Reports Only',
      type: 'switch',
      condition: { field: 'operation', value: 'bamboohr_list_whos_out' },
      mode: 'advanced',
    },
    {
      id: 'asOfDate',
      title: 'As Of',
      type: 'short-input',
      placeholder: 'Defaults to today',
      condition: { field: 'operation', value: 'bamboohr_get_time_off_balances' },
      mode: 'advanced',
    },
    {
      id: 'requestableOnly',
      title: 'Only Types I Can Request',
      type: 'switch',
      condition: { field: 'operation', value: 'bamboohr_list_time_off_types' },
      mode: 'advanced',
    },
    {
      id: 'fileId',
      title: 'File ID',
      type: 'short-input',
      placeholder: 'Enter the file ID from List Employee Files',
      condition: { field: 'operation', value: 'bamboohr_get_employee_file' },
      required: { field: 'operation', value: 'bamboohr_get_employee_file' },
    },
    {
      id: 'fileCategoryId',
      title: 'File Section ID',
      type: 'short-input',
      placeholder: 'Enter the section ID from List Employee Files',
      condition: { field: 'operation', value: 'bamboohr_upload_employee_file' },
      required: { field: 'operation', value: 'bamboohr_upload_employee_file' },
    },
    {
      id: 'uploadFile',
      title: 'File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload a file under 20 MB',
      mode: 'basic',
      multiple: false,
      condition: { field: 'operation', value: 'bamboohr_upload_employee_file' },
      required: { field: 'operation', value: 'bamboohr_upload_employee_file' },
    },
    {
      id: 'fileRef',
      title: 'File',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference a file from a previous block',
      mode: 'advanced',
      condition: { field: 'operation', value: 'bamboohr_upload_employee_file' },
      required: { field: 'operation', value: 'bamboohr_upload_employee_file' },
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Defaults to the file name',
      condition: { field: 'operation', value: 'bamboohr_upload_employee_file' },
      mode: 'advanced',
    },
    {
      id: 'share',
      title: 'Share With Employee',
      type: 'switch',
      condition: { field: 'operation', value: 'bamboohr_upload_employee_file' },
    },
    {
      id: 'statusGroups',
      title: 'Job Statuses',
      type: 'short-input',
      placeholder: 'Open, Draft',
      condition: { field: 'operation', value: 'bamboohr_list_jobs' },
      mode: 'advanced',
    },
    {
      id: 'jobId',
      title: 'Job ID',
      type: 'short-input',
      placeholder: 'Defaults to every job',
      condition: { field: 'operation', value: 'bamboohr_list_applications' },
      mode: 'advanced',
    },
    {
      id: 'applicationStatus',
      title: 'Application Statuses',
      type: 'short-input',
      placeholder: 'NEW, ACTIVE',
      condition: { field: 'operation', value: 'bamboohr_list_applications' },
      mode: 'advanced',
    },
    {
      id: 'searchString',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Enter search text',
      condition: { field: 'operation', value: 'bamboohr_list_applications' },
      mode: 'advanced',
    },
    {
      id: 'newSince',
      title: 'Applied After',
      type: 'short-input',
      placeholder: '2026-01-31 00:00:00',
      condition: { field: 'operation', value: 'bamboohr_list_applications' },
      mode: 'advanced',
    },
    {
      id: 'sortBy',
      title: 'Sort By',
      type: 'short-input',
      placeholder: 'Enter a sort field',
      condition: { field: 'operation', value: SORTED_ATS_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'sortOrder',
      title: 'Sort Order',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Ascending', id: 'ASC' },
        { label: 'Descending', id: 'DESC' },
      ],
      condition: { field: 'operation', value: SORTED_ATS_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'applicationId',
      title: 'Application ID',
      type: 'short-input',
      placeholder: 'Enter the application ID',
      condition: { field: 'operation', value: APPLICATION_ID_OPERATIONS },
      required: { field: 'operation', value: APPLICATION_ID_OPERATIONS },
    },
    {
      id: 'statusId',
      title: 'Status ID',
      type: 'short-input',
      placeholder: 'Enter the status ID from List Applicant Statuses',
      condition: { field: 'operation', value: 'bamboohr_update_application_status' },
      required: { field: 'operation', value: 'bamboohr_update_application_status' },
    },
    {
      id: 'includeDetails',
      title: 'Include Details',
      type: 'switch',
      condition: { field: 'operation', value: 'bamboohr_get_application' },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: 'Defaults to 1',
      condition: {
        field: 'operation',
        value: [...PAGE_OPERATIONS, 'bamboohr_list_applications'],
      },
      mode: 'advanced',
    },
    {
      id: 'pageSize',
      title: 'Page Size',
      type: 'short-input',
      placeholder: 'Enter items per page',
      condition: { field: 'operation', value: PAGE_OPERATIONS },
      mode: 'advanced',
    },
    ...getTrigger('bamboohr_employee_created').subBlocks,
    ...getTrigger('bamboohr_employee_updated').subBlocks,
    ...getTrigger('bamboohr_employee_deleted').subBlocks,
  ],
  tools: {
    access: [
      'bamboohr_list_employees',
      'bamboohr_get_employee',
      'bamboohr_create_employee',
      'bamboohr_update_employee',
      'bamboohr_list_changed_employees',
      'bamboohr_get_table_rows',
      'bamboohr_create_table_row',
      'bamboohr_update_table_row',
      'bamboohr_delete_table_row',
      'bamboohr_list_changed_table_rows',
      'bamboohr_get_directory',
      'bamboohr_query_dataset',
      'bamboohr_list_datasets',
      'bamboohr_list_dataset_fields',
      'bamboohr_list_dataset_field_options',
      'bamboohr_list_reports',
      'bamboohr_get_report',
      'bamboohr_list_fields',
      'bamboohr_list_tables',
      'bamboohr_list_field_options',
      'bamboohr_list_users',
      'bamboohr_list_time_off_requests',
      'bamboohr_get_time_off_request',
      'bamboohr_create_time_off_request',
      'bamboohr_update_time_off_request',
      'bamboohr_approve_time_off_request',
      'bamboohr_deny_time_off_request',
      'bamboohr_cancel_time_off_request',
      'bamboohr_list_time_off_request_comments',
      'bamboohr_add_time_off_request_comment',
      'bamboohr_list_whos_out',
      'bamboohr_get_time_off_balances',
      'bamboohr_list_time_off_types',
      'bamboohr_list_employee_files',
      'bamboohr_get_employee_file',
      'bamboohr_upload_employee_file',
      'bamboohr_list_jobs',
      'bamboohr_list_applications',
      'bamboohr_get_application',
      'bamboohr_update_application_status',
      'bamboohr_add_application_comment',
      'bamboohr_list_applicant_statuses',
    ],
    config: {
      tool: (params) => params.operation,
      /** Numbers are parsed only for the operation that shows them, so a stale value cannot fail another. */
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const isPaged = PAGE_OPERATIONS.includes(operation)
        const integer = { integer: true, min: 1 }
        return {
          ...params,
          file:
            operation === 'bamboohr_upload_employee_file'
              ? normalizeFileInput(params.file, { single: true })
              : undefined,
          amount:
            operation === 'bamboohr_create_time_off_request'
              ? parseOptionalNumberInput(params.amount, 'Amount', { min: 0 })
              : undefined,
          includeFuture: parseOptionalBooleanInput(params.includeFuture),
          includeNotes: parseOptionalBooleanInput(params.includeNotes),
          includeDetails: parseOptionalBooleanInput(params.includeDetails),
          bypass: parseOptionalBooleanInput(params.bypass),
          directReportsOnly: parseOptionalBooleanInput(params.directReportsOnly),
          requestableOnly: parseOptionalBooleanInput(params.requestableOnly),
          share: parseOptionalBooleanInput(params.share),
          clearEmployeeNote: parseOptionalBooleanInput(params.clearEmployeeNote),
          limit:
            operation === 'bamboohr_list_employees'
              ? parseOptionalNumberInput(params.limit, 'Limit', { ...integer, max: 2500 })
              : undefined,
          page:
            isPaged || operation === 'bamboohr_list_applications'
              ? parseOptionalNumberInput(params.page, 'Page', integer)
              : undefined,
          pageSize: isPaged
            ? parseOptionalNumberInput(
                params.pageSize,
                'Page Size',
                operation === 'bamboohr_list_whos_out'
                  ? { integer: true, min: 10, max: 100 }
                  : { ...integer, max: 1000 }
              )
            : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'BambooHR credential ID' },
    employeeId: { type: 'string', description: 'Internal employee ID' },
    firstName: { type: 'string', description: 'First name' },
    lastName: { type: 'string', description: 'Last name' },
    table: { type: 'string', description: 'Employee table name' },
    rowId: { type: 'string', description: 'Table row ID' },
    values: { type: 'json', description: 'Field values to set' },
    dataset: { type: 'string', description: 'Dataset name' },
    reportId: { type: 'string', description: 'Report ID' },
    since: { type: 'string', description: 'Only changes after this ISO 8601 timestamp' },
    fields: { type: 'string', description: 'Comma-separated fields to return' },
    filters: { type: 'json', description: 'Employee filters' },
    filter: { type: 'string', description: 'Filter expression' },
    optionFilters: { type: 'json', description: 'Filters that narrow the returned options' },
    dependentFields: { type: 'json', description: 'Values of the fields options depend on' },
    userStatus: { type: 'string', description: 'User status to list' },
    changeType: { type: 'string', description: 'Kind of change to list' },
    includeFuture: { type: 'boolean', description: 'Include future-dated values' },
    sort: { type: 'string', description: 'Employee sort fields' },
    limit: { type: 'number', description: 'Employees per page' },
    after: { type: 'string', description: 'Next page cursor' },
    orderBy: { type: 'string', description: 'Sort rules' },
    page: { type: 'number', description: 'Page number' },
    pageSize: { type: 'number', description: 'Items per page' },
    timeOffRequestId: { type: 'string', description: 'Time off request ID' },
    categoryId: { type: 'string', description: 'Time off category ID' },
    startDate: { type: 'string', description: 'First day (YYYY-MM-DD)' },
    endDate: { type: 'string', description: 'Last day (YYYY-MM-DD)' },
    amount: { type: 'number', description: 'Time off amount' },
    dailyAmounts: { type: 'json', description: 'Time off amount per day' },
    employeeNote: { type: 'string', description: "Requester's note" },
    clearEmployeeNote: { type: 'boolean', description: "Remove the requester's note" },
    managerNote: { type: 'string', description: "Approver's note" },
    bypass: { type: 'boolean', description: 'Act with permission to bypass approvers' },
    includeNotes: { type: 'boolean', description: 'Include time off notes' },
    directReportsOnly: { type: 'boolean', description: 'Only direct reports' },
    asOfDate: { type: 'string', description: 'Balance date' },
    requestableOnly: { type: 'boolean', description: 'Only requestable time off types' },
    fileId: { type: 'string', description: 'Employee file ID' },
    fileCategoryId: { type: 'string', description: 'Employee file section ID' },
    file: { type: 'json', description: 'File to upload' },
    fileName: { type: 'string', description: 'Uploaded file name' },
    share: { type: 'boolean', description: 'Share the file with the employee' },
    statusGroups: { type: 'string', description: 'Job status groups' },
    jobId: { type: 'string', description: 'Job ID' },
    applicationStatus: { type: 'string', description: 'Application status groups' },
    searchString: { type: 'string', description: 'Application search text' },
    newSince: { type: 'string', description: 'Only applications after this time' },
    sortBy: { type: 'string', description: 'Sort field' },
    sortOrder: { type: 'string', description: 'ASC or DESC' },
    applicationId: { type: 'string', description: 'Application ID' },
    statusId: { type: 'string', description: 'Application status ID' },
    includeDetails: { type: 'boolean', description: 'Include application details' },
    comment: { type: 'string', description: 'Comment text' },
  },
  outputs: {
    employeeId: {
      type: 'string',
      description: 'Internal employee ID',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_create_employee',
          'bamboohr_create_table_row',
          'bamboohr_delete_table_row',
          'bamboohr_get_employee',
          'bamboohr_update_employee',
          'bamboohr_update_table_row',
        ],
      },
    },
    employee: {
      type: 'json',
      description: 'Requested employee fields, by name',
      condition: { field: 'operation', value: 'bamboohr_get_employee' },
    },
    missingFields: {
      type: 'json',
      description: 'Requested fields BambooHR did not return',
      condition: {
        field: 'operation',
        value: ['bamboohr_get_directory', 'bamboohr_get_employee', 'bamboohr_get_report'],
      },
    },
    employees: {
      type: 'json',
      description:
        'List Employees: employeeId, firstName, lastName, preferredName, jobTitleName, status, fields, restrictedFields. List Changed Table Rows: employeeId, lastChanged, rows. Get Directory: keyed by the company directory fields',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_get_directory',
          'bamboohr_list_changed_table_rows',
          'bamboohr_list_employees',
        ],
      },
    },
    total: {
      type: 'number',
      description: 'Employees matching the filters',
      condition: { field: 'operation', value: 'bamboohr_list_employees' },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor for the next page of employees',
      condition: { field: 'operation', value: 'bamboohr_list_employees' },
    },
    latest: {
      type: 'string',
      description: 'Time of the newest change',
      condition: { field: 'operation', value: 'bamboohr_list_changed_employees' },
    },
    changes: {
      type: 'json',
      description: 'Changes (employeeId, action, lastChanged)',
      condition: { field: 'operation', value: 'bamboohr_list_changed_employees' },
    },
    table: {
      type: 'string',
      description: 'Table that was written',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_create_table_row',
          'bamboohr_delete_table_row',
          'bamboohr_update_table_row',
        ],
      },
    },
    rowId: {
      type: 'string',
      description: 'Deleted table row ID',
      condition: { field: 'operation', value: 'bamboohr_delete_table_row' },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the table row was deleted',
      condition: { field: 'operation', value: 'bamboohr_delete_table_row' },
    },
    rows: {
      type: 'json',
      description: 'Table or report rows, or dataset rows (fields, restrictedFields)',
      condition: {
        field: 'operation',
        value: ['bamboohr_get_report', 'bamboohr_get_table_rows', 'bamboohr_query_dataset'],
      },
    },
    fields: {
      type: 'json',
      description: 'Field definitions',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_get_directory',
          'bamboohr_get_report',
          'bamboohr_list_dataset_fields',
          'bamboohr_list_fields',
        ],
      },
    },
    tables: {
      type: 'json',
      description: 'Employee tables (alias, fields)',
      condition: { field: 'operation', value: 'bamboohr_list_tables' },
    },
    lists: {
      type: 'json',
      description: 'List fields (fieldId, name, alias, multiple, options)',
      condition: { field: 'operation', value: 'bamboohr_list_field_options' },
    },
    options: {
      type: 'json',
      description: 'Allowed dataset field values by field (id, value)',
      condition: { field: 'operation', value: 'bamboohr_list_dataset_field_options' },
    },
    datasets: {
      type: 'json',
      description: 'Datasets (name, label)',
      condition: { field: 'operation', value: 'bamboohr_list_datasets' },
    },
    reports: {
      type: 'json',
      description: 'Saved reports (id, name)',
      condition: { field: 'operation', value: 'bamboohr_list_reports' },
    },
    users: {
      type: 'json',
      description: 'Users (id, employeeId, firstName, lastName, email, status, lastLogin)',
      condition: { field: 'operation', value: 'bamboohr_list_users' },
    },
    pagination: {
      type: 'json',
      description: 'Page position (page, totalPages, totalItems)',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_get_report',
          'bamboohr_list_dataset_fields',
          'bamboohr_list_reports',
          'bamboohr_list_time_off_requests',
          'bamboohr_list_whos_out',
          'bamboohr_query_dataset',
        ],
      },
    },
    request: {
      type: 'json',
      description:
        'Time off request (id, employeeId, categoryId, startDate, endDate, amount, unit, status, requestedAt, statusUpdatedAt)',
      condition: {
        field: 'operation',
        value: [
          'bamboohr_approve_time_off_request',
          'bamboohr_cancel_time_off_request',
          'bamboohr_create_time_off_request',
          'bamboohr_deny_time_off_request',
          'bamboohr_get_time_off_request',
          'bamboohr_update_time_off_request',
        ],
      },
    },
    requests: {
      type: 'json',
      description: 'Time off requests, shaped like request',
      condition: { field: 'operation', value: 'bamboohr_list_time_off_requests' },
    },
    comments: {
      type: 'json',
      description: 'Time off request comments (id, employeeId, comment, createdAt)',
      condition: { field: 'operation', value: 'bamboohr_list_time_off_request_comments' },
    },
    comment: {
      type: 'json',
      description: 'Added time off request comment (id, employeeId, comment, createdAt)',
      condition: { field: 'operation', value: 'bamboohr_add_time_off_request_comment' },
    },
    entries: {
      type: 'json',
      description: "Who's out (id, employeeId, displayName, timeOffTypeId, start, end)",
      condition: { field: 'operation', value: 'bamboohr_list_whos_out' },
    },
    balances: {
      type: 'json',
      description:
        'Balances (timeOffTypeId, name, units, balance, usedYearToDate, policyType, asOf)',
      condition: { field: 'operation', value: 'bamboohr_get_time_off_balances' },
    },
    types: {
      type: 'json',
      description: 'Time off types (id, name, units, source)',
      condition: { field: 'operation', value: 'bamboohr_list_time_off_types' },
    },
    categories: {
      type: 'json',
      description: 'File sections (id, name, canUploadFiles, files)',
      condition: { field: 'operation', value: 'bamboohr_list_employee_files' },
    },
    file: {
      type: 'file',
      description: 'Downloaded employee file',
      condition: { field: 'operation', value: 'bamboohr_get_employee_file' },
    },
    fileId: {
      type: 'string',
      description: 'Uploaded file ID',
      condition: { field: 'operation', value: 'bamboohr_upload_employee_file' },
    },
    jobs: {
      type: 'json',
      description: 'Job openings',
      condition: { field: 'operation', value: 'bamboohr_list_jobs' },
    },
    applications: {
      type: 'json',
      description: 'Applications',
      condition: { field: 'operation', value: 'bamboohr_list_applications' },
    },
    nextPage: {
      type: 'number',
      description: 'Next page of applications',
      condition: { field: 'operation', value: 'bamboohr_list_applications' },
    },
    application: {
      type: 'json',
      description: 'Application',
      condition: { field: 'operation', value: 'bamboohr_get_application' },
    },
    applicationId: {
      type: 'string',
      description: 'Application ID',
      condition: {
        field: 'operation',
        value: ['bamboohr_add_application_comment', 'bamboohr_update_application_status'],
      },
    },
    statusId: {
      type: 'string',
      description: 'Application status ID',
      condition: { field: 'operation', value: 'bamboohr_update_application_status' },
    },
    commentId: {
      type: 'string',
      description: 'Added application comment ID',
      condition: { field: 'operation', value: 'bamboohr_add_application_comment' },
    },
    statuses: {
      type: 'json',
      description: 'Application statuses (id, code, name, enabled)',
      condition: { field: 'operation', value: 'bamboohr_list_applicant_statuses' },
    },
    eventType: { type: 'string', description: 'Trigger event, such as employee.updated' },
    timestamp: { type: 'string', description: 'When the trigger event happened' },
    companyId: { type: 'string', description: 'BambooHR company the trigger event is from' },
    changedFields: { type: 'json', description: 'Watched fields that changed' },
    payload: { type: 'json', description: 'Complete trigger payload' },
  },
  triggers: {
    enabled: true,
    available: [
      'bamboohr_employee_created',
      'bamboohr_employee_updated',
      'bamboohr_employee_deleted',
    ],
  },
}

export const BambooHRBlockMeta = {
  tags: ['hiring', 'automation'],
  url: 'https://www.bamboohr.com',
  templates: [
    {
      icon: BambooHRIcon,
      title: 'BambooHR new-hire onboarding',
      prompt:
        'Build a workflow triggered when an employee is created in BambooHR that creates their Okta account, adds them to the groups for their department, and posts a welcome message with their start date in Slack.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
      alsoIntegrations: ['okta', 'slack'],
    },
    {
      icon: BambooHRIcon,
      title: 'BambooHR offboarding handoff',
      prompt:
        'Create a workflow triggered when a BambooHR employee record changes to terminated that opens an IT offboarding ticket in Jira with the employee, manager, and last day, and notifies the manager in Slack.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise'],
      alsoIntegrations: ['jira', 'slack'],
    },
    {
      icon: BambooHRIcon,
      title: 'BambooHR weekly who-is-out digest',
      prompt:
        'Build a scheduled Monday workflow that lists who is out in BambooHR this week, groups the list by department, and posts the digest to a team Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['hr', 'team'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: BambooHRIcon,
      title: 'BambooHR headcount table sync',
      prompt:
        'Create a scheduled workflow that lists employees changed in BambooHR since the last run, reads their department, job title, and manager, and keeps a headcount table up to date.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['hr', 'sync'],
    },
    {
      icon: BambooHRIcon,
      title: 'BambooHR time off approval helper',
      prompt:
        'Build a scheduled daily workflow that lists pending BambooHR time off requests, checks each employee balance and who else is out on those dates, and sends the manager a summary with a recommendation by email.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['hr', 'automation'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: BambooHRIcon,
      title: 'BambooHR applicant screening',
      prompt:
        'Create a scheduled workflow that lists new BambooHR job applications, compares each one with the job opening, and adds a comment to the application with a short fit summary for the recruiter.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
    },
    {
      icon: BambooHRIcon,
      title: 'BambooHR employee document filing',
      prompt:
        'Build a workflow that takes a signed document and an employee name, finds the employee in BambooHR, uploads the document to the right section of their employee files, and confirms where it was saved.',
      modules: ['files', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['hr', 'automation'],
    },
  ],
  skills: [
    {
      name: 'look-up-employee',
      description: 'Find a BambooHR employee and read their job, department, and manager.',
      content:
        '# Look Up Employee\n\nFind an employee in BambooHR and summarize their role.\n\n## Steps\n1. Run Get Directory or List Employees to find the employee and their internal employee ID.\n2. Run Get Employee with that ID and the fields you need, such as jobTitle, department, and supervisor.\n3. Run Get Table Rows on the jobInfo table when the history of their role matters.\n\n## Output\nThe employee name and ID, current job title, department, and manager, plus recent job changes when asked.',
    },
    {
      name: 'review-time-off',
      description: 'Review pending BambooHR time off requests and approve or deny them.',
      content:
        "# Review Time Off\n\nWork through pending time off requests in BambooHR.\n\n## Steps\n1. Run List Time Off Requests filtered to requested status for the date range.\n2. For each request, run Get Time Off Balances for the employee and List Who's Out for the same dates to check team coverage.\n3. Run Approve Time Off Request or Deny Time Off Request only when the decision is clear, and add a note explaining it.\n\n## Output\nA list of requests with employee, dates, balance, and the decision taken or recommended.",
    },
    {
      name: 'record-job-change',
      description: 'Record a promotion, transfer, or new manager in BambooHR.',
      content:
        '# Record Job Change\n\nAdd a job change to an employee in BambooHR.\n\n## Steps\n1. Find the employee with List Employees or Get Directory to get their internal employee ID.\n2. Run Get Table Rows on the jobInfo table to see their current job title, department, and manager.\n3. Run Create Table Row on the jobInfo table with the effective date and the new values.\n\n## Output\nConfirm the employee, the effective date, and the old and new values.',
    },
  ],
} as const satisfies BlockMeta
