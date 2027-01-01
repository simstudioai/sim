import { FigmaIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  mapperOperation,
  noChangeOptionsUnless,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
} from '@/blocks/utils'

const FILE_KEY_OPERATIONS = [
  'figma_get_file',
  'figma_get_file_nodes',
  'figma_get_file_metadata',
  'figma_get_file_versions',
  'figma_render_images',
  'figma_get_image_fills',
  'figma_list_comments',
  'figma_add_comment',
  'figma_delete_comment',
  'figma_list_comment_reactions',
  'figma_add_comment_reaction',
  'figma_delete_comment_reaction',
  'figma_list_file_components',
  'figma_list_file_component_sets',
  'figma_list_file_styles',
  'figma_list_dev_resources',
  'figma_delete_dev_resource',
  'figma_get_local_variables',
  'figma_get_published_variables',
  'figma_update_variables',
  'figma_get_library_actions',
  'figma_get_library_usages',
]
const NODE_TREE_OPERATIONS = ['figma_get_file', 'figma_get_file_nodes']
const VERSIONED_OPERATIONS = ['figma_get_file', 'figma_get_file_nodes', 'figma_render_images']
const NODE_IDS_OPERATIONS = ['figma_get_file_nodes', 'figma_render_images']
const COMMENT_ID_OPERATIONS = [
  'figma_delete_comment',
  'figma_list_comment_reactions',
  'figma_add_comment_reaction',
  'figma_delete_comment_reaction',
]
const EMOJI_OPERATIONS = ['figma_add_comment_reaction', 'figma_delete_comment_reaction']
const TEAM_LIBRARY_OPERATIONS = [
  'figma_list_team_components',
  'figma_list_team_component_sets',
  'figma_list_team_styles',
]
const TEAM_OPERATIONS = ['figma_list_team_folders', ...TEAM_LIBRARY_OPERATIONS]
const FOLDER_OPERATIONS = ['figma_list_subfolders', 'figma_list_folder_files']
const KEY_OPERATIONS = ['figma_get_component', 'figma_get_component_set', 'figma_get_style']
const DEV_RESOURCE_WRITE_OPERATIONS = ['figma_create_dev_resources', 'figma_update_dev_resources']
const WEBHOOK_ID_OPERATIONS = [
  'figma_get_webhook',
  'figma_update_webhook',
  'figma_delete_webhook',
  'figma_list_webhook_requests',
]
const WEBHOOK_CONTEXT_OPERATIONS = ['figma_create_webhook', 'figma_list_webhooks']
const WEBHOOK_WRITE_OPERATIONS = ['figma_create_webhook', 'figma_update_webhook']
const ANALYTICS_OPERATIONS = ['figma_get_library_actions', 'figma_get_library_usages']
const CURSOR_OPERATIONS = [
  'figma_list_comment_reactions',
  'figma_list_webhooks',
  ...ANALYTICS_OPERATIONS,
]
const PAGED_OPERATIONS = ['figma_get_file_versions', ...TEAM_LIBRARY_OPERATIONS]
const PAGE_LINK_OPERATIONS = [
  'figma_get_file_versions',
  'figma_list_comment_reactions',
  'figma_list_webhooks',
]

const WEBHOOK_EVENT_OPTIONS = [
  { label: 'File Update', id: 'FILE_UPDATE' },
  { label: 'File Version Update', id: 'FILE_VERSION_UPDATE' },
  { label: 'File Delete', id: 'FILE_DELETE' },
  { label: 'Library Publish', id: 'LIBRARY_PUBLISH' },
  { label: 'File Comment', id: 'FILE_COMMENT' },
  { label: 'Dev Mode Status Update', id: 'DEV_MODE_STATUS_UPDATE' },
]

/** API default for an unset tri-state flag, so an untouched field never overrides Figma's default. */
const DEFAULT_YES_NO_OPTIONS = [
  { label: 'Default', id: '' },
  { label: 'Yes', id: 'true' },
  { label: 'No', id: 'false' },
]

const VARIABLE_CHANGE_WAND = {
  enabled: true,
  prompt:
    'Write the JSON array for the Figma variables API change list the user describes, using only documented fields (action, id, name, variableCollectionId, resolvedType, variableId, modeId, value). Return ONLY the JSON array.',
  placeholder: 'Describe the variables to change...',
  generationType: 'json-array',
} as const

export const FigmaBlock: BlockConfig = {
  type: 'figma',
  name: 'Figma',
  description: 'Read files, export images, and manage comments and webhooks in Figma',
  longDescription:
    'Read Figma files and specific nodes, check file metadata and version history, export frames and layers as PNG, JPG, SVG or PDF, and get the images placed in a file. Read, post, delete and react to comments; browse team folders and files; read published components, component sets and styles; manage Dev Mode resources; read and change variables; read library analytics; and create and manage webhooks. Variables and library analytics need a Figma Enterprise plan.',
  docsLink: 'https://docs.sim.ai/integrations/figma',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#000000',
  icon: FigmaIcon,
  authMode: AuthMode.OAuth,
  canvasPresentation: {
    defaultTitle: 'Figma',
    sentences: {
      byOperation: {
        figma_get_file: [{ text: 'Read', field: 'fileKey', core: true }],
        figma_get_file_nodes: [
          { text: 'Read', field: 'ids', core: true },
          { text: 'in', field: 'fileKey', core: true },
        ],
        figma_get_file_metadata: [{ text: 'Read the details of', field: 'fileKey', core: true }],
        figma_get_file_versions: [{ text: 'List versions of', field: 'fileKey', core: true }],
        figma_render_images: [
          { text: 'Export', field: 'ids', core: true },
          { text: 'from', field: 'fileKey', core: true },
          { text: 'as', field: 'format' },
        ],
        figma_get_image_fills: [{ text: 'Get the images in', field: 'fileKey', core: true }],
        figma_list_comments: [{ text: 'List comments on', field: 'fileKey', core: true }],
        figma_add_comment: [
          { text: 'Comment', field: 'message', core: true },
          { text: 'on', field: 'fileKey', core: true },
        ],
        figma_delete_comment: [
          { text: 'Delete', field: 'commentId', core: true },
          { text: 'from', field: 'fileKey' },
        ],
        figma_list_comment_reactions: [
          { text: 'List reactions to', field: 'commentId', core: true },
        ],
        figma_add_comment_reaction: [
          { text: 'React with', field: 'emoji', core: true },
          { text: 'to', field: 'commentId', core: true },
        ],
        figma_delete_comment_reaction: [
          { text: 'Remove', field: 'emoji', core: true },
          { text: 'from', field: 'commentId', core: true },
        ],
        figma_get_current_user: ['Read the connected user'],
        figma_list_team_folders: [{ text: 'List folders in', field: 'teamId', core: true }],
        figma_list_subfolders: [{ text: 'List folders in', field: 'folderId', core: true }],
        figma_list_folder_files: [{ text: 'List files in', field: 'folderId', core: true }],
        figma_list_team_components: [{ text: 'List components of', field: 'teamId', core: true }],
        figma_list_file_components: [{ text: 'List components in', field: 'fileKey', core: true }],
        figma_get_component: [{ text: 'Read component', field: 'key', core: true }],
        figma_list_team_component_sets: [
          { text: 'List component sets of', field: 'teamId', core: true },
        ],
        figma_list_file_component_sets: [
          { text: 'List component sets in', field: 'fileKey', core: true },
        ],
        figma_get_component_set: [{ text: 'Read component set', field: 'key', core: true }],
        figma_list_team_styles: [{ text: 'List styles of', field: 'teamId', core: true }],
        figma_list_file_styles: [{ text: 'List styles in', field: 'fileKey', core: true }],
        figma_get_style: [{ text: 'Read style', field: 'key', core: true }],
        figma_list_dev_resources: [{ text: 'List dev resources in', field: 'fileKey', core: true }],
        figma_create_dev_resources: ['Add dev resources'],
        figma_update_dev_resources: ['Update dev resources'],
        figma_delete_dev_resource: [{ text: 'Delete', field: 'devResourceId', core: true }],
        figma_get_local_variables: [{ text: 'Read variables in', field: 'fileKey', core: true }],
        figma_get_published_variables: [
          { text: 'Read published variables of', field: 'fileKey', core: true },
        ],
        figma_update_variables: [{ text: 'Change variables in', field: 'fileKey', core: true }],
        figma_get_library_actions: [
          { text: 'Report insertions and detachments in', field: 'fileKey', core: true },
        ],
        figma_get_library_usages: [{ text: 'Report usage of', field: 'fileKey', core: true }],
        figma_list_webhooks: ['List webhooks', { text: 'on', field: 'contextId' }],
        figma_get_webhook: [{ text: 'Read', field: 'webhookId', core: true }],
        figma_create_webhook: [
          { text: 'Send', field: 'eventType', core: true },
          { text: 'events to', field: 'endpoint', core: true },
        ],
        figma_update_webhook: [{ text: 'Update', field: 'webhookId', core: true }],
        figma_delete_webhook: [{ text: 'Delete', field: 'webhookId', core: true }],
        figma_list_webhook_requests: [
          { text: 'List deliveries of', field: 'webhookId', core: true },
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
        { label: 'Get File', id: 'figma_get_file' },
        { label: 'Get File Nodes', id: 'figma_get_file_nodes' },
        { label: 'Get File Metadata', id: 'figma_get_file_metadata' },
        { label: 'Get File Versions', id: 'figma_get_file_versions' },
        { label: 'Render Images', id: 'figma_render_images' },
        { label: 'Get Image Fills', id: 'figma_get_image_fills' },
        { label: 'List Comments', id: 'figma_list_comments' },
        { label: 'Add Comment', id: 'figma_add_comment' },
        { label: 'Delete Comment', id: 'figma_delete_comment' },
        { label: 'List Comment Reactions', id: 'figma_list_comment_reactions' },
        { label: 'Add Comment Reaction', id: 'figma_add_comment_reaction' },
        { label: 'Delete Comment Reaction', id: 'figma_delete_comment_reaction' },
        { label: 'Get Current User', id: 'figma_get_current_user' },
        { label: 'List Team Folders', id: 'figma_list_team_folders' },
        { label: 'List Subfolders', id: 'figma_list_subfolders' },
        { label: 'List Folder Files', id: 'figma_list_folder_files' },
        { label: 'List Team Components', id: 'figma_list_team_components' },
        { label: 'List File Components', id: 'figma_list_file_components' },
        { label: 'Get Component', id: 'figma_get_component' },
        { label: 'List Team Component Sets', id: 'figma_list_team_component_sets' },
        { label: 'List File Component Sets', id: 'figma_list_file_component_sets' },
        { label: 'Get Component Set', id: 'figma_get_component_set' },
        { label: 'List Team Styles', id: 'figma_list_team_styles' },
        { label: 'List File Styles', id: 'figma_list_file_styles' },
        { label: 'Get Style', id: 'figma_get_style' },
        { label: 'List Dev Resources', id: 'figma_list_dev_resources' },
        { label: 'Create Dev Resources', id: 'figma_create_dev_resources' },
        { label: 'Update Dev Resources', id: 'figma_update_dev_resources' },
        { label: 'Delete Dev Resource', id: 'figma_delete_dev_resource' },
        { label: 'Get Local Variables (Enterprise)', id: 'figma_get_local_variables' },
        { label: 'Get Published Variables (Enterprise)', id: 'figma_get_published_variables' },
        { label: 'Update Variables (Enterprise)', id: 'figma_update_variables' },
        { label: 'Get Library Actions (Enterprise)', id: 'figma_get_library_actions' },
        { label: 'Get Library Usages (Enterprise)', id: 'figma_get_library_usages' },
        { label: 'List Webhooks', id: 'figma_list_webhooks' },
        { label: 'Get Webhook', id: 'figma_get_webhook' },
        { label: 'Create Webhook', id: 'figma_create_webhook' },
        { label: 'Update Webhook', id: 'figma_update_webhook' },
        { label: 'Delete Webhook', id: 'figma_delete_webhook' },
        { label: 'List Webhook Requests', id: 'figma_list_webhook_requests' },
      ],
      value: () => 'figma_get_file',
    },
    {
      id: 'credential',
      title: 'Figma Account',
      type: 'oauth-input',
      serviceId: 'figma',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Figma credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Figma Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'fileKey',
      title: 'File Key',
      type: 'short-input',
      placeholder: 'Key from the file URL, e.g. figma.com/design/{fileKey}/...',
      condition: { field: 'operation', value: FILE_KEY_OPERATIONS },
      required: { field: 'operation', value: FILE_KEY_OPERATIONS },
      canvasNoun: 'a file',
    },
    {
      id: 'ids',
      title: 'Node IDs',
      type: 'short-input',
      placeholder: 'Comma-separated node IDs, e.g. 1:2,1:3',
      condition: { field: 'operation', value: NODE_IDS_OPERATIONS },
      required: { field: 'operation', value: NODE_IDS_OPERATIONS },
      canvasNoun: 'nodes',
    },
    {
      id: 'fileNodeIds',
      title: 'Only These Node IDs',
      type: 'short-input',
      placeholder: 'Comma-separated node IDs, e.g. 1:2,1:3',
      condition: { field: 'operation', value: 'figma_get_file' },
      mode: 'advanced',
    },
    {
      id: 'format',
      title: 'Format',
      type: 'dropdown',
      options: [
        { label: 'PNG', id: 'png' },
        { label: 'JPG', id: 'jpg' },
        { label: 'SVG', id: 'svg' },
        { label: 'PDF', id: 'pdf' },
      ],
      value: () => 'png',
      condition: { field: 'operation', value: 'figma_render_images' },
    },
    {
      id: 'scale',
      title: 'Scale',
      type: 'short-input',
      placeholder: '0.01 to 4 (defaults to 1)',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'svgOutlineText',
      title: 'SVG: Text as Outlines',
      type: 'dropdown',
      options: DEFAULT_YES_NO_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'svgSimplifyStroke',
      title: 'SVG: Simplify Strokes',
      type: 'dropdown',
      options: DEFAULT_YES_NO_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'svgIncludeId',
      title: 'SVG: Layer Names as IDs',
      type: 'switch',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'svgIncludeNodeId',
      title: 'SVG: Node IDs as Attributes',
      type: 'switch',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'contentsOnly',
      title: 'Leave Out Overlapping Content',
      type: 'dropdown',
      options: DEFAULT_YES_NO_OPTIONS,
      value: () => '',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'useAbsoluteBounds',
      title: 'Use Full Node Size',
      type: 'switch',
      condition: { field: 'operation', value: 'figma_render_images' },
      mode: 'advanced',
    },
    {
      id: 'version',
      title: 'Version ID',
      type: 'short-input',
      placeholder: 'Defaults to the current version',
      condition: { field: 'operation', value: VERSIONED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'depth',
      title: 'Depth',
      type: 'short-input',
      placeholder: 'e.g. 1 for pages only (defaults to the whole tree)',
      condition: { field: 'operation', value: NODE_TREE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'includeGeometry',
      title: 'Include Vector Data',
      type: 'switch',
      condition: { field: 'operation', value: NODE_TREE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'pluginData',
      title: 'Plugin Data',
      type: 'short-input',
      placeholder: 'Comma-separated plugin IDs and/or shared',
      condition: { field: 'operation', value: NODE_TREE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'branchData',
      title: 'Include Branches',
      type: 'switch',
      condition: { field: 'operation', value: ['figma_get_file', 'figma_list_folder_files'] },
      mode: 'advanced',
    },
    {
      id: 'asMarkdown',
      title: 'Return Markdown',
      type: 'switch',
      condition: { field: 'operation', value: 'figma_list_comments' },
      mode: 'advanced',
    },
    {
      id: 'message',
      title: 'Message',
      type: 'long-input',
      placeholder: 'Enter the comment text',
      condition: { field: 'operation', value: 'figma_add_comment' },
      required: { field: 'operation', value: 'figma_add_comment' },
    },
    {
      id: 'replyToCommentId',
      title: 'Reply To Comment ID',
      type: 'short-input',
      placeholder: 'ID of a top-level comment',
      condition: { field: 'operation', value: 'figma_add_comment' },
      mode: 'advanced',
    },
    {
      id: 'clientMeta',
      title: 'Position',
      type: 'code',
      language: 'json',
      placeholder: '{"node_id": "1:2", "node_offset": {"x": 10, "y": 20}}',
      condition: { field: 'operation', value: 'figma_add_comment' },
      mode: 'advanced',
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter the comment ID',
      condition: { field: 'operation', value: COMMENT_ID_OPERATIONS },
      required: { field: 'operation', value: COMMENT_ID_OPERATIONS },
      canvasNoun: 'a comment',
    },
    {
      id: 'emoji',
      title: 'Emoji',
      type: 'short-input',
      placeholder: 'Shortcode, e.g. :heart: or :+1:',
      condition: { field: 'operation', value: EMOJI_OPERATIONS },
      required: { field: 'operation', value: EMOJI_OPERATIONS },
    },
    {
      id: 'teamId',
      title: 'Team ID',
      type: 'short-input',
      placeholder: 'Number after /team/ in the team page URL',
      condition: { field: 'operation', value: TEAM_OPERATIONS },
      required: { field: 'operation', value: TEAM_OPERATIONS },
      canvasNoun: 'a team',
    },
    {
      id: 'folderId',
      title: 'Folder ID',
      type: 'short-input',
      placeholder: 'Enter the folder ID',
      condition: { field: 'operation', value: FOLDER_OPERATIONS },
      required: { field: 'operation', value: FOLDER_OPERATIONS },
      canvasNoun: 'a folder',
    },
    {
      id: 'key',
      title: 'Key',
      type: 'short-input',
      placeholder: 'Enter the published key',
      canvasNoun: 'a published key',
      condition: { field: 'operation', value: KEY_OPERATIONS },
      required: { field: 'operation', value: KEY_OPERATIONS },
    },
    {
      id: 'nodeIds',
      title: 'Only These Node IDs',
      type: 'short-input',
      placeholder: 'Comma-separated node IDs, e.g. 1:2,1:3',
      condition: { field: 'operation', value: 'figma_list_dev_resources' },
      mode: 'advanced',
    },
    {
      id: 'devResources',
      title: 'Dev Resources',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"name": "Button.tsx", "url": "https://github.com/acme/app/blob/main/Button.tsx", "fileKey": "abc123", "nodeId": "1:2"}]',
      condition: { field: 'operation', value: DEV_RESOURCE_WRITE_OPERATIONS },
      required: { field: 'operation', value: DEV_RESOURCE_WRITE_OPERATIONS },
      wandConfig: {
        enabled: true,
        prompt:
          'Write a JSON array of Figma dev resources. To create, each item has name, url, fileKey and nodeId; to update, each item has id plus a new name and/or url. Return ONLY the JSON array.',
        placeholder: 'Describe the links to add or change...',
        generationType: 'json-array',
      },
    },
    {
      id: 'devResourceId',
      title: 'Dev Resource ID',
      type: 'short-input',
      placeholder: 'Enter the dev resource ID',
      condition: { field: 'operation', value: 'figma_delete_dev_resource' },
      required: { field: 'operation', value: 'figma_delete_dev_resource' },
      canvasNoun: 'a dev resource',
    },
    {
      id: 'variableCollections',
      title: 'Collection Changes',
      type: 'code',
      language: 'json',
      placeholder: '[{"action": "CREATE", "id": "tmp_colors", "name": "Colors"}]',
      condition: { field: 'operation', value: 'figma_update_variables' },
      wandConfig: VARIABLE_CHANGE_WAND,
    },
    {
      id: 'variableModes',
      title: 'Mode Changes',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"action": "CREATE", "id": "tmp_dark", "name": "Dark", "variableCollectionId": "tmp_colors"}]',
      condition: { field: 'operation', value: 'figma_update_variables' },
      wandConfig: VARIABLE_CHANGE_WAND,
    },
    {
      id: 'variables',
      title: 'Variable Changes',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"action": "CREATE", "id": "tmp_primary", "name": "primary", "variableCollectionId": "tmp_colors", "resolvedType": "COLOR"}]',
      condition: { field: 'operation', value: 'figma_update_variables' },
      wandConfig: VARIABLE_CHANGE_WAND,
    },
    {
      id: 'variableModeValues',
      title: 'Values',
      type: 'code',
      language: 'json',
      placeholder:
        '[{"variableId": "tmp_primary", "modeId": "tmp_dark", "value": {"r": 0.1, "g": 0.4, "b": 1, "a": 1}}]',
      condition: { field: 'operation', value: 'figma_update_variables' },
      wandConfig: VARIABLE_CHANGE_WAND,
    },
    {
      id: 'assetType',
      title: 'Asset Type',
      type: 'dropdown',
      options: [
        { label: 'Components', id: 'component' },
        { label: 'Styles', id: 'style' },
        { label: 'Variables', id: 'variable' },
      ],
      value: () => 'component',
      condition: { field: 'operation', value: ANALYTICS_OPERATIONS },
    },
    {
      id: 'actionsGroupBy',
      title: 'Group By',
      type: 'dropdown',
      options: [
        { label: 'Asset', id: 'asset' },
        { label: 'Team', id: 'team' },
      ],
      value: () => 'asset',
      condition: { field: 'operation', value: 'figma_get_library_actions' },
    },
    {
      id: 'usagesGroupBy',
      title: 'Group By',
      type: 'dropdown',
      options: [
        { label: 'Asset', id: 'asset' },
        { label: 'File', id: 'file' },
      ],
      value: () => 'asset',
      condition: { field: 'operation', value: 'figma_get_library_usages' },
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD (defaults to a year ago)',
      condition: { field: 'operation', value: 'figma_get_library_actions' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Write the date the user describes as YYYY-MM-DD. Return ONLY the date, such as 2026-01-31.',
        placeholder: 'Describe the start date',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD (defaults to the latest week)',
      condition: { field: 'operation', value: 'figma_get_library_actions' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt:
          'Write the date the user describes as YYYY-MM-DD. Return ONLY the date, such as 2026-01-31.',
        placeholder: 'Describe the end date',
        generationType: 'timestamp',
      },
    },
    {
      id: 'context',
      title: 'Attached To',
      type: 'dropdown',
      options: [
        { label: 'Team', id: 'team' },
        { label: 'Project', id: 'project' },
        { label: 'File', id: 'file' },
      ],
      value: () => 'team',
      condition: { field: 'operation', value: WEBHOOK_CONTEXT_OPERATIONS },
    },
    {
      id: 'contextId',
      title: 'Team, Project or File ID',
      type: 'short-input',
      placeholder: 'ID of the team, project or file',
      condition: { field: 'operation', value: WEBHOOK_CONTEXT_OPERATIONS },
      required: { field: 'operation', value: 'figma_create_webhook' },
      canvasNoun: 'a team, project or file',
    },
    {
      id: 'planApiId',
      title: 'Plan API ID',
      type: 'short-input',
      placeholder: 'List webhooks across the whole plan instead',
      condition: { field: 'operation', value: 'figma_list_webhooks' },
      mode: 'advanced',
    },
    {
      id: 'webhookId',
      title: 'Webhook ID',
      type: 'short-input',
      placeholder: 'Enter the webhook ID',
      condition: { field: 'operation', value: WEBHOOK_ID_OPERATIONS },
      required: { field: 'operation', value: WEBHOOK_ID_OPERATIONS },
      canvasNoun: 'a webhook',
    },
    {
      id: 'eventType',
      title: 'Event',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(['figma_create_webhook'], WEBHOOK_EVENT_OPTIONS),
      value: (params) => (params?.operation === 'figma_create_webhook' ? 'FILE_UPDATE' : undefined),
      condition: { field: 'operation', value: WEBHOOK_WRITE_OPERATIONS },
    },
    {
      id: 'endpoint',
      title: 'Endpoint URL',
      type: 'short-input',
      placeholder: 'https://example.com/figma-events',
      condition: { field: 'operation', value: WEBHOOK_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'figma_create_webhook' },
    },
    {
      id: 'passcode',
      title: 'Passcode',
      type: 'short-input',
      password: true,
      placeholder: 'Secret Figma sends back with every event',
      condition: { field: 'operation', value: WEBHOOK_WRITE_OPERATIONS },
      required: { field: 'operation', value: 'figma_create_webhook' },
    },
    {
      id: 'status',
      title: 'Status',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['figma_create_webhook'],
        [
          { label: 'Active', id: 'ACTIVE' },
          { label: 'Paused', id: 'PAUSED' },
        ]
      ),
      value: (params) => (params?.operation === 'figma_create_webhook' ? 'ACTIVE' : undefined),
      condition: { field: 'operation', value: WEBHOOK_WRITE_OPERATIONS },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Name or description of the webhook',
      condition: { field: 'operation', value: WEBHOOK_WRITE_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'pageSize',
      title: 'Page Size',
      type: 'short-input',
      placeholder: 'Defaults to 30',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'after',
      title: 'After',
      type: 'short-input',
      placeholder: 'Cursor or version ID to page from',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'before',
      title: 'Before',
      type: 'short-input',
      placeholder: 'Cursor or version ID to page from',
      condition: { field: 'operation', value: PAGED_OPERATIONS },
      mode: 'advanced',
    },
    {
      id: 'cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'Cursor from the previous page',
      condition: { field: 'operation', value: CURSOR_OPERATIONS },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'figma_get_file',
      'figma_get_file_nodes',
      'figma_get_file_metadata',
      'figma_get_file_versions',
      'figma_render_images',
      'figma_get_image_fills',
      'figma_list_comments',
      'figma_add_comment',
      'figma_delete_comment',
      'figma_list_comment_reactions',
      'figma_add_comment_reaction',
      'figma_delete_comment_reaction',
      'figma_get_current_user',
      'figma_list_team_folders',
      'figma_list_subfolders',
      'figma_list_folder_files',
      'figma_list_team_components',
      'figma_list_file_components',
      'figma_get_component',
      'figma_list_team_component_sets',
      'figma_list_file_component_sets',
      'figma_get_component_set',
      'figma_list_team_styles',
      'figma_list_file_styles',
      'figma_get_style',
      'figma_list_dev_resources',
      'figma_create_dev_resources',
      'figma_update_dev_resources',
      'figma_delete_dev_resource',
      'figma_get_local_variables',
      'figma_get_published_variables',
      'figma_update_variables',
      'figma_get_library_actions',
      'figma_get_library_usages',
      'figma_list_webhooks',
      'figma_get_webhook',
      'figma_create_webhook',
      'figma_update_webhook',
      'figma_delete_webhook',
      'figma_list_webhook_requests',
    ],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        const pick = (blockField: string, toolParam: string) =>
          blockFieldOrToolArg(context, params[blockField], params[toolParam])
        const fields: Record<string, unknown> = {
          ...params,
          depth: parseOptionalNumberInput(params.depth, 'Depth', { integer: true, min: 1 }),
          scale: parseOptionalNumberInput(params.scale, 'Scale', { min: 0.01, max: 4 }),
          pageSize: parseOptionalNumberInput(params.pageSize, 'Page Size', {
            integer: true,
            min: 1,
          }),
          after:
            operation === 'figma_get_file_versions'
              ? params.after
              : parseOptionalNumberInput(params.after, 'After', { integer: true }),
          before:
            operation === 'figma_get_file_versions'
              ? params.before
              : parseOptionalNumberInput(params.before, 'Before', { integer: true }),
          branchData: parseOptionalBooleanInput(params.branchData),
          asMarkdown: parseOptionalBooleanInput(params.asMarkdown),
          svgIncludeId: parseOptionalBooleanInput(params.svgIncludeId),
          svgIncludeNodeId: parseOptionalBooleanInput(params.svgIncludeNodeId),
          useAbsoluteBounds: parseOptionalBooleanInput(params.useAbsoluteBounds),
          svgOutlineText: parseOptionalBooleanInput(params.svgOutlineText),
          svgSimplifyStroke: parseOptionalBooleanInput(params.svgSimplifyStroke),
          contentsOnly: parseOptionalBooleanInput(params.contentsOnly),
        }
        switch (operation) {
          case 'figma_get_file':
            fields.ids = pick('fileNodeIds', 'ids')
            break
          case 'figma_add_comment':
            fields.commentId = pick('replyToCommentId', 'commentId')
            break
          case 'figma_get_library_actions':
            fields.groupBy = pick('actionsGroupBy', 'groupBy')
            break
          case 'figma_get_library_usages':
            fields.groupBy = pick('usagesGroupBy', 'groupBy')
            break
          case 'figma_list_webhooks':
            if (typeof params.planApiId === 'string' && params.planApiId.trim()) {
              fields.context = undefined
              fields.contextId = undefined
            }
            break
        }
        if (NODE_TREE_OPERATIONS.includes(operation) && params.includeGeometry !== undefined) {
          fields.geometry = parseOptionalBooleanInput(params.includeGeometry) ? 'paths' : undefined
        }
        return fields
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Figma access token credential' },
    fileKey: { type: 'string', description: 'File key from the Figma file URL' },
    ids: { type: 'string', description: 'Comma-separated node IDs, such as 1:2,1:3' },
    fileNodeIds: {
      type: 'string',
      description: 'Get File: only return these comma-separated node IDs and their ancestors',
    },
    version: { type: 'string', description: 'Version ID; defaults to the current version' },
    depth: { type: 'number', description: 'How deep into the node tree to go' },
    includeGeometry: { type: 'boolean', description: 'Include vector data' },
    pluginData: {
      type: 'string',
      description: 'Comma-separated plugin IDs and/or shared, to include plugin data',
    },
    branchData: { type: 'boolean', description: 'Include branches' },
    format: { type: 'string', description: 'Image format: png, jpg, svg or pdf' },
    scale: { type: 'number', description: 'Image scale from 0.01 to 4' },
    svgOutlineText: { type: 'boolean', description: 'SVG: render text as outlines' },
    svgIncludeId: { type: 'boolean', description: 'SVG: add layer names as id attributes' },
    svgIncludeNodeId: { type: 'boolean', description: 'SVG: add node IDs as attributes' },
    svgSimplifyStroke: { type: 'boolean', description: 'SVG: simplify strokes' },
    contentsOnly: { type: 'boolean', description: 'Leave out content that overlaps the node' },
    useAbsoluteBounds: { type: 'boolean', description: 'Use the full size of the node' },
    asMarkdown: { type: 'boolean', description: 'Return comments as Markdown' },
    message: { type: 'string', description: 'Comment text' },
    replyToCommentId: { type: 'string', description: 'ID of the top-level comment to reply to' },
    clientMeta: { type: 'json', description: 'Where to pin the comment' },
    commentId: { type: 'string', description: 'Comment ID' },
    emoji: { type: 'string', description: 'Emoji shortcode, such as :heart:' },
    teamId: { type: 'string', description: 'Team ID' },
    folderId: { type: 'string', description: 'Folder ID' },
    key: { type: 'string', description: 'Published component, component set or style key' },
    nodeIds: { type: 'string', description: 'Comma-separated node IDs' },
    devResources: { type: 'json', description: 'Dev resources to create or update' },
    devResourceId: { type: 'string', description: 'Dev resource ID' },
    variableCollections: { type: 'json', description: 'Variable collection changes' },
    variableModes: { type: 'json', description: 'Variable mode changes' },
    variables: { type: 'json', description: 'Variable changes' },
    variableModeValues: { type: 'json', description: 'Variable values to set per mode' },
    assetType: { type: 'string', description: 'component, style or variable' },
    actionsGroupBy: { type: 'string', description: 'Group library actions by asset or team' },
    usagesGroupBy: { type: 'string', description: 'Group library usages by asset or file' },
    startDate: { type: 'string', description: 'Earliest week, as YYYY-MM-DD' },
    endDate: { type: 'string', description: 'Latest week, as YYYY-MM-DD' },
    context: { type: 'string', description: 'Webhook context: team, project or file' },
    contextId: { type: 'string', description: 'ID of the team, project or file' },
    planApiId: { type: 'string', description: 'Plan API ID' },
    webhookId: { type: 'string', description: 'Webhook ID' },
    eventType: { type: 'string', description: 'Webhook event type' },
    endpoint: { type: 'string', description: 'Webhook endpoint URL' },
    passcode: { type: 'string', description: 'Webhook passcode' },
    status: { type: 'string', description: 'Webhook status: ACTIVE or PAUSED' },
    description: { type: 'string', description: 'Webhook description' },
    pageSize: { type: 'number', description: 'Results per page' },
    after: { type: 'string', description: 'Cursor or version ID to page after' },
    before: { type: 'string', description: 'Cursor or version ID to page before' },
    cursor: { type: 'string', description: 'Paging cursor' },
  },
  outputs: {
    name: {
      type: 'string',
      description: 'Name of the file, team or folder',
      condition: {
        field: 'operation',
        value: [
          ...NODE_TREE_OPERATIONS,
          'figma_get_file_metadata',
          'figma_list_team_folders',
          'figma_list_subfolders',
          'figma_list_folder_files',
        ],
      },
    },
    role: {
      type: 'string',
      description: 'Your role on the file: owner, editor or viewer',
      condition: {
        field: 'operation',
        value: [...NODE_TREE_OPERATIONS, 'figma_get_file_metadata'],
      },
    },
    lastModified: {
      type: 'string',
      description: 'When the file was last modified (ISO 8601)',
      condition: { field: 'operation', value: NODE_TREE_OPERATIONS },
    },
    editorType: {
      type: 'string',
      description: 'Editor the file belongs to, such as figma or figjam',
      condition: {
        field: 'operation',
        value: [...NODE_TREE_OPERATIONS, 'figma_get_file_metadata'],
      },
    },
    thumbnailUrl: {
      type: 'string',
      description: 'URL of a thumbnail of the file',
      condition: {
        field: 'operation',
        value: [...NODE_TREE_OPERATIONS, 'figma_get_file_metadata'],
      },
    },
    version: {
      type: 'string',
      description: 'Current version number of the file',
      condition: {
        field: 'operation',
        value: [...NODE_TREE_OPERATIONS, 'figma_get_file_metadata'],
      },
    },
    linkAccess: {
      type: 'string',
      description: 'Who can open the file link',
      condition: { field: 'operation', value: ['figma_get_file', 'figma_get_file_metadata'] },
    },
    schemaVersion: {
      type: 'number',
      description: 'File schema version',
      condition: { field: 'operation', value: 'figma_get_file' },
    },
    mainFileKey: {
      type: 'string',
      description: 'Key of the main file, when this file is a branch',
      condition: { field: 'operation', value: 'figma_get_file' },
    },
    document: {
      type: 'json',
      description: 'Root DOCUMENT node with its children',
      condition: { field: 'operation', value: 'figma_get_file' },
    },
    branches: {
      type: 'array',
      description: 'Branches of the file (key, name, thumbnailUrl, lastModified)',
      condition: { field: 'operation', value: 'figma_get_file' },
    },
    nodes: {
      type: 'json',
      description:
        'Requested nodes keyed by node ID, each with document, components, componentSets and styles',
      condition: { field: 'operation', value: 'figma_get_file_nodes' },
    },
    folderName: {
      type: 'string',
      description: 'Folder holding the file',
      condition: { field: 'operation', value: 'figma_get_file_metadata' },
    },
    lastTouchedAt: {
      type: 'string',
      description: 'When the file contents were last modified (ISO 8601)',
      condition: { field: 'operation', value: 'figma_get_file_metadata' },
    },
    creator: {
      type: 'json',
      description: 'Who created the file (id, handle, imgUrl)',
      condition: { field: 'operation', value: 'figma_get_file_metadata' },
    },
    lastTouchedBy: {
      type: 'json',
      description: 'Who last modified the file (id, handle, imgUrl)',
      condition: { field: 'operation', value: 'figma_get_file_metadata' },
    },
    url: {
      type: 'string',
      description: 'URL of the file',
      condition: { field: 'operation', value: 'figma_get_file_metadata' },
    },
    versions: {
      type: 'array',
      description: 'Versions (id, createdAt, label, description, user, thumbnailUrl)',
      condition: { field: 'operation', value: 'figma_get_file_versions' },
    },
    nextPage: {
      type: 'string',
      description: 'URL or cursor of the next page',
      condition: { field: 'operation', value: PAGE_LINK_OPERATIONS },
    },
    prevPage: {
      type: 'string',
      description: 'URL or cursor of the previous page',
      condition: { field: 'operation', value: PAGE_LINK_OPERATIONS },
    },
    images: {
      type: 'array',
      description:
        'Render Images: one entry per node (nodeId, url). Get Image Fills: one entry per image (imageRef, url)',
      condition: { field: 'operation', value: ['figma_render_images', 'figma_get_image_fills'] },
    },
    comments: {
      type: 'array',
      description:
        'Comments (id, fileKey, parentId, user, createdAt, resolvedAt, message, orderId, clientMeta, reactions)',
      condition: { field: 'operation', value: 'figma_list_comments' },
    },
    comment: {
      type: 'json',
      description: 'The comment that was posted',
      condition: { field: 'operation', value: 'figma_add_comment' },
    },
    commentId: {
      type: 'string',
      description: 'ID of the comment',
      condition: {
        field: 'operation',
        value: [
          'figma_delete_comment',
          'figma_add_comment_reaction',
          'figma_delete_comment_reaction',
        ],
      },
    },
    emoji: {
      type: 'string',
      description: 'Emoji that was added or removed',
      condition: { field: 'operation', value: EMOJI_OPERATIONS },
    },
    reactions: {
      type: 'array',
      description: 'Reactions (user, emoji, createdAt)',
      condition: { field: 'operation', value: 'figma_list_comment_reactions' },
    },
    deleted: {
      type: 'boolean',
      description: 'Whether it was deleted',
      condition: {
        field: 'operation',
        value: ['figma_delete_comment', 'figma_delete_dev_resource'],
      },
    },
    id: {
      type: 'string',
      description: 'User ID',
      condition: { field: 'operation', value: 'figma_get_current_user' },
    },
    handle: {
      type: 'string',
      description: 'Name of the user',
      condition: { field: 'operation', value: 'figma_get_current_user' },
    },
    imgUrl: {
      type: 'string',
      description: "URL of the user's profile image",
      condition: { field: 'operation', value: 'figma_get_current_user' },
    },
    email: {
      type: 'string',
      description: "The user's email address",
      condition: { field: 'operation', value: 'figma_get_current_user' },
    },
    folders: {
      type: 'array',
      description: 'Folders (id, name, parentFolderId, sharingAudienceControl, createdAt)',
      condition: {
        field: 'operation',
        value: ['figma_list_team_folders', 'figma_list_subfolders'],
      },
    },
    files: {
      type: 'array',
      description: 'Files (key, name, thumbnailUrl, lastModified, branches)',
      condition: { field: 'operation', value: 'figma_list_folder_files' },
    },
    components: {
      type: 'json',
      description:
        'Get File: components used in the file, keyed by node ID. Component lists: published components (key, fileKey, nodeId, name, description, thumbnailUrl, createdAt, updatedAt, user, containingFrame)',
      condition: {
        field: 'operation',
        value: ['figma_get_file', 'figma_list_team_components', 'figma_list_file_components'],
      },
    },
    componentSets: {
      type: 'json',
      description:
        'Get File: component sets used in the file, keyed by node ID. Component set lists: published component sets',
      condition: {
        field: 'operation',
        value: [
          'figma_get_file',
          'figma_list_team_component_sets',
          'figma_list_file_component_sets',
        ],
      },
    },
    styles: {
      type: 'json',
      description:
        'Get File: styles used in the file, keyed by style ID. Style lists: published styles (key, fileKey, nodeId, styleType, name, description, sortPosition, ...)',
      condition: {
        field: 'operation',
        value: ['figma_get_file', 'figma_list_team_styles', 'figma_list_file_styles'],
      },
    },
    cursor: {
      type: 'json',
      description: 'Paging cursor: pass after to get the next page, before for the previous one',
      condition: { field: 'operation', value: TEAM_LIBRARY_OPERATIONS },
    },
    component: {
      type: 'json',
      description: 'The published component',
      condition: { field: 'operation', value: 'figma_get_component' },
    },
    componentSet: {
      type: 'json',
      description: 'The published component set',
      condition: { field: 'operation', value: 'figma_get_component_set' },
    },
    style: {
      type: 'json',
      description: 'The published style',
      condition: { field: 'operation', value: 'figma_get_style' },
    },
    devResources: {
      type: 'array',
      description: 'Dev resources (id, name, url, fileKey, nodeId)',
      condition: {
        field: 'operation',
        value: ['figma_list_dev_resources', 'figma_create_dev_resources'],
      },
    },
    errors: {
      type: 'array',
      description: 'Dev resources that could not be created or updated, and why',
      condition: { field: 'operation', value: DEV_RESOURCE_WRITE_OPERATIONS },
    },
    updatedIds: {
      type: 'array',
      description: 'IDs of the dev resources that were updated',
      condition: { field: 'operation', value: 'figma_update_dev_resources' },
    },
    devResourceId: {
      type: 'string',
      description: 'ID of the deleted dev resource',
      condition: { field: 'operation', value: 'figma_delete_dev_resource' },
    },
    variables: {
      type: 'array',
      description: 'Variables',
      condition: {
        field: 'operation',
        value: ['figma_get_local_variables', 'figma_get_published_variables'],
      },
    },
    variableCollections: {
      type: 'array',
      description: 'Variable collections',
      condition: {
        field: 'operation',
        value: ['figma_get_local_variables', 'figma_get_published_variables'],
      },
    },
    tempIdToRealId: {
      type: 'json',
      description: 'Real ID of each created object, keyed by its temporary ID',
      condition: { field: 'operation', value: 'figma_update_variables' },
    },
    rows: {
      type: 'array',
      description: 'Library analytics rows',
      condition: { field: 'operation', value: ANALYTICS_OPERATIONS },
    },
    hasNextPage: {
      type: 'boolean',
      description: 'Whether there is another page',
      condition: { field: 'operation', value: ANALYTICS_OPERATIONS },
    },
    nextCursor: {
      type: 'string',
      description: 'Cursor of the next page',
      condition: { field: 'operation', value: ANALYTICS_OPERATIONS },
    },
    webhooks: {
      type: 'array',
      description:
        'Webhooks (id, eventType, context, contextId, status, endpoint, description, ...)',
      condition: { field: 'operation', value: 'figma_list_webhooks' },
    },
    webhook: {
      type: 'json',
      description: 'The webhook (id, eventType, context, contextId, status, endpoint, description)',
      condition: {
        field: 'operation',
        value: [
          'figma_get_webhook',
          'figma_create_webhook',
          'figma_update_webhook',
          'figma_delete_webhook',
        ],
      },
    },
    requests: {
      type: 'array',
      description:
        'Requests sent in the last week (webhookId, requestInfo, responseInfo, errorMsg)',
      condition: { field: 'operation', value: 'figma_list_webhook_requests' },
    },
  },
}

export const FigmaBlockMeta = {
  tags: ['automation', 'webhooks', 'content-management'],
  url: 'https://www.figma.com',
  templates: [
    {
      icon: FigmaIcon,
      title: 'Figma comments to tickets',
      prompt:
        'Build a scheduled workflow that lists the comments on a Figma file every hour, skips resolved comments and ones already logged in a Sim table, has an agent turn each new comment into a Linear issue with the commenter, message and a link to the file, and records the comment ID in the table.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['design', 'automation'],
      alsoIntegrations: ['linear'],
      featured: true,
    },
    {
      icon: FigmaIcon,
      title: 'Figma frame export to Slack',
      prompt:
        'Create a workflow that takes a Figma file key and a list of frame node IDs, renders each frame as a PNG at 2x, and posts the image links to a Slack channel with the file name so the team can review the latest designs.',
      modules: ['workflows'],
      category: 'productivity',
      tags: ['design', 'notifications'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: FigmaIcon,
      title: 'Figma version changelog',
      prompt:
        'Build a scheduled workflow that reads the version history of a Figma file each morning, keeps only named versions created since the last run, has an agent summarize the labels and descriptions into a short changelog, and emails it to the product team.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['design', 'reporting'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: FigmaIcon,
      title: 'Figma design system inventory',
      prompt:
        'Create a workflow that lists every component, component set and style published to a Figma team library and writes each one, with its name, description, file and last update, into a Sim table to keep an up-to-date inventory of the design system.',
      modules: ['tables', 'workflows'],
      category: 'engineering',
      tags: ['design-system', 'documentation'],
    },
    {
      icon: FigmaIcon,
      title: 'Figma design review assistant',
      prompt:
        'Build an agent workflow that reads a Figma frame with Get File Nodes, checks the text layers against our writing guidelines in a knowledge base, and posts one comment on the frame listing any wording that breaks the guidelines.',
      modules: ['agent', 'knowledge-base', 'workflows'],
      category: 'productivity',
      tags: ['design', 'review'],
    },
    {
      icon: FigmaIcon,
      title: 'Figma design token sync',
      prompt:
        'Create a workflow that reads the local variables of a Figma design system file, turns each color and number variable into a design token with its value in every mode, and saves the tokens as a JSON file in workspace files for the engineering team.',
      modules: ['files', 'workflows'],
      category: 'engineering',
      tags: ['design-system', 'tokens'],
    },
    {
      icon: FigmaIcon,
      title: 'Figma dev resource linker',
      prompt:
        'Build a workflow that takes a merged GitHub pull request, finds the Figma file key and node ID named in its description, and adds a dev resource on that node linking to the pull request so developers can jump from the design to the code.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['design', 'developer-handoff'],
      alsoIntegrations: ['github'],
    },
    {
      icon: FigmaIcon,
      title: 'Figma library publish webhook',
      prompt:
        'Create a workflow that registers a Figma LIBRARY_PUBLISH webhook for our team pointing at a Sim workflow URL, and checks its recent deliveries every day, posting to Slack when a delivery failed.',
      modules: ['scheduled', 'workflows'],
      category: 'engineering',
      tags: ['webhooks', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'export-figma-frames',
      description: 'Export frames or layers from a Figma file as images and share the links.',
      content:
        '# Export Figma Frames\n\nTurn Figma frames into shareable image links.\n\n## Steps\n1. Take the file key from the file URL (figma.com/design/{fileKey}/...).\n2. Take the node IDs from the node-id parameter of the frame links, writing 1-2 as 1:2.\n3. Use Render Images with the node IDs, choosing png or jpg for previews and svg or pdf for vector output; raise scale for sharper images.\n4. Treat a null URL as a node that could not be rendered and report it.\n5. Share the URLs soon: they expire after 30 days.\n\n## Output\nThe image URL for each node, plus any node that failed to render.\n\nReference: https://developers.figma.com/docs/rest-api/file-endpoints/',
    },
    {
      name: 'triage-figma-comments',
      description: 'Collect open comments on a Figma file and route them to the right people.',
      content:
        '# Triage Figma Comments\n\nFind design feedback that still needs an answer.\n\n## Steps\n1. Use List Comments on the file.\n2. Keep comments whose resolvedAt is null; group replies under their parent by parentId.\n3. Summarize each open thread with its author, message and the node it is pinned to (clientMeta.node_id).\n4. Reply with Add Comment, passing the top-level comment ID, when an answer is clear.\n\n## Output\nA list of open threads with a suggested owner and next step.\n\nReference: https://developers.figma.com/docs/rest-api/comments-endpoints/',
    },
    {
      name: 'audit-figma-design-system',
      description:
        'List the published components and styles of a Figma team library and flag gaps.',
      content:
        '# Audit a Figma Design System\n\nCheck a team library for missing documentation and stale assets.\n\n## Steps\n1. Use List Team Components, List Team Component Sets and List Team Styles, paging with cursor.after until it is null.\n2. Flag assets with an empty description.\n3. Flag assets whose updatedAt is older than the review window.\n4. Group findings by file and by the page in containingFrame.\n\n## Output\nA table of assets with name, type, file, last update and the issues found.\n\nReference: https://developers.figma.com/docs/rest-api/component-endpoints/',
    },
    {
      name: 'summarize-figma-changes',
      description: 'Summarize what changed in a Figma file from its version history.',
      content:
        '# Summarize Figma Changes\n\nWrite a short changelog for a design file.\n\n## Steps\n1. Use Get File Versions on the file; page back with before set to the last version ID while versions are newer than the start date.\n2. Keep versions with a label or description, which designers save on purpose.\n3. Summarize them newest first with who saved each one.\n4. Use Get File Metadata for the file name and link.\n\n## Output\nA dated changelog with the file name and link.\n\nReference: https://developers.figma.com/docs/rest-api/version-history-endpoints/',
    },
    {
      name: 'sync-figma-variables',
      description: 'Read Figma variables as design tokens for code (Enterprise plans).',
      content:
        '# Sync Figma Variables\n\nExport Figma variables as design tokens.\n\n## Steps\n1. Use Get Local Variables on the design system file.\n2. Map each variable to its collection and read its value in every mode from valuesByMode, using the collection modes for mode names.\n3. Resolve aliases (type VARIABLE_ALIAS) to the variable they point to.\n4. Convert colors from 0-1 RGBA to hex for code.\n\n## Output\nA token list with name, collection, type and value per mode.\n\nReference: https://developers.figma.com/docs/rest-api/variables/',
    },
    {
      name: 'link-code-to-figma',
      description: 'Attach links to code, docs or tickets to Figma nodes as Dev Mode resources.',
      content:
        '# Link Code to Figma\n\nGive developers a link from a design to its code.\n\n## Steps\n1. Find the file key and node ID of the component or frame.\n2. Use List Dev Resources on the node to avoid adding a duplicate URL.\n3. Use Create Dev Resources with a clear name, the URL, the file key and the node ID. A node holds at most 10.\n4. Check the errors list for entries Figma refused.\n\n## Output\nThe dev resources created and any that failed.\n\nReference: https://developers.figma.com/docs/rest-api/dev-resources/',
    },
  ],
} as const satisfies BlockMeta
