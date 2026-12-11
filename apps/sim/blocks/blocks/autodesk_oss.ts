import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, normalizeFileInput } from '@/blocks/utils'
import { AUTODESK_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'

const BUCKET_OPERATIONS = [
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
const OBJECT_KEY_REQUIRED_OPERATIONS = [
  'get_object',
  'download_object',
  'delete_object',
  'copy_object',
  'create_signed_url',
]
const OBJECT_KEY_OPERATIONS = [...OBJECT_KEY_REQUIRED_OPERATIONS, 'upload_object']
const PAGED_OPERATIONS = ['list_buckets', 'list_objects']
const REGION_OPERATIONS = ['list_buckets', 'create_bucket']

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export const AutodeskOssBlock: BlockConfig = {
  type: 'autodesk_oss',
  name: 'Autodesk Object Storage',
  description: 'Store, list, and share files in Autodesk Platform Services buckets',
  longDescription:
    'Work with Autodesk Platform Services Object Storage Service (OSS), the app-owned storage behind Model Derivative and Design Automation. Create, inspect, list, and delete buckets with a transient, temporary, or persistent retention policy in any APS region; list, inspect, upload, download, copy, and delete objects; and create time-limited signed URLs to share a file or hand Design Automation an input or output location. Uploads and object details return the Model Derivative URN, so a file can go straight to translation. Buckets belong to the APS app, so an app-only (client credentials) connection is the usual choice; user connections need the optional bucket scopes for bucket operations.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_oss',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  authMode: AuthMode.OAuth,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Object Storage',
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
          { text: 'in', field: 'bucketKey' },
        ],
        create_signed_url: [
          { text: 'Create signed URL for', field: 'objectKey', core: true },
          { text: 'with', field: 'access' },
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
      ],
      value: () => 'list_objects',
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
      condition: { field: 'operation', value: [...BUCKET_OPERATIONS, 'create_bucket'] },
      required: { field: 'operation', value: [...BUCKET_OPERATIONS, 'create_bucket'] },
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
      condition: { field: 'operation', value: OBJECT_KEY_OPERATIONS },
      required: { field: 'operation', value: OBJECT_KEY_REQUIRED_OPERATIONS },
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
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Defaults to the object key',
      condition: { field: 'operation', value: 'download_object' },
      mode: 'advanced',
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
      id: 'limit',
      title: 'Page Size',
      type: 'short-input',
      placeholder: '1-100 (default 10)',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'startAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'nextStartAt from the previous page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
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
    ],
    config: {
      tool: (params) => `autodesk_oss_${params.operation}`,
      params: (params, context?: BlockToolParamsContext) => {
        const { file, ...rest } = params
        const normalizedFile =
          mapperOperation(params, context) === 'upload_object'
            ? normalizeFileInput(file, { single: true })
            : undefined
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
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk credential' },
    region: { type: 'string', description: 'Data center region (blank: connection default)' },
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
      description: 'Objects in the bucket',
      condition: { field: 'operation', value: 'list_objects' },
      items: {
        type: 'json',
        properties: {
          bucketKey: { type: 'string', description: 'Bucket key' },
          objectId: { type: 'string', description: 'Object URN' },
          objectKey: { type: 'string', description: 'Object key' },
          sha1: { type: 'string', description: 'SHA-1 hash' },
          size: { type: 'number', description: 'Size in bytes' },
          contentType: { type: 'string', description: 'Content type' },
          location: { type: 'string', description: 'OSS URL of the object' },
          urn: { type: 'string', description: 'Model Derivative URN of the object' },
        },
      },
    },
    next: {
      type: 'string',
      description: 'URL of the next page, or null on the last page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    nextStartAt: {
      type: 'string',
      description: 'Start At value for the next page, or null on the last page',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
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
      description: 'Model Derivative URN of the object, ready for translation',
      condition: { field: 'operation', value: ['get_object', 'upload_object', 'copy_object'] },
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
      description: 'Object size in bytes',
      condition: {
        field: 'operation',
        value: ['get_object', 'upload_object', 'download_object', 'copy_object'],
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
      description: 'Downloaded object',
      condition: { field: 'operation', value: 'download_object' },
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
  },
}
