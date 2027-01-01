import { PowerBIIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
  toolCallArg,
} from '@/blocks/utils'
import { powerBIList } from '@/tools/powerbi/utils'

const WORKSPACE_FIELD = ['workspaceSelector', 'manualWorkspaceId'] as const
const DATASET_FIELD = ['datasetSelector', 'manualDatasetId'] as const
const REPORT_FIELD = ['reportSelector', 'manualReportId'] as const

const REPORT_OPERATIONS = [
  'powerbi_get_report',
  'powerbi_list_report_pages',
  'powerbi_export_report',
]
const DATASET_OPERATIONS = [
  'powerbi_get_dataset',
  'powerbi_get_datasources',
  'powerbi_get_parameters',
  'powerbi_update_parameters',
  'powerbi_execute_query',
  'powerbi_refresh_dataset',
  'powerbi_get_refresh_history',
  'powerbi_get_refresh_details',
  'powerbi_cancel_refresh',
  'powerbi_get_refresh_schedule',
  'powerbi_update_refresh_schedule',
]
const REFRESH_ID_OPERATIONS = ['powerbi_get_refresh_details', 'powerbi_cancel_refresh']

/** Parses resolved switch values without treating the string "false" as truthy. */
function parseIncludeNulls(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === '') return true
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  throw new Error('Include nulls must be true or false.')
}

export const PowerBIBlock: BlockConfig = {
  type: 'powerbi',
  name: 'Power BI',
  description: 'Query semantic models and manage reports, refreshes, and schedules',
  longDescription: `Connect a home-tenant organizational account through the Power BI Microsoft connection, or run as an app registration with a Microsoft app credential in the global cloud, to list named workspaces and their users, inspect reports, report pages, and semantic models, read semantic model data sources and parameters, update parameters, execute DAX queries, request standard or enhanced refreshes, read refresh history and refresh execution details, cancel enhanced refreshes, manage refresh schedules, and export reports to files. A Microsoft Graph connection cannot substitute for the Power BI connection or app credential. An app credential needs the Power BI tenant setting that allows service principals to use Power BI APIs and its service principal added to each workspace as a Member or Admin; DAX queries do not run as a service principal against semantic models with row-level security or SSO. Workspace listing supports a result limit, offset, and OData filter, and workspace users a limit and offset; reports and semantic models return flat lists. Read-only models may contain only their ID and name, and paginated reports may omit their semantic-model ID. Missing optional fields are null and do not establish permission or feature availability. Keep results small with summaries or TOPN: action results are limited to 10 MiB. Enhanced refresh options (processing type, tables and partitions, commit mode, parallelism, retries, timeout, incremental refresh policy) need Premium, Premium Per User, or Embedded capacity; cancellation applies only to enhanced refreshes started through the API, not to scheduled or portal refreshes. Updating parameters or a refresh schedule requires owning the semantic model. My Workspace, cross-tenant guest configuration, Credential Groups, impersonation, dashboards, dataflows, and triggers are not supported. Export Report needs a workspace on Premium, Embedded, or Fabric capacity (not shared capacity; Premium Per User supports only paginated reports, once per five minutes), waits up to its timeout, and returns the file (up to 100 MB). Paginated report parameters and identities are not supported.`,
  docsLink: 'https://docs.sim.ai/integrations/powerbi',
  category: 'tools',
  integrationType: IntegrationType.Analytics,
  authMode: AuthMode.OAuth,
  bgColor: '#FFFFFF',
  icon: PowerBIIcon,
  canvasPresentation: {
    defaultTitle: 'Power BI',
    sentences: {
      byOperation: {
        powerbi_list_workspaces: [
          'List accessible workspaces',
          { text: ', matching', field: 'workspaceFilter' },
        ],
        powerbi_list_reports: [{ text: 'List reports in', field: WORKSPACE_FIELD, core: true }],
        powerbi_get_report: [
          { text: 'Read', field: REPORT_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_export_report: [
          { text: 'Export', field: REPORT_FIELD, core: true },
          { text: 'as', field: 'exportFormat' },
        ],
        powerbi_list_datasets: [
          { text: 'List semantic models in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_get_dataset: [
          { text: 'Read', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_execute_query: [
          { text: 'Query', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_refresh_dataset: [
          { text: 'Request a refresh of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_get_refresh_history: [
          { text: 'Read refresh history of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_list_workspace_users: [
          { text: 'List users of', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_list_report_pages: [
          { text: 'List pages of', field: REPORT_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_get_datasources: [
          { text: 'Read data sources of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_get_parameters: [
          { text: 'Read parameters of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_update_parameters: [
          { text: 'Update parameters of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_get_refresh_details: [
          { text: 'Read refresh', field: 'refreshId', core: true },
          { text: 'of', field: DATASET_FIELD, core: true },
        ],
        powerbi_cancel_refresh: [
          { text: 'Cancel refresh', field: 'refreshId', core: true },
          { text: 'of', field: DATASET_FIELD, core: true },
        ],
        powerbi_get_refresh_schedule: [
          { text: 'Read the refresh schedule of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        powerbi_update_refresh_schedule: [
          { text: 'Update the refresh schedule of', field: DATASET_FIELD, core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Workspaces', id: 'powerbi_list_workspaces' },
        { label: 'List Workspace Users', id: 'powerbi_list_workspace_users' },
        { label: 'List Reports', id: 'powerbi_list_reports' },
        { label: 'Get Report', id: 'powerbi_get_report' },
        { label: 'List Report Pages', id: 'powerbi_list_report_pages' },
        { label: 'Export Report', id: 'powerbi_export_report' },
        { label: 'List Semantic Models', id: 'powerbi_list_datasets' },
        { label: 'Get Semantic Model', id: 'powerbi_get_dataset' },
        { label: 'Get Data Sources', id: 'powerbi_get_datasources' },
        { label: 'Get Parameters', id: 'powerbi_get_parameters' },
        { label: 'Update Parameters', id: 'powerbi_update_parameters' },
        { label: 'Execute DAX Query', id: 'powerbi_execute_query' },
        { label: 'Refresh Semantic Model', id: 'powerbi_refresh_dataset' },
        { label: 'Get Refresh History', id: 'powerbi_get_refresh_history' },
        { label: 'Get Refresh Details', id: 'powerbi_get_refresh_details' },
        { label: 'Cancel Refresh', id: 'powerbi_cancel_refresh' },
        { label: 'Get Refresh Schedule', id: 'powerbi_get_refresh_schedule' },
        { label: 'Update Refresh Schedule', id: 'powerbi_update_refresh_schedule' },
      ],
      value: () => 'powerbi_execute_query',
    },
    {
      id: 'credential',
      title: 'Power BI Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'microsoft-powerbi',
      requiredScopes: getScopesForService('microsoft-powerbi').filter((scope) =>
        scope.startsWith('https://analysis.windows.net/powerbi/api/')
      ),
      placeholder: 'Select Power BI account',
      mode: 'basic',
      required: true,
      paramVisibility: 'user-only',
    },
    {
      id: 'manualCredential',
      title: 'Power BI Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      placeholder: 'Enter Power BI credential ID',
      mode: 'advanced',
      required: true,
      paramVisibility: 'user-only',
    },
    {
      id: 'workspaceSelector',
      title: 'Workspace',
      type: 'project-selector',
      canonicalParamId: 'groupId',
      selectorKey: 'powerbi.workspaces',
      serviceId: 'microsoft-powerbi',
      placeholder: 'Select workspace',
      dependsOn: ['oauthCredential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'powerbi_list_workspaces', not: true },
      required: true,
    },
    {
      id: 'manualWorkspaceId',
      title: 'Workspace',
      type: 'short-input',
      canonicalParamId: 'groupId',
      placeholder: 'Enter workspace ID',
      dependsOn: ['oauthCredential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_list_workspaces', not: true },
      required: true,
    },
    {
      id: 'reportSelector',
      title: 'Report',
      type: 'project-selector',
      canonicalParamId: 'reportId',
      selectorKey: 'powerbi.reports',
      serviceId: 'microsoft-powerbi',
      placeholder: 'Select report',
      dependsOn: ['oauthCredential', 'groupId'],
      mode: 'basic',
      condition: { field: 'operation', value: REPORT_OPERATIONS },
      required: true,
    },
    {
      id: 'manualReportId',
      title: 'Report',
      type: 'short-input',
      canonicalParamId: 'reportId',
      placeholder: 'Enter report ID',
      dependsOn: ['oauthCredential', 'groupId'],
      mode: 'advanced',
      condition: { field: 'operation', value: REPORT_OPERATIONS },
      required: true,
    },
    {
      id: 'datasetSelector',
      title: 'Semantic Model',
      type: 'project-selector',
      canonicalParamId: 'datasetId',
      selectorKey: 'powerbi.datasets',
      serviceId: 'microsoft-powerbi',
      placeholder: 'Select semantic model',
      dependsOn: ['oauthCredential', 'groupId'],
      mode: 'basic',
      condition: { field: 'operation', value: DATASET_OPERATIONS },
      required: true,
    },
    {
      id: 'manualDatasetId',
      title: 'Semantic Model',
      type: 'short-input',
      canonicalParamId: 'datasetId',
      placeholder: 'Enter semantic model ID',
      dependsOn: ['oauthCredential', 'groupId'],
      mode: 'advanced',
      condition: { field: 'operation', value: DATASET_OPERATIONS },
      required: true,
    },
    {
      id: 'query',
      title: 'DAX Query',
      type: 'long-input',
      placeholder: 'EVALUATE ROW("KPI", [Your Measure])',
      rows: 6,
      condition: { field: 'operation', value: 'powerbi_execute_query' },
      required: true,
      tooltip:
        'Run one DAX query returning one table. Requires model Read and Build permissions and the tenant Execute Queries setting. SQL, INFO functions, and DMV queries are unsupported.',
      wandConfig: {
        enabled: true,
        prompt:
          'Write one Power BI DAX query returning one table using EVALUATE. Use only the model table, column, and measure names supplied by the user; ask for missing schema instead of inventing names. Prefer summaries or TOPN to keep results small. Do not use SQL, MDX, INFO functions, or DMV queries. Return ONLY the DAX query without markdown or explanation.',
        placeholder: 'Describe the measures, filters, and known model fields...',
      },
    },
    {
      id: 'includeNulls',
      title: 'Include Nulls',
      type: 'switch',
      defaultValue: true,
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_execute_query' },
      tooltip: 'Include blank values as null in query result rows. Enabled by default.',
    },
    {
      id: 'notifyOption',
      title: 'Refresh Notifications',
      type: 'dropdown',
      options: [
        { label: 'No Notification', id: 'NoNotification' },
        { label: 'Email on Failure', id: 'MailOnFailure' },
        { label: 'Email on Completion', id: 'MailOnCompletion' },
      ],
      value: () => 'NoNotification',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
      tooltip:
        'Email notification for a standard refresh. Must be No Notification when any enhanced refresh option is set or when running as an app credential.',
    },
    {
      id: 'exportFormat',
      title: 'Format',
      type: 'dropdown',
      options: [
        { label: 'PDF', id: 'PDF' },
        { label: 'PowerPoint (PPTX)', id: 'PPTX' },
        { label: 'PNG image', id: 'PNG' },
        { label: 'Excel (paginated reports)', id: 'XLSX' },
        { label: 'Word (paginated reports)', id: 'DOCX' },
        { label: 'CSV (paginated reports)', id: 'CSV' },
        { label: 'XML (paginated reports)', id: 'XML' },
        { label: 'MHTML (paginated reports)', id: 'MHTML' },
        { label: 'TIFF image (paginated reports)', id: 'IMAGE' },
        { label: 'Accessible PDF (paginated reports)', id: 'ACCESSIBLEPDF' },
      ],
      value: () => 'PDF',
      condition: { field: 'operation', value: 'powerbi_export_report' },
      required: true,
      tooltip:
        'PNG needs the tenant setting "Export reports as image files"; a multi-page PNG export arrives as a .zip of pages.',
    },
    {
      id: 'exportPageNames',
      title: 'Pages',
      type: 'short-input',
      placeholder: 'ReportSection1, ReportSection2',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_export_report' },
      tooltip:
        'Comma-separated page names (the ReportSection IDs from List Report Pages or the report URL, not display names). Leave empty to export every visible page.',
    },
    {
      id: 'exportFilter',
      title: 'Report Filter',
      type: 'short-input',
      placeholder: "Store/Territory eq 'NC'",
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_export_report' },
      tooltip: 'Optional report-level filter in Power BI URL filter syntax.',
    },
    {
      id: 'exportLocale',
      title: 'Locale',
      type: 'short-input',
      placeholder: 'en-us',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    {
      id: 'exportIncludeHiddenPages',
      title: 'Include Hidden Pages',
      type: 'switch',
      defaultValue: false,
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    {
      id: 'exportFileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Defaults to the report name',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    {
      id: 'exportTimeoutSeconds',
      title: 'Timeout (seconds)',
      type: 'short-input',
      placeholder: 'Defaults to 600',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_export_report' },
      tooltip:
        'How long to wait for Power BI to finish and download the export, from 30 to 3300 seconds.',
    },
    {
      id: 'workspaceTop',
      title: 'Maximum Workspaces',
      type: 'short-input',
      placeholder: 'Defaults to 100',
      value: () => '100',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_list_workspaces' },
    },
    {
      id: 'workspaceSkip',
      title: 'Workspace Offset',
      type: 'short-input',
      placeholder: 'Defaults to 0',
      value: () => '0',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_list_workspaces' },
    },
    {
      id: 'workspaceFilter',
      title: 'Workspace Filter',
      type: 'short-input',
      placeholder: "name eq 'Sales'",
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_list_workspaces' },
      tooltip: 'Optional OData filter on accessible workspaces.',
      wandConfig: {
        enabled: true,
        generationType: 'odata-expression',
        prompt:
          "Write an OData $filter expression for the Power BI Get Groups API using workspace names. Use the documented patterns name eq 'Sales', contains(name,'Sales'), or combinations with or. Return ONLY the filter expression, without $filter= or markdown.",
        placeholder: 'Describe which workspace names to include...',
      },
    },
    {
      id: 'refreshHistoryTop',
      title: 'Maximum Refreshes',
      type: 'short-input',
      placeholder: 'Defaults to 60',
      value: () => '60',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_get_refresh_history' },
    },
    {
      id: 'refreshId',
      title: 'Refresh ID',
      type: 'short-input',
      placeholder: 'Enter the refresh requestId',
      condition: { field: 'operation', value: REFRESH_ID_OPERATIONS },
      required: true,
      tooltip:
        'The requestId returned by Refresh Semantic Model or listed in Get Refresh History. Cancel Refresh works only on enhanced refreshes started through the API.',
    },
    {
      id: 'refreshProcessingType',
      title: 'Enhanced Refresh Type',
      type: 'dropdown',
      options: [
        { label: 'Standard refresh', id: '' },
        { label: 'Full', id: 'Full' },
        { label: 'Automatic', id: 'Automatic' },
        { label: 'Data only', id: 'DataOnly' },
        { label: 'Calculate', id: 'Calculate' },
        { label: 'Clear values', id: 'ClearValues' },
        { label: 'Defragment', id: 'Defragment' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
      tooltip:
        'Setting any enhanced option starts an enhanced refresh, which needs Premium, Premium Per User, or Embedded capacity and sends no email notification.',
    },
    {
      id: 'refreshObjects',
      title: 'Tables and Partitions',
      type: 'long-input',
      placeholder: '[{"table": "Sales"}, {"table": "Orders", "partition": "Orders-2024"}]',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
      tooltip: 'Enhanced refresh only. Leave empty to refresh the whole model.',
      wandConfig: {
        enabled: true,
        prompt:
          'Write a JSON array of Power BI semantic model tables and optional partitions to refresh, each as {"table": "Name"} or {"table": "Name", "partition": "Partition"}. Use only the table and partition names the user gives. Return ONLY the JSON array.',
        placeholder: 'Describe which tables or partitions to refresh...',
      },
    },
    {
      id: 'refreshCommitMode',
      title: 'Commit Mode',
      type: 'dropdown',
      options: [
        { label: 'Default (Transactional)', id: '' },
        { label: 'Transactional', id: 'Transactional' },
        { label: 'Partial batch', id: 'PartialBatch' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
    },
    {
      id: 'refreshMaxParallelism',
      title: 'Max Parallelism',
      type: 'short-input',
      placeholder: 'Defaults to 10',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
    },
    {
      id: 'refreshRetryCount',
      title: 'Retry Count',
      type: 'short-input',
      placeholder: 'Defaults to 0',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
    },
    {
      id: 'refreshTimeout',
      title: 'Attempt Timeout',
      type: 'short-input',
      placeholder: '05:00:00',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
      tooltip: 'Timeout for each refresh attempt as hh:mm:ss. Defaults to 05:00:00.',
    },
    {
      id: 'refreshApplyPolicy',
      title: 'Apply Refresh Policy',
      type: 'dropdown',
      options: [
        { label: 'Default (apply)', id: '' },
        { label: 'Apply', id: 'true' },
        { label: 'Do not apply', id: 'false' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
      tooltip:
        'Whether to apply the incremental refresh policy, when one is defined. Partial batch requires Do not apply.',
    },
    {
      id: 'refreshEffectiveDate',
      title: 'Effective Date',
      type: 'short-input',
      placeholder: '2024-06-30',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
      tooltip: 'Overrides the current date when an incremental refresh policy is applied.',
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt:
          'Generate the date the user describes in ISO 8601 format (YYYY-MM-DD). Return ONLY the date.',
        placeholder: 'Describe the date, e.g. end of last month...',
      },
    },
    {
      id: 'updateDetails',
      title: 'Parameter Updates',
      type: 'long-input',
      placeholder: '[{"name": "DatabaseName", "newValue": "NewDB"}]',
      condition: { field: 'operation', value: 'powerbi_update_parameters' },
      required: true,
      tooltip:
        'Names are case-sensitive and must exist. Refresh the model afterwards to apply the new values.',
      wandConfig: {
        enabled: true,
        prompt:
          'Write a JSON array of Power BI semantic model parameter updates, each as {"name": "ParameterName", "newValue": "value"} with the value as a string. Use only parameter names the user gives. Return ONLY the JSON array.',
        placeholder: 'Describe which parameters to set and to what...',
      },
    },
    {
      id: 'scheduleEnabled',
      title: 'Scheduled Refresh',
      type: 'dropdown',
      options: [
        { label: 'Leave unchanged', id: '' },
        { label: 'Enable', id: 'true' },
        { label: 'Disable', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'powerbi_update_refresh_schedule' },
      tooltip: 'Disabling must be its own request, with no other schedule changes.',
    },
    {
      id: 'scheduleDays',
      title: 'Days',
      type: 'dropdown',
      multiSelect: true,
      emptyIsValid: true,
      options: [
        { label: 'Monday', id: 'Monday' },
        { label: 'Tuesday', id: 'Tuesday' },
        { label: 'Wednesday', id: 'Wednesday' },
        { label: 'Thursday', id: 'Thursday' },
        { label: 'Friday', id: 'Friday' },
        { label: 'Saturday', id: 'Saturday' },
        { label: 'Sunday', id: 'Sunday' },
      ],
      placeholder: 'Leave unchanged',
      condition: { field: 'operation', value: 'powerbi_update_refresh_schedule' },
    },
    {
      id: 'scheduleTimes',
      title: 'Times',
      type: 'short-input',
      placeholder: '07:00, 16:30',
      condition: { field: 'operation', value: 'powerbi_update_refresh_schedule' },
      tooltip: 'Comma-separated times of day in hh:mm. Leave empty to keep the current times.',
    },
    {
      id: 'scheduleTimeZone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'UTC',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_update_refresh_schedule' },
      tooltip: 'Time zone ID, e.g. UTC or Pacific Standard Time.',
    },
    {
      id: 'scheduleNotifyOption',
      title: 'Failure Notification',
      type: 'dropdown',
      options: [
        { label: 'Leave unchanged', id: '' },
        { label: 'No notification', id: 'NoNotification' },
        { label: 'Email on failure', id: 'MailOnFailure' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_update_refresh_schedule' },
    },
    {
      id: 'userTop',
      title: 'Maximum Users',
      type: 'short-input',
      placeholder: 'Leave empty for the Power BI default',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_list_workspace_users' },
    },
    {
      id: 'userSkip',
      title: 'User Offset',
      type: 'short-input',
      placeholder: 'Defaults to 0',
      mode: 'advanced',
      condition: { field: 'operation', value: 'powerbi_list_workspace_users' },
    },
  ],
  tools: {
    access: [
      'powerbi_list_workspaces',
      'powerbi_list_workspace_users',
      'powerbi_list_reports',
      'powerbi_get_report',
      'powerbi_list_report_pages',
      'powerbi_export_report',
      'powerbi_list_datasets',
      'powerbi_get_dataset',
      'powerbi_get_datasources',
      'powerbi_get_parameters',
      'powerbi_update_parameters',
      'powerbi_execute_query',
      'powerbi_refresh_dataset',
      'powerbi_get_refresh_history',
      'powerbi_get_refresh_details',
      'powerbi_cancel_refresh',
      'powerbi_get_refresh_schedule',
      'powerbi_update_refresh_schedule',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        switch (mapperOperation(params, context)) {
          case 'powerbi_list_workspaces':
            return {
              top:
                parseOptionalNumberInput(
                  params.workspaceTop ?? toolCallArg(context, params.top),
                  'Maximum workspaces',
                  { integer: true, min: 0 }
                ) ?? 100,
              skip:
                parseOptionalNumberInput(
                  params.workspaceSkip ?? toolCallArg(context, params.skip),
                  'Workspace offset',
                  { integer: true, min: 0 }
                ) ?? 0,
              filter: params.workspaceFilter ?? toolCallArg(context, params.filter),
            }
          case 'powerbi_get_refresh_history':
            return {
              top:
                parseOptionalNumberInput(
                  params.refreshHistoryTop ?? toolCallArg(context, params.top),
                  'Maximum refreshes',
                  { integer: true, min: 1 }
                ) ?? 60,
            }
          case 'powerbi_export_report':
            return {
              format: blockFieldOrToolArg(context, params.exportFormat, params.format) ?? 'PDF',
              pageNames: powerBIList(
                blockFieldOrToolArg(context, params.exportPageNames, params.pageNames)
              ),
              reportLevelFilter: blockFieldOrToolArg(
                context,
                params.exportFilter,
                params.reportLevelFilter
              ),
              locale: blockFieldOrToolArg(context, params.exportLocale, params.locale),
              includeHiddenPages: parseOptionalBooleanInput(
                blockFieldOrToolArg(
                  context,
                  params.exportIncludeHiddenPages,
                  params.includeHiddenPages
                )
              ),
              fileName: blockFieldOrToolArg(context, params.exportFileName, params.fileName),
              timeoutSeconds: parseOptionalNumberInput(
                blockFieldOrToolArg(context, params.exportTimeoutSeconds, params.timeoutSeconds),
                'Timeout',
                { integer: true, min: 30 }
              ),
            }
          case 'powerbi_execute_query':
            return { includeNulls: parseIncludeNulls(params.includeNulls) }
          case 'powerbi_refresh_dataset':
            return {
              notifyOption: params.notifyOption || 'NoNotification',
              type: blockFieldOrToolArg(context, params.refreshProcessingType, params.type),
              commitMode: blockFieldOrToolArg(context, params.refreshCommitMode, params.commitMode),
              objects: blockFieldOrToolArg(context, params.refreshObjects, params.objects),
              maxParallelism: blockFieldOrToolArg(
                context,
                params.refreshMaxParallelism,
                params.maxParallelism
              ),
              retryCount: blockFieldOrToolArg(context, params.refreshRetryCount, params.retryCount),
              timeout: blockFieldOrToolArg(context, params.refreshTimeout, params.timeout),
              applyRefreshPolicy: parseOptionalBooleanInput(
                blockFieldOrToolArg(context, params.refreshApplyPolicy, params.applyRefreshPolicy)
              ),
              effectiveDate: blockFieldOrToolArg(
                context,
                params.refreshEffectiveDate,
                params.effectiveDate
              ),
            }
          case 'powerbi_update_refresh_schedule':
            return {
              enabled: parseOptionalBooleanInput(
                blockFieldOrToolArg(context, params.scheduleEnabled, params.enabled)
              ),
              days: blockFieldOrToolArg(context, params.scheduleDays, params.days),
              times: blockFieldOrToolArg(context, params.scheduleTimes, params.times),
              localTimeZoneId: blockFieldOrToolArg(
                context,
                params.scheduleTimeZone,
                params.localTimeZoneId
              ),
              notifyOption: blockFieldOrToolArg(
                context,
                params.scheduleNotifyOption,
                params.notifyOption
              ),
            }
          case 'powerbi_list_workspace_users':
            return {
              top: params.userTop ?? toolCallArg(context, params.top),
              skip: params.userSkip ?? toolCallArg(context, params.skip),
            }
          default:
            return {}
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Power BI action to perform' },
    oauthCredential: { type: 'string', description: 'Delegated Power BI credential ID' },
    groupId: { type: 'string', description: 'Workspace ID' },
    datasetId: { type: 'string', description: 'Semantic model ID' },
    reportId: { type: 'string', description: 'Report ID' },
    query: { type: 'string', description: 'One DAX query returning one table' },
    includeNulls: { type: 'boolean', description: 'Include null query values; defaults to true' },
    notifyOption: { type: 'string', description: 'Standard refresh notification option' },
    workspaceTop: { type: 'number', description: 'Maximum workspaces; defaults to 100' },
    workspaceSkip: { type: 'number', description: 'Workspace offset; defaults to 0' },
    workspaceFilter: { type: 'string', description: 'Optional OData workspace filter' },
    refreshHistoryTop: { type: 'number', description: 'Maximum refresh entries; defaults to 60' },
    exportFormat: { type: 'string', description: 'Export file format; defaults to PDF' },
    exportPageNames: { type: 'string', description: 'Comma-separated report page names to export' },
    exportFilter: { type: 'string', description: 'Report-level filter for the export' },
    exportLocale: { type: 'string', description: 'Locale to render the export in' },
    exportIncludeHiddenPages: { type: 'boolean', description: 'Include hidden report pages' },
    exportFileName: { type: 'string', description: 'Name for the exported file' },
    exportTimeoutSeconds: {
      type: 'number',
      description: 'Seconds to wait for the export; defaults to 600',
    },
    refreshId: { type: 'string', description: 'Refresh ID (requestId) from a refresh or history' },
    refreshProcessingType: { type: 'string', description: 'Enhanced refresh processing type' },
    refreshObjects: { type: 'json', description: 'Tables and partitions to refresh' },
    refreshCommitMode: { type: 'string', description: 'Enhanced refresh commit mode' },
    refreshMaxParallelism: { type: 'number', description: 'Maximum parallel refresh threads' },
    refreshRetryCount: { type: 'number', description: 'Refresh retry count' },
    refreshTimeout: { type: 'string', description: 'Timeout per refresh attempt as hh:mm:ss' },
    refreshApplyPolicy: {
      type: 'string',
      description: 'Apply the incremental refresh policy: true, false, or empty for the default',
    },
    refreshEffectiveDate: { type: 'string', description: 'Incremental refresh effective date' },
    updateDetails: { type: 'json', description: 'Parameter names and new values' },
    scheduleEnabled: {
      type: 'string',
      description: 'Enable (true) or disable (false) scheduled refresh, or empty to leave it',
    },
    scheduleDays: { type: 'json', description: 'Days the scheduled refresh runs' },
    scheduleTimes: { type: 'string', description: 'Comma-separated scheduled refresh times' },
    scheduleTimeZone: { type: 'string', description: 'Scheduled refresh time zone ID' },
    scheduleNotifyOption: { type: 'string', description: 'Scheduled refresh failure notification' },
    userTop: { type: 'number', description: 'Maximum workspace users to return' },
    userSkip: { type: 'number', description: 'Workspace users to skip' },
  },
  outputs: {
    workspaces: {
      type: 'json',
      description: 'Accessible workspaces with ID, name, read-only state, and capacity metadata',
      condition: { field: 'operation', value: 'powerbi_list_workspaces' },
    },
    workspaceCount: {
      type: 'number',
      description: 'Workspaces in this response page',
      condition: { field: 'operation', value: 'powerbi_list_workspaces' },
    },
    reports: {
      type: 'json',
      description:
        'Reports with ID, name, report type, URLs, optional semantic model ID, format, isOwnedByMe, and app IDs when available',
      condition: { field: 'operation', value: 'powerbi_list_reports' },
    },
    reportCount: {
      type: 'number',
      description: 'Reports returned',
      condition: { field: 'operation', value: 'powerbi_list_reports' },
    },
    report: {
      type: 'json',
      description:
        'Report details including ID, name, report type, URLs, semantic model ID, format, isOwnedByMe, and app IDs when available',
      condition: { field: 'operation', value: 'powerbi_get_report' },
    },
    datasets: {
      type: 'json',
      description: 'Semantic models with ID, name, and metadata available to the connected user',
      condition: { field: 'operation', value: 'powerbi_list_datasets' },
    },
    datasetCount: {
      type: 'number',
      description: 'Semantic models returned',
      condition: { field: 'operation', value: 'powerbi_list_datasets' },
    },
    dataset: {
      type: 'json',
      description:
        'Semantic model ID, name, owner, creation date, refreshability, and identity metadata',
      condition: { field: 'operation', value: 'powerbi_get_dataset' },
    },
    rows: {
      type: 'json',
      description: 'Rows from a successful query, preserving DAX column names',
      condition: { field: 'operation', value: 'powerbi_execute_query' },
    },
    rowCount: {
      type: 'number',
      description: 'Number of returned query rows',
      condition: { field: 'operation', value: 'powerbi_execute_query' },
    },
    errors: {
      type: 'json',
      description: 'Query errors from response, result, or table levels, with code and message',
      condition: { field: 'operation', value: 'powerbi_execute_query' },
    },
    incomplete: {
      type: 'boolean',
      description: 'Whether query errors mean returned rows are incomplete',
      condition: { field: 'operation', value: 'powerbi_execute_query' },
    },
    informationProtectionLabel: {
      type: 'json',
      description: 'Semantic model information-protection label ID and name, or null',
      condition: { field: 'operation', value: 'powerbi_execute_query' },
    },
    accepted: {
      type: 'boolean',
      description:
        'Whether Power BI accepted the refresh request; this does not confirm completion',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
    },
    requestId: {
      type: 'string',
      description: 'Refresh request ID returned by Power BI, or null',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
    },
    location: {
      type: 'string',
      description: 'Refresh request location returned by Power BI, or null; use history for status',
      condition: { field: 'operation', value: 'powerbi_refresh_dataset' },
    },
    refreshes: {
      type: 'json',
      description:
        'Refresh entries with request ID, type, status, timestamps, errors, and attempts',
      condition: { field: 'operation', value: 'powerbi_get_refresh_history' },
    },
    refreshCount: {
      type: 'number',
      description: 'Refresh history entries returned',
      condition: { field: 'operation', value: 'powerbi_get_refresh_history' },
    },
    file: {
      type: 'file',
      description: 'The exported report file',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    exportId: {
      type: 'string',
      description: 'Power BI export job ID',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    reportName: {
      type: 'string',
      description: 'Exported report name, or null',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    format: {
      type: 'string',
      description: 'Export format that was requested',
      condition: { field: 'operation', value: 'powerbi_export_report' },
    },
    users: {
      type: 'json',
      description:
        'Workspace principals [{identifier, displayName, emailAddress, groupUserAccessRight, principalType, userType}]',
      condition: { field: 'operation', value: 'powerbi_list_workspace_users' },
    },
    userCount: {
      type: 'number',
      description: 'Workspace users in this response page',
      condition: { field: 'operation', value: 'powerbi_list_workspace_users' },
    },
    pages: {
      type: 'json',
      description: 'Report pages [{name, displayName, order}]; name is what Export Report takes',
      condition: { field: 'operation', value: 'powerbi_list_report_pages' },
    },
    pageCount: {
      type: 'number',
      description: 'Report pages returned',
      condition: { field: 'operation', value: 'powerbi_list_report_pages' },
    },
    datasources: {
      type: 'json',
      description: 'Data sources [{datasourceType, datasourceId, gatewayId, connectionDetails}]',
      condition: { field: 'operation', value: 'powerbi_get_datasources' },
    },
    datasourceCount: {
      type: 'number',
      description: 'Data sources returned',
      condition: { field: 'operation', value: 'powerbi_get_datasources' },
    },
    parameters: {
      type: 'json',
      description: 'Parameters [{name, type, isRequired, currentValue, suggestedValues}]',
      condition: { field: 'operation', value: 'powerbi_get_parameters' },
    },
    parameterCount: {
      type: 'number',
      description: 'Parameters returned',
      condition: { field: 'operation', value: 'powerbi_get_parameters' },
    },
    updated: {
      type: 'boolean',
      description: 'Whether Power BI accepted the update',
      condition: {
        field: 'operation',
        value: ['powerbi_update_parameters', 'powerbi_update_refresh_schedule'],
      },
    },
    refreshDetails: {
      type: 'json',
      description:
        'Refresh details (status, extendedStatus, type, commitMode, startTime, endTime, numberOfAttempts, initiatedBy, objects, messages, refreshAttempts)',
      condition: { field: 'operation', value: 'powerbi_get_refresh_details' },
    },
    inProgress: {
      type: 'boolean',
      description: 'Whether the refresh is still in progress',
      condition: { field: 'operation', value: 'powerbi_get_refresh_details' },
    },
    cancelled: {
      type: 'boolean',
      description: 'Whether Power BI accepted the cancellation',
      condition: { field: 'operation', value: 'powerbi_cancel_refresh' },
    },
    schedule: {
      type: 'json',
      description: 'Refresh schedule (days, times, enabled, localTimeZoneId, notifyOption)',
      condition: { field: 'operation', value: 'powerbi_get_refresh_schedule' },
    },
  },
}

export const PowerBIBlockMeta = {
  tags: ['data-analytics', 'microsoft-365', 'automation'],
  url: 'https://www.microsoft.com/en-us/power-platform/products/power-bi',
  templates: [
    {
      icon: PowerBIIcon,
      title: 'Power BI KPI briefing',
      prompt:
        "Build a scheduled workflow that runs an approved DAX query for daily KPIs in a Power BI semantic model, summarizes successful results, and posts the briefing to Microsoft Teams. Connect the query block's error port to a separate failure notification.",
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['analytics', 'reporting'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI sales target alert',
      prompt:
        'Create a scheduled workflow that queries approved sales and target measures from a Power BI semantic model, compares complete results with a configured threshold, and alerts the sales team in Slack when the target is missed.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'analytics'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI report catalog',
      prompt:
        'Build a scheduled workflow that lists accessible Power BI workspaces and their reports, collects report links and semantic model IDs when available, and updates a Sim table as a searchable report catalog.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['inventory', 'reporting'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI model inventory',
      prompt:
        'Create a scheduled workflow that inventories semantic models in selected accessible workspaces, records names and available owner and refresh metadata in a Sim table, and summarizes missing metadata without assuming read-only responses are complete.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['inventory', 'governance'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI pipeline refresh',
      prompt:
        'Build a workflow started by an upstream pipeline completion request that asks Power BI to refresh a selected semantic model and records the acceptance and request ID in a Sim table. Notify Microsoft Teams that the refresh was requested, then use a separate scheduled history check to observe completion.',
      modules: ['tables', 'workflows', 'scheduled'],
      category: 'engineering',
      tags: ['automation', 'data-pipeline'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI refresh failure monitor',
      prompt:
        'Create a scheduled workflow that retrieves refresh history for critical Power BI semantic models, identifies failed requests and their error details, and notifies an operations Slack channel once per request ID using a Sim table to track previously reported failures.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'incident-management'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI freshness watch',
      prompt:
        'Build a scheduled workflow that reads semantic model refresh history, compares the most recent completed refresh with an agreed freshness deadline, and sends Microsoft Teams a stale-data warning when the deadline is missed. Report Unknown statuses separately without claiming a refresh has completed.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['monitoring', 'data-quality'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: PowerBIIcon,
      title: 'Power BI workspace access review',
      prompt:
        'Build a scheduled workflow that lists the users, groups, and apps with access to selected Power BI workspaces, records each principal and role in a Sim table, and posts a monthly Slack summary of new Admin and Member assignments since the previous review.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['governance', 'security'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'summarize-semantic-model-kpis',
      description:
        'Run an approved DAX query and turn complete semantic model results into a KPI summary.',
      content:
        "# Summarize Semantic Model KPIs\n\n## Steps\n1. Select an accessible workspace and semantic model. Ask for known measure names or an approved query; these actions do not discover the model schema.\n2. Use Execute DAX Query with one EVALUATE query returning one table. Keep the result small and include nulls when blanks matter.\n3. Summarize only successful query results. Connect the query block's error port to a failure notification using its error output; partial rows are unavailable on the workflow error path.\n\n## Output\nKPI values and their model context on success, or a separate query failure notification.\n\n## Sources\n[Microsoft DAX queries](https://learn.microsoft.com/en-us/dax/dax-queries) · [Execute Queries API](https://learn.microsoft.com/en-us/rest/api/power-bi/datasets/execute-queries-in-group)",
    },
    {
      name: 'inventory-workspace-reports',
      description:
        'Catalog accessible workspace reports and links without assuming every report has a semantic model.',
      content:
        '# Inventory Workspace Reports\n\n## Steps\n1. Use List Workspaces for the connected user, advancing the numeric offset for subsequent pages when needed.\n2. Use List Reports in each selected workspace. Use Get Report for a specific report.\n3. Record IDs, names, report types, and available URLs. Paginated reports may have no semantic model ID; keep that value null.\n\n## Output\nA catalog limited to the workspaces the account can access.\n\n## Sources\n[Get Groups](https://learn.microsoft.com/en-us/rest/api/power-bi/groups/get-groups) · [Get Reports in Group](https://learn.microsoft.com/en-us/rest/api/power-bi/reports/get-reports-in-group)',
    },
    {
      name: 'inventory-semantic-models',
      description:
        'List semantic models and describe only the metadata available to the connected account.',
      content:
        '# Inventory Semantic Models\n\n## Steps\n1. Select an accessible workspace and use List Semantic Models.\n2. Use Get Semantic Model for details of a chosen model.\n3. Record model identity and available metadata. A read-only response can contain only ID and name; missing fields do not mean false. The refreshability flag does not prove permission to refresh.\n\n## Output\nA model inventory with explicit unknown metadata.\n\n## Source\n[Get Datasets in Group](https://learn.microsoft.com/en-us/rest/api/power-bi/datasets/get-datasets-in-group)',
    },
    {
      name: 'request-semantic-model-refresh',
      description:
        'Request a standard semantic model refresh and record acceptance for later monitoring.',
      content:
        '# Request Semantic Model Refresh\n\n## Steps\n1. Confirm the workspace and semantic model to refresh.\n2. Use Refresh Semantic Model with the selected notification option. No Notification is the default.\n3. Record accepted, requestId, and location. Acceptance is not completion; use Get Refresh History later. Do not automatically resubmit an ambiguous request failure.\n\n## Output\nRefresh acceptance and the provider request ID when supplied.\n\n## Source\n[Refresh Dataset in Group](https://learn.microsoft.com/en-us/rest/api/power-bi/datasets/refresh-dataset-in-group)',
    },
    {
      name: 'monitor-refresh-health',
      description:
        'Inspect refresh history for failed requests and summarize their attempts and errors.',
      content:
        '# Monitor Refresh Health\n\n## Steps\n1. Use Get Refresh History for a selected semantic model with model Write permission.\n2. Inspect request IDs, statuses, timestamps, service exceptions, and refresh attempts. Unknown does not confirm completion.\n3. Report failed requests with available error details and avoid duplicate alerts by retaining previously reported request IDs.\n\n## Output\nA refresh health summary with failed requests and unresolved statuses.\n\n## Sources\n[Get Refresh History](https://learn.microsoft.com/en-us/rest/api/power-bi/datasets/get-refresh-history-in-group) · [Microsoft refresh monitoring guidance](https://learn.microsoft.com/en-us/power-bi/guidance/powerbi-implementation-planning-auditing-monitoring-data-level-auditing)',
    },
    {
      name: 'check-data-freshness',
      description:
        'Compare completed refresh history with a freshness deadline before distributing a KPI report.',
      content:
        '# Check Data Freshness\n\n## Steps\n1. Retrieve enough recent refresh history for the chosen semantic model.\n2. Find the most recent completed refresh with an end time and compare it with the agreed freshness deadline.\n3. Report stale or unknown freshness before publishing a KPI briefing. Refresh history does not include OneDrive refreshes or all refresh warnings.\n\n## Output\nThe last observed completed refresh and whether it meets the deadline.\n\n## Source\n[Microsoft data refresh guidance](https://learn.microsoft.com/en-us/power-bi/connect-data/refresh-data)',
    },
  ],
} as const satisfies BlockMeta
