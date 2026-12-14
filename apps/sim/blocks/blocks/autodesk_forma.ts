import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  failToolCallOnError,
  mapperOperation,
  normalizeFileInput,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'
import { AUTODESK_REGION_DROPDOWN_OPTIONS } from '@/tools/autodesk/shared'
import { getTrigger } from '@/triggers'

/** Data Management (file) operations, run by the `autodesk_docs_*` tools. */
const DOCS_OPERATIONS = [
  'list_hubs',
  'get_hub',
  'list_projects',
  'get_project',
  'list_top_folders',
  'get_folder',
  'get_folder_parent',
  'list_folder_contents',
  'search_folder',
  'get_item',
  'get_item_parent',
  'list_item_versions',
  'get_item_tip',
  'get_version',
  'create_folder',
  'update_folder',
  'upload_file',
  'download_file',
  'copy_file',
  'copy_version',
  'rename_item',
]

const HUB_OPERATIONS = ['get_hub', 'list_projects', 'get_project', 'list_top_folders']
const DOCS_PROJECT_OPERATIONS = [
  'get_project',
  'list_top_folders',
  'get_folder',
  'list_folder_contents',
  'search_folder',
  'get_item',
  'list_item_versions',
  'get_item_tip',
  'get_version',
  'create_folder',
  'update_folder',
  'upload_file',
  'download_file',
  'copy_file',
  'copy_version',
  'rename_item',
  'get_item_parent',
  'get_folder_parent',
]
const FOLDER_OPERATIONS = [
  'get_folder',
  'list_folder_contents',
  'search_folder',
  'create_folder',
  'upload_file',
  'copy_file',
]
const REQUIRED_FOLDER_OPERATIONS = [
  'get_folder',
  'list_folder_contents',
  'search_folder',
  'create_folder',
  'copy_file',
]
/** Operations on any folder, picked by ID: the folder picker lists only visible top folders. */
const TARGET_FOLDER_OPERATIONS = ['update_folder', 'get_folder_parent']
const ITEM_OPERATIONS = [
  'get_item',
  'get_item_parent',
  'list_item_versions',
  'get_item_tip',
  'rename_item',
  'upload_file',
  'download_file',
  'copy_version',
]
const REQUIRED_ITEM_OPERATIONS = [
  'get_item',
  'get_item_parent',
  'list_item_versions',
  'get_item_tip',
  'rename_item',
  'copy_version',
]
const PAGED_OPERATIONS = ['list_projects', 'list_folder_contents', 'list_item_versions']
const FILTER_OPERATIONS = [
  'list_hubs',
  'list_projects',
  'list_folder_contents',
  'search_folder',
  'list_item_versions',
]

const ISSUE_OPERATIONS = [
  'list_issues',
  'get_issue',
  'create_issue',
  'update_issue',
  'list_issue_types',
  'list_issue_attribute_definitions',
  'list_issue_root_causes',
  'list_issue_comments',
  'add_issue_comment',
  'get_my_issue_permissions',
  'list_issue_attribute_mappings',
]

const RFI_OPERATIONS = [
  'search_rfis',
  'get_rfi',
  'create_rfi',
  'update_rfi',
  'list_rfi_types',
  'get_my_rfi_permissions',
]

const SUBMITTAL_OPERATIONS = [
  'list_submittal_items',
  'get_submittal_item',
  'list_submittal_packages',
  'list_submittal_specs',
]

const SHEET_OPERATIONS = ['list_sheets', 'list_version_sets', 'export_sheets', 'get_sheet_export']

const ACCOUNT_OPERATIONS = ['list_account_projects', 'list_companies']

/** Forma operations scoped to one project: every one except the account-wide Admin lists. */
const FORMA_PROJECT_OPERATIONS = [
  ...ISSUE_OPERATIONS,
  ...RFI_OPERATIONS,
  ...SUBMITTAL_OPERATIONS,
  ...SHEET_OPERATIONS,
  'list_project_users',
]

/** Operations whose API reads a region header (Issues and Account Admin). */
const REGION_OPERATIONS = [...ISSUE_OPERATIONS, ...ACCOUNT_OPERATIONS, 'list_project_users']

const LIST_OPERATIONS = [
  'list_issues',
  'list_issue_types',
  'list_issue_attribute_definitions',
  'list_issue_root_causes',
  'list_issue_comments',
  'list_issue_attribute_mappings',
  'search_rfis',
  'list_rfi_types',
  'list_submittal_items',
  'list_submittal_packages',
  'list_submittal_specs',
  'list_sheets',
  'list_version_sets',
  'list_account_projects',
  'list_project_users',
  'list_companies',
]

const ISSUE_WRITE_OPERATIONS = ['create_issue', 'update_issue']
const RFI_WRITE_OPERATIONS = ['create_rfi', 'update_rfi']

const TRI_STATE_OPTIONS = [
  { label: 'Not set', id: '' },
  { label: 'Yes', id: 'true' },
  { label: 'No', id: 'false' },
]

const IMPACT_OPTIONS = [
  { label: 'Not set', id: '' },
  { label: 'Yes', id: 'Yes' },
  { label: 'No', id: 'No' },
  { label: 'Unknown', id: 'Unknown' },
]

const DATE_WAND = {
  enabled: true,
  prompt:
    'Generate a date in YYYY-MM-DD format for the date described. Return ONLY the date string.',
  generationType: 'timestamp',
} as const

const DATE_RANGE_WAND = {
  enabled: true,
  prompt:
    'Generate a date filter for the period described: a single date (YYYY-MM-DD), a range written as start..end, an open range start.. or ..end, with dates or ISO 8601 timestamps (e.g., 2026-01-01T00:00:00.000Z..2026-01-31T23:59:59.999Z). Return ONLY the filter string.',
  generationType: 'timestamp',
} as const

/** RFI date filters take timestamp ranges only (`YYYY-MM-DDThh:mm:ss.sz..YYYY-MM-DDThh:mm:ss.sz`). */
const TIMESTAMP_RANGE_WAND = {
  enabled: true,
  prompt:
    'Generate an RFI date filter for the period described as an ISO 8601 UTC timestamp range start..end (e.g., 2026-01-01T00:00:00.000Z..2026-01-31T23:59:59.999Z). Return ONLY the filter string.',
  generationType: 'timestamp',
} as const

const RFI_RANGE_PLACEHOLDER = 'e.g., 2026-01-01T00:00:00.000Z..2026-01-31T23:59:59.999Z'

const TIMESTAMP_WAND = {
  enabled: true,
  prompt:
    'Generate an ISO 8601 UTC timestamp (YYYY-MM-DDThh:mm:ss.sssZ) for the date and time described. Return ONLY the timestamp string.',
  generationType: 'timestamp',
} as const

/** Issue, RFI, submittal, sheet, and admin operations, run by the `autodesk_forma_*` tools. */
const FORMA_OPERATIONS = [
  ...ISSUE_OPERATIONS,
  ...RFI_OPERATIONS,
  ...SUBMITTAL_OPERATIONS,
  ...SHEET_OPERATIONS,
  ...ACCOUNT_OPERATIONS,
  'list_project_users',
]

const DOCS_OPERATION_SET = new Set(DOCS_OPERATIONS)
const FORMA_OPERATION_SET = new Set(FORMA_OPERATIONS)

const DEFAULT_OPERATION = 'list_folder_contents'

/** The hub field shows for every operation but List Hubs: file operations and the project picker read it. */
const HUB_FIELD_OPERATIONS = [
  ...DOCS_OPERATIONS.filter((operation) => operation !== 'list_hubs'),
  ...FORMA_OPERATIONS,
]
const REQUIRED_HUB_OPERATIONS = [...HUB_OPERATIONS, ...ACCOUNT_OPERATIONS]
const PROJECT_FIELD_OPERATIONS = [...DOCS_PROJECT_OPERATIONS, ...FORMA_PROJECT_OPERATIONS]

const HUB_FIELD = ['hubSelector', 'manualHubId']
const PROJECT_FIELD = ['projectSelector', 'manualProjectId']
const FOLDER_FIELD = ['folderId', 'manualFolderId']

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return Number(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return undefined
}

/** The due-date field the active operation shows, collapsed onto the tools' shared `dueDate` param. */
function dueDateField(params: Record<string, unknown>, operation: string): unknown {
  if (RFI_WRITE_OPERATIONS.includes(operation)) return params.rfiDueDate
  if (operation === 'search_rfis') return params.rfiDueDateFilter
  return params.dueDateFilter
}

/** The status field the active operation shows, collapsed onto the tools' shared `status` param. */
function statusField(params: Record<string, unknown>, operation: string): unknown {
  switch (operation) {
    case 'create_issue':
      return params.issueStatus
    case 'update_issue':
      return params.issueStatusUpdate
    case 'list_issues':
      return params.issueStatusFilter
    case 'create_rfi':
    case 'update_rfi':
      return params.rfiStatus
    case 'search_rfis':
      return params.rfiStatusFilter
    case 'list_account_projects':
      return params.projectStatusFilter
    default:
      return undefined
  }
}

function mapDocsParams(
  params: Record<string, unknown>,
  context: BlockToolParamsContext | undefined,
  operation: string
): Record<string, unknown> {
  const { file, folderId, targetFolderId, moveToFolderId, folderHidden, ...rest } = params
  const result: Record<string, unknown> = {
    ...rest,
    pageNumber: optionalNumber(params.pageNumber),
    pageLimit: optionalNumber(params.pageLimit),
    includeHidden: optionalBoolean(params.includeHidden),
    excludeDeleted: optionalBoolean(params.excludeDeleted),
    projectFilesOnly: optionalBoolean(params.projectFilesOnly),
    includePathInProject: optionalBoolean(params.includePathInProject),
  }
  if (operation === 'create_folder') {
    result.parentFolderId = blockFieldOrToolArg(context, folderId, params.parentFolderId)
  } else if (operation === 'update_folder' || operation === 'get_folder_parent') {
    result.folderId = blockFieldOrToolArg(context, optionalString(targetFolderId), folderId)
  } else {
    result.folderId = folderId
  }
  if (operation === 'update_folder') {
    result.parentFolderId = blockFieldOrToolArg(
      context,
      optionalString(moveToFolderId),
      params.parentFolderId
    )
    result.hidden = blockFieldOrToolArg(context, folderHidden, params.hidden)
  }
  if (operation === 'upload_file') {
    result.file = normalizeFileInput(file, { single: true })
  }
  return result
}

function mapFormaParams(
  params: Record<string, unknown>,
  context: BlockToolParamsContext | undefined,
  operation: string
): Record<string, unknown> {
  return failToolCallOnError(context, () => {
    const assignedTo = params.assignedTo
    const hasAssignee = typeof assignedTo === 'string' && assignedTo.trim() !== ''
    return {
      status: blockFieldOrToolArg(context, statusField(params, operation), params.status),
      dueDate: ISSUE_WRITE_OPERATIONS.includes(operation)
        ? params.dueDate
        : blockFieldOrToolArg(context, dueDateField(params, operation), params.dueDate),
      createdAt:
        operation === 'search_rfis'
          ? blockFieldOrToolArg(context, params.rfiCreatedAtFilter, params.createdAt)
          : params.createdAt,
      updatedAt:
        operation === 'search_rfis'
          ? blockFieldOrToolArg(context, params.rfiUpdatedAtFilter, params.updatedAt)
          : params.updatedAt,
      startDate:
        operation === 'list_issues'
          ? blockFieldOrToolArg(context, params.startDateFilter, params.startDate)
          : params.startDate,
      filter: blockFieldOrToolArg(context, params.rfiFilter, params.filter),
      assignedToType: hasAssignee ? params.assignedToType : undefined,
      limit: parseOptionalNumberInput(params.limit, 'Limit'),
      offset: parseOptionalNumberInput(params.offset, 'Offset'),
      published: parseOptionalBooleanInput(params.published),
      isActive: parseOptionalBooleanInput(params.isActive),
      currentOnly: parseOptionalBooleanInput(params.currentOnly),
      includeStandardMarkups: parseOptionalBooleanInput(params.includeStandardMarkups),
      includeIssueMarkups: parseOptionalBooleanInput(params.includeIssueMarkups),
      includePhotoMarkups: parseOptionalBooleanInput(params.includePhotoMarkups),
      waitForCompletion: parseOptionalBooleanInput(params.waitForCompletion),
      unassign: parseOptionalBooleanInput(params.unassign),
    }
  })
}

export const AutodeskFormaBlock: BlockConfig = {
  type: 'autodesk_forma',
  name: 'Autodesk Forma',
  description:
    'Work with files, issues, RFIs, submittals, and sheets in Autodesk Forma (ACC) and BIM 360',
  longDescription:
    'Connect Autodesk Forma (Autodesk Construction Cloud), BIM 360, Fusion Team, and other Autodesk hubs. Files, through the Data Management API: list and filter hubs (with their data center region), projects, and top folders; read folders, files, versions, and the folder holding a file or folder; list folder contents and search a folder tree by file type, name, or any attribute; create, rename, move, delete, and restore folders; upload a file as a new file or a new version; copy a file to another folder, or a version onto another file, in ACC and BIM 360; download any version as a file; and rename files outside ACC and BIM 360. Issues: list, read, create, and update issues and their comments, and look up issue types, custom attributes and their mappings, root causes, and your issue permissions. RFIs: search, create, and update RFIs, and look up RFI types and your RFI permissions. Submittals: read submittal items, packages, and spec sections. Sheets: list sheets and version sets, and export sheets to PDF. Admin: list account projects, project members, and companies. Works with a user (3-legged) connection or an app-only credential; ACC and BIM 360 accounts must first add the app under Custom Integrations. Issues, RFIs, and submittals act as a signed-in user and need a user connection; files, sheets, and account lists also work with an app-only credential. App-only credentials reach ACC and BIM 360 hubs only: Fusion Team, BIM 360 Team, and A360 data needs a user connection.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_forma',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  authMode: AuthMode.OAuth,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Forma',
    sentences: {
      byOperation: {
        list_hubs: ['List hubs'],
        get_hub: [{ text: 'Read hub', field: HUB_FIELD, core: true }],
        list_projects: [{ text: 'List projects in', field: HUB_FIELD, core: true }],
        get_project: [{ text: 'Read project', field: PROJECT_FIELD, core: true }],
        list_top_folders: [{ text: 'List top folders of', field: PROJECT_FIELD, core: true }],
        get_folder: [{ text: 'Read folder', field: FOLDER_FIELD, core: true }],
        list_folder_contents: [
          { text: 'List contents of', field: FOLDER_FIELD, core: true },
          { text: ', only', field: 'contentType' },
        ],
        search_folder: [
          { text: 'Search', field: FOLDER_FIELD, core: true },
          { text: 'for', field: 'fileType' },
          { text: 'files named like', field: 'nameContains' },
        ],
        get_item: [{ text: 'Read file', field: 'itemId', core: true }],
        list_item_versions: [{ text: 'List versions of', field: 'itemId', core: true }],
        get_item_tip: [{ text: 'Read latest version of', field: 'itemId', core: true }],
        get_version: [{ text: 'Read version', field: 'versionId', core: true }],
        create_folder: [
          { text: 'Create folder', field: 'folderName', core: true },
          { text: 'in', field: FOLDER_FIELD, core: true },
        ],
        update_folder: [
          { text: 'Update folder', field: 'targetFolderId', core: true },
          { text: 'renamed to', field: 'folderName' },
          { text: 'moved to', field: 'moveToFolderId' },
          { text: 'and', field: 'folderHidden' },
        ],
        get_item_parent: [{ text: 'Read parent folder of', field: 'itemId', core: true }],
        get_folder_parent: [{ text: 'Read parent folder of', field: 'targetFolderId', core: true }],
        copy_file: [
          { text: 'Copy version', field: 'versionId', core: true },
          { text: 'to', field: FOLDER_FIELD, core: true },
          { text: 'as', field: 'fileName' },
        ],
        copy_version: [
          { text: 'Copy version', field: 'versionId', core: true },
          { text: 'onto file', field: 'itemId', core: true },
          { text: 'as', field: 'fileName' },
        ],
        upload_file: [
          { text: 'Upload', field: ['uploadFile', 'fileRef'], core: true },
          { text: 'to', field: FOLDER_FIELD },
          { text: 'as a new version of', field: 'itemId' },
        ],
        download_file: [
          'Download file',
          { text: 'version', field: 'versionId' },
          { text: 'latest version of', field: 'itemId' },
        ],
        rename_item: [
          { text: 'Rename file', field: 'itemId', core: true },
          { text: 'to', field: 'displayName', core: true },
        ],
        list_issues: ['List issues', { text: 'in', field: PROJECT_FIELD, core: true }],
        get_issue: [
          { text: 'Read issue', field: 'issueId', core: true },
          { text: 'in', field: PROJECT_FIELD },
        ],
        create_issue: [
          { text: 'Create issue', field: 'title', core: true },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        update_issue: [
          { text: 'Update issue', field: 'issueId', core: true },
          { text: 'to', field: 'issueStatusUpdate' },
        ],
        list_issue_types: ['List issue types', { text: 'in', field: PROJECT_FIELD, core: true }],
        list_issue_attribute_definitions: [
          'List issue custom attributes',
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_issue_root_causes: [
          'List issue root causes',
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_issue_comments: [{ text: 'List comments on issue', field: 'issueId', core: true }],
        get_my_issue_permissions: [
          'Check my issue permissions',
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_issue_attribute_mappings: [
          'List issue custom attribute mappings',
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        add_issue_comment: [
          { text: 'Comment', field: 'commentText', core: true },
          { text: 'on issue', field: 'issueId', core: true },
        ],
        search_rfis: [
          'Search RFIs',
          { text: 'matching', field: 'search' },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        get_rfi: [{ text: 'Read RFI', field: 'rfiId', core: true }],
        create_rfi: [
          { text: 'Create RFI', field: 'title', core: true },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        update_rfi: [
          { text: 'Update RFI', field: 'rfiId', core: true },
          { text: 'to', field: 'rfiStatus' },
        ],
        list_rfi_types: ['List RFI types', { text: 'in', field: PROJECT_FIELD, core: true }],
        get_my_rfi_permissions: [
          'Check my RFI permissions',
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_submittal_packages: [
          'List submittal packages',
          { text: 'matching', field: 'search' },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_submittal_specs: [
          'List submittal spec sections',
          { text: 'matching', field: 'search' },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_submittal_items: [
          'List submittal items',
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        get_submittal_item: [{ text: 'Read submittal item', field: 'itemId', core: true }],
        list_sheets: [
          'List sheets',
          { text: 'matching', field: 'searchText' },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        list_version_sets: ['List version sets', { text: 'in', field: PROJECT_FIELD, core: true }],
        export_sheets: [
          { text: 'Export sheets', field: 'sheetIds', core: true },
          { text: 'to PDF', field: 'outputFileName' },
        ],
        get_sheet_export: [{ text: 'Check sheet export', field: 'exportId', core: true }],
        list_account_projects: ['List projects', { text: 'in', field: HUB_FIELD, core: true }],
        list_project_users: ['List members', { text: 'of', field: PROJECT_FIELD, core: true }],
        list_companies: ['List companies', { text: 'in', field: HUB_FIELD, core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Hubs', id: 'list_hubs' },
        { label: 'Get Hub', id: 'get_hub' },
        { label: 'List Projects', id: 'list_projects' },
        { label: 'Get Project', id: 'get_project' },
        { label: 'List Top Folders', id: 'list_top_folders' },
        { label: 'Get Folder', id: 'get_folder' },
        { label: 'Get Folder Parent', id: 'get_folder_parent' },
        { label: 'List Folder Contents', id: 'list_folder_contents' },
        { label: 'Search Folder', id: 'search_folder' },
        { label: 'Get Item', id: 'get_item' },
        { label: 'Get Item Parent Folder', id: 'get_item_parent' },
        { label: 'List Item Versions', id: 'list_item_versions' },
        { label: 'Get Latest Version', id: 'get_item_tip' },
        { label: 'Get Version', id: 'get_version' },
        { label: 'Create Folder', id: 'create_folder' },
        { label: 'Update Folder', id: 'update_folder' },
        { label: 'Upload File', id: 'upload_file' },
        { label: 'Download File', id: 'download_file' },
        { label: 'Copy File', id: 'copy_file' },
        { label: 'Copy Version Onto File', id: 'copy_version' },
        { label: 'Rename Item', id: 'rename_item' },
        { label: 'List Issues', id: 'list_issues' },
        { label: 'Get Issue', id: 'get_issue' },
        { label: 'Create Issue', id: 'create_issue' },
        { label: 'Update Issue', id: 'update_issue' },
        { label: 'List Issue Types', id: 'list_issue_types' },
        { label: 'List Issue Custom Attributes', id: 'list_issue_attribute_definitions' },
        { label: 'List Issue Root Causes', id: 'list_issue_root_causes' },
        { label: 'List Issue Comments', id: 'list_issue_comments' },
        { label: 'Add Issue Comment', id: 'add_issue_comment' },
        { label: 'Get My Issue Permissions', id: 'get_my_issue_permissions' },
        { label: 'List Issue Custom Attribute Mappings', id: 'list_issue_attribute_mappings' },
        { label: 'Search RFIs', id: 'search_rfis' },
        { label: 'Get RFI', id: 'get_rfi' },
        { label: 'Create RFI', id: 'create_rfi' },
        { label: 'Update RFI', id: 'update_rfi' },
        { label: 'List RFI Types', id: 'list_rfi_types' },
        { label: 'Get My RFI Permissions', id: 'get_my_rfi_permissions' },
        { label: 'List Submittal Items', id: 'list_submittal_items' },
        { label: 'Get Submittal Item', id: 'get_submittal_item' },
        { label: 'List Submittal Packages', id: 'list_submittal_packages' },
        { label: 'List Submittal Spec Sections', id: 'list_submittal_specs' },
        { label: 'List Sheets', id: 'list_sheets' },
        { label: 'List Version Sets', id: 'list_version_sets' },
        { label: 'Export Sheets to PDF', id: 'export_sheets' },
        { label: 'Get Sheet Export', id: 'get_sheet_export' },
        { label: 'List Account Projects', id: 'list_account_projects' },
        { label: 'List Project Users', id: 'list_project_users' },
        { label: 'List Companies', id: 'list_companies' },
      ],
      value: () => DEFAULT_OPERATION,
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
      id: 'hubSelector',
      title: 'Hub',
      type: 'project-selector',
      canonicalParamId: 'hubId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.hubs',
      placeholder: 'Select a hub',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: HUB_FIELD_OPERATIONS },
      required: { field: 'operation', value: REQUIRED_HUB_OPERATIONS },
    },
    {
      id: 'manualHubId',
      title: 'Hub ID',
      type: 'short-input',
      canonicalParamId: 'hubId',
      placeholder: 'Hub or account ID, e.g., b.1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      mode: 'advanced',
      condition: { field: 'operation', value: HUB_FIELD_OPERATIONS },
      required: { field: 'operation', value: REQUIRED_HUB_OPERATIONS },
    },
    {
      id: 'projectSelector',
      title: 'Project',
      type: 'project-selector',
      canonicalParamId: 'projectId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.projects',
      placeholder: 'Select a project',
      dependsOn: ['credential', 'hubId'],
      mode: 'basic',
      condition: { field: 'operation', value: PROJECT_FIELD_OPERATIONS },
      required: { field: 'operation', value: PROJECT_FIELD_OPERATIONS },
    },
    {
      id: 'manualProjectId',
      title: 'Project ID',
      type: 'short-input',
      canonicalParamId: 'projectId',
      placeholder: 'With or without the b. prefix, e.g., b.5c6d7e8f-9a0b-1c2d-3e4f-5a6b7c8d9e0f',
      mode: 'advanced',
      condition: { field: 'operation', value: PROJECT_FIELD_OPERATIONS },
      required: { field: 'operation', value: PROJECT_FIELD_OPERATIONS },
    },
    {
      id: 'folderId',
      title: 'Folder',
      type: 'folder-selector',
      canonicalParamId: 'folderId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.folders',
      placeholder: 'Select a top folder',
      dependsOn: ['credential', 'hubId', 'projectId'],
      mode: 'basic',
      condition: { field: 'operation', value: FOLDER_OPERATIONS },
      required: { field: 'operation', value: REQUIRED_FOLDER_OPERATIONS },
    },
    {
      id: 'manualFolderId',
      title: 'Folder ID',
      type: 'short-input',
      canonicalParamId: 'folderId',
      placeholder: 'e.g., urn:adsk.wipprod:fs.folder:co.abc123',
      mode: 'advanced',
      condition: { field: 'operation', value: FOLDER_OPERATIONS },
      required: { field: 'operation', value: REQUIRED_FOLDER_OPERATIONS },
    },
    {
      id: 'targetFolderId',
      title: 'Folder ID',
      type: 'short-input',
      placeholder:
        'Any folder ID, e.g. from List Folder Contents (urn:adsk.wipprod:fs.folder:co.abc123)',
      condition: { field: 'operation', value: TARGET_FOLDER_OPERATIONS },
      required: { field: 'operation', value: TARGET_FOLDER_OPERATIONS },
    },
    {
      id: 'itemId',
      title: 'Item ID',
      type: 'short-input',
      placeholder: 'e.g., urn:adsk.wipprod:dm.lineage:abc123',
      condition: { field: 'operation', value: ITEM_OPERATIONS },
      required: { field: 'operation', value: REQUIRED_ITEM_OPERATIONS },
    },
    {
      id: 'versionId',
      title: 'Version ID',
      type: 'short-input',
      placeholder: 'e.g., urn:adsk.wipprod:fs.file:vf.abc123?version=2',
      condition: {
        field: 'operation',
        value: ['get_version', 'download_file', 'copy_file', 'copy_version'],
      },
      required: { field: 'operation', value: ['get_version', 'copy_file', 'copy_version'] },
    },
    {
      id: 'folderName',
      title: 'Folder Name',
      type: 'short-input',
      placeholder: 'e.g., Submittals 2026',
      condition: { field: 'operation', value: ['create_folder', 'update_folder'] },
      required: { field: 'operation', value: 'create_folder' },
    },
    {
      id: 'moveToFolderId',
      title: 'Move To Folder ID',
      type: 'short-input',
      placeholder: 'e.g., urn:adsk.wipprod:fs.folder:co.def456 (leave empty to keep)',
      condition: { field: 'operation', value: 'update_folder' },
    },
    {
      id: 'folderHidden',
      title: 'Deleted State',
      type: 'dropdown',
      options: [
        { label: 'Keep as is', id: '' },
        { label: 'Delete folder', id: 'true' },
        { label: 'Restore folder', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'update_folder' },
    },
    {
      id: 'uploadFile',
      title: 'File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload a file',
      mode: 'basic',
      multiple: false,
      condition: { field: 'operation', value: 'upload_file' },
      required: { field: 'operation', value: 'upload_file' },
    },
    {
      id: 'fileRef',
      title: 'File',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference a file (e.g., {{file_block.output}})',
      mode: 'advanced',
      condition: { field: 'operation', value: 'upload_file' },
      required: { field: 'operation', value: 'upload_file' },
    },
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'e.g., A-101 Floor Plan.pdf (optional)',
      condition: {
        field: 'operation',
        value: ['upload_file', 'download_file', 'copy_file', 'copy_version'],
      },
    },
    {
      id: 'displayName',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'e.g., Bracket v2.f3d',
      condition: { field: 'operation', value: 'rename_item' },
      required: { field: 'operation', value: 'rename_item' },
    },
    {
      id: 'folderKind',
      title: 'Project Type',
      type: 'dropdown',
      options: [
        { label: 'Detect from project ID', id: 'auto' },
        { label: 'ACC / BIM 360', id: 'bim360' },
        { label: 'Fusion / other', id: 'core' },
      ],
      value: () => 'auto',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_folder', 'upload_file'] },
    },
    {
      id: 'contentType',
      title: 'Show',
      type: 'dropdown',
      options: [
        { label: 'Folders and files (default)', id: '' },
        { label: 'Folders only', id: 'folders' },
        { label: 'Files only', id: 'items' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'list_folder_contents' },
    },
    {
      id: 'extensionType',
      title: 'Extension Type',
      type: 'short-input',
      placeholder: 'e.g., items:autodesk.bim360:File',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_folder_contents' },
    },
    {
      id: 'includeHidden',
      title: 'Include Deleted',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_folder_contents' },
    },
    {
      id: 'fileType',
      title: 'File Types',
      type: 'short-input',
      placeholder: 'e.g., rvt,dwg,pdf',
      condition: { field: 'operation', value: 'search_folder' },
    },
    {
      id: 'nameContains',
      title: 'Name Contains',
      type: 'short-input',
      placeholder: 'e.g., Floor Plan',
      condition: { field: 'operation', value: 'search_folder' },
    },
    {
      id: 'filters',
      title: 'Filters',
      type: 'code',
      language: 'json',
      placeholder: '{"lastModifiedTime-ge": "2026-01-01"}',
      mode: 'advanced',
      condition: { field: 'operation', value: FILTER_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an Autodesk Data Management filter object. Keys are attribute names such as fileType, name, createTime, lastModifiedTime, or extension.type, optionally followed by -lt, -le, -eq, -ge, -gt, -starts, -ends, or -contains. Values are strings, or arrays of strings to match any. Dates use ISO 8601 (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ). Return ONLY the JSON object.',
        placeholder: 'Describe the files to match...',
        generationType: 'json-object',
      },
    },
    {
      id: 'excludeDeleted',
      title: 'Exclude Deleted',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_top_folders' },
    },
    {
      id: 'projectFilesOnly',
      title: 'Project Files Only',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_top_folders' },
    },
    {
      id: 'includePathInProject',
      title: 'Include Path',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_item' },
    },
    {
      id: 'pageNumber',
      title: 'Page Number',
      type: 'short-input',
      placeholder: '0 (search: 0 to 49)',
      mode: 'advanced',
      condition: { field: 'operation', value: [...PAGED_OPERATIONS, 'search_folder'] },
    },
    {
      id: 'pageLimit',
      title: 'Page Size',
      type: 'short-input',
      placeholder: '200 (1 to 200)',
      mode: 'advanced',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
    },
    {
      id: 'userId',
      title: 'Act as User ID',
      type: 'short-input',
      placeholder: 'Autodesk or ACC user ID (app-only credentials only)',
      mode: 'advanced',
      condition: { field: 'operation', value: [...DOCS_OPERATIONS, ...SHEET_OPERATIONS] },
    },
    {
      id: 'issueId',
      title: 'Issue ID',
      type: 'short-input',
      placeholder: 'Issue ID (UUID)',
      condition: {
        field: 'operation',
        value: ['get_issue', 'update_issue', 'list_issue_comments', 'add_issue_comment'],
      },
      required: {
        field: 'operation',
        value: ['get_issue', 'update_issue', 'list_issue_comments', 'add_issue_comment'],
      },
    },
    {
      id: 'rfiId',
      title: 'RFI ID',
      type: 'short-input',
      canvasNoun: 'an RFI ID',
      placeholder: 'RFI ID (UUID)',
      condition: { field: 'operation', value: ['get_rfi', 'update_rfi'] },
      required: { field: 'operation', value: ['get_rfi', 'update_rfi'] },
    },
    {
      id: 'itemId',
      title: 'Submittal Item ID',
      type: 'short-input',
      placeholder: 'Submittal item ID (UUID)',
      condition: { field: 'operation', value: 'get_submittal_item' },
      required: { field: 'operation', value: 'get_submittal_item' },
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'e.g., Missing fire caulking at level 2 penetrations',
      condition: {
        field: 'operation',
        value: [...ISSUE_WRITE_OPERATIONS, ...RFI_WRITE_OPERATIONS],
      },
      required: { field: 'operation', value: ['create_issue', 'create_rfi'] },
    },
    {
      id: 'issueSubtypeSelector',
      title: 'Issue Type',
      type: 'project-selector',
      canonicalParamId: 'issueSubtypeId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.issueTypes',
      placeholder: 'Select issue type',
      dependsOn: ['credential', 'projectId'],
      mode: 'basic',
      condition: { field: 'operation', value: ['list_issues', ...ISSUE_WRITE_OPERATIONS] },
      required: { field: 'operation', value: 'create_issue' },
    },
    {
      id: 'manualIssueSubtypeId',
      title: 'Issue Subtype ID',
      type: 'short-input',
      canonicalParamId: 'issueSubtypeId',
      placeholder: 'Subtype ID from List Issue Types (comma-separated to filter a list)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['list_issues', ...ISSUE_WRITE_OPERATIONS] },
      required: { field: 'operation', value: 'create_issue' },
    },
    {
      id: 'issueStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Draft', id: 'draft' },
        { label: 'Open', id: 'open' },
        { label: 'Pending', id: 'pending' },
        { label: 'In Progress', id: 'in_progress' },
        { label: 'In Review', id: 'in_review' },
        { label: 'Completed', id: 'completed' },
        { label: 'Not Approved', id: 'not_approved' },
        { label: 'In Dispute', id: 'in_dispute' },
        { label: 'Closed', id: 'closed' },
      ],
      value: () => 'open',
      condition: { field: 'operation', value: 'create_issue' },
      required: { field: 'operation', value: 'create_issue' },
    },
    {
      id: 'issueStatusUpdate',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Draft', id: 'draft' },
        { label: 'Open', id: 'open' },
        { label: 'Pending', id: 'pending' },
        { label: 'In Progress', id: 'in_progress' },
        { label: 'In Review', id: 'in_review' },
        { label: 'Completed', id: 'completed' },
        { label: 'Not Approved', id: 'not_approved' },
        { label: 'In Dispute', id: 'in_dispute' },
        { label: 'Closed', id: 'closed' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'update_issue' },
    },
    {
      id: 'issueStatusFilter',
      title: 'Status',
      type: 'short-input',
      placeholder: 'e.g., open,in_review (leave empty for all)',
      condition: { field: 'operation', value: 'list_issues' },
    },
    {
      id: 'rfiStatus',
      title: 'Status',
      type: 'short-input',
      placeholder: 'e.g., draft, submitted, or open (depends on the project workflow)',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'create_rfi' },
    },
    {
      id: 'rfiStatusFilter',
      title: 'Status',
      type: 'short-input',
      placeholder: 'e.g., open,answered (leave empty for all)',
      condition: { field: 'operation', value: 'search_rfis' },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Describe the issue',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
    },
    {
      id: 'question',
      title: 'Question',
      type: 'long-input',
      placeholder: 'The question for the design team',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
    },
    {
      id: 'commentText',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Write the comment',
      condition: { field: 'operation', value: 'add_issue_comment' },
      required: { field: 'operation', value: 'add_issue_comment' },
    },
    {
      id: 'assignedTo',
      title: 'Assigned To',
      type: 'short-input',
      placeholder: 'Autodesk ID (RFIs and filters take comma-separated IDs)',
      condition: {
        field: 'operation',
        value: [...ISSUE_WRITE_OPERATIONS, ...RFI_WRITE_OPERATIONS, 'list_issues', 'search_rfis'],
      },
    },
    {
      id: 'assignedToType',
      title: 'Assignee Type',
      type: 'dropdown',
      options: [
        { label: 'Not set (user)', id: '' },
        { label: 'User', id: 'user' },
        { label: 'Company', id: 'company' },
        { label: 'Role', id: 'role' },
      ],
      value: () => '',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
    },
    {
      id: 'dueDate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
      wandConfig: DATE_WAND,
    },
    {
      id: 'rfiDueDate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'e.g., 2026-03-01T17:00:00.000Z',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      wandConfig: TIMESTAMP_WAND,
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'short-input',
      placeholder: 'e.g., High, Normal, or Low (filters take a comma-separated list)',
      condition: { field: 'operation', value: [...RFI_WRITE_OPERATIONS, 'search_rfis'] },
    },
    {
      id: 'search',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Text to search for',
      condition: {
        field: 'operation',
        value: [
          'list_issues',
          'search_rfis',
          'list_submittal_items',
          'list_submittal_packages',
          'list_submittal_specs',
        ],
      },
    },
    {
      id: 'officialResponse',
      title: 'Official Response',
      type: 'long-input',
      placeholder: 'Official response, needed to close an answered RFI',
      condition: { field: 'operation', value: 'update_rfi' },
    },
    {
      id: 'officialResponseStatus',
      title: 'Official Response Status',
      type: 'short-input',
      placeholder: 'e.g., answered',
      condition: { field: 'operation', value: 'update_rfi' },
      mode: 'advanced',
    },
    {
      id: 'searchText',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Sheet number or title (case-sensitive)',
      condition: { field: 'operation', value: 'list_sheets' },
    },
    {
      id: 'versionSetId',
      title: 'Version Set ID',
      type: 'short-input',
      placeholder: 'Only sheets in this version set',
      condition: { field: 'operation', value: 'list_sheets' },
      mode: 'advanced',
    },
    {
      id: 'sheetIds',
      title: 'Sheet IDs',
      type: 'long-input',
      placeholder: 'Comma-separated sheet IDs from List Sheets',
      condition: { field: 'operation', value: 'export_sheets' },
      required: { field: 'operation', value: 'export_sheets' },
    },
    {
      id: 'outputFileName',
      title: 'PDF Name',
      type: 'short-input',
      placeholder: 'e.g., IFC-set-2026-03 (without .pdf)',
      condition: { field: 'operation', value: 'export_sheets' },
    },
    {
      id: 'waitForCompletion',
      title: 'Wait for PDF',
      type: 'dropdown',
      options: [
        { label: 'Default (wait and save the PDF)', id: '' },
        { label: 'Yes, save the PDF as a file', id: 'true' },
        { label: 'No, return the export ID', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'export_sheets' },
    },
    {
      id: 'exportId',
      title: 'Export ID',
      type: 'short-input',
      placeholder: 'Export ID returned by Export Sheets',
      condition: { field: 'operation', value: 'get_sheet_export' },
      required: { field: 'operation', value: 'get_sheet_export' },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Name to match',
      condition: { field: 'operation', value: [...ACCOUNT_OPERATIONS, 'list_project_users'] },
    },
    {
      id: 'email',
      title: 'Email',
      type: 'short-input',
      placeholder: 'Email address to match',
      condition: { field: 'operation', value: 'list_project_users' },
    },

    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: DATE_WAND,
    },
    {
      id: 'locationId',
      title: 'Location ID',
      type: 'short-input',
      placeholder: 'LBS location ID (filters take a comma-separated list)',
      condition: { field: 'operation', value: [...ISSUE_WRITE_OPERATIONS, 'list_issues'] },
      mode: 'advanced',
    },
    {
      id: 'locationDetails',
      title: 'Location Details',
      type: 'short-input',
      placeholder: 'e.g., Level 2, grid C-4',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'rootCauseId',
      title: 'Root Cause ID',
      type: 'short-input',
      placeholder: 'Root cause ID from List Issue Root Causes',
      condition: { field: 'operation', value: [...ISSUE_WRITE_OPERATIONS, 'list_issues'] },
      mode: 'advanced',
    },
    {
      id: 'published',
      title: 'Published',
      type: 'dropdown',
      options: TRI_STATE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'watchers',
      title: 'Watchers',
      type: 'short-input',
      placeholder: 'Comma-separated Autodesk IDs (RFIs also take [{"id":"…","type":"role"}])',
      condition: {
        field: 'operation',
        value: [...ISSUE_WRITE_OPERATIONS, ...RFI_WRITE_OPERATIONS],
      },
      mode: 'advanced',
    },
    {
      id: 'coReviewers',
      title: 'Co-reviewers',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs, or [{"id":"…","type":"company"}]',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'unassign',
      title: 'Remove Assignee',
      type: 'switch',
      condition: { field: 'operation', value: 'update_issue' },
      mode: 'advanced',
    },
    {
      id: 'customAttributes',
      title: 'Custom Attributes',
      type: 'code',
      language: 'json',
      placeholder: '[{ "attributeDefinitionId": "<id>", "value": "Level 2" }]',
      condition: { field: 'operation', value: ISSUE_WRITE_OPERATIONS },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of Autodesk issue custom attribute values, each {"attributeDefinitionId": "<definition id>", "value": <string, number, or null>}. Return ONLY the JSON array.',
        generationType: 'json-object',
      },
    },
    {
      id: 'issueTypeId',
      title: 'Issue Category ID',
      type: 'short-input',
      placeholder: 'Comma-separated issue type IDs',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'displayId',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 42 or 42,57',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'dueDateFilter',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD, or a range: start..end, start.., ..end',
      condition: { field: 'operation', value: ['list_issues', 'list_submittal_items'] },
      mode: 'advanced',
      wandConfig: DATE_RANGE_WAND,
    },
    {
      id: 'createdAt',
      title: 'Created',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD, or a range: start..end, start.., ..end',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
      wandConfig: DATE_RANGE_WAND,
    },
    {
      id: 'updatedAt',
      title: 'Updated',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD, or a range: start..end, start.., ..end',
      condition: { field: 'operation', value: ['list_issues', 'list_submittal_items'] },
      mode: 'advanced',
      wandConfig: DATE_RANGE_WAND,
    },
    {
      id: 'rfiDueDateFilter',
      title: 'Due Date',
      type: 'short-input',
      placeholder: RFI_RANGE_PLACEHOLDER,
      condition: { field: 'operation', value: 'search_rfis' },
      mode: 'advanced',
      wandConfig: TIMESTAMP_RANGE_WAND,
    },
    {
      id: 'rfiCreatedAtFilter',
      title: 'Created',
      type: 'short-input',
      placeholder: RFI_RANGE_PLACEHOLDER,
      condition: { field: 'operation', value: 'search_rfis' },
      mode: 'advanced',
      wandConfig: TIMESTAMP_RANGE_WAND,
    },
    {
      id: 'rfiUpdatedAtFilter',
      title: 'Updated',
      type: 'short-input',
      placeholder: RFI_RANGE_PLACEHOLDER,
      condition: { field: 'operation', value: 'search_rfis' },
      mode: 'advanced',
      wandConfig: TIMESTAMP_RANGE_WAND,
    },
    {
      id: 'startDateFilter',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD, or a range: start..end, start.., ..end',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
      wandConfig: DATE_RANGE_WAND,
    },
    {
      id: 'closedAt',
      title: 'Closed',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD, or a range: start..end, start.., ..end',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
      wandConfig: DATE_RANGE_WAND,
    },
    {
      id: 'issueIds',
      title: 'Issue IDs',
      type: 'short-input',
      placeholder: 'Comma-separated issue IDs',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'createdBy',
      title: 'Created By',
      type: 'short-input',
      placeholder: 'Comma-separated Autodesk IDs',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'subLocationId',
      title: 'Location IDs (with Sublocations)',
      type: 'short-input',
      placeholder: 'Comma-separated LBS location IDs',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'placementLineageUrn',
      title: 'Placed on Files',
      type: 'short-input',
      placeholder: 'Comma-separated file lineage URNs (add @<version> for a version)',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'customAttributeFilters',
      title: 'Custom Attribute Filters',
      type: 'code',
      language: 'json',
      placeholder: '{ "<attribute definition id>": ["<value or list option id>"] }',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON object that filters Autodesk issues by custom attribute: each key is an attribute definition ID and each value is a value or an array of values (list attributes take option IDs). Return ONLY the JSON object.',
        generationType: 'json-object',
      },
    },
    {
      id: 'deleted',
      title: 'Only Deleted Issues',
      type: 'switch',
      condition: { field: 'operation', value: 'list_issues' },
      mode: 'advanced',
    },
    {
      id: 'sortBy',
      title: 'Sort By',
      type: 'short-input',
      placeholder: 'e.g., -updatedAt (prefix - for descending)',
      condition: { field: 'operation', value: ['list_issues', 'list_issue_comments'] },
      mode: 'advanced',
    },
    {
      id: 'isActive',
      title: 'Active Types',
      type: 'dropdown',
      options: [
        { label: 'Active and inactive', id: '' },
        { label: 'Active only', id: 'true' },
        { label: 'Inactive only', id: 'false' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'list_issue_types' },
      mode: 'advanced',
    },
    {
      id: 'attributeDefinitionId',
      title: 'Attribute Definition IDs',
      type: 'short-input',
      placeholder: 'Comma-separated IDs from List Issue Custom Attributes',
      condition: { field: 'operation', value: 'list_issue_attribute_mappings' },
    },
    {
      id: 'mappedItemId',
      title: 'Mapped Item IDs',
      type: 'short-input',
      placeholder: 'Comma-separated project, issue type, or subtype IDs',
      condition: { field: 'operation', value: 'list_issue_attribute_mappings' },
    },
    {
      id: 'rfiTypeStatus',
      title: 'RFI Type Status',
      type: 'dropdown',
      options: [
        { label: 'Any', id: '' },
        { label: 'Active', id: 'active' },
        { label: 'Inactive', id: 'inactive' },
        { label: 'Hidden', id: 'hidden' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'list_rfi_types' },
    },
    {
      id: 'dataType',
      title: 'Data Types',
      type: 'short-input',
      placeholder: 'e.g., list,text (leave empty for all)',
      condition: { field: 'operation', value: 'list_issue_attribute_definitions' },
      mode: 'advanced',
    },
    {
      id: 'suggestedAnswer',
      title: 'Suggested Answer',
      type: 'long-input',
      placeholder: 'A proposed answer',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'costImpact',
      title: 'Cost Impact',
      type: 'dropdown',
      options: IMPACT_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'scheduleImpact',
      title: 'Schedule Impact',
      type: 'dropdown',
      options: IMPACT_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'locationDescription',
      title: 'Location',
      type: 'short-input',
      placeholder: 'e.g., Level 3 east stair',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'locations',
      title: 'Location IDs',
      type: 'short-input',
      placeholder: 'Comma-separated LBS location IDs',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'reference',
      title: 'Reference',
      type: 'short-input',
      placeholder: 'External reference (max 20 characters)',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'discipline',
      title: 'Disciplines',
      type: 'short-input',
      placeholder: 'Comma-separated, as configured for the project',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'category',
      title: 'Categories',
      type: 'short-input',
      placeholder: 'Comma-separated, as configured for the project (case-sensitive)',
      condition: { field: 'operation', value: RFI_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'rfiFilter',
      title: 'More Filters',
      type: 'code',
      language: 'json',
      placeholder: '{ "officialResponseStatus": ["unanswered"], "costImpact": ["Yes"] }',
      condition: { field: 'operation', value: 'search_rfis' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an Autodesk RFI search filter JSON object. Keys can include status, officialResponseStatus, assignedTo, locations, createdBy, costImpact, scheduleImpact, priority, discipline, category, reference, rfiTypeId (arrays of strings, reference a string) and createdAt, updatedAt, closedAt, dueDate (a date or start..end range). Return ONLY the JSON object.',
        generationType: 'json-object',
      },
    },
    {
      id: 'sortField',
      title: 'Sort Field',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Created', id: 'createdAt' },
        { label: 'Updated', id: 'updatedAt' },
        { label: 'Due date', id: 'dueDate' },
        { label: 'Closed', id: 'closedAt' },
        { label: 'Status', id: 'status' },
        { label: 'Title', id: 'title' },
        { label: 'Priority', id: 'priority' },
        { label: 'Number', id: 'customIdentifier' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'search_rfis' },
      mode: 'advanced',
    },
    {
      id: 'sortOrder',
      title: 'Sort Order',
      type: 'dropdown',
      options: [
        { label: 'Default (descending)', id: '' },
        { label: 'Descending', id: 'DESC' },
        { label: 'Ascending', id: 'ASC' },
      ],
      value: () => '',
      condition: { field: 'operation', value: 'search_rfis' },
      mode: 'advanced',
    },
    {
      id: 'statusId',
      title: 'Status IDs',
      type: 'short-input',
      placeholder: 'e.g., 2 (open); 1 required, 3 closed, 6 draft',
      condition: { field: 'operation', value: 'list_submittal_items' },
      mode: 'advanced',
    },
    {
      id: 'stateId',
      title: 'Workflow States',
      type: 'short-input',
      placeholder: 'e.g., rev,mgr-1',
      condition: { field: 'operation', value: 'list_submittal_items' },
      mode: 'advanced',
    },
    {
      id: 'specId',
      title: 'Spec Section IDs',
      type: 'short-input',
      placeholder: 'Comma-separated spec section IDs from List Submittal Spec Sections',
      condition: {
        field: 'operation',
        value: ['list_submittal_items', 'list_submittal_packages'],
      },
      mode: 'advanced',
    },
    {
      id: 'packageId',
      title: 'Package IDs',
      type: 'short-input',
      placeholder: 'Comma-separated package IDs, or noPackage',
      condition: { field: 'operation', value: 'list_submittal_items' },
      mode: 'advanced',
    },
    {
      id: 'ballInCourtUsers',
      title: 'Ball in Court',
      type: 'short-input',
      placeholder: 'Comma-separated Autodesk IDs',
      condition: { field: 'operation', value: 'list_submittal_items' },
      mode: 'advanced',
    },
    {
      id: 'sort',
      title: 'Sort',
      type: 'short-input',
      placeholder: 'e.g., updatedAt desc',
      condition: {
        field: 'operation',
        value: [
          'list_submittal_items',
          'list_submittal_packages',
          'list_submittal_specs',
          'list_version_sets',
          'list_account_projects',
          'list_project_users',
          'list_companies',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'currentOnly',
      title: 'Current Versions Only',
      type: 'dropdown',
      options: TRI_STATE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'list_sheets' },
      mode: 'advanced',
    },
    {
      id: 'tags',
      title: 'Tags',
      type: 'short-input',
      placeholder: 'Comma-separated tags, or __UNTAGGED',
      condition: { field: 'operation', value: 'list_sheets' },
      mode: 'advanced',
    },
    {
      id: 'withAllTags',
      title: 'Match All Tags',
      type: 'switch',
      condition: { field: 'operation', value: 'list_sheets' },
      mode: 'advanced',
    },
    {
      id: 'isDeleted',
      title: 'Only Deleted Sheets',
      type: 'switch',
      condition: { field: 'operation', value: 'list_sheets' },
      mode: 'advanced',
    },
    {
      id: 'collectionId',
      title: 'Collection ID',
      type: 'short-input',
      placeholder: 'Collection ID, or * for all collections',
      condition: { field: 'operation', value: ['list_sheets', 'list_version_sets'] },
      mode: 'advanced',
    },
    {
      id: 'includeStandardMarkups',
      title: 'Standard Markups',
      type: 'dropdown',
      options: TRI_STATE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'export_sheets' },
      mode: 'advanced',
    },
    {
      id: 'includeIssueMarkups',
      title: 'Issue Markups',
      type: 'dropdown',
      options: TRI_STATE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'export_sheets' },
      mode: 'advanced',
    },
    {
      id: 'includePhotoMarkups',
      title: 'Photo Markups',
      type: 'dropdown',
      options: TRI_STATE_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'export_sheets' },
      mode: 'advanced',
    },
    {
      id: 'projectStatusFilter',
      title: 'Project Status',
      type: 'short-input',
      placeholder: 'e.g., active (comma-separated)',
      condition: { field: 'operation', value: 'list_account_projects' },
      mode: 'advanced',
    },
    {
      id: 'platform',
      title: 'Platform',
      type: 'short-input',
      placeholder: 'acc or bim360',
      condition: { field: 'operation', value: 'list_account_projects' },
      mode: 'advanced',
    },
    {
      id: 'classification',
      title: 'Classification',
      type: 'short-input',
      placeholder: 'e.g., production (comma-separated)',
      condition: { field: 'operation', value: 'list_account_projects' },
      mode: 'advanced',
    },
    {
      id: 'filterTextMatch',
      title: 'Name Match',
      type: 'dropdown',
      options: [
        { label: 'Default (contains)', id: '' },
        { label: 'Contains', id: 'contains' },
        { label: 'Starts with', id: 'startsWith' },
        { label: 'Ends with', id: 'endsWith' },
        { label: 'Equals', id: 'equals' },
      ],
      value: () => '',
      condition: { field: 'operation', value: [...ACCOUNT_OPERATIONS, 'list_project_users'] },
      mode: 'advanced',
    },
    {
      id: 'trade',
      title: 'Trade',
      type: 'short-input',
      placeholder: 'e.g., Concrete',
      condition: { field: 'operation', value: 'list_companies' },
      mode: 'advanced',
    },
    {
      id: 'userStatus',
      title: 'User Status',
      type: 'short-input',
      placeholder: 'e.g., active,pending',
      condition: { field: 'operation', value: 'list_project_users' },
      mode: 'advanced',
    },
    {
      id: 'companyId',
      title: 'Company IDs',
      type: 'short-input',
      placeholder: 'Comma-separated company IDs',
      condition: { field: 'operation', value: 'list_project_users' },
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Results per page (range depends on the API)',
      condition: { field: 'operation', value: LIST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'offset',
      title: 'Offset',
      type: 'short-input',
      placeholder: '0 (use nextOffset from the previous page)',
      condition: { field: 'operation', value: LIST_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'region',
      title: 'Region',
      type: 'dropdown',
      options: [
        { label: 'Automatic', id: '' },
        ...AUTODESK_REGION_DROPDOWN_OPTIONS.filter((option) => option.id !== ''),
      ],
      value: () => '',
      condition: { field: 'operation', value: REGION_OPERATIONS },
      mode: 'advanced',
    },
    ...getTrigger('autodesk_docs_version_added').subBlocks,
    ...getTrigger('autodesk_docs_version_modified').subBlocks,
    ...getTrigger('autodesk_docs_version_deleted').subBlocks,
    ...getTrigger('autodesk_docs_version_moved').subBlocks,
    ...getTrigger('autodesk_docs_version_copied').subBlocks,
    ...getTrigger('autodesk_docs_folder_added').subBlocks,
    ...getTrigger('autodesk_docs_folder_modified').subBlocks,
    ...getTrigger('autodesk_docs_folder_moved').subBlocks,
    ...getTrigger('autodesk_docs_folder_deleted').subBlocks,
    ...getTrigger('autodesk_forma_issue_created').subBlocks,
    ...getTrigger('autodesk_forma_issue_updated').subBlocks,
    ...getTrigger('autodesk_forma_issue_deleted').subBlocks,
    ...getTrigger('autodesk_forma_issue_restored').subBlocks,
  ],
  tools: {
    access: [
      'autodesk_docs_list_hubs',
      'autodesk_docs_get_hub',
      'autodesk_docs_list_projects',
      'autodesk_docs_get_project',
      'autodesk_docs_list_top_folders',
      'autodesk_docs_get_folder',
      'autodesk_docs_get_folder_parent',
      'autodesk_docs_list_folder_contents',
      'autodesk_docs_search_folder',
      'autodesk_docs_get_item',
      'autodesk_docs_get_item_parent',
      'autodesk_docs_list_item_versions',
      'autodesk_docs_get_item_tip',
      'autodesk_docs_get_version',
      'autodesk_docs_create_folder',
      'autodesk_docs_update_folder',
      'autodesk_docs_upload_file',
      'autodesk_docs_download_file',
      'autodesk_docs_copy_file',
      'autodesk_docs_copy_version',
      'autodesk_docs_rename_item',
      'autodesk_forma_list_issues',
      'autodesk_forma_get_issue',
      'autodesk_forma_create_issue',
      'autodesk_forma_update_issue',
      'autodesk_forma_list_issue_types',
      'autodesk_forma_list_issue_attribute_definitions',
      'autodesk_forma_list_issue_root_causes',
      'autodesk_forma_list_issue_comments',
      'autodesk_forma_add_issue_comment',
      'autodesk_forma_get_my_issue_permissions',
      'autodesk_forma_list_issue_attribute_mappings',
      'autodesk_forma_search_rfis',
      'autodesk_forma_get_rfi',
      'autodesk_forma_create_rfi',
      'autodesk_forma_update_rfi',
      'autodesk_forma_list_rfi_types',
      'autodesk_forma_get_my_rfi_permissions',
      'autodesk_forma_list_submittal_items',
      'autodesk_forma_get_submittal_item',
      'autodesk_forma_list_submittal_packages',
      'autodesk_forma_list_submittal_specs',
      'autodesk_forma_list_sheets',
      'autodesk_forma_list_version_sets',
      'autodesk_forma_export_sheets',
      'autodesk_forma_get_sheet_export',
      'autodesk_forma_list_account_projects',
      'autodesk_forma_list_project_users',
      'autodesk_forma_list_companies',
    ],
    config: {
      tool: (params) => {
        const operation =
          typeof params.operation === 'string' && params.operation
            ? params.operation
            : DEFAULT_OPERATION
        if (DOCS_OPERATION_SET.has(operation)) return `autodesk_docs_${operation}`
        if (FORMA_OPERATION_SET.has(operation)) return `autodesk_forma_${operation}`
        throw new Error(`Invalid Autodesk Forma operation: ${operation}`)
      },
      params: (params, context?: BlockToolParamsContext) => {
        const operation = mapperOperation(params, context) || DEFAULT_OPERATION
        if (FORMA_OPERATION_SET.has(operation)) return mapFormaParams(params, context, operation)
        if (DOCS_OPERATION_SET.has(operation)) return mapDocsParams(params, context, operation)
        return {}
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk account or app credential' },
    hubId: {
      type: 'string',
      description: 'Hub ID (b. prefix for ACC and BIM 360), or an ACC account ID for Admin lists',
    },
    projectId: {
      type: 'string',
      description:
        'Project ID (b. prefix for ACC and BIM 360; issue, RFI, submittal, and sheet operations also take it without)',
    },
    folderId: { type: 'string', description: 'Folder ID (URN)' },
    targetFolderId: {
      type: 'string',
      description: 'Folder to update or read the parent of (any folder ID)',
    },
    itemId: {
      type: 'string',
      description: 'File item ID (lineage URN), or the submittal item ID for Get Submittal Item',
    },
    versionId: { type: 'string', description: 'Version ID (URN)' },
    folderName: { type: 'string', description: 'Name of the folder to create, or its new name' },
    moveToFolderId: { type: 'string', description: 'Folder to move the folder into' },
    folderHidden: { type: 'string', description: 'true deletes the folder, false restores it' },
    file: { type: 'json', description: 'File to upload (UserFile or reference)' },
    fileName: { type: 'string', description: 'File name to upload as or download as' },
    displayName: { type: 'string', description: 'New item name' },
    folderKind: { type: 'string', description: 'Project type: auto, bim360, or core' },
    contentType: { type: 'string', description: 'all, folders, or items' },
    extensionType: { type: 'string', description: 'Extension type filter' },
    includeHidden: { type: 'boolean', description: 'Include deleted folders and files' },
    fileType: { type: 'string', description: 'Comma-separated file extensions to search for' },
    nameContains: { type: 'string', description: 'Text the file name must contain' },
    filters: { type: 'json', description: 'Extra Data Management filters' },
    excludeDeleted: { type: 'boolean', description: 'Leave out deleted top folders' },
    projectFilesOnly: { type: 'boolean', description: 'Only Project Files top folders' },
    includePathInProject: { type: 'boolean', description: 'Return the item path' },
    pageNumber: { type: 'number', description: 'Page number, starting at 0' },
    pageLimit: { type: 'number', description: 'Results per page, 1 to 200' },
    userId: {
      type: 'string',
      description: 'Autodesk or ACC user to act as with an app-only credential (x-user-id)',
    },
    region: { type: 'string', description: 'Data center region override' },
    issueId: { type: 'string', description: 'Issue ID' },
    rfiId: { type: 'string', description: 'RFI ID' },
    title: { type: 'string', description: 'Issue or RFI title' },
    issueSubtypeId: { type: 'string', description: 'Issue subtype ID' },
    issueStatus: { type: 'string', description: 'Status of a new issue' },
    issueStatusUpdate: { type: 'string', description: 'New issue status (blank keeps it)' },
    issueStatusFilter: { type: 'string', description: 'Comma-separated issue statuses to list' },
    rfiStatus: { type: 'string', description: 'RFI status to set' },
    rfiStatusFilter: { type: 'string', description: 'Comma-separated RFI statuses to search' },
    description: { type: 'string', description: 'Issue description' },
    question: { type: 'string', description: 'RFI question' },
    commentText: { type: 'string', description: 'Comment text' },
    assignedTo: { type: 'string', description: 'Assignee Autodesk ID(s)' },
    assignedToType: { type: 'string', description: 'Issue assignee type: user, company, or role' },
    dueDate: { type: 'string', description: 'Due date to set' },
    dueDateFilter: { type: 'string', description: 'Due date filter' },
    rfiDueDate: { type: 'string', description: 'RFI due date (ISO 8601 timestamp)' },
    rfiDueDateFilter: { type: 'string', description: 'RFI due timestamp range filter' },
    rfiCreatedAtFilter: { type: 'string', description: 'RFI created timestamp range filter' },
    rfiUpdatedAtFilter: { type: 'string', description: 'RFI updated timestamp range filter' },
    startDateFilter: { type: 'string', description: 'Issue start date filter' },
    closedAt: { type: 'string', description: 'Issue closed date filter' },
    issueIds: { type: 'string', description: 'Issue ID filter' },
    createdBy: { type: 'string', description: 'Issue creator filter' },
    subLocationId: { type: 'string', description: 'LBS location filter including sublocations' },
    placementLineageUrn: { type: 'string', description: 'File lineage URN filter' },
    customAttributeFilters: { type: 'json', description: 'Issue custom attribute filters' },
    attributeDefinitionId: { type: 'string', description: 'Custom attribute definition IDs' },
    mappedItemId: { type: 'string', description: 'Project, issue type, or subtype IDs' },
    rfiTypeStatus: { type: 'string', description: 'RFI type status filter' },
    priority: { type: 'string', description: 'RFI priority' },
    search: { type: 'string', description: 'Search text' },
    officialResponse: { type: 'string', description: 'RFI official response' },
    officialResponseStatus: { type: 'string', description: 'RFI official response status' },
    searchText: { type: 'string', description: 'Sheet search text' },
    versionSetId: { type: 'string', description: 'Version set ID' },
    sheetIds: { type: 'string', description: 'Comma-separated sheet IDs to export' },
    outputFileName: { type: 'string', description: 'Exported PDF name' },
    waitForCompletion: { type: 'string', description: 'Wait for the export and save the PDF' },
    exportId: { type: 'string', description: 'Sheet export ID' },
    name: { type: 'string', description: 'Name filter' },
    email: { type: 'string', description: 'Email filter' },
    startDate: { type: 'string', description: 'Issue start date' },
    locationId: { type: 'string', description: 'LBS location ID' },
    locationDetails: { type: 'string', description: 'Issue location text' },
    rootCauseId: { type: 'string', description: 'Root cause ID' },
    published: { type: 'string', description: 'Whether the issue is published' },
    watchers: { type: 'string', description: 'Watcher Autodesk IDs, or an RFI watcher JSON array' },
    coReviewers: { type: 'string', description: 'RFI co-reviewer IDs or JSON array' },
    unassign: { type: 'boolean', description: 'Remove the issue assignee' },
    customAttributes: { type: 'json', description: 'Issue custom attribute values' },
    issueTypeId: { type: 'string', description: 'Issue type (category) ID filter' },
    displayId: { type: 'string', description: 'Issue numbers filter (comma-separated)' },
    createdAt: { type: 'string', description: 'Created date filter' },
    updatedAt: { type: 'string', description: 'Updated date filter' },
    deleted: { type: 'boolean', description: 'List only deleted issues' },
    sortBy: { type: 'string', description: 'Issue sort fields' },
    isActive: { type: 'string', description: 'Issue type activity filter' },
    dataType: { type: 'string', description: 'Custom attribute data types' },
    suggestedAnswer: { type: 'string', description: 'RFI suggested answer' },
    costImpact: { type: 'string', description: 'RFI cost impact' },
    scheduleImpact: { type: 'string', description: 'RFI schedule impact' },
    locationDescription: { type: 'string', description: 'RFI location text' },
    locations: { type: 'string', description: 'RFI LBS location IDs' },
    reference: { type: 'string', description: 'RFI external reference' },
    discipline: { type: 'string', description: 'RFI disciplines' },
    category: { type: 'string', description: 'RFI categories' },
    rfiFilter: { type: 'json', description: 'Extra RFI search filters' },
    sortField: { type: 'string', description: 'RFI sort field' },
    sortOrder: { type: 'string', description: 'RFI sort order' },
    statusId: { type: 'string', description: 'Submittal status IDs' },
    stateId: { type: 'string', description: 'Submittal workflow states' },
    specId: { type: 'string', description: 'Submittal spec section IDs' },
    packageId: { type: 'string', description: 'Submittal package IDs' },
    ballInCourtUsers: { type: 'string', description: 'Ball-in-court Autodesk IDs' },
    sort: { type: 'string', description: 'Sort expression' },
    currentOnly: { type: 'string', description: 'Only current sheet versions' },
    tags: { type: 'string', description: 'Sheet tags' },
    withAllTags: { type: 'boolean', description: 'Require every sheet tag' },
    isDeleted: { type: 'boolean', description: 'List only deleted sheets' },
    collectionId: { type: 'string', description: 'Sheet collection ID' },
    includeStandardMarkups: { type: 'string', description: 'Include standard markups' },
    includeIssueMarkups: { type: 'string', description: 'Include issue markups' },
    includePhotoMarkups: { type: 'string', description: 'Include photo markups' },
    projectStatusFilter: { type: 'string', description: 'Project statuses' },
    platform: { type: 'string', description: 'Project platforms' },
    classification: { type: 'string', description: 'Project classifications' },
    filterTextMatch: { type: 'string', description: 'How name filters match' },
    trade: { type: 'string', description: 'Company trade filter' },
    userStatus: { type: 'string', description: 'Project user statuses' },
    companyId: { type: 'string', description: 'Company ID filter' },
    limit: { type: 'number', description: 'Results per page' },
    offset: { type: 'number', description: 'Results to skip' },
  },
  outputs: {
    hubs: {
      type: 'json',
      description: 'Hubs (id, name, region, extensionType)',
      condition: { field: 'operation', value: 'list_hubs' },
    },
    hub: {
      type: 'json',
      description: 'Hub (id, name, region, extensionType)',
      condition: { field: 'operation', value: 'get_hub' },
    },
    projects: {
      type: 'json',
      description:
        'Projects. List Projects: id, name, scopes, extensionType, projectType, hubId, rootFolderId, webViewUrl. List Account Projects: id, name, status, platform, jobNumber, address, ...',
      condition: { field: 'operation', value: ['list_projects', ...FORMA_OPERATIONS] },
    },
    project: {
      type: 'json',
      description:
        'Project (id, name, scopes, extensionType, projectType, hubId, rootFolderId, webViewUrl)',
      condition: { field: 'operation', value: 'get_project' },
    },
    folders: {
      type: 'json',
      description:
        'Folders (id, name, objectCount, path, folderType, hidden, parentFolderId, timestamps, webViewUrl)',
      condition: { field: 'operation', value: ['list_top_folders', 'list_folder_contents'] },
    },
    folder: {
      type: 'json',
      description:
        'Folder (id, name, objectCount, path, folderType, hidden, parentFolderId, timestamps, webViewUrl)',
      condition: {
        field: 'operation',
        value: [
          'get_folder',
          'create_folder',
          'update_folder',
          'get_item_parent',
          'get_folder_parent',
        ],
      },
    },
    items: {
      type: 'json',
      description:
        'Files (id, name, displayName, extensionType, hidden, reserved, parentFolderId, tipVersionId, tipVersion, webViewUrl)',
      condition: { field: 'operation', value: ['list_folder_contents', 'search_folder'] },
    },
    item: {
      type: 'json',
      description:
        'File (id, name, displayName, extensionType, description, reviewState, pathInProject, parentFolderId, tipVersionId, tipVersion, webViewUrl)',
      condition: {
        field: 'operation',
        value: ['get_item', 'rename_item', 'upload_file', 'copy_file', 'copy_version'],
      },
    },
    versions: {
      type: 'json',
      description:
        'Versions (id, name, versionNumber, fileType, mimeType, storageSize, itemId, storageId, derivativesId, timestamps, webViewUrl)',
      condition: { field: 'operation', value: ['list_item_versions', 'search_folder'] },
    },
    version: {
      type: 'json',
      description:
        'Version (id, name, versionNumber, fileType, mimeType, storageSize, itemId, storageId, derivativesId, extensionData, timestamps, webViewUrl)',
      condition: {
        field: 'operation',
        value: ['get_item_tip', 'get_version', 'upload_file', 'download_file', 'copy_version'],
      },
    },
    file: {
      type: 'file',
      description: 'Downloaded file, or the exported sheets PDF',
      condition: { field: 'operation', value: ['download_file', ...FORMA_OPERATIONS] },
    },
    objectId: {
      type: 'string',
      description:
        'Storage object ID of the uploaded bytes (for Model Derivative, use version.id or version.derivativesId)',
      condition: { field: 'operation', value: 'upload_file' },
    },
    approximateNumberOfPages: {
      type: 'number',
      description: 'Approximate number of search result pages',
      condition: { field: 'operation', value: 'search_folder' },
    },
    hasMore: {
      type: 'boolean',
      description: 'Whether another page exists',
      condition: { field: 'operation', value: [...PAGED_OPERATIONS, 'search_folder'] },
    },
    nextPageNumber: {
      type: 'number',
      description: 'Page number to request next (null on the last page)',
      condition: { field: 'operation', value: [...PAGED_OPERATIONS, 'search_folder'] },
    },
    issues: {
      type: 'json',
      description:
        'Issues (id, displayId, title, description, status, issueSubtypeId, assignedTo, dueDate, customAttributes, placements, permittedStatuses, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    issue: {
      type: 'json',
      description:
        'The issue (id, displayId, title, description, status, issueTypeId, issueSubtypeId, assignedTo, assignedToType, dueDate, customAttributes, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    issueTypes: {
      type: 'json',
      description: 'Issue types (id, title, isActive, subtypes with id, title, code)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    attributeDefinitions: {
      type: 'json',
      description:
        'Issue custom attribute definitions (id, title, dataType, metadata.list.options)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    rootCauseCategories: {
      type: 'json',
      description: 'Root cause categories (id, title, isActive, rootCauses with id and title)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    comments: {
      type: 'json',
      description: 'Issue comments (id, body, createdAt, createdBy)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    comment: {
      type: 'json',
      description: 'The new comment (id, body, createdAt, createdBy)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    rfis: {
      type: 'json',
      description:
        'RFIs (id, customIdentifier, title, question, status, assignedTo, dueDate, officialResponse, priority, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    rfi: {
      type: 'json',
      description:
        'The RFI (id, customIdentifier, title, question, status, workflowType, assignedTo, dueDate, officialResponse, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    responses: {
      type: 'json',
      description: 'RFI responses (id, state, text, status, createdBy, onBehalf, createdAt, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    draftResponses: {
      type: 'json',
      description: 'RFI draft responses (id, state, text, status, createdBy, createdAt, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    rfiTypes: {
      type: 'json',
      description:
        'RFI types (id, name, wfType, status, isDefault, manager, projectReviewer, discipline, category, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    user: {
      type: 'json',
      description: 'The signed-in user for RFIs (id, name, role)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    workflow: {
      type: 'json',
      description: 'RFI workflow (type, roles)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    defaultRfiType: {
      type: 'string',
      description: 'Default RFI type ID',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    createRfi: {
      type: 'json',
      description:
        'Statuses the user can create RFIs in per workflow (wfUS, wfEU), with required and permitted attributes',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    attributeMappings: {
      type: 'json',
      description:
        'Custom attribute mappings (id, attributeDefinitionId, mappedItemType, mappedItemId, order)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    id: {
      type: 'string',
      description: 'Autodesk ID of the signed-in user',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    isProjectAdmin: {
      type: 'boolean',
      description: 'Whether the user is a project admin',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    permissionLevels: {
      type: 'json',
      description: 'Issue permission levels (create, read, write)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    newIssue: {
      type: 'json',
      description:
        'What the user may set on a new issue (permittedStatuses, permittedAttributes, permittedActions)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    packages: {
      type: 'json',
      description: 'Submittal packages (id, identifier, title, specId, specIdentifier, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    specs: {
      type: 'json',
      description: 'Submittal spec sections (id, identifier, title, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    submittalItems: {
      type: 'json',
      description:
        'Submittal items (id, identifier, title, specIdentifier, stateId, statusId, ballInCourtUsers, dueDate, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    submittalItem: {
      type: 'json',
      description:
        'The submittal item (id, identifier, title, description, stateId, statusId, ballInCourtUsers, dueDate, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    sheets: {
      type: 'json',
      description: 'Sheets (id, number, title, versionSet, isCurrent, tags, viewable, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    versionSets: {
      type: 'json',
      description: 'Version sets (id, name, issuanceDate, collection, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    exportId: {
      type: 'string',
      description: 'Sheet export job ID',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    status: {
      type: 'string',
      description: 'Sheet export status: processing, successful, failed',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    signedUrl: {
      type: 'string',
      description: 'Download URL of the exported PDF (valid one hour)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    exportError: {
      type: 'json',
      description: 'Export failure (code, title, detail)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    users: {
      type: 'json',
      description:
        'Project members (id, autodeskId, email, name, companyName, roles, accessLevels, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    companies: {
      type: 'json',
      description: 'Account companies (id, name, trade, addresses, erpId, ...)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    pagination: {
      type: 'json',
      description: 'Paging details (limit, offset, totalResults, nextUrl, previousUrl)',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
    nextOffset: {
      type: 'number',
      description: 'Offset of the next page, or null on the last',
      condition: { field: 'operation', value: FORMA_OPERATIONS },
    },
  },
  triggers: {
    enabled: true,
    available: [
      'autodesk_docs_version_added',
      'autodesk_docs_version_modified',
      'autodesk_docs_version_deleted',
      'autodesk_docs_version_moved',
      'autodesk_docs_version_copied',
      'autodesk_docs_folder_added',
      'autodesk_docs_folder_modified',
      'autodesk_docs_folder_moved',
      'autodesk_docs_folder_deleted',
      'autodesk_forma_issue_created',
      'autodesk_forma_issue_updated',
      'autodesk_forma_issue_deleted',
      'autodesk_forma_issue_restored',
    ],
  },
}
