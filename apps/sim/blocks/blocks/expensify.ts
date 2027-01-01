import { ExpensifyIcon } from '@/components/icons'
import {
  AuthMode,
  type BlockConfig,
  type BlockMeta,
  type BlockToolParamsContext,
  IntegrationType,
} from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation } from '@/blocks/utils'

const DATE_WAND = {
  enabled: true,
  generationType: 'timestamp',
  prompt: 'Generate a date in yyyy-mm-dd format. Return ONLY the date, such as 2026-01-31.',
  placeholder: 'Describe the date (e.g., "first day of last month")...',
} as const

const ROLE_OPTIONS = [
  { label: 'Not set', id: '' },
  { label: 'Member (user)', id: 'user' },
  { label: 'Auditor', id: 'auditor' },
  { label: 'Workspace admin', id: 'admin' },
  { label: 'Card admin', id: 'cardAdmin' },
  { label: 'Integration admin', id: 'integrationAdmin' },
  { label: 'Payments admin', id: 'paymentsAdmin' },
  { label: 'People admin', id: 'peopleAdmin' },
  { label: 'Approve only', id: 'approveOnly' },
  { label: 'Guest', id: 'guest' },
]

/** Expensify expense reports, policies, members, and exports through the Integration Server. */
export const ExpensifyBlock: BlockConfig = {
  type: 'expensify',
  name: 'Expensify',
  description:
    'Create expenses and reports, manage policies and members, and export Expensify data',
  longDescription:
    'Create expenses and expense reports in Expensify, mark approved reports as reimbursed, and export reports or company card reconciliations to CSV, Excel, JSON, text, or XML files you can download. Read and update policies: list them, read their categories, tags, report fields, tax rates, and members, create a policy, add or replace categories, tags, and report fields, and set tag approvers. Provision, update, and remove policy members from an employee list, with a dry run to preview the changes. Connects with an Expensify partner user ID and secret; some calls need admin rights or features Expensify must turn on for your account.',
  docsLink: 'https://docs.sim.ai/integrations/expensify',
  category: 'tools',
  integrationType: IntegrationType.Commerce,
  bgColor: '#03D47C',
  icon: ExpensifyIcon,
  authMode: AuthMode.OAuth,
  canvasPresentation: {
    defaultTitle: 'Expensify',
    sentences: {
      byOperation: {
        expensify_list_policies: ['List policies'],
        expensify_get_policy: [{ text: 'Read policy', field: 'policyIds', core: true }],
        expensify_create_policy: [{ text: 'Create policy', field: 'policyName', core: true }],
        expensify_update_policy: [
          { text: 'Update categories, tags, and report fields on', field: 'policyIds', core: true },
        ],
        expensify_update_tag_approvers: [
          { text: 'Set tag approvers on', field: 'policyId', core: true },
        ],
        expensify_update_employees: ['Update policy members'],
        expensify_create_expenses: [
          { text: 'Create expenses for', field: 'employeeEmail', core: true },
        ],
        expensify_create_report: [
          { text: 'Create report', field: 'title', core: true },
          { text: 'for', field: 'employeeEmail' },
        ],
        expensify_mark_reports_reimbursed: [
          'Mark reports reimbursed',
          { text: 'from', field: 'startDate' },
        ],
        expensify_export_reports: ['Export reports', { text: 'to', field: 'fileExtension' }],
        expensify_export_reconciliation: [
          { text: 'Export card reconciliation for', field: 'domain', core: true },
        ],
        expensify_download_file: [{ text: 'Download', field: 'fileName', core: true }],
        expensify_list_domain_cards: [{ text: 'List cards of', field: 'domain', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Policies', id: 'expensify_list_policies' },
        { label: 'Get Policy', id: 'expensify_get_policy' },
        { label: 'Create Policy', id: 'expensify_create_policy' },
        { label: 'Update Policy', id: 'expensify_update_policy' },
        { label: 'Update Tag Approvers', id: 'expensify_update_tag_approvers' },
        { label: 'Update Employees', id: 'expensify_update_employees' },
        { label: 'Create Expenses', id: 'expensify_create_expenses' },
        { label: 'Create Report', id: 'expensify_create_report' },
        { label: 'Mark Reports Reimbursed', id: 'expensify_mark_reports_reimbursed' },
        { label: 'Export Reports', id: 'expensify_export_reports' },
        { label: 'Export Card Reconciliation', id: 'expensify_export_reconciliation' },
        { label: 'Download Export File', id: 'expensify_download_file' },
        { label: 'List Domain Cards', id: 'expensify_list_domain_cards' },
      ],
      value: () => 'expensify_list_policies',
    },
    {
      id: 'credential',
      title: 'Expensify Account',
      type: 'oauth-input',
      serviceId: 'expensify',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Expensify credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Expensify Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'adminOnly',
      title: 'Only policies I administer',
      type: 'switch',
      condition: { field: 'operation', value: 'expensify_list_policies' },
      mode: 'advanced',
    },
    {
      id: 'policyIds',
      title: 'Policy IDs',
      type: 'short-input',
      placeholder: 'Policy ID, or several separated by commas',
      condition: {
        field: 'operation',
        value: ['expensify_get_policy', 'expensify_update_policy'],
      },
      required: { field: 'operation', value: ['expensify_get_policy', 'expensify_update_policy'] },
    },
    {
      id: 'fields',
      title: 'Fields',
      type: 'short-input',
      placeholder: 'categories, reportFields, tags, tax, employees (defaults to all)',
      condition: { field: 'operation', value: 'expensify_get_policy' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Pick the Expensify policy fields the user wants from: categories, reportFields, tags, tax, employees. Return ONLY the comma-separated field names, such as categories,tags.',
        placeholder: 'Describe what to read about the policy...',
      },
    },
    {
      id: 'userEmail',
      title: 'As User',
      type: 'short-input',
      placeholder: 'Email of a user you have third-party access to',
      condition: {
        field: 'operation',
        value: ['expensify_list_policies', 'expensify_get_policy'],
      },
      mode: 'advanced',
    },
    {
      id: 'policyName',
      title: 'Policy Name',
      type: 'short-input',
      placeholder: 'Enter the policy name',
      condition: { field: 'operation', value: 'expensify_create_policy' },
      required: { field: 'operation', value: 'expensify_create_policy' },
    },
    {
      id: 'plan',
      title: 'Plan',
      type: 'dropdown',
      options: [
        { label: 'Team', id: 'team' },
        { label: 'Corporate', id: 'corporate' },
      ],
      value: () => 'team',
      condition: { field: 'operation', value: 'expensify_create_policy' },
    },
    {
      id: 'categories',
      title: 'Categories',
      type: 'code',
      language: 'json',
      placeholder: '[{ "name": "Travel", "enabled": true, "glCode": "6100" }]',
      condition: { field: 'operation', value: 'expensify_update_policy' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of Expensify categories. Each object needs "name" (string) and "enabled" (boolean), and may set "glCode", "payrollCode", "commentHint" (strings), "areCommentsRequired" (boolean), and "maxExpenseAmount" (integer cents). Return ONLY the JSON array.',
        placeholder: 'Describe the categories to add or update...',
      },
    },
    {
      id: 'categoriesAction',
      title: 'Categories Action',
      type: 'dropdown',
      options: [
        { label: 'Merge with existing categories', id: 'merge' },
        { label: 'Replace all categories', id: 'replace' },
      ],
      value: () => 'merge',
      condition: { field: 'operation', value: 'expensify_update_policy' },
      mode: 'advanced',
    },
    {
      id: 'tags',
      title: 'Tags',
      type: 'code',
      language: 'json',
      placeholder:
        '[{ "name": "Department", "tags": [{ "name": "Engineering", "glCode": "100" }] }]',
      condition: { field: 'operation', value: 'expensify_update_policy' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of Expensify tag levels. Each level has "name" (string), optional "setRequired" (boolean), and "tags": an array of objects with "name" (string) and optional "enabled" (boolean) and "glCode" (string). Use one level for a single tag list. Return ONLY the JSON array.',
        placeholder: 'Describe the tags (this replaces the policy’s tags)...',
      },
    },
    {
      id: 'reportFields',
      title: 'Report Fields',
      type: 'code',
      language: 'json',
      placeholder: '[{ "name": "Project", "type": "dropdown", "values": ["Alpha", "Beta"] }]',
      condition: { field: 'operation', value: 'expensify_update_policy' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of Expensify report fields. Each object has "name" (string), "type" ("text", "dropdown", or "date"), optional "defaultValue" (string), and, for a dropdown, "values": an array of strings. Return ONLY the JSON array.',
        placeholder: 'Describe the report fields to add or update...',
      },
    },
    {
      id: 'reportFieldsAction',
      title: 'Report Fields Action',
      type: 'dropdown',
      options: [
        { label: 'Merge with existing report fields', id: 'merge' },
        { label: 'Replace all report fields', id: 'replace' },
      ],
      value: () => 'merge',
      condition: { field: 'operation', value: 'expensify_update_policy' },
      mode: 'advanced',
    },
    {
      id: 'policyId',
      title: 'Policy ID',
      type: 'short-input',
      placeholder: 'Enter the policy ID',
      condition: {
        field: 'operation',
        value: ['expensify_update_tag_approvers', 'expensify_create_report'],
      },
      required: {
        field: 'operation',
        value: ['expensify_update_tag_approvers', 'expensify_create_report'],
      },
    },
    {
      id: 'tagApprovers',
      title: 'Tag Approvers',
      type: 'code',
      language: 'json',
      placeholder: '[{ "name": "Travel", "approver": "manager@example.com" }]',
      condition: { field: 'operation', value: 'expensify_update_tag_approvers' },
      required: { field: 'operation', value: 'expensify_update_tag_approvers' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of Expensify tag approvers. Each object has "name" (an existing tag name) and "approver" (the approver’s email, or "" to clear it). Return ONLY the JSON array.',
        placeholder: 'Describe who approves each tag...',
      },
    },
    {
      id: 'employees',
      title: 'Employees',
      type: 'code',
      language: 'json',
      placeholder:
        '[{ "employeeEmail": "jane@example.com", "managerEmail": "lee@example.com", "policyID": "0123456789ABCDEF", "employeeID": "1001" }]',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      required: { field: 'operation', value: 'expensify_update_employees' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of employees for the Expensify Advanced Employee Updater. Each object needs "employeeEmail", "managerEmail", "policyID", and "employeeID" (a constant external ID), and may set "firstName", "lastName", "role" (user, auditor, admin, cardAdmin, integrationAdmin, paymentsAdmin, peopleAdmin, approveOnly, or guest), "approvesTo", "approvalLimit" (integer), "overLimitApprover", "additionalPolicyIDs" (array), "customField1", "customField2", "workerStatus", "isTerminated" (boolean), and "defaultTags" (array). Return ONLY the JSON array.',
        placeholder: 'Describe the employees to add, update, or remove...',
      },
    },
    {
      id: 'dryRun',
      title: 'Dry run (preview changes only)',
      type: 'switch',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    {
      id: 'setEmployeePrimaryPolicy',
      title: 'Set Primary Policy',
      type: 'dropdown',
      options: [
        { label: 'Never (default)', id: 'none' },
        { label: 'For new employees', id: 'new_employees' },
        { label: 'For all employees', id: 'all_employees' },
      ],
      value: () => 'none',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'shouldFixApprovalChains',
      title: 'Invite Managers to Approval Policies',
      type: 'dropdown',
      options: [
        { label: 'Default (yes)', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'fixFirstLevelManagersOnly',
      title: 'Invite direct managers only',
      type: 'switch',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'isPartialData',
      title: 'List holds only some employees',
      type: 'switch',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'shouldSkipNotificationEmail',
      title: 'Do not email invited employees',
      type: 'switch',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'defaultAdditionalPolicyIDRole',
      title: 'Default Role on Additional Policies',
      type: 'dropdown',
      options: ROLE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'defaultCrossPolicyApproverRole',
      title: 'Default Role of Added Approvers',
      type: 'dropdown',
      options: ROLE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'terminatedGracePeriodDays',
      title: 'Termination Grace Period (days)',
      type: 'short-input',
      placeholder: '0 to 90; defaults to 0 (remove at once)',
      condition: { field: 'operation', value: 'expensify_update_employees' },
      mode: 'advanced',
    },
    {
      id: 'employeeEmail',
      title: 'Employee Email',
      type: 'short-input',
      placeholder: 'Email of the Expensify account',
      condition: {
        field: 'operation',
        value: ['expensify_create_expenses', 'expensify_create_report'],
      },
      required: {
        field: 'operation',
        value: ['expensify_create_expenses', 'expensify_create_report'],
      },
    },
    {
      id: 'expenses',
      title: 'Expenses',
      type: 'code',
      language: 'json',
      placeholder:
        '[{ "merchant": "Delta", "created": "2026-01-15", "amount": 42000, "currency": "USD", "category": "Travel" }]',
      condition: { field: 'operation', value: 'expensify_create_expenses' },
      required: { field: 'operation', value: 'expensify_create_expenses' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of Expensify expenses. Each object needs "merchant" (string), "created" (yyyy-mm-dd), "amount" (integer cents, such as 1234 for 12.34), and "currency" (three-letter code), and may set "category", "tag", "comment", "externalID", "reportID", "policyID" (strings), "billable", "reimbursable" (booleans), and "tax" ({ "rateID": string, "amount": integer cents }). Return ONLY the JSON array.',
        placeholder: 'Describe the expenses to create...',
      },
    },
    {
      id: 'title',
      title: 'Report Title',
      type: 'short-input',
      placeholder: 'Enter the report title',
      condition: { field: 'operation', value: 'expensify_create_report' },
      required: { field: 'operation', value: 'expensify_create_report' },
    },
    {
      id: 'reportExpenses',
      title: 'Report Expenses',
      type: 'code',
      language: 'json',
      placeholder:
        '[{ "merchant": "Delta", "date": "2026-01-15", "amount": 42000, "currency": "USD" }]',
      condition: { field: 'operation', value: 'expensify_create_report' },
      required: { field: 'operation', value: 'expensify_create_report' },
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON array of expenses for an Expensify report. Each object has "merchant" (string), "date" (yyyy-mm-dd), "amount" (integer cents, such as 1234 for 12.34), and "currency" (three-letter code). Return ONLY the JSON array.',
        placeholder: 'Describe the expenses on the report...',
      },
    },
    {
      id: 'reportFieldValues',
      title: 'Report Field Values',
      type: 'code',
      language: 'json',
      placeholder: '{ "reason_of_trip": "Customer visit" }',
      condition: { field: 'operation', value: 'expensify_create_report' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt:
          'Generate a JSON object of Expensify report field values, keyed by report field name with every non-alphanumeric character replaced by an underscore. Return ONLY the JSON object.',
        placeholder: 'Describe the report field values...',
      },
    },
    {
      id: 'reportIds',
      title: 'Report IDs',
      type: 'short-input',
      placeholder: 'Comma-separated report IDs, or leave empty to use dates',
      condition: {
        field: 'operation',
        value: ['expensify_mark_reports_reimbursed', 'expensify_export_reports'],
      },
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'example.com',
      condition: {
        field: 'operation',
        value: ['expensify_list_domain_cards', 'expensify_export_reconciliation'],
      },
      required: {
        field: 'operation',
        value: ['expensify_list_domain_cards', 'expensify_export_reconciliation'],
      },
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'yyyy-mm-dd',
      condition: {
        field: 'operation',
        value: [
          'expensify_mark_reports_reimbursed',
          'expensify_export_reports',
          'expensify_export_reconciliation',
        ],
      },
      required: { field: 'operation', value: 'expensify_export_reconciliation' },
      wandConfig: DATE_WAND,
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'yyyy-mm-dd',
      condition: {
        field: 'operation',
        value: [
          'expensify_mark_reports_reimbursed',
          'expensify_export_reports',
          'expensify_export_reconciliation',
        ],
      },
      required: { field: 'operation', value: 'expensify_export_reconciliation' },
      wandConfig: DATE_WAND,
    },
    {
      id: 'paymentSource',
      title: 'Payment Source',
      type: 'short-input',
      placeholder: 'Where the payment was made, such as ADP',
      condition: { field: 'operation', value: 'expensify_mark_reports_reimbursed' },
      mode: 'advanced',
    },
    {
      id: 'fileExtension',
      title: 'File Format',
      type: 'dropdown',
      options: [
        { label: 'CSV', id: 'csv' },
        { label: 'Excel (xlsx)', id: 'xlsx' },
        { label: 'Excel 97 (xls)', id: 'xls' },
        { label: 'JSON', id: 'json' },
        { label: 'Text', id: 'txt' },
        { label: 'XML (needs a template)', id: 'xml' },
      ],
      value: () => 'csv',
      condition: { field: 'operation', value: 'expensify_export_reports' },
    },
    {
      id: 'reconciliationFileExtension',
      title: 'File Format',
      type: 'dropdown',
      options: [
        { label: 'CSV', id: 'csv' },
        { label: 'JSON', id: 'json' },
        { label: 'Text', id: 'txt' },
        { label: 'XML (needs a template)', id: 'xml' },
      ],
      value: () => 'csv',
      condition: { field: 'operation', value: 'expensify_export_reconciliation' },
    },
    {
      id: 'cardScope',
      title: 'Card Transactions',
      type: 'dropdown',
      options: [
        { label: 'Unreported only', id: 'unreported' },
        { label: 'All', id: 'all' },
      ],
      value: () => 'unreported',
      condition: { field: 'operation', value: 'expensify_export_reconciliation' },
    },
    {
      id: 'feed',
      title: 'Card Feed',
      type: 'short-input',
      placeholder: 'Defaults to all feeds',
      condition: { field: 'operation', value: 'expensify_export_reconciliation' },
      mode: 'advanced',
    },
    {
      id: 'approvedAfter',
      title: 'Approved After',
      type: 'short-input',
      placeholder: 'yyyy-mm-dd',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
      wandConfig: DATE_WAND,
    },
    {
      id: 'reportStates',
      title: 'Report States',
      type: 'short-input',
      placeholder: 'Comma-separated: OPEN, SUBMITTED, APPROVED, REIMBURSED, ARCHIVED',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Pick the Expensify report states the user wants from: OPEN, SUBMITTED, APPROVED, REIMBURSED, ARCHIVED (the website calls them Open, Processing, Approved, Reimbursed, and Closed). Return ONLY the comma-separated states, such as APPROVED,REIMBURSED.',
        placeholder: 'Describe which reports to export...',
      },
    },
    {
      id: 'exportPolicyIds',
      title: 'Policy IDs',
      type: 'short-input',
      placeholder: 'Comma-separated policy IDs the reports must belong to',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'markedAsExported',
      title: 'Skip Reports Exported With Label',
      type: 'short-input',
      placeholder: 'Expensify Export',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'markAsExportedLabel',
      title: 'Mark Exported With Label',
      type: 'short-input',
      placeholder: 'Expensify Export',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Most reports to export',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'exportEmployeeEmail',
      title: 'Employee Email',
      type: 'short-input',
      placeholder: 'Export this account’s reports instead',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'fileBasename',
      title: 'File Name Prefix',
      type: 'short-input',
      placeholder: 'Defaults to export',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'template',
      title: 'Template',
      type: 'long-input',
      placeholder: 'FreeMarker template; defaults to one row per expense',
      dependsOn: ['operation'],
      condition: {
        field: 'operation',
        value: ['expensify_export_reports', 'expensify_export_reconciliation'],
      },
      mode: 'advanced',
    },
    {
      id: 'emailRecipients',
      title: 'Email Recipients',
      type: 'short-input',
      placeholder: 'Comma-separated emails',
      dependsOn: ['operation'],
      condition: {
        field: 'operation',
        value: [
          'expensify_update_employees',
          'expensify_export_reports',
          'expensify_export_reconciliation',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'emailMessage',
      title: 'Email Message',
      type: 'long-input',
      placeholder: 'Message sent with the link to the file',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'test',
      title: 'Test run (skip marking and email)',
      type: 'switch',
      condition: { field: 'operation', value: 'expensify_export_reports' },
      mode: 'advanced',
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'File name returned by the export',
      condition: { field: 'operation', value: 'expensify_download_file' },
      required: { field: 'operation', value: 'expensify_download_file' },
    },
    {
      id: 'fileSystem',
      title: 'Made By',
      type: 'dropdown',
      options: [
        { label: 'Export Reports', id: 'integrationServer' },
        { label: 'Export Card Reconciliation', id: 'reconciliation' },
      ],
      value: () => 'integrationServer',
      condition: { field: 'operation', value: 'expensify_download_file' },
    },
  ],
  tools: {
    access: [
      'expensify_list_policies',
      'expensify_get_policy',
      'expensify_create_policy',
      'expensify_update_policy',
      'expensify_update_tag_approvers',
      'expensify_update_employees',
      'expensify_create_expenses',
      'expensify_create_report',
      'expensify_mark_reports_reimbursed',
      'expensify_export_reports',
      'expensify_export_reconciliation',
      'expensify_download_file',
      'expensify_list_domain_cards',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context?: BlockToolParamsContext) => {
        switch (mapperOperation(params, context)) {
          case 'expensify_create_report':
            return {
              expenses: blockFieldOrToolArg(context, params.reportExpenses, params.expenses),
              reportFields: blockFieldOrToolArg(
                context,
                params.reportFieldValues,
                params.reportFields
              ),
            }
          case 'expensify_export_reports':
            return {
              policyIds: blockFieldOrToolArg(context, params.exportPolicyIds, params.policyIds),
              employeeEmail: blockFieldOrToolArg(
                context,
                params.exportEmployeeEmail,
                params.employeeEmail
              ),
            }
          case 'expensify_export_reconciliation':
            return {
              fileExtension: blockFieldOrToolArg(
                context,
                params.reconciliationFileExtension,
                params.fileExtension
              ),
            }
          default:
            return {}
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Expensify credential ID' },
    adminOnly: { type: 'boolean', description: 'Only list policies the account administers' },
    policyIds: { type: 'string', description: 'Comma-separated policy IDs' },
    fields: { type: 'string', description: 'Comma-separated policy fields to return' },
    userEmail: { type: 'string', description: 'User to read policies as' },
    policyName: { type: 'string', description: 'Name of the new policy' },
    plan: { type: 'string', description: 'Policy plan: team or corporate' },
    categories: { type: 'json', description: 'Categories to add or update' },
    categoriesAction: { type: 'string', description: 'merge or replace' },
    tags: { type: 'json', description: 'Tag levels that replace the policy’s tags' },
    reportFields: { type: 'json', description: 'Report fields to add or update' },
    reportFieldsAction: { type: 'string', description: 'merge or replace' },
    policyId: { type: 'string', description: 'Policy ID' },
    tagApprovers: { type: 'json', description: 'Tag names and their approvers' },
    employees: { type: 'json', description: 'Employees to add, update, or remove' },
    dryRun: { type: 'boolean', description: 'Preview the employee changes only' },
    setEmployeePrimaryPolicy: { type: 'string', description: 'When to set the primary policy' },
    shouldFixApprovalChains: {
      type: 'string',
      description: 'Invite managers to the policies where they approve (true or false)',
    },
    fixFirstLevelManagersOnly: { type: 'boolean', description: 'Invite direct managers only' },
    isPartialData: { type: 'boolean', description: 'The list holds only some employees' },
    shouldSkipNotificationEmail: {
      type: 'boolean',
      description: 'Do not email invited employees',
    },
    defaultAdditionalPolicyIDRole: {
      type: 'string',
      description: 'Default role on additional policies',
    },
    defaultCrossPolicyApproverRole: {
      type: 'string',
      description: 'Default role of approvers added to other policies',
    },
    terminatedGracePeriodDays: {
      type: 'number',
      description: 'Days before removing terminated employees',
    },
    employeeEmail: { type: 'string', description: 'Email of the Expensify account' },
    expenses: { type: 'json', description: 'Expenses to create' },
    title: { type: 'string', description: 'Report title' },
    reportExpenses: { type: 'json', description: 'Expenses on the new report' },
    reportFieldValues: { type: 'json', description: 'Report field values of the new report' },
    reportIds: { type: 'string', description: 'Comma-separated report IDs' },
    domain: { type: 'string', description: 'Domain, such as example.com' },
    startDate: { type: 'string', description: 'Start date (yyyy-mm-dd)' },
    endDate: { type: 'string', description: 'End date (yyyy-mm-dd)' },
    paymentSource: { type: 'string', description: 'Where the payment was made' },
    fileExtension: { type: 'string', description: 'Export file format' },
    reconciliationFileExtension: {
      type: 'string',
      description: 'Reconciliation file format',
    },
    cardScope: { type: 'string', description: 'unreported or all card transactions' },
    feed: { type: 'string', description: 'Card feed' },
    approvedAfter: { type: 'string', description: 'Approved on or after (yyyy-mm-dd)' },
    reportStates: { type: 'string', description: 'Comma-separated report states' },
    exportPolicyIds: { type: 'string', description: 'Policy IDs the exported reports belong to' },
    markedAsExported: { type: 'string', description: 'Skip reports exported with this label' },
    markAsExportedLabel: { type: 'string', description: 'Label to mark exported reports with' },
    limit: { type: 'number', description: 'Most reports to export' },
    exportEmployeeEmail: { type: 'string', description: 'Account whose reports to export' },
    fileBasename: { type: 'string', description: 'Start of the export file name' },
    template: { type: 'string', description: 'FreeMarker export template' },
    emailRecipients: { type: 'string', description: 'Comma-separated emails to notify' },
    emailMessage: { type: 'string', description: 'Message of the export email' },
    test: { type: 'boolean', description: 'Skip marking and email after the export' },
    fileName: { type: 'string', description: 'Export file name to download' },
    fileSystem: { type: 'string', description: 'Which export made the file' },
  },
  outputs: {
    policies: {
      type: 'array',
      description: 'Policies (id, name, type, role, owner, outputCurrency)',
      condition: { field: 'operation', value: 'expensify_list_policies' },
    },
    policyDetails: {
      type: 'array',
      description:
        'One entry per policy (policyId, categories, tags, reportFields, tax, employees); a field not requested is null',
      condition: { field: 'operation', value: 'expensify_get_policy' },
    },
    policyId: {
      type: 'string',
      description: 'ID of the policy created or updated',
      condition: {
        field: 'operation',
        value: ['expensify_create_policy', 'expensify_update_tag_approvers'],
      },
    },
    policyName: {
      type: 'string',
      description: 'Name of the new policy',
      condition: { field: 'operation', value: 'expensify_create_policy' },
    },
    policyIds: {
      type: 'array',
      description: 'IDs of the policies updated',
      condition: { field: 'operation', value: 'expensify_update_policy' },
    },
    dryRun: {
      type: 'boolean',
      description: 'Whether this was a dry run that changed nothing',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    updatedEmployeesCount: {
      type: 'number',
      description: 'Employees updated, or that would be in a dry run',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    diff: {
      type: 'json',
      description: 'Emails invited (diffToAdd) and removed (diffToRemove), keyed by policy ID',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    securityGroupEmployeesMap: {
      type: 'json',
      description: 'Emails assigned to domain groups, keyed by domain group ID',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    skippedEmployees: {
      type: 'array',
      description: 'Employees that could not be updated (email, reason)',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    roleAdjustments: {
      type: 'array',
      description:
        'Memberships given another role (email, policyID, requestedRole, effectiveRole, reason)',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    skippedMemberships: {
      type: 'array',
      description: 'Memberships skipped (email, policyID, reason)',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    pendingRemovals: {
      type: 'array',
      description: 'Terminated employees not yet removed (email, policyID, removeAfter, reason)',
      condition: { field: 'operation', value: 'expensify_update_employees' },
    },
    transactions: {
      type: 'array',
      description: 'Expenses created (transactionId, amount, currency, merchant, created)',
      condition: { field: 'operation', value: 'expensify_create_expenses' },
    },
    reportId: {
      type: 'string',
      description: 'ID of the new report',
      condition: { field: 'operation', value: 'expensify_create_report' },
    },
    reportName: {
      type: 'string',
      description: 'Name of the new report',
      condition: { field: 'operation', value: 'expensify_create_report' },
    },
    reportIds: {
      type: 'array',
      description: 'IDs of the reports marked as reimbursed',
      condition: { field: 'operation', value: 'expensify_mark_reports_reimbursed' },
    },
    skippedReports: {
      type: 'array',
      description: 'Reports skipped because of their status (reportId, reason)',
      condition: { field: 'operation', value: 'expensify_mark_reports_reimbursed' },
    },
    failedReports: {
      type: 'array',
      description: 'Reports that failed to update (reportId, reason)',
      condition: { field: 'operation', value: 'expensify_mark_reports_reimbursed' },
    },
    fileName: {
      type: 'string',
      description: 'Name of the generated file, for Download Export File',
      condition: {
        field: 'operation',
        value: ['expensify_export_reports', 'expensify_export_reconciliation'],
      },
    },
    file: {
      type: 'file',
      description: 'The downloaded export file',
      condition: { field: 'operation', value: 'expensify_download_file' },
    },
    cards: {
      type: 'array',
      description:
        'Domain cards (cardId, cardName, cardNumber, bank, email, externalEmployeeId, created, lastImport, lastImportResult, reimbursable, scrapeMinDate)',
      condition: { field: 'operation', value: 'expensify_list_domain_cards' },
    },
  },
}

export const ExpensifyBlockMeta = {
  tags: ['payments', 'automation'],
  url: 'https://www.expensify.com',
  templates: [
    {
      icon: ExpensifyIcon,
      title: 'Expensify accounting export',
      prompt:
        'Build a scheduled weekly workflow that exports approved Expensify reports not yet marked with the "Sim Export" label to CSV, marks them with that label, downloads the file, and saves it to workspace files for the accounting team.',
      modules: ['scheduled', 'files', 'workflows'],
      category: 'operations',
      tags: ['finance', 'automation'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify payroll reimbursement sync',
      prompt:
        'Create a workflow that takes the list of report IDs paid in this payroll run, marks those Expensify reports as reimbursed with the payroll provider as the payment source, and posts skipped or failed reports to the finance Slack channel.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify new hire provisioning',
      prompt:
        'Build a workflow that runs when a new hire is added to the HR table, adds them to the right Expensify policy with their manager and employee ID using Update Employees, and reports any skipped employees back to the HR channel.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify chart of accounts sync',
      prompt:
        'Create a scheduled monthly workflow that reads the expense accounts and GL codes from a finance table and merges them into the categories of each Expensify policy, so employees always code expenses to current accounts.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['finance', 'automation'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify receipt to expense agent',
      prompt:
        'Build an agent that reads a forwarded receipt, pulls out the merchant, date, amount, and currency, picks a category from the Expensify policy, and creates the expense in the sender’s Expensify account.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['finance', 'automation'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify card reconciliation report',
      prompt:
        'Create a scheduled monthly workflow that exports last month’s unreported company card transactions for the company domain, downloads the file, and emails the finance team a summary of who has unreported spend.',
      modules: ['scheduled', 'files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'reporting'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify offboarding cleanup',
      prompt:
        'Build a workflow that takes a departing employee from the HR system, marks them as terminated with Update Employees after a dry run review, and lists their domain cards so the card team can cancel them.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'enterprise'],
    },
    {
      icon: ExpensifyIcon,
      title: 'Expensify spend by category digest',
      prompt:
        'Create a scheduled weekly workflow that exports the past week’s approved and reimbursed Expensify reports as JSON, downloads the file, totals spend by category and policy, and posts the digest to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['finance', 'reporting'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'export-expenses-for-accounting',
      description:
        'Export approved Expensify reports to a file for the accounting system, once each.',
      content:
        '# Export Expenses for Accounting\n\nGet approved expense data out of Expensify for the books without exporting a report twice.\n\n## Steps\n1. Run Export Reports with a start date, the report states APPROVED and REIMBURSED, "Skip reports exported with label" set to your label, and "Mark exported with label" set to the same label.\n2. Run Download Export File with the file name the export returned.\n3. Hand the file to the accounting step or save it.\n\n## Output\nThe file, how many reports it covers, and the label used.',
    },
    {
      name: 'mark-reports-reimbursed',
      description: 'Mark approved Expensify reports as reimbursed after they are paid outside it.',
      content:
        '# Mark Reports Reimbursed\n\nKeep Expensify in step with payments made in payroll or another system.\n\n## Steps\n1. Collect the IDs of the reports that were paid.\n2. Run Mark Reports Reimbursed with those IDs and the payment source.\n3. Review skippedReports (not in Approved status) and failedReports.\n\n## Output\nThe reports marked, and each skipped or failed report with its reason.',
    },
    {
      name: 'provision-expensify-employees',
      description:
        'Add, update, or remove Expensify policy members from an HR employee list, with a dry run first.',
      content:
        '# Provision Expensify Employees\n\nMirror the HR roster in Expensify policies.\n\n## Steps\n1. Build the employee list: employeeEmail, managerEmail, policyID, employeeID, and isTerminated for leavers.\n2. Run Update Employees with Dry run on and review diff, skippedEmployees, and roleAdjustments.\n3. Run it again with Dry run off to apply the changes.\n\n## Output\nWho was invited or removed per policy, and anyone skipped with the reason.',
    },
    {
      name: 'sync-expense-categories',
      description:
        'Keep Expensify policy categories and GL codes in step with the chart of accounts.',
      content:
        '# Sync Expense Categories\n\nMake expense categories match the accounts finance books to.\n\n## Steps\n1. Run Get Policy with the categories field to see what exists.\n2. Build the category list with name, enabled, and glCode from the chart of accounts.\n3. Run Update Policy with the categories and the merge action; use replace only to remove every category not listed.\n\n## Output\nThe policies updated and the categories added, changed, or disabled.',
    },
    {
      name: 'log-expense-from-receipt',
      description: 'Create an Expensify expense from the details on a receipt.',
      content:
        '# Log Expense from Receipt\n\nTurn a receipt into an expense without typing it in.\n\n## Steps\n1. Read the merchant, date, total, and currency from the receipt.\n2. Run Get Policy with the categories field and pick the best category.\n3. Run Create Expenses for the employee with the amount in cents.\n\n## Output\nThe created expense ID, amount, and category.',
    },
    {
      name: 'reconcile-company-cards',
      description:
        'Export company card transactions for a domain to find spend that was never reported.',
      content:
        '# Reconcile Company Cards\n\nFind card spend that is missing from expense reports.\n\n## Steps\n1. Run Export Card Reconciliation for the domain and date range with Card transactions set to Unreported only.\n2. Run Download Export File with the returned file name, made by Export Card Reconciliation.\n3. Group the rows by card owner and total them.\n\n## Output\nEach cardholder with unreported spend and the total.',
    },
    {
      name: 'route-approvals-by-tag',
      description: 'Send expenses with a given tag, such as a department, to that tag’s approver.',
      content:
        '# Route Approvals by Tag\n\nHave each department or project lead approve its own expenses.\n\n## Steps\n1. Run Get Policy with the tags field to list the tags.\n2. Match each tag to its owner’s email.\n3. Run Update Tag Approvers with the tag names and approvers; single-level tag lists only.\n\n## Output\nThe policy updated and the approver set for each tag.',
    },
  ],
} as const satisfies BlockMeta
