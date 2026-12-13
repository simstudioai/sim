import type { OutputProperty } from '@/tools/types'

export const NEXT_PAGE_OUTPUT = {
  type: 'string',
  description: 'Token for the next page; null on the last page',
  nullable: true,
} as const satisfies OutputProperty
export const TOTAL_COUNT_OUTPUT = {
  type: 'number',
  description: 'Objects matched across all pages',
  nullable: true,
} as const satisfies OutputProperty
export const OBJECTS_OUTPUT = {
  type: 'array',
  description: 'Objects keyed by property API name; properties with no value are absent',
  items: { type: 'object' },
} as const satisfies OutputProperty

export const ONTOLOGY_PROPERTIES = {
  apiName: { type: 'string', description: 'Ontology API name', nullable: true },
  rid: { type: 'string', description: 'Ontology RID', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  description: { type: 'string', description: 'Description', nullable: true },
} satisfies Record<string, OutputProperty>

export const OBJECT_TYPE_PROPERTIES = {
  apiName: { type: 'string', description: 'Object type API name', nullable: true },
  rid: { type: 'string', description: 'Object type RID', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  pluralDisplayName: { type: 'string', description: 'Plural display name', nullable: true },
  description: { type: 'string', description: 'Description', nullable: true },
  status: {
    type: 'string',
    description: 'ACTIVE, ENDORSED, EXPERIMENTAL, or DEPRECATED',
    nullable: true,
  },
  visibility: { type: 'string', description: 'NORMAL, PROMINENT, or HIDDEN', nullable: true },
  primaryKey: {
    type: 'string',
    description: 'API name of the primary key property',
    nullable: true,
  },
  titleProperty: { type: 'string', description: 'API name of the title property', nullable: true },
} satisfies Record<string, OutputProperty>

const PROPERTY_PROPERTIES = {
  apiName: { type: 'string', description: 'Property API name' },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  description: { type: 'string', description: 'Description', nullable: true },
  dataType: {
    type: 'json',
    description: 'Foundry data type, e.g. {"type":"string"}',
    nullable: true,
  },
} satisfies Record<string, OutputProperty>

export const OBJECT_TYPE_DETAIL_PROPERTIES = {
  ...OBJECT_TYPE_PROPERTIES,
  properties: {
    type: 'array',
    description: 'Properties of the object type',
    items: { type: 'object', properties: PROPERTY_PROPERTIES },
  },
} satisfies Record<string, OutputProperty>

export const LINK_TYPE_PROPERTIES = {
  apiName: { type: 'string', description: 'Link type API name', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  status: {
    type: 'string',
    description: 'ACTIVE, ENDORSED, EXPERIMENTAL, or DEPRECATED',
    nullable: true,
  },
  objectTypeApiName: {
    type: 'string',
    description: 'Object type the link leads to',
    nullable: true,
  },
  cardinality: { type: 'string', description: 'ONE or MANY', nullable: true },
  foreignKeyPropertyApiName: {
    type: 'string',
    description: 'Foreign key property on this object type, if it holds one',
    nullable: true,
  },
} satisfies Record<string, OutputProperty>

const PARAMETERS_OUTPUT = {
  type: 'array',
  description: 'Parameters it accepts',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Parameter ID to use as the key in parameters' },
      displayName: { type: 'string', description: 'Display name', nullable: true },
      description: { type: 'string', description: 'Description', nullable: true },
      required: { type: 'boolean', description: 'Whether a value is required' },
      dataType: { type: 'json', description: 'Foundry data type', nullable: true },
    },
  },
} as const satisfies OutputProperty

export const ACTION_TYPE_PROPERTIES = {
  apiName: { type: 'string', description: 'Action type API name', nullable: true },
  rid: { type: 'string', description: 'Action type RID', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  description: { type: 'string', description: 'What the action does', nullable: true },
  status: {
    type: 'string',
    description: 'ACTIVE, ENDORSED, EXPERIMENTAL, or DEPRECATED',
    nullable: true,
  },
  parameters: PARAMETERS_OUTPUT,
} satisfies Record<string, OutputProperty>

export const QUERY_TYPE_PROPERTIES = {
  apiName: { type: 'string', description: 'Query API name', nullable: true },
  rid: { type: 'string', description: 'Function RID', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  description: { type: 'string', description: 'Description', nullable: true },
  version: { type: 'string', description: 'Function version', nullable: true },
  parameters: PARAMETERS_OUTPUT,
  output: { type: 'json', description: 'Foundry data type the query returns', nullable: true },
} satisfies Record<string, OutputProperty>

export const VALIDATION_OUTPUT = {
  type: 'object',
  description: 'Validation result',
  nullable: true,
  properties: {
    result: { type: 'string', description: 'VALID or INVALID', nullable: true },
    failedCriteria: {
      type: 'array',
      description: 'Messages of the submission criteria that failed',
      items: { type: 'string' },
    },
    invalidParameters: {
      type: 'array',
      description: 'Parameters that failed their constraints',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Parameter ID' },
          required: { type: 'boolean', description: 'Whether a value is required' },
          constraints: { type: 'json', description: 'Constraints Foundry evaluated' },
        },
      },
    },
  },
} as const satisfies OutputProperty

export const EDITS_OUTPUT = {
  type: 'object',
  description: 'Changes the action made, when requested',
  nullable: true,
  properties: {
    type: {
      type: 'string',
      description: 'edits, or largeScaleEdits when only the edited types are reported',
      nullable: true,
    },
    edits: {
      type: 'array',
      description:
        'Each change: type (addObject, modifyObject, deleteObject, addLink, deleteLink) with its objectType and primaryKey, or its link sides',
      items: { type: 'object' },
    },
    addedObjectCount: { type: 'number', description: 'Objects added', nullable: true },
    modifiedObjectsCount: { type: 'number', description: 'Objects modified', nullable: true },
    deletedObjectsCount: { type: 'number', description: 'Objects deleted', nullable: true },
    addedLinksCount: { type: 'number', description: 'Links added', nullable: true },
    deletedLinksCount: { type: 'number', description: 'Links deleted', nullable: true },
    editedObjectTypes: {
      type: 'array',
      description: 'Object types touched by a large-scale action',
      items: { type: 'string' },
    },
  },
} as const satisfies OutputProperty

export const ATTACHMENT_PROPERTIES = {
  rid: { type: 'string', description: 'Attachment RID', nullable: true },
  filename: { type: 'string', description: 'File name', nullable: true },
  sizeBytes: { type: 'number', description: 'Size in bytes', nullable: true },
  mediaType: { type: 'string', description: 'MIME type', nullable: true },
} satisfies Record<string, OutputProperty>

export const DATASET_FILE_PROPERTIES = {
  path: { type: 'string', description: 'File path inside the dataset', nullable: true },
  transactionRid: {
    type: 'string',
    description: 'Transaction that last changed the file',
    nullable: true,
  },
  sizeBytes: { type: 'number', description: 'Size in bytes', nullable: true },
  updatedTime: { type: 'string', description: 'When the file was last updated', nullable: true },
} satisfies Record<string, OutputProperty>

export const BUILD_PROPERTIES = {
  rid: { type: 'string', description: 'Build RID', nullable: true },
  status: {
    type: 'string',
    description: 'RUNNING, SUCCEEDED, FAILED, or CANCELED',
    nullable: true,
  },
  branchName: { type: 'string', description: 'Branch the build runs on', nullable: true },
  createdTime: { type: 'string', description: 'When the build was created', nullable: true },
  createdBy: { type: 'string', description: 'ID of the user who created it', nullable: true },
  finishedTime: {
    type: 'string',
    description: 'When it finished; null while running',
    nullable: true,
  },
  scheduleRid: { type: 'string', description: 'Schedule that started it, if any', nullable: true },
} satisfies Record<string, OutputProperty>

export const OBJECT_EDIT_PROPERTIES = {
  type: { type: 'string', description: 'createEdit, modifyEdit, or deleteEdit', nullable: true },
  objectPrimaryKey: { type: 'json', description: 'Primary key property and value of the object' },
  timestamp: { type: 'string', description: 'When the edit happened', nullable: true },
  userId: {
    type: 'string',
    description: 'ID of the user who made it, for Get User',
    nullable: true,
  },
  actionTypeRid: {
    type: 'string',
    description: 'RID of the action type that made it',
    nullable: true,
  },
  operationId: { type: 'string', description: 'RID of the operation that made it', nullable: true },
  properties: { type: 'json', description: 'Values after the edit', nullable: true },
  previousProperties: { type: 'json', description: 'Values before the edit', nullable: true },
} satisfies Record<string, OutputProperty>

export const SCHEDULE_RUN_PROPERTIES = {
  rid: { type: 'string', description: 'Schedule run RID', nullable: true },
  scheduleRid: { type: 'string', description: 'Schedule RID', nullable: true },
  createdTime: { type: 'string', description: 'When the run was created', nullable: true },
  createdBy: {
    type: 'string',
    description: 'User who started the run; null for automatic runs',
    nullable: true,
  },
  result: {
    type: 'string',
    description: 'submitted, ignored (already up to date), or error; null while starting',
    nullable: true,
  },
  buildRid: { type: 'string', description: 'Build the run started, for Get Build', nullable: true },
  errorName: {
    type: 'string',
    description: 'Error name when the run failed to start',
    nullable: true,
  },
  errorDescription: {
    type: 'string',
    description: 'Error description when the run failed to start',
    nullable: true,
  },
} satisfies Record<string, OutputProperty>
