import { toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import type {
  AirtableComment,
  AirtableFieldModel,
  AirtableTableModel,
} from '@/tools/airtable/types'
import { dryRunId } from '@/tools/dry-run'
import type { OutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const AIRTABLE_API = 'https://api.airtable.com/v0'

/**
 * A table ID or name as one path segment. A name saved already percent-encoded (`My%20Table`, from
 * when tools put the value in the URL as given) is decoded first so it is not encoded twice. A `/`
 * in a table name is encoded as `%2F`, as airtable.js does; dot segments are still refused.
 */
function airtableTableSegment(tableId: string): string {
  let value = tableId
  if (typeof value === 'string') {
    try {
      value = decodeURIComponent(value)
    } catch {}
  }
  return safeUrlPathSegment(value, 'tableId', { allowSeparators: true })
}

/**
 * A list page size clamped to Airtable's documented 1 to 100, or undefined when none is given.
 * Block fields pass numbers as text, so numeric strings count.
 */
export function airtablePageSize(value: unknown): number | undefined {
  if (value == null || String(value).trim() === '') return undefined
  const pageSize = Number(value)
  if (!Number.isFinite(pageSize)) return undefined
  return Math.min(Math.max(Math.trunc(pageSize), 1), 100)
}

/** The Web API URL of a table's records: `/v0/{baseId}/{tableIdOrName}`. */
export function airtableTableUrl(params: { baseId: string; tableId: string }): string {
  return `${AIRTABLE_API}/${safeUrlPathSegment(params.baseId, 'baseId')}/${airtableTableSegment(params.tableId)}`
}

/** The Web API URL of one record: `/v0/{baseId}/{tableIdOrName}/{recordId}`. */
export function airtableRecordUrl(params: {
  baseId: string
  tableId: string
  recordId: string
}): string {
  return `${airtableTableUrl(params)}/${safeUrlPathSegment(params.recordId, 'recordId')}`
}

/** The Meta API URL of a base's tables: `/v0/meta/bases/{baseId}/tables`. */
export function airtableBaseTablesUrl(baseId: string): string {
  return `${AIRTABLE_API}/meta/bases/${safeUrlPathSegment(baseId, 'baseId')}/tables`
}

/** The Meta API URL of one table: `/v0/meta/bases/{baseId}/tables/{tableIdOrName}`. */
export function airtableSchemaTableUrl(params: { baseId: string; tableId: string }): string {
  return `${airtableBaseTablesUrl(params.baseId)}/${airtableTableSegment(params.tableId)}`
}

/**
 * A dry run's placeholder for the records a write returns: each with the fields the call writes
 * (before Airtable's typecast, and without the fields it already held) and the id the call names,
 * or a placeholder id for a record Airtable picks.
 */
export function placeholderRecords(
  records: ReadonlyArray<{ id?: string; fields: Record<string, unknown> }>
) {
  return records.map((record, index) => ({
    id: record.id ?? dryRunId('record', index + 1),
    fields: record.fields,
  }))
}

/** Maps a comment from List comments or Create comment, keeping the documented fields. */
export function mapAirtableComment(raw: unknown): AirtableComment {
  const comment = toRecord(raw)
  const author = toRecord(comment.author)
  return {
    id: String(comment.id ?? ''),
    text: String(comment.text ?? ''),
    author: {
      id: String(author.id ?? ''),
      email: String(author.email ?? ''),
      name: typeof author.name === 'string' ? author.name : null,
    },
    createdTime: String(comment.createdTime ?? ''),
    lastUpdatedTime: typeof comment.lastUpdatedTime === 'string' ? comment.lastUpdatedTime : null,
    parentCommentId: typeof comment.parentCommentId === 'string' ? comment.parentCommentId : null,
    mentioned: toRecordOrNull(comment.mentioned),
    reactions: toArray(comment.reactions),
    attachments: toArray(comment.attachments),
  }
}

/** Output schema of one record comment. */
export const AIRTABLE_COMMENT_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID (starts with "com")' },
  text: { type: 'string', description: 'Comment text' },
  author: {
    type: 'object',
    description: 'User who wrote the comment',
    properties: {
      id: { type: 'string', description: 'User ID' },
      email: { type: 'string', description: 'User email' },
      name: { type: 'string', description: 'User name', nullable: true },
    },
  },
  createdTime: { type: 'string', description: 'When the comment was created (ISO 8601)' },
  lastUpdatedTime: {
    type: 'string',
    description: 'When the comment was last edited (ISO 8601)',
    nullable: true,
  },
  parentCommentId: {
    type: 'string',
    description: 'ID of the comment this one replies to',
    nullable: true,
  },
  mentioned: {
    type: 'json',
    description: 'Users and groups mentioned in the comment, keyed by ID',
    nullable: true,
  },
  reactions: {
    type: 'array',
    description: 'Emoji reactions on the comment',
    items: {
      type: 'object',
      properties: {
        emoji: { type: 'json', description: 'Reaction emoji ({ unicodeCharacter })' },
        reactingUser: { type: 'json', description: 'Reacting user ({ userId, email, name })' },
      },
    },
  },
  attachments: {
    type: 'array',
    description: 'Files attached to the comment (each URL expires 2 hours after it is returned)',
    items: { type: 'json', description: 'Attachment (id, filename, url, size, type, ...)' },
  },
} as const satisfies Record<string, OutputProperty>

/** Maps a field from the Meta API's field model. */
export function mapAirtableField(raw: unknown): AirtableFieldModel {
  const field = toRecord(raw)
  return {
    id: String(field.id ?? ''),
    name: String(field.name ?? ''),
    type: typeof field.type === 'string' ? field.type : null,
    description: typeof field.description === 'string' ? field.description : null,
    options: toRecordOrNull(field.options),
  }
}

/** Output schema of one field from the Meta API. */
export const AIRTABLE_FIELD_PROPERTIES = {
  id: { type: 'string', description: 'Field ID (starts with "fld")' },
  name: { type: 'string', description: 'Field name' },
  type: {
    type: 'string',
    description: 'Field type (e.g., singleLineText, number)',
    nullable: true,
  },
  description: { type: 'string', description: 'Field description', nullable: true },
  options: { type: 'json', description: 'Type-specific field options', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** Maps a table from the Meta API's table model. */
export function mapAirtableTable(raw: unknown): AirtableTableModel {
  const table = toRecord(raw)
  return {
    id: String(table.id ?? ''),
    name: String(table.name ?? ''),
    description: typeof table.description === 'string' ? table.description : null,
    primaryFieldId: String(table.primaryFieldId ?? ''),
    fields: toArray(table.fields).map(mapAirtableField),
    views: toArray(table.views).map((view) => {
      const record = toRecord(view)
      return {
        id: String(record.id ?? ''),
        name: String(record.name ?? ''),
        type: String(record.type ?? ''),
      }
    }),
  }
}

/** Output schema of one table from the Meta API. */
export const AIRTABLE_TABLE_PROPERTIES = {
  id: { type: 'string', description: 'Table ID (starts with "tbl")' },
  name: { type: 'string', description: 'Table name' },
  description: { type: 'string', description: 'Table description', nullable: true },
  primaryFieldId: { type: 'string', description: 'ID of the primary field' },
  fields: {
    type: 'array',
    description: 'Fields in the table',
    items: { type: 'object', properties: AIRTABLE_FIELD_PROPERTIES },
  },
  views: {
    type: 'array',
    description: 'Views in the table',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'View ID (starts with "viw")' },
        name: { type: 'string', description: 'View name' },
        type: {
          type: 'string',
          description: 'View type (grid, form, calendar, gallery, kanban, timeline, block)',
        },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>
