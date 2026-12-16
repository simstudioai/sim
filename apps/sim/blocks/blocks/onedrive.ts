import { MicrosoftOneDriveIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import { mapperOperation, normalizeFileInput, toolCallArg } from '@/blocks/utils'
import { normalizeExcelValuesForToolParams } from '@/tools/onedrive/utils'

const UPLOAD_FILE_FIELD = ['file', 'fileReference'] as const
const UPLOAD_FOLDER_FIELD = ['uploadFolderSelector', 'uploadManualFolderId'] as const
const CREATE_FOLDER_PARENT_FIELD = [
  'createFolderParentSelector',
  'createFolderManualParentId',
] as const
const LIST_FOLDER_FIELD = ['listFolderSelector', 'listManualFolderId'] as const
const GET_ITEM_FIELD = ['getItemFileSelector', 'getItemManualFileId'] as const
const DOWNLOAD_FILE_FIELD = ['downloadFileSelector', 'downloadManualFileId'] as const
const MOVE_FILE_FIELD = ['moveFileSelector', 'moveManualFileId'] as const
const MOVE_DESTINATION_FIELD = [
  'moveDestinationFolderSelector',
  'moveDestinationManualFolderId',
] as const
const COPY_FILE_FIELD = ['copyFileSelector', 'copyManualFileId'] as const
const COPY_DESTINATION_FIELD = [
  'copyDestinationFolderSelector',
  'copyDestinationManualFolderId',
] as const
const SHARE_FILE_FIELD = ['shareLinkFileSelector', 'shareLinkManualFileId'] as const
const DELETE_FILE_FIELD = ['deleteFileSelector', 'deleteManualFileId'] as const
const ITEM_FILE_FIELD = ['itemFileSelector', 'itemManualFileId'] as const
const VERSIONED_FILE_FIELD = ['versionedFileSelector', 'versionedManualFileId'] as const

/** Selectors browse the drive named by Drive ID when one is set, and your own OneDrive otherwise. */
const SELECTOR_DEPENDS_ON = { all: ['credential'], any: ['credential', 'driveId'] }

/** Operations that act on a file or folder picked with the shared item selector. */
const ITEM_OPERATIONS = ['list_permissions', 'invite', 'remove_permission']

/** Operations that only apply to files (versions and check-out), picked with a files-only selector. */
const FILE_ONLY_OPERATIONS = ['list_versions', 'restore_version', 'checkout', 'checkin']

export const OneDriveBlock: BlockConfig = {
  type: 'onedrive',
  name: 'OneDrive',
  description:
    'Create, upload, download, search, move, copy, share, version, and track changes to files',
  authMode: AuthMode.OAuth,
  longDescription:
    'Create text and Excel files, upload files (including files over 250 MB), download files, list and search files, track changes, move or rename files, copy files and check copy progress, create sharing links, share with people and manage access, list and restore versions, check files out and in, and delete files or folders. Works on your own OneDrive, or on a shared drive or SharePoint library by drive ID.',
  docsLink: 'https://docs.sim.ai/integrations/onedrive',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: MicrosoftOneDriveIcon,
  canvasPresentation: {
    defaultTitle: 'OneDrive',
    sentences: {
      byOperation: {
        create_folder: [
          { text: 'Create folder', field: 'folderName', core: true },
          { text: 'in', field: CREATE_FOLDER_PARENT_FIELD },
        ],
        create_file: [
          { text: 'Create file', field: 'fileName', core: true },
          { text: 'in', field: UPLOAD_FOLDER_FIELD },
        ],
        upload: [
          { text: 'Upload', field: UPLOAD_FILE_FIELD, core: true },
          { text: 'to', field: UPLOAD_FOLDER_FIELD },
        ],
        download: [
          { text: 'Download', field: DOWNLOAD_FILE_FIELD, core: true },
          { text: ', saved as', field: 'downloadFileName' },
        ],
        list: [
          'List files and folders',
          { text: 'in', field: LIST_FOLDER_FIELD },
          { text: ', matching', field: 'query' },
        ],
        search: ['Search every folder', { text: 'for', field: 'query' }],
        get_item: [
          {
            text: 'Read metadata for',
            field: GET_ITEM_FIELD,
            core: true,
          },
        ],
        get_drive_info: ['Read drive details and storage quota'],
        move: [
          { text: 'Move', field: MOVE_FILE_FIELD, core: true },
          { text: 'into', field: MOVE_DESTINATION_FIELD },
          { text: ', renamed to', field: 'newName' },
        ],
        copy: [
          { text: 'Copy', field: COPY_FILE_FIELD, core: true },
          { text: 'into', field: COPY_DESTINATION_FIELD },
          { text: ', named', field: 'destinationFileName' },
        ],
        create_share_link: [
          { text: 'Share', field: SHARE_FILE_FIELD, core: true },
          { text: 'with a link set to', field: 'linkType' },
        ],
        delete: [{ text: 'Delete', field: DELETE_FILE_FIELD, core: true }],
        list_changes: ['List changes', { text: 'since', field: 'changeToken' }],
        get_copy_status: [{ text: 'Check copy progress for', field: 'monitorUrl', core: true }],
        list_versions: [{ text: 'List versions of', field: VERSIONED_FILE_FIELD, core: true }],
        restore_version: [
          { text: 'Restore version', field: 'versionId', core: true },
          { text: 'of', field: VERSIONED_FILE_FIELD, core: true },
        ],
        list_permissions: [{ text: 'List who can access', field: ITEM_FILE_FIELD, core: true }],
        invite: [
          { text: 'Share', field: ITEM_FILE_FIELD, core: true },
          { text: 'with', field: 'recipients', core: true },
        ],
        remove_permission: [
          { text: 'Remove permission', field: 'permissionId', core: true },
          { text: 'from', field: ITEM_FILE_FIELD, core: true },
        ],
        checkout: [{ text: 'Check out', field: VERSIONED_FILE_FIELD, core: true }],
        checkin: [{ text: 'Check in', field: VERSIONED_FILE_FIELD, core: true }],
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
        { label: 'Create Folder', id: 'create_folder' },
        { label: 'Create File', id: 'create_file' },
        { label: 'Upload File', id: 'upload' },
        { label: 'Download File', id: 'download' },
        { label: 'List Files', id: 'list' },
        { label: 'Search Files', id: 'search' },
        { label: 'Get Item Info', id: 'get_item' },
        { label: 'Get Drive Info', id: 'get_drive_info' },
        { label: 'Move/Rename File', id: 'move' },
        { label: 'Copy File', id: 'copy' },
        { label: 'Create Sharing Link', id: 'create_share_link' },
        { label: 'Delete File', id: 'delete' },
        { label: 'List Changes', id: 'list_changes' },
        { label: 'Get Copy Status', id: 'get_copy_status' },
        { label: 'List Versions', id: 'list_versions' },
        { label: 'Restore Version', id: 'restore_version' },
        { label: 'List Permissions', id: 'list_permissions' },
        { label: 'Share with People', id: 'invite' },
        { label: 'Remove Permission', id: 'remove_permission' },
        { label: 'Check Out File', id: 'checkout' },
        { label: 'Check In File', id: 'checkin' },
      ],
      value: () => 'list',
    },
    // One Drive Credentials
    {
      id: 'credential',
      title: 'Microsoft Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'onedrive',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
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
      id: 'driveId',
      title: 'Drive ID',
      type: 'short-input',
      placeholder: 'Leave empty for your own OneDrive',
      description:
        'A shared drive or SharePoint library. Accounts connected before shared drives were supported must reconnect',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_copy_status', not: true },
    },
    // Create File Fields
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Name of the file',
      condition: { field: 'operation', value: ['create_file', 'upload'] },
      required: true,
    },
    // File Type selector for create_file operation
    {
      id: 'mimeType',
      title: 'File Type',
      type: 'dropdown',
      options: [
        { label: 'Text File (.txt)', id: 'text/plain' },
        {
          label: 'Excel File (.xlsx)',
          id: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      ],
      placeholder: 'Select file type',
      condition: { field: 'operation', value: 'create_file' },
      required: true,
      value: () => 'text/plain',
    },
    // Excel values input when creating an .xlsx file
    {
      id: 'values',
      title: 'Values',
      type: 'code',
      language: 'json',
      generationType: 'json-object',
      placeholder: 'Enter a JSON array of rows (e.g., [["A1","B1"],["A2","B2"]])',
      condition: {
        field: 'operation',
        value: 'create_file',
        and: {
          field: 'mimeType',
          value: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate a JSON array of arrays that can be written directly into an Excel worksheet.',
        placeholder: 'Describe the table you want to generate...',
        generationType: 'json-object',
      },
      required: false,
    },
    // File upload (basic mode)
    {
      id: 'file',
      title: 'File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload a file',
      condition: { field: 'operation', value: 'upload' },
      mode: 'basic',
      multiple: false,
      required: false,
    },
    // Variable reference (advanced mode)
    {
      id: 'fileReference',
      title: 'File',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference file from previous block (e.g., {{block_1.file}})',
      condition: { field: 'operation', value: 'upload' },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'content',
      title: 'Text Content',
      type: 'long-input',
      placeholder: 'Text content for the file',
      condition: {
        field: 'operation',
        value: 'create_file',
        and: {
          field: 'mimeType',
          value: 'text/plain',
        },
      },
      required: true,
    },

    {
      id: 'uploadFolderSelector',
      title: 'Select Parent Folder',
      type: 'file-selector',
      canonicalParamId: 'uploadFolderId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.folders',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'application/vnd.microsoft.graph.folder',
      placeholder: 'Select a parent folder',
      dependsOn: SELECTOR_DEPENDS_ON,
      mode: 'basic',
      condition: { field: 'operation', value: ['create_file', 'upload'] },
    },
    {
      id: 'uploadManualFolderId',
      title: 'Parent Folder ID',
      type: 'short-input',
      canonicalParamId: 'uploadFolderId',
      placeholder: 'Enter parent folder ID (leave empty for root folder)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_file', 'upload'] },
    },
    {
      id: 'conflictBehavior',
      title: 'If File Exists',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Replace existing file', id: 'replace' },
        { label: 'Keep both (rename new file)', id: 'rename' },
        { label: 'Fail', id: 'fail' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_file', 'upload'] },
    },
    {
      id: 'folderName',
      title: 'Folder Name',
      type: 'short-input',
      placeholder: 'Name for the new folder',
      condition: { field: 'operation', value: 'create_folder' },
    },
    {
      id: 'createFolderParentSelector',
      title: 'Select Parent Folder',
      type: 'file-selector',
      canonicalParamId: 'createFolderParentId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.folders',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'application/vnd.microsoft.graph.folder',
      placeholder: 'Select a parent folder',
      dependsOn: SELECTOR_DEPENDS_ON,
      mode: 'basic',
      condition: { field: 'operation', value: 'create_folder' },
    },
    // Manual Folder ID input (advanced mode)
    {
      id: 'createFolderManualParentId',
      title: 'Parent Folder ID',
      type: 'short-input',
      canonicalParamId: 'createFolderParentId',
      placeholder: 'Enter parent folder ID (leave empty for root folder)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_folder' },
    },
    // List Fields - Folder Selector (basic mode)
    {
      id: 'listFolderSelector',
      title: 'Select Folder',
      type: 'file-selector',
      canonicalParamId: 'listFolderId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.folders',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'application/vnd.microsoft.graph.folder',
      placeholder: 'Select a folder to list files from',
      dependsOn: SELECTOR_DEPENDS_ON,
      mode: 'basic',
      condition: { field: 'operation', value: 'list' },
    },
    // Manual Folder ID input (advanced mode)
    {
      id: 'listManualFolderId',
      title: 'Folder ID',
      type: 'short-input',
      canonicalParamId: 'listFolderId',
      placeholder: 'Enter folder ID (leave empty for root folder)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Search for specific files (in List Files: name starts with)',
      condition: { field: 'operation', value: ['list', 'search'] },
    },
    {
      id: 'pageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of results per page (Graph default: 200)',
      condition: { field: 'operation', value: ['list', 'search', 'list_changes'] },
    },
    {
      id: 'orderBy',
      title: 'Sort By',
      type: 'short-input',
      placeholder: 'e.g., name, lastModifiedDateTime desc',
      mode: 'advanced',
      condition: { field: 'operation', value: ['list', 'search'] },
    },
    {
      id: 'pageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Continuation URL from a previous response (nextPageToken)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['list', 'search', 'list_versions', 'list_permissions'],
      },
    },
    // Get Item Info Fields - File Selector (basic mode)
    {
      id: 'getItemFileSelector',
      title: 'Select File or Folder',
      type: 'file-selector',
      canonicalParamId: 'getItemFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      placeholder: 'Select a file or folder (leave empty for the drive root)',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: 'get_item' },
    },
    {
      id: 'getItemManualFileId',
      title: 'File or Folder ID',
      type: 'short-input',
      canonicalParamId: 'getItemFileId',
      placeholder: 'Enter file or folder ID (leave empty for the drive root)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_item' },
    },
    // Download File Fields - File Selector (basic mode)
    {
      id: 'downloadFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'downloadFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'file', // Exclude folders, show only files
      placeholder: 'Select a file to download',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: 'download' },
      required: true,
    },
    // Manual File ID input (advanced mode)
    {
      id: 'downloadManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'downloadFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'download' },
      required: true,
    },
    {
      id: 'downloadFileName',
      title: 'File Name Override',
      type: 'short-input',
      placeholder: 'Optional: Override the filename',
      condition: { field: 'operation', value: 'download' },
    },
    // Move/Rename File Fields - File Selector (basic mode)
    {
      id: 'moveFileSelector',
      title: 'Select File or Folder to Move',
      canvasNoun: 'a file or folder',
      type: 'file-selector',
      canonicalParamId: 'moveFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      placeholder: 'Select a file or folder to move or rename',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: 'move' },
      required: true,
    },
    {
      id: 'moveManualFileId',
      title: 'File or Folder ID',
      type: 'short-input',
      canonicalParamId: 'moveFileId',
      placeholder: 'Enter file or folder ID to move or rename',
      mode: 'advanced',
      condition: { field: 'operation', value: 'move' },
      required: true,
    },
    {
      id: 'moveDestinationFolderSelector',
      title: 'Select Destination Folder',
      type: 'file-selector',
      canonicalParamId: 'moveDestinationFolderId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.folders',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'application/vnd.microsoft.graph.folder',
      placeholder: 'Select a destination folder (leave empty to only rename)',
      dependsOn: SELECTOR_DEPENDS_ON,
      mode: 'basic',
      condition: { field: 'operation', value: 'move' },
    },
    {
      id: 'moveDestinationManualFolderId',
      title: 'Destination Folder ID',
      type: 'short-input',
      canonicalParamId: 'moveDestinationFolderId',
      placeholder: 'Enter destination folder ID (leave empty to only rename)',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'move' },
    },
    {
      id: 'newName',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'New name for the file or folder (leave empty to only move)',
      condition: { field: 'operation', value: 'move' },
    },
    // Copy File Fields - File Selector (basic mode)
    {
      id: 'copyFileSelector',
      title: 'Select File or Folder to Copy',
      canvasNoun: 'a file or folder',
      type: 'file-selector',
      canonicalParamId: 'copyFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      placeholder: 'Select a file or folder to copy',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: 'copy' },
      required: true,
    },
    {
      id: 'copyManualFileId',
      title: 'File or Folder ID',
      type: 'short-input',
      canonicalParamId: 'copyFileId',
      placeholder: 'Enter file or folder ID to copy',
      mode: 'advanced',
      condition: { field: 'operation', value: 'copy' },
      required: true,
    },
    {
      id: 'copyDestinationFolderSelector',
      title: 'Select Destination Folder',
      type: 'file-selector',
      canonicalParamId: 'copyDestinationFolderId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.folders',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'application/vnd.microsoft.graph.folder',
      placeholder: 'Select a destination folder',
      dependsOn: SELECTOR_DEPENDS_ON,
      mode: 'basic',
      condition: { field: 'operation', value: 'copy' },
      required: true,
    },
    {
      id: 'copyDestinationManualFolderId',
      title: 'Destination Folder ID',
      type: 'short-input',
      canonicalParamId: 'copyDestinationFolderId',
      placeholder: 'Enter destination folder ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: 'copy' },
      required: true,
    },
    {
      id: 'destinationFileName',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'Optional name for the copy (defaults to the original name)',
      condition: { field: 'operation', value: 'copy' },
    },
    {
      id: 'destinationDriveId',
      title: 'Destination Drive ID',
      type: 'short-input',
      placeholder: 'Leave empty to copy within the same drive',
      mode: 'advanced',
      condition: { field: 'operation', value: 'copy' },
    },
    // Create Sharing Link Fields - File Selector (basic mode)
    {
      id: 'shareLinkFileSelector',
      title: 'Select File or Folder to Share',
      canvasNoun: 'a file or folder',
      type: 'file-selector',
      canonicalParamId: 'shareLinkFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      placeholder: 'Select a file or folder to share',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: 'create_share_link' },
      required: true,
    },
    {
      id: 'shareLinkManualFileId',
      title: 'File or Folder ID',
      type: 'short-input',
      canonicalParamId: 'shareLinkFileId',
      placeholder: 'Enter file or folder ID to share',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_share_link' },
      required: true,
    },
    {
      id: 'linkType',
      title: 'Link Type',
      type: 'dropdown',
      options: [
        { label: 'View (read-only)', id: 'view' },
        { label: 'Edit (read-write)', id: 'edit' },
        { label: 'Embed (OneDrive personal only)', id: 'embed' },
      ],
      placeholder: 'Select link type',
      condition: { field: 'operation', value: 'create_share_link' },
      required: true,
      value: () => 'view',
    },
    {
      id: 'linkScope',
      title: 'Link Scope',
      type: 'dropdown',
      options: [
        { label: 'Anyone with the link', id: 'anonymous' },
        { label: 'People in my organization (work or school only)', id: 'organization' },
        { label: 'Specific people', id: 'users' },
      ],
      fillWhenShown: 'anonymous',
      placeholder: 'Select who can use the link',
      condition: { field: 'operation', value: 'create_share_link' },
    },
    {
      id: 'expirationDateTime',
      title: 'Link Expiration',
      type: 'short-input',
      placeholder: '2026-12-31T23:59:59Z (leave empty for no expiration)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_share_link', 'invite'] },
      wandConfig: {
        enabled: true,
        prompt:
          'Generate an ISO 8601 UTC timestamp in yyyy-MM-ddTHH:mm:ssZ format for when the sharing link should expire, based on the user description. Return ONLY the timestamp string.',
        placeholder: 'Describe when the link should expire (e.g., "in 7 days")...',
        generationType: 'timestamp',
      },
    },
    // Delete File Fields - File Selector (basic mode)
    {
      id: 'deleteFileSelector',
      title: 'Select File to Delete',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'deleteFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'file', // Exclude folders, show only files
      placeholder: 'Select a file to delete',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: 'delete' },
      required: true,
    },
    // Manual File ID input (advanced mode)
    {
      id: 'deleteManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'deleteFileId',
      placeholder: 'Enter file or folder ID to delete',
      mode: 'advanced',
      condition: { field: 'operation', value: 'delete' },
      required: true,
    },
    {
      id: 'itemFileSelector',
      title: 'Select File or Folder',
      canvasNoun: 'a file or folder',
      type: 'file-selector',
      canonicalParamId: 'itemFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      placeholder: 'Select a file or folder',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: ITEM_OPERATIONS },
      required: true,
    },
    {
      id: 'itemManualFileId',
      title: 'File or Folder ID',
      type: 'short-input',
      canonicalParamId: 'itemFileId',
      placeholder: 'Enter file or folder ID',
      mode: 'advanced',
      condition: { field: 'operation', value: ITEM_OPERATIONS },
      required: true,
    },
    {
      id: 'versionedFileSelector',
      title: 'Select File',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'versionedFileId',
      serviceId: 'onedrive',
      selectorKey: 'onedrive.files',
      requiredScopes: getDefaultToolScopesForProvider('onedrive'),
      mimeType: 'file',
      placeholder: 'Select a file',
      mode: 'basic',
      dependsOn: SELECTOR_DEPENDS_ON,
      condition: { field: 'operation', value: FILE_ONLY_OPERATIONS },
      required: true,
    },
    {
      id: 'versionedManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'versionedFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: FILE_ONLY_OPERATIONS },
      required: true,
    },
    {
      id: 'changeToken',
      title: 'Change Token',
      type: 'short-input',
      placeholder: 'deltaLink from the last run, "latest", or empty for everything',
      condition: { field: 'operation', value: 'list_changes' },
    },
    {
      id: 'monitorUrl',
      title: 'Monitor URL',
      type: 'short-input',
      placeholder: 'monitorUrl from Copy File (e.g., {{onedrive_1.monitorUrl}})',
      condition: { field: 'operation', value: 'get_copy_status' },
      required: true,
    },
    {
      id: 'versionId',
      title: 'Version ID',
      type: 'short-input',
      placeholder: 'Version ID from List Versions',
      condition: { field: 'operation', value: 'restore_version' },
      required: true,
    },
    {
      id: 'recipients',
      title: 'Recipients',
      type: 'short-input',
      placeholder: 'Email addresses, separated by commas',
      condition: { field: 'operation', value: 'invite' },
      required: true,
    },
    {
      id: 'roles',
      title: 'Access',
      type: 'dropdown',
      options: [
        { label: 'Can view', id: 'read' },
        { label: 'Can edit', id: 'write' },
      ],
      value: () => 'read',
      condition: { field: 'operation', value: 'invite' },
    },
    {
      id: 'sendInvitation',
      title: 'Email an Invitation',
      type: 'switch',
      defaultValue: true,
      condition: { field: 'operation', value: 'invite' },
    },
    {
      id: 'requireSignIn',
      title: 'Require Sign-In',
      type: 'switch',
      defaultValue: true,
      mode: 'advanced',
      condition: { field: 'operation', value: 'invite' },
    },
    {
      id: 'message',
      title: 'Message',
      type: 'long-input',
      placeholder: 'Optional message for the invitation',
      condition: { field: 'operation', value: 'invite' },
    },
    {
      id: 'permissionId',
      title: 'Permission ID',
      type: 'short-input',
      placeholder: 'Permission ID from List Permissions',
      condition: { field: 'operation', value: 'remove_permission' },
      required: true,
    },
    {
      id: 'comment',
      title: 'Check-in Comment',
      type: 'short-input',
      placeholder: 'Optional comment saved with the version',
      condition: { field: 'operation', value: 'checkin' },
    },
    {
      id: 'checkInAs',
      title: 'Check In As',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Published', id: 'published' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'checkin' },
    },
  ],
  tools: {
    access: [
      'onedrive_upload',
      'onedrive_create_folder',
      'onedrive_download',
      'onedrive_list',
      'onedrive_search',
      'onedrive_get_item',
      'onedrive_get_drive_info',
      'onedrive_move',
      'onedrive_copy',
      'onedrive_create_share_link',
      'onedrive_delete',
      'onedrive_list_changes',
      'onedrive_get_copy_status',
      'onedrive_list_versions',
      'onedrive_restore_version',
      'onedrive_list_permissions',
      'onedrive_invite',
      'onedrive_remove_permission',
      'onedrive_checkout',
      'onedrive_checkin',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'create_file':
          case 'upload':
            return 'onedrive_upload'
          case 'create_folder':
            return 'onedrive_create_folder'
          case 'download':
            return 'onedrive_download'
          case 'list':
            return 'onedrive_list'
          case 'search':
            return 'onedrive_search'
          case 'get_item':
            return 'onedrive_get_item'
          case 'get_drive_info':
            return 'onedrive_get_drive_info'
          case 'move':
            return 'onedrive_move'
          case 'copy':
            return 'onedrive_copy'
          case 'create_share_link':
            return 'onedrive_create_share_link'
          case 'delete':
            return 'onedrive_delete'
          case 'list_changes':
          case 'get_copy_status':
          case 'list_versions':
          case 'restore_version':
          case 'list_permissions':
          case 'invite':
          case 'remove_permission':
          case 'checkout':
          case 'checkin':
            return `onedrive_${params.operation}`
          default:
            throw new Error(`Invalid OneDrive operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const {
          oauthCredential,
          // Folder canonical params (per-operation)
          uploadFolderId,
          createFolderParentId,
          listFolderId,
          moveDestinationFolderId,
          copyDestinationFolderId,
          // File canonical params (per-operation)
          downloadFileId,
          deleteFileId,
          moveFileId,
          copyFileId,
          shareLinkFileId,
          getItemFileId,
          itemFileId,
          versionedFileId,
          mimeType,
          values,
          downloadFileName,
          file,
          ...rest
        } = params

        let normalizedValues: ReturnType<typeof normalizeExcelValuesForToolParams>
        if (values !== undefined) {
          normalizedValues = normalizeExcelValuesForToolParams(values)
        }

        // Normalize file input from the canonical param
        const normalizedFile = normalizeFileInput(file, { single: true })

        // Resolve folderId based on operation
        let resolvedFolderId: string | undefined
        switch (operation) {
          case 'create_file':
          case 'upload':
            resolvedFolderId = uploadFolderId?.trim() || undefined
            break
          case 'create_folder':
            resolvedFolderId = createFolderParentId?.trim() || undefined
            break
          case 'list':
            resolvedFolderId = listFolderId?.trim() || undefined
            break
        }

        // Resolve fileId based on operation
        let resolvedFileId: string | undefined
        switch (operation) {
          case 'download':
            resolvedFileId = downloadFileId?.trim() || undefined
            break
          case 'delete':
            resolvedFileId = deleteFileId?.trim() || undefined
            break
          case 'move':
            resolvedFileId = moveFileId?.trim() || undefined
            break
          case 'copy':
            resolvedFileId = copyFileId?.trim() || undefined
            break
          case 'create_share_link':
            resolvedFileId = shareLinkFileId?.trim() || undefined
            break
          case 'get_item':
            resolvedFileId = getItemFileId?.trim() || undefined
            break
          default:
            if (ITEM_OPERATIONS.includes(operation)) {
              resolvedFileId = itemFileId?.trim() || undefined
            } else if (FILE_ONLY_OPERATIONS.includes(operation)) {
              resolvedFileId = versionedFileId?.trim() || undefined
            }
        }

        // Resolve destinationFolderId based on operation
        let resolvedDestinationFolderId: string | undefined
        switch (operation) {
          case 'move':
            resolvedDestinationFolderId = moveDestinationFolderId?.trim() || undefined
            break
          case 'copy':
            resolvedDestinationFolderId = copyDestinationFolderId?.trim() || undefined
            break
        }

        return {
          oauthCredential,
          ...rest,
          values: normalizedValues,
          file: normalizedFile,
          folderId: resolvedFolderId ?? toolCallArg(context, rest.folderId),
          fileId: resolvedFileId ?? toolCallArg(context, rest.fileId),
          destinationFolderId:
            resolvedDestinationFolderId ?? toolCallArg(context, rest.destinationFolderId),
          pageSize: rest.pageSize ? Number.parseInt(rest.pageSize as string, 10) : undefined,
          mimeType: mimeType,
          conflictBehavior: rest.conflictBehavior || undefined,
          orderBy: rest.orderBy?.trim() || undefined,
          expirationDateTime: rest.expirationDateTime?.trim() || undefined,
          driveId: rest.driveId?.trim() || undefined,
          destinationDriveId: rest.destinationDriveId?.trim() || undefined,
          ...(downloadFileName && { fileName: downloadFileName }),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Microsoft account credential' },
    // Upload and Create operation inputs
    fileName: { type: 'string', description: 'File name' },
    file: { type: 'json', description: 'File to upload (UserFile object)' },
    content: { type: 'string', description: 'Text content to upload' },
    mimeType: { type: 'string', description: 'MIME type of file to create' },
    values: { type: 'json', description: 'Cell values for new Excel as JSON' },
    conflictBehavior: {
      type: 'string',
      description: 'Name-conflict behavior for upload/create file: replace, rename, or fail',
    },
    // Folder canonical params (per-operation)
    uploadFolderId: { type: 'string', description: 'Parent folder for upload/create file' },
    createFolderParentId: { type: 'string', description: 'Parent folder for create folder' },
    listFolderId: { type: 'string', description: 'Folder to list files from' },
    // File canonical params (per-operation)
    downloadFileId: { type: 'string', description: 'File to download' },
    deleteFileId: { type: 'string', description: 'File to delete' },
    downloadFileName: { type: 'string', description: 'File name override for download' },
    folderName: { type: 'string', description: 'Folder name for create_folder' },
    // List / Search operation inputs
    query: { type: 'string', description: 'Search query' },
    pageSize: { type: 'number', description: 'Results per page' },
    orderBy: { type: 'string', description: 'OData $orderby expression for list or search' },
    pageToken: {
      type: 'string',
      description: 'Continuation URL for the next page of list or search results',
    },
    // Move operation inputs
    moveFileId: { type: 'string', description: 'File or folder to move or rename' },
    moveDestinationFolderId: { type: 'string', description: 'Destination folder for move' },
    newName: { type: 'string', description: 'New name for move/rename' },
    // Copy operation inputs
    copyFileId: { type: 'string', description: 'File or folder to copy' },
    copyDestinationFolderId: { type: 'string', description: 'Destination folder for copy' },
    destinationFileName: { type: 'string', description: 'Optional name for the copy' },
    // Create sharing link operation inputs
    shareLinkFileId: { type: 'string', description: 'File or folder to share' },
    linkType: { type: 'string', description: 'Type of sharing link: view, edit, or embed' },
    linkScope: {
      type: 'string',
      description: 'Who can use the link: anonymous, organization, or users',
    },
    expirationDateTime: {
      type: 'string',
      description: 'Sharing link expiration (yyyy-MM-ddTHH:mm:ssZ)',
    },
    // Get item operation inputs
    getItemFileId: {
      type: 'string',
      description: 'File or folder to retrieve metadata for (empty for drive root)',
    },
    driveId: {
      type: 'string',
      description: 'Drive to use (shared drive or SharePoint library); empty for your own OneDrive',
    },
    destinationDriveId: {
      type: 'string',
      description: 'Drive holding the copy destination folder, when different',
    },
    itemFileId: {
      type: 'string',
      description: 'File or folder for listing, granting, or removing access',
    },
    versionedFileId: {
      type: 'string',
      description: 'File for versions, check-out, and check-in',
    },
    changeToken: {
      type: 'string',
      description: 'deltaLink or nextPageToken from a previous List Changes run, or "latest"',
    },
    monitorUrl: { type: 'string', description: 'monitorUrl returned by Copy File' },
    versionId: { type: 'string', description: 'Version to restore' },
    recipients: { type: 'string', description: 'Comma-separated emails to share with' },
    roles: { type: 'string', description: 'Access to grant: read or write' },
    sendInvitation: { type: 'boolean', description: 'Whether to email an invitation' },
    requireSignIn: { type: 'boolean', description: 'Whether recipients must sign in' },
    message: { type: 'string', description: 'Invitation message' },
    permissionId: { type: 'string', description: 'Permission to remove' },
    comment: { type: 'string', description: 'Check-in comment' },
    checkInAs: { type: 'string', description: 'Set to published to publish on check-in' },
  },
  outputs: {
    success: { type: 'boolean', description: 'Whether the operation was successful' },
    deleted: { type: 'boolean', description: 'Whether the file was deleted' },
    fileId: {
      type: 'string',
      description:
        'The ID of the item that was deleted, restored, checked out or in, or had a permission removed',
    },
    file: {
      type: 'file',
      description:
        'The OneDrive file object (id, name, mimeType, webViewLink, size, createdTime, modifiedTime, parents, isFolder, childCount, eTag, parentReference {id, driveId, driveType, name, path, siteId}, createdBy {id, displayName}, lastModifiedBy {id, displayName})',
    },
    files: {
      type: 'json',
      description:
        'OneDrive file objects ([{id, name, mimeType, webViewLink, webContentLink, size, createdTime, modifiedTime, parents, isFolder, childCount, description, eTag, parentReference, createdBy, lastModifiedBy}])',
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for retrieving the next page of list/search results, if any',
    },
    sourceFileId: {
      type: 'string',
      description: 'The ID of the file or folder that was copied',
    },
    name: {
      type: 'string',
      description: 'The requested name for the copy, if provided',
    },
    monitorUrl: {
      type: 'string',
      description: 'URL to poll for the status of an asynchronous copy operation',
    },
    link: {
      type: 'json',
      description:
        'The created sharing link (type, scope, webUrl, webHtml, permissionId, roles, hasPassword, expirationDateTime)',
    },
    driveId: { type: 'string', description: 'The ID of the drive' },
    driveType: {
      type: 'string',
      description: 'The type of drive (e.g., "personal", "business")',
    },
    webUrl: { type: 'string', description: 'URL to the drive in the browser' },
    owner: { type: 'string', description: 'Display name of the drive owner' },
    quota: {
      type: 'json',
      description: 'Drive storage quota information (total, used, remaining, deleted, state)',
    },
    items: {
      type: 'json',
      description:
        'Changed items from List Changes (file objects plus deleted: true for removed items)',
    },
    deltaLink: {
      type: 'string',
      description: 'Token to pass as the change token on the next List Changes run',
    },
    versions: {
      type: 'json',
      description:
        'File versions, newest first ([{id, lastModifiedDateTime, size, lastModifiedBy}])',
    },
    permissions: {
      type: 'json',
      description:
        'Permissions ([{id, roles, linkType, linkScope, linkWebUrl, grantedTo, grantedToEmail, grantedToIdentities, invitationEmail, inheritedFromId, expirationDateTime, hasPassword, error}])',
    },
    status: { type: 'string', description: 'Copy status (inProgress, completed, failed, ...)' },
    percentageComplete: { type: 'number', description: 'Copy progress, 0-100' },
    resourceId: { type: 'string', description: 'ID of the new copy, once completed' },
    failureReason: { type: 'string', description: 'Why the copy failed, if it did' },
    done: {
      type: 'boolean',
      description: 'Whether a restore, permission removal, check-out, or check-in succeeded',
    },
  },
}

export const OneDriveBlockMeta = {
  tags: ['microsoft-365', 'cloud', 'document-processing'],
  url: 'https://www.microsoft.com/microsoft-365/onedrive',
  templates: [
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive contract intake',
      prompt:
        'Create a scheduled workflow that polls a OneDrive intake folder for new contract PDFs, extracts clauses with Reducto, writes the structured terms to a table, and pings legal in Teams.',
      modules: ['scheduled', 'files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'automation'],
      alsoIntegrations: ['reducto', 'microsoft_teams'],
    },
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive sharing audit',
      prompt:
        'Build a scheduled weekly workflow that lists OneDrive files shared externally, flags ones above a sensitivity score, and writes a security review report.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
    },
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive to knowledge base sync',
      prompt:
        'Create a workflow that mirrors OneDrive folders into a knowledge base, chunks and embeds new content on change, and removes deleted files so retrieval stays accurate.',
      modules: ['knowledge-base', 'files', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['research', 'sync'],
    },
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive backup verifier',
      prompt:
        'Build a scheduled workflow that verifies OneDrive backups by sampling files and comparing checksums against the originating SharePoint copy, writing the report to an SRE table.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['devops', 'enterprise'],
      alsoIntegrations: ['sharepoint'],
    },
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive retention cleaner',
      prompt:
        'Create a scheduled workflow that finds OneDrive files older than the retention horizon, requires manager approval through Teams, and archives or deletes per the policy.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
      alsoIntegrations: ['microsoft_teams'],
    },
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive Excel-pipeline opener',
      prompt:
        'Build a scheduled workflow that polls OneDrive for new Excel data drops, normalizes each, writes to a downstream table, and emails the analyst that the latest file is ready.',
      modules: ['scheduled', 'files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['analysis', 'sync'],
      alsoIntegrations: ['microsoft_excel', 'gmail'],
    },
    {
      icon: MicrosoftOneDriveIcon,
      title: 'OneDrive new-hire kit deployer',
      prompt:
        'Create a workflow triggered by a Workday new hire that creates a OneDrive new-hire folder, uploads the standard onboarding documents into it, and writes the folder link into the onboarding tracker.',
      modules: ['files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
      alsoIntegrations: ['workday'],
    },
  ],
  skills: [
    {
      name: 'upload-file-to-folder',
      description: 'Upload a file to a specific OneDrive folder, creating the folder if needed.',
      content:
        '# Upload File to Folder\n\nPlace a file into the right OneDrive folder.\n\n## Steps\n1. Use List Files to confirm the destination folder exists; if not, run Create Folder.\n2. Run Upload File with the file content and the target folder.\n3. Use a clear, consistent filename so the document is easy to find later.\n\n## Output\nConfirm the uploaded file name, its folder, and the file id or link.',
    },
    {
      name: 'find-and-download-file',
      description: 'Locate a file in OneDrive by name and download its contents.',
      content:
        '# Find and Download File\n\nRetrieve a file from OneDrive for processing.\n\n## Steps\n1. Run List Files in the likely folder to find the file and its id.\n2. Run Download File with the matched file id.\n3. Pass the downloaded content to the next step, such as a parser or summarizer.\n\n## Output\nConfirm the file downloaded with its name and size, and hand off the content.',
    },
    {
      name: 'save-generated-document',
      description:
        'Create a new text or document file in OneDrive from generated content, in the right folder.',
      content:
        '# Save Generated Document\n\nWrite generated content, such as a report or notes, into OneDrive as a new file.\n\n## Steps\n1. Use List Files to confirm the destination folder exists; if not, run Create Folder.\n2. Compose the document content and choose a clear filename and type.\n3. Run Create File with the content, filename, and target folder.\n\n## Output\nConfirm the created file name, its folder, and the file id or link.',
    },
  ],
} as const satisfies BlockMeta
