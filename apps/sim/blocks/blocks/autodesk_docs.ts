import { AutodeskIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { blockFieldOrToolArg, mapperOperation, normalizeFileInput } from '@/blocks/utils'
import { getTrigger } from '@/triggers'

const HUB_OPERATIONS = ['get_hub', 'list_projects', 'get_project', 'list_top_folders']
const PROJECT_OPERATIONS = [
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

const HUB_FIELD = ['hubId', 'manualHubId']
const PROJECT_FIELD = ['projectId', 'manualProjectId']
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

export const AutodeskDocsBlock: BlockConfig = {
  type: 'autodesk_docs',
  name: 'Autodesk Docs',
  description: 'Browse, upload, and download files in ACC, BIM 360, and Fusion projects',
  longDescription:
    'Work with project files in Autodesk Docs (Autodesk Construction Cloud), BIM 360 Docs, Fusion Team, and other Autodesk hubs through the Data Management API: list and filter hubs (with their data center region), projects, and top folders; read folders, files, versions, and the folder holding a file or folder; list folder contents and search a folder tree by file type, name, or any attribute; create, rename, move, delete, and restore folders; upload a file as a new file or a new version; copy a file to another folder, or a version onto another file, in ACC and BIM 360; download any version as a file; and rename files outside ACC and BIM 360. Works with a user (3-legged) connection or an app-only credential; ACC and BIM 360 accounts must first add the app under Custom Integrations. App-only credentials reach ACC and BIM 360 hubs only: Fusion Team, BIM 360 Team, and A360 data needs a user connection.',
  docsLink: 'https://docs.sim.ai/integrations/autodesk_docs',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: AutodeskIcon,
  authMode: AuthMode.OAuth,
  preview: true,
  canvasPresentation: {
    defaultTitle: 'Autodesk Docs',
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
      ],
      value: () => 'list_folder_contents',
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
      id: 'hubId',
      title: 'Hub',
      type: 'project-selector',
      canonicalParamId: 'hubId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.hubs',
      placeholder: 'Select a hub',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: 'list_hubs', not: true },
      required: { field: 'operation', value: HUB_OPERATIONS },
    },
    {
      id: 'manualHubId',
      title: 'Hub ID',
      type: 'short-input',
      canonicalParamId: 'hubId',
      placeholder: 'e.g., b.1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_hubs', not: true },
      required: { field: 'operation', value: HUB_OPERATIONS },
    },
    {
      id: 'projectId',
      title: 'Project',
      type: 'project-selector',
      canonicalParamId: 'projectId',
      serviceId: 'autodesk',
      selectorKey: 'autodesk.projects',
      placeholder: 'Select a project',
      dependsOn: ['credential', 'hubId'],
      mode: 'basic',
      condition: { field: 'operation', value: PROJECT_OPERATIONS },
      required: { field: 'operation', value: PROJECT_OPERATIONS },
    },
    {
      id: 'manualProjectId',
      title: 'Project ID',
      type: 'short-input',
      canonicalParamId: 'projectId',
      placeholder: 'e.g., b.5c6d7e8f-9a0b-1c2d-3e4f-5a6b7c8d9e0f',
      mode: 'advanced',
      condition: { field: 'operation', value: PROJECT_OPERATIONS },
      required: { field: 'operation', value: PROJECT_OPERATIONS },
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
      placeholder: 'Autodesk user ID (app-only credentials only)',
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
    ],
    config: {
      tool: (params) => `autodesk_docs_${params.operation}`,
      params: (params, context?: BlockToolParamsContext) => {
        const operation = mapperOperation(params, context)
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
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Autodesk account or app credential' },
    hubId: { type: 'string', description: 'Hub ID (b. for ACC / BIM 360)' },
    projectId: { type: 'string', description: 'Project ID (b. for ACC / BIM 360)' },
    folderId: { type: 'string', description: 'Folder ID (URN)' },
    targetFolderId: {
      type: 'string',
      description: 'Folder to update or read the parent of (any folder ID)',
    },
    itemId: { type: 'string', description: 'Item (file) ID (lineage URN)' },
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
    userId: { type: 'string', description: 'Autodesk user ID to act as (x-user-id)' },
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
        'Projects (id, name, scopes, extensionType, projectType, hubId, rootFolderId, webViewUrl)',
      condition: { field: 'operation', value: 'list_projects' },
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
      description: 'Downloaded file',
      condition: { field: 'operation', value: 'download_file' },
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
    ],
  },
}
