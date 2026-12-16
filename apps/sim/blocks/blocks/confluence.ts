import { Search } from '@sim/emcn-legacy/icons'
import { ConfluenceIcon, PagerDutyIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  normalizeFileInput,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/** Canonical basic/advanced pair for the page target, shared by both versions. */
const PAGE_FIELD = ['pageId', 'manualPageId'] as const

/**
 * Canonical basic/advanced pair for the space target. V2 only — the legacy
 * block has no space picker, so it names `spaceId` on its own.
 */
const SPACE_FIELD = ['spaceSelector', 'spaceId'] as const

/** Canonical basic/advanced pair for V1 operations that require a space key. */
const SPACE_KEY_FIELD = ['spaceKeySelector', 'manualSpaceKey'] as const

/** Canonical upload/reference pair for an attachment's file. V2 only. */
const ATTACHMENT_FILE_FIELD = ['attachmentFileUpload', 'attachmentFileReference'] as const

export const ConfluenceBlock: BlockConfig = {
  type: 'confluence',
  name: 'Confluence (Legacy)',
  description: 'Manage Confluence pages, comments, and attachments',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'confluence_v2' },
  authMode: AuthMode.OAuth,
  longDescription:
    'Read, create, update, delete pages, manage comments, attachments, labels, and search content.',
  docsLink: 'https://docs.sim.ai/integrations/confluence',
  category: 'tools',
  integrationType: IntegrationType.Documents,
  bgColor: '#FFFFFF',
  icon: ConfluenceIcon,
  canvasPresentation: {
    defaultTitle: 'Confluence',
    sentences: {
      byOperation: {
        read: [{ text: 'Read page', field: PAGE_FIELD, core: true }],
        create: [
          { text: 'Create page', field: 'title', core: true },
          { text: 'in space', field: 'spaceId' },
        ],
        update: [
          { text: 'Update page', field: PAGE_FIELD, core: true },
          { text: ', setting title to', field: 'title' },
        ],
        delete: [{ text: 'Delete page', field: PAGE_FIELD, core: true }],
        search: [
          { text: 'Search content for', field: 'query', core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        create_comment: [
          { text: 'Comment', field: 'comment', core: true },
          { text: 'on page', field: PAGE_FIELD, core: true },
        ],
        list_comments: [
          { text: 'List comments on page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        update_comment: [
          { text: 'Rewrite comment', field: 'commentId', core: true },
          { text: 'as', field: 'comment' },
        ],
        delete_comment: [
          { text: 'Delete comment', field: 'commentId', core: true },
          { text: 'from page', field: PAGE_FIELD },
        ],
        upload_attachment: [
          { text: 'Attach', field: 'attachmentFile', core: true },
          { text: 'to page', field: PAGE_FIELD, core: true },
        ],
        list_attachments: [
          { text: 'List attachments on page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        delete_attachment: [
          { text: 'Delete attachment', field: 'attachmentId', core: true },
          { text: 'from page', field: PAGE_FIELD },
        ],
        list_labels: [{ text: 'List labels on page', field: PAGE_FIELD, core: true }],
        get_space: [{ text: 'Read space', field: 'spaceId', core: true }],
        list_spaces: ['List spaces', { text: ', up to', field: 'limit', after: 'results' }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Page', id: 'read' },
        { label: 'Create Page', id: 'create' },
        { label: 'Update Page', id: 'update' },
        { label: 'Delete Page', id: 'delete' },
        { label: 'Search Content', id: 'search' },
        { label: 'Create Comment', id: 'create_comment' },
        { label: 'List Comments', id: 'list_comments' },
        { label: 'Update Comment', id: 'update_comment' },
        { label: 'Delete Comment', id: 'delete_comment' },
        { label: 'Upload Attachment', id: 'upload_attachment' },
        { label: 'List Attachments', id: 'list_attachments' },
        { label: 'Delete Attachment', id: 'delete_attachment' },
        { label: 'List Labels', id: 'list_labels' },
        { label: 'Get Space', id: 'get_space' },
        { label: 'List Spaces', id: 'list_spaces' },
      ],
      value: () => 'read',
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'Enter Confluence domain (e.g., company.atlassian.net)',
      required: true,
    },
    {
      id: 'credential',
      title: 'Confluence Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'confluence',
      requiredScopes: getScopesForService('confluence'),
      placeholder: 'Select Confluence account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Confluence Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'pageId',
      title: 'Select Page',
      type: 'file-selector',
      canonicalParamId: 'pageId',
      serviceId: 'confluence',
      selectorKey: 'confluence.pages',
      placeholder: 'Select Confluence page',
      dependsOn: ['credential', 'domain'],
      mode: 'basic',
      required: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'create_comment',
          'list_comments',
          'list_attachments',
          'list_labels',
          'upload_attachment',
        ],
      },
    },
    {
      id: 'manualPageId',
      title: 'Page ID',
      type: 'short-input',
      canonicalParamId: 'pageId',
      placeholder: 'Enter Confluence page ID',
      mode: 'advanced',
      required: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'create_comment',
          'list_comments',
          'list_attachments',
          'list_labels',
          'upload_attachment',
        ],
      },
    },
    {
      id: 'spaceId',
      title: 'Space ID',
      type: 'short-input',
      placeholder: 'Enter Confluence space ID',
      required: { field: 'operation', value: ['create', 'get_space'] },
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter title for the page',
      required: { field: 'operation', value: 'create' },
      condition: { field: 'operation', value: ['create', 'update'] },
    },
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Enter content for the page',
      required: { field: 'operation', value: 'create' },
      condition: { field: 'operation', value: ['create', 'update'] },
    },
    {
      id: 'parentId',
      title: 'Parent Page ID',
      type: 'short-input',
      placeholder: 'Enter parent page ID (optional)',
      condition: { field: 'operation', value: 'create' },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Enter search query',
      required: true,
      condition: { field: 'operation', value: 'search' },
    },
    {
      id: 'comment',
      title: 'Comment Text',
      type: 'long-input',
      placeholder: 'Enter comment text',
      required: true,
      condition: { field: 'operation', value: ['create_comment', 'update_comment'] },
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter comment ID',
      required: true,
      condition: { field: 'operation', value: ['update_comment', 'delete_comment'] },
    },
    {
      id: 'attachmentId',
      title: 'Attachment ID',
      type: 'short-input',
      placeholder: 'Enter attachment ID',
      required: true,
      condition: { field: 'operation', value: 'delete_attachment' },
    },
    {
      id: 'attachmentFile',
      title: 'File',
      type: 'file-upload',
      placeholder: 'Select file to upload',
      required: true,
      condition: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'attachmentFileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Optional custom file name',
      condition: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'attachmentComment',
      title: 'Comment',
      type: 'short-input',
      placeholder: 'Optional comment for the attachment',
      condition: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'labelName',
      title: 'Label Name',
      type: 'short-input',
      placeholder: 'Enter label name',
      required: true,
      condition: { field: 'operation', value: ['add_label', 'remove_label'] },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Enter maximum number of results (default: 25)',
      condition: {
        field: 'operation',
        value: ['search', 'list_comments', 'list_attachments', 'list_spaces'],
      },
    },
  ],
  tools: {
    access: [
      'confluence_retrieve',
      'confluence_update',
      'confluence_create_page',
      'confluence_delete_page',
      'confluence_search',
      'confluence_create_comment',
      'confluence_list_comments',
      'confluence_update_comment',
      'confluence_delete_comment',
      'confluence_upload_attachment',
      'confluence_list_attachments',
      'confluence_delete_attachment',
      'confluence_list_labels',
      'confluence_get_space',
      'confluence_list_spaces',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read':
            return 'confluence_retrieve'
          case 'create':
            return 'confluence_create_page'
          case 'update':
            return 'confluence_update'
          case 'delete':
            return 'confluence_delete_page'
          case 'search':
            return 'confluence_search'
          case 'create_comment':
            return 'confluence_create_comment'
          case 'list_comments':
            return 'confluence_list_comments'
          case 'update_comment':
            return 'confluence_update_comment'
          case 'delete_comment':
            return 'confluence_delete_comment'
          case 'upload_attachment':
            return 'confluence_upload_attachment'
          case 'list_attachments':
            return 'confluence_list_attachments'
          case 'delete_attachment':
            return 'confluence_delete_attachment'
          case 'list_labels':
            return 'confluence_list_labels'
          case 'get_space':
            return 'confluence_get_space'
          case 'list_spaces':
            return 'confluence_list_spaces'
          default:
            return 'confluence_retrieve'
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          pageId,
          attachmentFile,
          attachmentFileName,
          attachmentComment,
          ...rest
        } = params

        const effectivePageId = pageId ? String(pageId).trim() : ''

        if (mapperOperation(params, context) === 'upload_attachment') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            file: blockFieldOrToolArg(context, attachmentFile, rest.file),
            fileName: blockFieldOrToolArg(context, attachmentFileName, rest.fileName),
            comment: blockFieldOrToolArg(context, attachmentComment, rest.comment),
          }
        }

        return {
          credential: oauthCredential,
          pageId: effectivePageId || undefined,
          ...rest,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    domain: { type: 'string', description: 'Confluence domain' },
    oauthCredential: { type: 'string', description: 'Confluence access token' },
    pageId: { type: 'string', description: 'Page identifier (canonical param)' },
    spaceId: { type: 'string', description: 'Space identifier' },
    title: { type: 'string', description: 'Page title' },
    content: { type: 'string', description: 'Page content' },
    parentId: { type: 'string', description: 'Parent page identifier' },
    query: { type: 'string', description: 'Search query' },
    comment: { type: 'string', description: 'Comment text' },
    commentId: { type: 'string', description: 'Comment identifier' },
    attachmentId: { type: 'string', description: 'Attachment identifier' },
    attachmentFile: { type: 'json', description: 'File to upload as attachment (canonical param)' },
    attachmentFileName: { type: 'string', description: 'Custom file name for attachment' },
    attachmentComment: { type: 'string', description: 'Comment for the attachment' },
    labelName: { type: 'string', description: 'Label name' },
    limit: { type: 'number', description: 'Maximum number of results' },
  },
  outputs: {
    ts: { type: 'string', description: 'Timestamp' },
    pageId: { type: 'string', description: 'Page identifier' },
    content: { type: 'string', description: 'Page content' },
    body: { type: 'json', description: 'Page body with storage format' },
    title: { type: 'string', description: 'Page title' },
    url: { type: 'string', description: 'Page or resource URL' },
    success: { type: 'boolean', description: 'Operation success status' },
    deleted: { type: 'boolean', description: 'Deletion status' },
    added: { type: 'boolean', description: 'Addition status' },
    removed: { type: 'boolean', description: 'Removal status' },
    updated: { type: 'boolean', description: 'Update status' },
    results: { type: 'array', description: 'Search results' },
    comments: { type: 'array', description: 'List of comments' },
    attachments: { type: 'array', description: 'List of attachments' },
    labels: { type: 'array', description: 'List of labels' },
    spaces: { type: 'array', description: 'List of spaces' },
    commentId: { type: 'string', description: 'Comment identifier' },
    attachmentId: { type: 'string', description: 'Attachment identifier' },
    fileSize: { type: 'number', description: 'Attachment file size in bytes' },
    mediaType: { type: 'string', description: 'Attachment MIME type' },
    downloadUrl: { type: 'string', description: 'Attachment download URL' },
    labelName: { type: 'string', description: 'Label name' },
    spaceId: { type: 'string', description: 'Space identifier' },
    name: { type: 'string', description: 'Space name' },
    key: { type: 'string', description: 'Space key' },
    type: { type: 'string', description: 'Space or content type' },
    status: { type: 'string', description: 'Space status' },
  },
}

export const ConfluenceV2Block: BlockConfig = {
  ...ConfluenceBlock,
  sunset: undefined,
  type: 'confluence_v2',
  name: 'Confluence',
  hideFromToolbar: false,
  canvasPresentation: {
    defaultTitle: 'Confluence',
    /*
     * The domain, email and API token exist only so attachment content can be
     * downloaded — none of them narrows what fires. The webhook is registered
     * on the site rather than on a space, so the site is the scope to name.
     */
    triggerSentences: {
      default: ['Run on', { field: 'selectedTriggerId', core: true }, 'anywhere in the site'],
    },
    sentences: {
      byOperation: {
        read: [{ text: 'Read page', field: PAGE_FIELD, core: true }],
        create: [
          { text: 'Create page', field: 'title', core: true },
          { text: 'in', field: SPACE_FIELD },
        ],
        update: [
          { text: 'Update page', field: PAGE_FIELD, core: true },
          { text: ', setting title to', field: 'title' },
        ],
        delete: [{ text: 'Delete page', field: PAGE_FIELD, core: true }],
        list_pages_in_space: [
          { text: 'List pages in', field: SPACE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_page_children: [
          { text: 'List child pages of', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_page_ancestors: [{ text: 'List ancestors of page', field: PAGE_FIELD, core: true }],
        list_page_versions: [
          { text: 'List versions of page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_page_version: [
          { text: 'Read version', field: 'versionNumber', core: true },
          { text: 'of page', field: PAGE_FIELD, core: true },
        ],
        list_page_properties: [
          { text: 'List properties of page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        create_page_property: [
          { text: 'Add property', field: 'propertyKey', core: true },
          { text: 'to page', field: PAGE_FIELD, core: true },
        ],
        delete_page_property: [
          { text: 'Delete property', field: 'propertyId', core: true },
          { text: 'from page', field: PAGE_FIELD, core: true },
        ],
        search: [
          { text: 'Search content for', field: 'query', core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        search_in_space: [
          { text: 'Search', field: SPACE_KEY_FIELD, core: true },
          { text: 'for', field: 'query' },
        ],
        list_blogposts: ['List blog posts', { text: ', up to', field: 'limit', after: 'results' }],
        get_blogpost: [{ text: 'Read blog post', field: 'blogPostId', core: true }],
        create_blogpost: [
          { text: 'Create blog post', field: 'title', core: true },
          { text: 'in', field: SPACE_FIELD },
        ],
        update_blogpost: [
          { text: 'Update blog post', field: 'blogPostId', core: true },
          { text: ', setting title to', field: 'title' },
        ],
        delete_blogpost: [{ text: 'Delete blog post', field: 'blogPostId', core: true }],
        list_blogposts_in_space: [
          { text: 'List blog posts in', field: SPACE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        create_comment: [
          { text: 'Comment', field: 'comment', core: true },
          { text: 'on page', field: PAGE_FIELD, core: true },
        ],
        list_comments: [
          { text: 'List comments on page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        update_comment: [
          { text: 'Rewrite comment', field: 'commentId', core: true },
          { text: 'as', field: 'comment' },
        ],
        delete_comment: [
          { text: 'Delete comment', field: 'commentId', core: true },
          { text: 'from page', field: PAGE_FIELD },
        ],
        upload_attachment: [
          { text: 'Attach', field: ATTACHMENT_FILE_FIELD, core: true },
          { text: 'to page', field: PAGE_FIELD, core: true },
        ],
        list_attachments: [
          { text: 'List attachments on page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        delete_attachment: [
          { text: 'Delete attachment', field: 'attachmentId', core: true },
          { text: 'from page', field: PAGE_FIELD },
        ],
        list_labels: [
          { text: 'List labels on page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        add_label: [
          { text: 'Add label', field: 'labelName', core: true },
          { text: 'to page', field: PAGE_FIELD },
        ],
        delete_label: [
          { text: 'Remove label', field: 'labelName', core: true },
          { text: 'from page', field: PAGE_FIELD },
        ],
        get_pages_by_label: [
          { text: 'List pages with label', field: 'labelId', core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_space_labels: [
          { text: 'List labels used in', field: SPACE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_space: [{ text: 'Read space', field: SPACE_FIELD, core: true }],
        create_space: [
          { text: 'Create space', field: 'spaceName', core: true },
          { text: 'with key', field: 'spaceKey' },
        ],
        update_space: [
          { text: 'Update space', field: SPACE_FIELD, core: true },
          { text: ', renaming it', field: 'title' },
        ],
        delete_space: [{ text: 'Delete space', field: SPACE_FIELD, core: true }],
        list_spaces: ['List spaces', { text: ', up to', field: 'limit', after: 'results' }],
        list_space_properties: [
          { text: 'List properties of space', field: SPACE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        create_space_property: [
          { text: 'Add property', field: 'spacePropertyKey', core: true },
          { text: 'to space', field: SPACE_FIELD, core: true },
        ],
        delete_space_property: [
          { text: 'Delete property', field: 'spacePropertyId', core: true },
          { text: 'from space', field: SPACE_FIELD, core: true },
        ],
        list_space_permissions: [
          { text: 'List permissions on', field: SPACE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_page_descendants: [
          { text: 'List every descendant of page', field: PAGE_FIELD, core: true },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        list_tasks: [
          'List inline tasks',
          { text: ', assigned to', field: 'taskAssignedTo' },
          { text: ', up to', field: 'limit', after: 'results' },
        ],
        get_task: [{ text: 'Read task', field: 'taskId', core: true }],
        update_task: [
          { text: 'Update the status of task', field: 'taskId', core: true },
          { text: 'to', field: 'taskStatus' },
        ],
        get_user: [{ text: 'Read the profile of user', field: 'accountId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Page', id: 'read' },
        { label: 'Create Page', id: 'create' },
        { label: 'Update Page', id: 'update' },
        { label: 'Delete Page', id: 'delete' },
        { label: 'List Pages in Space', id: 'list_pages_in_space' },
        { label: 'Get Page Children', id: 'get_page_children' },
        { label: 'Get Page Ancestors', id: 'get_page_ancestors' },
        { label: 'List Page Versions', id: 'list_page_versions' },
        { label: 'Get Page Version', id: 'get_page_version' },
        { label: 'List Page Properties', id: 'list_page_properties' },
        { label: 'Create Page Property', id: 'create_page_property' },
        { label: 'Delete Page Property', id: 'delete_page_property' },
        { label: 'Search Content', id: 'search' },
        { label: 'Search in Space', id: 'search_in_space' },
        { label: 'List Blog Posts', id: 'list_blogposts' },
        { label: 'Get Blog Post', id: 'get_blogpost' },
        { label: 'Create Blog Post', id: 'create_blogpost' },
        { label: 'Update Blog Post', id: 'update_blogpost' },
        { label: 'Delete Blog Post', id: 'delete_blogpost' },
        { label: 'List Blog Posts in Space', id: 'list_blogposts_in_space' },
        { label: 'Create Comment', id: 'create_comment' },
        { label: 'List Comments', id: 'list_comments' },
        { label: 'Update Comment', id: 'update_comment' },
        { label: 'Delete Comment', id: 'delete_comment' },
        { label: 'Upload Attachment', id: 'upload_attachment' },
        { label: 'List Attachments', id: 'list_attachments' },
        { label: 'Delete Attachment', id: 'delete_attachment' },
        { label: 'List Labels', id: 'list_labels' },
        { label: 'Add Label', id: 'add_label' },
        { label: 'Delete Label', id: 'delete_label' },
        { label: 'Get Pages by Label', id: 'get_pages_by_label' },
        { label: 'List Space Labels', id: 'list_space_labels' },
        { label: 'Get Space', id: 'get_space' },
        { label: 'Create Space', id: 'create_space' },
        { label: 'Update Space', id: 'update_space' },
        { label: 'Delete Space', id: 'delete_space' },
        { label: 'List Spaces', id: 'list_spaces' },
        { label: 'List Space Properties', id: 'list_space_properties' },
        { label: 'Create Space Property', id: 'create_space_property' },
        { label: 'Delete Space Property', id: 'delete_space_property' },
        { label: 'List Space Permissions', id: 'list_space_permissions' },
        { label: 'Get Page Descendants', id: 'get_page_descendants' },
        { label: 'List Tasks', id: 'list_tasks' },
        { label: 'Get Task', id: 'get_task' },
        { label: 'Update Task', id: 'update_task' },
        { label: 'Get User', id: 'get_user' },
      ],
      value: () => 'read',
    },
    {
      id: 'credential',
      title: 'Confluence Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'confluence',
      requiredScopes: getScopesForService('confluence'),
      placeholder: 'Select Confluence account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Confluence Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'short-input',
      placeholder: 'Enter Confluence domain (e.g., company.atlassian.net)',
      required: true,
    },
    {
      id: 'pageId',
      title: 'Select Page',
      type: 'file-selector',
      canonicalParamId: 'pageId',
      serviceId: 'confluence',
      selectorKey: 'confluence.pages',
      placeholder: 'Select Confluence page',
      dependsOn: ['credential', 'domain'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [
          'list_pages_in_space',
          'list_blogposts',
          'get_blogpost',
          'update_blogpost',
          'delete_blogpost',
          'list_blogposts_in_space',
          'search',
          'search_in_space',
          'get_space',
          'create_space',
          'update_space',
          'delete_space',
          'list_spaces',
          'get_pages_by_label',
          'list_space_labels',
          'list_space_permissions',
          'list_space_properties',
          'create_space_property',
          'delete_space_property',
          'list_tasks',
          'get_task',
          'update_task',
          'get_user',
        ],
        not: true,
      },
      required: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'create_comment',
          'list_comments',
          'list_attachments',
          'list_labels',
          'upload_attachment',
          'add_label',
          'delete_label',
          'delete_page_property',
          'get_page_children',
          'get_page_ancestors',
          'list_page_versions',
          'get_page_version',
          'list_page_properties',
          'create_page_property',
          'get_page_descendants',
        ],
      },
    },
    {
      id: 'manualPageId',
      title: 'Page ID',
      type: 'short-input',
      canonicalParamId: 'pageId',
      placeholder: 'Enter Confluence page ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'list_pages_in_space',
          'list_blogposts',
          'get_blogpost',
          'update_blogpost',
          'delete_blogpost',
          'list_blogposts_in_space',
          'search',
          'search_in_space',
          'get_space',
          'create_space',
          'update_space',
          'delete_space',
          'list_spaces',
          'get_pages_by_label',
          'list_space_labels',
          'list_space_permissions',
          'list_space_properties',
          'create_space_property',
          'delete_space_property',
          'list_tasks',
          'get_task',
          'update_task',
          'get_user',
        ],
        not: true,
      },
      required: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'create_comment',
          'list_comments',
          'list_attachments',
          'list_labels',
          'upload_attachment',
          'add_label',
          'delete_label',
          'delete_page_property',
          'get_page_children',
          'get_page_ancestors',
          'list_page_versions',
          'get_page_version',
          'list_page_properties',
          'create_page_property',
          'get_page_descendants',
        ],
      },
    },
    {
      id: 'spaceSelector',
      title: 'Space',
      type: 'project-selector',
      canonicalParamId: 'spaceId',
      serviceId: 'confluence',
      selectorKey: 'confluence.spacesById',
      placeholder: 'Select Confluence space',
      dependsOn: ['credential', 'domain'],
      mode: 'basic',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'create',
          'get_space',
          'update_space',
          'delete_space',
          'list_pages_in_space',
          'create_blogpost',
          'list_blogposts_in_space',
          'list_space_labels',
          'list_space_permissions',
          'list_space_properties',
          'create_space_property',
          'delete_space_property',
        ],
      },
    },
    {
      id: 'spaceId',
      title: 'Space ID',
      type: 'short-input',
      canonicalParamId: 'spaceId',
      placeholder: 'Enter Confluence space ID',
      mode: 'advanced',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'create',
          'get_space',
          'update_space',
          'delete_space',
          'list_pages_in_space',
          'create_blogpost',
          'list_blogposts_in_space',
          'list_space_labels',
          'list_space_permissions',
          'list_space_properties',
          'create_space_property',
          'delete_space_property',
        ],
      },
    },
    {
      id: 'spaceKeySelector',
      title: 'Space',
      type: 'project-selector',
      canonicalParamId: 'selectedSpaceKey',
      serviceId: 'confluence',
      selectorKey: 'confluence.spaces',
      placeholder: 'Select Confluence space',
      dependsOn: ['credential', 'domain'],
      mode: 'basic',
      required: true,
      condition: { field: 'operation', value: 'search_in_space' },
    },
    {
      id: 'manualSpaceKey',
      title: 'Space Key',
      type: 'short-input',
      canonicalParamId: 'selectedSpaceKey',
      placeholder: 'Enter Confluence space key',
      mode: 'advanced',
      required: true,
      condition: { field: 'operation', value: 'search_in_space' },
    },
    {
      id: 'blogPostId',
      title: 'Blog Post ID',
      type: 'short-input',
      placeholder: 'Enter blog post ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['get_blogpost', 'update_blogpost', 'delete_blogpost'],
      },
    },
    {
      id: 'versionNumber',
      title: 'Version Number',
      type: 'short-input',
      placeholder: 'Enter version number',
      required: true,
      condition: { field: 'operation', value: 'get_page_version' },
    },
    {
      id: 'accountId',
      title: 'Account ID',
      type: 'short-input',
      placeholder: 'Enter Atlassian account ID',
      required: true,
      condition: { field: 'operation', value: 'get_user' },
    },
    {
      id: 'taskId',
      title: 'Task ID',
      type: 'short-input',
      placeholder: 'Enter task ID',
      required: true,
      condition: { field: 'operation', value: ['get_task', 'update_task'] },
    },
    {
      id: 'taskStatus',
      title: 'Task Status',
      type: 'dropdown',
      options: [
        { label: 'Complete', id: 'complete' },
        { label: 'Incomplete', id: 'incomplete' },
      ],
      value: () => 'complete',
      condition: { field: 'operation', value: 'update_task' },
    },
    {
      id: 'taskAssignedTo',
      title: 'Assigned To',
      type: 'short-input',
      placeholder: 'Filter by assignee account ID (optional)',
      condition: { field: 'operation', value: 'list_tasks' },
    },
    {
      id: 'spaceName',
      title: 'Space Name',
      type: 'short-input',
      placeholder: 'Enter space name',
      required: true,
      condition: { field: 'operation', value: 'create_space' },
    },
    {
      id: 'spaceKey',
      title: 'Space Key',
      type: 'short-input',
      placeholder: 'Enter space key (e.g., MYSPACE)',
      required: true,
      condition: { field: 'operation', value: 'create_space' },
    },
    {
      id: 'spaceDescription',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter space description (optional)',
      condition: { field: 'operation', value: ['create_space', 'update_space'] },
    },
    {
      id: 'spacePropertyKey',
      title: 'Property Key',
      type: 'short-input',
      placeholder: 'Enter property key/name',
      required: true,
      condition: { field: 'operation', value: 'create_space_property' },
    },
    {
      id: 'spacePropertyValue',
      title: 'Property Value',
      type: 'long-input',
      placeholder: 'Enter property value (JSON supported)',
      condition: { field: 'operation', value: 'create_space_property' },
    },
    {
      id: 'spacePropertyId',
      title: 'Property ID',
      type: 'short-input',
      placeholder: 'Enter property ID to delete',
      required: true,
      condition: { field: 'operation', value: 'delete_space_property' },
    },
    {
      id: 'propertyKey',
      title: 'Property Key',
      type: 'short-input',
      placeholder: 'Enter property key/name',
      required: true,
      condition: { field: 'operation', value: 'create_page_property' },
    },
    {
      id: 'propertyValue',
      title: 'Property Value',
      type: 'long-input',
      placeholder: 'Enter property value (JSON supported)',
      required: true,
      condition: { field: 'operation', value: 'create_page_property' },
    },
    {
      id: 'propertyId',
      title: 'Property ID',
      type: 'short-input',
      placeholder: 'Enter property ID to delete',
      required: true,
      condition: { field: 'operation', value: 'delete_page_property' },
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter title',
      required: { field: 'operation', value: ['create', 'create_blogpost'] },
      condition: {
        field: 'operation',
        value: ['create', 'update', 'create_blogpost', 'update_blogpost', 'update_space'],
      },
    },
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Enter content',
      required: { field: 'operation', value: ['create', 'create_blogpost'] },
      condition: {
        field: 'operation',
        value: ['create', 'update', 'create_blogpost', 'update_blogpost'],
      },
    },
    {
      id: 'parentId',
      title: 'Parent Page ID',
      type: 'short-input',
      placeholder: 'Enter parent page ID (optional)',
      condition: { field: 'operation', value: 'create' },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Enter search query',
      required: true,
      condition: { field: 'operation', value: ['search', 'search_in_space'] },
    },
    {
      id: 'cql',
      title: 'CQL Filter',
      type: 'long-input',
      placeholder: 'type = page AND space = "ENG" AND lastModified > now("-7d")',
      mode: 'advanced',
      condition: { field: 'operation', value: 'search' },
      wandConfig: {
        enabled: true,
        prompt:
          'Write Confluence CQL clauses that are ANDed with a text search. Use fields such as type (page, blogpost, attachment, comment), space, label, creator, contributor, created, lastModified, ancestor, and title, with now("-7d")-style relative dates. Do not include a text ~ clause. Return ONLY the CQL expression.',
        placeholder: 'Describe how to narrow the search',
      },
    },
    {
      id: 'comment',
      title: 'Comment Text',
      type: 'long-input',
      placeholder: 'Enter comment text',
      required: true,
      condition: { field: 'operation', value: ['create_comment', 'update_comment'] },
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter comment ID',
      required: true,
      condition: { field: 'operation', value: ['update_comment', 'delete_comment'] },
    },
    {
      id: 'parentCommentId',
      title: 'Reply To Comment ID',
      type: 'short-input',
      placeholder: 'Enter a footer or inline comment ID to reply to (optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'create_comment' },
    },
    {
      id: 'attachmentId',
      title: 'Attachment ID',
      type: 'short-input',
      placeholder: 'Enter attachment ID',
      required: true,
      condition: { field: 'operation', value: 'delete_attachment' },
    },
    {
      id: 'attachmentFileUpload',
      title: 'File',
      type: 'file-upload',
      canonicalParamId: 'attachmentFile',
      placeholder: 'Select file to upload',
      condition: { field: 'operation', value: 'upload_attachment' },
      mode: 'basic',
      required: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'attachmentFileReference',
      title: 'File',
      type: 'short-input',
      canonicalParamId: 'attachmentFile',
      placeholder: 'Reference file from previous blocks',
      condition: { field: 'operation', value: 'upload_attachment' },
      mode: 'advanced',
      required: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'attachmentFileName',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'Optional custom file name',
      condition: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'attachmentComment',
      title: 'Comment',
      type: 'short-input',
      placeholder: 'Optional comment for the attachment',
      condition: { field: 'operation', value: 'upload_attachment' },
    },
    {
      id: 'labelName',
      title: 'Label Name',
      type: 'short-input',
      placeholder: 'Enter label name',
      required: true,
      condition: { field: 'operation', value: ['add_label', 'delete_label'] },
    },
    {
      id: 'labelPrefix',
      title: 'Label Prefix',
      type: 'dropdown',
      options: [
        { label: 'Global (default)', id: 'global' },
        { label: 'My', id: 'my' },
        { label: 'Team', id: 'team' },
        { label: 'System', id: 'system' },
      ],
      value: () => 'global',
      condition: { field: 'operation', value: 'add_label' },
    },
    {
      id: 'labelId',
      title: 'Label ID',
      type: 'short-input',
      placeholder: 'Enter label ID',
      required: true,
      condition: { field: 'operation', value: 'get_pages_by_label' },
    },
    {
      id: 'blogPostStatus',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'Published (current)', id: 'current' },
        { label: 'Draft', id: 'draft' },
      ],
      value: () => 'current',
      condition: { field: 'operation', value: 'create_blogpost' },
    },
    {
      id: 'purge',
      title: 'Permanently Delete',
      type: 'switch',
      condition: { field: 'operation', value: 'delete' },
    },
    {
      id: 'bodyFormat',
      title: 'Body Format',
      type: 'dropdown',
      options: [
        { label: 'Storage (default)', id: 'storage' },
        { label: 'Atlas Doc Format', id: 'atlas_doc_format' },
        { label: 'View', id: 'view' },
        { label: 'Export View', id: 'export_view' },
      ],
      value: () => 'storage',
      condition: { field: 'operation', value: 'list_comments' },
    },
    {
      id: 'commentType',
      title: 'Comment Type',
      type: 'dropdown',
      options: [
        { label: 'Footer (default)', id: 'footer' },
        { label: 'Inline', id: 'inline' },
      ],
      value: () => 'footer',
      condition: { field: 'operation', value: 'list_comments' },
    },
    {
      id: 'contentBodyFormat',
      title: 'Body Format',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Storage', id: 'storage' },
        { label: 'Atlas Doc Format', id: 'atlas_doc_format' },
      ],
      value: () => '',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_blogpost', 'list_pages_in_space', 'list_blogposts_in_space'],
      },
    },
    {
      id: 'limit',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Enter maximum number of results (default: 50, max: 250)',
      condition: {
        field: 'operation',
        value: [
          'search',
          'search_in_space',
          'list_comments',
          'list_attachments',
          'list_spaces',
          'list_pages_in_space',
          'list_blogposts',
          'list_blogposts_in_space',
          'get_page_children',
          'list_page_versions',
          'list_page_properties',
          'list_labels',
          'get_pages_by_label',
          'list_space_labels',
          'get_page_descendants',
          'list_space_permissions',
          'list_space_properties',
          'list_tasks',
        ],
      },
    },
    {
      id: 'cursor',
      title: 'Pagination Cursor',
      type: 'short-input',
      placeholder: 'Enter cursor from previous response (optional)',
      condition: {
        field: 'operation',
        value: [
          'list_comments',
          'list_attachments',
          'list_spaces',
          'list_pages_in_space',
          'list_blogposts',
          'list_blogposts_in_space',
          'get_page_children',
          'list_page_versions',
          'list_page_properties',
          'list_labels',
          'get_pages_by_label',
          'list_space_labels',
          'get_page_descendants',
          'list_space_permissions',
          'list_space_properties',
          'list_tasks',
        ],
      },
    },
    {
      id: 'searchCursor',
      title: 'Pagination Cursor',
      type: 'short-input',
      placeholder: 'Enter nextCursor from a previous search (optional)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['search', 'search_in_space'] },
    },

    ...getTrigger('confluence_page_created').subBlocks,
    ...getTrigger('confluence_page_updated').subBlocks,
    ...getTrigger('confluence_page_removed').subBlocks,
    ...getTrigger('confluence_page_moved').subBlocks,
    ...getTrigger('confluence_page_restored').subBlocks,
    ...getTrigger('confluence_page_permissions_updated').subBlocks,
    ...getTrigger('confluence_comment_created').subBlocks,
    ...getTrigger('confluence_comment_removed').subBlocks,
    ...getTrigger('confluence_comment_updated').subBlocks,
    ...getTrigger('confluence_blog_created').subBlocks,
    ...getTrigger('confluence_blog_updated').subBlocks,
    ...getTrigger('confluence_blog_removed').subBlocks,
    ...getTrigger('confluence_blog_restored').subBlocks,
    ...getTrigger('confluence_attachment_created').subBlocks,
    ...getTrigger('confluence_attachment_removed').subBlocks,
    ...getTrigger('confluence_attachment_updated').subBlocks,
    ...getTrigger('confluence_space_created').subBlocks,
    ...getTrigger('confluence_space_updated').subBlocks,
    ...getTrigger('confluence_space_removed').subBlocks,
    ...getTrigger('confluence_label_added').subBlocks,
    ...getTrigger('confluence_label_removed').subBlocks,
    ...getTrigger('confluence_user_created').subBlocks,
    ...getTrigger('confluence_webhook').subBlocks,
  ],
  triggers: {
    enabled: true,
    available: [
      'confluence_page_created',
      'confluence_page_updated',
      'confluence_page_removed',
      'confluence_page_moved',
      'confluence_page_restored',
      'confluence_page_permissions_updated',
      'confluence_comment_created',
      'confluence_comment_removed',
      'confluence_comment_updated',
      'confluence_blog_created',
      'confluence_blog_updated',
      'confluence_blog_removed',
      'confluence_blog_restored',
      'confluence_attachment_created',
      'confluence_attachment_removed',
      'confluence_attachment_updated',
      'confluence_space_created',
      'confluence_space_updated',
      'confluence_space_removed',
      'confluence_label_added',
      'confluence_label_removed',
      'confluence_user_created',
      'confluence_webhook',
    ],
  },
  tools: {
    access: [
      'confluence_retrieve',
      'confluence_update',
      'confluence_create_page',
      'confluence_delete_page',
      'confluence_list_pages_in_space',
      'confluence_get_page_children',
      'confluence_get_page_ancestors',
      'confluence_list_page_versions',
      'confluence_get_page_version',
      'confluence_list_page_properties',
      'confluence_create_page_property',
      'confluence_delete_page_property',
      'confluence_search',
      'confluence_search_in_space',
      'confluence_list_blogposts',
      'confluence_get_blogpost',
      'confluence_create_blogpost',
      'confluence_list_blogposts_in_space',
      'confluence_create_comment',
      'confluence_list_comments',
      'confluence_update_comment',
      'confluence_delete_comment',
      'confluence_upload_attachment',
      'confluence_list_attachments',
      'confluence_delete_attachment',
      'confluence_list_labels',
      'confluence_add_label',
      'confluence_delete_label',
      'confluence_get_pages_by_label',
      'confluence_list_space_labels',
      'confluence_get_space',
      'confluence_create_space',
      'confluence_update_space',
      'confluence_delete_space',
      'confluence_list_spaces',
      'confluence_list_space_properties',
      'confluence_create_space_property',
      'confluence_delete_space_property',
      'confluence_list_space_permissions',
      'confluence_get_page_descendants',
      'confluence_list_tasks',
      'confluence_get_task',
      'confluence_update_task',
      'confluence_update_blogpost',
      'confluence_delete_blogpost',
      'confluence_get_user',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read':
            return 'confluence_retrieve'
          case 'create':
            return 'confluence_create_page'
          case 'update':
            return 'confluence_update'
          case 'delete':
            return 'confluence_delete_page'
          case 'list_pages_in_space':
            return 'confluence_list_pages_in_space'
          case 'get_page_children':
            return 'confluence_get_page_children'
          case 'get_page_ancestors':
            return 'confluence_get_page_ancestors'
          case 'list_page_versions':
            return 'confluence_list_page_versions'
          case 'get_page_version':
            return 'confluence_get_page_version'
          case 'list_page_properties':
            return 'confluence_list_page_properties'
          case 'create_page_property':
            return 'confluence_create_page_property'
          case 'delete_page_property':
            return 'confluence_delete_page_property'
          case 'search':
            return 'confluence_search'
          case 'search_in_space':
            return 'confluence_search_in_space'
          case 'list_blogposts':
            return 'confluence_list_blogposts'
          case 'get_blogpost':
            return 'confluence_get_blogpost'
          case 'create_blogpost':
            return 'confluence_create_blogpost'
          case 'update_blogpost':
            return 'confluence_update_blogpost'
          case 'delete_blogpost':
            return 'confluence_delete_blogpost'
          case 'list_blogposts_in_space':
            return 'confluence_list_blogposts_in_space'
          case 'create_comment':
            return 'confluence_create_comment'
          case 'list_comments':
            return 'confluence_list_comments'
          case 'update_comment':
            return 'confluence_update_comment'
          case 'delete_comment':
            return 'confluence_delete_comment'
          case 'upload_attachment':
            return 'confluence_upload_attachment'
          case 'list_attachments':
            return 'confluence_list_attachments'
          case 'delete_attachment':
            return 'confluence_delete_attachment'
          case 'list_labels':
            return 'confluence_list_labels'
          case 'add_label':
            return 'confluence_add_label'
          case 'delete_label':
            return 'confluence_delete_label'
          case 'get_pages_by_label':
            return 'confluence_get_pages_by_label'
          case 'list_space_labels':
            return 'confluence_list_space_labels'
          case 'get_space':
            return 'confluence_get_space'
          case 'create_space':
            return 'confluence_create_space'
          case 'update_space':
            return 'confluence_update_space'
          case 'delete_space':
            return 'confluence_delete_space'
          case 'list_spaces':
            return 'confluence_list_spaces'
          case 'list_space_properties':
            return 'confluence_list_space_properties'
          case 'create_space_property':
            return 'confluence_create_space_property'
          case 'delete_space_property':
            return 'confluence_delete_space_property'
          case 'list_space_permissions':
            return 'confluence_list_space_permissions'
          case 'get_page_descendants':
            return 'confluence_get_page_descendants'
          case 'list_tasks':
            return 'confluence_list_tasks'
          case 'get_task':
            return 'confluence_get_task'
          case 'update_task':
            return 'confluence_update_task'
          case 'get_user':
            return 'confluence_get_user'
          default:
            return 'confluence_retrieve'
        }
      },
      params: (params, context) => {
        const {
          oauthCredential,
          pageId,
          attachmentFile,
          attachmentFileName,
          attachmentComment,
          blogPostId,
          versionNumber,
          accountId,
          propertyKey,
          propertyValue,
          propertyId,
          labelPrefix,
          labelId,
          blogPostStatus,
          purge,
          bodyFormat,
          cursor,
          taskId,
          taskStatus,
          taskAssignedTo,
          spaceName,
          spaceKey,
          selectedSpaceKey,
          spaceDescription,
          spacePropertyKey,
          spacePropertyValue,
          spacePropertyId,
          commentType,
          contentBodyFormat,
          parentCommentId,
          cql,
          searchCursor,
          file: modelFile,
          ...rest
        } = params
        const op = mapperOperation(params, context)

        const effectivePageId = pageId ? String(pageId).trim() : ''
        const scopedBodyFormat =
          ['get_blogpost', 'list_pages_in_space', 'list_blogposts_in_space'].includes(op) &&
          contentBodyFormat
            ? { bodyFormat: contentBodyFormat }
            : {}

        if (op === 'add_label') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            prefix: blockFieldOrToolArg(context, labelPrefix, rest.prefix) || 'global',
          }
        }

        if (op === 'create_blogpost') {
          return {
            ...rest,
            credential: oauthCredential,
            status: blockFieldOrToolArg(context, blogPostStatus, rest.status) || 'current',
          }
        }

        if (op === 'delete') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            purge: purge || false,
          }
        }

        if (op === 'list_comments') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            bodyFormat: bodyFormat || 'storage',
            cursor: cursor || undefined,
            commentType: commentType || undefined,
          }
        }

        if (op === 'create_comment') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            parentCommentId: parentCommentId ? String(parentCommentId).trim() : undefined,
          }
        }

        if (op === 'search') {
          return {
            ...rest,
            credential: oauthCredential,
            cql: cql || undefined,
            cursor: searchCursor || toolCallArg(context, cursor) || undefined,
          }
        }

        // Operations that support generic cursor pagination.
        // get_pages_by_label, list_space_labels, and list_tasks have dedicated handlers
        // below that pass cursor along with their required params.
        const supportsCursor = [
          'list_attachments',
          'list_spaces',
          'list_pages_in_space',
          'list_blogposts',
          'list_blogposts_in_space',
          'get_page_children',
          'list_page_versions',
          'list_page_properties',
          'list_labels',
          'get_page_descendants',
          'list_space_permissions',
          'list_space_properties',
        ]

        if (supportsCursor.includes(op) && cursor) {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId || undefined,
            cursor,
            ...scopedBodyFormat,
          }
        }

        if (op === 'create_page_property') {
          if (!propertyKey && !toolCallArg(context, rest.key)) {
            throw new Error('Property key is required for this operation.')
          }
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            key: blockFieldOrToolArg(context, propertyKey, rest.key),
            value: blockFieldOrToolArg(context, propertyValue, rest.value),
          }
        }

        if (op === 'delete_page_property') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            propertyId,
          }
        }

        if (op === 'get_pages_by_label') {
          return {
            ...rest,
            credential: oauthCredential,
            labelId,
            cursor: cursor || undefined,
          }
        }

        if (op === 'list_space_labels') {
          return {
            ...rest,
            credential: oauthCredential,
            cursor: cursor || undefined,
          }
        }

        if (op === 'upload_attachment') {
          const normalizedFile = normalizeFileInput(
            attachmentFile ?? toolCallArg(context, modelFile),
            { single: true }
          )
          if (!normalizedFile) {
            throw new Error('File is required for upload attachment operation.')
          }
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            file: normalizedFile,
            fileName: blockFieldOrToolArg(context, attachmentFileName, rest.fileName),
            comment: blockFieldOrToolArg(context, attachmentComment, rest.comment),
          }
        }

        if (op === 'get_user') {
          return {
            ...rest,
            credential: oauthCredential,
            accountId: accountId ? String(accountId).trim() : undefined,
          }
        }

        if (op === 'update_blogpost' || op === 'delete_blogpost') {
          return {
            ...rest,
            credential: oauthCredential,
            blogPostId: blogPostId || undefined,
          }
        }

        if (op === 'create_space') {
          return {
            ...rest,
            credential: oauthCredential,
            name: blockFieldOrToolArg(context, spaceName, rest.name),
            key: blockFieldOrToolArg(context, spaceKey, rest.key),
            description: blockFieldOrToolArg(context, spaceDescription, rest.description),
          }
        }

        if (op === 'search_in_space') {
          return {
            ...rest,
            credential: oauthCredential,
            spaceKey: selectedSpaceKey || toolCallArg(context, spaceKey),
            cursor: searchCursor || toolCallArg(context, cursor) || undefined,
          }
        }

        if (op === 'update_space') {
          return {
            ...rest,
            credential: oauthCredential,
            name: blockFieldOrToolArg(context, spaceName || rest.title, rest.name),
            description: blockFieldOrToolArg(context, spaceDescription, rest.description),
          }
        }

        if (op === 'delete_space') {
          return {
            ...rest,
            credential: oauthCredential,
          }
        }

        if (op === 'create_space_property') {
          return {
            ...rest,
            credential: oauthCredential,
            key: blockFieldOrToolArg(context, spacePropertyKey, rest.key),
            value: blockFieldOrToolArg(context, spacePropertyValue, rest.value),
          }
        }

        if (op === 'delete_space_property') {
          return {
            ...rest,
            credential: oauthCredential,
            propertyId: spacePropertyId || toolCallArg(context, propertyId),
          }
        }

        if (op === 'list_space_permissions' || op === 'list_space_properties') {
          return {
            ...rest,
            credential: oauthCredential,
            cursor: cursor || undefined,
          }
        }

        if (op === 'get_page_descendants') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId,
            cursor: cursor || undefined,
          }
        }

        if (op === 'get_task') {
          return {
            ...rest,
            credential: oauthCredential,
            taskId,
          }
        }

        if (op === 'update_task') {
          return {
            ...rest,
            credential: oauthCredential,
            taskId,
            status: blockFieldOrToolArg(context, taskStatus, rest.status),
          }
        }

        if (op === 'list_tasks') {
          return {
            ...rest,
            credential: oauthCredential,
            pageId: effectivePageId || undefined,
            assignedTo: blockFieldOrToolArg(context, taskAssignedTo, rest.assignedTo) || undefined,
            status: blockFieldOrToolArg(context, taskStatus, rest.status) || undefined,
            cursor: cursor || undefined,
          }
        }

        return {
          ...rest,
          credential: oauthCredential,
          pageId: effectivePageId || undefined,
          blogPostId: blogPostId || undefined,
          versionNumber: versionNumber ? Number.parseInt(String(versionNumber), 10) : undefined,
          ...scopedBodyFormat,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    domain: { type: 'string', description: 'Confluence domain' },
    oauthCredential: { type: 'string', description: 'Confluence access token' },
    pageId: { type: 'string', description: 'Page identifier' },
    spaceId: { type: 'string', description: 'Space identifier' },
    selectedSpaceKey: { type: 'string', description: 'Selected space key' },
    blogPostId: { type: 'string', description: 'Blog post identifier' },
    versionNumber: { type: 'number', description: 'Page version number' },
    accountId: { type: 'string', description: 'Atlassian account ID' },
    propertyKey: { type: 'string', description: 'Property key/name' },
    propertyValue: { type: 'json', description: 'Property value (JSON)' },
    title: { type: 'string', description: 'Page or blog post title' },
    content: { type: 'string', description: 'Page or blog post content' },
    parentId: { type: 'string', description: 'Parent page identifier' },
    query: { type: 'string', description: 'Search query' },
    comment: { type: 'string', description: 'Comment text' },
    commentId: { type: 'string', description: 'Comment identifier' },
    attachmentId: { type: 'string', description: 'Attachment identifier' },
    attachmentFile: { type: 'json', description: 'File to upload as attachment (canonical param)' },
    attachmentFileName: { type: 'string', description: 'Custom file name for attachment' },
    attachmentComment: { type: 'string', description: 'Comment for the attachment' },
    labelName: { type: 'string', description: 'Label name' },
    labelId: { type: 'string', description: 'Label identifier' },
    labelPrefix: { type: 'string', description: 'Label prefix (global, my, team, system)' },
    propertyId: { type: 'string', description: 'Property identifier' },
    blogPostStatus: { type: 'string', description: 'Blog post status (current or draft)' },
    purge: { type: 'boolean', description: 'Permanently delete instead of moving to trash' },
    bodyFormat: { type: 'string', description: 'Body format for comments' },
    commentType: { type: 'string', description: 'Comment type to list (footer or inline)' },
    contentBodyFormat: {
      type: 'string',
      description: 'Body format for blog post and page list/get operations',
    },
    parentCommentId: { type: 'string', description: 'Comment ID to reply to' },
    cql: { type: 'string', description: 'Extra CQL clauses ANDed with the search query' },
    searchCursor: { type: 'string', description: 'Pagination cursor for search operations' },
    limit: { type: 'number', description: 'Maximum number of results' },
    cursor: { type: 'string', description: 'Pagination cursor from previous response' },
    taskId: { type: 'string', description: 'Task identifier' },
    taskStatus: { type: 'string', description: 'Task status (complete or incomplete)' },
    taskAssignedTo: { type: 'string', description: 'Filter tasks by assignee account ID' },
    spaceName: { type: 'string', description: 'Space name for create/update' },
    spaceKey: { type: 'string', description: 'Space key for create or scoped search' },
    spaceDescription: { type: 'string', description: 'Space description' },
    spacePropertyKey: { type: 'string', description: 'Space property key' },
    spacePropertyValue: { type: 'json', description: 'Space property value' },
    spacePropertyId: { type: 'string', description: 'Space property identifier' },
  },
  outputs: {
    ts: { type: 'string', description: 'Timestamp' },
    pageId: { type: 'string', description: 'Page identifier' },
    content: { type: 'string', description: 'Page content' },
    body: { type: 'json', description: 'Page body with storage format' },
    title: { type: 'string', description: 'Page title' },
    url: { type: 'string', description: 'Page or resource URL' },
    success: { type: 'boolean', description: 'Operation success status' },
    deleted: { type: 'boolean', description: 'Deletion status' },
    added: { type: 'boolean', description: 'Addition status' },
    removed: { type: 'boolean', description: 'Removal status' },
    updated: { type: 'boolean', description: 'Update status' },
    results: { type: 'array', description: 'Search results' },
    pages: { type: 'array', description: 'List of pages' },
    children: { type: 'array', description: 'List of child pages' },
    ancestors: { type: 'array', description: 'List of ancestor pages' },
    comments: { type: 'array', description: 'List of comments' },
    commentId: { type: 'string', description: 'Comment identifier' },
    attachments: { type: 'array', description: 'List of attachments' },
    attachmentId: { type: 'string', description: 'Attachment identifier' },
    fileSize: { type: 'number', description: 'Attachment file size in bytes' },
    mediaType: { type: 'string', description: 'Attachment MIME type' },
    downloadUrl: { type: 'string', description: 'Attachment download URL' },
    labels: { type: 'array', description: 'List of labels' },
    labelName: { type: 'string', description: 'Label name' },
    labelId: { type: 'string', description: 'Label identifier' },
    spaces: { type: 'array', description: 'List of spaces' },
    spaceId: { type: 'string', description: 'Space identifier' },
    name: { type: 'string', description: 'Space name' },
    key: { type: 'string', description: 'Space key' },
    type: { type: 'string', description: 'Space or content type' },
    status: { type: 'string', description: 'Space status' },
    blogPosts: { type: 'array', description: 'List of blog posts' },
    blogPostId: { type: 'string', description: 'Blog post identifier' },
    versions: { type: 'array', description: 'List of page versions' },
    version: { type: 'json', description: 'Version information' },
    versionNumber: { type: 'number', description: 'Version number' },
    properties: { type: 'array', description: 'List of page properties' },
    propertyId: { type: 'string', description: 'Property identifier' },
    propertyKey: { type: 'string', description: 'Property key' },
    propertyValue: { type: 'json', description: 'Property value' },
    accountId: { type: 'string', description: 'Atlassian account ID' },
    displayName: { type: 'string', description: 'User display name' },
    email: { type: 'string', description: 'User email address' },
    accountType: { type: 'string', description: 'Account type (atlassian, app, customer)' },
    profilePicture: { type: 'string', description: 'Path to user profile picture' },
    publicName: { type: 'string', description: 'User public name' },
    tasks: { type: 'array', description: 'List of tasks' },
    taskId: { type: 'string', description: 'Task identifier' },
    descendants: { type: 'array', description: 'List of descendant pages' },
    permissions: { type: 'array', description: 'List of space permissions' },
    homepageId: { type: 'string', description: 'Space homepage ID' },
    description: { type: 'json', description: 'Space description' },
    nextCursor: { type: 'string', description: 'Cursor for fetching next page of results' },
    totalSize: { type: 'number', description: 'Total number of matching search results' },
    ownerId: { type: 'string', description: 'Account ID of the current page owner (Read Page)' },
    lastOwnerId: {
      type: 'string',
      description: 'Account ID of the previous page owner (Read Page)',
    },
    parentType: { type: 'string', description: 'Parent content type (Read Page)' },
    parentId: { type: 'string', description: 'Parent page identifier' },
    parentCommentId: {
      type: 'string',
      description: 'Parent comment ID when the comment is a reply',
    },
    spaceOwnerId: { type: 'string', description: 'Account ID of the space owner (Get Space)' },
    webUrl: { type: 'string', description: 'URL to view the blog post or comment in Confluence' },
    authorId: { type: 'string', description: 'Account ID of the content author' },
    createdAt: { type: 'string', description: 'ISO 8601 creation timestamp' },
    spaceKey: { type: 'string', description: 'Space key that was searched (Search in Space)' },
  },
}

export const ConfluenceBlockMeta = {
  tags: ['knowledge-base', 'content-management', 'note-taking'],
  url: 'https://www.atlassian.com/software/confluence',
  templates: [
    {
      icon: PagerDutyIcon,
      title: 'PagerDuty incident coordinator',
      prompt:
        'Create a knowledge base connected to my Confluence or Notion with runbooks and incident procedures. Then build a workflow triggered by PagerDuty incidents that searches the runbooks, gathers related Datadog alerts, identifies the on-call rotation, and posts a comprehensive incident brief to Slack.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['devops', 'engineering', 'automation'],
      alsoIntegrations: ['notion', 'pagerduty', 'datadog', 'slack'],
    },
    {
      icon: ConfluenceIcon,
      title: 'Confluence knowledge base sync',
      prompt:
        'Create a knowledge base connected to my Confluence workspace so all wiki pages are automatically synced and searchable. Then build a scheduled workflow that identifies stale pages not updated in 90 days and sends a Slack reminder to page owners to review them.',
      modules: ['knowledge-base', 'scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'sync', 'team'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: Search,
      title: 'Confluence multi-source knowledge hub',
      prompt:
        'Create a knowledge base and connect it to Confluence, Notion, and Google Drive so all my company documentation is automatically synced, chunked, and embedded. Then deploy a Q&A agent that can answer questions across all sources with citations.',
      modules: ['knowledge-base', 'scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'team', 'sync', 'automation'],
      alsoIntegrations: ['notion', 'google_drive'],
    },
    {
      icon: ConfluenceIcon,
      title: 'Confluence weekly contributor digest',
      prompt:
        'Build a scheduled workflow that aggregates the week’s new and updated Confluence pages, identifies top contributors, and posts a digest to the team Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ConfluenceIcon,
      title: 'Confluence space migration helper',
      prompt:
        'Create a workflow that takes a source Confluence space, copies pages into a target space with rewritten internal links, attachments, and labels, and writes a mapping table for redirects.',
      modules: ['files', 'tables', 'agent', 'workflows'],
      category: 'operations',
      tags: ['enterprise', 'sync'],
    },
    {
      icon: ConfluenceIcon,
      title: 'Confluence question router',
      prompt:
        'Build a workflow that watches a Confluence space for new questions, finds the right SME via labels, pings them on Slack, and updates the question page with a sourced answer once available.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'communication'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: Search,
      title: 'Confluence knowledge assistant',
      prompt:
        'Create a knowledge base synced from a Confluence space, then build a Slack agent that searches Confluence pages to answer team questions, cites the source page, and offers to create a new page when an answer is missing.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'research', 'communication'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'publish-meeting-notes',
      description:
        'Create a Confluence page with structured meeting notes including attendees, decisions, and action items in the right space.',
      content:
        '# Publish Meeting Notes to Confluence\n\nTurn raw meeting notes into a clean, structured Confluence page.\n\n## Steps\n1. Confirm the target space and any parent page.\n2. Structure the notes into sections: attendees, agenda, decisions, and action items with owners.\n3. Create the page with a clear, dated title.\n4. Return the page URL.\n\n## Output\nA confirmation with the new page title and link, plus the list of action items captured.',
    },
    {
      name: 'update-doc-page',
      description:
        'Read an existing Confluence page, apply updates, and save it back, respecting version control to avoid conflicts.',
      content:
        '# Update a Confluence Page\n\nSafely edit an existing documentation page.\n\n## Steps\n1. Read the target page to get its current content and version number.\n2. Apply the requested changes to the body, preserving existing structure and formatting.\n3. Update the page, incrementing the version number by one to avoid optimistic-locking conflicts.\n4. If the update fails on a version conflict, re-read and retry.\n\n## Output\nA confirmation of the updated page with its new version number and link.',
    },
    {
      name: 'search-knowledge',
      description:
        'Search Confluence content for a topic and summarize the most relevant pages with links for quick reference.',
      content:
        '# Search Confluence Knowledge\n\nFind and summarize documentation on a topic.\n\n## Steps\n1. Search content using the topic keywords, optionally scoped to a space.\n2. Read the top matching pages.\n3. Summarize what each page covers and how it relates to the question.\n\n## Output\nA short briefing answering the question, with links to the source pages cited.',
    },
    {
      name: 'collect-page-feedback',
      description:
        'List and summarize comments on a Confluence page so you can triage feedback and open questions.',
      content:
        '# Collect Confluence Page Feedback\n\nGather and organize comments left on a page.\n\n## Steps\n1. Read the target page to confirm its identity.\n2. List all comments on the page.\n3. Group comments into themes: questions, corrections, and approvals.\n\n## Output\nA digest of comment themes with any unresolved questions flagged for follow-up.',
    },
  ],
} as const satisfies BlockMeta
