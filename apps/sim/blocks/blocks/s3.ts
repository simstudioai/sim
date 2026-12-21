import { S3Icon } from '@/components/icons'
import type {
  BlockConfig,
  BlockMeta,
  BlockToolParams,
  BlockToolParamsContext,
} from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  mapperOperation,
  normalizeFileInput,
  toolCallArg,
  withSavedCredential,
} from '@/blocks/utils'

/**
 * Normalize the batch-delete keys input into a string array. Accepts an array,
 * a JSON array string, or newline/comma-separated keys.
 */
function parseObjectKeys(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((key) => String(key).trim()).filter(Boolean)
  }
  if (typeof value !== 'string') {
    return []
  }
  const trimmed = value.trim()
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return parsed.map((key) => String(key).trim()).filter(Boolean)
      }
    } catch {}
  }
  return trimmed
    .split(/[\n,]/)
    .map((key) => key.trim())
    .filter(Boolean)
}

/** Upload payload: an uploaded file, a referenced file, or inline text. */
const UPLOAD_SOURCE_FIELD = ['uploadFile', 'fileReference', 'content'] as const

/** Tool params for an S3 operation; credentials are validated by the caller. */
function s3ToolParams(params: BlockToolParams, context?: BlockToolParamsContext) {
  // Default to get_object for backward compatibility with existing workflows
  const operation = mapperOperation(params, context) || 'get_object'
  /** The block field, else (on a tool call) the model's arg for the tool param `key`. */
  const field = (value: unknown, key: string) => value ?? toolCallArg(context, params[key]) ?? value

  // Operation-specific parameters
  switch (operation) {
    case 'put_object': {
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      if (!params.objectKey) {
        throw new Error('Object Key is required for upload')
      }
      // file is the canonical param from uploadFile (basic) or fileReference (advanced)
      // normalizeFileInput handles JSON stringified values from advanced mode
      const fileParam = normalizeFileInput(params.file, { single: true })

      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        objectKey: params.objectKey,
        file: fileParam,
        content: params.content,
        contentType: params.contentType,
        acl: params.acl,
        metadata: field(params.objectMetadata, 'metadata'),
        storageClass: params.storageClass,
        serverSideEncryption: params.serverSideEncryption,
        sseKmsKeyId:
          typeof params.serverSideEncryption === 'string' &&
          params.serverSideEncryption.startsWith('aws:kms')
            ? params.sseKmsKeyId
            : undefined,
      }
    }

    case 'get_object': {
      if (!params.s3Uri) {
        throw new Error('S3 Object URL is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.getObjectRegion || params.region,
        s3Uri: params.s3Uri,
      }
    }

    case 'list_objects':
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        prefix: params.prefix,
        maxKeys: params.maxKeys ? Number.parseInt(params.maxKeys as string, 10) : undefined,
        continuationToken: params.continuationToken,
        delimiter: params.delimiter,
        startAfter: params.startAfter,
      }

    case 'delete_object':
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      if (!params.objectKey) {
        throw new Error('Object Key is required for deletion')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        objectKey: params.objectKey,
      }

    case 'copy_object': {
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.sourceBucket || !params.sourceKey) {
        throw new Error('Source bucket and key are required')
      }
      if (!params.destinationBucket || !params.destinationKey) {
        throw new Error('Destination bucket and key are required')
      }
      // Use copyAcl if provided, map to acl parameter
      const acl = params.copyAcl || params.acl
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        sourceBucket: params.sourceBucket,
        sourceKey: params.sourceKey,
        destinationBucket: params.destinationBucket,
        destinationKey: params.destinationKey,
        acl: acl,
      }
    }

    case 'list_buckets':
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        prefix: field(params.bucketPrefix, 'prefix'),
        maxBuckets: params.maxBuckets
          ? Number.parseInt(params.maxBuckets as string, 10)
          : undefined,
        continuationToken: field(params.bucketsContinuationToken, 'continuationToken'),
      }

    case 'head_object':
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      if (!params.objectKey) {
        throw new Error('Object Key is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        objectKey: params.objectKey,
        versionId: field(params.headVersionId, 'versionId'),
      }

    case 'create_bucket':
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        acl: field(params.createBucketAcl, 'acl'),
      }

    case 'delete_bucket':
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
      }

    case 'presigned_url': {
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      if (!params.objectKey) {
        throw new Error('Object Key is required')
      }
      const method = params.presignedMethod || toolCallArg(context, params.method)
      if (!method) {
        throw new Error('URL Type (get or put) is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        objectKey: params.objectKey,
        method,
        expiresIn: params.expiresIn ? Number.parseInt(params.expiresIn as string, 10) : undefined,
        contentType: field(params.presignedContentType, 'contentType'),
      }
    }

    case 'delete_objects': {
      if (!params.region) {
        throw new Error('AWS Region is required')
      }
      if (!params.bucketName) {
        throw new Error('Bucket Name is required')
      }
      const keys = parseObjectKeys(field(params.objectKeys, 'keys'))
      if (keys.length === 0) {
        throw new Error('At least one object key is required')
      }
      return {
        accessKeyId: params.accessKeyId,
        secretAccessKey: params.secretAccessKey,
        region: params.region,
        bucketName: params.bucketName,
        keys,
        quiet: typeof params.quiet === 'string' ? params.quiet === 'true' : params.quiet,
      }
    }

    default:
      throw new Error(`Unknown operation: ${operation}`)
  }
}

export const S3Block: BlockConfig = {
  type: 's3',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 's3_v2' },
  name: 'S3',
  description: 'Upload, download, list, and manage S3 files and buckets',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Upload, download, copy, and delete objects (individually or in batches), inspect object metadata, generate time-limited presigned URLs, list bucket contents, and create, list, or delete buckets. Requires AWS access key and secret access key.',
  docsLink: 'https://docs.sim.ai/integrations/s3',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: 'linear-gradient(45deg, #1B660F 0%, #6CAE3E 100%)',
  icon: S3Icon,
  canvasPresentation: {
    defaultTitle: 'S3',
    sentences: {
      byOperation: {
        get_object: [{ text: 'Download the object at', field: 's3Uri', core: true }],
        put_object: [
          { text: 'Upload', field: UPLOAD_SOURCE_FIELD, core: true },
          { text: 'to', field: 'bucketName', core: true },
          { text: 'as', field: 'objectKey' },
        ],
        list_objects: [
          { text: 'List objects in', field: 'bucketName', core: true },
          { text: ', under', field: 'prefix' },
          { text: ', up to', field: 'maxKeys' },
        ],
        delete_object: [
          { text: 'Delete object', field: 'objectKey', core: true },
          { text: 'from', field: 'bucketName' },
        ],
        delete_objects: [
          { text: 'Delete objects', field: 'objectKeys', core: true },
          { text: 'from', field: 'bucketName' },
        ],
        copy_object: [
          { text: 'Copy', field: 'sourceKey', core: true },
          { text: 'to', field: 'destinationBucket' },
          { text: 'as', field: 'destinationKey' },
        ],
        head_object: [
          { text: 'Read metadata of', field: 'objectKey', core: true },
          { text: 'in', field: 'bucketName' },
        ],
        presigned_url: [
          { text: 'Generate a presigned URL for', field: 'objectKey', core: true },
          { text: 'in', field: 'bucketName' },
          { text: ', valid for', field: 'expiresIn', after: 'seconds' },
        ],
        list_buckets: [
          'List buckets',
          { text: ', starting with', field: 'bucketPrefix' },
          { text: ', up to', field: 'maxBuckets' },
        ],
        create_bucket: [
          { text: 'Create bucket', field: 'bucketName', core: true },
          { text: 'in', field: 'region' },
        ],
        delete_bucket: [{ text: 'Delete bucket', field: 'bucketName', core: true }],
      },
    },
  },
  subBlocks: [
    // Operation selector
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Download File', id: 'get_object' },
        { label: 'Upload File', id: 'put_object' },
        { label: 'List Objects', id: 'list_objects' },
        { label: 'Delete Object', id: 'delete_object' },
        { label: 'Delete Objects (Batch)', id: 'delete_objects' },
        { label: 'Copy Object', id: 'copy_object' },
        { label: 'Head Object (Metadata)', id: 'head_object' },
        { label: 'Presigned URL', id: 'presigned_url' },
        { label: 'List Buckets', id: 'list_buckets' },
        { label: 'Create Bucket', id: 'create_bucket' },
        { label: 'Delete Bucket', id: 'delete_bucket' },
      ],
      value: () => 'get_object',
    },
    // AWS Credentials
    {
      id: 'accessKeyId',
      title: 'Access Key ID',
      type: 'short-input',
      placeholder: 'Enter your AWS Access Key ID',
      password: true,
      required: true,
    },
    {
      id: 'secretAccessKey',
      title: 'Secret Access Key',
      type: 'short-input',
      placeholder: 'Enter your AWS Secret Access Key',
      password: true,
      required: true,
    },
    {
      id: 'region',
      title: 'AWS Region',
      type: 'short-input',
      placeholder: 'e.g., us-east-1, us-west-2',
      condition: {
        field: 'operation',
        value: [
          'put_object',
          'list_objects',
          'delete_object',
          'delete_objects',
          'copy_object',
          'head_object',
          'presigned_url',
          'list_buckets',
          'create_bucket',
          'delete_bucket',
        ],
      },
      required: true,
    },
    {
      id: 'getObjectRegion',
      title: 'AWS Region',
      type: 'short-input',
      placeholder: 'Used when S3 URL does not include region',
      condition: {
        field: 'operation',
        value: ['get_object'],
      },
    },
    {
      id: 'bucketName',
      title: 'Bucket Name',
      type: 'short-input',
      placeholder: 'Enter S3 bucket name',
      condition: {
        field: 'operation',
        value: [
          'put_object',
          'list_objects',
          'delete_object',
          'delete_objects',
          'head_object',
          'presigned_url',
          'create_bucket',
          'delete_bucket',
        ],
      },
      required: true,
    },

    {
      id: 'objectKey',
      title: 'Object Key/Path',
      type: 'short-input',
      placeholder: 'e.g., myfile.pdf or documents/report.pdf',
      condition: { field: 'operation', value: 'put_object' },
      required: true,
    },
    {
      id: 'uploadFile',
      title: 'File to Upload',
      canvasNoun: 'a file',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload a file',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'basic',
      multiple: false,
    },
    {
      id: 'fileReference',
      title: 'File Reference',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference a file from previous blocks',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'advanced',
    },
    {
      id: 'content',
      title: 'Text Content',
      type: 'long-input',
      placeholder: 'Or enter text content to upload',
      condition: { field: 'operation', value: 'put_object' },
    },
    {
      id: 'contentType',
      title: 'Content Type',
      type: 'short-input',
      placeholder: 'e.g., text/plain, application/json (auto-detected if not provided)',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'advanced',
    },
    {
      id: 'acl',
      title: 'Access Control',
      type: 'dropdown',
      options: [
        { label: 'Private', id: 'private' },
        { label: 'Public Read', id: 'public-read' },
        { label: 'Public Read/Write', id: 'public-read-write' },
        { label: 'Authenticated Read', id: 'authenticated-read' },
      ],
      fillWhenShown: 'private',
      placeholder: 'Select ACL (default: private)',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'advanced',
    },
    {
      id: 'objectMetadata',
      title: 'Object Metadata',
      type: 'code',
      language: 'json',
      placeholder: '{"department": "finance", "source": "sim"}',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a flat JSON object of S3 user-defined object metadata from the description. Keys are lowercase names without the x-amz-meta- prefix and every value is a string. Return ONLY the JSON object.',
        placeholder: 'Describe the metadata to attach...',
        generationType: 'json-object',
      },
    },
    {
      id: 'storageClass',
      title: 'Storage Class',
      type: 'dropdown',
      options: [
        { label: 'Bucket default', id: '' },
        { label: 'Standard', id: 'STANDARD' },
        { label: 'Intelligent-Tiering', id: 'INTELLIGENT_TIERING' },
        { label: 'Standard-IA', id: 'STANDARD_IA' },
        { label: 'One Zone-IA', id: 'ONEZONE_IA' },
        { label: 'Glacier Instant Retrieval', id: 'GLACIER_IR' },
        { label: 'Glacier Flexible Retrieval', id: 'GLACIER' },
        { label: 'Glacier Deep Archive', id: 'DEEP_ARCHIVE' },
        { label: 'Reduced Redundancy', id: 'REDUCED_REDUNDANCY' },
      ],
      value: () => '',
      placeholder: 'Select storage class (default: Standard)',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'advanced',
    },
    {
      id: 'serverSideEncryption',
      title: 'Server-Side Encryption',
      type: 'dropdown',
      options: [
        { label: 'Bucket default', id: '' },
        { label: 'SSE-S3 (AES256)', id: 'AES256' },
        { label: 'SSE-KMS (aws:kms)', id: 'aws:kms' },
        { label: 'DSSE-KMS (aws:kms:dsse)', id: 'aws:kms:dsse' },
      ],
      value: () => '',
      placeholder: 'Select encryption (default: bucket setting)',
      condition: { field: 'operation', value: 'put_object' },
      mode: 'advanced',
    },
    {
      id: 'sseKmsKeyId',
      title: 'KMS Key ID',
      type: 'short-input',
      placeholder: 'KMS key ID or ARN (for aws:kms; default: aws/s3 managed key)',
      condition: {
        field: 'operation',
        value: 'put_object',
        and: { field: 'serverSideEncryption', value: ['aws:kms', 'aws:kms:dsse'] },
      },
      mode: 'advanced',
    },

    {
      id: 's3Uri',
      title: 'S3 Object URL',
      type: 'short-input',
      placeholder: 'e.g., https://bucket-name.s3.region.amazonaws.com/path/to/file',
      condition: { field: 'operation', value: 'get_object' },
      required: true,
    },

    {
      id: 'prefix',
      title: 'Prefix/Folder',
      type: 'short-input',
      placeholder: 'Filter by prefix (e.g., folder/ or leave empty for all)',
      condition: { field: 'operation', value: 'list_objects' },
    },
    {
      id: 'maxKeys',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Maximum number of objects to return (default: 1000)',
      condition: { field: 'operation', value: 'list_objects' },
      mode: 'advanced',
    },
    {
      id: 'continuationToken',
      title: 'Continuation Token',
      type: 'short-input',
      placeholder: 'Token for pagination (from previous response)',
      condition: { field: 'operation', value: 'list_objects' },
      mode: 'advanced',
    },
    {
      id: 'delimiter',
      title: 'Delimiter',
      type: 'short-input',
      placeholder: 'e.g., / to group keys into folders (commonPrefixes)',
      condition: { field: 'operation', value: 'list_objects' },
      mode: 'advanced',
    },
    {
      id: 'startAfter',
      title: 'Start After Key',
      type: 'short-input',
      placeholder: 'List keys after this one (e.g., folder/file-100.txt)',
      condition: { field: 'operation', value: 'list_objects' },
      mode: 'advanced',
    },

    {
      id: 'objectKey',
      title: 'Object Key/Path',
      type: 'short-input',
      placeholder: 'e.g., myfile.pdf or documents/report.pdf',
      condition: {
        field: 'operation',
        value: ['delete_object', 'head_object', 'presigned_url'],
      },
      required: true,
    },

    {
      id: 'sourceBucket',
      title: 'Source Bucket',
      type: 'short-input',
      placeholder: 'Source bucket name',
      condition: { field: 'operation', value: 'copy_object' },
      required: true,
    },
    {
      id: 'sourceKey',
      title: 'Source Object Key',
      type: 'short-input',
      placeholder: 'e.g., oldfile.pdf or folder/file.pdf',
      condition: { field: 'operation', value: 'copy_object' },
      required: true,
    },
    {
      id: 'destinationBucket',
      title: 'Destination Bucket',
      type: 'short-input',
      placeholder: 'Destination bucket name (can be same as source)',
      condition: { field: 'operation', value: 'copy_object' },
      required: true,
    },
    {
      id: 'destinationKey',
      title: 'Destination Object Key',
      type: 'short-input',
      placeholder: 'e.g., newfile.pdf or backup/file.pdf',
      condition: { field: 'operation', value: 'copy_object' },
      required: true,
    },
    {
      id: 'copyAcl',
      title: 'Access Control',
      type: 'dropdown',
      options: [
        { label: 'Private', id: 'private' },
        { label: 'Public Read', id: 'public-read' },
        { label: 'Public Read/Write', id: 'public-read-write' },
        { label: 'Authenticated Read', id: 'authenticated-read' },
      ],
      fillWhenShown: 'private',
      placeholder: 'Select ACL for copied object (default: private)',
      condition: { field: 'operation', value: 'copy_object' },
      mode: 'advanced',
    },

    {
      id: 'headVersionId',
      title: 'Version ID',
      type: 'short-input',
      placeholder: 'Optional object version ID (for versioned buckets)',
      condition: { field: 'operation', value: 'head_object' },
      mode: 'advanced',
    },

    {
      id: 'objectKeys',
      title: 'Object Keys',
      type: 'long-input',
      placeholder: 'One key per line, or a JSON array (e.g., ["a.txt", "folder/b.txt"])',
      condition: { field: 'operation', value: 'delete_objects' },
      required: true,
    },
    {
      id: 'quiet',
      title: 'Quiet Mode',
      type: 'switch',
      condition: { field: 'operation', value: 'delete_objects' },
      mode: 'advanced',
    },

    {
      id: 'presignedMethod',
      title: 'URL Type',
      type: 'dropdown',
      options: [
        { label: 'Download (GET)', id: 'get' },
        { label: 'Upload (PUT)', id: 'put' },
      ],
      placeholder: 'Select URL type',
      condition: { field: 'operation', value: 'presigned_url' },
      required: true,
    },
    {
      id: 'expiresIn',
      title: 'Expires In (seconds)',
      type: 'short-input',
      placeholder: 'URL validity in seconds (1-604800, default: 3600)',
      condition: { field: 'operation', value: 'presigned_url' },
    },
    {
      id: 'presignedContentType',
      title: 'Content Type',
      type: 'short-input',
      placeholder: 'Content-Type the upload must use (PUT only)',
      condition: { field: 'operation', value: 'presigned_url' },
      mode: 'advanced',
    },

    {
      id: 'bucketPrefix',
      title: 'Bucket Prefix',
      type: 'short-input',
      placeholder: 'Filter buckets by name prefix (optional)',
      condition: { field: 'operation', value: 'list_buckets' },
    },
    {
      id: 'maxBuckets',
      title: 'Max Buckets',
      type: 'short-input',
      placeholder: 'Maximum number of buckets to return (1-10000)',
      condition: { field: 'operation', value: 'list_buckets' },
      mode: 'advanced',
    },
    {
      id: 'bucketsContinuationToken',
      title: 'Continuation Token',
      type: 'short-input',
      placeholder: 'Token for pagination (from previous response)',
      condition: { field: 'operation', value: 'list_buckets' },
      mode: 'advanced',
    },

    {
      id: 'createBucketAcl',
      title: 'Access Control',
      type: 'dropdown',
      options: [
        { label: 'Private', id: 'private' },
        { label: 'Public Read', id: 'public-read' },
        { label: 'Public Read/Write', id: 'public-read-write' },
        { label: 'Authenticated Read', id: 'authenticated-read' },
      ],
      fillWhenShown: 'private',
      placeholder: 'Select ACL for the new bucket (default: private)',
      condition: { field: 'operation', value: 'create_bucket' },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      's3_put_object',
      's3_get_object',
      's3_list_objects',
      's3_delete_object',
      's3_copy_object',
      's3_list_buckets',
      's3_head_object',
      's3_create_bucket',
      's3_delete_bucket',
      's3_presigned_url',
      's3_delete_objects',
    ],
    config: {
      tool: (params) => {
        // Default to get_object for backward compatibility with existing workflows
        const operation = params.operation || 'get_object'

        switch (operation) {
          case 'put_object':
            return 's3_put_object'
          case 'get_object':
            return 's3_get_object'
          case 'list_objects':
            return 's3_list_objects'
          case 'delete_object':
            return 's3_delete_object'
          case 'copy_object':
            return 's3_copy_object'
          case 'list_buckets':
            return 's3_list_buckets'
          case 'head_object':
            return 's3_head_object'
          case 'create_bucket':
            return 's3_create_bucket'
          case 'delete_bucket':
            return 's3_delete_bucket'
          case 'presigned_url':
            return 's3_presigned_url'
          case 'delete_objects':
            return 's3_delete_objects'
          default:
            throw new Error(`Invalid S3 operation: ${operation}`)
        }
      },
      params: (params, context) => {
        // Validate required fields (common to all operations)
        if (!params.accessKeyId) {
          throw new Error('Access Key ID is required')
        }
        if (!params.secretAccessKey) {
          throw new Error('Secret Access Key is required')
        }

        return s3ToolParams(params, context)
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    accessKeyId: { type: 'string', description: 'AWS access key ID' },
    secretAccessKey: { type: 'string', description: 'AWS secret access key' },
    region: { type: 'string', description: 'AWS region' },
    bucketName: { type: 'string', description: 'S3 bucket name' },
    // Upload inputs
    objectKey: { type: 'string', description: 'Object key/path in S3' },
    file: { type: 'json', description: 'File to upload (canonical param)' },
    content: { type: 'string', description: 'Text content to upload' },
    contentType: { type: 'string', description: 'Content-Type header' },
    acl: { type: 'string', description: 'Access control list' },
    objectMetadata: { type: 'json', description: 'User-defined object metadata (x-amz-meta-*)' },
    storageClass: { type: 'string', description: 'Storage class for the uploaded object' },
    serverSideEncryption: { type: 'string', description: 'Server-side encryption algorithm' },
    sseKmsKeyId: { type: 'string', description: 'KMS key ID for SSE-KMS' },
    // Download inputs
    s3Uri: { type: 'string', description: 'S3 object URL' },
    getObjectRegion: { type: 'string', description: 'Optional AWS region override for downloads' },
    // List inputs
    prefix: { type: 'string', description: 'Prefix filter' },
    maxKeys: { type: 'number', description: 'Maximum results' },
    continuationToken: { type: 'string', description: 'Pagination token' },
    delimiter: { type: 'string', description: 'Delimiter that groups keys into common prefixes' },
    startAfter: { type: 'string', description: 'Key to start listing after' },
    // Copy inputs
    sourceBucket: { type: 'string', description: 'Source bucket name' },
    sourceKey: { type: 'string', description: 'Source object key' },
    destinationBucket: { type: 'string', description: 'Destination bucket name' },
    destinationKey: { type: 'string', description: 'Destination object key' },
    copyAcl: { type: 'string', description: 'ACL for copied object' },
    headVersionId: { type: 'string', description: 'Object version ID for metadata lookup' },
    objectKeys: { type: 'string', description: 'Object keys to delete (batch)' },
    quiet: { type: 'boolean', description: 'Return only deletion errors' },
    presignedMethod: { type: 'string', description: 'Presigned URL type (get or put)' },
    expiresIn: { type: 'number', description: 'Presigned URL validity in seconds' },
    presignedContentType: { type: 'string', description: 'Content-Type for presigned upload' },
    bucketPrefix: { type: 'string', description: 'Bucket name prefix filter' },
    maxBuckets: { type: 'number', description: 'Maximum number of buckets to return' },
    bucketsContinuationToken: { type: 'string', description: 'Pagination token for buckets' },
    createBucketAcl: { type: 'string', description: 'ACL for the new bucket' },
  },
  outputs: {
    url: { type: 'string', description: 'URL of S3 object' },
    uri: {
      type: 'string',
      description: 'S3 URI (s3://bucket/key) for use with other AWS services',
    },
    file: { type: 'file', description: 'Downloaded file stored in execution files' },
    objects: {
      type: 'json',
      description:
        'List of objects (for list operation): [{key, size, lastModified, etag, storageClass}]',
    },
    commonPrefixes: {
      type: 'json',
      description: 'Folder-like prefixes grouped by the delimiter (for list operation)',
    },
    buckets: { type: 'json', description: 'List of buckets (for list buckets operation)' },
    deleted: { type: 'json', description: 'Deletion status (boolean) or deleted objects (array)' },
    errors: { type: 'json', description: 'Failed deletions (for batch delete operation)' },
    exists: { type: 'boolean', description: 'Whether the object exists (for head operation)' },
    metadata: { type: 'json', description: 'Operation metadata' },
  },
}

export const S3BlockMeta = {
  tags: ['cloud', 'automation'],
  url: 'https://aws.amazon.com/s3',
  templates: [
    {
      icon: S3Icon,
      title: 'S3 report archiver',
      prompt:
        'Build a scheduled workflow that generates a daily report file, uploads it to an S3 bucket under a dated prefix, and posts the object link to Slack so the team always has the latest archived copy.',
      modules: ['scheduled', 'files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: S3Icon,
      title: 'S3 document ingestion to knowledge base',
      prompt:
        'Create a workflow that lists objects in an S3 bucket, downloads each new document, and indexes it into a Sim knowledge base so agents can answer questions over files stored in S3.',
      modules: ['files', 'knowledge-base', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['automation', 'sync'],
    },
    {
      icon: S3Icon,
      title: 'S3 incoming-file processor',
      prompt:
        'Build a workflow that downloads a newly uploaded S3 object, parses its contents, writes the extracted rows to a table, and deletes the source object once processing succeeds.',
      modules: ['files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'enterprise'],
    },
    {
      icon: S3Icon,
      title: 'S3 backup retention sweeper',
      prompt:
        'Create a scheduled workflow that lists objects in an S3 backup bucket, identifies files older than the retention window, deletes the expired objects, and writes a deletion manifest to a table for audit.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'enterprise', 'monitoring'],
    },
    {
      icon: S3Icon,
      title: 'S3 export-to-customer flow',
      prompt:
        'Build a workflow that generates a per-customer data export file, uploads it to a customer-scoped S3 prefix, and emails the customer a download link once the upload completes.',
      modules: ['files', 'agent', 'workflows'],
      category: 'support',
      tags: ['automation', 'support'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: S3Icon,
      title: 'S3 bucket inventory dashboard',
      prompt:
        'Create a scheduled workflow that lists objects across an S3 bucket, aggregates object count and total size by prefix, and writes a daily inventory snapshot to a table for cost and growth tracking.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'monitoring', 'automation'],
    },
    {
      icon: S3Icon,
      title: 'S3 media-asset publisher',
      prompt:
        'Build a workflow that takes a generated image or document, uploads it to a public S3 bucket, retrieves the object URL, and writes the link back to the originating row in a table.',
      modules: ['files', 'tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['content', 'automation'],
    },
  ],
  skills: [
    {
      name: 'upload-and-share-asset',
      description: 'Upload a generated file to an S3 bucket and return its object URL.',
      content:
        '# Upload And Share Asset\n\nPublish a file to S3 and hand back a usable link.\n\n## Steps\n1. Take the generated image or document as the object body.\n2. Run put_object with the bucket, key, and content type.\n3. Construct or capture the resulting object URL.\n4. Write the link back to the originating record (for example a table row).\n\n## Output\nReturn the object key and URL. Note the bucket and whether the object is publicly accessible.',
    },
    {
      name: 'fetch-object-contents',
      description: 'Download an object from S3 and pass its contents to downstream steps.',
      content:
        '# Fetch Object Contents\n\nRetrieve a file from S3 for processing.\n\n## Steps\n1. Identify the bucket and object key.\n2. Run get_object to download the file.\n3. Pass the contents downstream for parsing, summarizing, or transformation.\n\n## Output\nReturn the object contents (or a file reference) and confirm the source key.',
    },
    {
      name: 'list-bucket-objects',
      description: 'List objects in an S3 bucket under a prefix for inventory or cleanup.',
      content:
        '# List Bucket Objects\n\nEnumerate what lives under an S3 prefix.\n\n## Steps\n1. Run list_objects with the bucket and an optional prefix to scope the listing.\n2. Page through results if the listing is truncated.\n3. Filter the keys by name, date, or size as needed.\n\n## Output\nReturn the matching object keys with sizes and last-modified dates.',
    },
    {
      name: 'archive-object',
      description: 'Copy an S3 object to an archive location and delete the original.',
      content:
        '# Archive Object\n\nMove an object to an archive prefix or bucket.\n\n## Steps\n1. Run copy_object from the source key to the archive destination key.\n2. Verify the copy succeeded.\n3. Run delete_object on the original to complete the move.\n\n## Output\nConfirm the archived destination key and that the original was removed.',
    },
    {
      name: 'share-file-via-presigned-url',
      description: 'Generate a time-limited presigned URL so others can download an S3 object.',
      content:
        '# Share File Via Presigned URL\n\nHand someone a temporary download link without making the object public.\n\n## Steps\n1. Identify the bucket and object key to share.\n2. Run presigned_url with method get and an expiry window in seconds.\n3. Deliver the returned URL to the recipient (for example via email or Slack).\n\n## Output\nReturn the presigned URL and note when it expires.',
    },
  ],
} as const satisfies BlockMeta

export const S3V2Block: BlockConfig = {
  ...S3Block,
  type: 's3_v2',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  longDescription:
    'Upload, download, copy, and delete objects (individually or in batches), inspect object metadata, generate time-limited presigned URLs, list bucket contents, and create, list, or delete buckets.',
  ...withSavedCredential(
    S3Block,
    { id: 'credential', type: 'oauth-input', serviceId: 'aws', title: 'AWS Credential' },
    { params: s3ToolParams }
  ),
}
