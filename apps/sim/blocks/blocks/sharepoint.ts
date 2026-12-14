import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { MicrosoftSharepointIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { isToolCall, mapperOperation, normalizeFileInput, toolCallArg } from '@/blocks/utils'

const logger = createLogger('SharepointBlock')

/*
 * Canonical basic/advanced pairs. The site picker is shared by both exports,
 * but the list and file pairs renamed their advanced member in v2, so each
 * version needs its own alias.
 */
const SITE_FIELD = ['siteSelector', 'manualSiteId'] as const
const LIST_FIELD = ['listSelector', 'listId'] as const
const FILES_FIELD = ['uploadFiles', 'files'] as const
const V2_LIST_FIELD = ['listSelector', 'manualListId'] as const
const V2_FILES_FIELD = ['uploadFiles', 'fileRefs'] as const
const V2_DRIVE_FIELD = ['driveSelector', 'driveId'] as const
/* Reading a page accepts either identifier; neither is a canonical pair. */
const PAGE_REF_FIELD = ['pageName', 'pageId'] as const

export const SharepointBlock: BlockConfig = {
  type: 'sharepoint',
  name: 'Sharepoint',
  description: 'Work with pages and lists',
  authMode: AuthMode.OAuth,
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'sharepoint_v2' },
  longDescription:
    'Read/create pages, list sites, and work with lists (read, create, update items). Requires OAuth.',
  docsLink: 'https://docs.sim.ai/integrations/sharepoint',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: MicrosoftSharepointIcon,
  canvasPresentation: {
    defaultTitle: 'Sharepoint',
    sentences: {
      byOperation: {
        create_page: [
          { text: 'Create page', field: 'pageName', core: true },
          { text: 'in', field: SITE_FIELD, core: true },
        ],
        read_page: [
          { text: 'Read page', field: PAGE_REF_FIELD, core: true },
          { text: 'from', field: SITE_FIELD, core: true },
        ],
        update_page: [
          'Update a page',
          { text: 'with ID', field: 'pageId' },
          { text: 'in', field: SITE_FIELD, core: true },
          { text: ', setting title to', field: 'pageTitle' },
        ],
        publish_page: [
          'Publish a page',
          { text: 'with ID', field: 'pageId' },
          { text: 'in', field: SITE_FIELD, core: true },
        ],
        delete_page: [
          'Delete a page',
          { text: 'with ID', field: 'pageId' },
          { text: 'from', field: SITE_FIELD, core: true },
        ],
        list_sites: ['List sites', { text: ', in group', field: 'groupId' }],
        create_list: [
          { text: 'Create list', field: 'listDisplayName', core: true },
          { text: 'in', field: SITE_FIELD, core: true },
        ],
        read_list: [
          { text: 'Read metadata for list', field: LIST_FIELD, core: true },
          { text: 'in', field: SITE_FIELD },
        ],
        update_list: [
          { text: 'Update item', field: 'listItemId', core: true },
          { text: 'in list', field: LIST_FIELD, core: true },
          { text: ', setting', field: 'listItemFields' },
        ],
        add_list_items: [
          { text: 'Add an item to list', field: LIST_FIELD, core: true },
          { text: ', with', field: 'listItemFields' },
        ],
        get_list_item: [
          { text: 'Read item', field: 'listItemId', core: true },
          { text: 'from list', field: LIST_FIELD, core: true },
        ],
        delete_list_item: [
          { text: 'Delete item', field: 'listItemId', core: true },
          { text: 'from list', field: LIST_FIELD, core: true },
        ],
        upload_file: [
          { text: 'Upload', field: FILES_FIELD, core: true },
          { text: 'to', field: SITE_FIELD, core: true },
          { text: ', under', field: 'folderPath' },
        ],
        download_file: [
          { text: 'Download file', field: 'driveItemId', core: true },
          { text: 'from library', field: 'driveId' },
        ],
        get_drive_item: [
          { text: 'Read metadata for file', field: 'driveItemId', core: true },
          { text: 'in library', field: 'driveId' },
        ],
        delete_file: [
          { text: 'Delete file', field: 'driveItemId', core: true },
          { text: 'from library', field: 'driveId' },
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
        { label: 'Create Page', id: 'create_page' },
        { label: 'Read Page', id: 'read_page' },
        { label: 'Update Page', id: 'update_page' },
        { label: 'Publish Page', id: 'publish_page' },
        { label: 'Delete Page', id: 'delete_page' },
        { label: 'List Sites', id: 'list_sites' },
        { label: 'Create List', id: 'create_list' },
        { label: 'Read List', id: 'read_list' },
        { label: 'Update List', id: 'update_list' },
        { label: 'Add List Items', id: 'add_list_items' },
        { label: 'Get List Item', id: 'get_list_item' },
        { label: 'Delete List Item', id: 'delete_list_item' },
        { label: 'Upload File', id: 'upload_file' },
        { label: 'Download File', id: 'download_file' },
        { label: 'Get Drive Item', id: 'get_drive_item' },
        { label: 'Delete File', id: 'delete_file' },
      ],
      value: () => 'create_page',
    },
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'sharepoint',
      requiredScopes: getScopesForService('sharepoint'),
      placeholder: 'Select Microsoft account',
    },
    {
      id: 'manualCredential',
      title: 'Microsoft Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
    },

    {
      id: 'siteSelector',
      title: 'Select Site',
      type: 'file-selector',
      canonicalParamId: 'siteId',
      serviceId: 'sharepoint',
      selectorKey: 'sharepoint.sites',
      requiredScopes: getScopesForService('sharepoint'),
      mimeType: 'application/vnd.microsoft.graph.site',
      placeholder: 'Select a site',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'create_page',
          'read_page',
          'update_page',
          'publish_page',
          'delete_page',
          'list_sites',
          'create_list',
          'read_list',
          'update_list',
          'add_list_items',
          'get_list_item',
          'delete_list_item',
          'upload_file',
        ],
      },
    },

    {
      id: 'pageName',
      title: 'Page Name',
      type: 'short-input',
      placeholder: 'Name of the page',
      condition: { field: 'operation', value: ['create_page', 'read_page'] },
      required: { field: 'operation', value: 'create_page' },
    },

    {
      id: 'pageTitle',
      title: 'Page Title',
      type: 'short-input',
      placeholder: 'Optional title (defaults to page name)',
      condition: { field: 'operation', value: ['create_page', 'update_page'] },
      mode: 'advanced',
    },

    {
      id: 'pageContent',
      title: 'Page Content',
      type: 'long-input',
      placeholder: 'Optional text content for the page',
      condition: { field: 'operation', value: ['create_page', 'update_page'] },
      mode: 'advanced',
    },

    {
      id: 'pageId',
      title: 'Page ID',
      type: 'short-input',
      placeholder: 'Page ID',
      condition: {
        field: 'operation',
        value: ['read_page', 'update_page', 'publish_page', 'delete_page'],
      },
      required: { field: 'operation', value: ['update_page', 'publish_page', 'delete_page'] },
      mode: 'advanced',
    },

    {
      id: 'listSelector',
      title: 'List',
      type: 'file-selector',
      canonicalParamId: 'listId',
      serviceId: 'sharepoint',
      selectorKey: 'sharepoint.lists',
      placeholder: 'Select a list',
      dependsOn: ['credential', 'siteSelector'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: ['read_list', 'update_list', 'add_list_items', 'get_list_item', 'delete_list_item'],
      },
      required: {
        field: 'operation',
        value: ['update_list', 'add_list_items', 'get_list_item', 'delete_list_item'],
      },
    },
    {
      id: 'listId',
      title: 'List ID',
      type: 'short-input',
      canonicalParamId: 'listId',
      placeholder: 'Enter list ID (GUID). Required for Update; optional for Read.',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['read_list', 'update_list', 'add_list_items', 'get_list_item', 'delete_list_item'],
      },
      required: {
        field: 'operation',
        value: ['update_list', 'add_list_items', 'get_list_item', 'delete_list_item'],
      },
    },

    {
      id: 'listItemId',
      title: 'Item ID',
      type: 'short-input',
      placeholder: 'Enter item ID',
      canonicalParamId: 'itemId',
      condition: {
        field: 'operation',
        value: ['update_list', 'get_list_item', 'delete_list_item'],
      },
      required: { field: 'operation', value: ['update_list', 'get_list_item', 'delete_list_item'] },
    },

    {
      id: 'listDisplayName',
      title: 'List Display Name',
      type: 'short-input',
      placeholder: 'Name of the list',
      condition: { field: 'operation', value: 'create_list' },
      required: { field: 'operation', value: 'create_list' },
    },

    {
      id: 'listTemplate',
      title: 'List Template',
      type: 'short-input',
      placeholder: "Template (e.g., 'genericList')",
      condition: { field: 'operation', value: 'create_list' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a SharePoint list template name based on the user's description.

### AVAILABLE TEMPLATES
- genericList - Standard list for general data (default)
- documentLibrary - For storing and managing documents
- survey - For creating surveys and polls
- links - For storing hyperlinks
- announcements - For news and announcements
- contacts - For contact information (name, email, phone)
- events - For calendar events and scheduling
- tasks - For task tracking and project management
- discussionBoard - For team discussions and forums
- pictureLibrary - For storing images and photos
- issue - For issue/bug tracking

### EXAMPLES
- "I want to track tasks" -> tasks
- "store documents" -> documentLibrary
- "team announcements" -> announcements
- "contact list" -> contacts
- "calendar events" -> events
- "general data" -> genericList
- "bug tracking" -> issue
- "photo gallery" -> pictureLibrary

Return ONLY the template name - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe what kind of list you need...',
      },
    },

    {
      id: 'columnDefinitions',
      title: 'Column Definitions',
      type: 'long-input',
      placeholder: 'Optional: Define custom columns as JSON array',
      condition: { field: 'operation', value: ['create_list'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of SharePoint list column definitions based on the user's description.

### FORMAT
A JSON array of column definition objects. Each column needs at minimum a "name" and column type properties.

### COLUMN TYPES AND PROPERTIES

**Text Column:**
{"name": "ColumnName", "text": {}}
- For single line of text

**Multi-line Text:**
{"name": "ColumnName", "text": {"allowMultipleLines": true}}

**Number Column:**
{"name": "ColumnName", "number": {}}
- Optional: "minimum", "maximum", "decimalPlaces"

**DateTime Column:**
{"name": "ColumnName", "dateTime": {"format": "dateOnly"}}
- format: "dateOnly" or "dateTime"

**Boolean (Yes/No):**
{"name": "ColumnName", "boolean": {}}

**Choice Column:**
{"name": "ColumnName", "choice": {"choices": ["Option1", "Option2", "Option3"]}}

**Person Column:**
{"name": "ColumnName", "personOrGroup": {}}

**Currency:**
{"name": "ColumnName", "currency": {"locale": "en-US"}}

### EXAMPLES

"add columns for status (choice: Active, Completed, On Hold), due date, and priority number"
-> [
  {"name": "Status", "choice": {"choices": ["Active", "Completed", "On Hold"]}},
  {"name": "DueDate", "dateTime": {"format": "dateOnly"}},
  {"name": "Priority", "number": {"minimum": 1, "maximum": 5}}
]

"text column for description, yes/no for completed, date for start"
-> [
  {"name": "Description", "text": {"allowMultipleLines": true}},
  {"name": "Completed", "boolean": {}},
  {"name": "StartDate", "dateTime": {"format": "dateOnly"}}
]

"assignee (person), budget (currency), category (choice: Marketing, Sales, Engineering)"
-> [
  {"name": "Assignee", "personOrGroup": {}},
  {"name": "Budget", "currency": {"locale": "en-US"}},
  {"name": "Category", "choice": {"choices": ["Marketing", "Sales", "Engineering"]}}
]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder:
          'Describe the columns you want to add (e.g., "status dropdown, due date, priority number")...',
        generationType: 'json-object',
      },
    },
    {
      id: 'listDescription',
      title: 'List Description',
      type: 'long-input',
      placeholder: 'Optional description',
      condition: { field: 'operation', value: 'create_list' },
    },

    {
      id: 'manualSiteId',
      title: 'Site ID',
      type: 'short-input',
      canonicalParamId: 'siteId',
      placeholder: 'Enter site ID (leave empty for root site)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'create_page',
          'read_page',
          'update_page',
          'publish_page',
          'delete_page',
          'list_sites',
          'create_list',
          'read_list',
          'update_list',
          'add_list_items',
          'get_list_item',
          'delete_list_item',
          'upload_file',
        ],
      },
    },

    {
      id: 'listItemFields',
      title: 'List Item Fields',
      type: 'long-input',
      placeholder:
        'Enter list item fields as JSON (e.g., {"Title": "My Item", "Status": "Active"})',
      canonicalParamId: 'listItemFields',
      condition: { field: 'operation', value: ['update_list', 'add_list_items'] },
      required: { field: 'operation', value: ['update_list', 'add_list_items'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for SharePoint list item fields based on the user's description.

### FORMAT
A JSON object where keys are column internal names and values are the data to set.

### RULES
- Use the column's internal name (often same as display name, but spaces become _x0020_)
- Common field names: Title, Status, Description, Priority, DueDate, AssignedTo, Category
- Date fields should use ISO 8601 format: "2024-01-15" or "2024-01-15T10:30:00Z"
- Number fields should be numeric, not strings
- Boolean fields use true/false
- Choice fields use the exact choice value as a string
- Person fields use the person's email or ID

### READ-ONLY FIELDS (automatically filtered out)
Id, UniqueId, GUID, Created, Modified, Author, Editor, ContentTypeId

### EXAMPLES

"set title to Project Alpha and status to In Progress"
-> {"Title": "Project Alpha", "Status": "In Progress"}

"update priority to high and due date to next Friday"
-> {"Priority": "High", "DueDate": "2024-01-19"}

"add task with title Review Document, assigned to john@company.com"
-> {"Title": "Review Document", "AssignedToLookupId": "john@company.com"}

"create contact with name John Smith, email john@example.com, phone 555-1234"
-> {"Title": "John Smith", "Email": "john@example.com", "WorkPhone": "555-1234"}

"set completed to true and notes to Task finished successfully"
-> {"Completed": true, "Notes": "Task finished successfully"}

Return ONLY the JSON object - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the fields and values you want to set...',
        generationType: 'json-object',
      },
    },

    {
      id: 'maxPages',
      title: 'Max Pages',
      type: 'short-input',
      placeholder: 'Default 10, maximum 50',
      condition: { field: 'operation', value: 'read_page' },
      mode: 'advanced',
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'Optional Microsoft 365 group ID',
      condition: { field: 'operation', value: 'list_sites' },
      mode: 'advanced',
    },
    {
      id: 'includeColumns',
      title: 'Include Columns',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'read_list' },
      mode: 'advanced',
    },
    {
      id: 'includeItems',
      title: 'Include Items',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => 'true',
      condition: { field: 'operation', value: 'read_list' },
      mode: 'advanced',
    },
    {
      id: 'nextPageUrl',
      title: 'Next Page URL',
      type: 'short-input',
      placeholder: 'Paste the @odata.nextLink URL from a previous result',
      condition: {
        field: 'operation',
        value: ['read_page', 'list_sites', 'read_list'],
      },
      mode: 'advanced',
    },

    // Upload / Download / Delete File / Get Drive Item operation fields
    {
      id: 'driveId',
      title: 'Document Library ID',
      type: 'short-input',
      placeholder: 'Enter document library (drive) ID',
      canonicalParamId: 'driveId',
      condition: {
        field: 'operation',
        value: ['upload_file', 'download_file', 'delete_file', 'get_drive_item'],
      },
      required: { field: 'operation', value: ['download_file', 'delete_file', 'get_drive_item'] },
      mode: 'advanced',
    },
    {
      id: 'driveItemId',
      title: 'File ID',
      type: 'short-input',
      placeholder: 'Enter the file (drive item) ID',
      canonicalParamId: 'driveItemId',
      condition: { field: 'operation', value: ['download_file', 'delete_file', 'get_drive_item'] },
      required: { field: 'operation', value: ['download_file', 'delete_file', 'get_drive_item'] },
    },
    {
      id: 'folderPath',
      title: 'Folder Path',
      type: 'short-input',
      placeholder: 'Optional folder path (e.g., /Documents/Subfolder)',
      condition: { field: 'operation', value: 'upload_file' },
      required: false,
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Optional: override uploaded/downloaded file name',
      condition: { field: 'operation', value: ['upload_file', 'download_file'] },
      mode: 'advanced',
      required: false,
    },
    // File upload (basic mode)
    {
      id: 'uploadFiles',
      title: 'Files',
      type: 'file-upload',
      canonicalParamId: 'files',
      placeholder: 'Upload files to SharePoint',
      condition: { field: 'operation', value: 'upload_file' },
      mode: 'basic',
      multiple: true,
      required: true,
    },
    // Variable reference (advanced mode)
    {
      id: 'files',
      title: 'Files',
      type: 'short-input',
      canonicalParamId: 'files',
      placeholder: 'Reference files from previous blocks',
      condition: { field: 'operation', value: 'upload_file' },
      mode: 'advanced',
      required: true,
    },
  ],
  tools: {
    access: [
      'sharepoint_create_page',
      'sharepoint_read_page',
      'sharepoint_update_page',
      'sharepoint_publish_page',
      'sharepoint_delete_page',
      'sharepoint_list_sites',
      'sharepoint_create_list',
      'sharepoint_get_list',
      'sharepoint_update_list',
      'sharepoint_add_list_items',
      'sharepoint_get_list_item',
      'sharepoint_delete_list_item',
      'sharepoint_upload_file',
      'sharepoint_download_file',
      'sharepoint_get_drive_item',
      'sharepoint_delete_file',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'create_page':
            return 'sharepoint_create_page'
          case 'read_page':
            return 'sharepoint_read_page'
          case 'update_page':
            return 'sharepoint_update_page'
          case 'publish_page':
            return 'sharepoint_publish_page'
          case 'delete_page':
            return 'sharepoint_delete_page'
          case 'list_sites':
            return 'sharepoint_list_sites'
          case 'create_list':
            return 'sharepoint_create_list'
          case 'read_list':
            return 'sharepoint_get_list'
          case 'update_list':
            return 'sharepoint_update_list'
          case 'add_list_items':
            return 'sharepoint_add_list_items'
          case 'get_list_item':
            return 'sharepoint_get_list_item'
          case 'delete_list_item':
            return 'sharepoint_delete_list_item'
          case 'upload_file':
            return 'sharepoint_upload_file'
          case 'download_file':
            return 'sharepoint_download_file'
          case 'get_drive_item':
            return 'sharepoint_get_drive_item'
          case 'delete_file':
            return 'sharepoint_delete_file'
          default:
            throw new Error(`Invalid Sharepoint operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const { oauthCredential, siteId, mimeType, ...rest } = params

        // siteId is the canonical param from siteSelector (basic) or manualSiteId (advanced)
        const effectiveSiteId = siteId ? String(siteId).trim() : ''

        const {
          itemId, // canonical param from listItemId
          listItemFields, // canonical param
          includeColumns,
          includeItems,
          files, // canonical param from uploadFiles (basic) or files (advanced)
          driveId, // canonical param from driveId
          driveItemId, // canonical param from driveItemId
          columnDefinitions,
          listId,
          ...others
        } = rest as any

        let parsedItemFields: any = listItemFields
        if (typeof listItemFields === 'string' && listItemFields.trim()) {
          try {
            parsedItemFields = JSON.parse(listItemFields)
          } catch (error) {
            logger.error('Failed to parse listItemFields JSON', {
              error: toError(error).message,
            })
          }
        }
        if (typeof parsedItemFields !== 'object' || parsedItemFields === null) {
          parsedItemFields = undefined
        }

        // itemId is the canonical param from listItemId
        const sanitizedItemId =
          itemId === undefined || itemId === null ? undefined : String(itemId).trim() || undefined

        const coerceBoolean = (value: any) => {
          if (typeof value === 'boolean') return value
          if (typeof value === 'string') return value.toLowerCase() === 'true'
          return undefined
        }

        if (operation === 'update_list' || operation === 'add_list_items') {
          logger.info('SharepointBlock list item param check', {
            siteId: effectiveSiteId || undefined,
            listId: listId,
            itemId: sanitizedItemId,
            hasItemFields: !!parsedItemFields && typeof parsedItemFields === 'object',
            itemFieldKeys:
              parsedItemFields && typeof parsedItemFields === 'object'
                ? Object.keys(parsedItemFields)
                : [],
          })
        }

        // Handle file upload files parameter using canonical param
        const normalizedFiles = normalizeFileInput(files)
        const baseParams: Record<string, any> = {
          oauthCredential,
          siteId: effectiveSiteId || undefined,
          ...others,
          ...(listId ? { listId } : {}),
          ...(driveId ? { driveId } : {}),
          ...(driveItemId ? { driveItemId: String(driveItemId).trim() } : {}),
          itemId: sanitizedItemId,
          listItemFields: parsedItemFields,
          includeColumns: coerceBoolean(includeColumns),
          includeItems: coerceBoolean(includeItems),
        }

        // Add files if provided
        if (normalizedFiles) {
          baseParams.files = normalizedFiles
        }

        if (columnDefinitions && operation === 'create_list') {
          baseParams.pageContent = columnDefinitions
        }

        return baseParams
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Microsoft account credential' },
    pageName: { type: 'string', description: 'Page name' },
    columnDefinitions: {
      type: 'string',
      description: 'Column definitions for list creation (JSON array)',
    },
    pageTitle: { type: 'string', description: 'Page title' },
    pageContent: { type: 'string', description: 'Page text content' },
    pageId: { type: 'string', description: 'Page ID' },
    siteId: { type: 'string', description: 'Site ID' },
    listDisplayName: { type: 'string', description: 'List display name' },
    listDescription: { type: 'string', description: 'List description' },
    listTemplate: { type: 'string', description: 'List template' },
    listId: { type: 'string', description: 'List ID' },
    includeColumns: { type: 'boolean', description: 'Include columns in response' },
    includeItems: { type: 'boolean', description: 'Include items in response' },
    itemId: { type: 'string', description: 'List item ID (canonical param)' },
    listItemFields: { type: 'string', description: 'List item fields (canonical param)' },
    driveId: {
      type: 'string',
      description: 'Document library (drive) ID',
    },
    driveItemId: { type: 'string', description: 'File (drive item) ID (canonical param)' },
    folderPath: { type: 'string', description: 'Folder path for file upload' },
    fileName: { type: 'string', description: 'File name override' },
    files: { type: 'array', description: 'Files to upload' },
    maxPages: { type: 'number', description: 'Maximum pages to return when reading all pages' },
    groupId: { type: 'string', description: 'Microsoft 365 group ID for group-owned sites' },
    nextPageUrl: {
      type: 'string',
      description: 'Full Microsoft Graph @odata.nextLink URL from a previous result',
    },
  },
  outputs: {
    sites: {
      type: 'json',
      description:
        'An array of SharePoint site objects, each containing details such as id, name, and more.',
    },
    site: {
      type: 'json',
      description: 'Single SharePoint site object (id, name, displayName, webUrl)',
    },
    page: {
      type: 'json',
      description: 'SharePoint page object (id, name, title, webUrl, pageLayout)',
    },
    pages: {
      type: 'json',
      description: 'Array of SharePoint pages with content ([{page, content}])',
    },
    content: {
      type: 'json',
      description: 'Content of the SharePoint page (content, canvasLayout)',
    },
    totalPages: {
      type: 'number',
      description: 'Total number of pages found when listing all pages',
    },
    nextPageUrl: {
      type: 'string',
      description: 'Full Microsoft Graph @odata.nextLink URL for the next page of results',
    },
    published: { type: 'boolean', description: 'Whether the page was published' },
    deleted: { type: 'boolean', description: 'Whether the item/page/file was deleted' },
    list: {
      type: 'json',
      description: 'SharePoint list object (id, displayName, name, webUrl, etc.)',
    },
    lists: {
      type: 'json',
      description: 'Array of SharePoint list objects when no specific list is requested',
    },
    item: {
      type: 'json',
      description: 'SharePoint list item with fields',
    },
    items: {
      type: 'json',
      description: 'Array of SharePoint list items with fields',
    },
    driveItem: {
      type: 'json',
      description: 'SharePoint drive item metadata (id, name, size, webUrl, file/folder facet)',
    },
    file: {
      type: 'json',
      description: 'Downloaded file stored in execution files',
    },
    uploadedFiles: {
      type: 'json',
      description: 'Array of uploaded file objects with id, name, webUrl, size',
    },
    fileCount: {
      type: 'number',
      description: 'Number of files uploaded',
    },
    skippedFiles: {
      type: 'json',
      description:
        'Files skipped during upload for exceeding the size limit (name, size, limit, reason)',
    },
    skippedCount: {
      type: 'number',
      description: 'Number of files skipped during upload',
    },
    errors: {
      type: 'json',
      description: 'Per-file upload errors ([{name, error, status}])',
    },
    itemId: { type: 'string', description: 'ID of the deleted list item or file' },
    pageId: { type: 'string', description: 'ID of the deleted or published page' },
    success: {
      type: 'boolean',
      description: 'Success status',
    },
    error: {
      type: 'string',
      description: 'Error message',
    },
  },
}

const SHAREPOINT_V2_TOOL_IDS = [
  'sharepoint_create_page',
  'sharepoint_read_page',
  'sharepoint_update_page',
  'sharepoint_publish_page',
  'sharepoint_delete_page',
  'sharepoint_list_sites',
  'sharepoint_create_list',
  'sharepoint_get_list',
  'sharepoint_update_list',
  'sharepoint_add_list_items',
  'sharepoint_get_list_item',
  'sharepoint_delete_list_item',
  'sharepoint_upload_file',
  'sharepoint_download_file',
  'sharepoint_get_drive_item',
  'sharepoint_delete_file',
  'sharepoint_list_drives',
  'sharepoint_list_folder',
  'sharepoint_search_files',
  'sharepoint_search',
  'sharepoint_get_drive_changes',
  'sharepoint_get_list_changes',
  'sharepoint_create_sharing_link',
  'sharepoint_grant_access',
  'sharepoint_list_permissions',
  'sharepoint_remove_permission',
  'sharepoint_check_out_file',
  'sharepoint_check_in_file',
  'sharepoint_list_versions',
  'sharepoint_restore_version',
  'sharepoint_copy_item',
  'sharepoint_move_item',
  'sharepoint_create_column',
] as const

/** Operations on one file or folder: a library plus an item ID. */
const SHAREPOINT_V2_DRIVE_ITEM_OPERATIONS = [
  'sharepoint_download_file',
  'sharepoint_delete_file',
  'sharepoint_get_drive_item',
  'sharepoint_create_sharing_link',
  'sharepoint_grant_access',
  'sharepoint_list_permissions',
  'sharepoint_remove_permission',
  'sharepoint_check_out_file',
  'sharepoint_check_in_file',
  'sharepoint_list_versions',
  'sharepoint_restore_version',
  'sharepoint_copy_item',
  'sharepoint_move_item',
] as const

/** Operations that require a library. */
const SHAREPOINT_V2_DRIVE_OPERATIONS = [
  ...SHAREPOINT_V2_DRIVE_ITEM_OPERATIONS,
  'sharepoint_list_folder',
  'sharepoint_search_files',
  'sharepoint_get_drive_changes',
] as const

/** Searching every site needs no site; every other operation shows the site picker. */
const SHAREPOINT_V2_SITE_OPERATIONS = SHAREPOINT_V2_TOOL_IDS.filter(
  (id) => id !== 'sharepoint_search'
)

const SHAREPOINT_V2_CHANGES_OPERATIONS = [
  'sharepoint_get_drive_changes',
  'sharepoint_get_list_changes',
] as const

const SHAREPOINT_V2_LIST_ITEM_OPERATIONS = [
  'sharepoint_update_list',
  'sharepoint_add_list_items',
] as const

const SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS = [
  'sharepoint_get_list_item',
  'sharepoint_delete_list_item',
] as const

const SHAREPOINT_V2_PAGE_MUTATION_OPERATIONS = [
  'sharepoint_update_page',
  'sharepoint_publish_page',
  'sharepoint_delete_page',
] as const

export const SharepointV2Block: BlockConfig = {
  ...SharepointBlock,
  sunset: undefined,
  type: 'sharepoint_v2',
  name: 'SharePoint',
  hideFromToolbar: false,
  canvasPresentation: {
    defaultTitle: 'SharePoint',
    sentences: {
      byOperation: {
        sharepoint_create_page: [
          { text: 'Create page', field: 'pageName', core: true },
          { text: 'in', field: SITE_FIELD, core: true },
        ],
        sharepoint_read_page: [
          { text: 'Read page', field: PAGE_REF_FIELD, core: true },
          { text: 'from', field: SITE_FIELD, core: true },
        ],
        sharepoint_update_page: [
          'Update a page',
          { text: 'with ID', field: 'pageId' },
          { text: 'in', field: SITE_FIELD, core: true },
          { text: ', setting title to', field: 'pageTitle' },
        ],
        sharepoint_publish_page: [
          'Publish a page',
          { text: 'with ID', field: 'pageId' },
          { text: 'in', field: SITE_FIELD, core: true },
        ],
        sharepoint_delete_page: [
          'Delete a page',
          { text: 'with ID', field: 'pageId' },
          { text: 'from', field: SITE_FIELD, core: true },
        ],
        sharepoint_list_sites: ['List sites', { text: ', in group', field: 'groupId' }],
        sharepoint_create_list: [
          { text: 'Create list', field: 'listDisplayName', core: true },
          { text: 'in', field: SITE_FIELD, core: true },
        ],
        sharepoint_get_list: [
          { text: 'Read metadata for list', field: V2_LIST_FIELD, core: true },
          { text: 'in', field: SITE_FIELD },
        ],
        sharepoint_update_list: [
          { text: 'Update item', field: 'itemId', core: true },
          { text: 'in list', field: V2_LIST_FIELD, core: true },
          { text: ', setting', field: 'listItemFields' },
        ],
        sharepoint_add_list_items: [
          { text: 'Add an item to list', field: V2_LIST_FIELD, core: true },
          { text: ', with', field: 'listItemFields' },
        ],
        sharepoint_get_list_item: [
          { text: 'Read item', field: 'itemId', core: true },
          { text: 'from list', field: V2_LIST_FIELD, core: true },
        ],
        sharepoint_delete_list_item: [
          { text: 'Delete item', field: 'itemId', core: true },
          { text: 'from list', field: V2_LIST_FIELD, core: true },
        ],
        sharepoint_upload_file: [
          { text: 'Upload', field: V2_FILES_FIELD, core: true },
          { text: 'to', field: SITE_FIELD, core: true },
          { text: ', under', field: 'folderPath' },
        ],
        sharepoint_download_file: [
          { text: 'Download file', field: 'driveItemId', core: true },
          { text: 'from library', field: V2_DRIVE_FIELD },
        ],
        sharepoint_get_drive_item: [
          { text: 'Read metadata for file', field: 'driveItemId', core: true },
          { text: 'in library', field: V2_DRIVE_FIELD },
        ],
        sharepoint_delete_file: [
          { text: 'Delete file', field: 'driveItemId', core: true },
          { text: 'from library', field: V2_DRIVE_FIELD },
        ],
        sharepoint_list_drives: ['List document libraries', { text: 'in', field: SITE_FIELD }],
        sharepoint_list_folder: [
          { text: 'List folder', field: 'folderId' },
          { text: 'in library', field: V2_DRIVE_FIELD, core: true },
        ],
        sharepoint_search_files: [
          { text: 'Search for', field: 'searchText', core: true },
          { text: 'in library', field: V2_DRIVE_FIELD, core: true },
        ],
        sharepoint_search: [{ text: 'Search SharePoint for', field: 'searchText', core: true }],
        sharepoint_get_drive_changes: [
          { text: 'Get changes in library', field: V2_DRIVE_FIELD, core: true },
        ],
        sharepoint_get_list_changes: [
          { text: 'Get changes in list', field: V2_LIST_FIELD, core: true },
        ],
        sharepoint_create_sharing_link: [
          { text: 'Create a sharing link for', field: 'driveItemId', core: true },
          { text: ', scope', field: 'linkScope' },
        ],
        sharepoint_grant_access: [
          { text: 'Share', field: 'driveItemId', core: true },
          { text: 'with', field: 'recipients', core: true },
        ],
        sharepoint_list_permissions: [
          { text: 'List permissions on', field: 'driveItemId', core: true },
        ],
        sharepoint_remove_permission: [
          { text: 'Remove permission', field: 'permissionId', core: true },
          { text: 'from', field: 'driveItemId', core: true },
        ],
        sharepoint_check_out_file: [{ text: 'Check out', field: 'driveItemId', core: true }],
        sharepoint_check_in_file: [
          { text: 'Check in', field: 'driveItemId', core: true },
          { text: ', with comment', field: 'comment' },
        ],
        sharepoint_list_versions: [{ text: 'List versions of', field: 'driveItemId', core: true }],
        sharepoint_restore_version: [
          { text: 'Restore version', field: 'versionId', core: true },
          { text: 'of', field: 'driveItemId', core: true },
        ],
        sharepoint_copy_item: [
          { text: 'Copy', field: 'driveItemId', core: true },
          { text: 'to folder', field: 'destinationFolderId', core: true },
        ],
        sharepoint_move_item: [
          { text: 'Move', field: 'driveItemId', core: true },
          { text: 'to folder', field: 'destinationFolderId' },
          { text: ', renaming to', field: 'newName' },
        ],
        sharepoint_create_column: [
          { text: 'Add a column to list', field: V2_LIST_FIELD, core: true },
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
        { label: 'Create Page', id: 'sharepoint_create_page' },
        { label: 'Read Page', id: 'sharepoint_read_page' },
        { label: 'Update Page', id: 'sharepoint_update_page' },
        { label: 'Publish Page', id: 'sharepoint_publish_page' },
        { label: 'Delete Page', id: 'sharepoint_delete_page' },
        { label: 'List Sites', id: 'sharepoint_list_sites' },
        { label: 'Create List', id: 'sharepoint_create_list' },
        { label: 'Read List', id: 'sharepoint_get_list' },
        { label: 'Update List Item', id: 'sharepoint_update_list' },
        { label: 'Add List Item', id: 'sharepoint_add_list_items' },
        { label: 'Get List Item', id: 'sharepoint_get_list_item' },
        { label: 'Delete List Item', id: 'sharepoint_delete_list_item' },
        { label: 'Upload File', id: 'sharepoint_upload_file' },
        { label: 'Download File', id: 'sharepoint_download_file' },
        { label: 'Get Drive Item', id: 'sharepoint_get_drive_item' },
        { label: 'Delete File', id: 'sharepoint_delete_file' },
        { label: 'List Document Libraries', id: 'sharepoint_list_drives' },
        { label: 'List Folder', id: 'sharepoint_list_folder' },
        { label: 'Search Library', id: 'sharepoint_search_files' },
        { label: 'Search SharePoint', id: 'sharepoint_search' },
        { label: 'Get Library Changes', id: 'sharepoint_get_drive_changes' },
        { label: 'Get List Changes', id: 'sharepoint_get_list_changes' },
        { label: 'Create Sharing Link', id: 'sharepoint_create_sharing_link' },
        { label: 'Grant Access', id: 'sharepoint_grant_access' },
        { label: 'List Permissions', id: 'sharepoint_list_permissions' },
        { label: 'Remove Permission', id: 'sharepoint_remove_permission' },
        { label: 'Check Out File', id: 'sharepoint_check_out_file' },
        { label: 'Check In File', id: 'sharepoint_check_in_file' },
        { label: 'List File Versions', id: 'sharepoint_list_versions' },
        { label: 'Restore File Version', id: 'sharepoint_restore_version' },
        { label: 'Copy File or Folder', id: 'sharepoint_copy_item' },
        { label: 'Move or Rename', id: 'sharepoint_move_item' },
        { label: 'Add List Column', id: 'sharepoint_create_column' },
      ],
      value: () => 'sharepoint_create_page',
    },
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'sharepoint',
      requiredScopes: getScopesForService('sharepoint'),
      placeholder: 'Select Microsoft account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Microsoft Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'siteSelector',
      title: 'Select Site',
      type: 'file-selector',
      canonicalParamId: 'siteId',
      serviceId: 'sharepoint',
      selectorKey: 'sharepoint.sites',
      requiredScopes: getScopesForService('sharepoint'),
      mimeType: 'application/vnd.microsoft.graph.site',
      placeholder: 'Select a site',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: SHAREPOINT_V2_SITE_OPERATIONS },
    },
    {
      id: 'manualSiteId',
      title: 'Site ID',
      type: 'short-input',
      canonicalParamId: 'siteId',
      placeholder: 'Enter site ID (leave empty for root site)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: SHAREPOINT_V2_SITE_OPERATIONS },
    },
    {
      id: 'pageName',
      title: 'Page Name',
      type: 'short-input',
      placeholder: 'Name of the page',
      condition: { field: 'operation', value: ['sharepoint_create_page', 'sharepoint_read_page'] },
      required: { field: 'operation', value: 'sharepoint_create_page' },
    },
    {
      id: 'pageId',
      title: 'Page ID',
      type: 'short-input',
      placeholder: 'Page ID (alternative to page name for Read Page)',
      condition: {
        field: 'operation',
        value: ['sharepoint_read_page', ...SHAREPOINT_V2_PAGE_MUTATION_OPERATIONS],
      },
      required: { field: 'operation', value: [...SHAREPOINT_V2_PAGE_MUTATION_OPERATIONS] },
      mode: 'advanced',
    },
    {
      id: 'pageTitle',
      title: 'Page Title',
      type: 'short-input',
      placeholder: 'Optional title (defaults to page name)',
      condition: {
        field: 'operation',
        value: ['sharepoint_create_page', 'sharepoint_update_page'],
      },
      mode: 'advanced',
    },
    {
      id: 'pageContent',
      title: 'Page Content',
      type: 'long-input',
      placeholder: 'Optional text content for the page',
      condition: {
        field: 'operation',
        value: ['sharepoint_create_page', 'sharepoint_update_page'],
      },
      mode: 'advanced',
    },
    {
      id: 'maxPages',
      title: 'Max Pages',
      type: 'short-input',
      placeholder: 'Default 10, maximum 50',
      condition: { field: 'operation', value: 'sharepoint_read_page' },
      mode: 'advanced',
    },
    {
      id: 'groupId',
      title: 'Group ID',
      type: 'short-input',
      placeholder: 'Optional Microsoft 365 group ID',
      condition: { field: 'operation', value: 'sharepoint_list_sites' },
      mode: 'advanced',
    },
    {
      id: 'searchQuery',
      title: 'Site Search',
      type: 'short-input',
      placeholder: 'Keywords to search sites (ignored when Group ID or a site is set)',
      condition: { field: 'operation', value: 'sharepoint_list_sites' },
      mode: 'advanced',
    },
    {
      id: 'listSelector',
      title: 'List',
      type: 'file-selector',
      canonicalParamId: 'listId',
      serviceId: 'sharepoint',
      selectorKey: 'sharepoint.lists',
      placeholder: 'Select a list',
      dependsOn: ['credential', 'siteSelector'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'sharepoint_get_list',
          ...SHAREPOINT_V2_LIST_ITEM_OPERATIONS,
          ...SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS,
          'sharepoint_get_list_changes',
          'sharepoint_create_column',
        ],
      },
      required: {
        field: 'operation',
        value: [
          ...SHAREPOINT_V2_LIST_ITEM_OPERATIONS,
          ...SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS,
          'sharepoint_get_list_changes',
          'sharepoint_create_column',
        ],
      },
    },
    {
      id: 'manualListId',
      title: 'List ID',
      type: 'short-input',
      canonicalParamId: 'listId',
      placeholder: 'Enter list ID (GUID). Required for list item operations.',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'sharepoint_get_list',
          ...SHAREPOINT_V2_LIST_ITEM_OPERATIONS,
          ...SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS,
          'sharepoint_get_list_changes',
          'sharepoint_create_column',
        ],
      },
      required: {
        field: 'operation',
        value: [
          ...SHAREPOINT_V2_LIST_ITEM_OPERATIONS,
          ...SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS,
          'sharepoint_get_list_changes',
          'sharepoint_create_column',
        ],
      },
    },
    {
      id: 'includeColumns',
      title: 'Include Columns',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'sharepoint_get_list' },
      mode: 'advanced',
    },
    {
      id: 'includeItems',
      title: 'Include Items',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => 'true',
      condition: { field: 'operation', value: 'sharepoint_get_list' },
      mode: 'advanced',
    },
    {
      id: 'filter',
      title: 'Item Filter',
      type: 'short-input',
      placeholder: "OData filter, e.g. fields/Status eq 'Active'",
      condition: {
        field: 'operation',
        value: 'sharepoint_get_list',
        and: { field: 'includeColumns', value: 'true', not: true },
      },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a Microsoft Graph OData $filter expression for SharePoint list items based on the user's description.

Reference list columns as fields/<InternalName>. Supported operators: eq, ne, lt, gt, le, ge, and startswith(). Quote string values with single quotes.

Examples:
- fields/Status eq 'Active'
- fields/Quantity lt 600
- startswith(fields/Title, 'Q3')

Return ONLY the filter expression - no explanations, no quotes around the whole expression, no extra text.`,
        placeholder: 'Describe which items to return...',
      },
    },
    {
      id: 'top',
      title: 'Items Per Page',
      type: 'short-input',
      placeholder: 'Maximum items per page (1-5000)',
      condition: {
        field: 'operation',
        value: 'sharepoint_get_list',
        and: { field: 'includeColumns', value: 'true', not: true },
      },
      mode: 'advanced',
    },
    {
      id: 'selectFields',
      title: 'Fields to Return',
      type: 'short-input',
      placeholder: 'Comma-separated column names, e.g. Title,Status,DueDate',
      condition: {
        field: 'operation',
        value: 'sharepoint_get_list',
        and: { field: 'includeColumns', value: 'true', not: true },
      },
      mode: 'advanced',
    },
    {
      id: 'itemSelectFields',
      title: 'Fields to Return',
      type: 'short-input',
      placeholder: 'Comma-separated column names, e.g. Title,Status,DueDate',
      condition: { field: 'operation', value: 'sharepoint_get_list_item' },
      mode: 'advanced',
    },
    {
      id: 'listDisplayName',
      title: 'List Display Name',
      type: 'short-input',
      placeholder: 'Name of the list',
      condition: { field: 'operation', value: 'sharepoint_create_list' },
      required: { field: 'operation', value: 'sharepoint_create_list' },
    },
    {
      id: 'listTemplate',
      title: 'List Template',
      type: 'short-input',
      placeholder: "Template (e.g., 'genericList')",
      condition: { field: 'operation', value: 'sharepoint_create_list' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a SharePoint list template name based on the user's description.

### AVAILABLE TEMPLATES
- genericList - Standard list for general data (default)
- documentLibrary - For storing and managing documents
- survey - For creating surveys and polls
- links - For storing hyperlinks
- announcements - For news and announcements
- contacts - For contact information (name, email, phone)
- events - For calendar events and scheduling
- tasks - For task tracking and project management
- discussionBoard - For team discussions and forums
- pictureLibrary - For storing images and photos
- issue - For issue/bug tracking

Return ONLY the template name - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe what kind of list you need...',
      },
    },
    {
      id: 'columnDefinitions',
      title: 'Column Definitions',
      type: 'long-input',
      placeholder: 'Optional: Define custom columns as JSON array',
      condition: { field: 'operation', value: 'sharepoint_create_list' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of SharePoint list column definitions based on the user's description.

Each column needs at minimum a "name" and column type properties, for example:
[{"name": "Status", "choice": {"choices": ["Active", "Completed"]}}, {"name": "DueDate", "dateTime": {"format": "dateOnly"}}]

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the columns you want to add...',
        generationType: 'json-object',
      },
    },
    {
      id: 'listDescription',
      title: 'List Description',
      type: 'long-input',
      placeholder: 'Optional description',
      condition: { field: 'operation', value: 'sharepoint_create_list' },
      mode: 'advanced',
    },
    {
      id: 'itemId',
      title: 'Item ID',
      type: 'short-input',
      placeholder: 'Enter item ID',
      condition: {
        field: 'operation',
        value: ['sharepoint_update_list', ...SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS],
      },
      required: {
        field: 'operation',
        value: ['sharepoint_update_list', ...SHAREPOINT_V2_LIST_ITEM_LOOKUP_OPERATIONS],
      },
    },
    {
      id: 'listItemFields',
      title: 'List Item Fields',
      type: 'long-input',
      placeholder:
        'Enter list item fields as JSON (e.g., {"Title": "My Item", "Status": "Active"})',
      condition: { field: 'operation', value: [...SHAREPOINT_V2_LIST_ITEM_OPERATIONS] },
      required: { field: 'operation', value: [...SHAREPOINT_V2_LIST_ITEM_OPERATIONS] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for SharePoint list item fields based on the user's description.

Use column internal names as keys and valid field values as values.

Return ONLY the JSON object - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the fields and values you want to set...',
        generationType: 'json-object',
      },
    },
    {
      id: 'driveSelector',
      title: 'Document Library',
      type: 'file-selector',
      canonicalParamId: 'driveId',
      serviceId: 'sharepoint',
      selectorKey: 'sharepoint.drives',
      placeholder: 'Select a document library',
      dependsOn: ['credential', 'siteSelector'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [...SHAREPOINT_V2_DRIVE_OPERATIONS, 'sharepoint_upload_file'],
      },
      required: { field: 'operation', value: [...SHAREPOINT_V2_DRIVE_OPERATIONS] },
    },
    {
      id: 'driveId',
      title: 'Document Library ID',
      type: 'short-input',
      canonicalParamId: 'driveId',
      placeholder: 'Enter document library (drive) ID',
      condition: {
        field: 'operation',
        value: [...SHAREPOINT_V2_DRIVE_OPERATIONS, 'sharepoint_upload_file'],
      },
      required: { field: 'operation', value: [...SHAREPOINT_V2_DRIVE_OPERATIONS] },
      mode: 'advanced',
    },
    {
      id: 'driveItemId',
      title: 'File or Folder ID',
      type: 'short-input',
      placeholder: 'Enter the file or folder (drive item) ID',
      condition: { field: 'operation', value: [...SHAREPOINT_V2_DRIVE_ITEM_OPERATIONS] },
      required: { field: 'operation', value: [...SHAREPOINT_V2_DRIVE_ITEM_OPERATIONS] },
    },
    {
      id: 'folderId',
      title: 'Folder ID',
      type: 'short-input',
      placeholder: 'Leave empty for the top of the library',
      condition: { field: 'operation', value: 'sharepoint_list_folder' },
    },
    {
      id: 'searchText',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Words to search for (e.g., quarterly report)',
      condition: {
        field: 'operation',
        value: ['sharepoint_search', 'sharepoint_search_files'],
      },
      required: {
        field: 'operation',
        value: ['sharepoint_search', 'sharepoint_search_files'],
      },
    },
    {
      id: 'entityTypes',
      title: 'Search For',
      type: 'dropdown',
      options: [
        { label: 'Files and folders', id: 'driveItem' },
        { label: 'List items', id: 'listItem' },
        { label: 'Lists', id: 'list' },
        { label: 'Sites', id: 'site' },
        { label: 'Document libraries', id: 'drive' },
      ],
      value: () => 'driveItem',
      condition: { field: 'operation', value: 'sharepoint_search' },
    },
    {
      id: 'from',
      title: 'Offset',
      type: 'short-input',
      placeholder: 'Index of the first result (default 0)',
      condition: { field: 'operation', value: 'sharepoint_search' },
      mode: 'advanced',
    },
    {
      id: 'size',
      title: 'Results',
      type: 'short-input',
      placeholder: 'Number of results, up to 500 (default 25)',
      condition: { field: 'operation', value: 'sharepoint_search' },
      mode: 'advanced',
    },
    {
      id: 'region',
      title: 'Region',
      type: 'short-input',
      placeholder: 'Required for app-only connections (e.g., NAM, EUR)',
      condition: { field: 'operation', value: 'sharepoint_search' },
      mode: 'advanced',
    },
    {
      id: 'deltaLink',
      title: 'Delta Link',
      type: 'short-input',
      placeholder: 'deltaLink or nextPageUrl from the previous run (empty to start)',
      condition: { field: 'operation', value: [...SHAREPOINT_V2_CHANGES_OPERATIONS] },
    },
    {
      id: 'startFromLatest',
      title: 'Start From Now',
      type: 'dropdown',
      options: [
        { label: 'No, return existing items first', id: 'false' },
        { label: 'Yes, only track new changes', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: [...SHAREPOINT_V2_CHANGES_OPERATIONS] },
      mode: 'advanced',
    },
    {
      id: 'linkType',
      title: 'Link Type',
      type: 'dropdown',
      options: [
        { label: 'View', id: 'view' },
        { label: 'Edit', id: 'edit' },
      ],
      value: () => 'view',
      condition: { field: 'operation', value: 'sharepoint_create_sharing_link' },
    },
    {
      id: 'linkScope',
      title: 'Who Can Use It',
      type: 'dropdown',
      options: [
        { label: 'Organization default', id: 'default' },
        { label: 'People in the organization', id: 'organization' },
        { label: 'Only people given access', id: 'users' },
        { label: 'Anyone with the link', id: 'anonymous' },
      ],
      value: () => 'default',
      condition: { field: 'operation', value: 'sharepoint_create_sharing_link' },
    },
    {
      id: 'expirationDateTime',
      title: 'Expires',
      type: 'short-input',
      placeholder: 'ISO 8601 date and time (e.g., 2026-12-31T23:59:59Z)',
      condition: { field: 'operation', value: 'sharepoint_create_sharing_link' },
      mode: 'advanced',
    },
    {
      id: 'recipients',
      title: 'Recipients',
      type: 'short-input',
      placeholder: 'Comma-separated email addresses',
      condition: { field: 'operation', value: 'sharepoint_grant_access' },
      required: { field: 'operation', value: 'sharepoint_grant_access' },
    },
    {
      id: 'roles',
      title: 'Access',
      type: 'dropdown',
      options: [
        { label: 'Read', id: 'read' },
        { label: 'Write', id: 'write' },
      ],
      value: () => 'read',
      condition: { field: 'operation', value: 'sharepoint_grant_access' },
    },
    {
      id: 'message',
      title: 'Invitation Message',
      type: 'long-input',
      placeholder: 'Optional message for the invitation email',
      condition: { field: 'operation', value: 'sharepoint_grant_access' },
      mode: 'advanced',
    },
    {
      id: 'sendInvitation',
      title: 'Send Invitation Email',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => 'true',
      condition: { field: 'operation', value: 'sharepoint_grant_access' },
      mode: 'advanced',
    },
    {
      id: 'requireSignIn',
      title: 'Require Sign-In',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => 'true',
      condition: { field: 'operation', value: 'sharepoint_grant_access' },
      mode: 'advanced',
    },
    {
      id: 'permissionId',
      title: 'Permission ID',
      type: 'short-input',
      placeholder: 'Permission ID from List Permissions',
      condition: { field: 'operation', value: 'sharepoint_remove_permission' },
      required: { field: 'operation', value: 'sharepoint_remove_permission' },
    },
    {
      id: 'comment',
      title: 'Check-In Comment',
      type: 'short-input',
      placeholder: 'Optional comment saved with the version',
      condition: { field: 'operation', value: 'sharepoint_check_in_file' },
    },
    {
      id: 'publish',
      title: 'Publish Major Version',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'sharepoint_check_in_file' },
      mode: 'advanced',
    },
    {
      id: 'versionId',
      title: 'Version ID',
      type: 'short-input',
      placeholder: 'Version ID from List File Versions (e.g., 2.0)',
      condition: { field: 'operation', value: 'sharepoint_restore_version' },
      required: { field: 'operation', value: 'sharepoint_restore_version' },
    },
    {
      id: 'destinationDriveId',
      title: 'Destination Library ID',
      type: 'short-input',
      placeholder: 'Leave empty to copy within the same library',
      condition: { field: 'operation', value: 'sharepoint_copy_item' },
      mode: 'advanced',
    },
    {
      id: 'destinationFolderId',
      title: 'Destination Folder ID',
      type: 'short-input',
      placeholder: 'ID of the folder to copy or move into',
      condition: {
        field: 'operation',
        value: ['sharepoint_copy_item', 'sharepoint_move_item'],
      },
      required: { field: 'operation', value: 'sharepoint_copy_item' },
    },
    {
      id: 'newName',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'Optional new name (e.g., final-report.docx)',
      condition: {
        field: 'operation',
        value: ['sharepoint_copy_item', 'sharepoint_move_item'],
      },
    },
    {
      id: 'conflictBehavior',
      title: 'If the Name Is Taken',
      type: 'dropdown',
      options: [
        { label: 'Fail', id: 'fail' },
        { label: 'Replace (files only)', id: 'replace' },
        { label: 'Rename', id: 'rename' },
      ],
      value: () => 'fail',
      condition: { field: 'operation', value: 'sharepoint_copy_item' },
      mode: 'advanced',
    },
    {
      id: 'columnDefinition',
      title: 'Column Definition',
      type: 'code',
      language: 'json',
      placeholder: '{"name": "Status", "text": {}}',
      condition: { field: 'operation', value: 'sharepoint_create_column' },
      required: { field: 'operation', value: 'sharepoint_create_column' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a Microsoft Graph SharePoint columnDefinition JSON object from the user's description.

It must include "name" and exactly one type facet, for example {"name": "Status", "choice": {"choices": ["Open", "Closed"]}}, {"name": "Amount", "number": {}}, {"name": "Due", "dateTime": {}} or {"name": "Notes", "text": {"allowMultipleLines": true}}.

Return ONLY the JSON object - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the column you want to add...',
        generationType: 'json-object',
      },
    },
    {
      id: 'folderPath',
      title: 'Folder Path',
      type: 'short-input',
      placeholder: 'Optional folder path (e.g., /Documents/Subfolder)',
      condition: { field: 'operation', value: 'sharepoint_upload_file' },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Optional: override uploaded/downloaded file name',
      condition: {
        field: 'operation',
        value: ['sharepoint_upload_file', 'sharepoint_download_file'],
      },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'uploadFiles',
      title: 'Files',
      type: 'file-upload',
      canonicalParamId: 'files',
      placeholder: 'Upload files to SharePoint',
      condition: { field: 'operation', value: 'sharepoint_upload_file' },
      mode: 'basic',
      multiple: true,
      required: true,
    },
    {
      id: 'fileRefs',
      title: 'Files',
      type: 'short-input',
      canonicalParamId: 'files',
      placeholder: 'Reference files from previous blocks',
      condition: { field: 'operation', value: 'sharepoint_upload_file' },
      mode: 'advanced',
      required: true,
    },
    {
      id: 'nextPageUrl',
      title: 'Next Page URL',
      type: 'short-input',
      placeholder: 'Paste the @odata.nextLink URL from a previous result',
      condition: {
        field: 'operation',
        value: [
          'sharepoint_read_page',
          'sharepoint_list_sites',
          'sharepoint_get_list',
          'sharepoint_list_drives',
          'sharepoint_list_folder',
          'sharepoint_search_files',
          'sharepoint_list_permissions',
          'sharepoint_list_versions',
        ],
      },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [...SHAREPOINT_V2_TOOL_IDS],
    config: {
      tool: (params) => params.operation || 'sharepoint_create_page',
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const {
          oauthCredential,
          siteId,
          listId,
          itemId,
          includeColumns,
          includeItems,
          columnDefinitions,
          listItemFields,
          files,
          maxPages,
          driveId,
          driveItemId,
          top,
          ...rest
        } = params

        const cleanString = (value: unknown) =>
          value === undefined || value === null ? undefined : String(value).trim() || undefined
        const coerceBoolean = (value: unknown) => {
          if (typeof value === 'boolean') return value
          if (typeof value === 'string') return value.toLowerCase() === 'true'
          return undefined
        }
        const parseJsonObject = (value: unknown) => {
          if (typeof value !== 'string') return value
          if (!value.trim()) return undefined
          try {
            return JSON.parse(value)
          } catch (error) {
            logger.error('Failed to parse SharePoint JSON input', {
              error: toError(error).message,
            })
            return undefined
          }
        }

        const normalizedFiles = normalizeFileInput(files)
        const result: Record<string, any> = {
          ...rest,
          oauthCredential,
          siteId: cleanString(siteId),
          listId: cleanString(listId),
          itemId: cleanString(itemId),
          driveId: cleanString(driveId),
          driveItemId: cleanString(driveItemId),
          includeColumns: coerceBoolean(includeColumns),
          includeItems: coerceBoolean(includeItems),
          listItemFields: parseJsonObject(listItemFields),
          maxPages: maxPages ? Number.parseInt(String(maxPages), 10) : undefined,
          top: cleanString(top) ? Number(cleanString(top)) : undefined,
        }

        // Canvas only: a model's own filter/top/selectFields reach the tool, which rejects the mix clearly.
        if (
          result.includeColumns === true &&
          operation === 'sharepoint_get_list' &&
          !isToolCall(context)
        ) {
          result.filter = undefined
          result.top = undefined
          result.selectFields = undefined
        }
        if (operation === 'sharepoint_get_list_item') {
          result.selectFields =
            cleanString(result.itemSelectFields) ??
            toolCallArg(context, cleanString(result.selectFields))
        }
        result.itemSelectFields = undefined
        if (result.linkScope === 'default') result.linkScope = undefined

        if (columnDefinitions && operation === 'sharepoint_create_list') {
          result.pageContent = columnDefinitions
        }
        if (normalizedFiles) {
          result.files = normalizedFiles
        }

        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Microsoft account credential' },
    siteId: { type: 'string', description: 'SharePoint site ID' },
    pageName: { type: 'string', description: 'Page name' },
    pageTitle: { type: 'string', description: 'Page title' },
    pageContent: { type: 'string', description: 'Page text content' },
    pageId: { type: 'string', description: 'Page ID' },
    maxPages: { type: 'number', description: 'Maximum pages to return' },
    nextPageUrl: { type: 'string', description: 'Microsoft Graph @odata.nextLink URL' },
    groupId: { type: 'string', description: 'Microsoft 365 group ID' },
    searchQuery: { type: 'string', description: 'Keywords to search sites by' },
    listId: { type: 'string', description: 'List ID' },
    filter: { type: 'string', description: 'OData $filter for list items' },
    top: { type: 'number', description: 'Maximum list items per page' },
    selectFields: { type: 'string', description: 'Comma-separated item field names to return' },
    itemSelectFields: {
      type: 'string',
      description: 'Comma-separated field names to return (get list item)',
    },
    includeColumns: { type: 'boolean', description: 'Include columns in response' },
    includeItems: { type: 'boolean', description: 'Include items in response' },
    listDisplayName: { type: 'string', description: 'List display name' },
    listDescription: { type: 'string', description: 'List description' },
    listTemplate: { type: 'string', description: 'List template' },
    columnDefinitions: {
      type: 'json',
      description: 'Column definitions for list creation (JSON array)',
    },
    itemId: { type: 'string', description: 'List item ID' },
    listItemFields: { type: 'json', description: 'List item fields' },
    driveId: { type: 'string', description: 'Document library (drive) ID' },
    driveItemId: { type: 'string', description: 'File (drive item) ID' },
    folderPath: { type: 'string', description: 'Folder path for file upload' },
    fileName: { type: 'string', description: 'File name override' },
    files: { type: 'json', description: 'Files to upload' },
    folderId: { type: 'string', description: 'Folder (drive item) ID to list' },
    searchText: { type: 'string', description: 'Search query text' },
    entityTypes: { type: 'string', description: 'Types to search (driveItem, listItem, ...)' },
    from: { type: 'number', description: 'Search result offset' },
    size: { type: 'number', description: 'Number of search results' },
    region: { type: 'string', description: 'Search region for app-only connections' },
    deltaLink: { type: 'string', description: 'deltaLink or nextPageUrl from a previous run' },
    startFromLatest: { type: 'boolean', description: 'Track only changes from now on' },
    linkType: { type: 'string', description: 'Sharing link type (view or edit)' },
    linkScope: { type: 'string', description: 'Sharing link scope' },
    expirationDateTime: { type: 'string', description: 'Sharing link expiration' },
    recipients: { type: 'string', description: 'Comma-separated recipient emails' },
    roles: { type: 'string', description: 'Access to grant (read or write)' },
    message: { type: 'string', description: 'Invitation message' },
    sendInvitation: { type: 'boolean', description: 'Whether to send an invitation email' },
    requireSignIn: { type: 'boolean', description: 'Whether recipients must sign in' },
    permissionId: { type: 'string', description: 'Permission ID' },
    comment: { type: 'string', description: 'Check-in comment' },
    publish: { type: 'boolean', description: 'Check in as a published version' },
    versionId: { type: 'string', description: 'File version ID' },
    destinationDriveId: { type: 'string', description: 'Destination library ID' },
    destinationFolderId: { type: 'string', description: 'Destination folder ID' },
    newName: { type: 'string', description: 'New name for a copied or moved item' },
    conflictBehavior: { type: 'string', description: 'Name conflict behavior for copies' },
    columnDefinition: { type: 'json', description: 'Microsoft Graph columnDefinition' },
  },
  outputs: {
    site: {
      type: 'json',
      description: 'SharePoint site object (id, name, displayName, webUrl, description)',
    },
    sites: {
      type: 'json',
      description: 'Array of SharePoint site objects (id, name, displayName, webUrl)',
    },
    page: {
      type: 'json',
      description:
        'SharePoint page object (id, name, title, webUrl, pageLayout, description, publishingState, createdBy, lastModifiedBy)',
    },
    pages: {
      type: 'json',
      description: 'Array of SharePoint pages with page metadata and extracted content',
    },
    content: {
      type: 'json',
      description: 'SharePoint page content (content, canvasLayout)',
    },
    totalPages: { type: 'number', description: 'Number of pages returned' },
    published: { type: 'boolean', description: 'Whether the page was published' },
    list: {
      type: 'json',
      description: 'SharePoint list object (id, displayName, name, webUrl, columns, items)',
    },
    lists: {
      type: 'json',
      description: 'Array of SharePoint lists (id, displayName, name, webUrl, list)',
    },
    item: {
      type: 'json',
      description:
        'SharePoint list item (id, fields, webUrl, createdDateTime, lastModifiedDateTime, createdBy, lastModifiedBy)',
    },
    items: {
      type: 'json',
      description:
        'Array of SharePoint list items, files or folders, or changed items (for Get Changes)',
    },
    drives: {
      type: 'json',
      description: 'Array of document libraries (id, name, description, driveType, webUrl)',
    },
    hits: {
      type: 'json',
      description: 'Array of search results (hitId, rank, summary, resource)',
    },
    total: { type: 'number', description: 'Estimated total number of search matches' },
    moreResultsAvailable: {
      type: 'boolean',
      description: 'Whether more search results exist past this page',
    },
    deltaLink: {
      type: 'string',
      description: 'Save and pass to the next Get Changes run to read only newer changes',
    },
    permission: {
      type: 'json',
      description: 'Sharing permission (id, roles, link.webUrl, grantedToV2, expirationDateTime)',
    },
    permissions: {
      type: 'json',
      description: 'Array of permissions (id, roles, link, grantedToV2, inheritedFrom)',
    },
    permissionId: { type: 'string', description: 'ID of the removed permission' },
    checkedOut: { type: 'boolean', description: 'Whether the file is checked out' },
    versions: {
      type: 'json',
      description: 'Array of file versions (id, lastModifiedDateTime, size, lastModifiedBy)',
    },
    restored: { type: 'boolean', description: 'Whether the version was restored' },
    versionId: { type: 'string', description: 'ID of the restored version' },
    sourceItemId: { type: 'string', description: 'ID of the item being copied' },
    monitorUrl: { type: 'string', description: 'URL reporting the progress of a copy' },
    column: {
      type: 'json',
      description: 'Created list column (id, name, displayName, type facet)',
    },
    deleted: { type: 'boolean', description: 'Whether the item/page/file was deleted' },
    driveItem: {
      type: 'json',
      description:
        'SharePoint drive item metadata (id, name, size, webUrl, file/folder facet, parentReference, createdBy, lastModifiedBy)',
    },
    file: {
      type: 'json',
      description: 'Downloaded file stored in execution files',
    },
    uploadedFiles: {
      type: 'json',
      description: 'Array of uploaded file objects with id, name, webUrl, size',
    },
    fileCount: { type: 'number', description: 'Number of files uploaded' },
    skippedFiles: {
      type: 'json',
      description: 'Array of skipped upload files (name, size, limit, reason)',
    },
    skippedCount: { type: 'number', description: 'Number of files skipped' },
    errors: {
      type: 'json',
      description: 'Array of per-file upload errors (name, error, status)',
    },
    itemId: { type: 'string', description: 'ID of the deleted list item or file' },
    pageId: { type: 'string', description: 'ID of the deleted or published page' },
    nextPageUrl: {
      type: 'string',
      description: 'Microsoft Graph @odata.nextLink URL for the next page of results',
    },
    success: { type: 'boolean', description: 'Success status' },
    error: { type: 'string', description: 'Error message' },
  },
}

export const SharepointBlockMeta = {
  tags: ['microsoft-365', 'content-management', 'document-processing'],
  url: 'https://www.microsoft.com/microsoft-365/sharepoint/collaboration',
  templates: [
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint policy publisher',
      prompt:
        'Build a workflow that turns a Google Docs policy update into a published SharePoint page, posts the change diff to the policies team in Microsoft Teams, and writes the version history.',
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'sync'],
      alsoIntegrations: ['google_docs', 'microsoft_teams'],
    },
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint stale-page sweeper',
      prompt:
        'Create a scheduled workflow that lists SharePoint pages not updated in 180 days, opens an owner-review thread in Teams, and archives pages once the owner approves.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'team'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint knowledge agent',
      prompt:
        'Build an agent that indexes SharePoint sites into a knowledge base, answers internal questions with cited links, and deploys as a Teams chat endpoint.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'support',
      tags: ['enterprise', 'research'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint external-share audit',
      prompt:
        'Create a scheduled workflow that audits SharePoint external sharing, flags items above the sensitivity threshold, and posts a security report to Teams compliance channel.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint onboarding hub',
      prompt:
        'Build a workflow triggered by a new hire in Workday that creates a personalized SharePoint onboarding hub with role-relevant docs and shares it with the hire and their manager.',
      modules: ['files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
      alsoIntegrations: ['workday'],
    },
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint search-relevance auditor',
      prompt:
        'Create a scheduled workflow that runs benchmark queries against SharePoint search weekly, scores the top result relevance, and writes a quality report to Teams.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'analysis'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftSharepointIcon,
      title: 'SharePoint to Confluence migrator',
      prompt:
        'Build a workflow that imports SharePoint pages into Confluence under matching spaces, preserves attachments, and writes a mapping table so links can be redirected.',
      modules: ['files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'sync'],
      alsoIntegrations: ['confluence'],
    },
  ],
  skills: [
    {
      name: 'publish-site-page',
      description: 'Create a new SharePoint page on a site with a title and content body.',
      content:
        '# Publish Site Page\n\nCreate a new page on a SharePoint site, for example an announcement or knowledge article.\n\n## Steps\n1. Run List Sites to find the target site and note its identifier.\n2. Run Create Page on that site with a clear title and the page content body.\n3. Optionally run Read Page afterward to confirm the page was created as intended.\n\n## Output\nReturn the created page title and its URL or identifier so the page can be shared.',
    },
    {
      name: 'append-list-items',
      description:
        'Add rows to a SharePoint list, creating the list first if it does not yet exist.',
      content:
        '# Append List Items\n\nWrite structured rows into a SharePoint list.\n\n## Steps\n1. Run List Sites to locate the site, then Read List to confirm the target list and its column schema.\n2. If the list does not exist, run Create List with the needed columns.\n3. Run Add List Items with the field values mapped to the list columns.\n\n## Output\nReturn the list name and the number of items added, and confirm the field values matched the list schema.',
    },
    {
      name: 'read-list-data',
      description: 'Read items from a SharePoint list and summarize the rows for downstream use.',
      content:
        '# Read List Data\n\nPull the contents of a SharePoint list into the workflow.\n\n## Steps\n1. Run List Sites to find the site, then Read List against the target list.\n2. Inspect the returned items and their column values.\n3. Filter or summarize the rows as needed for the task.\n\n## Output\nReturn the list items with their relevant column values and a count of rows read.',
    },
    {
      name: 'upload-file-to-site',
      description: 'Upload a file to a SharePoint site document library from a previous block.',
      content:
        '# Upload File to Site\n\nStore a file in a SharePoint document library.\n\n## Steps\n1. Run List Sites to identify the destination site.\n2. Provide the file from a previous block and run Upload File to the target site library.\n3. Confirm the upload completed.\n\n## Output\nReturn the uploaded file name and its location on the SharePoint site.',
    },
  ],
} as const satisfies BlockMeta
