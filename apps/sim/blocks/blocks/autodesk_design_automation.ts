import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { DESIGN_AUTOMATION_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'

const LIST_OPERATIONS = [
  'list_engines',
  'list_activities',
  'list_activity_aliases',
  'list_activity_versions',
  'list_app_bundles',
]
const ACTIVITY_NAME_OPERATIONS = ['list_activity_aliases', 'list_activity_versions']
const WORK_ITEM_ID_OPERATIONS = ['get_work_item', 'get_work_item_report', 'cancel_work_item']
const ACTIVITY_ID_OPERATIONS = ['get_activity', 'run_work_item']

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

export const AutodeskDesignAutomationBlock: BlockConfig = {
  type: 'autodesk_design_automation',
  name: 'Autodesk Design Automation',
  description: 'Run AutoCAD, Revit, Inventor, 3ds Max, and Fusion jobs in the Autodesk cloud',
  longDescription:
    'Run Autodesk Design Automation (Automation API) Activities as WorkItems that process design files with AutoCAD, Revit, Inventor, 3ds Max, or Fusion engines in the cloud, then wait for the result or check (one at a time or up to 50 at once) and cancel WorkItems later. Look up available engines, Activities, AppBundles, Activity parameters, versions, and aliases, the app nickname, and its service limits. Files go in and out by URL: pass signed URLs (for example from the Autodesk Object Storage signed URL operation) as WorkItem arguments, valid until the WorkItem finishes (Object Storage URLs last 2 minutes unless set, up to 60). Read the WorkItem report (report.txt) as text once it finishes. Running a WorkItem is billable and consumes Autodesk Flex tokens. Engine, Activity, AppBundle, nickname, and service-limit lookups need an app-only (client credentials) connection with the code:all scope; WorkItems also accept a user connection, which must supply a signed Activity ID.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_design_automation',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  authMode: AuthMode.OAuth,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Design Automation',
    sentences: {
      byOperation: {
        list_engines: ['List engines'],
        get_engine: [{ text: 'Read engine', field: 'engineId', core: true }],
        list_activities: ['List activities'],
        get_activity: [{ text: 'Read activity', field: 'activityId', core: true }],
        list_activity_aliases: [{ text: 'List aliases of', field: 'activityName', core: true }],
        list_activity_versions: [{ text: 'List versions of', field: 'activityName', core: true }],
        list_app_bundles: ['List AppBundles'],
        get_nickname: ['Read app nickname'],
        get_service_limits: ['Read service limits'],
        run_work_item: [{ text: 'Run', field: 'activityId', core: true }],
        get_work_item: [{ text: 'Check status of', field: 'workItemId', core: true }],
        get_work_item_report: [{ text: 'Read report of', field: 'workItemId', core: true }],
        get_work_items_status: [{ text: 'Check status of', field: 'workItemIds', core: true }],
        cancel_work_item: [{ text: 'Cancel', field: 'workItemId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Activities', id: 'list_activities' },
        { label: 'Run WorkItem', id: 'run_work_item' },
        { label: 'Get WorkItem Status', id: 'get_work_item' },
        { label: 'Get WorkItem Report', id: 'get_work_item_report' },
        { label: 'Get WorkItems Status (Batch)', id: 'get_work_items_status' },
        { label: 'Cancel WorkItem', id: 'cancel_work_item' },
        { label: 'Get Activity', id: 'get_activity' },
        { label: 'List Activity Aliases', id: 'list_activity_aliases' },
        { label: 'List Activity Versions', id: 'list_activity_versions' },
        { label: 'List AppBundles', id: 'list_app_bundles' },
        { label: 'List Engines', id: 'list_engines' },
        { label: 'Get Engine', id: 'get_engine' },
        { label: 'Get App Nickname', id: 'get_nickname' },
        { label: 'Get Service Limits', id: 'get_service_limits' },
      ],
      value: () => 'list_activities',
    },
    {
      id: 'credential',
      title: 'Autodesk Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      serviceId: 'autodesk',
      credentialKind: 'any',
      requiredScopes: getDefaultToolScopesForProvider('autodesk'),
      placeholder: 'Select Autodesk account',
      required: true,
    },
    {
      id: 'engineId',
      title: 'Engine ID',
      type: 'short-input',
      placeholder: 'e.g. Autodesk.AutoCAD+24',
      condition: { field: 'operation', value: 'get_engine' },
      required: { field: 'operation', value: 'get_engine' },
    },
    {
      id: 'activityId',
      title: 'Activity ID',
      type: 'short-input',
      placeholder: 'e.g. AutoCAD.PlotToPDF+prod',
      condition: { field: 'operation', value: ACTIVITY_ID_OPERATIONS },
      required: { field: 'operation', value: ACTIVITY_ID_OPERATIONS },
    },
    {
      id: 'activityName',
      title: 'Activity Name',
      type: 'short-input',
      placeholder: 'Unqualified name, e.g. MyActivity',
      condition: { field: 'operation', value: ACTIVITY_NAME_OPERATIONS },
      required: { field: 'operation', value: ACTIVITY_NAME_OPERATIONS },
    },
    {
      id: 'workItemId',
      title: 'WorkItem ID',
      type: 'short-input',
      placeholder: 'WorkItem ID returned by Run WorkItem',
      condition: { field: 'operation', value: WORK_ITEM_ID_OPERATIONS },
      required: { field: 'operation', value: WORK_ITEM_ID_OPERATIONS },
    },
    {
      id: 'workItemIds',
      title: 'WorkItem IDs',
      type: 'long-input',
      placeholder: 'Up to 50 WorkItem IDs, comma or newline separated',
      condition: { field: 'operation', value: 'get_work_items_status' },
      required: { field: 'operation', value: 'get_work_items_status' },
    },
    {
      id: 'arguments',
      title: 'Arguments',
      type: 'code',
      language: 'json',
      placeholder:
        '{\n  "HostDwg": { "url": "https://signed-input-url" },\n  "Result": { "verb": "put", "url": "https://signed-output-url" }\n}',
      condition: { field: 'operation', value: 'run_work_item' },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate the arguments JSON object for an Autodesk Design Automation WorkItem. Keys are the Activity parameter names. Input files are {"url": "<signed URL>"} (verb defaults to get); output files are {"verb": "put", "url": "<signed upload URL>"}; read parameters are {"value": "..."} or a plain string. Return ONLY the JSON object.',
        placeholder: 'Describe the inputs and outputs of the Activity...',
        generationType: 'json-object',
      },
    },
    {
      id: 'waitForCompletion',
      title: 'Wait for Completion',
      type: 'switch',
      condition: { field: 'operation', value: 'run_work_item' },
      defaultValue: true,
    },
    {
      id: 'limitProcessingTimeSec',
      title: 'Processing Time Limit (seconds)',
      type: 'short-input',
      placeholder: 'Engine default, e.g. 900',
      condition: { field: 'operation', value: 'run_work_item' },
      mode: 'advanced',
    },
    {
      id: 'activitySignature',
      title: 'Activity Signature',
      type: 'short-input',
      placeholder: 'Signed Activity ID (user connections only)',
      condition: { field: 'operation', value: 'run_work_item' },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'nextPageToken from the previous page',
      condition: { field: 'operation', value: LIST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: [...DESIGN_AUTOMATION_REGION_DROPDOWN_OPTIONS],
      value: () => '',
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'autodesk_design_automation_list_engines',
      'autodesk_design_automation_get_engine',
      'autodesk_design_automation_list_activities',
      'autodesk_design_automation_get_activity',
      'autodesk_design_automation_list_activity_aliases',
      'autodesk_design_automation_list_activity_versions',
      'autodesk_design_automation_list_app_bundles',
      'autodesk_design_automation_get_nickname',
      'autodesk_design_automation_get_service_limits',
      'autodesk_design_automation_run_work_item',
      'autodesk_design_automation_get_work_item',
      'autodesk_design_automation_get_work_item_report',
      'autodesk_design_automation_get_work_items_status',
      'autodesk_design_automation_cancel_work_item',
    ],
    config: {
      tool: (params) => `autodesk_design_automation_${params.operation}`,
      params: (params) => ({
        limitProcessingTimeSec: optionalNumber(params.limitProcessingTimeSec),
        waitForCompletion:
          params.waitForCompletion !== false && params.waitForCompletion !== 'false',
      }),
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk credential' },
    region: { type: 'string', description: 'Design Automation region (US, IND, or DEU)' },
    engineId: { type: 'string', description: 'Fully qualified engine ID' },
    activityId: { type: 'string', description: 'Fully qualified Activity ID (owner.name+alias)' },
    activityName: { type: 'string', description: 'Unqualified Activity name' },
    workItemId: { type: 'string', description: 'WorkItem ID' },
    workItemIds: { type: 'string', description: 'Up to 50 WorkItem IDs, comma separated' },
    arguments: { type: 'json', description: 'WorkItem arguments keyed by Activity parameter' },
    waitForCompletion: { type: 'boolean', description: 'Wait for the WorkItem to finish' },
    limitProcessingTimeSec: { type: 'number', description: 'Maximum processing time in seconds' },
    activitySignature: { type: 'string', description: 'Signed Activity ID for user connections' },
    page: { type: 'string', description: 'Pagination token' },
  },
  outputs: {
    id: { type: 'string', description: 'WorkItem, engine, or Activity ID' },
    status: {
      type: 'string',
      description:
        'WorkItem status: pending, inprogress, success, cancelled, or a failed* status such as failedInstructions',
    },
    progress: { type: 'string', description: 'Free-text WorkItem progress' },
    reportUrl: { type: 'string', description: 'Signed URL of the WorkItem report (report.txt)' },
    report: { type: 'string', description: 'WorkItem report text (Get WorkItem Report)' },
    debugInfoUrl: { type: 'string', description: 'Signed URL of WorkItem debug information' },
    activityId: { type: 'string', description: 'Activity the WorkItem runs' },
    stats: {
      type: 'json',
      description:
        'WorkItem statistics (timeQueued, timeDownloadStarted, timeInstructionsStarted, timeInstructionsEnded, timeUploadEnded, timeFinished, bytesDownloaded, bytesUploaded)',
    },
    engines: { type: 'json', description: 'Fully qualified engine IDs' },
    activities: { type: 'json', description: 'Fully qualified Activity IDs' },
    aliases: { type: 'json', description: 'Activity aliases (id, version, receiver)' },
    nextPageToken: { type: 'string', description: 'Token for the next page, or null' },
    productVersion: { type: 'string', description: 'Engine product version' },
    description: { type: 'string', description: 'Engine or Activity description' },
    version: { type: 'number', description: 'Engine or Activity version number' },
    priorityPass: { type: 'boolean', description: 'Whether the engine accepts priority WorkItems' },
    engine: { type: 'string', description: 'Engine the Activity runs on' },
    commandLine: { type: 'json', description: 'Activity command lines' },
    appbundles: {
      type: 'json',
      description: 'Fully qualified AppBundle IDs: those the Activity loads, or the listed page',
    },
    versions: { type: 'json', description: 'Activity version numbers' },
    workItems: { type: 'json', description: 'Status of each WorkItem found (batch status)' },
    statusErrors: {
      type: 'json',
      description: 'WorkItem IDs whose status could not be read, with the reason (id, message)',
    },
    frontendLimits: {
      type: 'json',
      description:
        'Submission limits (limitPayloadSizeInKB, limitVersions, limitAliases, limitPublicAliases, limitAppUploadSizeInMB, limitMonthlyProcessingTimeInHours)',
    },
    backendLimits: {
      type: 'json',
      description:
        'Per-engine limits keyed by engine name (limitProcessingTimeSec, limitTotalUncompressedAppsSizeInMB)',
    },
    parameters: {
      type: 'json',
      description:
        'Activity parameters by name (verb, localName, zip, ondemand, description, required)',
    },
    settings: { type: 'json', description: 'Activity settings by name' },
    nickname: { type: 'string', description: 'App nickname, or client ID when none is set' },
    hasPublicKey: { type: 'boolean', description: 'Whether the app has uploaded a public key' },
  },
}
