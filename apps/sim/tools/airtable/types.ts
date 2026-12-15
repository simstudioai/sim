import type { ToolResponse } from '@/tools/types'

// Common types
interface AirtableRecord {
  id: string
  createdTime: string
  fields: Record<string, any>
  /** Present only when List Records asks for `recordMetadata: ["commentCount"]`. */
  commentCount?: number
}

interface AirtableBase {
  id: string
  name: string
  permissionLevel:
    | 'none'
    | 'read'
    | 'comment'
    | 'edit'
    | 'create'
    | 'interfaceOnly'
    | 'permissionSetOnly'
}

interface AirtableFieldOption {
  id: string
  name: string
  color?: string
}

export interface AirtableField {
  id: string
  name: string
  type: string
  description?: string
  options?: {
    choices?: AirtableFieldOption[]
    linkedTableId?: string
    isReversed?: boolean
    prefersSingleRecordLink?: boolean
    inverseLinkFieldId?: string
    [key: string]: unknown
  }
}

export interface AirtableTable {
  id: string
  name: string
  description?: string
  primaryFieldId: string
  fields: AirtableField[]
}

interface AirtableBaseParams {
  accessToken: string
  baseId: string
  tableId: string
}

interface AirtableTypecastParams {
  typecast?: boolean
}

// List Bases Types
export interface AirtableListBasesParams {
  accessToken: string
  offset?: string
}

export interface AirtableListBasesResponse extends ToolResponse {
  output: {
    bases: AirtableBase[]
    metadata: {
      offset?: string
      totalBases: number
    }
  }
}

// List Tables Types (Get Base Schema)
export interface AirtableListTablesParams {
  accessToken: string
  baseId: string
}

export interface AirtableListTablesResponse extends ToolResponse {
  output: {
    tables: AirtableTable[]
    metadata: {
      baseId: string
      totalTables: number
    }
  }
}

// List Records Types
export interface AirtableSort {
  field: string
  direction?: 'asc' | 'desc'
}

export interface AirtableListParams extends AirtableBaseParams {
  maxRecords?: number
  filterFormula?: string
  pageSize?: number
  offset?: string
  view?: string
  /** A JSON array, its text, or a comma-separated list. */
  fields?: string[] | string
  /** An array of sorts, or its JSON text. */
  sort?: AirtableSort[] | string
  cellFormat?: 'json' | 'string'
  timeZone?: string
  userLocale?: string
  returnFieldsByFieldId?: boolean
  includeCommentCount?: boolean
}

export interface AirtableListResponse extends ToolResponse {
  output: {
    records: AirtableRecord[]
    metadata: {
      offset?: string
      totalRecords: number
    }
  }
}

// Get Record Types
export interface AirtableGetParams extends AirtableBaseParams {
  recordId: string
}

export interface AirtableGetResponse extends ToolResponse {
  output: {
    record: AirtableRecord
    metadata: {
      recordCount: 1
    }
  }
}

// Create Records Types
export interface AirtableCreateParams extends AirtableBaseParams, AirtableTypecastParams {
  records: Array<{ fields: Record<string, any> }>
}

export interface AirtableCreateResponse extends ToolResponse {
  output: {
    records: AirtableRecord[]
    metadata: {
      recordCount: number
    }
  }
}

// Update Record Types (Single)
export interface AirtableUpdateParams extends AirtableBaseParams, AirtableTypecastParams {
  recordId: string
  fields: Record<string, any>
}

export interface AirtableUpdateResponse extends ToolResponse {
  output: {
    record: AirtableRecord // Airtable returns the single updated record
    metadata: {
      recordCount: 1
      updatedFields: string[]
    }
  }
}

// Update Multiple Records Types
export interface AirtableUpdateMultipleParams extends AirtableBaseParams, AirtableTypecastParams {
  records: Array<{ id: string; fields: Record<string, any> }>
}

export interface AirtableUpdateMultipleResponse extends ToolResponse {
  output: {
    records: AirtableRecord[] // Airtable returns the array of updated records
    metadata: {
      recordCount: number
      updatedRecordIds: string[]
    }
  }
}

// Delete Records Types
export interface AirtableDeleteParams extends AirtableBaseParams {
  recordIds: string[]
}

interface AirtableDeletedRecord {
  id: string
  deleted: boolean
}

export interface AirtableDeleteResponse extends ToolResponse {
  output: {
    records: AirtableDeletedRecord[]
    metadata: {
      recordCount: number
      deletedRecordIds: string[]
    }
  }
}

// Upsert Records Types
export interface AirtableUpsertParams extends AirtableBaseParams, AirtableTypecastParams {
  records: Array<{ fields: Record<string, any> }>
  fieldsToMergeOn: string[]
}

export interface AirtableUpsertResponse extends ToolResponse {
  output: {
    records: AirtableRecord[]
    createdRecords: string[]
    updatedRecords: string[]
    metadata: {
      recordCount: number
      createdCount: number
      updatedCount: number
    }
  }
}

// Record Comment Types
interface AirtableCommentUser {
  id: string
  email: string
  name: string | null
}

export interface AirtableComment {
  id: string
  text: string
  author: AirtableCommentUser
  createdTime: string
  lastUpdatedTime: string | null
  parentCommentId: string | null
  mentioned: Record<string, unknown> | null
  reactions: unknown[]
  attachments: unknown[]
}

export interface AirtableListCommentsParams extends AirtableBaseParams {
  recordId: string
  pageSize?: number
  offset?: string
}

export interface AirtableListCommentsResponse extends ToolResponse {
  output: {
    comments: AirtableComment[]
    metadata: {
      offset: string | null
      totalComments: number
    }
  }
}

export interface AirtableCreateCommentParams extends AirtableBaseParams {
  recordId: string
  text: string
  parentCommentId?: string
}

export interface AirtableCreateCommentResponse extends ToolResponse {
  output: {
    comment: AirtableComment
  }
}

// Table and Field Schema Types
interface AirtableView {
  id: string
  name: string
  type: string
}

export interface AirtableFieldModel {
  id: string
  name: string
  type: string | null
  description: string | null
  options: Record<string, unknown> | null
}

export interface AirtableTableModel {
  id: string
  name: string
  description: string | null
  primaryFieldId: string
  fields: AirtableFieldModel[]
  views: AirtableView[]
}

export interface AirtableCreateTableParams {
  accessToken: string
  baseId: string
  name: string
  description?: string
  /** An array of field configs, or its JSON text. */
  fields: Array<Record<string, unknown>> | string
}

export interface AirtableUpdateTableParams extends AirtableBaseParams {
  name?: string
  description?: string
}

export interface AirtableTableResponse extends ToolResponse {
  output: {
    table: AirtableTableModel
  }
}

export interface AirtableCreateFieldParams extends AirtableBaseParams {
  name: string
  type: string
  description?: string
  /** An object, or its JSON text. */
  options?: Record<string, unknown> | string
}

export interface AirtableUpdateFieldParams extends AirtableBaseParams {
  fieldId: string
  name?: string
  description?: string
  /** An object, or its JSON text. */
  options?: Record<string, unknown> | string
}

export interface AirtableFieldResponse extends ToolResponse {
  output: {
    field: AirtableFieldModel
  }
}
