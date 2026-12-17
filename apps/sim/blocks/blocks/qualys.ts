import { QualysIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation } from '@/blocks/utils'

const PM_JOB_OPERATIONS = [
  'pm_get_job',
  'pm_list_job_runs',
  'pm_get_job_results',
  'pm_create_job_progress_report',
]
const PLATFORM_OPERATIONS = [
  'pm_list_jobs',
  'pm_get_patches',
  'pm_list_assets',
  'pm_list_patches',
  'mtg_list_jobs',
]
const PAGED_OPERATIONS = [
  'pm_list_jobs',
  'pm_get_job_results',
  'pm_list_assets',
  'pm_list_patches',
  'mtg_list_jobs',
  'mtg_get_job_results',
]
const SORTED_OPERATIONS = [
  'pm_get_job_results',
  'pm_list_assets',
  'pm_list_patches',
  'mtg_list_jobs',
  'mtg_get_job_results',
]
const JOB_RUN_OPERATIONS = ['pm_get_job_results', 'pm_create_job_progress_report']
const VMDR_HOST_OPERATIONS = ['list_host_detections', 'list_hosts']
const ASSET_FILTER_OPERATIONS = ['search_assets', 'count_assets']
const SOFTWARE_OPERATIONS = ['search_assets', 'get_asset']
const JOB_RESULT_OPERATIONS = ['pm_get_job_results', 'mtg_get_job_results']
const JOB_LIST_OPERATIONS = ['pm_list_jobs', 'mtg_list_jobs']

/** Canonical `jobId` group: the basic job picker and its advanced ID field. */
const JOB_FIELD = ['jobSelector', 'manualJobId'] as const

export const QualysBlock: BlockConfig = {
  type: 'qualys',
  name: 'Qualys',
  description: 'Read patch jobs, vulnerabilities and asset inventory from Qualys',
  authMode: AuthMode.OAuth,
  longDescription:
    'Read Qualys Patch Management jobs, per-device results and job progress reports, mitigation jobs, VMDR host detections with Qualys Detection Scores and CISA Known Exploited Vulnerabilities flags, KnowledgeBase and CVE scores, and CyberSecurity Asset Management inventory. Select a saved Qualys credential created with a Qualys API client or an API user.',
  category: 'tools',
  integrationType: IntegrationType.Security,
  docsLink: 'https://docs.sim.ai/integrations/qualys',
  bgColor: '#FFFFFF',
  icon: QualysIcon,
  bestPractices: `
- One call returns one page. Page Patch Management lists with pageNumber, host lists by passing nextIdMin back as idMin, and asset searches by passing lastSeenAssetId back.
- Patch Management lists return at most 10,000 records in all; paging stops there, so narrow the query to reach the rest.
- Patch Management covers Windows and Linux only. Macs appear in List Host Detections, List Hosts and the asset tools.
- List Host Detections, List Hosts, Get Vulnerability Details and Get CVE Scores need a credential connected with a Qualys API client; a username-and-password credential reads Patch Management and asset inventory only.
- A device's patch failure reason codes appear only in a job progress report. Qualys allows each report call (Create Job Progress Report, List Reports and Download Report) only 10 times an hour for the whole subscription, and other users of the subscription share that budget. Create the report once per job run, wait several minutes (a Wait block in a workflow), then call Download Report once, or List Reports once to check it. Never poll List Reports or retry in a loop. The download includes what each reason code means.
- A detection's cisaVuln flag, a KnowledgeBase entry's isCisaKev flag and a CVE score's cisaVuln flag all mean the CISA Known Exploited Vulnerabilities catalog lists it.
- To find the patch for a detection, send its assetId and qid to Get Remediation Insights.
`,
  canvasPresentation: {
    defaultTitle: 'Qualys',
    sentences: {
      byOperation: {
        pm_list_jobs: [
          'List patch jobs',
          { text: 'for', field: 'platform' },
          { text: ', matching', field: 'filter' },
        ],
        pm_get_job: [{ text: 'Read patch job', field: JOB_FIELD, core: true }],
        pm_list_job_runs: [{ text: 'List runs of patch job', field: JOB_FIELD, core: true }],
        pm_get_job_results: [
          { text: 'Read device results of patch job', field: JOB_FIELD, core: true },
          { text: ', run', field: 'jobInstanceId' },
        ],
        pm_create_job_progress_report: [
          { text: 'Request a progress report for patch job', field: JOB_FIELD, core: true },
          { text: ', run', field: 'jobInstanceId' },
        ],
        pm_list_reports: ['List reports'],
        pm_download_report: [{ text: 'Download report', field: 'reportId', core: true }],
        pm_get_patches: [{ text: 'Read patches', field: 'patchIds', core: true }],
        pm_list_assets: [
          'List patch devices',
          { text: 'for', field: 'platform' },
          { text: ', matching', field: 'query' },
        ],
        pm_list_patches: [
          'List patches',
          { text: 'for', field: 'platform' },
          { text: ', matching', field: 'query' },
        ],
        pm_get_remediation_insights: [
          { text: 'Find patches for vulnerabilities', field: 'pairs', core: true },
        ],
        mtg_list_jobs: ['List mitigation jobs', { text: 'for', field: 'platform' }],
        mtg_get_job_results: [
          { text: 'Read device results of mitigation job', field: 'mitigationJobId', core: true },
        ],
        list_host_detections: [
          'List host detections',
          { text: ', severity', field: 'severities' },
          { text: ', QIDs', field: 'detectionQids' },
          { text: ', tagged', field: 'tagNames' },
        ],
        list_hosts: ['List hosts', { text: ', tagged', field: 'tagNames' }],
        get_kb_vulnerabilities: [{ text: 'Look up QIDs', field: 'qids', core: true }],
        get_cve_scores: [{ text: 'Score CVEs', field: 'cves', core: true }],
        search_assets: ['Search assets', { text: ', matching', field: 'filters' }],
        count_assets: ['Count assets', { text: ', matching', field: 'filters' }],
        get_asset: [{ text: 'Read asset', field: 'assetId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Patch Jobs', id: 'pm_list_jobs', group: 'Patch Management' },
        { label: 'Get Patch Job', id: 'pm_get_job', group: 'Patch Management' },
        { label: 'List Patch Job Runs', id: 'pm_list_job_runs', group: 'Patch Management' },
        { label: 'Get Patch Job Results', id: 'pm_get_job_results', group: 'Patch Management' },
        {
          label: 'Create Job Progress Report',
          id: 'pm_create_job_progress_report',
          group: 'Patch Management',
        },
        { label: 'List Reports', id: 'pm_list_reports', group: 'Patch Management' },
        { label: 'Download Report', id: 'pm_download_report', group: 'Patch Management' },
        { label: 'Get Patch Details', id: 'pm_get_patches', group: 'Patch Management' },
        { label: 'List Patch Assets', id: 'pm_list_assets', group: 'Patch Management' },
        { label: 'List Patches', id: 'pm_list_patches', group: 'Patch Management' },
        {
          label: 'Get Remediation Insights',
          id: 'pm_get_remediation_insights',
          group: 'Patch Management',
        },
        { label: 'List Mitigation Jobs', id: 'mtg_list_jobs', group: 'Patch Management' },
        {
          label: 'Get Mitigation Job Results',
          id: 'mtg_get_job_results',
          group: 'Patch Management',
        },
        { label: 'List Host Detections', id: 'list_host_detections', group: 'Vulnerabilities' },
        {
          label: 'Get Vulnerability Details',
          id: 'get_kb_vulnerabilities',
          group: 'Vulnerabilities',
        },
        { label: 'Get CVE Scores', id: 'get_cve_scores', group: 'Vulnerabilities' },
        { label: 'List Hosts', id: 'list_hosts', group: 'Assets' },
        { label: 'Search Assets', id: 'search_assets', group: 'Assets' },
        { label: 'Count Assets', id: 'count_assets', group: 'Assets' },
        { label: 'Get Asset', id: 'get_asset', group: 'Assets' },
      ],
      value: () => 'pm_list_jobs',
    },
    {
      id: 'credential',
      title: 'Qualys Account',
      type: 'oauth-input',
      serviceId: 'qualys',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Qualys credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Qualys Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'platform',
      title: 'Platform',
      type: 'dropdown',
      options: [
        { label: 'Windows (default)', id: '' },
        { label: 'Linux', id: 'Linux' },
      ],
      value: () => '',
      condition: { field: 'operation', value: PLATFORM_OPERATIONS },
    },
    {
      id: 'jobSelector',
      title: 'Patch Job',
      type: 'project-selector',
      canonicalParamId: 'jobId',
      placeholder: 'Select patch job',
      canvasNoun: 'a patch job',
      mode: 'basic',
      serviceId: 'qualys',
      selectorKey: 'qualys.jobs',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: PM_JOB_OPERATIONS },
      required: { field: 'operation', value: PM_JOB_OPERATIONS },
    },
    {
      id: 'manualJobId',
      title: 'Patch Job ID',
      type: 'short-input',
      canonicalParamId: 'jobId',
      placeholder: 'Enter patch job ID',
      canvasNoun: 'a patch job',
      mode: 'advanced',
      condition: { field: 'operation', value: PM_JOB_OPERATIONS },
      required: { field: 'operation', value: PM_JOB_OPERATIONS },
    },
    {
      id: 'mitigationJobId',
      title: 'Mitigation Job ID',
      type: 'short-input',
      placeholder: 'Mitigation job ID (from List Mitigation Jobs)',
      condition: { field: 'operation', value: 'mtg_get_job_results' },
      required: { field: 'operation', value: 'mtg_get_job_results' },
    },
    {
      id: 'jobInstanceId',
      title: 'Run ID',
      type: 'short-input',
      placeholder: 'jobInstanceId from List Patch Job Runs (default: latest run)',
      condition: { field: 'operation', value: JOB_RUN_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'includeActionReport',
      title: 'Include Action Results',
      type: 'switch',
      condition: { field: 'operation', value: 'pm_create_job_progress_report' },
      mode: 'advanced',
    },
    {
      id: 'reportId',
      title: 'Report ID',
      type: 'short-input',
      placeholder: 'Report ID (from Create Job Progress Report or List Reports)',
      condition: { field: 'operation', value: 'pm_download_report' },
      required: { field: 'operation', value: 'pm_download_report' },
    },
    {
      id: 'limit',
      title: 'Reports',
      type: 'short-input',
      placeholder: 'How many reports to list (1-100)',
      condition: { field: 'operation', value: 'pm_list_reports' },
      mode: 'advanced',
    },
    {
      id: 'patchIds',
      title: 'Patch IDs',
      type: 'long-input',
      placeholder: 'Comma-separated patch IDs',
      condition: { field: 'operation', value: 'pm_get_patches' },
      required: { field: 'operation', value: 'pm_get_patches' },
    },
    {
      id: 'pairs',
      title: 'Devices and QIDs',
      type: 'code',
      language: 'json',
      placeholder: '[{"assetId": 12345678, "qid": 105943}]',
      condition: { field: 'operation', value: 'pm_get_remediation_insights' },
      required: { field: 'operation', value: 'pm_get_remediation_insights' },
    },
    {
      id: 'filter',
      title: 'Filter (QQL)',
      type: 'short-input',
      placeholder: 'e.g., status:Completed',
      condition: {
        field: 'operation',
        value: ['pm_list_jobs', 'pm_get_job_results', 'mtg_list_jobs'],
      },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Write a Qualys Patch Management QQL filter for what the user describes. Use Qualys QQL: token:value pairs, quoting values with spaces, joined with and/or. Examples: status:Completed, tags.name:"cloud agent". Return ONLY the QQL filter, no other text.',
        placeholder: 'Describe which jobs or results to keep...',
      },
    },
    {
      id: 'query',
      title: 'Query (QQL)',
      type: 'short-input',
      placeholder: "e.g., vendorSeverity:'Critical'",
      condition: {
        field: 'operation',
        value: ['pm_list_assets', 'pm_list_patches', 'mtg_get_job_results'],
      },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          "Write a Qualys Patch Management QQL query for what the user describes. Use Qualys QQL: token:value pairs, quoting values with spaces, joined with and/or. Examples: name:'web-01', vendorSeverity:'Critical', status:Enabled. Return ONLY the QQL query, no other text.",
        placeholder: 'Describe which devices or patches to list...',
      },
    },
    {
      id: 'havingQuery',
      title: 'Having Query (QQL)',
      type: 'short-input',
      placeholder: 'e.g., appFamily:Firefox',
      condition: { field: 'operation', value: ['pm_list_assets', 'pm_list_patches'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Write a Qualys Patch Management QQL query on the related records (patches for a device list, devices for a patch list) for what the user describes. Use Qualys QQL: token:value pairs, quoting values with spaces, joined with and/or. Example: appFamily:Firefox. Return ONLY the QQL query, no other text.',
        placeholder: 'Describe the related patches or devices...',
      },
    },
    {
      id: 'qids',
      title: 'QIDs',
      type: 'short-input',
      placeholder: 'Comma-separated QIDs or ranges (e.g., 105943,90000-90010)',
      condition: { field: 'operation', value: 'get_kb_vulnerabilities' },
      required: { field: 'operation', value: 'get_kb_vulnerabilities' },
    },
    {
      id: 'detectionQids',
      title: 'QIDs',
      type: 'short-input',
      placeholder: 'Comma-separated QIDs or ranges (e.g., 105943,90000-90010)',
      condition: { field: 'operation', value: 'list_host_detections' },
      mode: 'advanced',
    },
    {
      id: 'kbDetails',
      title: 'Details',
      type: 'dropdown',
      options: [
        { label: 'Basic (default)', id: '' },
        { label: 'All (adds diagnosis and solution)', id: 'All' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_kb_vulnerabilities' },
    },
    {
      id: 'cves',
      title: 'CVEs',
      type: 'short-input',
      placeholder: 'Comma-separated CVE IDs (e.g., CVE-2021-44228)',
      condition: { field: 'operation', value: 'get_cve_scores' },
      required: { field: 'operation', value: 'get_cve_scores' },
      wandConfig: {
        enabled: true,
        prompt:
          'List the CVE IDs for the vulnerabilities the user names, in the form CVE-YYYY-NNNNN. Return ONLY the CVE IDs, comma-separated, no other text.',
        placeholder: 'Name the vulnerabilities, e.g., Log4Shell...',
      },
    },
    {
      id: 'qvsDetails',
      title: 'Details',
      type: 'dropdown',
      options: [
        { label: 'All, with contributing factors (default)', id: '' },
        { label: 'Basic (score only)', id: 'Basic' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_cve_scores' },
    },
    {
      id: 'severities',
      title: 'Severities',
      type: 'short-input',
      placeholder: 'e.g., 4-5',
      condition: { field: 'operation', value: 'list_host_detections' },
      mode: 'advanced',
    },
    {
      id: 'status',
      title: 'Detection Statuses',
      type: 'short-input',
      placeholder: 'New,Active,Re-Opened (default) or Fixed',
      condition: { field: 'operation', value: 'list_host_detections' },
      mode: 'advanced',
    },
    {
      id: 'detectionUpdatedSince',
      title: 'Updated Since',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ (UTC)',
      condition: { field: 'operation', value: 'list_host_detections' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a UTC timestamp in the format YYYY-MM-DDTHH:MM:SSZ for the date the user describes. Return ONLY the timestamp, no other text.',
        generationType: 'timestamp',
      },
    },
    {
      id: 'tagNames',
      title: 'Asset Tags',
      type: 'short-input',
      placeholder: 'Comma-separated tag names',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'tagMatch',
      title: 'Tag Match',
      type: 'dropdown',
      options: [
        { label: 'Any tag (default)', id: '' },
        { label: 'All tags', id: 'all' },
      ],
      value: () => '',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'osPattern',
      title: 'Operating System Pattern',
      type: 'short-input',
      placeholder: 'Regular expression (e.g., ^Windows)',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'hostIds',
      title: 'Host IDs',
      type: 'short-input',
      placeholder: 'Comma-separated host IDs or ranges',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'includeResults',
      title: 'Include Scan Evidence',
      type: 'switch',
      condition: { field: 'operation', value: 'list_host_detections' },
      mode: 'advanced',
    },
    {
      id: 'truncationLimit',
      title: 'Hosts per Page',
      type: 'short-input',
      placeholder: '1-1000 (default 100)',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'idMin',
      title: 'Start From Host ID',
      type: 'short-input',
      placeholder: 'nextIdMin from the previous page',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'filters',
      title: 'Filters',
      type: 'code',
      language: 'json',
      placeholder: '[{"field": "operatingSystem.category1", "operator": "EQUALS", "value": "Mac"}]',
      condition: { field: 'operation', value: ASSET_FILTER_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Write Qualys CyberSecurity Asset Management filters for what the user describes, as a JSON array of {"field", "operator", "value"} objects with string values. Fields include asset.name, operatingSystem.category1 (e.g., Mac, Linux), operatingSystem.lifecycle.stage (e.g., EOL, EOL/EOS), hardware.manufacturer, hardware.lifecycle.stage and agent.errorStatus. Text operators: EQUALS, NOT_EQUALS, CONTAINS, IN. Boolean fields take EQUALS with "true" or "false". Return ONLY the JSON array, no other text.',
        placeholder: 'Describe the assets to find...',
        generationType: 'json-array',
      },
    },
    {
      id: 'filterOperation',
      title: 'Combine Filters',
      type: 'dropdown',
      options: [
        { label: 'All filters, AND (default)', id: '' },
        { label: 'Any filter (OR)', id: 'OR' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ASSET_FILTER_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'assetId',
      title: 'Asset ID',
      type: 'short-input',
      placeholder: 'CSAM asset ID',
      condition: { field: 'operation', value: 'get_asset' },
      required: { field: 'operation', value: 'get_asset' },
    },
    {
      id: 'includeSoftware',
      title: 'Include Installed Software',
      type: 'switch',
      condition: { field: 'operation', value: SOFTWARE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'lastSeenAssetId',
      title: 'Start After Asset ID',
      type: 'short-input',
      placeholder: 'lastSeenAssetId from the previous page',
      condition: { field: 'operation', value: 'search_assets' },
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'short-input',
      placeholder: 'JSON, e.g., [{"status":"asc"}]',
      condition: { field: 'operation', value: SORTED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'pageNumber',
      title: 'Page',
      type: 'short-input',
      placeholder: 'Page number, from 0',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'pageSize',
      title: 'Page Size',
      type: 'short-input',
      placeholder: 'Rows per page',
      condition: { field: 'operation', value: [...PAGED_OPERATIONS, 'search_assets'] },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'qualys_pm_list_jobs',
      'qualys_pm_get_job',
      'qualys_pm_list_job_runs',
      'qualys_pm_get_job_results',
      'qualys_pm_create_job_progress_report',
      'qualys_pm_list_reports',
      'qualys_pm_download_report',
      'qualys_pm_get_patches',
      'qualys_pm_list_assets',
      'qualys_pm_list_patches',
      'qualys_pm_get_remediation_insights',
      'qualys_mtg_list_jobs',
      'qualys_mtg_get_job_results',
      'qualys_list_host_detections',
      'qualys_get_kb_vulnerabilities',
      'qualys_get_cve_scores',
      'qualys_list_hosts',
      'qualys_search_assets',
      'qualys_count_assets',
      'qualys_get_asset',
    ],
    config: {
      tool: (params) => `qualys_${params.operation}`,
      params: (params, context) => {
        switch (mapperOperation(params, context)) {
          case 'mtg_get_job_results':
            return { jobId: blockFieldOrToolArg(context, params.mitigationJobId, params.jobId) }
          case 'list_host_detections':
            return { qids: blockFieldOrToolArg(context, params.detectionQids, params.qids) }
          case 'get_kb_vulnerabilities':
            return { details: blockFieldOrToolArg(context, params.kbDetails, params.details) }
          case 'get_cve_scores':
            return { details: blockFieldOrToolArg(context, params.qvsDetails, params.details) }
          default:
            return {}
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Qualys credential ID' },
    platform: { type: 'string', description: 'Windows or Linux' },
    jobId: { type: 'string', description: 'Patch Management job ID' },
    mitigationJobId: { type: 'string', description: 'Mitigation job ID' },
    jobInstanceId: { type: 'number', description: 'Job run ID' },
    includeActionReport: { type: 'boolean', description: 'Include action results in the report' },
    reportId: { type: 'string', description: 'Report ID' },
    limit: { type: 'number', description: 'Reports to list' },
    patchIds: { type: 'string', description: 'Comma-separated patch IDs' },
    pairs: { type: 'json', description: 'Device and QID pairs' },
    filter: { type: 'string', description: 'QQL filter' },
    query: { type: 'string', description: 'QQL query' },
    havingQuery: { type: 'string', description: 'QQL query on related records' },
    qids: { type: 'string', description: 'Comma-separated QIDs or ranges' },
    detectionQids: {
      type: 'string',
      description: 'Comma-separated QIDs or ranges to list detections for',
    },
    kbDetails: { type: 'string', description: 'KnowledgeBase detail level (Basic or All)' },
    cves: { type: 'string', description: 'Comma-separated CVE IDs' },
    qvsDetails: { type: 'string', description: 'CVE score detail level (All or Basic)' },
    severities: { type: 'string', description: 'Severities, 1 to 5' },
    status: { type: 'string', description: 'Detection statuses' },
    detectionUpdatedSince: { type: 'string', description: 'Detections updated since (UTC)' },
    tagNames: { type: 'string', description: 'Comma-separated asset tag names' },
    tagMatch: { type: 'string', description: 'Match any or all tags' },
    osPattern: { type: 'string', description: 'Operating system regular expression' },
    hostIds: { type: 'string', description: 'Comma-separated VMDR host IDs or ranges' },
    includeResults: { type: 'boolean', description: 'Include scan evidence' },
    truncationLimit: { type: 'number', description: 'Hosts per page' },
    idMin: { type: 'string', description: 'Host ID to start from' },
    filters: { type: 'json', description: 'CSAM asset filters' },
    filterOperation: { type: 'string', description: 'Combine filters with AND or OR' },
    assetId: { type: 'string', description: 'CSAM asset ID' },
    includeSoftware: { type: 'boolean', description: 'Include installed software' },
    lastSeenAssetId: { type: 'string', description: 'Asset ID to start after' },
    sort: { type: 'string', description: 'Sort as JSON' },
    pageNumber: { type: 'number', description: 'Page number, from 0' },
    pageSize: { type: 'number', description: 'Rows per page' },
  },
  outputs: {
    jobs: {
      type: 'array',
      description: 'Jobs in this page',
      condition: { field: 'operation', value: JOB_LIST_OPERATIONS },
    },
    job: {
      type: 'json',
      description: 'Job definition: targets, approved patches and schedule',
      condition: { field: 'operation', value: 'pm_get_job' },
    },
    runs: {
      type: 'array',
      description: 'Runs of the job (jobInstanceId, scheduledDateTime)',
      condition: { field: 'operation', value: 'pm_list_job_runs' },
    },
    jobId: {
      type: 'string',
      description: 'Job ID',
      condition: { field: 'operation', value: JOB_RESULT_OPERATIONS },
    },
    jobName: {
      type: 'string',
      description: 'Job name',
      condition: { field: 'operation', value: JOB_RESULT_OPERATIONS },
    },
    assetCount: {
      type: 'number',
      description: 'Devices in the job',
      condition: { field: 'operation', value: JOB_RESULT_OPERATIONS },
    },
    patchCount: {
      type: 'number',
      description: 'Patches in the job',
      condition: { field: 'operation', value: 'pm_get_job_results' },
    },
    createdBy: {
      type: 'string',
      description: 'User who created the job',
      condition: { field: 'operation', value: JOB_RESULT_OPERATIONS },
    },
    createdOn: {
      type: 'number',
      description: 'When the job was created, in epoch milliseconds',
      condition: { field: 'operation', value: JOB_RESULT_OPERATIONS },
    },
    assets: {
      type: 'array',
      description: 'Per-device job results, Patch Management devices, or CSAM assets, by operation',
      condition: {
        field: 'operation',
        value: [...JOB_RESULT_OPERATIONS, 'pm_list_assets', 'search_assets'],
      },
    },
    reportId: {
      type: 'string',
      description: 'Report ID',
      condition: {
        field: 'operation',
        value: ['pm_create_job_progress_report', 'pm_download_report'],
      },
    },
    reports: {
      type: 'array',
      description: 'Reports with their status',
      condition: { field: 'operation', value: 'pm_list_reports' },
    },
    file: {
      type: 'file',
      description: 'The report CSV, stored in execution files',
      condition: { field: 'operation', value: 'pm_download_report' },
    },
    name: {
      type: 'string',
      description: 'Report file name',
      condition: { field: 'operation', value: 'pm_download_report' },
    },
    size: {
      type: 'number',
      description: 'Report file size in bytes',
      condition: { field: 'operation', value: 'pm_download_report' },
    },
    compression: {
      type: 'string',
      description: 'How Qualys sent the report: gzip, zip or none',
      condition: { field: 'operation', value: 'pm_download_report' },
    },
    reasonCodes: {
      type: 'array',
      description: 'Patch failure reason codes the report can contain, with their meaning',
      condition: { field: 'operation', value: 'pm_download_report' },
    },
    patches: {
      type: 'array',
      description: 'Patches with severity, KB, CVEs, QIDs and supersedence',
      condition: { field: 'operation', value: ['pm_get_patches', 'pm_list_patches'] },
    },
    insights: {
      type: 'array',
      description: 'Patches that fix each device and QID pair',
      condition: { field: 'operation', value: 'pm_get_remediation_insights' },
    },
    hosts: {
      type: 'array',
      description: 'Hosts in this page, with detections for List Host Detections',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
    },
    hostCount: {
      type: 'number',
      description: 'Hosts in this page',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
    },
    truncated: {
      type: 'boolean',
      description: 'Whether more hosts remain',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
    },
    nextIdMin: {
      type: 'string',
      description: 'Pass as idMin to get the next page of hosts',
      condition: { field: 'operation', value: VMDR_HOST_OPERATIONS },
    },
    vulnerabilities: {
      type: 'array',
      description: 'KnowledgeBase entries with CVEs, CVSS and the CISA KEV flag',
      condition: { field: 'operation', value: 'get_kb_vulnerabilities' },
    },
    scores: {
      type: 'array',
      description: 'QVS scores with CVSS, EPSS and the CISA KEV flag',
      condition: { field: 'operation', value: 'get_cve_scores' },
    },
    asset: {
      type: 'json',
      description: 'The asset, with operating system and hardware lifecycle',
      condition: { field: 'operation', value: 'get_asset' },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether more assets match',
      condition: { field: 'operation', value: 'search_assets' },
    },
    lastSeenAssetId: {
      type: 'string',
      description: 'Pass back as Start After Asset ID to get the next page',
      condition: { field: 'operation', value: 'search_assets' },
    },
    pageNumber: {
      type: 'number',
      description: 'Page returned, from 0',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    pageSize: {
      type: 'number',
      description: 'Rows asked for per page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    count: {
      type: 'number',
      description: 'Rows returned, or matching assets for Count Assets',
      condition: {
        field: 'operation',
        value: [
          ...PAGED_OPERATIONS,
          'pm_list_job_runs',
          'pm_list_reports',
          'pm_get_patches',
          'pm_get_remediation_insights',
          'get_kb_vulnerabilities',
          'get_cve_scores',
          'search_assets',
          'count_assets',
        ],
      },
    },
  },
}

export const QualysBlockMeta = {
  tags: ['monitoring', 'automation'],
  url: 'https://www.qualys.com',
  templates: [
    {
      icon: QualysIcon,
      title: 'Qualys critical vulnerability digest',
      prompt:
        'Build a scheduled daily workflow that lists Qualys host detections of severity 4 and 5 found since the last run, looks up each vulnerability title and solution, and posts the digest to the security Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: QualysIcon,
      title: 'Qualys vulnerability ticketing',
      prompt:
        'Create a scheduled workflow that lists new Qualys host detections, groups them by asset tag, and opens one Jira ticket per tag with the hosts, vulnerabilities, and fixes.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['enterprise', 'automation'],
      alsoIntegrations: ['jira'],
    },
    {
      icon: QualysIcon,
      title: 'Qualys patch job report',
      prompt:
        'Build a scheduled weekly workflow that lists Qualys patch jobs, reads the results of each recent run, and writes failed patches by asset to a remediation table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'reporting'],
    },
    {
      icon: QualysIcon,
      title: 'Qualys remediation planner',
      prompt:
        'Create a workflow that lists severe Qualys host detections, uses remediation insights to find the patches that fix them on each device, and writes a prioritized patch plan to a table.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'reporting'],
    },
    {
      icon: QualysIcon,
      title: 'Qualys new CVE briefing',
      prompt:
        'Build a workflow that takes a list of CVE IDs, reads their Qualys scores and contributing factors, and emails the security team a short briefing on which ones to handle first.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'research'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: QualysIcon,
      title: 'Qualys asset inventory sync',
      prompt:
        'Create a scheduled weekly workflow that searches Qualys assets and keeps a table of each asset and its operating system up to date.',
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'sync'],
    },
    {
      icon: QualysIcon,
      title: 'Qualys scan coverage check',
      prompt:
        'Build a scheduled workflow that compares Qualys assets with the computers in Jamf, finds computers Qualys has never seen, and posts them to the security Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'monitoring'],
      alsoIntegrations: ['jamf', 'slack'],
    },
  ],
  skills: [
    {
      name: 'explain-cve-exposure',
      description: 'Show how exposed the estate is to one CVE in Qualys.',
      content:
        '# Explain CVE Exposure\n\nShow where a CVE is present and how serious it is.\n\n## Steps\n1. Run Get CVE Scores for the CVE.\n2. Find the QIDs that cover the CVE: run List Patches for the CVE, once for Windows and once for Linux, and read the QIDs on each patch, or ask for them when no patch lists the CVE. Never guess a QID.\n3. Run Get Vulnerability Details for those QIDs with Details set to All to read the title, impact, and solution.\n4. Run List Host Detections filtered to those QIDs to list affected hosts.\n\n## Output\nThe CVE, its score, the fix, and the affected hosts.',
    },
    {
      name: 'host-vulnerability-summary',
      description: 'Summarize the open vulnerabilities on one host in Qualys.',
      content:
        '# Host Vulnerability Summary\n\nList what is open on one host.\n\n## Steps\n1. Run Search Assets or List Hosts to find the host.\n2. Run List Host Detections filtered to that host ID.\n3. Run Get Vulnerability Details for the most severe findings, with Details set to All to include the fixes.\n\n## Output\nThe host, its open vulnerabilities by severity, and the fixes for the worst ones.',
    },
    {
      name: 'patch-job-status',
      description: 'Check how a Qualys patch job ran and which patches failed.',
      content:
        '# Patch Job Status\n\nReport on one Qualys patch job.\n\n## Steps\n1. Run List Patch Jobs to find the job, then Get Patch Job for its settings.\n2. Run List Patch Job Runs to find the latest run.\n3. Run Get Patch Job Results for that run and group failures by asset.\n\n## Output\nThe job, when it last ran, and which patches failed on which assets.',
    },
  ],
} as const satisfies BlockMeta
