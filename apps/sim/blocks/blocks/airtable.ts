import { getErrorMessage } from '@sim/utils/errors'
import { AirtableIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  parseOptionalBooleanInput,
  toolCallArg,
} from '@/blocks/utils'
import { parseJsonParam } from '@/tools/shared/json-param'
import { getTrigger } from '@/triggers'

/** Canonical account pair — an advanced-mode card only fills `manualCredential`. */
const ACCOUNT_FIELD = ['credential', 'manualCredential'] as const
/** Canonical base pair — the picker in basic mode, the raw base id in advanced. */
const BASE_FIELD = ['baseSelector', 'baseId'] as const
/** Canonical table pair — the picker in basic mode, the raw table id in advanced. */
const TABLE_FIELD = ['tableSelector', 'tableId'] as const

export const AirtableBlock: BlockConfig = {
  type: 'airtable',
  name: 'Airtable',
  description: 'Read, create, and update Airtable',
  authMode: AuthMode.OAuth,
  longDescription:
    'List bases, list tables (with schema), and create, get, list, update, upsert, or delete records. List and add record comments, and create or update tables and fields. Use trigger mode to start a workflow when a record is created, updated, or deleted in an Airtable table.',
  docsLink: 'https://docs.sim.ai/integrations/airtable',
  category: 'tools',
  integrationType: IntegrationType.Databases,
  bgColor: '#FFFFFF',
  icon: AirtableIcon,
  canvasPresentation: {
    defaultTitle: 'Airtable',
    /*
     * The trigger's own `tableId` shares a canonical group with the action
     * block's `tableSelector`, which owns the basic slot — so the card resolves
     * `tableId` only once it holds a value, and the clause cannot be `core`.
     * Literal copy carries the untouched card instead.
     */
    triggerSentences: {
      default: ['Run on a record change', { text: 'in table', field: 'tableId' }],
    },
    sentences: {
      byOperation: {
        listBases: [{ text: 'List bases for', field: ACCOUNT_FIELD, core: true }],
        listTables: [{ text: 'List tables in', field: BASE_FIELD, core: true }],
        getSchema: [{ text: 'Read field and view schema of', field: BASE_FIELD, core: true }],
        list: [
          { text: 'List records from', field: TABLE_FIELD, core: true },
          { text: ', where', field: 'filterFormula' },
          { text: ', up to', field: 'maxRecords', after: 'records' },
        ],
        get: [
          { text: 'Fetch record', field: 'recordId', core: true },
          { text: 'from', field: TABLE_FIELD, core: true },
        ],
        create: [{ text: 'Create records in', field: TABLE_FIELD, core: true }],
        update: [
          { text: 'Update record', field: 'recordId', core: true },
          { text: 'in', field: TABLE_FIELD, core: true },
          { text: ', setting', field: 'fields' },
        ],
        updateMultiple: [{ text: 'Update multiple records in', field: TABLE_FIELD, core: true }],
        upsert: [
          { text: 'Upsert records into', field: TABLE_FIELD, core: true },
          { text: ', keyed on', field: 'fieldsToMergeOn' },
        ],
        delete: [
          { text: 'Delete records', field: 'recordIds', core: true },
          { text: 'from', field: TABLE_FIELD, core: true },
        ],
        listComments: [
          { text: 'List comments on record', field: 'recordId', core: true },
          { text: 'in', field: TABLE_FIELD, core: true },
        ],
        createComment: [
          { text: 'Comment on record', field: 'recordId', core: true },
          { text: 'in', field: TABLE_FIELD, core: true },
        ],
        createTable: [
          { text: 'Create table', field: 'tableName', core: true },
          { text: 'in', field: BASE_FIELD, core: true },
        ],
        updateTable: [{ text: 'Update table', field: TABLE_FIELD, core: true }],
        createField: [
          { text: 'Add field', field: 'fieldName', core: true },
          { text: 'to', field: TABLE_FIELD, core: true },
        ],
        updateField: [
          { text: 'Update field', field: 'fieldId', core: true },
          { text: 'in', field: TABLE_FIELD, core: true },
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
        { label: 'List Bases', id: 'listBases' },
        { label: 'List Tables', id: 'listTables' },
        { label: 'Get Base Schema', id: 'getSchema' },
        { label: 'List Records', id: 'list' },
        { label: 'Get Record', id: 'get' },
        { label: 'Create Records', id: 'create' },
        { label: 'Update Record', id: 'update' },
        { label: 'Update Multiple Records', id: 'updateMultiple' },
        { label: 'Upsert Records', id: 'upsert' },
        { label: 'Delete Records', id: 'delete' },
        { label: 'List Comments', id: 'listComments' },
        { label: 'Create Comment', id: 'createComment' },
        { label: 'Create Table', id: 'createTable' },
        { label: 'Update Table', id: 'updateTable' },
        { label: 'Create Field', id: 'createField' },
        { label: 'Update Field', id: 'updateField' },
      ],
      value: () => 'list',
    },
    {
      id: 'credential',
      title: 'Airtable Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'airtable',
      requiredScopes: getDefaultToolScopesForProvider('airtable'),
      placeholder: 'Select Airtable account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Airtable Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'baseSelector',
      title: 'Base',
      type: 'project-selector',
      canonicalParamId: 'baseId',
      serviceId: 'airtable',
      selectorKey: 'airtable.bases',
      placeholder: 'Select Airtable base',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'listBases', not: true },
      required: { field: 'operation', value: 'listBases', not: true },
    },
    {
      id: 'baseId',
      title: 'Base ID',
      type: 'short-input',
      canonicalParamId: 'baseId',
      placeholder: 'Enter your base ID (e.g., appXXXXXXXXXXXXXX)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'listBases', not: true },
      required: { field: 'operation', value: 'listBases', not: true },
    },
    {
      id: 'tableSelector',
      title: 'Table',
      type: 'file-selector',
      canonicalParamId: 'tableId',
      serviceId: 'airtable',
      selectorKey: 'airtable.tables',
      placeholder: 'Select Airtable table',
      dependsOn: ['credential', 'baseSelector'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: ['listBases', 'listTables', 'getSchema', 'createTable'],
        not: true,
      },
      required: {
        field: 'operation',
        value: ['listBases', 'listTables', 'getSchema', 'createTable'],
        not: true,
      },
    },
    {
      id: 'tableId',
      title: 'Table ID',
      type: 'short-input',
      canonicalParamId: 'tableId',
      placeholder: 'Enter table ID (e.g., tblXXXXXXXXXXXXXX)',
      dependsOn: ['credential', 'baseId'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['listBases', 'listTables', 'getSchema', 'createTable'],
        not: true,
      },
      required: {
        field: 'operation',
        value: ['listBases', 'listTables', 'getSchema', 'createTable'],
        not: true,
      },
    },
    {
      id: 'recordId',
      title: 'Record ID',
      type: 'short-input',
      placeholder: 'ID of the record (e.g., recXXXXXXXXXXXXXX)',
      condition: {
        field: 'operation',
        value: ['get', 'update', 'listComments', 'createComment'],
      },
      required: true,
    },
    {
      id: 'maxRecords',
      title: 'Max Records',
      type: 'short-input',
      placeholder: 'Maximum records to return',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'view',
      title: 'View',
      type: 'short-input',
      placeholder: 'View name or ID (e.g., viwXXXXXXXXXXXXXX)',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'pageSize',
      title: 'Page Size',
      type: 'short-input',
      placeholder: 'Results per page (max 100, default 100)',
      condition: { field: 'operation', value: ['list', 'listComments'] },
      mode: 'advanced',
    },
    {
      id: 'recordsOffset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Pagination offset from a previous response',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'basesOffset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Pagination offset from a previous response',
      condition: { field: 'operation', value: 'listBases' },
      mode: 'advanced',
    },
    {
      id: 'filterFormula',
      title: 'Filter Formula',
      type: 'long-input',
      placeholder: 'Airtable formula to filter records (optional)',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an Airtable filter formula based on the user's description.
Airtable formulas use a syntax similar to Excel/spreadsheet formulas.

Common functions:
- {Field Name} - Reference a field by name (with curly braces)
- AND(condition1, condition2) - Both conditions must be true
- OR(condition1, condition2) - Either condition can be true
- NOT(condition) - Negates the condition
- IF(condition, value_if_true, value_if_false)
- FIND("text", {Field}) - Find text in a field (returns position or 0)
- SEARCH("text", {Field}) - Case-insensitive search
- LEN({Field}) - Length of text
- DATETIME_DIFF(date1, date2, 'days') - Difference between dates
- TODAY() - Current date
- NOW() - Current date and time
- BLANK() - Empty value
- {Field} = "" - Check if field is empty
- {Field} != "" - Check if field is not empty

Examples:
- "find all completed tasks" -> {Status} = "Completed"
- "records from last 7 days" -> DATETIME_DIFF(NOW(), {Created}, 'days') <= 7
- "name contains John" -> FIND("John", {Name}) > 0
- "status is active or pending" -> OR({Status} = "Active", {Status} = "Pending")
- "priority is high and not assigned" -> AND({Priority} = "High", {Assignee} = "")

Return ONLY the formula - no explanations, no quotes around the entire formula.`,
        placeholder: 'Describe the filter criteria (e.g., "completed tasks from last week")...',
      },
    },
    {
      id: 'records',
      title: 'Records (JSON Array)',
      type: 'code',
      placeholder: 'For Create: `[{ "fields": { ... } }]`\n',
      condition: { field: 'operation', value: ['create', 'updateMultiple', 'upsert'] },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an Airtable records JSON array based on the user's description.
The array should contain objects with a "fields" property containing the record data.

Current records: {context}

Format:
[
  {
    "fields": {
      "Field Name": "value",
      "Another Field": "another value"
    }
  }
]

For updates, include the record ID:
[
  {
    "id": "recXXXXXXXXXXXXXX",
    "fields": {
      "Field Name": "updated value"
    }
  }
]

Examples:
- "add a task called 'Review PR' with status 'Pending'" ->
[{"fields": {"Name": "Review PR", "Status": "Pending"}}]

- "create 3 contacts: John, Jane, Bob" ->
[{"fields": {"Name": "John"}}, {"fields": {"Name": "Jane"}}, {"fields": {"Name": "Bob"}}]

Return ONLY the valid JSON array - no explanations, no markdown.`,
        placeholder: 'Describe the records to create or update...',
        generationType: 'json-object',
      },
    },
    {
      id: 'fields',
      title: 'Fields (JSON Object)',
      type: 'code',
      placeholder: 'Fields to update: `{ "Field Name": "New Value" }`',
      condition: { field: 'operation', value: 'update' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an Airtable fields JSON object based on the user's description.
The object should contain field names as keys and their values.

Current fields: {context}

Format:
{
  "Field Name": "value",
  "Another Field": "another value",
  "Number Field": 123,
  "Checkbox Field": true
}

Examples:
- "set status to completed and priority to low" ->
{"Status": "Completed", "Priority": "Low"}

- "update the name to 'New Project' and set the due date" ->
{"Name": "New Project", "Due Date": "2024-12-31"}

Return ONLY the valid JSON object - no explanations, no markdown.`,
        placeholder: 'Describe the fields to update...',
        generationType: 'json-object',
      },
    },
    {
      id: 'fieldsToMergeOn',
      title: 'Fields to Merge On (JSON Array)',
      type: 'code',
      placeholder: 'Field names to match existing records on, e.g., `["Name"]`',
      condition: { field: 'operation', value: 'upsert' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an Airtable fieldsToMergeOn JSON array based on the user's description.
This is a list of field names (max 3) used to match existing records during an upsert.
A record is updated when all of these fields match an existing record, otherwise it is created.

Format:
["Field Name", "Another Field"]

Examples:
- "match on email" -> ["Email"]
- "match on name and company" -> ["Name", "Company"]

Return ONLY the valid JSON array of field name strings - no explanations, no markdown.`,
        placeholder: 'Describe which fields uniquely identify a record...',
        generationType: 'json-object',
      },
    },
    {
      id: 'typecast',
      title: 'Typecast',
      type: 'switch',
      condition: { field: 'operation', value: ['create', 'update', 'updateMultiple', 'upsert'] },
      mode: 'advanced',
    },
    {
      id: 'recordIds',
      title: 'Record IDs (JSON Array)',
      type: 'code',
      placeholder: 'IDs of records to delete, e.g., `["recXXXXXXXXXXXXXX"]`',
      condition: { field: 'operation', value: 'delete' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate an Airtable record IDs JSON array based on the user's description.
Each record ID starts with "rec".

Format:
["recXXXXXXXXXXXXXX", "recYYYYYYYYYYYYYY"]

Return ONLY the valid JSON array of record ID strings - no explanations, no markdown.`,
        placeholder: 'Describe which records to delete...',
        generationType: 'json-object',
      },
    },
    {
      id: 'returnFields',
      title: 'Fields to Return',
      type: 'code',
      placeholder: 'Field names or IDs to return, e.g., `["Name", "Status"]` or `Name, Status`',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Airtable field names (or field IDs) based on the user's description.
Only these fields will be returned for each record.

Format:
["Field Name", "Another Field"]

Examples:
- "just the name and email" -> ["Name", "Email"]
- "name, status and due date" -> ["Name", "Status", "Due Date"]

Return ONLY the valid JSON array of field name strings - no explanations, no markdown.`,
        placeholder: 'Describe which fields to return...',
        generationType: 'json-object',
      },
    },
    {
      id: 'sort',
      title: 'Sort (JSON Array)',
      type: 'code',
      placeholder: 'e.g., `[{ "field": "Name", "direction": "asc" }]`',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an Airtable sort JSON array based on the user's description.
Each entry has a "field" (field name or ID) and an optional "direction" of "asc" (default) or "desc".
Earlier entries take precedence.

Format:
[{ "field": "Field Name", "direction": "desc" }]

Examples:
- "newest first by created date" -> [{"field": "Created", "direction": "desc"}]
- "by status, then name alphabetically" -> [{"field": "Status"}, {"field": "Name", "direction": "asc"}]

Return ONLY the valid JSON array - no explanations, no markdown.`,
        placeholder: 'Describe how to sort the records...',
        generationType: 'json-object',
      },
    },
    {
      id: 'cellFormat',
      title: 'Cell Format',
      type: 'dropdown',
      options: [
        { label: 'JSON', id: 'json' },
        { label: 'String', id: 'string' },
      ],
      value: () => 'json',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'timeZone',
      title: 'Time Zone',
      type: 'short-input',
      placeholder: 'e.g., America/New_York (required for the String cell format)',
      condition: {
        field: 'operation',
        value: 'list',
        and: { field: 'cellFormat', value: 'string' },
      },
      mode: 'advanced',
    },
    {
      id: 'userLocale',
      title: 'User Locale',
      type: 'short-input',
      placeholder: 'e.g., en-us (required for the String cell format)',
      condition: {
        field: 'operation',
        value: 'list',
        and: { field: 'cellFormat', value: 'string' },
      },
      mode: 'advanced',
    },
    {
      id: 'returnFieldsByFieldId',
      title: 'Key Fields by Field ID',
      type: 'switch',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'includeCommentCount',
      title: 'Include Comment Count',
      type: 'switch',
      condition: { field: 'operation', value: 'list' },
      mode: 'advanced',
    },
    {
      id: 'commentsOffset',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Pagination offset from a previous response',
      condition: { field: 'operation', value: 'listComments' },
      mode: 'advanced',
    },
    {
      id: 'commentText',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Comment text (mention a user with @[usrXXXXXXXXXXXXXX])',
      condition: { field: 'operation', value: 'createComment' },
      required: { field: 'operation', value: 'createComment' },
    },
    {
      id: 'parentCommentId',
      title: 'Reply To Comment ID',
      type: 'short-input',
      placeholder: 'Comment ID to reply to (e.g., comXXXXXXXXXXXXXX)',
      condition: { field: 'operation', value: 'createComment' },
      mode: 'advanced',
    },
    {
      id: 'tableName',
      title: 'Table Name',
      type: 'short-input',
      placeholder: 'Name of the table',
      condition: { field: 'operation', value: ['createTable', 'updateTable'] },
      required: { field: 'operation', value: 'createTable' },
    },
    {
      id: 'tableDescription',
      title: 'Table Description',
      type: 'long-input',
      placeholder: 'Table description (optional)',
      condition: { field: 'operation', value: ['createTable', 'updateTable'] },
    },
    {
      id: 'tableFields',
      title: 'Fields (JSON Array)',
      type: 'code',
      placeholder: 'e.g., `[{ "name": "Name", "type": "singleLineText" }]`',
      condition: { field: 'operation', value: 'createTable' },
      required: { field: 'operation', value: 'createTable' },
      wandConfig: {
        enabled: true,
        prompt: `Generate the fields JSON array for a new Airtable table based on the user's description.
Each field has a "name", a "type", and, for most types, an "options" object. The first field becomes the
primary field, so make it a simple type such as singleLineText.

Common types and their options:
- singleLineText, multilineText, email, url, phoneNumber: no options
- number, percent: { "precision": 0 } (0-8 decimal places)
- currency: { "precision": 2, "symbol": "$" }
- checkbox: { "color": "greenBright", "icon": "check" }
- singleSelect, multipleSelects: { "choices": [{ "name": "Option" }] }
- date: { "dateFormat": { "name": "iso" } }
- dateTime: { "timeZone": "utc", "dateFormat": { "name": "iso" }, "timeFormat": { "name": "24hour" } }

Format:
[
  { "name": "Name", "type": "singleLineText" },
  { "name": "Status", "type": "singleSelect", "options": { "choices": [{ "name": "Todo" }, { "name": "Done" }] } }
]

Return ONLY the valid JSON array - no explanations, no markdown.`,
        placeholder: 'Describe the table columns...',
        generationType: 'json-object',
      },
    },
    {
      id: 'fieldId',
      title: 'Field ID',
      type: 'short-input',
      placeholder: 'ID of the field (e.g., fldXXXXXXXXXXXXXX)',
      condition: { field: 'operation', value: 'updateField' },
      required: { field: 'operation', value: 'updateField' },
    },
    {
      id: 'fieldName',
      title: 'Field Name',
      type: 'short-input',
      placeholder: 'Name of the field',
      condition: { field: 'operation', value: ['createField', 'updateField'] },
      required: { field: 'operation', value: 'createField' },
    },
    {
      id: 'fieldType',
      title: 'Field Type',
      type: 'combobox',
      placeholder: 'Type or select a field type',
      options: [
        { label: 'Single line text', id: 'singleLineText' },
        { label: 'Long text', id: 'multilineText' },
        { label: 'Rich text', id: 'richText' },
        { label: 'Number', id: 'number' },
        { label: 'Currency', id: 'currency' },
        { label: 'Percent', id: 'percent' },
        { label: 'Checkbox', id: 'checkbox' },
        { label: 'Single select', id: 'singleSelect' },
        { label: 'Multiple select', id: 'multipleSelects' },
        { label: 'Date', id: 'date' },
        { label: 'Date and time', id: 'dateTime' },
        { label: 'Email', id: 'email' },
        { label: 'URL', id: 'url' },
        { label: 'Phone number', id: 'phoneNumber' },
        { label: 'Attachments', id: 'multipleAttachments' },
        { label: 'Link to another record', id: 'multipleRecordLinks' },
        { label: 'Rating', id: 'rating' },
        { label: 'Duration', id: 'duration' },
      ],
      condition: { field: 'operation', value: 'createField' },
      required: { field: 'operation', value: 'createField' },
    },
    {
      id: 'fieldDescription',
      title: 'Field Description',
      type: 'long-input',
      placeholder: 'Field description (optional)',
      condition: { field: 'operation', value: ['createField', 'updateField'] },
    },
    {
      id: 'fieldOptions',
      title: 'Field Options (JSON Object)',
      type: 'code',
      placeholder: 'Type-specific options, e.g., `{ "precision": 2 }` for a number',
      condition: { field: 'operation', value: ['createField', 'updateField'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate the options JSON object for an Airtable field based on the user's description.

Options by field type:
- number, percent: { "precision": 0 } (0-8 decimal places)
- currency: { "precision": 2, "symbol": "$" }
- checkbox: { "color": "greenBright", "icon": "check" }
- singleSelect, multipleSelects: { "choices": [{ "name": "Option" }] }
- date: { "dateFormat": { "name": "iso" } } (local, friendly, us, european, iso)
- dateTime: { "timeZone": "utc", "dateFormat": { "name": "iso" }, "timeFormat": { "name": "24hour" } }
- rating: { "max": 5, "icon": "star", "color": "yellowBright" }
- multipleRecordLinks: { "linkedTableId": "tblXXXXXXXXXXXXXX" }
- formula (update only): { "formula": "{Price} * {Quantity}" }

Return ONLY the valid JSON object - no explanations, no markdown.`,
        placeholder: 'Describe the field options...',
        generationType: 'json-object',
      },
    },
    ...getTrigger('airtable_webhook').subBlocks,
  ],
  tools: {
    access: [
      'airtable_list_bases',
      'airtable_list_tables',
      'airtable_list_records',
      'airtable_get_record',
      'airtable_create_records',
      'airtable_update_record',
      'airtable_update_multiple_records',
      'airtable_upsert_records',
      'airtable_delete_records',
      'airtable_get_base_schema',
      'airtable_list_comments',
      'airtable_create_comment',
      'airtable_create_table',
      'airtable_update_table',
      'airtable_create_field',
      'airtable_update_field',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'listBases':
            return 'airtable_list_bases'
          case 'listTables':
            return 'airtable_list_tables'
          case 'list':
            return 'airtable_list_records'
          case 'get':
            return 'airtable_get_record'
          case 'create':
            return 'airtable_create_records'
          case 'update':
            return 'airtable_update_record'
          case 'updateMultiple':
            return 'airtable_update_multiple_records'
          case 'upsert':
            return 'airtable_upsert_records'
          case 'delete':
            return 'airtable_delete_records'
          case 'getSchema':
            return 'airtable_get_base_schema'
          case 'listComments':
            return 'airtable_list_comments'
          case 'createComment':
            return 'airtable_create_comment'
          case 'createTable':
            return 'airtable_create_table'
          case 'updateTable':
            return 'airtable_update_table'
          case 'createField':
            return 'airtable_create_field'
          case 'updateField':
            return 'airtable_update_field'
          default:
            throw new Error(`Invalid Airtable operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          records,
          fields,
          fieldsToMergeOn,
          recordIds,
          typecast,
          recordsOffset,
          basesOffset,
          commentsOffset,
          returnFields,
          sort,
          returnFieldsByFieldId,
          includeCommentCount,
          commentText,
          tableName,
          tableDescription,
          tableFields,
          fieldName,
          fieldType,
          fieldDescription,
          fieldOptions,
          ...rest
        } = params
        /** Agent tool calls carry the stored operation only on `context`, not in `params`. */
        const operation = mapperOperation(params, context)
        let parsedRecords: unknown
        let parsedFields: unknown
        let parsedFieldsToMergeOn: unknown
        let parsedRecordIds: unknown

        /** Tool-call args and an already-mapped pass arrive parsed; only canvas code strings need parsing. */
        const parseJsonInput = (value: unknown): unknown =>
          typeof value === 'string' ? JSON.parse(value) : value

        try {
          if (
            records &&
            (operation === 'create' || operation === 'updateMultiple' || operation === 'upsert')
          ) {
            parsedRecords = parseJsonInput(records)
          }
          if (fields && operation === 'update') {
            parsedFields = parseJsonInput(fields)
          }
          if (fieldsToMergeOn && operation === 'upsert') {
            parsedFieldsToMergeOn = parseJsonInput(fieldsToMergeOn)
          }
          if (recordIds && operation === 'delete') {
            parsedRecordIds = parseJsonInput(recordIds)
          }
        } catch (error) {
          throw new Error(
            `Invalid JSON input for ${operation} operation: ${getErrorMessage(error)}`
          )
        }

        // Construct parameters based on operation
        const baseParams = {
          credential: oauthCredential,
          ...rest,
        }
        const typecastParams =
          typecast != null ? { typecast: typecast === true || typecast === 'true' } : {}

        switch (operation) {
          case 'list':
            return {
              ...baseParams,
              offset: recordsOffset || toolCallArg(context, rest.offset) || undefined,
              fields: blockFieldOrToolArg(context, returnFields, fields),
              sort: parseJsonParam(sort, 'Sort'),
              returnFieldsByFieldId: parseOptionalBooleanInput(returnFieldsByFieldId),
              includeCommentCount: parseOptionalBooleanInput(includeCommentCount),
            }
          case 'listComments':
            return {
              ...baseParams,
              offset: commentsOffset || toolCallArg(context, rest.offset) || undefined,
            }
          case 'createComment':
            return { ...baseParams, text: blockFieldOrToolArg(context, commentText, rest.text) }
          case 'createTable':
          case 'updateTable':
            return {
              ...baseParams,
              name: blockFieldOrToolArg(context, tableName, rest.name) || undefined,
              description:
                blockFieldOrToolArg(context, tableDescription, rest.description) || undefined,
              ...(operation === 'createTable'
                ? {
                    fields: parseJsonParam(
                      blockFieldOrToolArg(context, tableFields, fields),
                      'Fields'
                    ),
                  }
                : {}),
            }
          case 'createField':
          case 'updateField':
            return {
              ...baseParams,
              name: blockFieldOrToolArg(context, fieldName, rest.name) || undefined,
              type: blockFieldOrToolArg(context, fieldType, rest.type) || undefined,
              description:
                blockFieldOrToolArg(context, fieldDescription, rest.description) || undefined,
              options: parseJsonParam(
                blockFieldOrToolArg(context, fieldOptions, rest.options),
                'Field Options'
              ),
            }
          case 'listBases':
            return {
              ...baseParams,
              offset: basesOffset || toolCallArg(context, rest.offset) || undefined,
            }
          case 'create':
          case 'updateMultiple':
            return { ...baseParams, records: parsedRecords, ...typecastParams }
          case 'upsert':
            return {
              ...baseParams,
              records: parsedRecords,
              fieldsToMergeOn: parsedFieldsToMergeOn,
              ...typecastParams,
            }
          case 'delete':
            return { ...baseParams, recordIds: parsedRecordIds }
          case 'update':
            return { ...baseParams, fields: parsedFields, ...typecastParams }
          default:
            return baseParams // No JSON parsing needed for list/get
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Airtable access token' },
    baseId: { type: 'string', description: 'Airtable base identifier' },
    tableId: { type: 'string', description: 'Airtable table identifier' },
    // Conditional inputs
    recordId: { type: 'string', description: 'Record identifier' }, // Required for get/update
    maxRecords: { type: 'number', description: 'Maximum records to return' }, // Optional for list
    filterFormula: { type: 'string', description: 'Filter formula expression' }, // Optional for list
    view: { type: 'string', description: 'View name or ID to list records from' },
    pageSize: {
      type: 'number',
      description: 'Records or comments per page when listing (max 100)',
    },
    recordsOffset: {
      type: 'string',
      description: 'Pagination offset from a previous List Records response',
    },
    basesOffset: {
      type: 'string',
      description: 'Pagination offset from a previous List Bases response',
    },
    records: { type: 'json', description: 'Record data array' }, // Required for create/updateMultiple/upsert
    fields: { type: 'json', description: 'Field data object' }, // Required for update single
    fieldsToMergeOn: { type: 'json', description: 'Field names to match records on' }, // Required for upsert
    typecast: { type: 'boolean', description: 'Auto-convert string values to field types' },
    recordIds: { type: 'json', description: 'Record IDs to delete' }, // Required for delete
    returnFields: {
      type: 'json',
      description: 'Field names or IDs to return when listing records',
    },
    sort: { type: 'json', description: 'Sort order for listed records ([{ field, direction }])' },
    cellFormat: {
      type: 'string',
      description: 'Cell value format for listed records (json or string)',
    },
    timeZone: { type: 'string', description: 'Time zone for the string cell format' },
    userLocale: { type: 'string', description: 'Locale for the string cell format' },
    returnFieldsByFieldId: {
      type: 'boolean',
      description: 'Key listed record fields by field ID instead of name',
    },
    includeCommentCount: {
      type: 'boolean',
      description: "Include each listed record's comment count",
    },
    commentsOffset: {
      type: 'string',
      description: 'Pagination offset from a previous List Comments response',
    },
    commentText: { type: 'string', description: 'Comment text' },
    parentCommentId: { type: 'string', description: 'Comment ID to reply to' },
    tableName: { type: 'string', description: 'Table name to create or rename to' },
    tableDescription: { type: 'string', description: 'Table description' },
    tableFields: { type: 'json', description: 'Field definitions for a new table' },
    fieldId: { type: 'string', description: 'Field identifier' },
    fieldName: { type: 'string', description: 'Field name to create or rename to' },
    fieldType: { type: 'string', description: 'Field type for a new field' },
    fieldDescription: { type: 'string', description: 'Field description' },
    fieldOptions: { type: 'json', description: 'Type-specific field options' },
  },
  outputs: {
    bases: { type: 'json', description: 'List of accessible Airtable bases' },
    tables: { type: 'json', description: 'Table schemas with fields and views' },
    records: { type: 'json', description: 'Retrieved record data' },
    record: { type: 'json', description: 'Single record data' },
    createdRecords: { type: 'json', description: 'IDs of records created during upsert' },
    updatedRecords: { type: 'json', description: 'IDs of records updated during upsert' },
    comments: { type: 'json', description: 'Comments on the record' },
    comment: { type: 'json', description: 'Created comment' },
    table: { type: 'json', description: 'Created or updated table' },
    field: { type: 'json', description: 'Created or updated field' },
    metadata: { type: 'json', description: 'Operation metadata' },
    // Trigger outputs
    event_type: { type: 'string', description: 'Type of Airtable event' },
    base_id: { type: 'string', description: 'Airtable base identifier' },
    table_id: { type: 'string', description: 'Airtable table identifier' },
    record_id: { type: 'string', description: 'Record identifier that was modified' },
    record_data: {
      type: 'string',
      description: 'Complete record data (when Include Full Record Data is enabled)',
    },
    changed_fields: { type: 'string', description: 'Fields that were changed in the record' },
    webhook_id: { type: 'string', description: 'Unique webhook identifier' },
    timestamp: { type: 'string', description: 'Event timestamp' },
  },
  triggers: {
    enabled: true,
    available: ['airtable_webhook'],
  },
}

export const AirtableBlockMeta = {
  tags: ['spreadsheet', 'automation'],
  url: 'https://www.airtable.com',
  templates: [
    {
      icon: AirtableIcon,
      title: 'Airtable data sync',
      prompt:
        'Create a scheduled workflow that syncs records from my Airtable base into a Sim table every hour, keeping both in sync. Use an agent to detect changes, resolve conflicts, and flag any discrepancies for review in Slack.',
      modules: ['tables', 'scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['sync', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: AirtableIcon,
      title: 'Airtable two-way sync',
      prompt:
        'Build a scheduled workflow that mirrors records between an Airtable base and a Sim table, detects conflicts, and pings Slack on records that need manual resolution.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['sync', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: AirtableIcon,
      title: 'Airtable form-to-CRM',
      prompt:
        'Create a workflow that watches Airtable form submissions, enriches each row with company data, and pushes qualifying leads into HubSpot with the right owner.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'crm'],
      alsoIntegrations: ['hubspot'],
    },
    {
      icon: AirtableIcon,
      title: 'Airtable content calendar publisher',
      prompt:
        'Build a workflow that reads an Airtable content calendar, publishes due posts to WordPress with proper formatting, and writes the live URL back to the row.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['marketing', 'content'],
      alsoIntegrations: ['wordpress'],
    },
    {
      icon: AirtableIcon,
      title: 'Airtable approval workflow',
      prompt:
        'Create a workflow that watches Airtable for new approval rows, posts a Slack message with quick-action buttons, captures the decision, and updates the row state.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['team', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: AirtableIcon,
      title: 'Airtable digest reporter',
      prompt:
        'Build a scheduled weekly workflow that summarizes activity in a chosen Airtable base — new rows, status changes, completed items — and emails a digest to the project owner.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: AirtableIcon,
      title: 'Airtable to data-warehouse sync',
      prompt:
        'Create a scheduled workflow that exports an Airtable base to BigQuery nightly with schema mapping, partitions by ingestion date, and writes the run history to a control table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['sync', 'enterprise'],
      alsoIntegrations: ['google_bigquery'],
    },

    {
      icon: AirtableIcon,
      title: 'Trigger Gmail from Airtable records',
      prompt:
        'Build a workflow that watches Airtable for new or updated records and sends a personalised Gmail message for each one, so outreach and follow-ups go out automatically.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['gmail'],
    },
  ],
  skills: [
    {
      name: 'sync-records-to-table',
      description:
        'Parse incoming emails, forms, or documents and create or update structured Airtable records.',
      content:
        '# Sync Records to Airtable\n\nTurn unstructured inbound data into clean Airtable records.\n\n## Steps\n1. Read the source content (email body, form payload, or document text).\n2. Extract the fields that map to the target table columns (name, email, company, amount, status, etc.).\n3. Search the table for an existing record matching a unique key (such as email or order ID).\n4. Update the existing record if found; otherwise create a new one.\n5. Set any derived fields (category, priority, owner) based on the content.\n\n## Output\nReport how many records were created vs updated and list the record IDs. Flag any rows skipped for missing required fields.',
    },
    {
      name: 'triage-and-route-records',
      description:
        'Classify new Airtable records (leads, tickets, requests) and assign owner, priority, and due dates.',
      content:
        '# Triage and Route Records\n\nAutomatically qualify and route new Airtable records.\n\n## Steps\n1. List recently created records in the target table.\n2. For each record, read the free-text fields (notes, message, transcript) and classify intent, urgency, and category.\n3. Set the owner, priority, and status fields based on the classification.\n4. Compute and set a due date for time-sensitive items.\n\n## Output\nSummarize the records triaged grouped by owner and priority. Note any records that need human review.',
    },
    {
      name: 'generate-status-report',
      description:
        'Query an Airtable table or view and produce a rolled-up status report of progress, blockers, and trends.',
      content:
        '# Generate Status Report\n\nBuild a concise report from an Airtable table or view.\n\n## Steps\n1. Read records from the specified table or filtered view.\n2. Group by the relevant dimension (project, status, owner, or stage).\n3. Count totals per group and identify overdue or stalled items.\n4. Highlight notable changes or anomalies in the data.\n\n## Output\nA short report: totals per group, items at risk, and 2-3 takeaways. Keep it scannable with bullet points.',
    },
  ],
} as const satisfies BlockMeta
