import { TableauIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { TABLEAU_PDF_ORIENTATIONS, TABLEAU_PDF_PAGE_TYPES } from '@/tools/tableau/types'

const WORKBOOK_OPERATIONS = ['get_workbook', 'list_workbook_views', 'refresh_workbook']
const VIEW_OPERATIONS = ['get_view', 'get_view_data', 'get_view_image', 'get_view_pdf']
const RENDER_OPERATIONS = ['get_view_data', 'get_view_image', 'get_view_pdf']
const DATA_SOURCE_OPERATIONS = ['get_data_source', 'refresh_data_source']
const JOB_OPERATIONS = ['get_job', 'cancel_job']
const USAGE_OPERATIONS = ['list_views', 'get_view', 'list_workbook_views']
const FILTERED_LIST_OPERATIONS = [
  'list_projects',
  'list_workbooks',
  'list_views',
  'list_data_sources',
  'list_users',
  'list_groups',
  'list_jobs',
]
const SORTED_LIST_OPERATIONS = [
  'list_projects',
  'list_workbooks',
  'list_views',
  'list_data_sources',
  'list_users',
  'list_groups',
]
const PAGED_OPERATIONS = [...FILTERED_LIST_OPERATIONS, 'list_group_users']
const USER_LIST_OPERATIONS = ['list_users', 'list_group_users']
const REFRESH_OPERATIONS = ['refresh_workbook', 'refresh_data_source']

export const TableauBlock: BlockConfig = {
  type: 'tableau',
  name: 'Tableau',
  description: 'Read and refresh Tableau workbooks, views, and data sources',
  authMode: AuthMode.OAuth,
  longDescription:
    'Work with Tableau Cloud or Tableau Server: list and read projects, workbooks, views, and published data sources; export a view as CSV data, a PNG image, or a PDF; start extract refreshes and track or cancel the jobs; list users and groups; and query the Metadata API for lineage. Select a saved Tableau credential created with a personal access token.',
  category: 'tools',
  integrationType: IntegrationType.Analytics,
  docsLink: 'https://docs.sim.ai/integrations/tableau',
  bgColor: '#E97627',
  icon: TableauIcon,
  bestPractices: `
- Every call runs with the permissions of the user who owns the personal access token. List Users, Get User, List Groups, List Group Users, Get Job, List Jobs, and Cancel Job need a site or server administrator.
- One call returns one page. Read pagination.totalAvailable and raise pageNumber to get the next page; pageSize goes up to 1000.
- Filters use field:operator:value joined with commas, such as name:eq:Sales or updatedAt:gte:2026-01-01T00:00:00Z. Sorts use field:asc or field:desc.
- A refresh returns a job right away. Poll Get Job until finishCode is set: 0 succeeded, 1 failed, 2 canceled. For a refresh that runs through Tableau Bridge, 0 only means a Bridge client took the job; keep polling until finishCode is 3 (completed).
- Get View Data returns summary data as CSV, and only the first view's data for a dashboard. View filters take field names exactly as the view shows them.
- Tableau Cloud allows at most 20 concurrent export requests (data, image, PDF) and answers 429 beyond that.
- Metadata Query needs the Metadata API, which is always on in Tableau Cloud and must be enabled by an administrator on Tableau Server.
`,
  canvasPresentation: {
    defaultTitle: 'Tableau',
    sentences: {
      byOperation: {
        list_projects: ['List projects', { text: ', matching', field: 'filter' }],
        list_workbooks: ['List workbooks', { text: ', matching', field: 'filter' }],
        get_workbook: [{ text: 'Read workbook', field: 'workbookId', core: true }],
        list_workbook_views: [{ text: 'List views in workbook', field: 'workbookId', core: true }],
        refresh_workbook: [{ text: 'Refresh workbook', field: 'workbookId', core: true }],
        list_views: ['List views', { text: ', matching', field: 'filter' }],
        get_view: [{ text: 'Read view', field: 'viewId', core: true }],
        get_view_data: [
          { text: 'Export data of view', field: 'viewId', core: true },
          { text: ', filtered by', field: 'viewFilters' },
        ],
        get_view_image: [{ text: 'Render view', field: 'viewId', core: true }, 'as an image'],
        get_view_pdf: [{ text: 'Render view', field: 'viewId', core: true }, 'as a PDF'],
        list_data_sources: ['List data sources', { text: ', matching', field: 'filter' }],
        get_data_source: [{ text: 'Read data source', field: 'dataSourceId', core: true }],
        refresh_data_source: [{ text: 'Refresh data source', field: 'dataSourceId', core: true }],
        get_job: [{ text: 'Check job', field: 'jobId', core: true }],
        list_jobs: ['List jobs', { text: ', matching', field: 'filter' }],
        cancel_job: [{ text: 'Cancel job', field: 'jobId', core: true }],
        list_users: ['List users', { text: ', matching', field: 'filter' }],
        get_user: [{ text: 'Read user', field: 'userId', core: true }],
        list_groups: ['List groups', { text: ', matching', field: 'filter' }],
        list_group_users: [{ text: 'List users in group', field: 'groupId', core: true }],
        metadata_query: [{ text: 'Query the Metadata API with', field: 'query', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Workbooks', id: 'list_workbooks', group: 'Workbooks' },
        { label: 'Get Workbook', id: 'get_workbook', group: 'Workbooks' },
        { label: 'List Workbook Views', id: 'list_workbook_views', group: 'Workbooks' },
        { label: 'Refresh Workbook', id: 'refresh_workbook', group: 'Workbooks' },
        { label: 'List Views', id: 'list_views', group: 'Views' },
        { label: 'Get View', id: 'get_view', group: 'Views' },
        { label: 'Get View Data', id: 'get_view_data', group: 'Views' },
        { label: 'Get View Image', id: 'get_view_image', group: 'Views' },
        { label: 'Get View PDF', id: 'get_view_pdf', group: 'Views' },
        { label: 'List Data Sources', id: 'list_data_sources', group: 'Data Sources' },
        { label: 'Get Data Source', id: 'get_data_source', group: 'Data Sources' },
        { label: 'Refresh Data Source', id: 'refresh_data_source', group: 'Data Sources' },
        { label: 'Get Job', id: 'get_job', group: 'Jobs' },
        { label: 'List Jobs', id: 'list_jobs', group: 'Jobs' },
        { label: 'Cancel Job', id: 'cancel_job', group: 'Jobs' },
        { label: 'List Users', id: 'list_users', group: 'Users and Groups' },
        { label: 'Get User', id: 'get_user', group: 'Users and Groups' },
        { label: 'List Groups', id: 'list_groups', group: 'Users and Groups' },
        { label: 'List Group Users', id: 'list_group_users', group: 'Users and Groups' },
        { label: 'List Projects', id: 'list_projects', group: 'Site' },
        { label: 'Metadata Query', id: 'metadata_query', group: 'Site' },
      ],
      value: () => 'list_workbooks',
    },
    {
      id: 'credential',
      title: 'Tableau Account',
      type: 'oauth-input',
      serviceId: 'tableau',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Tableau credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Tableau Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'workbookId',
      title: 'Workbook ID',
      type: 'short-input',
      placeholder: 'Enter workbook ID',
      condition: { field: 'operation', value: WORKBOOK_OPERATIONS },
      required: { field: 'operation', value: WORKBOOK_OPERATIONS },
    },
    {
      id: 'viewId',
      title: 'View ID',
      type: 'short-input',
      placeholder: 'Enter view ID',
      condition: { field: 'operation', value: VIEW_OPERATIONS },
      required: { field: 'operation', value: VIEW_OPERATIONS },
    },
    {
      id: 'dataSourceId',
      title: 'Data Source ID',
      type: 'short-input',
      placeholder: 'Enter data source ID',
      condition: { field: 'operation', value: DATA_SOURCE_OPERATIONS },
      required: { field: 'operation', value: DATA_SOURCE_OPERATIONS },
    },
    {
      id: 'jobId',
      title: 'Job ID',
      type: 'short-input',
      placeholder: 'Enter job ID',
      condition: { field: 'operation', value: JOB_OPERATIONS },
      required: { field: 'operation', value: JOB_OPERATIONS },
    },
    {
      id: 'userId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'Enter user ID',
      condition: { field: 'operation', value: 'get_user' },
      required: { field: 'operation', value: 'get_user' },
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'Enter group ID',
      condition: { field: 'operation', value: 'list_group_users' },
      required: { field: 'operation', value: 'list_group_users' },
    },
    {
      id: 'query',
      title: 'GraphQL Query',
      type: 'long-input',
      placeholder: '{ publishedDatasources { name downstreamWorkbooks { name } } }',
      condition: { field: 'operation', value: 'metadata_query' },
      required: { field: 'operation', value: 'metadata_query' },
      wandConfig: {
        enabled: true,
        prompt:
          'Write a GraphQL query for the Tableau Metadata API from the request. Use its objects such as workbooks, publishedDatasources, embeddedDatasources, databases, databaseTables, columns, and fields, and their relationships such as downstreamWorkbooks, upstreamTables, and owner. Return ONLY the GraphQL query.',
        placeholder: 'Describe the content or lineage to look up...',
      },
    },
    {
      id: 'variables',
      title: 'Variables',
      type: 'code',
      language: 'json',
      placeholder: '{ "name": "Superstore" }',
      condition: { field: 'operation', value: 'metadata_query' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object of GraphQL variable values for the query. Return ONLY the JSON object.',
        placeholder: 'Describe the variable values...',
        generationType: 'json-object',
      },
    },
    {
      id: 'viewFilters',
      title: 'View Filters',
      type: 'code',
      language: 'json',
      placeholder: '{ "Region": "West", "Year": "2025,2026" }',
      condition: { field: 'operation', value: RENDER_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object mapping Tableau view field names to the values to filter on. Separate several values for one field with commas in one string. Return ONLY the JSON object.',
        placeholder: 'Describe how to filter the view...',
        generationType: 'json-object',
      },
    },
    {
      id: 'resolution',
      title: 'Resolution',
      type: 'dropdown',
      options: [
        { label: 'Standard', id: '' },
        { label: 'High', id: 'high' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_view_image' },
      mode: 'advanced',
    },
    {
      id: 'pageType',
      title: 'Page Size',
      type: 'dropdown',
      options: [
        { label: 'Legal (default)', id: '' },
        ...TABLEAU_PDF_PAGE_TYPES.filter((type) => type !== 'Legal').map((type) => ({
          label: type,
          id: type,
        })),
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_view_pdf' },
      mode: 'advanced',
    },
    {
      id: 'orientation',
      title: 'Orientation',
      type: 'dropdown',
      options: TABLEAU_PDF_ORIENTATIONS.map((orientation) => ({
        label: orientation,
        id: orientation,
      })),
      value: () => 'Portrait',
      condition: { field: 'operation', value: 'get_view_pdf' },
      mode: 'advanced',
    },
    {
      id: 'maxAge',
      title: 'Max Cache Age (minutes)',
      type: 'short-input',
      placeholder: 'Defaults to the server cache setting',
      condition: { field: 'operation', value: ['get_view_image', 'get_view_pdf'] },
      mode: 'advanced',
    },
    {
      id: 'includeUsageStatistics',
      title: 'Include Usage Statistics',
      type: 'switch',
      condition: { field: 'operation', value: USAGE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'filter',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'name:eq:Sales',
      condition: { field: 'operation', value: FILTERED_LIST_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Tableau REST API filter expression from the request: field:operator:value terms joined with commas, using operators such as eq, cieq, in, gt, gte, lt, lte, and like for supported name fields only (has works only for List Jobs), and UTC timestamps like 2026-01-01T00:00:00Z. Return ONLY the filter expression.',
        placeholder: 'Describe what to filter by...',
      },
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'short-input',
      placeholder: 'name:asc',
      condition: { field: 'operation', value: SORTED_LIST_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a Tableau REST API sort expression from the request: field:asc or field:desc terms joined with commas, such as updatedAt:desc,name:asc. Return ONLY the sort expression.',
        placeholder: 'Describe how to order the results...',
      },
    },
    {
      id: 'pageSize',
      title: 'Page Size',
      type: 'short-input',
      placeholder: '1 to 1000 (default 100)',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'pageNumber',
      title: 'Page Number',
      type: 'short-input',
      placeholder: 'Defaults to 1',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'tableau_list_workbooks',
      'tableau_get_workbook',
      'tableau_list_workbook_views',
      'tableau_refresh_workbook',
      'tableau_list_views',
      'tableau_get_view',
      'tableau_get_view_data',
      'tableau_get_view_image',
      'tableau_get_view_pdf',
      'tableau_list_data_sources',
      'tableau_get_data_source',
      'tableau_refresh_data_source',
      'tableau_get_job',
      'tableau_list_jobs',
      'tableau_cancel_job',
      'tableau_list_users',
      'tableau_get_user',
      'tableau_list_groups',
      'tableau_list_group_users',
      'tableau_list_projects',
      'tableau_metadata_query',
    ],
    config: {
      tool: (params) => `tableau_${params.operation}`,
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Tableau credential ID' },
    workbookId: { type: 'string', description: 'Workbook ID' },
    viewId: { type: 'string', description: 'View ID' },
    dataSourceId: { type: 'string', description: 'Data source ID' },
    jobId: { type: 'string', description: 'Job ID' },
    userId: { type: 'string', description: 'User ID' },
    groupId: { type: 'string', description: 'Group ID' },
    query: { type: 'string', description: 'Metadata API GraphQL query' },
    variables: { type: 'json', description: 'GraphQL variable values' },
    viewFilters: { type: 'json', description: 'View filters as field name to value' },
    resolution: { type: 'string', description: 'Image resolution (high)' },
    pageType: { type: 'string', description: 'PDF page size' },
    orientation: { type: 'string', description: 'PDF orientation (Portrait or Landscape)' },
    maxAge: { type: 'number', description: 'Longest cache age in minutes' },
    includeUsageStatistics: { type: 'boolean', description: 'Include view counts' },
    filter: { type: 'string', description: 'Filter expression' },
    sort: { type: 'string', description: 'Sort expression' },
    pageSize: { type: 'number', description: 'Results per page' },
    pageNumber: { type: 'number', description: 'Page number, from 1' },
  },
  outputs: {
    projects: {
      type: 'array',
      description:
        'Projects (id, name, description, parentProjectId, contentPermissions, ownerId, createdAt, updatedAt)',
      condition: { field: 'operation', value: 'list_projects' },
    },
    workbooks: {
      type: 'array',
      description:
        'Workbooks (id, name, description, webpageUrl, projectId, projectName, ownerId, size, tags, createdAt, updatedAt)',
      condition: { field: 'operation', value: 'list_workbooks' },
    },
    workbook: {
      type: 'json',
      description:
        'Workbook (id, name, description, webpageUrl, defaultViewId, projectId, projectName, ownerId, ownerName, tags)',
      condition: { field: 'operation', value: 'get_workbook' },
    },
    views: {
      type: 'array',
      description:
        'Views (id, name, contentUrl, viewUrlName, workbookId, ownerId, projectId, totalViewCount, tags)',
      condition: {
        field: 'operation',
        value: ['get_workbook', 'list_workbook_views', 'list_views'],
      },
    },
    view: {
      type: 'json',
      description:
        'View (id, name, contentUrl, viewUrlName, workbookId, ownerId, projectId, totalViewCount, tags)',
      condition: { field: 'operation', value: 'get_view' },
    },
    csv: {
      type: 'string',
      description: 'View data in CSV format, with a header row',
      condition: { field: 'operation', value: 'get_view_data' },
    },
    file: {
      type: 'file',
      description: 'The rendered view (PNG image or PDF)',
      condition: { field: 'operation', value: ['get_view_image', 'get_view_pdf'] },
    },
    dataSources: {
      type: 'array',
      description:
        'Data sources (id, name, type, description, projectId, projectName, ownerId, hasExtracts, isCertified, tags)',
      condition: { field: 'operation', value: 'list_data_sources' },
    },
    dataSource: {
      type: 'json',
      description:
        'Data source (id, name, type, description, projectId, ownerId, hasExtracts, isCertified, certificationNote, tags)',
      condition: { field: 'operation', value: 'get_data_source' },
    },
    job: {
      type: 'json',
      description:
        'Job (id, mode, type, progress, finishCode, createdAt, updatedAt, completedAt, statusNotes)',
      condition: { field: 'operation', value: ['get_job', ...REFRESH_OPERATIONS] },
    },
    targetId: {
      type: 'string',
      description: 'ID of the workbook or data source being refreshed',
      condition: { field: 'operation', value: REFRESH_OPERATIONS },
    },
    targetName: {
      type: 'string',
      description: 'Name of the workbook or data source being refreshed',
      condition: { field: 'operation', value: REFRESH_OPERATIONS },
    },
    jobs: {
      type: 'array',
      description: 'Jobs (id, status, jobType, priority, createdAt, startedAt, endedAt)',
      condition: { field: 'operation', value: 'list_jobs' },
    },
    jobId: {
      type: 'string',
      description: 'ID of the canceled job',
      condition: { field: 'operation', value: 'cancel_job' },
    },
    users: {
      type: 'array',
      description: 'Users (id, name, fullName, email, siteRole, lastLogin, domainName)',
      condition: { field: 'operation', value: USER_LIST_OPERATIONS },
    },
    user: {
      type: 'json',
      description: 'User (id, name, fullName, email, siteRole, lastLogin, language, locale)',
      condition: { field: 'operation', value: 'get_user' },
    },
    groups: {
      type: 'array',
      description: 'Groups (id, name, domainName, minimumSiteRole, grantLicenseMode)',
      condition: { field: 'operation', value: 'list_groups' },
    },
    pagination: {
      type: 'json',
      description: 'Paging details (pageNumber, pageSize, totalAvailable)',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    data: {
      type: 'json',
      description: 'Metadata API query result, shaped by the query',
      condition: { field: 'operation', value: 'metadata_query' },
    },
    errors: {
      type: 'array',
      description: 'GraphQL errors for the query (message)',
      condition: { field: 'operation', value: 'metadata_query' },
    },
  },
}

export const TableauBlockMeta = {
  tags: ['data-analytics', 'automation'],
  url: 'https://www.tableau.com',
  templates: [
    {
      icon: TableauIcon,
      title: 'Tableau dashboard digest',
      prompt:
        'Build a scheduled weekday workflow that exports a Tableau sales dashboard view as a PNG image and its data as CSV, has an agent summarize the changes since yesterday, and posts the summary with the image to a Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'sales',
      tags: ['analytics', 'reporting'],
      alsoIntegrations: ['slack'],
      featured: true,
    },
    {
      icon: TableauIcon,
      title: 'Tableau refresh after load',
      prompt:
        'Create a workflow that starts a Tableau data source extract refresh when a nightly data load finishes, checks the refresh job until it completes, and posts to Slack whether it succeeded or failed.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['analytics', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau failed refresh monitor',
      prompt:
        'Build a scheduled hourly workflow that lists failed Tableau refresh jobs, reads the details of each one, and opens a Jira ticket for every data source whose refresh failed.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['monitoring', 'analytics'],
      alsoIntegrations: ['jira'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau report by email',
      prompt:
        'Create a scheduled monthly workflow that exports a Tableau finance view as a landscape PDF filtered to each region and emails each regional PDF to that region’s manager with Gmail.',
      modules: ['scheduled', 'files', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'analytics'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau content inventory',
      prompt:
        'Build a scheduled weekly workflow that lists every Tableau project, workbook, and published data source, and writes them with their owners and last-updated dates to a table for content governance.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'sync'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau stale content cleanup',
      prompt:
        'Create a scheduled monthly workflow that lists Tableau views with usage statistics, finds workbooks whose views were barely seen and have not been updated in six months, and sends the owners a Slack message asking whether to archive them.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['analytics', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau license review',
      prompt:
        'Build a scheduled monthly workflow that lists Tableau users with their site roles and last sign-in, flags licensed users who have not signed in for 90 days, and writes the list to a table for the admin team.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'reporting'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau data question answerer',
      prompt:
        'Create an agent that answers questions about business metrics by finding the right Tableau view, exporting its data as CSV with filters that match the question, and replying with the numbers and a link to the view.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['analytics', 'agent'],
    },
    {
      icon: TableauIcon,
      title: 'Tableau lineage impact check',
      prompt:
        'Build a workflow that, given a database table name, queries the Tableau Metadata API for the published data sources and workbooks built on it, and posts the affected dashboards and their owners to Slack before a schema change.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['analytics', 'governance'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'summarize-tableau-view',
      description:
        'Export a Tableau view as CSV and summarize the key numbers and trends in plain language.',
      content:
        '# Summarize Tableau View\n\nTurn a Tableau view into a short written summary.\n\n## Steps\n1. If only a name is given, run List Views with a filter such as name:eq:<name> to find the view ID.\n2. Run Get View Data for the view, adding view filters when the request names a region, period, or other field value.\n3. Read the CSV and pick out totals, the largest changes, and anything unusual.\n\n## Output\nA few sentences with the key figures, plus the view name.',
    },
    {
      name: 'refresh-tableau-extract',
      description:
        'Start an extract refresh of a Tableau data source or workbook and report whether it succeeded.',
      content:
        '# Refresh Tableau Extract\n\nRefresh a Tableau extract on demand.\n\n## Steps\n1. Find the data source with List Data Sources (or the workbook with List Workbooks) using a name filter.\n2. Run Refresh Data Source or Refresh Workbook and keep the returned job ID.\n3. Run Get Job with that ID until finishCode is set: 0 succeeded, 1 failed, 2 canceled. For a data source refreshed through Tableau Bridge, 0 only means a Bridge client took the job; keep polling until finishCode is 3 (completed). Read statusNotes when it failed.\n\n## Output\nWhat was refreshed, the job ID, and the result.',
    },
    {
      name: 'share-tableau-dashboard-snapshot',
      description: 'Render a Tableau view as an image or PDF to share with people outside Tableau.',
      content:
        '# Share Tableau Dashboard Snapshot\n\nCapture a Tableau view to share.\n\n## Steps\n1. Find the view with List Views or List Workbook Views.\n2. Run Get View Image for a PNG, or Get View PDF for a PDF (choose page size and orientation), with view filters if the request names a subset.\n3. Attach the file where it is needed.\n\n## Output\nThe rendered file and the view it came from.',
    },
    {
      name: 'audit-tableau-licenses',
      description:
        'List Tableau users by site role and flag licensed users who have not signed in recently.',
      content:
        '# Audit Tableau Licenses\n\nFind unused Tableau licenses. Needs a site administrator token.\n\n## Steps\n1. Run List Users with pageSize 1000, raising pageNumber until every user is read.\n2. Group users by siteRole and find licensed users whose lastLogin is empty or older than the cutoff.\n\n## Output\nCounts by site role and the list of inactive licensed users.',
    },
    {
      name: 'trace-tableau-lineage',
      description:
        'Use the Tableau Metadata API to find which workbooks and data sources depend on a database table.',
      content:
        '# Trace Tableau Lineage\n\nFind what breaks if a table changes.\n\n## Steps\n1. Run Metadata Query with a query such as { databaseTables(filter: {name: "orders"}) { name downstreamDatasources { name } downstreamWorkbooks { name owner { name } } } }.\n2. Collect the data sources and workbooks, with their owners.\n\n## Output\nThe affected data sources and workbooks, and who owns them.',
    },
  ],
} as const satisfies BlockMeta
