import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  normalizeFileInput,
  parseOptionalBooleanInput,
  toolCallArg,
} from '@/blocks/utils'
import {
  AUTODESK_REGION_DROPDOWN_OPTIONS,
  DESIGN_AUTOMATION_REGION_DROPDOWN_OPTIONS,
} from '@/tools/autodesk/shared'
import { getTrigger } from '@/triggers'

const OSS_OPERATIONS = [
  'list_buckets',
  'create_bucket',
  'get_bucket',
  'delete_bucket',
  'list_objects',
  'get_object',
  'upload_object',
  'download_object',
  'delete_object',
  'copy_object',
  'create_signed_url',
]
const MODEL_DERIVATIVE_OPERATIONS = [
  'translate',
  'get_manifest',
  'list_model_views',
  'get_object_tree',
  'get_properties',
  'query_properties',
  'get_thumbnail',
  'check_derivative',
  'download_derivative',
  'specify_references',
  'delete_manifest',
  'list_formats',
]
const DESIGN_AUTOMATION_APP_OPERATIONS = [
  'list_engines',
  'get_engine',
  'list_activities',
  'get_activity',
  'list_activity_aliases',
  'list_activity_versions',
  'list_app_bundles',
  'get_nickname',
  'get_service_limits',
]
const DESIGN_AUTOMATION_WORK_ITEM_OPERATIONS = [
  'run_work_item',
  'get_work_item',
  'get_work_item_report',
  'get_work_items_status',
  'cancel_work_item',
]
const DESIGN_AUTOMATION_OPERATIONS = [
  ...DESIGN_AUTOMATION_APP_OPERATIONS,
  ...DESIGN_AUTOMATION_WORK_ITEM_OPERATIONS,
]

/** Operations whose tools accept only an app-only (client credentials) token. */
const APP_CREDENTIAL_OPERATIONS = [...OSS_OPERATIONS, ...DESIGN_AUTOMATION_APP_OPERATIONS]
const USER_OR_APP_CREDENTIAL_OPERATIONS = [
  ...MODEL_DERIVATIVE_OPERATIONS,
  ...DESIGN_AUTOMATION_WORK_ITEM_OPERATIONS,
]

const TOOL_BY_OPERATION: Record<string, string> = {
  list_buckets: 'autodesk_oss_list_buckets',
  create_bucket: 'autodesk_oss_create_bucket',
  get_bucket: 'autodesk_oss_get_bucket',
  delete_bucket: 'autodesk_oss_delete_bucket',
  list_objects: 'autodesk_oss_list_objects',
  get_object: 'autodesk_oss_get_object',
  upload_object: 'autodesk_oss_upload_object',
  download_object: 'autodesk_oss_download_object',
  delete_object: 'autodesk_oss_delete_object',
  copy_object: 'autodesk_oss_copy_object',
  create_signed_url: 'autodesk_oss_create_signed_url',
  translate: 'autodesk_model_derivative_translate',
  get_manifest: 'autodesk_model_derivative_get_manifest',
  list_model_views: 'autodesk_model_derivative_list_model_views',
  get_object_tree: 'autodesk_model_derivative_get_object_tree',
  get_properties: 'autodesk_model_derivative_get_properties',
  query_properties: 'autodesk_model_derivative_query_properties',
  get_thumbnail: 'autodesk_model_derivative_get_thumbnail',
  check_derivative: 'autodesk_model_derivative_check_derivative',
  download_derivative: 'autodesk_model_derivative_download_derivative',
  specify_references: 'autodesk_model_derivative_specify_references',
  delete_manifest: 'autodesk_model_derivative_delete_manifest',
  list_formats: 'autodesk_model_derivative_list_formats',
  list_engines: 'autodesk_design_automation_list_engines',
  get_engine: 'autodesk_design_automation_get_engine',
  list_activities: 'autodesk_design_automation_list_activities',
  get_activity: 'autodesk_design_automation_get_activity',
  list_activity_aliases: 'autodesk_design_automation_list_activity_aliases',
  list_activity_versions: 'autodesk_design_automation_list_activity_versions',
  list_app_bundles: 'autodesk_design_automation_list_app_bundles',
  get_nickname: 'autodesk_design_automation_get_nickname',
  get_service_limits: 'autodesk_design_automation_get_service_limits',
  run_work_item: 'autodesk_design_automation_run_work_item',
  get_work_item: 'autodesk_design_automation_get_work_item',
  get_work_item_report: 'autodesk_design_automation_get_work_item_report',
  get_work_items_status: 'autodesk_design_automation_get_work_items_status',
  cancel_work_item: 'autodesk_design_automation_cancel_work_item',
}

const OSS_BUCKET_OPERATIONS = [
  'get_bucket',
  'delete_bucket',
  'list_objects',
  'get_object',
  'upload_object',
  'download_object',
  'delete_object',
  'copy_object',
  'create_signed_url',
]
const OSS_OBJECT_KEY_REQUIRED_OPERATIONS = [
  'get_object',
  'download_object',
  'delete_object',
  'copy_object',
  'create_signed_url',
]
const OSS_OBJECT_KEY_OPERATIONS = [...OSS_OBJECT_KEY_REQUIRED_OPERATIONS, 'upload_object']
const OSS_PAGED_OPERATIONS = ['list_buckets', 'list_objects']

const URN_OPERATIONS = [
  'translate',
  'get_manifest',
  'delete_manifest',
  'list_model_views',
  'get_object_tree',
  'get_properties',
  'query_properties',
  'get_thumbnail',
  'check_derivative',
  'download_derivative',
  'specify_references',
]
const MODEL_VIEW_OPERATIONS = ['get_object_tree', 'get_properties', 'query_properties']
const METADATA_READ_OPERATIONS = ['get_object_tree', 'get_properties']
const DERIVATIVE_FORMAT_OPERATIONS = ['translate', ...MODEL_VIEW_OPERATIONS]
const DERIVATIVE_URN_OPERATIONS = ['check_derivative', 'download_derivative']

const REGION_OPERATIONS = ['list_buckets', 'create_bucket', ...URN_OPERATIONS]
const PAGE_SIZE_OPERATIONS = [...OSS_PAGED_OPERATIONS, 'query_properties']
const FILE_NAME_OPERATIONS = ['download_object', 'download_derivative']

const DESIGN_AUTOMATION_LIST_OPERATIONS = [
  'list_engines',
  'list_activities',
  'list_activity_aliases',
  'list_activity_versions',
  'list_app_bundles',
]
const ACTIVITY_NAME_OPERATIONS = ['list_activity_aliases', 'list_activity_versions']
const WORK_ITEM_ID_OPERATIONS = ['get_work_item', 'get_work_item_report', 'cancel_work_item']
const ACTIVITY_ID_OPERATIONS = ['get_activity', 'run_work_item']
const WORK_ITEM_RESULT_OPERATIONS = ['run_work_item', 'get_work_item']
const WORK_ITEM_REPORT_OPERATIONS = [...WORK_ITEM_RESULT_OPERATIONS, 'get_work_item_report']
const ENGINE_OR_ACTIVITY_OPERATIONS = ['get_engine', 'get_activity']

/** Shows a translate-only field for the listed output formats. */
function forOutputTypes(types: string[]) {
  return { field: 'operation', value: 'translate', and: { field: 'outputType', value: types } }
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function mapOssParams(params: Record<string, unknown>, operation: string) {
  const { file, ...rest } = params
  const normalizedFile =
    operation === 'upload_object' ? normalizeFileInput(file, { single: true }) : undefined
  return {
    ...rest,
    ...(normalizedFile ? { file: normalizedFile } : {}),
    region: optionalString(params.region),
    limit: optionalNumber(params.limit),
    startAt: optionalString(params.startAt),
    beginsWith: optionalString(params.beginsWith),
    objectKey: optionalString(params.objectKey),
    with: optionalString(params.with),
    minutesExpiration: optionalNumber(params.minutesExpiration),
    fileName: optionalString(params.fileName),
  }
}

function mapModelDerivativeParams(
  params: Record<string, unknown>,
  operation: string,
  context: BlockToolParamsContext | undefined
) {
  return {
    region: optionalString(params.region),
    modelGuid:
      operation === 'translate'
        ? (optionalString(params.objModelGuid) ??
          toolCallArg(context, optionalString(params.modelGuid)))
        : optionalString(params.modelGuid),
    objectIds: params.objectIds === '' ? undefined : params.objectIds,
    thumbnailSize: optionalNumber(params.thumbnailSize),
    exportColor: parseOptionalBooleanInput(params.exportColor),
    tolerance: optionalNumber(params.tolerance),
    unit: optionalString(params.unit),
    exportSettingName: optionalString(params.exportSettingName),
    rootFilename: optionalString(params.rootFilename),
    webhookWorkflow: optionalString(params.webhookWorkflow),
    objectId: optionalNumber(params.objectId),
    offset: optionalNumber(params.offset),
    limit: optionalNumber(params.limit),
    width: optionalNumber(params.width),
    fileName: optionalString(params.fileName),
    filename:
      operation === 'specify_references'
        ? (optionalString(params.topFilename) ??
          toolCallArg(context, optionalString(params.filename)))
        : undefined,
  }
}

/**
 * Run WorkItem's wait switch has its own subBlock id because it defaults on while Translate's
 * defaults off, and a new block stores one default per id. It maps back to the tool's
 * `waitForCompletion` param, which a tool call supplies directly.
 */
function mapDesignAutomationParams(
  params: Record<string, unknown>,
  context: BlockToolParamsContext | undefined
) {
  const waitForCompletion = blockFieldOrToolArg(
    context,
    params.waitForWorkItem,
    params.waitForCompletion
  )
  return {
    limitProcessingTimeSec: optionalNumber(params.limitProcessingTimeSec),
    waitForCompletion: waitForCompletion !== false && waitForCompletion !== 'false',
  }
}

function mapFamilyParams(
  params: Record<string, unknown>,
  operation: string,
  context: BlockToolParamsContext | undefined
): Record<string, unknown> {
  if (OSS_OPERATIONS.includes(operation)) return mapOssParams(params, operation)
  if (MODEL_DERIVATIVE_OPERATIONS.includes(operation)) {
    return mapModelDerivativeParams(params, operation, context)
  }
  if (DESIGN_AUTOMATION_OPERATIONS.includes(operation)) {
    return mapDesignAutomationParams(params, context)
  }
  return {}
}

export const AutodeskPlatformServicesBlock: BlockConfig = {
  type: 'autodesk_platform_services',
  name: 'Autodesk Platform Services',
  description:
    'Store files, translate CAD and BIM designs, and run Design Automation jobs in Autodesk Platform Services',
  longDescription:
    'Work with Autodesk Platform Services (APS). Object Storage (OSS): create, inspect, list, and delete buckets with a transient, temporary, or persistent retention policy in any APS region; list, inspect, upload, download, copy, and delete objects; and create time-limited signed URLs to share a file or hand Design Automation an input or output location. Uploads and object details return the Model Derivative URN, so a file can go straight to translation. Model Derivative: translate 2D and 3D designs (Revit, IFC, DWG, Inventor, Navisworks, and 60+ other formats) into viewer-ready SVF2/SVF derivatives or into thumbnail, OBJ, STL, STEP, IGES, IFC, and DWG exports, optionally waiting for the job to finish; register the referenced files of a multi-file design, check translation status from the manifest, list model views, read the object tree and every object property, query properties by ID, name, or value with pagination, check a derivative’s size, download a thumbnail or any derivative file, and delete derivatives. Translations take either a Model Derivative URN or a raw OSS object ID. Design Automation: run Activities as WorkItems that process design files with AutoCAD, Revit, Inventor, 3ds Max, or Fusion engines in the cloud, then wait for the result or check (one at a time or up to 50 at once) and cancel WorkItems later; look up engines, Activities, AppBundles, Activity parameters, versions, and aliases, the app nickname, and its service limits. Files go in and out of a WorkItem by URL: pass signed URLs (for example from Create Signed URL) as WorkItem arguments, valid until the WorkItem finishes (Object Storage URLs last 2 minutes unless set, up to 60). Read the WorkItem report (report.txt) as text once it finishes. Translations beyond the monthly free tier and every WorkItem consume Autodesk Flex tokens; other Model Derivative calls count toward basic interactions. Storage operations and engine, Activity, AppBundle, nickname, and service-limit lookups need an Autodesk app (client credentials) connection, with the code:all scope for Design Automation. Model Derivative operations and WorkItems also accept a user connection; a WorkItem run with a user connection must supply a signed Activity ID.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_platform_services',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  authMode: AuthMode.OAuth,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Platform Services',
    sentences: {
      byOperation: {
        list_buckets: ['List buckets', { text: 'in', field: 'region' }],
        create_bucket: [
          { text: 'Create bucket', field: 'bucketKey', core: true },
          { text: 'with', field: 'policyKey' },
        ],
        get_bucket: [{ text: 'Read details of bucket', field: 'bucketKey', core: true }],
        delete_bucket: [{ text: 'Delete bucket', field: 'bucketKey', core: true }],
        list_objects: [
          { text: 'List objects in', field: 'bucketKey', core: true },
          { text: 'starting with', field: 'beginsWith' },
        ],
        get_object: [
          { text: 'Read details of object', field: 'objectKey', core: true },
          { text: 'in', field: 'bucketKey', core: true },
        ],
        upload_object: [
          { text: 'Upload', field: ['uploadFile', 'fileRef'], core: true },
          { text: 'to', field: 'bucketKey', core: true },
        ],
        download_object: [
          { text: 'Download', field: 'objectKey', core: true },
          { text: 'from', field: 'bucketKey', core: true },
        ],
        delete_object: [
          { text: 'Delete object', field: 'objectKey', core: true },
          { text: 'from', field: 'bucketKey', core: true },
        ],
        copy_object: [
          { text: 'Copy object', field: 'objectKey', core: true },
          { text: 'to', field: 'newObjectKey', core: true },
          { text: 'in', field: 'bucketKey', core: true },
        ],
        create_signed_url: [
          { text: 'Create signed URL for', field: 'objectKey', core: true },
          { text: 'with', field: 'access' },
        ],
        translate: [
          { text: 'Translate', field: 'urn', core: true },
          { text: 'to', field: 'outputType', core: true },
        ],
        get_manifest: [{ text: 'Read translation status of', field: 'urn', core: true }],
        delete_manifest: [{ text: 'Delete all derivatives of', field: 'urn', core: true }],
        list_model_views: [{ text: 'List model views of', field: 'urn', core: true }],
        get_object_tree: [
          { text: 'Read object tree of view', field: 'modelGuid', core: true },
          { text: 'in', field: 'urn' },
        ],
        get_properties: [
          { text: 'Read all properties of view', field: 'modelGuid', core: true },
          { text: 'in', field: 'urn' },
        ],
        query_properties: [
          { text: 'Query properties in view', field: 'modelGuid', core: true },
          { text: 'matching', field: 'query' },
        ],
        get_thumbnail: [
          { text: 'Download thumbnail of', field: 'urn', core: true },
          { text: 'at', field: 'width' },
        ],
        check_derivative: [
          { text: 'Check size of derivative', field: 'derivativeUrn', core: true },
        ],
        download_derivative: [{ text: 'Download derivative', field: 'derivativeUrn', core: true }],
        specify_references: [
          { text: 'Register references of', field: 'urn', core: true },
          { text: 'from', field: 'references' },
        ],
        list_formats: ['List supported translation formats'],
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
        { label: 'List Buckets', id: 'list_buckets' },
        { label: 'Create Bucket', id: 'create_bucket' },
        { label: 'Get Bucket', id: 'get_bucket' },
        { label: 'Delete Bucket', id: 'delete_bucket' },
        { label: 'List Objects', id: 'list_objects' },
        { label: 'Get Object', id: 'get_object' },
        { label: 'Upload Object', id: 'upload_object' },
        { label: 'Download Object', id: 'download_object' },
        { label: 'Delete Object', id: 'delete_object' },
        { label: 'Copy Object', id: 'copy_object' },
        { label: 'Create Signed URL', id: 'create_signed_url' },
        { label: 'Get Manifest', id: 'get_manifest' },
        { label: 'Translate', id: 'translate' },
        { label: 'List Model Views', id: 'list_model_views' },
        { label: 'Get Object Tree', id: 'get_object_tree' },
        { label: 'Get Properties', id: 'get_properties' },
        { label: 'Query Properties', id: 'query_properties' },
        { label: 'Get Thumbnail', id: 'get_thumbnail' },
        { label: 'Check Derivative', id: 'check_derivative' },
        { label: 'Download Derivative', id: 'download_derivative' },
        { label: 'Specify References', id: 'specify_references' },
        { label: 'Delete Manifest', id: 'delete_manifest' },
        { label: 'List Supported Formats', id: 'list_formats' },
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
      value: () => 'list_objects',
    },
    {
      id: 'appCredential',
      title: 'Autodesk App',
      type: 'oauth-input',
      serviceId: 'autodesk',
      credentialKind: 'service-account',
      requiredScopes: getDefaultToolScopesForProvider('autodesk'),
      placeholder: 'Select Autodesk app credential',
      paramVisibility: 'user-only',
      condition: { field: 'operation', value: APP_CREDENTIAL_OPERATIONS },
      required: true,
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
      condition: { field: 'operation', value: USER_OR_APP_CREDENTIAL_OPERATIONS },
      required: true,
    },
    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: AUTODESK_REGION_DROPDOWN_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: REGION_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'bucketKey',
      title: 'Bucket Key',
      type: 'short-input',
      placeholder: 'e.g., acme-models-2026',
      condition: { field: 'operation', value: [...OSS_BUCKET_OPERATIONS, 'create_bucket'] },
      required: { field: 'operation', value: [...OSS_BUCKET_OPERATIONS, 'create_bucket'] },
    },
    {
      id: 'policyKey',
      title: 'Retention Policy',
      type: 'dropdown',
      options: [
        { label: 'Transient (default)', id: '' },
        { label: 'Transient (24 hours)', id: 'transient' },
        { label: 'Temporary (30 days)', id: 'temporary' },
        { label: 'Persistent (until deleted)', id: 'persistent' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'create_bucket' },
    },
    {
      id: 'allow',
      title: 'Allowed Apps',
      type: 'code',
      language: 'json',
      placeholder: '[{"authId": "<other app client ID>", "access": "read"}]',
      condition: { field: 'operation', value: 'create_bucket' },
      mode: 'advanced',
    },
    {
      id: 'beginsWith',
      title: 'Key Prefix',
      type: 'short-input',
      placeholder: 'e.g., models/',
      condition: { field: 'operation', value: 'list_objects' },
    },
    {
      id: 'objectKey',
      title: 'Object Key',
      type: 'short-input',
      placeholder: 'e.g., house.rvt (upload: defaults to the file name)',
      condition: { field: 'operation', value: OSS_OBJECT_KEY_OPERATIONS },
      required: { field: 'operation', value: OSS_OBJECT_KEY_REQUIRED_OPERATIONS },
    },
    {
      id: 'newObjectKey',
      title: 'New Object Key',
      type: 'short-input',
      placeholder: 'e.g., house-copy.rvt',
      condition: { field: 'operation', value: 'copy_object' },
      required: { field: 'operation', value: 'copy_object' },
    },
    {
      id: 'uploadFile',
      title: 'File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload a file (up to 100 MB)',
      mode: 'basic',
      multiple: false,
      condition: { field: 'operation', value: 'upload_object' },
      required: { field: 'operation', value: 'upload_object' },
    },
    {
      id: 'fileRef',
      title: 'File',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference a file from a previous block',
      mode: 'advanced',
      condition: { field: 'operation', value: 'upload_object' },
      required: { field: 'operation', value: 'upload_object' },
    },
    {
      id: 'with',
      title: 'Include',
      type: 'dropdown',
      options: [
        { label: 'Nothing extra', id: '' },
        { label: 'Created date', id: 'createdDate' },
        { label: 'Last accessed date', id: 'lastAccessedDate' },
        { label: 'Last modified date', id: 'lastModifiedDate' },
        { label: 'User-defined metadata', id: 'userDefinedMetadata' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_object' },
      mode: 'advanced',
    },
    {
      id: 'access',
      title: 'Access',
      type: 'dropdown',
      options: [
        { label: 'Default (read)', id: '' },
        { label: 'Read (download)', id: 'Read' },
        { label: 'Write (upload)', id: 'Write' },
        { label: 'Read and write', id: 'ReadWrite' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'create_signed_url' },
    },
    {
      id: 'minutesExpiration',
      title: 'Expires After (minutes)',
      type: 'short-input',
      placeholder: '1-60 (default 2; use up to 60 for Design Automation)',
      condition: { field: 'operation', value: 'create_signed_url' },
      mode: 'advanced',
    },
    {
      id: 'singleUse',
      title: 'Single Use',
      type: 'switch',
      condition: { field: 'operation', value: 'create_signed_url' },
      mode: 'advanced',
    },
    {
      id: 'useCdn',
      title: 'Use CloudFront URL',
      type: 'switch',
      condition: { field: 'operation', value: 'create_signed_url' },
      mode: 'advanced',
    },
    {
      id: 'urn',
      title: 'Design URN',
      type: 'short-input',
      placeholder: 'Base64 URN or urn:adsk.objects:os.object:<bucket>/<object>',
      condition: { field: 'operation', value: URN_OPERATIONS },
      required: { field: 'operation', value: URN_OPERATIONS },
    },
    {
      id: 'topFilename',
      title: 'Top-Level File Name',
      type: 'short-input',
      placeholder: 'e.g., scissors.iam',
      condition: { field: 'operation', value: 'specify_references' },
      required: { field: 'operation', value: 'specify_references' },
    },
    {
      id: 'references',
      title: 'Referenced Files',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"urn": "urn:adsk.objects:os.object:<bucket>/blade.ipt", "relativePath": "Components/blade.ipt", "filename": "blade.ipt"}]',
      condition: { field: 'operation', value: 'specify_references' },
      required: { field: 'operation', value: 'specify_references' },
    },
    {
      id: 'outputType',
      title: 'Output Format',
      type: 'dropdown',
      options: [
        { label: 'SVF2 (default)', id: '' },
        { label: 'SVF2 (viewer)', id: 'svf2' },
        { label: 'SVF (legacy viewer)', id: 'svf' },
        { label: 'Thumbnail', id: 'thumbnail' },
        { label: 'OBJ', id: 'obj' },
        { label: 'STL', id: 'stl' },
        { label: 'STEP', id: 'step' },
        { label: 'IGES', id: 'iges' },
        { label: 'IFC', id: 'ifc' },
        { label: 'DWG', id: 'dwg' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'translate' },
      tooltip:
        'OBJ, STL, STEP, and IGES need a mechanical CAD source (Inventor, Fusion, …), IFC needs Revit, and DWG needs Revit or Fusion; List Supported Formats has the full map. Each translation beyond the monthly free tier consumes Autodesk Flex tokens.',
    },
    {
      id: 'views',
      title: 'Views',
      type: 'dropdown',
      options: [
        { label: 'Default (2D and 3D)', id: '' },
        { label: '2D and 3D', id: '2d,3d' },
        { label: '3D only', id: '3d' },
        { label: '2D only', id: '2d' },
      ],
      value: () => '',
      condition: forOutputTypes(['', 'svf2', 'svf']),
    },
    {
      id: 'thumbnailSize',
      title: 'Thumbnail Size',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: '100 px', id: '100' },
        { label: '200 px', id: '200' },
        { label: '400 px', id: '400' },
      ],
      value: () => '',
      condition: forOutputTypes(['thumbnail']),
    },
    {
      id: 'stlFormat',
      title: 'STL Encoding',
      type: 'dropdown',
      options: [
        { label: 'Default (binary)', id: '' },
        { label: 'Binary', id: 'binary' },
        { label: 'ASCII', id: 'ascii' },
      ],
      value: () => '',
      condition: forOutputTypes(['stl']),
    },
    {
      id: 'exportColor',
      title: 'Export Color',
      type: 'dropdown',
      options: [
        { label: 'Default (include color)', id: '' },
        { label: 'Include color', id: 'true' },
        { label: 'No color', id: 'false' },
      ],
      value: () => '',
      condition: forOutputTypes(['stl']),
      mode: 'advanced',
    },
    {
      id: 'exportFileStructure',
      title: 'File Structure',
      type: 'dropdown',
      options: [
        { label: 'Default (single file)', id: '' },
        { label: 'Single file', id: 'single' },
        { label: 'One file per body', id: 'multiple' },
      ],
      value: () => '',
      condition: forOutputTypes(['stl', 'obj']),
      mode: 'advanced',
    },
    {
      id: 'unit',
      title: 'Unit',
      type: 'dropdown',
      options: [
        { label: 'Source unit', id: '' },
        { label: 'Meter', id: 'meter' },
        { label: 'Decimeter', id: 'decimeter' },
        { label: 'Centimeter', id: 'centimeter' },
        { label: 'Millimeter', id: 'millimeter' },
        { label: 'Micrometer', id: 'micrometer' },
        { label: 'Nanometer', id: 'nanometer' },
        { label: 'Yard', id: 'yard' },
        { label: 'Foot', id: 'foot' },
        { label: 'Inch', id: 'inch' },
        { label: 'Mil', id: 'mil' },
        { label: 'Microinch', id: 'microinch' },
      ],
      value: () => '',
      condition: forOutputTypes(['obj']),
    },
    {
      id: 'objModelGuid',
      title: 'Model View GUID',
      type: 'short-input',
      placeholder: 'Export part of the model: view GUID from List Model Views',
      condition: forOutputTypes(['obj']),
      mode: 'advanced',
    },
    {
      id: 'objectIds',
      title: 'Object IDs',
      type: 'short-input',
      placeholder: 'e.g., [4, 5] ([-1] for the whole model)',
      condition: forOutputTypes(['obj']),
      mode: 'advanced',
    },
    {
      id: 'applicationProtocol',
      title: 'STEP Protocol',
      type: 'dropdown',
      options: [
        { label: 'Default (AP 214)', id: '' },
        { label: 'AP 214', id: '214' },
        { label: 'AP 203', id: '203' },
        { label: 'AP 242', id: '242' },
      ],
      value: () => '',
      condition: forOutputTypes(['step']),
    },
    {
      id: 'tolerance',
      title: 'Tolerance',
      type: 'short-input',
      placeholder: '0-1 (default 0.001)',
      condition: forOutputTypes(['step', 'iges']),
      mode: 'advanced',
    },
    {
      id: 'surfaceType',
      title: 'Surface Type',
      type: 'dropdown',
      options: [
        { label: 'Default (bounded)', id: '' },
        { label: 'Bounded', id: 'bounded' },
        { label: 'Trimmed', id: 'trimmed' },
        { label: 'Wireframe', id: 'wireframe' },
      ],
      value: () => '',
      condition: forOutputTypes(['iges']),
      mode: 'advanced',
    },
    {
      id: 'sheetType',
      title: 'Sheet Type',
      type: 'dropdown',
      options: [
        { label: 'Default (surface)', id: '' },
        { label: 'Surface', id: 'surface' },
        { label: 'Open', id: 'open' },
        { label: 'Shell', id: 'shell' },
        { label: 'Wireframe', id: 'wireframe' },
      ],
      value: () => '',
      condition: forOutputTypes(['iges']),
      mode: 'advanced',
    },
    {
      id: 'solidType',
      title: 'Solid Type',
      type: 'dropdown',
      options: [
        { label: 'Default (solid)', id: '' },
        { label: 'Solid', id: 'solid' },
        { label: 'Surface', id: 'surface' },
        { label: 'Wireframe', id: 'wireframe' },
      ],
      value: () => '',
      condition: forOutputTypes(['iges']),
      mode: 'advanced',
    },
    {
      id: 'exportSettingName',
      title: 'Export Setting',
      type: 'short-input',
      placeholder: 'Name of an export setting saved in the Revit file',
      condition: forOutputTypes(['ifc', 'dwg']),
      mode: 'advanced',
    },
    {
      id: 'advancedOptions',
      title: 'Advanced Options',
      type: 'code',
      language: 'json',
      placeholder: '{"generateMasterViews": true}',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'rootFilename',
      title: 'Root File in Zip',
      type: 'short-input',
      placeholder: 'For a zip source, e.g., Assemblies/Main.iam',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'checkReferences',
      title: 'Resolve Registered References',
      type: 'switch',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'force',
      title: 'Replace Existing Derivatives',
      type: 'switch',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'webhookWorkflow',
      title: 'Webhook Workflow ID',
      type: 'short-input',
      placeholder: 'Workflow ID of an APS webhook to notify',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'webhookWorkflowAttribute',
      title: 'Webhook Attributes',
      type: 'code',
      language: 'json',
      placeholder: '{"projectId": "1234"}',
      condition: { field: 'operation', value: 'translate' },
      mode: 'advanced',
    },
    {
      id: 'waitForCompletion',
      title: 'Wait for Completion',
      type: 'switch',
      defaultValue: false,
      condition: { field: 'operation', value: 'translate' },
    },
    {
      id: 'modelGuid',
      title: 'Model View GUID',
      type: 'short-input',
      placeholder: 'View GUID from List Model Views',
      condition: { field: 'operation', value: MODEL_VIEW_OPERATIONS },
      required: { field: 'operation', value: MODEL_VIEW_OPERATIONS },
    },
    {
      id: 'query',
      title: 'Query',
      type: 'code',
      language: 'json',
      placeholder: '{"$prefix": ["name", "Wall"]}',
      condition: { field: 'operation', value: 'query_properties' },
      required: { field: 'operation', value: 'query_properties' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an Autodesk Model Derivative properties query as a JSON object with exactly one operator, based on the user's description.
Operators (the first array element is the attribute or property path):
- {"$in": ["objectid", 1, 2]} or {"$in": ["externalId", "id1", "id2"]}: match ids
- {"$eq": ["name", "Basic Wall"]} or {"$eq": ["properties.Dimensions.Width", 0.6]}: exact match
- {"$prefix": ["name", "Floor"]}: name starts with
- {"$contains": ["properties.Materials and Finishes.Structural Material", "Concrete"]}: contains words
- {"$between": ["properties.Dimensions.Area", 1, 10]}, {"$le": [...]}, {"$ge": [...]}: numeric ranges in metric base units (meters)

Return ONLY the JSON object - no explanations or markdown formatting.`,
      },
    },
    {
      id: 'fields',
      title: 'Fields',
      type: 'short-input',
      placeholder: 'objectid, name, externalId, properties.Dimensions.*',
      condition: { field: 'operation', value: 'query_properties' },
    },
    {
      id: 'payload',
      title: 'Values',
      type: 'dropdown',
      options: [
        { label: 'Default (display text)', id: '' },
        { label: 'Display text', id: 'text' },
        { label: 'Numbers with units', id: 'unit' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'query_properties' },
      mode: 'advanced',
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'nextOffset from the previous page (default 0)',
      condition: { field: 'operation', value: 'query_properties' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Page Size',
      type: 'short-input',
      placeholder: 'Lists: 1-100 (default 10); Query Properties: 1-1000 (default 20)',
      condition: { field: 'operation', value: PAGE_SIZE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'startAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'nextStartAt from the previous page',
      condition: { field: 'operation', value: OSS_PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'objectId',
      title: 'Object ID',
      type: 'short-input',
      placeholder: 'Limit to one object, e.g., 42',
      condition: { field: 'operation', value: METADATA_READ_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'forceReparse',
      title: 'Reparse Property Data',
      type: 'switch',
      condition: { field: 'operation', value: METADATA_READ_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'derivativeFormat',
      title: 'Derivative Format',
      type: 'dropdown',
      options: [
        { label: 'Latest', id: 'latest' },
        { label: 'Fallback (legacy BIM 360 SVF)', id: 'fallback' },
      ],
      value: () => 'latest',
      condition: { field: 'operation', value: DERIVATIVE_FORMAT_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'width',
      title: 'Size',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: '100 px', id: '100' },
        { label: '200 px', id: '200' },
        { label: '400 px', id: '400' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'get_thumbnail' },
    },
    {
      id: 'derivativeUrn',
      title: 'Derivative URN',
      type: 'short-input',
      placeholder: 'urn:adsk.viewing:fs.file:... from the manifest resources',
      condition: { field: 'operation', value: DERIVATIVE_URN_OPERATIONS },
      required: { field: 'operation', value: DERIVATIVE_URN_OPERATIONS },
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Defaults to the object key or derivative name',
      condition: { field: 'operation', value: FILE_NAME_OPERATIONS },
      mode: 'advanced',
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
      id: 'waitForWorkItem',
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
      condition: { field: 'operation', value: DESIGN_AUTOMATION_LIST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: [...DESIGN_AUTOMATION_REGION_DROPDOWN_OPTIONS],
      value: () => '',
      condition: { field: 'operation', value: DESIGN_AUTOMATION_OPERATIONS },
      mode: 'advanced',
    },
    ...getTrigger('autodesk_model_derivative_translation_finished').subBlocks,
    ...getTrigger('autodesk_model_derivative_translation_updated').subBlocks,
  ],
  tools: {
    access: [
      'autodesk_oss_list_buckets',
      'autodesk_oss_create_bucket',
      'autodesk_oss_get_bucket',
      'autodesk_oss_delete_bucket',
      'autodesk_oss_list_objects',
      'autodesk_oss_get_object',
      'autodesk_oss_upload_object',
      'autodesk_oss_download_object',
      'autodesk_oss_delete_object',
      'autodesk_oss_copy_object',
      'autodesk_oss_create_signed_url',
      'autodesk_model_derivative_translate',
      'autodesk_model_derivative_get_manifest',
      'autodesk_model_derivative_list_model_views',
      'autodesk_model_derivative_get_object_tree',
      'autodesk_model_derivative_get_properties',
      'autodesk_model_derivative_query_properties',
      'autodesk_model_derivative_get_thumbnail',
      'autodesk_model_derivative_check_derivative',
      'autodesk_model_derivative_download_derivative',
      'autodesk_model_derivative_specify_references',
      'autodesk_model_derivative_delete_manifest',
      'autodesk_model_derivative_list_formats',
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
      tool: (params) => {
        const operation = String(params.operation)
        if (!Object.hasOwn(TOOL_BY_OPERATION, operation)) {
          throw new Error(`Unknown Autodesk Platform Services operation: ${operation}`)
        }
        return TOOL_BY_OPERATION[operation]
      },
      params: (params, context?: BlockToolParamsContext) => {
        const operation = mapperOperation(params, context)
        const mapped = mapFamilyParams(params, operation, context)
        if (APP_CREDENTIAL_OPERATIONS.includes(operation)) {
          return { ...mapped, oauthCredential: params.appCredential, appCredential: undefined }
        }
        return { ...mapped, appCredential: undefined }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: {
      type: 'string',
      description: 'Autodesk credential for Model Derivative operations and WorkItems',
    },
    appCredential: {
      type: 'string',
      description:
        'Autodesk app (client credentials) credential for storage and Design Automation lookups',
    },
    region: {
      type: 'string',
      description:
        'Data center region (blank: connection default); Design Automation supports US, IND, and DEU',
    },
    bucketKey: { type: 'string', description: 'Bucket key' },
    policyKey: { type: 'string', description: 'Retention policy for a new bucket' },
    allow: { type: 'json', description: 'Other apps to grant bucket access' },
    beginsWith: { type: 'string', description: 'Object key prefix filter' },
    objectKey: { type: 'string', description: 'Object key' },
    newObjectKey: { type: 'string', description: 'Key for the copied object' },
    file: { type: 'json', description: 'File to upload (UserFile or reference)' },
    fileName: { type: 'string', description: 'File name for a download' },
    with: { type: 'string', description: 'Extra object detail to include' },
    access: { type: 'string', description: 'Signed URL access: Read, Write, or ReadWrite' },
    minutesExpiration: { type: 'number', description: 'Signed URL lifetime in minutes' },
    singleUse: { type: 'boolean', description: 'Expire the signed URL after one use' },
    useCdn: { type: 'boolean', description: 'Return a CloudFront signed URL' },
    limit: { type: 'number', description: 'Page size' },
    startAt: { type: 'string', description: 'Key to start the page at' },
    urn: { type: 'string', description: 'Design URN or raw OSS object ID' },
    outputType: { type: 'string', description: 'Translation output format' },
    views: { type: 'string', description: 'SVF/SVF2 views: 2d,3d, 3d, or 2d' },
    thumbnailSize: { type: 'number', description: 'Thumbnail size for a thumbnail translation' },
    stlFormat: { type: 'string', description: 'STL encoding' },
    exportColor: { type: 'string', description: 'Include color in STL: true or false' },
    exportFileStructure: { type: 'string', description: 'STL/OBJ single or multiple files' },
    unit: { type: 'string', description: 'OBJ unit' },
    objModelGuid: { type: 'string', description: 'OBJ partial export: model view GUID' },
    objectIds: { type: 'json', description: 'OBJ partial export: object IDs' },
    applicationProtocol: { type: 'string', description: 'STEP application protocol' },
    tolerance: { type: 'number', description: 'STEP/IGES tolerance' },
    surfaceType: { type: 'string', description: 'IGES surface type' },
    sheetType: { type: 'string', description: 'IGES sheet type' },
    solidType: { type: 'string', description: 'IGES solid type' },
    exportSettingName: { type: 'string', description: 'IFC/DWG export setting name' },
    advancedOptions: { type: 'json', description: 'Extra advanced format options' },
    rootFilename: { type: 'string', description: 'Top-level model inside a zip source' },
    checkReferences: { type: 'boolean', description: 'Resolve registered references' },
    force: { type: 'boolean', description: 'Replace existing derivatives' },
    webhookWorkflow: { type: 'string', description: 'Webhook workflow ID' },
    webhookWorkflowAttribute: { type: 'json', description: 'Webhook workflow attributes' },
    waitForCompletion: { type: 'boolean', description: 'Wait for the translation to finish' },
    modelGuid: { type: 'string', description: 'Model view GUID' },
    query: { type: 'json', description: 'Property query with one operator' },
    fields: { type: 'string', description: 'Fields to return from a property query' },
    payload: { type: 'string', description: 'Property value format: text or unit' },
    offset: { type: 'number', description: 'Query results to skip' },
    objectId: { type: 'number', description: 'Object ID to limit a read to' },
    forceReparse: { type: 'boolean', description: 'Reparse property data' },
    derivativeFormat: { type: 'string', description: 'latest or fallback derivatives' },
    width: { type: 'number', description: 'Thumbnail size' },
    derivativeUrn: { type: 'string', description: 'Derivative URN to check or download' },
    topFilename: { type: 'string', description: 'File name of the top-level design' },
    references: { type: 'json', description: 'Referenced files of a multi-file design' },
    engineId: { type: 'string', description: 'Fully qualified engine ID' },
    activityId: { type: 'string', description: 'Fully qualified Activity ID (owner.name+alias)' },
    activityName: { type: 'string', description: 'Unqualified Activity name' },
    workItemId: { type: 'string', description: 'WorkItem ID' },
    workItemIds: { type: 'string', description: 'Up to 50 WorkItem IDs, comma separated' },
    arguments: { type: 'json', description: 'WorkItem arguments keyed by Activity parameter' },
    waitForWorkItem: { type: 'boolean', description: 'Wait for the WorkItem to finish' },
    limitProcessingTimeSec: { type: 'number', description: 'Maximum processing time in seconds' },
    activitySignature: { type: 'string', description: 'Signed Activity ID for user connections' },
    page: { type: 'string', description: 'Pagination token' },
  },
  outputs: {
    buckets: {
      type: 'array',
      description: 'Buckets owned by the app in the region',
      condition: { field: 'operation', value: 'list_buckets' },
      items: {
        type: 'json',
        properties: {
          bucketKey: { type: 'string', description: 'Bucket key' },
          createdDate: { type: 'number', description: 'Creation time (Unix milliseconds)' },
          policyKey: { type: 'string', description: 'Retention policy' },
        },
      },
    },
    objects: {
      type: 'array',
      description:
        'List Objects: objects in the bucket (bucketKey, objectId, objectKey, sha1, size, contentType, location, urn). Get Object Tree: tree of { objectid, name, objects? } nodes',
      condition: { field: 'operation', value: ['list_objects', 'get_object_tree'] },
    },
    next: {
      type: 'string',
      description: 'URL of the next page, or null on the last page',
      condition: { field: 'operation', value: OSS_PAGED_OPERATIONS },
    },
    nextStartAt: {
      type: 'string',
      description: 'Start At value for the next page, or null on the last page',
      condition: { field: 'operation', value: OSS_PAGED_OPERATIONS },
    },
    bucketKey: {
      type: 'string',
      description: 'Bucket key',
      condition: {
        field: 'operation',
        value: [
          'create_bucket',
          'get_bucket',
          'delete_bucket',
          'get_object',
          'upload_object',
          'delete_object',
          'copy_object',
        ],
      },
    },
    bucketOwner: {
      type: 'string',
      description: 'Client ID of the app that owns the bucket',
      condition: { field: 'operation', value: ['create_bucket', 'get_bucket'] },
    },
    createdDate: {
      type: 'number',
      description: 'Creation time (Unix milliseconds)',
      condition: { field: 'operation', value: ['create_bucket', 'get_bucket', 'get_object'] },
    },
    permissions: {
      type: 'array',
      description: 'Apps granted bucket access (authId, access)',
      condition: { field: 'operation', value: ['create_bucket', 'get_bucket'] },
    },
    policyKey: {
      type: 'string',
      description: 'Bucket retention policy',
      condition: { field: 'operation', value: ['create_bucket', 'get_bucket'] },
    },
    objectId: {
      type: 'string',
      description: 'Object URN (urn:adsk.objects:os.object:<bucketKey>/<objectKey>)',
      condition: { field: 'operation', value: ['get_object', 'upload_object', 'copy_object'] },
    },
    objectKey: {
      type: 'string',
      description: 'Object key',
      condition: {
        field: 'operation',
        value: ['get_object', 'upload_object', 'delete_object', 'copy_object'],
      },
    },
    urn: {
      type: 'string',
      description:
        'Model Derivative URN: of the stored object (ready for translation), or of the source design',
      condition: {
        field: 'operation',
        value: [
          'get_object',
          'upload_object',
          'copy_object',
          'translate',
          'get_manifest',
          'delete_manifest',
          'specify_references',
        ],
      },
    },
    sha1: {
      type: 'string',
      description: 'SHA-1 hash of the object',
      condition: {
        field: 'operation',
        value: ['get_object', 'upload_object', 'download_object', 'copy_object'],
      },
    },
    size: {
      type: 'number',
      description: 'Size in bytes of the object, or of the derivative when ready',
      condition: {
        field: 'operation',
        value: [
          'get_object',
          'upload_object',
          'download_object',
          'copy_object',
          'check_derivative',
        ],
      },
    },
    contentType: {
      type: 'string',
      description: 'Object content type',
      condition: { field: 'operation', value: ['get_object', 'upload_object', 'copy_object'] },
    },
    location: {
      type: 'string',
      description: 'OSS URL of the object',
      condition: { field: 'operation', value: ['get_object', 'upload_object', 'copy_object'] },
    },
    lastAccessedDate: {
      type: 'number',
      description: 'Last read time (Unix milliseconds), when included',
      condition: { field: 'operation', value: 'get_object' },
    },
    lastModifiedDate: {
      type: 'number',
      description: 'Last change time (Unix milliseconds), when included',
      condition: { field: 'operation', value: 'get_object' },
    },
    userDefinedMetadata: {
      type: 'string',
      description: 'User-defined metadata, when included',
      condition: { field: 'operation', value: 'get_object' },
    },
    blockSizes: {
      type: 'array',
      description: 'Sizes in bytes of the chunks the object was uploaded in',
      condition: { field: 'operation', value: 'get_object' },
    },
    file: {
      type: 'file',
      description: 'Downloaded object, thumbnail, or derivative file',
      condition: {
        field: 'operation',
        value: ['download_object', 'get_thumbnail', 'download_derivative'],
      },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether the bucket or object was deleted',
      condition: { field: 'operation', value: ['delete_bucket', 'delete_object'] },
    },
    signedUrl: {
      type: 'string',
      description: 'Signed URL usable without a token until it expires',
      condition: { field: 'operation', value: 'create_signed_url' },
    },
    expiration: {
      type: 'number',
      description: 'Signed URL expiry (Unix milliseconds)',
      condition: { field: 'operation', value: 'create_signed_url' },
    },
    singleUse: {
      type: 'boolean',
      description: 'Whether the signed URL expires after one use',
      condition: { field: 'operation', value: 'create_signed_url' },
    },
    allowedIpAddresses: {
      type: 'array',
      description: 'IP addresses allowed to use the signed URL',
      condition: { field: 'operation', value: 'create_signed_url' },
    },
    result: {
      type: 'string',
      description: 'Result reported by Autodesk',
      condition: {
        field: 'operation',
        value: ['translate', 'delete_manifest', 'specify_references'],
      },
    },
    acceptedJobs: {
      type: 'json',
      description: 'Output section Autodesk accepted for the job',
      condition: { field: 'operation', value: 'translate' },
    },
    registerKeys: {
      type: 'array',
      description: 'Registration keys returned for the job',
      condition: { field: 'operation', value: 'translate' },
    },
    alreadyTranslated: {
      type: 'boolean',
      description: 'True when the derivatives already existed',
      condition: { field: 'operation', value: 'translate' },
    },
    manifest: {
      type: 'json',
      description: 'Final manifest when Wait for Completion is on (status, progress, derivatives)',
      condition: { field: 'operation', value: 'translate' },
    },
    status: {
      type: 'string',
      description:
        'Translation status (pending, inprogress, success, failed, or timeout), or WorkItem status (pending, inprogress, success, cancelled, or a failed* status such as failedInstructions)',
      condition: { field: 'operation', value: ['get_manifest', ...WORK_ITEM_REPORT_OPERATIONS] },
    },
    progress: {
      type: 'string',
      description:
        'Translation progress (e.g., "50% complete" or "complete"), or free-text WorkItem progress',
      condition: { field: 'operation', value: ['get_manifest', ...WORK_ITEM_RESULT_OPERATIONS] },
    },
    hasThumbnail: {
      type: 'boolean',
      description: 'Whether a thumbnail is available',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    region: {
      type: 'string',
      description: 'Data center the derivatives are stored in',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    version: {
      type: 'any',
      description: 'Manifest version (text), or engine or Activity version number',
      condition: { field: 'operation', value: ['get_manifest', ...ENGINE_OR_ACTIVITY_OPERATIONS] },
    },
    derivatives: {
      type: 'array',
      description: 'One entry per output format (outputType, status, progress, messages)',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    resources: {
      type: 'array',
      description:
        'Every derivative resource with a URN (guid, type, role, mime, name, urn, status, outputType, resolution, viewableID)',
      condition: { field: 'operation', value: 'get_manifest' },
    },
    views: {
      type: 'array',
      description: 'Model views (name, guid, role, isMasterView)',
      condition: { field: 'operation', value: 'list_model_views' },
    },
    collection: {
      type: 'array',
      description: 'Objects with their properties (objectid, name, externalId, properties)',
      condition: { field: 'operation', value: ['get_properties', 'query_properties'] },
    },
    pagination: {
      type: 'json',
      description: 'Query page position (limit, offset, totalResults)',
      condition: { field: 'operation', value: 'query_properties' },
    },
    nextOffset: {
      type: 'number',
      description: 'Offset of the next query page, or null on the last page',
      condition: { field: 'operation', value: 'query_properties' },
    },
    ready: {
      type: 'boolean',
      description: 'False while Autodesk is still processing the derivative',
      condition: { field: 'operation', value: 'check_derivative' },
    },
    formats: {
      type: 'json',
      description: 'Map of output format to accepted source extensions',
      condition: { field: 'operation', value: 'list_formats' },
    },
    id: {
      type: 'string',
      description: 'WorkItem, engine, or Activity ID',
      condition: {
        field: 'operation',
        value: [
          ...WORK_ITEM_REPORT_OPERATIONS,
          'cancel_work_item',
          ...ENGINE_OR_ACTIVITY_OPERATIONS,
        ],
      },
    },
    reportUrl: {
      type: 'string',
      description: 'Signed URL of the WorkItem report (report.txt)',
      condition: { field: 'operation', value: WORK_ITEM_REPORT_OPERATIONS },
    },
    report: {
      type: 'string',
      description: 'WorkItem report text (Get WorkItem Report)',
      condition: { field: 'operation', value: 'get_work_item_report' },
    },
    debugInfoUrl: {
      type: 'string',
      description: 'Signed URL of WorkItem debug information',
      condition: { field: 'operation', value: WORK_ITEM_RESULT_OPERATIONS },
    },
    activityId: {
      type: 'string',
      description: 'Activity the WorkItem runs',
      condition: { field: 'operation', value: WORK_ITEM_RESULT_OPERATIONS },
    },
    stats: {
      type: 'json',
      description:
        'WorkItem statistics (timeQueued, timeDownloadStarted, timeInstructionsStarted, timeInstructionsEnded, timeUploadEnded, timeFinished, bytesDownloaded, bytesUploaded)',
      condition: { field: 'operation', value: WORK_ITEM_RESULT_OPERATIONS },
    },
    engines: {
      type: 'json',
      description: 'Fully qualified engine IDs',
      condition: { field: 'operation', value: 'list_engines' },
    },
    activities: {
      type: 'json',
      description: 'Fully qualified Activity IDs',
      condition: { field: 'operation', value: 'list_activities' },
    },
    aliases: {
      type: 'json',
      description: 'Activity aliases (id, version, receiver)',
      condition: { field: 'operation', value: 'list_activity_aliases' },
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for the next page, or null',
      condition: { field: 'operation', value: DESIGN_AUTOMATION_LIST_OPERATIONS },
    },
    productVersion: {
      type: 'string',
      description: 'Engine product version',
      condition: { field: 'operation', value: 'get_engine' },
    },
    description: {
      type: 'string',
      description: 'Engine or Activity description',
      condition: { field: 'operation', value: ENGINE_OR_ACTIVITY_OPERATIONS },
    },
    priorityPass: {
      type: 'boolean',
      description: 'Whether the engine accepts priority WorkItems',
      condition: { field: 'operation', value: 'get_engine' },
    },
    engine: {
      type: 'string',
      description: 'Engine the Activity runs on',
      condition: { field: 'operation', value: 'get_activity' },
    },
    commandLine: {
      type: 'json',
      description: 'Activity command lines',
      condition: { field: 'operation', value: 'get_activity' },
    },
    appbundles: {
      type: 'json',
      description: 'Fully qualified AppBundle IDs: those the Activity loads, or the listed page',
      condition: { field: 'operation', value: ['get_activity', 'list_app_bundles'] },
    },
    versions: {
      type: 'json',
      description: 'Activity version numbers',
      condition: { field: 'operation', value: 'list_activity_versions' },
    },
    workItems: {
      type: 'json',
      description: 'Status of each WorkItem found (batch status)',
      condition: { field: 'operation', value: 'get_work_items_status' },
    },
    statusErrors: {
      type: 'json',
      description: 'WorkItem IDs whose status could not be read, with the reason (id, message)',
      condition: { field: 'operation', value: 'get_work_items_status' },
    },
    frontendLimits: {
      type: 'json',
      description:
        'Submission limits (limitPayloadSizeInKB, limitVersions, limitAliases, limitPublicAliases, limitAppUploadSizeInMB, limitMonthlyProcessingTimeInHours)',
      condition: { field: 'operation', value: 'get_service_limits' },
    },
    backendLimits: {
      type: 'json',
      description:
        'Per-engine limits keyed by engine name (limitProcessingTimeSec, limitTotalUncompressedAppsSizeInMB)',
      condition: { field: 'operation', value: 'get_service_limits' },
    },
    parameters: {
      type: 'json',
      description:
        'Activity parameters by name (verb, localName, zip, ondemand, description, required)',
      condition: { field: 'operation', value: 'get_activity' },
    },
    settings: {
      type: 'json',
      description: 'Activity settings by name',
      condition: { field: 'operation', value: 'get_activity' },
    },
    nickname: {
      type: 'string',
      description: 'App nickname, or client ID when none is set',
      condition: { field: 'operation', value: 'get_nickname' },
    },
  },
  triggers: {
    enabled: true,
    available: [
      'autodesk_model_derivative_translation_finished',
      'autodesk_model_derivative_translation_updated',
    ],
  },
}
