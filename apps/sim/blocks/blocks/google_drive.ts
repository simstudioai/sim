import { BookOpen } from '@sim/emcn/icons'
import { GoogleDriveIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  isToolCall,
  mapperOperation,
  normalizeFileInput,
  parseOptionalBooleanInput,
  SERVICE_ACCOUNT_SUBBLOCKS,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/**
 * Destination folder for both file-creating operations, the one canonical pair
 * shared across operations here. Listing both members keeps the sentence alive
 * for an advanced-mode user, who has only the manual id filled.
 */
const UPLOAD_FOLDER_FIELD = ['uploadFolderSelector', 'uploadManualFolderId'] as const

/** The folder the poller watches — the trigger's own canonical pair. */
const TRIGGER_FOLDER_FIELD = ['folderId', 'manualFolderId'] as const

export const GoogleDriveBlock: BlockConfig = {
  type: 'google_drive',
  name: 'Google Drive',
  description: 'Manage files, folders, and permissions',
  authMode: AuthMode.OAuth,
  longDescription:
    'Create, upload, download, export, copy, move, delete, or share files and folders, and manage their metadata and permissions.',
  docsLink: 'https://docs.sim.ai/integrations/google_drive',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: GoogleDriveIcon,
  canvasPresentation: {
    defaultTitle: 'Google Drive',
    triggerSentences: {
      default: [
        'Run on a file change',
        { text: 'in', field: TRIGGER_FOLDER_FIELD, core: true },
        { text: ', for', field: 'mimeTypeFilter' },
        { text: ', limited to', field: 'eventTypeFilter' },
      ],
    },
    sentences: {
      byOperation: {
        list: [
          'List files',
          { text: 'in', field: ['listFolderSelector', 'listManualFolderId'] },
          { text: ', matching', field: 'query' },
        ],
        search: [
          { text: 'Search files matching', field: 'searchQuery', core: true },
          { text: ', up to', field: 'searchPageSize', after: 'results' },
        ],
        get_file: [
          {
            text: 'Read metadata for',
            field: ['getFileSelector', 'getManualFileId'],
            core: true,
          },
        ],
        get_content: [
          {
            text: 'Read the contents of',
            field: ['getContentFileSelector', 'getContentManualFileId'],
            core: true,
          },
        ],
        create_folder: [
          { text: 'Create folder', field: 'fileName', core: true },
          { text: 'in', field: ['createFolderParentSelector', 'createFolderManualParentId'] },
        ],
        create_file: [
          { text: 'Create file', field: 'fileName', core: true },
          { text: 'in', field: UPLOAD_FOLDER_FIELD },
        ],
        upload: [
          { text: 'Upload', field: ['fileUpload', 'file'], core: true },
          { text: 'to', field: UPLOAD_FOLDER_FIELD },
          { text: ', named', field: 'fileName' },
        ],
        download: [
          {
            text: 'Download',
            field: ['downloadFileSelector', 'downloadManualFileId'],
            core: true,
          },
        ],
        copy: [
          { text: 'Copy', field: ['copyFileSelector', 'copyManualFileId'], core: true },
          { text: 'to', field: ['copyDestFolderSelector', 'copyManualDestFolderId'] },
          { text: ', named', field: 'newName' },
        ],
        move: [
          { text: 'Move', field: ['moveFileSelector', 'moveManualFileId'], core: true },
          { text: 'to', field: ['moveDestFolderSelector', 'moveManualDestFolderId'] },
        ],
        update: [
          {
            text: 'Update metadata on',
            field: ['updateFileSelector', 'updateManualFileId'],
            core: true,
          },
          { text: ', renaming to', field: 'name' },
        ],
        trash: [
          {
            text: 'Move',
            field: ['trashFileSelector', 'trashManualFileId'],
            after: 'to trash',
            core: true,
          },
        ],
        untrash: [
          {
            text: 'Restore',
            field: ['untrashFileSelector', 'untrashManualFileId'],
            after: 'from trash',
            core: true,
          },
        ],
        delete: [
          {
            text: 'Permanently delete',
            field: ['deleteFileSelector', 'deleteManualFileId'],
            core: true,
          },
        ],
        share: [
          { text: 'Share', field: ['shareFileSelector', 'shareManualFileId'], core: true },
          { text: 'with', field: ['email', 'domain'] },
          { text: ', as', field: 'role' },
        ],
        unshare: [
          { text: 'Revoke permission', field: 'permissionId', core: true },
          { text: 'on', field: ['unshareFileSelector', 'unshareManualFileId'], core: true },
        ],
        list_permissions: [
          {
            text: 'List who has access to',
            field: ['listPermissionsFileSelector', 'listPermissionsManualFileId'],
            core: true,
          },
        ],
        export: [
          { text: 'Export', field: ['exportFileSelector', 'exportManualFileId'], core: true },
          { text: 'as', field: 'exportMimeType' },
        ],
        list_revisions: [
          {
            text: 'List revisions of',
            field: ['listRevisionsFileSelector', 'listRevisionsManualFileId'],
            core: true,
          },
          { text: ', up to', field: 'revisionsPageSize', after: 'results' },
        ],
        get_revision: [
          { text: 'Read revision', field: 'revisionId', core: true },
          {
            text: 'of',
            field: ['getRevisionFileSelector', 'getRevisionManualFileId'],
            core: true,
          },
        ],
        list_comments: [
          {
            text: 'List comments on',
            field: ['listCommentsFileSelector', 'listCommentsManualFileId'],
            core: true,
          },
          { text: ', up to', field: 'commentsPageSize', after: 'results' },
        ],
        create_comment: [
          { text: 'Add comment', field: 'content', core: true },
          {
            text: 'to',
            field: ['createCommentFileSelector', 'createCommentManualFileId'],
            core: true,
          },
        ],
        delete_comment: [
          { text: 'Delete comment', field: 'commentId', core: true },
          {
            text: 'from',
            field: ['deleteCommentFileSelector', 'deleteCommentManualFileId'],
            core: true,
          },
        ],
        get_about: ['Read account and storage details'],
        reply_comment: [
          { text: 'Reply', field: 'replyContent', core: true },
          { text: 'to comment', field: 'replyCommentId', core: true },
          {
            text: 'on',
            field: ['replyCommentFileSelector', 'replyCommentManualFileId'],
            core: true,
          },
        ],
        resolve_comment: [
          { text: 'Resolve comment', field: 'resolveCommentId', core: true },
          {
            text: 'on',
            field: ['resolveCommentFileSelector', 'resolveCommentManualFileId'],
            core: true,
          },
        ],
        update_permission: [
          { text: 'Update permission', field: 'updatePermissionId', core: true },
          {
            text: 'on',
            field: ['updatePermissionFileSelector', 'updatePermissionManualFileId'],
            core: true,
          },
          { text: ', to', field: 'updatePermissionRole' },
        ],
        list_access_proposals: [
          {
            text: 'List access requests for',
            field: ['listAccessProposalsFileSelector', 'listAccessProposalsManualFileId'],
            core: true,
          },
        ],
        resolve_access_proposal: [
          { text: 'Resolve access request', field: 'proposalId', core: true },
          {
            text: 'on',
            field: ['resolveAccessProposalFileSelector', 'resolveAccessProposalManualFileId'],
            core: true,
          },
          { text: 'with', field: 'proposalAction' },
        ],
        list_labels: [
          {
            text: 'List labels on',
            field: ['listLabelsFileSelector', 'listLabelsManualFileId'],
            core: true,
          },
        ],
        modify_labels: [
          {
            text: 'Modify labels on',
            field: ['modifyLabelsFileSelector', 'modifyLabelsManualFileId'],
            core: true,
          },
        ],
        list_drives: ['List shared drives', { text: 'matching', field: 'drivesQuery' }],
        create_drive: [{ text: 'Create shared drive', field: 'driveName', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Files', id: 'list' },
        { label: 'Search Files', id: 'search' },
        { label: 'Get File Info', id: 'get_file' },
        { label: 'Get File Content', id: 'get_content' },
        { label: 'Create Folder', id: 'create_folder' },
        { label: 'Create File', id: 'create_file' },
        { label: 'Upload File', id: 'upload' },
        { label: 'Download File', id: 'download' },
        { label: 'Copy File', id: 'copy' },
        { label: 'Move File', id: 'move' },
        { label: 'Update File', id: 'update' },
        { label: 'Move to Trash', id: 'trash' },
        { label: 'Restore from Trash', id: 'untrash' },
        { label: 'Delete Permanently', id: 'delete' },
        { label: 'Share File', id: 'share' },
        { label: 'Remove Sharing', id: 'unshare' },
        { label: 'List Permissions', id: 'list_permissions' },
        { label: 'Update Permission', id: 'update_permission' },
        { label: 'List Access Requests', id: 'list_access_proposals' },
        { label: 'Resolve Access Request', id: 'resolve_access_proposal' },
        { label: 'Export File', id: 'export' },
        { label: 'List Revisions', id: 'list_revisions' },
        { label: 'Get Revision', id: 'get_revision' },
        { label: 'List Comments', id: 'list_comments' },
        { label: 'Create Comment', id: 'create_comment' },
        { label: 'Delete Comment', id: 'delete_comment' },
        { label: 'Reply to Comment', id: 'reply_comment' },
        { label: 'Resolve Comment', id: 'resolve_comment' },
        { label: 'List File Labels', id: 'list_labels' },
        { label: 'Modify File Labels', id: 'modify_labels' },
        { label: 'List Shared Drives', id: 'list_drives' },
        { label: 'Create Shared Drive', id: 'create_drive' },
        { label: 'Get Drive Info', id: 'get_about' },
      ],
      value: () => 'list',
    },
    {
      id: 'credential',
      title: 'Google Drive Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'google-drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select Google Drive account',
    },
    {
      id: 'manualCredential',
      title: 'Google Drive Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    ...SERVICE_ACCOUNT_SUBBLOCKS,
    {
      id: 'fileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Name of the file (e.g., document.txt)',
      condition: { field: 'operation', value: ['create_file', 'upload'] },
      required: true,
    },
    {
      id: 'fileUpload',
      title: 'Upload File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload a file to Google Drive',
      condition: { field: 'operation', value: 'upload' },
      mode: 'basic',
      multiple: false,
      required: false,
    },
    {
      id: 'file',
      title: 'File Reference',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'Reference file from previous block (e.g., {{block_name.file}})',
      condition: { field: 'operation', value: 'upload' },
      mode: 'advanced',
      required: false,
    },
    {
      id: 'content',
      title: 'Text Content',
      type: 'long-input',
      placeholder: 'Text content for the file',
      condition: { field: 'operation', value: 'create_file' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate file content based on the user's description.
Create well-structured content appropriate for the file type.
For text files, use clear formatting and organization.
For HTML, include proper structure with appropriate tags.
For CSV, use proper comma-separated formatting.

Return ONLY the file content - no explanations, no markdown code blocks, no extra text.`,
        placeholder: 'Describe the content you want to create...',
      },
    },
    {
      id: 'mimeType',
      title: 'MIME Type',
      type: 'dropdown',
      options: [
        { label: 'Plain Text (text/plain)', id: 'text/plain' },
        { label: 'Google Doc', id: 'application/vnd.google-apps.document' },
        { label: 'Google Sheet', id: 'application/vnd.google-apps.spreadsheet' },
        { label: 'Google Slides', id: 'application/vnd.google-apps.presentation' },
        { label: 'HTML (text/html)', id: 'text/html' },
        { label: 'CSV (text/csv)', id: 'text/csv' },
        { label: 'PDF (application/pdf)', id: 'application/pdf' },
      ],
      placeholder: 'Select file type',
      condition: { field: 'operation', value: 'create_file' },
      required: false,
    },
    {
      id: 'uploadFolderSelector',
      title: 'Select Parent Folder',
      type: 'file-selector',
      canonicalParamId: 'uploadFolderId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      mimeType: 'application/vnd.google-apps.folder',
      placeholder: 'Select a parent folder',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: ['create_file', 'upload'] },
    },
    {
      id: 'uploadManualFolderId',
      title: 'Parent Folder ID',
      type: 'short-input',
      canonicalParamId: 'uploadFolderId',
      placeholder: 'Enter parent folder ID (leave empty for root folder)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['create_file', 'upload'] },
    },
    {
      id: 'fileName',
      title: 'Folder Name',
      type: 'short-input',
      placeholder: 'Name for the new folder',
      condition: { field: 'operation', value: 'create_folder' },
      required: true,
    },
    {
      id: 'createFolderParentSelector',
      title: 'Select Parent Folder',
      type: 'file-selector',
      canonicalParamId: 'createFolderParentId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      mimeType: 'application/vnd.google-apps.folder',
      placeholder: 'Select a parent folder',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'create_folder' },
    },
    {
      id: 'createFolderManualParentId',
      title: 'Parent Folder ID',
      type: 'short-input',
      canonicalParamId: 'createFolderParentId',
      placeholder: 'Enter parent folder ID (leave empty for root folder)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_folder' },
    },
    {
      id: 'listFolderSelector',
      title: 'Select Folder',
      type: 'file-selector',
      canonicalParamId: 'listFolderId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      mimeType: 'application/vnd.google-apps.folder',
      placeholder: 'Select a folder to list files from',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'listManualFolderId',
      title: 'Folder ID',
      type: 'short-input',
      canonicalParamId: 'listFolderId',
      placeholder: 'Enter folder ID (leave empty for root folder)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Filter by part of the file name (e.g., report)',
      condition: { field: 'operation', value: 'list' },
      wandConfig: {
        enabled: true,
        prompt: `Extract a plain file-name search term from the user's description.
The term is matched against file names only (name contains). Do not use Google Drive query syntax, operators, or quotes; use the Search Files operation for advanced queries.

Examples:
- "files named report" -> report
- "the Q3 budget spreadsheet" -> Q3 budget

Return ONLY the search term - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the file name you want to find...',
      },
    },
    {
      id: 'pageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of results (default: 100, max: 1000)',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'pageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'listOrderBy',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Last modified (newest first)', id: 'modifiedTime desc' },
        { label: 'Last modified (oldest first)', id: 'modifiedTime' },
        { label: 'Name (A-Z)', id: 'name_natural' },
        { label: 'Name (Z-A)', id: 'name_natural desc' },
        { label: 'Created (newest first)', id: 'createdTime desc' },
        { label: 'Recently used', id: 'recency desc' },
        { label: 'Folders first, then name', id: 'folder,name_natural' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'listDriveId',
      title: 'Shared Drive ID',
      type: 'short-input',
      placeholder: 'Restrict to one shared drive (default: My Drive and all shared drives)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list' },
    },
    {
      id: 'downloadFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'downloadFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to download',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'download' },
      required: true,
    },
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
      id: 'mimeType',
      title: 'Export Format',
      type: 'dropdown',
      options: [
        { label: 'Auto (best format for file type)', id: 'auto' },
        { label: 'Plain Text (text/plain)', id: 'text/plain' },
        { label: 'HTML (text/html)', id: 'text/html' },
        { label: 'PDF (application/pdf)', id: 'application/pdf' },
        {
          label: 'DOCX (MS Word)',
          id: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        {
          label: 'XLSX (MS Excel)',
          id: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
        {
          label: 'PPTX (MS PowerPoint)',
          id: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        },
        { label: 'CSV (text/csv)', id: 'text/csv' },
      ],
      value: () => 'auto',
      placeholder: 'Export format for Google Docs/Sheets/Slides',
      condition: { field: 'operation', value: 'download' },
    },
    {
      id: 'fileName',
      title: 'File Name Override',
      type: 'short-input',
      placeholder: 'Optional: Override the filename',
      condition: { field: 'operation', value: 'download' },
    },
    {
      id: 'getFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'getFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to get info for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'get_file' },
      required: true,
    },
    {
      id: 'getManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'getFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_file' },
      required: true,
    },
    {
      id: 'copyFileSelector',
      title: 'Select File to Copy',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'copyFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to copy',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'copy' },
      required: true,
    },
    {
      id: 'copyManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'copyFileId',
      placeholder: 'Enter file ID to copy',
      mode: 'advanced',
      condition: { field: 'operation', value: 'copy' },
      required: true,
    },
    {
      id: 'newName',
      title: 'New File Name',
      type: 'short-input',
      placeholder: 'Name for the copy (optional)',
      condition: { field: 'operation', value: 'copy' },
    },
    {
      id: 'copyDestFolderSelector',
      title: 'Destination Folder',
      type: 'file-selector',
      canonicalParamId: 'copyDestFolderId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      mimeType: 'application/vnd.google-apps.folder',
      placeholder: 'Select destination folder (optional)',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'copy' },
    },
    {
      id: 'copyManualDestFolderId',
      title: 'Destination Folder ID',
      type: 'short-input',
      canonicalParamId: 'copyDestFolderId',
      placeholder: 'Enter destination folder ID (optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'copy' },
    },
    {
      id: 'updateFileSelector',
      title: 'Select File to Update',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'updateFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to update',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'update' },
      required: true,
    },
    {
      id: 'updateManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'updateFileId',
      placeholder: 'Enter file ID to update',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update' },
      required: true,
    },
    {
      id: 'name',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'New name for the file (optional)',
      condition: { field: 'operation', value: 'update' },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'New description for the file (optional)',
      condition: { field: 'operation', value: 'update' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, informative file description based on the user's input.
The description should help users understand the file's purpose and contents.
Keep it concise but comprehensive - typically 1-3 sentences.

Return ONLY the description text - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe what this file is about...',
      },
    },
    {
      id: 'starred',
      title: 'Starred',
      type: 'dropdown',
      options: [
        { label: 'No Change', id: '' },
        { label: 'Star', id: 'true' },
        { label: 'Unstar', id: 'false' },
      ],
      placeholder: 'Star or unstar the file',
      condition: { field: 'operation', value: 'update' },
    },
    {
      id: 'addParents',
      title: 'Add to Folders',
      type: 'short-input',
      placeholder: 'Comma-separated folder IDs to add file to',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update' },
    },
    {
      id: 'removeParents',
      title: 'Remove from Folders',
      type: 'short-input',
      placeholder: 'Comma-separated folder IDs to remove file from',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update' },
    },
    {
      id: 'trashFileSelector',
      title: 'Select File to Trash',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'trashFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to move to trash',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'trash' },
      required: true,
    },
    {
      id: 'trashManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'trashFileId',
      placeholder: 'Enter file ID to trash',
      mode: 'advanced',
      condition: { field: 'operation', value: 'trash' },
      required: true,
    },
    {
      id: 'deleteFileSelector',
      title: 'Select File to Delete',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'deleteFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to permanently delete',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'delete' },
      required: true,
    },
    {
      id: 'deleteManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'deleteFileId',
      placeholder: 'Enter file ID to permanently delete',
      mode: 'advanced',
      condition: { field: 'operation', value: 'delete' },
      required: true,
    },
    {
      id: 'shareFileSelector',
      title: 'Select File to Share',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'shareFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to share',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'share' },
      required: true,
    },
    {
      id: 'shareManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'shareFileId',
      placeholder: 'Enter file ID to share',
      mode: 'advanced',
      condition: { field: 'operation', value: 'share' },
      required: true,
    },
    {
      id: 'shareType',
      title: 'Share With',
      type: 'dropdown',
      options: [
        { label: 'User (email)', id: 'user' },
        { label: 'Group (email)', id: 'group' },
        { label: 'Domain', id: 'domain' },
        { label: 'Anyone with link', id: 'anyone' },
      ],
      placeholder: 'Who to share with',
      condition: { field: 'operation', value: 'share' },
      required: true,
    },
    {
      id: 'role',
      title: 'Permission Level',
      type: 'dropdown',
      options: [
        { label: 'Viewer (read only)', id: 'reader' },
        { label: 'Commenter (view & comment)', id: 'commenter' },
        { label: 'Editor (can edit)', id: 'writer' },
        { label: 'Transfer Ownership', id: 'owner' },
      ],
      placeholder: 'Permission level',
      condition: { field: 'operation', value: 'share' },
      required: true,
    },
    {
      id: 'email',
      title: 'Email Address',
      type: 'short-input',
      placeholder: 'Email of user or group to share with',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'shareType', value: ['user', 'group'] },
      },
      required: true,
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'Domain to share with (e.g., example.com)',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'shareType', value: 'domain' },
      },
      required: true,
    },
    {
      id: 'sendNotification',
      title: 'Send Notification',
      type: 'dropdown',
      options: [
        { label: 'Yes (default)', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      placeholder: 'Send email notification',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'shareType', value: ['user', 'group'] },
      },
    },
    {
      id: 'emailMessage',
      title: 'Custom Message',
      type: 'long-input',
      placeholder: 'Custom message for the notification email (optional)',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'shareType', value: ['user', 'group'] },
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a professional, friendly sharing notification message based on the user's input.
The message should clearly explain why the file is being shared and any relevant context.
Keep it concise and appropriate for a business email - typically 2-4 sentences.

Return ONLY the message text - no subject line, no greetings/signatures, no extra formatting.`,
        placeholder: 'Describe why you are sharing this file...',
      },
    },
    {
      id: 'shareExpirationTime',
      title: 'Access Expires',
      type: 'short-input',
      placeholder: 'Optional expiry, at most one year out (e.g., 2025-12-31T23:59:59Z)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'shareType', value: ['user', 'group'] },
      },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: `Generate an RFC 3339 timestamp for when shared access should expire, based on the user's description. It must be in the future and no more than one year from now.
Examples:
- "in 30 days" -> a timestamp 30 days from now, e.g. 2025-02-14T00:00:00Z
- "end of the year" -> 2025-12-31T23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe when access should expire (e.g., "in 2 weeks")...',
      },
    },
    {
      id: 'shareAllowFileDiscovery',
      title: 'Discoverable in Search',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No (link only)', id: 'false' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'shareType', value: ['domain', 'anyone'] },
      },
    },
    {
      id: 'shareMoveToNewOwnersRoot',
      title: "Move to New Owner's My Drive",
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'share',
        and: { field: 'role', value: 'owner' },
      },
    },
    {
      id: 'unshareFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'unshareFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to remove sharing from',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'unshare' },
      required: true,
    },
    {
      id: 'unshareManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'unshareFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'unshare' },
      required: true,
    },
    {
      id: 'permissionId',
      title: 'Permission ID',
      type: 'short-input',
      placeholder: 'Permission ID to remove (use List Permissions to find)',
      condition: { field: 'operation', value: 'unshare' },
      required: true,
    },
    {
      id: 'listPermissionsFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'listPermissionsFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to list permissions for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'list_permissions' },
      required: true,
    },
    {
      id: 'listPermissionsManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'listPermissionsFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_permissions' },
      required: true,
    },
    {
      id: 'permissionsPageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of permissions (max: 100; default: all for My Drive files)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_permissions' },
    },
    {
      id: 'permissionsPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_permissions' },
    },
    {
      id: 'getContentFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'getContentFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to get content from',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'get_content' },
      required: true,
    },
    {
      id: 'getContentManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'getContentFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_content' },
      required: true,
    },
    {
      id: 'getContentExportMimeType',
      title: 'Export Format',
      type: 'dropdown',
      options: [
        { label: 'Auto (best format for file type)', id: 'auto' },
        { label: 'Plain Text (text/plain)', id: 'text/plain' },
        { label: 'HTML (text/html)', id: 'text/html' },
        { label: 'PDF (application/pdf)', id: 'application/pdf' },
        {
          label: 'DOCX (MS Word)',
          id: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        {
          label: 'XLSX (MS Excel)',
          id: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
        {
          label: 'PPTX (MS PowerPoint)',
          id: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        },
        { label: 'CSV (text/csv)', id: 'text/csv' },
      ],
      value: () => 'auto',
      placeholder: 'Export format for Google Workspace files',
      condition: { field: 'operation', value: 'get_content' },
    },
    {
      id: 'getContentIncludeRevisions',
      title: 'Include Revisions',
      type: 'dropdown',
      canonicalParamId: 'includeRevisions',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes (full revision history)', id: 'true' },
      ],
      value: () => 'false',
      placeholder: 'Include revision history',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_content' },
    },
    {
      id: 'moveFileSelector',
      title: 'Select File to Move',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'moveFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to move',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'move' },
      required: true,
    },
    {
      id: 'moveManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'moveFileId',
      placeholder: 'Enter file ID to move',
      mode: 'advanced',
      condition: { field: 'operation', value: 'move' },
      required: true,
    },
    {
      id: 'moveDestFolderSelector',
      title: 'Destination Folder',
      type: 'file-selector',
      canonicalParamId: 'moveDestFolderId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      mimeType: 'application/vnd.google-apps.folder',
      placeholder: 'Select destination folder',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'move' },
      required: true,
    },
    {
      id: 'moveManualDestFolderId',
      title: 'Destination Folder ID',
      type: 'short-input',
      canonicalParamId: 'moveDestFolderId',
      placeholder: 'Enter destination folder ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'move' },
      required: true,
    },
    {
      id: 'moveRemoveFromCurrent',
      title: 'Remove from Current Folder',
      type: 'dropdown',
      canonicalParamId: 'removeFromCurrent',
      options: [
        { label: 'Yes (default)', id: 'true' },
        { label: 'No (add to destination, keep in current)', id: 'false' },
      ],
      placeholder: 'Remove from current folder',
      mode: 'advanced',
      condition: { field: 'operation', value: 'move' },
    },
    {
      id: 'searchQuery',
      title: 'Search Query',
      type: 'long-input',
      placeholder:
        "Drive query syntax (e.g., fullText contains 'budget' and mimeType = 'application/pdf')",
      condition: { field: 'operation', value: 'search' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a Google Drive search query based on the user's description.
Use Google Drive query syntax:
- name contains 'term' - search by filename
- fullText contains 'term' - search file contents
- mimeType = 'type' - filter by file type (e.g., 'application/pdf', 'application/vnd.google-apps.document')
- modifiedTime > 'YYYY-MM-DDTHH:MM:SS' - filter by date
- 'email' in owners - filter by owner
- trashed = false - exclude trashed files
- starred = true - only starred files
- 'folderId' in parents - files in a specific folder

Combine with 'and' / 'or' / 'not'. Example:
- "PDFs about budget modified this year" -> mimeType = 'application/pdf' and fullText contains 'budget' and modifiedTime > '2024-01-01T00:00:00'
- "starred Google Docs" -> mimeType = 'application/vnd.google-apps.document' and starred = true

Return ONLY the query string - no explanations, no quotes around the whole thing, no extra text.`,
        placeholder: 'Describe the files you want to find...',
      },
    },
    {
      id: 'searchPageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of results (default: 100, max: 1000)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'search' },
    },
    {
      id: 'searchPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'search' },
    },
    {
      id: 'searchOrderBy',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Last modified (newest first)', id: 'modifiedTime desc' },
        { label: 'Last modified (oldest first)', id: 'modifiedTime' },
        { label: 'Name (A-Z)', id: 'name_natural' },
        { label: 'Name (Z-A)', id: 'name_natural desc' },
        { label: 'Created (newest first)', id: 'createdTime desc' },
        { label: 'Recently used', id: 'recency desc' },
        { label: 'Folders first, then name', id: 'folder,name_natural' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: { field: 'operation', value: 'search' },
    },
    {
      id: 'searchDriveId',
      title: 'Shared Drive ID',
      type: 'short-input',
      placeholder: 'Restrict to one shared drive (default: My Drive and all shared drives)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'search' },
    },
    {
      id: 'untrashFileSelector',
      title: 'Select File to Restore',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'untrashFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to restore from trash',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'untrash' },
      required: true,
    },
    {
      id: 'untrashManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'untrashFileId',
      placeholder: 'Enter file ID to restore',
      mode: 'advanced',
      condition: { field: 'operation', value: 'untrash' },
      required: true,
    },
    {
      id: 'exportFileSelector',
      title: 'Select File to Export',
      canvasNoun: 'a file',
      type: 'file-selector',
      canonicalParamId: 'exportFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a Google Workspace file to export',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'export' },
      required: true,
    },
    {
      id: 'exportManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'exportFileId',
      placeholder: 'Enter file ID to export',
      mode: 'advanced',
      condition: { field: 'operation', value: 'export' },
      required: true,
    },
    {
      id: 'exportMimeType',
      title: 'Export Format',
      type: 'dropdown',
      options: [
        { label: 'PDF (application/pdf)', id: 'application/pdf' },
        { label: 'Plain Text (text/plain)', id: 'text/plain' },
        { label: 'HTML (text/html)', id: 'text/html' },
        {
          label: 'DOCX (MS Word)',
          id: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        {
          label: 'XLSX (MS Excel)',
          id: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
        {
          label: 'PPTX (MS PowerPoint)',
          id: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        },
        { label: 'CSV (text/csv)', id: 'text/csv' },
        { label: 'PNG (image/png)', id: 'image/png' },
        { label: 'SVG (image/svg+xml)', id: 'image/svg+xml' },
      ],
      placeholder: 'Select the format to export to',
      condition: { field: 'operation', value: 'export' },
      required: true,
    },
    {
      id: 'fileName',
      title: 'File Name Override',
      type: 'short-input',
      placeholder: 'Optional: Override the exported filename',
      condition: { field: 'operation', value: 'export' },
    },
    {
      id: 'listRevisionsFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'listRevisionsFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to list revisions for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'list_revisions' },
      required: true,
    },
    {
      id: 'listRevisionsManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'listRevisionsFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_revisions' },
      required: true,
    },
    {
      id: 'revisionsPageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of revisions (default: 200, max: 1000)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_revisions' },
    },
    {
      id: 'revisionsPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_revisions' },
    },
    {
      id: 'getRevisionFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'getRevisionFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'get_revision' },
      required: true,
    },
    {
      id: 'getRevisionManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'getRevisionFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'get_revision' },
      required: true,
    },
    {
      id: 'revisionId',
      title: 'Revision ID',
      type: 'short-input',
      placeholder: 'Enter the revision ID (use List Revisions to find)',
      condition: { field: 'operation', value: 'get_revision' },
      required: true,
    },
    {
      id: 'listCommentsFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'listCommentsFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to list comments for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'list_comments' },
      required: true,
    },
    {
      id: 'listCommentsManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'listCommentsFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_comments' },
      required: true,
    },
    {
      id: 'commentsPageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of comments (default: 20, max: 100)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_comments' },
    },
    {
      id: 'commentsPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_comments' },
    },
    {
      id: 'commentsStartModifiedTime',
      title: 'Modified After',
      type: 'short-input',
      placeholder: 'Only comments modified after this time (e.g., 2025-01-01T00:00:00Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_comments' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: `Generate an RFC 3339 timestamp based on the user's description.
Examples:
- "last week" -> a timestamp 7 days before now, e.g. 2025-01-08T00:00:00Z
- "since January 1st 2025" -> 2025-01-01T00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the cutoff time (e.g., "last 7 days")...',
      },
    },
    {
      id: 'includeDeleted',
      title: 'Include Deleted Comments',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      placeholder: 'Include deleted comments',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_comments' },
    },
    {
      id: 'createCommentFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'createCommentFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to comment on',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'create_comment' },
      required: true,
    },
    {
      id: 'createCommentManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'createCommentFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_comment' },
      required: true,
    },
    {
      id: 'content',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'The text of your comment',
      condition: { field: 'operation', value: 'create_comment' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, professional comment for a Google Drive file based on the user's input.
Keep it concise and actionable - typically 1-3 sentences.

Return ONLY the comment text - no explanations, no quotes, no extra formatting.`,
        placeholder: 'Describe the comment you want to leave...',
      },
    },
    {
      id: 'anchor',
      title: 'Anchor',
      type: 'short-input',
      placeholder: 'Optional: JSON anchor describing the region the comment refers to',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_comment' },
    },
    {
      id: 'deleteCommentFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'deleteCommentFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select the file the comment belongs to',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'delete_comment' },
      required: true,
    },
    {
      id: 'deleteCommentManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'deleteCommentFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'delete_comment' },
      required: true,
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter the comment ID to delete (use List Comments to find)',
      condition: { field: 'operation', value: 'delete_comment' },
      required: true,
    },
    {
      id: 'replyCommentFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'replyCommentFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select the file the comment belongs to',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'reply_comment' },
      required: true,
    },
    {
      id: 'replyCommentManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'replyCommentFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'reply_comment' },
      required: true,
    },
    {
      id: 'replyCommentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter the comment ID to reply to (use List Comments to find)',
      condition: { field: 'operation', value: 'reply_comment' },
      required: true,
    },
    {
      id: 'replyContent',
      title: 'Reply',
      type: 'long-input',
      placeholder: 'The text of your reply',
      condition: { field: 'operation', value: 'reply_comment' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a clear, professional reply to a Google Drive comment based on the user's input.
Keep it concise and actionable - typically 1-3 sentences.

Return ONLY the reply text - no explanations, no quotes, no extra formatting.`,
        placeholder: 'Describe the reply you want to leave...',
      },
    },
    {
      id: 'resolveCommentFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'resolveCommentFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select the file the comment belongs to',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'resolve_comment' },
      required: true,
    },
    {
      id: 'resolveCommentManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'resolveCommentFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'resolve_comment' },
      required: true,
    },
    {
      id: 'resolveCommentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter the comment ID to resolve (use List Comments to find)',
      condition: { field: 'operation', value: 'resolve_comment' },
      required: true,
    },
    {
      id: 'resolveContent',
      title: 'Closing Reply',
      type: 'long-input',
      placeholder: 'Optional: a reply posted with the resolution',
      condition: { field: 'operation', value: 'resolve_comment' },
    },
    {
      id: 'updatePermissionFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'updatePermissionFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select the file the permission is on',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'update_permission' },
      required: true,
    },
    {
      id: 'updatePermissionManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'updatePermissionFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_permission' },
      required: true,
    },
    {
      id: 'updatePermissionId',
      title: 'Permission ID',
      type: 'short-input',
      placeholder: 'Permission ID to update (use List Permissions to find)',
      condition: { field: 'operation', value: 'update_permission' },
      required: true,
    },
    {
      id: 'updatePermissionRole',
      title: 'New Permission Level',
      type: 'dropdown',
      options: [
        { label: 'No Change', id: '' },
        { label: 'Viewer (read only)', id: 'reader' },
        { label: 'Commenter (view & comment)', id: 'commenter' },
        { label: 'Editor (can edit)', id: 'writer' },
        { label: 'Content Manager (shared drive only)', id: 'fileOrganizer' },
        { label: 'Manager (shared drive only)', id: 'organizer' },
        { label: 'Transfer Ownership', id: 'owner' },
      ],
      placeholder: 'Permission level',
      condition: { field: 'operation', value: 'update_permission' },
    },
    {
      id: 'updatePermissionExpirationTime',
      title: 'Expiration Time',
      type: 'short-input',
      placeholder: 'Optional: RFC 3339 time access ends (e.g., 2025-12-31T23:59:59Z)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_permission' },
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: `Generate an RFC 3339 timestamp based on the user's description.
The time must be in the future and at most one year from now.
Examples:
- "in 30 days" -> a timestamp 30 days from now, e.g. 2025-02-14T00:00:00Z
- "end of the year" -> 2025-12-31T23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe when access should end (e.g., "in 30 days")...',
      },
    },
    {
      id: 'updatePermissionRemoveExpiration',
      title: 'Remove Expiration',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      placeholder: 'Remove the expiration date',
      mode: 'advanced',
      condition: { field: 'operation', value: 'update_permission' },
    },
    {
      id: 'listAccessProposalsFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'listAccessProposalsFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to list access requests for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'list_access_proposals' },
      required: true,
    },
    {
      id: 'listAccessProposalsManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'listAccessProposalsFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_access_proposals' },
      required: true,
    },
    {
      id: 'accessProposalsPageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of access requests to return',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_access_proposals' },
    },
    {
      id: 'accessProposalsPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_access_proposals' },
    },
    {
      id: 'resolveAccessProposalFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'resolveAccessProposalFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select the file the access request is for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'resolve_access_proposal' },
      required: true,
    },
    {
      id: 'resolveAccessProposalManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'resolveAccessProposalFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'resolve_access_proposal' },
      required: true,
    },
    {
      id: 'proposalId',
      title: 'Access Request ID',
      type: 'short-input',
      placeholder: 'Enter the access request ID (use List Access Requests to find)',
      condition: { field: 'operation', value: 'resolve_access_proposal' },
      required: true,
    },
    {
      id: 'proposalAction',
      title: 'Decision',
      type: 'dropdown',
      options: [
        { label: 'Approve', id: 'ACCEPT' },
        { label: 'Deny', id: 'DENY' },
      ],
      value: () => 'ACCEPT',
      condition: { field: 'operation', value: 'resolve_access_proposal' },
      required: true,
    },
    {
      id: 'proposalRole',
      title: 'Grant Permission Level',
      type: 'dropdown',
      options: [
        { label: 'Viewer (read only)', id: 'reader' },
        { label: 'Commenter (view & comment)', id: 'commenter' },
        { label: 'Editor (can edit)', id: 'writer' },
      ],
      value: () => 'reader',
      condition: {
        field: 'operation',
        value: 'resolve_access_proposal',
        and: { field: 'proposalAction', value: 'ACCEPT' },
      },
      required: {
        field: 'operation',
        value: 'resolve_access_proposal',
        and: { field: 'proposalAction', value: 'ACCEPT' },
      },
    },
    {
      id: 'proposalSendNotification',
      title: 'Notify Requester',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      mode: 'advanced',
      condition: { field: 'operation', value: 'resolve_access_proposal' },
    },
    {
      id: 'listLabelsFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'listLabelsFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to list labels for',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'list_labels' },
      required: true,
    },
    {
      id: 'listLabelsManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'listLabelsFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_labels' },
      required: true,
    },
    {
      id: 'labelsMaxResults',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of labels (default: 100)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_labels' },
    },
    {
      id: 'labelsPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_labels' },
    },
    {
      id: 'modifyLabelsFileSelector',
      title: 'Select File',
      type: 'file-selector',
      canonicalParamId: 'modifyLabelsFileId',
      serviceId: 'google-drive',
      selectorKey: 'google.drive',
      requiredScopes: getScopesForService('google-drive'),
      placeholder: 'Select a file to modify labels on',
      mode: 'basic',
      dependsOn: ['credential'],
      condition: { field: 'operation', value: 'modify_labels' },
      required: true,
    },
    {
      id: 'modifyLabelsManualFileId',
      title: 'File ID',
      type: 'short-input',
      canonicalParamId: 'modifyLabelsFileId',
      placeholder: 'Enter file ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'modify_labels' },
      required: true,
    },
    {
      id: 'labelModifications',
      title: 'Label Modifications',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"labelId": "LABEL_ID", "fieldModifications": [{"fieldId": "FIELD_ID", "setTextValues": ["value"]}]}]',
      condition: { field: 'operation', value: 'modify_labels' },
      required: true,
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt: `Generate a JSON array of Google Drive label modifications based on the user's description.
Each item has "labelId", optional "removeLabel": true to remove the label, and optional "fieldModifications".
Each field modification has "fieldId" and exactly one of: "setTextValues" (strings), "setSelectionValues" (choice IDs), "setIntegerValues" (numbers as strings), "setDateValues" (YYYY-MM-DD strings), "setUserValues" (emails), or "unsetValues": true.
Use the label and field IDs the user provides; never invent IDs.

Return ONLY the JSON array - no explanations, no markdown code blocks, no extra text.`,
        placeholder: 'Describe the labels to apply or change...',
      },
    },
    {
      id: 'drivesQuery',
      title: 'Search Query',
      type: 'short-input',
      placeholder: "Optional: e.g., name contains 'Finance'",
      condition: { field: 'operation', value: 'list_drives' },
    },
    {
      id: 'drivesPageSize',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'Number of shared drives (default: 10, max: 100)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_drives' },
    },
    {
      id: 'drivesPageToken',
      title: 'Page Token',
      type: 'short-input',
      placeholder: 'Token from a previous nextPageToken',
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_drives' },
    },
    {
      id: 'drivesUseDomainAdminAccess',
      title: 'Domain Admin Access',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes (all shared drives in the domain)', id: 'true' },
      ],
      mode: 'advanced',
      condition: { field: 'operation', value: 'list_drives' },
    },
    {
      id: 'driveName',
      title: 'Shared Drive Name',
      type: 'short-input',
      placeholder: 'Name of the new shared drive',
      condition: { field: 'operation', value: 'create_drive' },
      required: true,
    },
    {
      id: 'driveRequestId',
      title: 'Request ID',
      type: 'short-input',
      placeholder: 'Optional: reuse to get 409 instead of a duplicate; new one per run if blank',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_drive' },
    },
    ...getTrigger('google_drive_poller').subBlocks,
  ],
  tools: {
    access: [
      'google_drive_list',
      'google_drive_get_file',
      'google_drive_get_content',
      'google_drive_create_folder',
      'google_drive_upload',
      'google_drive_download',
      'google_drive_copy',
      'google_drive_move',
      'google_drive_search',
      'google_drive_update',
      'google_drive_trash',
      'google_drive_untrash',
      'google_drive_delete',
      'google_drive_share',
      'google_drive_unshare',
      'google_drive_list_permissions',
      'google_drive_export',
      'google_drive_list_revisions',
      'google_drive_get_revision',
      'google_drive_list_comments',
      'google_drive_create_comment',
      'google_drive_delete_comment',
      'google_drive_get_about',
      'google_drive_reply_comment',
      'google_drive_resolve_comment',
      'google_drive_update_permission',
      'google_drive_list_access_proposals',
      'google_drive_resolve_access_proposal',
      'google_drive_list_labels',
      'google_drive_modify_labels',
      'google_drive_list_drives',
      'google_drive_create_drive',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'list':
            return 'google_drive_list'
          case 'search':
            return 'google_drive_search'
          case 'get_file':
            return 'google_drive_get_file'
          case 'get_content':
            return 'google_drive_get_content'
          case 'create_folder':
            return 'google_drive_create_folder'
          case 'create_file':
          case 'upload':
            return 'google_drive_upload'
          case 'download':
            return 'google_drive_download'
          case 'copy':
            return 'google_drive_copy'
          case 'move':
            return 'google_drive_move'
          case 'update':
            return 'google_drive_update'
          case 'trash':
            return 'google_drive_trash'
          case 'untrash':
            return 'google_drive_untrash'
          case 'delete':
            return 'google_drive_delete'
          case 'share':
            return 'google_drive_share'
          case 'unshare':
            return 'google_drive_unshare'
          case 'list_permissions':
            return 'google_drive_list_permissions'
          case 'export':
            return 'google_drive_export'
          case 'list_revisions':
            return 'google_drive_list_revisions'
          case 'get_revision':
            return 'google_drive_get_revision'
          case 'list_comments':
            return 'google_drive_list_comments'
          case 'create_comment':
            return 'google_drive_create_comment'
          case 'delete_comment':
            return 'google_drive_delete_comment'
          case 'get_about':
            return 'google_drive_get_about'
          case 'reply_comment':
            return 'google_drive_reply_comment'
          case 'resolve_comment':
            return 'google_drive_resolve_comment'
          case 'update_permission':
            return 'google_drive_update_permission'
          case 'list_access_proposals':
            return 'google_drive_list_access_proposals'
          case 'resolve_access_proposal':
            return 'google_drive_resolve_access_proposal'
          case 'list_labels':
            return 'google_drive_list_labels'
          case 'modify_labels':
            return 'google_drive_modify_labels'
          case 'list_drives':
            return 'google_drive_list_drives'
          case 'create_drive':
            return 'google_drive_create_drive'
          default:
            throw new Error(`Invalid Google Drive operation: ${params.operation}`)
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          uploadFolderId,
          createFolderParentId,
          listFolderId,
          copyDestFolderId,
          moveDestFolderId,
          downloadFileId,
          getFileId,
          getContentFileId,
          copyFileId,
          moveFileId,
          updateFileId,
          trashFileId,
          untrashFileId,
          deleteFileId,
          shareFileId,
          unshareFileId,
          listPermissionsFileId,
          exportFileId,
          listRevisionsFileId,
          getRevisionFileId,
          listCommentsFileId,
          createCommentFileId,
          deleteCommentFileId,
          replyCommentFileId,
          resolveCommentFileId,
          updatePermissionFileId,
          listAccessProposalsFileId,
          resolveAccessProposalFileId,
          listLabelsFileId,
          modifyLabelsFileId,
          replyCommentId,
          replyContent,
          resolveCommentId,
          resolveContent,
          updatePermissionId,
          updatePermissionRole,
          updatePermissionExpirationTime,
          updatePermissionRemoveExpiration,
          accessProposalsPageSize,
          accessProposalsPageToken,
          proposalAction,
          proposalRole,
          proposalSendNotification,
          labelsMaxResults,
          labelsPageToken,
          drivesQuery,
          drivesPageSize,
          drivesPageToken,
          drivesUseDomainAdminAccess,
          driveName,
          driveRequestId,
          file,
          mimeType,
          shareType,
          starred,
          sendNotification,
          removeFromCurrent,
          includeRevisions,
          includeDeleted,
          pageSize,
          query,
          searchQuery,
          searchPageSize,
          revisionsPageSize,
          commentsPageSize,
          pageToken,
          searchPageToken,
          permissionsPageToken,
          revisionsPageToken,
          commentsPageToken,
          getContentExportMimeType,
          exportMimeType,
          listOrderBy,
          searchOrderBy,
          listDriveId,
          searchDriveId,
          permissionsPageSize,
          commentsStartModifiedTime,
          shareExpirationTime,
          shareAllowFileDiscovery,
          shareMoveToNewOwnersRoot,
          fileId,
          folderId,
          destinationFolderId,
          ...rest
        } = params

        const operation = mapperOperation(params, context)
        const normalizedFile = normalizeFileInput(file, { single: true })

        let effectiveFolderId: string | undefined
        switch (operation) {
          case 'create_file':
          case 'upload':
            effectiveFolderId = uploadFolderId?.trim() || undefined
            break
          case 'create_folder':
            effectiveFolderId = createFolderParentId?.trim() || undefined
            break
          case 'list':
            effectiveFolderId = listFolderId?.trim() || undefined
            break
        }

        let effectiveFileId: string | undefined
        switch (operation) {
          case 'download':
            effectiveFileId = downloadFileId?.trim() || undefined
            break
          case 'get_file':
            effectiveFileId = getFileId?.trim() || undefined
            break
          case 'get_content':
            effectiveFileId = getContentFileId?.trim() || undefined
            break
          case 'copy':
            effectiveFileId = copyFileId?.trim() || undefined
            break
          case 'move':
            effectiveFileId = moveFileId?.trim() || undefined
            break
          case 'update':
            effectiveFileId = updateFileId?.trim() || undefined
            break
          case 'trash':
            effectiveFileId = trashFileId?.trim() || undefined
            break
          case 'untrash':
            effectiveFileId = untrashFileId?.trim() || undefined
            break
          case 'delete':
            effectiveFileId = deleteFileId?.trim() || undefined
            break
          case 'share':
            effectiveFileId = shareFileId?.trim() || undefined
            break
          case 'unshare':
            effectiveFileId = unshareFileId?.trim() || undefined
            break
          case 'list_permissions':
            effectiveFileId = listPermissionsFileId?.trim() || undefined
            break
          case 'export':
            effectiveFileId = exportFileId?.trim() || undefined
            break
          case 'list_revisions':
            effectiveFileId = listRevisionsFileId?.trim() || undefined
            break
          case 'get_revision':
            effectiveFileId = getRevisionFileId?.trim() || undefined
            break
          case 'list_comments':
            effectiveFileId = listCommentsFileId?.trim() || undefined
            break
          case 'create_comment':
            effectiveFileId = createCommentFileId?.trim() || undefined
            break
          case 'delete_comment':
            effectiveFileId = deleteCommentFileId?.trim() || undefined
            break
          case 'reply_comment':
            effectiveFileId = replyCommentFileId?.trim() || undefined
            break
          case 'resolve_comment':
            effectiveFileId = resolveCommentFileId?.trim() || undefined
            break
          case 'update_permission':
            effectiveFileId = updatePermissionFileId?.trim() || undefined
            break
          case 'list_access_proposals':
            effectiveFileId = listAccessProposalsFileId?.trim() || undefined
            break
          case 'resolve_access_proposal':
            effectiveFileId = resolveAccessProposalFileId?.trim() || undefined
            break
          case 'list_labels':
            effectiveFileId = listLabelsFileId?.trim() || undefined
            break
          case 'modify_labels':
            effectiveFileId = modifyLabelsFileId?.trim() || undefined
            break
        }

        let effectiveDestinationFolderId: string | undefined
        if (operation === 'copy') {
          effectiveDestinationFolderId = copyDestFolderId?.trim() || undefined
        } else if (operation === 'move') {
          effectiveDestinationFolderId = moveDestFolderId?.trim() || undefined
        }

        const starredValue = parseOptionalBooleanInput(starred)
        const sendNotificationValue = parseOptionalBooleanInput(sendNotification)
        const removeFromCurrentValue = parseOptionalBooleanInput(removeFromCurrent)
        const includeRevisionsValue = parseOptionalBooleanInput(includeRevisions)
        const includeDeletedValue = parseOptionalBooleanInput(includeDeleted)

        let effectivePageSize: string | undefined = pageSize
        // `pageSize`, `pageToken` and `query` are List's fields; other operations trust them only from a tool call
        const agentPageSize = toolCallArg(context, pageSize)
        if (operation === 'search') effectivePageSize = searchPageSize || agentPageSize
        else if (operation === 'list_revisions')
          effectivePageSize = revisionsPageSize || agentPageSize
        else if (operation === 'list_comments')
          effectivePageSize = commentsPageSize || agentPageSize
        else if (operation === 'list_permissions')
          effectivePageSize = permissionsPageSize || agentPageSize

        const agentPageToken = toolCallArg(context, pageToken)
        let effectivePageToken: string | undefined = pageToken
        if (operation === 'search') effectivePageToken = searchPageToken || agentPageToken
        else if (operation === 'list_permissions')
          effectivePageToken = permissionsPageToken || agentPageToken
        else if (operation === 'list_revisions')
          effectivePageToken = revisionsPageToken || agentPageToken
        else if (operation === 'list_comments')
          effectivePageToken = commentsPageToken || agentPageToken
        else if (operation !== 'list') effectivePageToken = agentPageToken

        const effectiveQuery =
          operation === 'search'
            ? isToolCall(context) && !searchQuery
              ? query
              : searchQuery
            : query

        const effectiveOrderBy =
          operation === 'list' ? listOrderBy : operation === 'search' ? searchOrderBy : undefined
        const effectiveDriveId =
          operation === 'list' ? listDriveId : operation === 'search' ? searchDriveId : undefined

        const isShare = operation === 'share'
        const isUserOrGroupShare = isShare && (shareType === 'user' || shareType === 'group')
        const isDomainOrAnyoneShare = isShare && (shareType === 'domain' || shareType === 'anyone')
        const allowFileDiscoveryValue = !isDomainOrAnyoneShare
          ? undefined
          : shareAllowFileDiscovery === 'true' || shareAllowFileDiscovery === true
            ? true
            : shareAllowFileDiscovery === 'false' || shareAllowFileDiscovery === false
              ? false
              : undefined
        const moveToNewOwnersRootValue =
          isShare &&
          rest.role === 'owner' &&
          (shareMoveToNewOwnersRoot === true || shareMoveToNewOwnersRoot === 'true')
            ? true
            : undefined
        const effectiveMimeType =
          operation === 'get_content'
            ? getContentExportMimeType || toolCallArg(context, mimeType)
            : operation === 'export'
              ? exportMimeType || toolCallArg(context, mimeType)
              : mimeType

        const pageSizeOf = (value: unknown) =>
          value === undefined || value === null || value === ''
            ? undefined
            : Number.parseInt(String(value), 10)
        const trimmedOf = (value: unknown) =>
          typeof value === 'string' ? value.trim() || undefined : undefined

        let operationParams: Record<string, unknown> = {}
        switch (operation) {
          case 'reply_comment':
            operationParams = {
              commentId: trimmedOf(blockFieldOrToolArg(context, replyCommentId, rest.commentId)),
              content: blockFieldOrToolArg(context, replyContent, rest.content),
            }
            break
          case 'resolve_comment':
            operationParams = {
              commentId: trimmedOf(blockFieldOrToolArg(context, resolveCommentId, rest.commentId)),
              content: blockFieldOrToolArg(context, resolveContent, rest.content),
            }
            break
          case 'update_permission': {
            const role = trimmedOf(blockFieldOrToolArg(context, updatePermissionRole, rest.role))
            operationParams = {
              permissionId: trimmedOf(
                blockFieldOrToolArg(context, updatePermissionId, rest.permissionId)
              ),
              role,
              expirationTime: trimmedOf(
                blockFieldOrToolArg(context, updatePermissionExpirationTime, rest.expirationTime)
              ),
              removeExpiration: parseOptionalBooleanInput(
                blockFieldOrToolArg(
                  context,
                  updatePermissionRemoveExpiration,
                  rest.removeExpiration
                )
              ),
              transferOwnership: role === 'owner' ? true : undefined,
            }
            break
          }
          case 'list_access_proposals':
            operationParams = {
              pageSize: pageSizeOf(blockFieldOrToolArg(context, accessProposalsPageSize, pageSize)),
              pageToken: trimmedOf(
                blockFieldOrToolArg(context, accessProposalsPageToken, pageToken)
              ),
            }
            break
          case 'resolve_access_proposal': {
            const action = trimmedOf(
              blockFieldOrToolArg(context, proposalAction, rest.action)
            )?.toUpperCase()
            operationParams = {
              action,
              roles:
                action === 'ACCEPT'
                  ? blockFieldOrToolArg(context, proposalRole, rest.roles)
                  : undefined,
              sendNotification: parseOptionalBooleanInput(
                blockFieldOrToolArg(context, proposalSendNotification, sendNotification)
              ),
            }
            break
          }
          case 'list_labels':
            operationParams = {
              maxResults: pageSizeOf(
                blockFieldOrToolArg(context, labelsMaxResults, rest.maxResults)
              ),
              pageToken: trimmedOf(blockFieldOrToolArg(context, labelsPageToken, pageToken)),
            }
            break
          case 'list_drives':
            operationParams = {
              query: trimmedOf(blockFieldOrToolArg(context, drivesQuery, query)),
              pageSize: pageSizeOf(blockFieldOrToolArg(context, drivesPageSize, pageSize)),
              pageToken: trimmedOf(blockFieldOrToolArg(context, drivesPageToken, pageToken)),
              useDomainAdminAccess: parseOptionalBooleanInput(
                blockFieldOrToolArg(context, drivesUseDomainAdminAccess, rest.useDomainAdminAccess)
              ),
            }
            break
          case 'create_drive':
            operationParams = {
              name: trimmedOf(blockFieldOrToolArg(context, driveName, rest.name)),
              requestId: trimmedOf(blockFieldOrToolArg(context, driveRequestId, rest.requestId)),
            }
            break
        }

        return {
          oauthCredential,
          folderId: effectiveFolderId || folderId,
          fileId: effectiveFileId || fileId,
          destinationFolderId: effectiveDestinationFolderId || destinationFolderId,
          file: normalizedFile,
          pageSize: effectivePageSize
            ? Number.parseInt(effectivePageSize as string, 10)
            : undefined,
          pageToken: effectivePageToken?.trim() || undefined,
          query: effectiveQuery,
          mimeType: effectiveMimeType === 'auto' ? undefined : effectiveMimeType,
          type: shareType,
          starred: starredValue,
          sendNotification: sendNotificationValue,
          removeFromCurrent: removeFromCurrentValue,
          includeRevisions: includeRevisionsValue,
          includeDeleted: includeDeletedValue,
          transferOwnership: rest.role === 'owner' ? true : undefined,
          orderBy: effectiveOrderBy?.trim() || undefined,
          driveId: effectiveDriveId?.trim() || undefined,
          startModifiedTime:
            operation === 'list_comments'
              ? commentsStartModifiedTime?.trim() || undefined
              : undefined,
          expirationTime: isUserOrGroupShare ? shareExpirationTime?.trim() || undefined : undefined,
          allowFileDiscovery: allowFileDiscoveryValue,
          moveToNewOwnersRoot: moveToNewOwnersRootValue,
          ...rest,
          ...operationParams,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Google Drive access token' },
    uploadFolderId: { type: 'string', description: 'Parent folder for upload/create' },
    createFolderParentId: { type: 'string', description: 'Parent folder for create folder' },
    listFolderId: { type: 'string', description: 'Folder to list files from' },
    copyDestFolderId: { type: 'string', description: 'Destination folder for copy' },
    moveDestFolderId: { type: 'string', description: 'Destination folder for move' },
    downloadFileId: { type: 'string', description: 'File to download' },
    getFileId: { type: 'string', description: 'File to get info for' },
    getContentFileId: { type: 'string', description: 'File to get content from' },
    copyFileId: { type: 'string', description: 'File to copy' },
    moveFileId: { type: 'string', description: 'File to move' },
    updateFileId: { type: 'string', description: 'File to update' },
    trashFileId: { type: 'string', description: 'File to trash' },
    untrashFileId: { type: 'string', description: 'File to restore from trash' },
    deleteFileId: { type: 'string', description: 'File to delete' },
    shareFileId: { type: 'string', description: 'File to share' },
    unshareFileId: { type: 'string', description: 'File to unshare' },
    listPermissionsFileId: { type: 'string', description: 'File to list permissions for' },
    exportFileId: { type: 'string', description: 'File to export' },
    listRevisionsFileId: { type: 'string', description: 'File to list revisions for' },
    getRevisionFileId: { type: 'string', description: 'File the revision belongs to' },
    listCommentsFileId: { type: 'string', description: 'File to list comments for' },
    createCommentFileId: { type: 'string', description: 'File to comment on' },
    deleteCommentFileId: { type: 'string', description: 'File the comment belongs to' },
    replyCommentFileId: { type: 'string', description: 'File the comment to reply to is on' },
    resolveCommentFileId: { type: 'string', description: 'File the comment to resolve is on' },
    updatePermissionFileId: { type: 'string', description: 'File the permission to update is on' },
    listAccessProposalsFileId: { type: 'string', description: 'File to list access requests for' },
    resolveAccessProposalFileId: {
      type: 'string',
      description: 'File the access request to resolve is for',
    },
    listLabelsFileId: { type: 'string', description: 'File to list labels for' },
    modifyLabelsFileId: { type: 'string', description: 'File to modify labels on' },
    replyCommentId: { type: 'string', description: 'Comment ID to reply to' },
    replyContent: { type: 'string', description: 'Text of the reply' },
    resolveCommentId: { type: 'string', description: 'Comment ID to resolve' },
    resolveContent: { type: 'string', description: 'Optional reply posted with the resolution' },
    updatePermissionId: { type: 'string', description: 'Permission ID to update' },
    updatePermissionRole: { type: 'string', description: 'New permission role' },
    updatePermissionExpirationTime: {
      type: 'string',
      description: 'RFC 3339 time the updated permission expires',
    },
    updatePermissionRemoveExpiration: {
      type: 'string',
      description: 'Whether to remove the permission expiration',
    },
    accessProposalsPageSize: {
      type: 'string',
      description: 'Results per page for access requests',
    },
    accessProposalsPageToken: {
      type: 'string',
      description: 'Pagination token for access requests',
    },
    proposalId: { type: 'string', description: 'Access request ID to resolve' },
    proposalAction: { type: 'string', description: 'ACCEPT or DENY an access request' },
    proposalRole: { type: 'string', description: 'Role to grant when accepting an access request' },
    proposalSendNotification: {
      type: 'string',
      description: 'Whether to notify the requester of the decision',
    },
    labelsMaxResults: { type: 'string', description: 'Results per page for file labels' },
    labelsPageToken: { type: 'string', description: 'Pagination token for file labels' },
    labelModifications: { type: 'json', description: 'Label modifications to apply to a file' },
    drivesQuery: { type: 'string', description: 'Search query for shared drives' },
    drivesPageSize: { type: 'string', description: 'Results per page for shared drives' },
    drivesPageToken: { type: 'string', description: 'Pagination token for shared drives' },
    drivesUseDomainAdminAccess: {
      type: 'string',
      description: "List all of the domain's shared drives as an administrator",
    },
    driveName: { type: 'string', description: 'Name of the shared drive to create' },
    driveRequestId: {
      type: 'string',
      description:
        'Request ID for creating a shared drive; re-running with the same ID returns 409 instead of a duplicate, and a blank one is generated per run',
    },
    removeFromCurrent: {
      type: 'string',
      description: 'Whether to remove from current folder when moving',
    },
    includeRevisions: { type: 'string', description: 'Whether to include revision history' },
    fileName: { type: 'string', description: 'File or folder name' },
    file: { type: 'json', description: 'File to upload (UserFile object)' },
    content: { type: 'string', description: 'Text content to upload' },
    mimeType: { type: 'string', description: 'File MIME type or export format' },
    query: { type: 'string', description: 'Search query' },
    pageSize: { type: 'number', description: 'Results per page' },
    pageToken: { type: 'string', description: 'Pagination token from a previous nextPageToken' },
    newName: { type: 'string', description: 'New name for copied file' },
    name: { type: 'string', description: 'New name for file' },
    description: { type: 'string', description: 'New description for file' },
    starred: { type: 'string', description: 'Star or unstar the file' },
    addParents: { type: 'string', description: 'Folder IDs to add file to' },
    removeParents: { type: 'string', description: 'Folder IDs to remove file from' },
    shareType: { type: 'string', description: 'Type of sharing (user, group, domain, anyone)' },
    role: { type: 'string', description: 'Permission role' },
    email: { type: 'string', description: 'Email address to share with' },
    domain: { type: 'string', description: 'Domain to share with' },
    sendNotification: { type: 'string', description: 'Send notification email' },
    emailMessage: { type: 'string', description: 'Custom notification message' },
    permissionId: { type: 'string', description: 'Permission ID to remove' },
    exportMimeType: { type: 'string', description: 'Target MIME type to export to' },
    revisionId: { type: 'string', description: 'Revision ID to retrieve' },
    revisionsPageSize: { type: 'string', description: 'Results per page for revisions' },
    commentId: { type: 'string', description: 'Comment ID to delete' },
    anchor: { type: 'string', description: 'Anchor region for a new comment' },
    includeDeleted: { type: 'string', description: 'Include deleted comments when listing' },
    commentsPageSize: { type: 'string', description: 'Results per page for comments' },
    listOrderBy: { type: 'string', description: 'Sort order when listing files' },
    searchOrderBy: { type: 'string', description: 'Sort order when searching files' },
    listDriveId: { type: 'string', description: 'Shared drive to restrict listing to' },
    searchDriveId: { type: 'string', description: 'Shared drive to restrict search to' },
    permissionsPageSize: { type: 'string', description: 'Results per page for permissions' },
    commentsStartModifiedTime: {
      type: 'string',
      description: 'Only list comments modified after this RFC 3339 time',
    },
    shareExpirationTime: {
      type: 'string',
      description: 'RFC 3339 time when a user or group permission expires',
    },
    shareAllowFileDiscovery: {
      type: 'string',
      description: 'Whether a domain or anyone permission is discoverable in search',
    },
    shareMoveToNewOwnersRoot: {
      type: 'boolean',
      description: "Move the file to the new owner's My Drive root when transferring ownership",
    },
  },
  outputs: {
    file: { type: 'file', description: 'Downloaded file stored in execution files' },
    files: { type: 'json', description: 'List of files' },
    metadata: { type: 'json', description: 'Complete file metadata (from download)' },
    content: { type: 'string', description: 'File content as text' },
    nextPageToken: { type: 'string', description: 'Token for fetching the next page of results' },
    incompleteSearch: {
      type: 'boolean',
      description: 'Whether a list or search was incomplete and some results may be missing',
    },
    permission: { type: 'json', description: 'Permission details' },
    permissions: { type: 'json', description: 'List of permissions' },
    user: { type: 'json', description: 'User information' },
    storageQuota: { type: 'json', description: 'Storage quota information' },
    canCreateDrives: { type: 'boolean', description: 'Whether user can create shared drives' },
    importFormats: { type: 'json', description: 'Map of MIME types that can be imported' },
    exportFormats: {
      type: 'json',
      description: 'Map of Google Workspace MIME types and export formats',
    },
    maxUploadSize: { type: 'string', description: 'Maximum upload size in bytes' },
    deleted: { type: 'boolean', description: 'Whether file or comment was deleted' },
    removed: { type: 'boolean', description: 'Whether permission was removed' },
    exportedMimeType: { type: 'string', description: 'MIME type a file was exported to' },
    revisions: { type: 'json', description: 'List of file revisions' },
    revision: { type: 'json', description: 'A single file revision' },
    comments: { type: 'json', description: 'List of file comments' },
    comment: { type: 'json', description: 'A single file comment' },
    commentId: { type: 'string', description: 'ID of a deleted comment' },
    reply: { type: 'json', description: 'A reply to a comment' },
    drives: { type: 'json', description: 'List of shared drives' },
    drive: { type: 'json', description: 'A shared drive' },
    labels: { type: 'json', description: 'Labels applied to a file' },
    modifiedLabels: { type: 'json', description: 'Labels added or changed on a file' },
    accessProposals: { type: 'json', description: 'Pending access requests on a file' },
    resolved: { type: 'boolean', description: 'Whether an access request was resolved' },
    proposalId: { type: 'string', description: 'ID of a resolved access request' },
    action: { type: 'string', description: 'Decision applied to an access request' },
  },
  triggers: {
    enabled: true,
    available: ['google_drive_poller'],
  },
}

export const GoogleDriveBlockMeta = {
  tags: ['cloud', 'google-workspace', 'document-processing'],
  url: 'https://workspace.google.com/products/drive',
  templates: [
    {
      icon: BookOpen,
      title: 'Google Drive personal notes assistant',
      prompt:
        'Create a knowledge base and connect it to my Google Drive, Notion, or Obsidian so all my notes, docs, and articles are automatically synced and embedded. Then build an agent that I can ask anything — it should answer with citations and deploy as a chat endpoint.',
      modules: ['knowledge-base', 'agent'],
      category: 'productivity',
      tags: ['individual', 'research', 'team'],
      alsoIntegrations: ['notion', 'obsidian'],
    },
    {
      icon: GoogleDriveIcon,
      title: 'Google Drive knowledge search',
      prompt:
        'Create a knowledge base connected to my Google Drive so all documents, spreadsheets, and presentations are automatically synced and searchable. Then build an agent I can ask things like "find the board deck from last quarter" or "what were the KPIs in the marketing plan?" and get answers with doc links.',
      modules: ['knowledge-base', 'agent'],
      category: 'productivity',
      tags: ['individual', 'team', 'research'],
    },
    {
      icon: GoogleDriveIcon,
      title: 'Google Drive contract intake',
      prompt:
        'Create a workflow that watches a Google Drive intake folder for new contract PDFs, extracts clauses with Reducto, writes structured terms to a table, and pings legal in Slack.',
      modules: ['files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'automation'],
      alsoIntegrations: ['reducto', 'slack'],
    },
    {
      icon: GoogleDriveIcon,
      title: 'Google Drive new-hire kit deployer',
      prompt:
        'Build a workflow triggered by a new hire in Greenhouse that copies the standard Google Drive onboarding folder, shares it with the new hire, and writes the link into the onboarding tracker.',
      modules: ['files', 'agent', 'workflows'],
      category: 'operations',
      tags: ['hr', 'automation'],
      alsoIntegrations: ['greenhouse'],
    },
    {
      icon: GoogleDriveIcon,
      title: 'Google Drive retention enforcer',
      prompt:
        'Create a scheduled monthly workflow that finds Google Drive files past the retention horizon, requires owner approval over Slack, and archives or deletes per the policy.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['legal', 'enterprise'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: GoogleDriveIcon,
      title: 'Drive intake auto-filer',
      prompt:
        "Build a workflow that watches a Google Drive intake folder for new uploads, reads each file's content to classify it by type and customer, creates the right destination folder, and moves the file there with a renamed, consistent filename.",
      modules: ['agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'document-processing'],
    },
    {
      icon: BookOpen,
      title: 'Drive document Q&A assistant',
      prompt:
        'Create a knowledge base synced from a Google Drive folder, then build an agent that searches the synced documents to answer team questions and replies with the answer plus a link to the source file in Drive.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'research', 'sync'],
    },
  ],
  skills: [
    {
      name: 'find-file-in-drive',
      description:
        'Search Google Drive with query syntax to locate files by name, type, content, or date.',
      content:
        "# Find a File in Drive\n\nLocate files using Drive query syntax.\n\n## Steps\n1. Translate the request into a Drive query. Common clauses: `name contains 'term'`, `fullText contains 'term'`, `mimeType = 'application/pdf'`, `modifiedTime > '2024-01-01T00:00:00'`, `'email' in owners`, `trashed = false`.\n2. Run the Search Files operation with that query and a Results Per Page value.\n3. If results are too broad, add `and` clauses (file type, owner, date) to narrow.\n4. For a chosen result, run Get File Info for full metadata.\n\n## Output\nA list of matching files: name, type, owner, modified date, and the file ID. Highlight the single best match if the intent was specific.",
    },
    {
      name: 'organize-files-into-folders',
      description:
        'Create folders and move or copy files in Google Drive to keep storage organized.',
      content:
        '# Organize Files into Folders\n\nFile and tidy Drive content.\n\n## Steps\n1. Identify the target structure: which folder should exist and what goes in it.\n2. If the destination folder does not exist, run Create Folder (set its parent if needed) and capture the new folder ID.\n3. For each file to relocate, run Move File with the destination folder ID. Use Copy File instead when the original must stay in place.\n4. Optionally run Update File to rename files to a consistent convention.\n\n## Output\nA summary of what was created and moved: destination folder link, count of files relocated, and any renames applied.',
    },
    {
      name: 'share-file-with-people',
      description:
        'Grant access to a Google Drive file for users, groups, a domain, or anyone with the link.',
      content:
        '# Share a File\n\nGrant access to a Drive file with the right permission level.\n\n## Steps\n1. Obtain the file ID (select it or run Search Files).\n2. Decide the share target: a specific user/group email, an entire domain, or anyone with the link.\n3. Choose the permission level: Viewer (reader), Commenter, or Editor (writer).\n4. Run the Share File operation with the target and role. For user/group shares, optionally include a notification message.\n\n## Output\nConfirm who now has access and at what level, plus the file link. Avoid `anyone` unless explicitly requested.',
    },
    {
      name: 'read-file-content',
      description:
        'Extract the text content of a Google Drive file, exporting Workspace files to a usable format.',
      content:
        '# Read File Content\n\nPull the text out of a Drive file for downstream use.\n\n## Steps\n1. Obtain the file ID.\n2. Run the Get File Content operation. For Google Docs/Sheets/Slides, set Export Format (Auto picks the best, or choose Plain Text / PDF / DOCX explicitly).\n3. For non-Workspace files (PDF, TXT), the content is returned directly.\n4. Use the returned text for summarization, extraction, or indexing.\n\n## Output\nReturn the extracted content (or a summary of it if large), noting the file name and the export format used.',
    },
  ],
} as const satisfies BlockMeta
