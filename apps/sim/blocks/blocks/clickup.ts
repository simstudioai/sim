import { ClickUpIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  isToolCall,
  mapperOperation,
  normalizeFileInput,
  parseOptionalBooleanInput,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

const TIMESTAMP_WAND_PROMPT = `Generate a Unix timestamp in milliseconds based on the user's description.
Examples:
- "tomorrow at noon" -> Calculate tomorrow at 12:00 and return its Unix ms timestamp
- "next Friday" -> Calculate next Friday at 00:00 and return its Unix ms timestamp
- "in 3 days" -> Calculate 3 days from now and return its Unix ms timestamp

Return ONLY the numeric timestamp in milliseconds - no explanations, no quotes, no extra text.`

/**
 * Splits a comma-separated block input into trimmed values. An array (the shape a model
 * sends for the tool's array params on a tool call) is accepted as already split.
 */
function splitCommaSeparated(value: unknown): string[] | undefined {
  const rawParts = Array.isArray(value)
    ? value.filter((part) => typeof part === 'string' || typeof part === 'number').map(String)
    : typeof value === 'string'
      ? value.split(',')
      : []
  const parts = rawParts.map((part) => part.trim()).filter((part) => part.length > 0)
  return parts.length > 0 ? parts : undefined
}

function splitCommaSeparatedNumbers(value: unknown): number[] | undefined {
  const parts = splitCommaSeparated(value)
  if (!parts) return undefined
  const numbers = parts.map((part) => Number(part)).filter((num) => Number.isFinite(num))
  return numbers.length > 0 ? numbers : undefined
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Parses a custom field value from the block input. JSON values (objects,
 * arrays, numbers, booleans, quoted strings) are decoded so structured and
 * typed fields (labels, progress, number, checkbox) receive the right wire
 * type; anything that isn't valid JSON is passed through as a plain string,
 * which text and dropdown fields accept.
 */
function parseCustomFieldValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (trimmed.length === 0) return value
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function billableFromAction(action: unknown): boolean | undefined {
  return action === 'billable' ? true : action === 'non_billable' ? false : undefined
}

const CLICKUP_TEAM_OPS = [
  'search_tasks',
  'get_spaces',
  'get_time_entries',
  'create_time_entry',
  'update_time_entry',
  'delete_time_entry',
  'start_timer',
  'stop_timer',
  'get_running_timer',
]
const CLICKUP_SPACE_OPS = ['get_folders', 'create_folder', 'get_space_tags']
const CLICKUP_LIST_PARENT_OPS = ['get_lists', 'create_list']
const CLICKUP_LIST_OPS = ['create_task', 'get_tasks', 'get_list_members', 'get_custom_fields']
const CLICKUP_HIERARCHY_OPS = [
  ...CLICKUP_TEAM_OPS,
  ...CLICKUP_SPACE_OPS,
  ...CLICKUP_LIST_PARENT_OPS,
  ...CLICKUP_LIST_OPS,
]

/**
 * Canonical basic/advanced pairs for the hierarchy pickers, shared by the card
 * sentences below. Listing both members is what keeps a sentence working for an
 * advanced-mode user, who has only the manual id filled.
 */
const WORKSPACE_FIELD = ['workspaceSelector', 'manualWorkspaceId'] as const
const SPACE_FIELD = ['spaceSelector', 'manualSpaceId'] as const
const LIST_FIELD = ['listSelector', 'manualListId'] as const

/**
 * Where a list lives, for the two operations whose `listParent` dropdown swaps
 * between a folder and a folderless space. Both canonical pairs are listed in
 * full, and only one of them is ever visible, so the first match is the real
 * parent.
 */
const LIST_PARENT_FIELD = [
  'folderSelector',
  'manualFolderId',
  'listSpaceSelector',
  'manualListSpaceId',
] as const

/** Attachment payload, whichever upload mode the user picked. */
const ATTACHMENT_FIELD = ['attachmentFile', 'fileReference'] as const

export const ClickUpBlock: BlockConfig = {
  type: 'clickup',
  name: 'ClickUp',
  description: 'Manage ClickUp tasks, comments, hierarchy, and time entries',
  authMode: AuthMode.OAuth,
  triggerAllowed: true,
  longDescription:
    'Create, read, update, and delete tasks, manage comments, tags, folders, and lists, upload attachments, and look up workspaces, members, and custom fields. Trigger workflows on ClickUp events like task, list, folder, space, and goal changes.',
  docsLink: 'https://docs.sim.ai/integrations/clickup',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: ClickUpIcon,
  canvasPresentation: {
    defaultTitle: 'ClickUp',
    triggerSentences: {
      default: [
        'Run on',
        { field: 'selectedTriggerId', core: true },
        { text: 'in', field: 'triggerWorkspaceId', core: true },
        { text: ', scoped to list', field: 'triggerListId' },
      ],
    },
    sentences: {
      byOperation: {
        create_task: [
          { text: 'Create task', field: 'name', core: true },
          { text: 'in list', field: LIST_FIELD },
        ],
        get_task: [{ text: 'Fetch task', field: 'taskId', core: true }],
        update_task: [
          { text: 'Update task', field: 'taskId', core: true },
          { text: ', setting status to', field: 'status' },
        ],
        delete_task: [{ text: 'Delete task', field: 'taskId', core: true }],
        get_tasks: [
          { text: 'List tasks in', field: LIST_FIELD, core: true },
          { text: ', with status', field: 'statuses' },
        ],
        search_tasks: [
          { text: 'Search tasks across', field: WORKSPACE_FIELD, core: true },
          { text: ', assigned to', field: 'assignees' },
        ],
        create_comment: [
          { text: 'Comment', field: 'commentText', core: true },
          { text: 'on task', field: 'taskId', core: true },
        ],
        get_comments: [{ text: 'List comments on task', field: 'taskId', core: true }],
        update_comment: [
          { text: 'Update comment', field: 'commentId', core: true },
          { text: ', setting its text to', field: 'commentText' },
        ],
        delete_comment: [{ text: 'Delete comment', field: 'commentId', core: true }],
        upload_attachment: [
          { text: 'Upload', field: ATTACHMENT_FIELD, core: true },
          { text: 'to task', field: 'taskId', core: true },
        ],
        add_tag_to_task: [
          { text: 'Tag task', field: 'taskId', core: true },
          { text: 'with', field: 'tagName' },
        ],
        remove_tag_from_task: [
          { text: 'Remove tag', field: 'tagName', core: true },
          { text: 'from task', field: 'taskId', core: true },
        ],
        get_space_tags: [{ text: 'List task tags in space', field: SPACE_FIELD, core: true }],
        get_task_members: [{ text: 'List members of task', field: 'taskId', core: true }],
        get_list_members: [{ text: 'List members of list', field: LIST_FIELD, core: true }],
        get_custom_fields: [{ text: 'List custom fields on list', field: LIST_FIELD, core: true }],
        set_custom_field_value: [
          { text: 'Set custom field', field: 'fieldId', core: true },
          { text: 'on task', field: 'taskId' },
          { text: 'to', field: 'fieldValue' },
        ],
        remove_custom_field_value: [
          { text: 'Clear custom field', field: 'fieldId', core: true },
          { text: 'on task', field: 'taskId' },
        ],
        create_checklist: [
          { text: 'Add checklist', field: 'name', core: true },
          { text: 'to task', field: 'taskId', core: true },
        ],
        update_checklist: [
          { text: 'Update checklist', field: 'checklistId', core: true },
          { text: ', renaming it to', field: 'name' },
          { text: ', at position', field: 'position' },
        ],
        delete_checklist: [{ text: 'Delete checklist', field: 'checklistId', core: true }],
        create_checklist_item: [
          { text: 'Add item', field: 'name', core: true },
          { text: 'to checklist', field: 'checklistId', core: true },
        ],
        update_checklist_item: [
          { text: 'Update checklist item', field: 'checklistItemId', core: true },
          { text: ', renaming it to', field: 'name' },
          { text: ', assigned to', field: 'itemAssignee' },
        ],
        delete_checklist_item: [
          { text: 'Delete checklist item', field: 'checklistItemId', core: true },
          { text: 'from checklist', field: 'checklistId' },
        ],
        get_time_entries: [
          { text: 'List time entries in', field: WORKSPACE_FIELD, core: true },
          { text: ', since', field: 'timeStartDate' },
          { text: ', until', field: 'timeEndDate' },
        ],
        create_time_entry: [
          {
            text: 'Log a time entry on task',
            field: 'timerTaskId',
            core: true,
          },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        update_time_entry: [
          { text: 'Update time entry', field: 'timerId', core: true },
          { text: ', setting its description to', field: 'entryDescription' },
        ],
        delete_time_entry: [
          { text: 'Delete time entry', field: 'timerId', core: true },
          { text: 'from', field: WORKSPACE_FIELD },
        ],
        start_timer: [
          { text: 'Start a timer on task', field: 'timerTaskId', core: true },
          { text: 'in', field: WORKSPACE_FIELD, core: true },
        ],
        stop_timer: [{ text: 'Stop the running timer in', field: WORKSPACE_FIELD, core: true }],
        get_running_timer: [
          { text: 'Fetch the running timer in', field: WORKSPACE_FIELD, core: true },
          { text: ', for', field: 'entryAssignee' },
        ],
        get_workspaces: ['List available workspaces'],
        get_spaces: [{ text: 'List spaces in', field: WORKSPACE_FIELD, core: true }],
        get_folders: [{ text: 'List folders in space', field: SPACE_FIELD, core: true }],
        get_lists: [{ text: 'List every list in', field: LIST_PARENT_FIELD, core: true }],
        create_folder: [
          { text: 'Create folder', field: 'name', core: true },
          { text: 'in space', field: SPACE_FIELD },
        ],
        create_list: [
          { text: 'Create list', field: 'name', core: true },
          { text: 'in', field: LIST_PARENT_FIELD },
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
        { label: 'Create Task', id: 'create_task' },
        { label: 'Get Task', id: 'get_task' },
        { label: 'Update Task', id: 'update_task' },
        { label: 'Delete Task', id: 'delete_task' },
        { label: 'Get Tasks', id: 'get_tasks' },
        { label: 'Search Tasks', id: 'search_tasks' },
        { label: 'Create Comment', id: 'create_comment' },
        { label: 'Get Comments', id: 'get_comments' },
        { label: 'Update Comment', id: 'update_comment' },
        { label: 'Delete Comment', id: 'delete_comment' },
        { label: 'Upload Attachment', id: 'upload_attachment' },
        { label: 'Add Tag to Task', id: 'add_tag_to_task' },
        { label: 'Remove Tag from Task', id: 'remove_tag_from_task' },
        { label: 'Get Space Tags', id: 'get_space_tags' },
        { label: 'Get Task Members', id: 'get_task_members' },
        { label: 'Get List Members', id: 'get_list_members' },
        { label: 'Get Custom Fields', id: 'get_custom_fields' },
        { label: 'Set Custom Field Value', id: 'set_custom_field_value' },
        { label: 'Remove Custom Field Value', id: 'remove_custom_field_value' },
        { label: 'Create Checklist', id: 'create_checklist' },
        { label: 'Update Checklist', id: 'update_checklist' },
        { label: 'Delete Checklist', id: 'delete_checklist' },
        { label: 'Create Checklist Item', id: 'create_checklist_item' },
        { label: 'Update Checklist Item', id: 'update_checklist_item' },
        { label: 'Delete Checklist Item', id: 'delete_checklist_item' },
        { label: 'Get Time Entries', id: 'get_time_entries' },
        { label: 'Create Time Entry', id: 'create_time_entry' },
        { label: 'Update Time Entry', id: 'update_time_entry' },
        { label: 'Delete Time Entry', id: 'delete_time_entry' },
        { label: 'Start Timer', id: 'start_timer' },
        { label: 'Stop Timer', id: 'stop_timer' },
        { label: 'Get Running Timer', id: 'get_running_timer' },
        { label: 'Get Workspaces', id: 'get_workspaces' },
        { label: 'Get Spaces', id: 'get_spaces' },
        { label: 'Get Folders', id: 'get_folders' },
        { label: 'Get Lists', id: 'get_lists' },
        { label: 'Create Folder', id: 'create_folder' },
        { label: 'Create List', id: 'create_list' },
      ],
      value: () => 'create_task',
    },
    {
      id: 'credential',
      title: 'ClickUp Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'clickup',
      requiredScopes: getScopesForService('clickup'),
      placeholder: 'Select ClickUp account',
    },
    {
      id: 'manualCredential',
      title: 'ClickUp Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'workspaceSelector',
      title: 'Workspace',
      type: 'project-selector',
      canonicalParamId: 'teamId',
      serviceId: 'clickup',
      selectorKey: 'clickup.workspaces',
      placeholder: 'Select a workspace',
      dependsOn: ['credential'],
      mode: 'basic',
      condition: { field: 'operation', value: CLICKUP_HIERARCHY_OPS },
      required: { field: 'operation', value: CLICKUP_TEAM_OPS },
    },
    {
      id: 'manualWorkspaceId',
      title: 'Workspace (Team) ID',
      type: 'short-input',
      canonicalParamId: 'teamId',
      placeholder: 'Enter workspace (team) ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: CLICKUP_HIERARCHY_OPS },
      required: { field: 'operation', value: CLICKUP_TEAM_OPS },
    },
    {
      id: 'spaceSelector',
      title: 'Space',
      type: 'project-selector',
      canonicalParamId: 'spaceId',
      serviceId: 'clickup',
      selectorKey: 'clickup.spaces',
      placeholder: 'Select a space',
      dependsOn: ['credential', 'workspaceSelector'],
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [...CLICKUP_SPACE_OPS, ...CLICKUP_LIST_OPS],
      },
      required: { field: 'operation', value: CLICKUP_SPACE_OPS },
    },
    {
      id: 'manualSpaceId',
      title: 'Space ID',
      type: 'short-input',
      canonicalParamId: 'spaceId',
      placeholder: 'Enter space ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [...CLICKUP_SPACE_OPS, ...CLICKUP_LIST_OPS],
      },
      required: { field: 'operation', value: CLICKUP_SPACE_OPS },
    },
    {
      id: 'listParent',
      title: 'Location',
      type: 'dropdown',
      options: [
        { label: 'Folder', id: 'folder' },
        { label: 'Space (folderless)', id: 'space' },
      ],
      value: () => 'folder',
      condition: {
        field: 'operation',
        value: ['get_lists', 'create_list'],
      },
    },
    {
      id: 'listSpaceSelector',
      title: 'Space',
      type: 'project-selector',
      canonicalParamId: 'listSpaceId',
      serviceId: 'clickup',
      selectorKey: 'clickup.spaces',
      placeholder: 'Select a space',
      description: 'Required for folderless lists; used to browse folders in folder mode',
      dependsOn: ['credential', 'workspaceSelector'],
      mode: 'basic',
      condition: { field: 'operation', value: CLICKUP_LIST_PARENT_OPS },
      required: {
        field: 'operation',
        value: CLICKUP_LIST_PARENT_OPS,
        and: { field: 'listParent', value: 'space' },
      },
    },
    {
      id: 'manualListSpaceId',
      title: 'Space ID',
      type: 'short-input',
      canonicalParamId: 'listSpaceId',
      placeholder: 'Enter space ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: CLICKUP_LIST_PARENT_OPS },
      required: {
        field: 'operation',
        value: CLICKUP_LIST_PARENT_OPS,
        and: { field: 'listParent', value: 'space' },
      },
    },
    {
      id: 'folderSelector',
      title: 'Folder',
      type: 'project-selector',
      canonicalParamId: 'folderId',
      serviceId: 'clickup',
      selectorKey: 'clickup.folders',
      placeholder: 'Select a folder',
      description: 'Leave empty for folderless lists that live directly in the space',
      dependsOn: { all: ['credential'], any: ['spaceSelector', 'listSpaceSelector'] },
      mode: 'basic',
      condition: {
        field: 'operation',
        value: [...CLICKUP_LIST_PARENT_OPS, ...CLICKUP_LIST_OPS],
      },
      required: {
        field: 'operation',
        value: CLICKUP_LIST_PARENT_OPS,
        and: { field: 'listParent', value: 'folder' },
      },
    },
    {
      id: 'manualFolderId',
      title: 'Folder ID',
      type: 'short-input',
      canonicalParamId: 'folderId',
      placeholder: 'Enter folder ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [...CLICKUP_LIST_PARENT_OPS, ...CLICKUP_LIST_OPS],
      },
      required: {
        field: 'operation',
        value: CLICKUP_LIST_PARENT_OPS,
        and: { field: 'listParent', value: 'folder' },
      },
    },
    {
      id: 'listSelector',
      title: 'List',
      type: 'project-selector',
      canonicalParamId: 'listId',
      serviceId: 'clickup',
      selectorKey: 'clickup.lists',
      placeholder: 'Select a list',
      dependsOn: { all: ['credential'], any: ['spaceSelector', 'folderSelector'] },
      mode: 'basic',
      condition: { field: 'operation', value: CLICKUP_LIST_OPS },
      required: { field: 'operation', value: CLICKUP_LIST_OPS },
    },
    {
      id: 'manualListId',
      title: 'List ID',
      type: 'short-input',
      canonicalParamId: 'listId',
      placeholder: 'Enter list ID',
      dependsOn: ['credential'],
      mode: 'advanced',
      condition: { field: 'operation', value: CLICKUP_LIST_OPS },
      required: { field: 'operation', value: CLICKUP_LIST_OPS },
    },
    {
      id: 'taskId',
      title: 'Task ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter task ID',
      condition: {
        field: 'operation',
        value: [
          'get_task',
          'update_task',
          'delete_task',
          'create_comment',
          'get_comments',
          'upload_attachment',
          'add_tag_to_task',
          'remove_tag_from_task',
          'get_task_members',
          'set_custom_field_value',
          'remove_custom_field_value',
          'create_checklist',
        ],
      },
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter comment ID',
      condition: {
        field: 'operation',
        value: ['update_comment', 'delete_comment'],
      },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      required: {
        field: 'operation',
        value: [
          'create_task',
          'create_folder',
          'create_list',
          'create_checklist',
          'create_checklist_item',
        ],
      },
      placeholder: 'Enter a name',
      condition: {
        field: 'operation',
        value: [
          'create_task',
          'update_task',
          'create_folder',
          'create_list',
          'create_checklist',
          'update_checklist',
          'create_checklist_item',
          'update_checklist_item',
        ],
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter task description',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'markdownContent',
      title: 'Markdown Description',
      type: 'long-input',
      mode: 'advanced',
      placeholder: 'Markdown description (used instead of the plain description)',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task', 'create_list'],
      },
    },
    {
      id: 'status',
      title: 'Status',
      type: 'short-input',
      placeholder: 'Enter a status that exists in the list (e.g. "in progress")',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'dropdown',
      options: [
        { label: 'None', id: 'none' },
        { label: 'Urgent', id: '1' },
        { label: 'High', id: '2' },
        { label: 'Normal', id: '3' },
        { label: 'Low', id: '4' },
      ],
      value: () => 'none',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'dueDate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the due date (e.g., "tomorrow", "next Friday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the start date (e.g., "today", "next Monday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'assignees',
      title: 'Assignees',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs (e.g. 183, 184)',
      condition: {
        field: 'operation',
        value: ['create_task', 'get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'assigneesToAdd',
      title: 'Add Assignees',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated user IDs to add',
      condition: {
        field: 'operation',
        value: ['update_task'],
      },
    },
    {
      id: 'assigneesToRemove',
      title: 'Remove Assignees',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated user IDs to remove',
      condition: {
        field: 'operation',
        value: ['update_task'],
      },
    },
    {
      id: 'tags',
      title: 'Tags',
      type: 'short-input',
      placeholder: 'Comma-separated tag names',
      condition: {
        field: 'operation',
        value: ['create_task', 'get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'timeEstimate',
      title: 'Time Estimate',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Time estimate in milliseconds',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'points',
      title: 'Sprint Points',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Sprint points (number)',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'parent',
      title: 'Parent Task ID',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Parent task ID (creates a subtask)',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'dueDateTime',
      title: 'Due Date Has Time',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'startDateTime',
      title: 'Start Date Has Time',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_task', 'update_task'],
      },
    },
    {
      id: 'notifyAll',
      title: 'Notify All',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['create_task', 'create_comment'],
      },
    },
    {
      id: 'archiveAction',
      title: 'Archive',
      type: 'dropdown',
      mode: 'advanced',
      options: [
        { label: 'No change', id: 'none' },
        { label: 'Archive', id: 'archive' },
        { label: 'Unarchive', id: 'unarchive' },
      ],
      value: () => 'none',
      condition: {
        field: 'operation',
        value: ['update_task'],
      },
    },
    {
      id: 'includeSubtasks',
      title: 'Include Subtasks',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_task'],
      },
    },
    {
      id: 'includeMarkdownDescription',
      title: 'Return Markdown Description',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_task', 'get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Page to fetch (starts at 0)',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'dropdown',
      mode: 'advanced',
      options: [
        { label: 'Default (created)', id: 'none' },
        { label: 'Created', id: 'created' },
        { label: 'Updated', id: 'updated' },
        { label: 'Due date', id: 'due_date' },
        { label: 'ID', id: 'id' },
      ],
      value: () => 'none',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'reverse',
      title: 'Reverse Order',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'subtasks',
      title: 'Include Subtasks',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'includeClosed',
      title: 'Include Closed Tasks',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'archived',
      title: 'Archived Only',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'get_spaces', 'get_folders', 'get_lists'],
      },
    },
    {
      id: 'statuses',
      title: 'Statuses',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated status names to filter by',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
    },
    {
      id: 'dueDateGt',
      title: 'Due After',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the earliest due date (e.g., "start of this week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'dueDateLt',
      title: 'Due Before',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the latest due date (e.g., "end of next week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'dateCreatedGt',
      title: 'Created After',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the earliest creation date (e.g., "start of this week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'dateCreatedLt',
      title: 'Created Before',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the latest creation date (e.g., "yesterday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'dateUpdatedGt',
      title: 'Updated After',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the earliest update time (e.g., "1 hour ago")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'dateUpdatedLt',
      title: 'Updated Before',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_tasks', 'search_tasks'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the latest update time (e.g., "now")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'listIds',
      title: 'List IDs',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated list IDs to filter by',
      condition: {
        field: 'operation',
        value: ['search_tasks'],
      },
    },
    {
      id: 'spaceIds',
      title: 'Space IDs',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated space IDs to filter by',
      condition: {
        field: 'operation',
        value: ['search_tasks'],
      },
    },
    {
      id: 'folderIds',
      title: 'Folder IDs',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated folder IDs to filter by',
      condition: {
        field: 'operation',
        value: ['search_tasks'],
      },
    },
    {
      id: 'commentText',
      title: 'Comment Text',
      type: 'long-input',
      required: { field: 'operation', value: ['create_comment'] },
      placeholder: 'Enter comment text',
      condition: {
        field: 'operation',
        value: ['create_comment', 'update_comment'],
      },
    },
    {
      id: 'commentAssignee',
      title: 'Comment Assignee',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'User ID to assign the comment to',
      condition: {
        field: 'operation',
        value: ['create_comment', 'update_comment'],
      },
    },
    {
      id: 'resolvedAction',
      title: 'Resolved',
      type: 'dropdown',
      mode: 'advanced',
      options: [
        { label: 'No change', id: 'none' },
        { label: 'Resolve', id: 'resolve' },
        { label: 'Unresolve', id: 'unresolve' },
      ],
      value: () => 'none',
      condition: {
        field: 'operation',
        value: ['update_comment', 'update_checklist_item'],
      },
    },
    {
      id: 'start',
      title: 'Start Timestamp',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix ms of the last comment from the previous page',
      condition: {
        field: 'operation',
        value: ['get_comments'],
      },
    },
    {
      id: 'startId',
      title: 'Start Comment ID',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'ID of the last comment from the previous page',
      condition: {
        field: 'operation',
        value: ['get_comments'],
      },
    },
    {
      id: 'tagName',
      title: 'Tag Name',
      type: 'short-input',
      required: true,
      placeholder: 'Enter tag name',
      condition: {
        field: 'operation',
        value: ['add_tag_to_task', 'remove_tag_from_task'],
      },
    },
    {
      id: 'content',
      title: 'List Description',
      type: 'long-input',
      placeholder: 'Enter list description',
      condition: {
        field: 'operation',
        value: ['create_list'],
      },
    },
    {
      id: 'fieldId',
      title: 'Custom Field ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter custom field UUID',
      condition: {
        field: 'operation',
        value: ['set_custom_field_value', 'remove_custom_field_value'],
      },
    },
    {
      id: 'fieldValue',
      title: 'Value',
      type: 'long-input',
      required: true,
      placeholder: 'Plain value, or JSON for structured field types',
      condition: {
        field: 'operation',
        value: ['set_custom_field_value'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate the value for a ClickUp custom field. The shape depends on the field type:
- Text / short text: a plain string
- Number: a number
- Drop down: the option UUID as a string
- Labels: a JSON array of option UUIDs
- Date: a Unix timestamp in milliseconds

Return ONLY the value (plain string, number, or JSON) - no explanations, no extra text.`,
        placeholder: 'Describe the value to set...',
        generationType: 'json-object',
      },
    },
    {
      id: 'checklistId',
      title: 'Checklist ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter checklist UUID',
      condition: {
        field: 'operation',
        value: [
          'update_checklist',
          'delete_checklist',
          'create_checklist_item',
          'update_checklist_item',
          'delete_checklist_item',
        ],
      },
    },
    {
      id: 'checklistItemId',
      title: 'Checklist Item ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter checklist item UUID',
      condition: {
        field: 'operation',
        value: ['update_checklist_item', 'delete_checklist_item'],
      },
    },
    {
      id: 'position',
      title: 'Position',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'New position on the task (0 places it first)',
      condition: {
        field: 'operation',
        value: ['update_checklist'],
      },
    },
    {
      id: 'itemAssignee',
      title: 'Item Assignee',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'User ID to assign the item to',
      condition: {
        field: 'operation',
        value: ['create_checklist_item', 'update_checklist_item'],
      },
    },
    {
      id: 'itemParent',
      title: 'Parent Item ID',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Checklist item UUID to nest this item under',
      condition: {
        field: 'operation',
        value: ['update_checklist_item'],
      },
    },
    {
      id: 'timerId',
      title: 'Time Entry ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter time entry ID',
      condition: {
        field: 'operation',
        value: ['update_time_entry', 'delete_time_entry'],
      },
    },
    {
      id: 'entryStart',
      title: 'Start Time',
      type: 'short-input',
      required: { field: 'operation', value: ['create_time_entry'] },
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['create_time_entry', 'update_time_entry'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the start time (e.g., "today at 9am")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'entryEnd',
      title: 'End Time',
      type: 'short-input',
      placeholder: 'Unix timestamp in milliseconds (required when changing the start time)',
      condition: {
        field: 'operation',
        value: ['update_time_entry'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the end time (e.g., "today at 5pm")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'entryDuration',
      title: 'Duration',
      type: 'short-input',
      required: { field: 'operation', value: ['create_time_entry'] },
      placeholder: 'Duration in milliseconds',
      condition: {
        field: 'operation',
        value: ['create_time_entry', 'update_time_entry'],
      },
    },
    {
      id: 'entryDescription',
      title: 'Entry Description',
      type: 'short-input',
      placeholder: 'Description of the time entry',
      condition: {
        field: 'operation',
        value: ['create_time_entry', 'update_time_entry', 'start_timer'],
      },
    },
    {
      id: 'billableAction',
      title: 'Billable',
      type: 'dropdown',
      mode: 'advanced',
      options: [
        { label: 'No change', id: 'none' },
        { label: 'Billable', id: 'billable' },
        { label: 'Not billable', id: 'non_billable' },
      ],
      value: () => 'none',
      condition: {
        field: 'operation',
        value: ['create_time_entry', 'update_time_entry', 'start_timer'],
      },
    },
    {
      id: 'timerTaskId',
      title: 'Task ID',
      type: 'short-input',
      placeholder: 'Task ID to associate the entry with',
      condition: {
        field: 'operation',
        value: ['create_time_entry', 'update_time_entry', 'start_timer'],
      },
    },
    {
      id: 'timerTags',
      title: 'Entry Tags',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated time entry tag names',
      condition: {
        field: 'operation',
        value: ['start_timer'],
      },
    },
    {
      id: 'timerAssignee',
      title: 'Assignees',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Comma-separated user IDs (owners/admins only)',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
      },
    },
    {
      id: 'entryAssignee',
      title: 'Assignee',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Single user ID (owners/admins only)',
      condition: {
        field: 'operation',
        value: ['create_time_entry', 'get_running_timer'],
      },
    },
    {
      id: 'timeStartDate',
      title: 'From',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the range start (e.g., "start of this month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'timeEndDate',
      title: 'To',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'Unix timestamp in milliseconds',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
      },
      wandConfig: {
        enabled: true,
        prompt: TIMESTAMP_WAND_PROMPT,
        placeholder: 'Describe the range end (e.g., "now")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'timeLocationType',
      title: 'Filter By Location',
      type: 'dropdown',
      mode: 'advanced',
      options: [
        { label: 'No location filter', id: 'none' },
        { label: 'Task', id: 'task' },
        { label: 'List', id: 'list' },
        { label: 'Folder', id: 'folder' },
        { label: 'Space', id: 'space' },
      ],
      value: () => 'none',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
      },
    },
    {
      id: 'timeLocationId',
      title: 'Location ID',
      type: 'short-input',
      mode: 'advanced',
      placeholder: 'ID of the task, list, folder, or space',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
        and: { field: 'timeLocationType', value: 'none', not: true },
      },
    },
    {
      id: 'includeTaskTags',
      title: 'Include Task Tags',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
      },
    },
    {
      id: 'includeLocationNames',
      title: 'Include Location Names',
      type: 'switch',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['get_time_entries'],
      },
    },
    {
      id: 'attachmentFile',
      title: 'File',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload file',
      mode: 'basic',
      multiple: false,
      required: true,
      condition: {
        field: 'operation',
        value: ['upload_attachment'],
      },
    },
    {
      id: 'fileReference',
      title: 'File',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'File reference from a previous block',
      mode: 'advanced',
      required: true,
      condition: {
        field: 'operation',
        value: ['upload_attachment'],
      },
    },
    ...getTrigger('clickup_task_created').subBlocks,
    ...getTrigger('clickup_task_updated').subBlocks,
    ...getTrigger('clickup_task_deleted').subBlocks,
    ...getTrigger('clickup_task_status_updated').subBlocks,
    ...getTrigger('clickup_task_priority_updated').subBlocks,
    ...getTrigger('clickup_task_assignee_updated').subBlocks,
    ...getTrigger('clickup_task_due_date_updated').subBlocks,
    ...getTrigger('clickup_task_tag_updated').subBlocks,
    ...getTrigger('clickup_task_moved').subBlocks,
    ...getTrigger('clickup_task_comment_posted').subBlocks,
    ...getTrigger('clickup_task_comment_updated').subBlocks,
    ...getTrigger('clickup_task_time_estimate_updated').subBlocks,
    ...getTrigger('clickup_task_time_tracked_updated').subBlocks,
    ...getTrigger('clickup_list_created').subBlocks,
    ...getTrigger('clickup_list_updated').subBlocks,
    ...getTrigger('clickup_list_deleted').subBlocks,
    ...getTrigger('clickup_folder_created').subBlocks,
    ...getTrigger('clickup_folder_updated').subBlocks,
    ...getTrigger('clickup_folder_deleted').subBlocks,
    ...getTrigger('clickup_space_created').subBlocks,
    ...getTrigger('clickup_space_updated').subBlocks,
    ...getTrigger('clickup_space_deleted').subBlocks,
    ...getTrigger('clickup_goal_created').subBlocks,
    ...getTrigger('clickup_goal_updated').subBlocks,
    ...getTrigger('clickup_goal_deleted').subBlocks,
    ...getTrigger('clickup_key_result_created').subBlocks,
    ...getTrigger('clickup_key_result_updated').subBlocks,
    ...getTrigger('clickup_key_result_deleted').subBlocks,
    ...getTrigger('clickup_webhook').subBlocks,
  ],
  tools: {
    access: [
      'clickup_create_task',
      'clickup_get_task',
      'clickup_update_task',
      'clickup_delete_task',
      'clickup_get_tasks',
      'clickup_search_tasks',
      'clickup_create_comment',
      'clickup_get_comments',
      'clickup_update_comment',
      'clickup_delete_comment',
      'clickup_upload_attachment',
      'clickup_add_tag_to_task',
      'clickup_remove_tag_from_task',
      'clickup_get_space_tags',
      'clickup_get_task_members',
      'clickup_get_list_members',
      'clickup_get_custom_fields',
      'clickup_get_workspaces',
      'clickup_get_spaces',
      'clickup_get_folders',
      'clickup_get_lists',
      'clickup_create_folder',
      'clickup_create_list',
      'clickup_set_custom_field_value',
      'clickup_remove_custom_field_value',
      'clickup_create_checklist',
      'clickup_update_checklist',
      'clickup_delete_checklist',
      'clickup_create_checklist_item',
      'clickup_update_checklist_item',
      'clickup_delete_checklist_item',
      'clickup_get_time_entries',
      'clickup_create_time_entry',
      'clickup_update_time_entry',
      'clickup_delete_time_entry',
      'clickup_start_timer',
      'clickup_stop_timer',
      'clickup_get_running_timer',
    ],
    config: {
      tool: (params) => `clickup_${params.operation}`,
      params: (params, context) => {
        const { oauthCredential } = params
        /** Agent tool calls carry the stored operation only on `context`, not in `params`. */
        const operation = mapperOperation(params, context)

        const baseParams = {
          accessToken: oauthCredential?.accessToken,
        }

        const priorityValue =
          params.priority && params.priority !== 'none' ? Number(params.priority) : undefined

        /**
         * On a tool call the model's args arrive under the tool's param names, so a value
         * collected by a differently named sub-block falls back to the model's arg there.
         */
        const workspaceId = params.teamId || toolCallArg(context, params.workspaceId) || undefined
        const resolvedFlag = params.resolvedAction
          ? params.resolvedAction === 'resolve'
            ? true
            : params.resolvedAction === 'unresolve'
              ? false
              : undefined
          : toolCallArg(context, parseOptionalBooleanInput(params.resolved))
        const billable = params.billableAction
          ? billableFromAction(params.billableAction)
          : toolCallArg(context, parseOptionalBooleanInput(params.billable))
        const timerTaskId = params.timerTaskId || toolCallArg(context, params.taskId) || undefined
        const entryDescription =
          params.entryDescription || toolCallArg(context, params.description) || undefined
        const listSpaceId = params.listSpaceId || toolCallArg(context, params.spaceId) || undefined

        switch (operation) {
          case 'create_task':
            return {
              ...baseParams,
              listId: params.listId,
              name: params.name,
              description: params.description || undefined,
              markdownContent: params.markdownContent || undefined,
              status: params.status || undefined,
              priority: priorityValue,
              dueDate: optionalNumber(params.dueDate),
              dueDateTime:
                optionalNumber(params.dueDate) !== undefined
                  ? Boolean(params.dueDateTime)
                  : undefined,
              startDate: optionalNumber(params.startDate),
              startDateTime:
                optionalNumber(params.startDate) !== undefined
                  ? Boolean(params.startDateTime)
                  : undefined,
              assignees: splitCommaSeparatedNumbers(params.assignees),
              tags: splitCommaSeparated(params.tags),
              timeEstimate: optionalNumber(params.timeEstimate),
              points: optionalNumber(params.points),
              parent: params.parent || undefined,
              notifyAll: params.notifyAll ? true : undefined,
            }
          case 'get_task':
            return {
              ...baseParams,
              taskId: params.taskId,
              includeSubtasks: params.includeSubtasks ? true : undefined,
              includeMarkdownDescription: params.includeMarkdownDescription ? true : undefined,
            }
          case 'update_task':
            return {
              ...baseParams,
              taskId: params.taskId,
              name: params.name || undefined,
              description: params.description || undefined,
              markdownContent: params.markdownContent || undefined,
              status: params.status || undefined,
              priority: priorityValue,
              dueDate: optionalNumber(params.dueDate),
              dueDateTime:
                optionalNumber(params.dueDate) !== undefined
                  ? Boolean(params.dueDateTime)
                  : undefined,
              startDate: optionalNumber(params.startDate),
              startDateTime:
                optionalNumber(params.startDate) !== undefined
                  ? Boolean(params.startDateTime)
                  : undefined,
              timeEstimate: optionalNumber(params.timeEstimate),
              points: optionalNumber(params.points),
              parent: params.parent || undefined,
              assigneesToAdd: splitCommaSeparatedNumbers(params.assigneesToAdd),
              assigneesToRemove: splitCommaSeparatedNumbers(params.assigneesToRemove),
              archived: params.archiveAction
                ? params.archiveAction === 'archive'
                  ? true
                  : params.archiveAction === 'unarchive'
                    ? false
                    : undefined
                : toolCallArg(context, parseOptionalBooleanInput(params.archived)),
            }
          case 'delete_task':
            return {
              ...baseParams,
              taskId: params.taskId,
            }
          case 'get_tasks':
            return {
              ...baseParams,
              listId: params.listId,
              page: optionalNumber(params.page),
              orderBy: params.orderBy && params.orderBy !== 'none' ? params.orderBy : undefined,
              reverse: params.reverse ? true : undefined,
              subtasks: params.subtasks ? true : undefined,
              includeClosed: params.includeClosed ? true : undefined,
              includeMarkdownDescription: params.includeMarkdownDescription ? true : undefined,
              archived: params.archived ? true : undefined,
              statuses: splitCommaSeparated(params.statuses),
              assignees: splitCommaSeparated(params.assignees),
              tags: splitCommaSeparated(params.tags),
              dueDateGt: optionalNumber(params.dueDateGt),
              dueDateLt: optionalNumber(params.dueDateLt),
              dateCreatedGt: optionalNumber(params.dateCreatedGt),
              dateCreatedLt: optionalNumber(params.dateCreatedLt),
              dateUpdatedGt: optionalNumber(params.dateUpdatedGt),
              dateUpdatedLt: optionalNumber(params.dateUpdatedLt),
            }
          case 'search_tasks':
            return {
              ...baseParams,
              workspaceId,
              page: optionalNumber(params.page),
              orderBy: params.orderBy && params.orderBy !== 'none' ? params.orderBy : undefined,
              reverse: params.reverse ? true : undefined,
              subtasks: params.subtasks ? true : undefined,
              includeClosed: params.includeClosed ? true : undefined,
              includeMarkdownDescription: params.includeMarkdownDescription ? true : undefined,
              listIds: splitCommaSeparated(params.listIds),
              spaceIds: splitCommaSeparated(params.spaceIds),
              folderIds: splitCommaSeparated(params.folderIds),
              statuses: splitCommaSeparated(params.statuses),
              assignees: splitCommaSeparated(params.assignees),
              tags: splitCommaSeparated(params.tags),
              dueDateGt: optionalNumber(params.dueDateGt),
              dueDateLt: optionalNumber(params.dueDateLt),
              dateCreatedGt: optionalNumber(params.dateCreatedGt),
              dateCreatedLt: optionalNumber(params.dateCreatedLt),
              dateUpdatedGt: optionalNumber(params.dateUpdatedGt),
              dateUpdatedLt: optionalNumber(params.dateUpdatedLt),
            }
          case 'create_comment':
            return {
              ...baseParams,
              taskId: params.taskId,
              commentText: params.commentText,
              assignee:
                optionalNumber(params.commentAssignee) ??
                toolCallArg(context, optionalNumber(params.assignee)),
              notifyAll: params.notifyAll ? true : undefined,
            }
          case 'get_comments':
            return {
              ...baseParams,
              taskId: params.taskId,
              start: optionalNumber(params.start),
              startId: params.startId || undefined,
            }
          case 'update_comment':
            return {
              ...baseParams,
              commentId: params.commentId,
              commentText: params.commentText || undefined,
              assignee:
                optionalNumber(params.commentAssignee) ??
                toolCallArg(context, optionalNumber(params.assignee)),
              resolved: resolvedFlag,
            }
          case 'delete_comment':
            return {
              ...baseParams,
              commentId: params.commentId,
            }
          case 'upload_attachment': {
            const normalizedFile = normalizeFileInput(params.file, { single: true })
            if (!normalizedFile) {
              throw new Error('An attachment file is required.')
            }
            return {
              ...baseParams,
              taskId: params.taskId,
              file: normalizedFile,
            }
          }
          case 'add_tag_to_task':
          case 'remove_tag_from_task':
            return {
              ...baseParams,
              taskId: params.taskId,
              tagName: params.tagName,
            }
          case 'get_space_tags':
            return {
              ...baseParams,
              spaceId: params.spaceId,
            }
          case 'get_task_members':
            return {
              ...baseParams,
              taskId: params.taskId,
            }
          case 'get_list_members':
            return {
              ...baseParams,
              listId: params.listId,
            }
          case 'get_custom_fields':
            return {
              ...baseParams,
              listId: params.listId,
            }
          case 'get_workspaces':
            return {
              ...baseParams,
            }
          case 'get_spaces':
            return {
              ...baseParams,
              workspaceId,
              archived: params.archived ? true : undefined,
            }
          case 'get_folders':
            return {
              ...baseParams,
              spaceId: params.spaceId,
              archived: params.archived ? true : undefined,
            }
          case 'get_lists':
            return {
              ...baseParams,
              folderId: params.listParent === 'space' ? undefined : params.folderId || undefined,
              spaceId:
                params.listParent === 'space' ? listSpaceId : toolCallArg(context, listSpaceId),
              archived: params.archived ? true : undefined,
            }
          case 'create_folder':
            return {
              ...baseParams,
              spaceId: params.spaceId,
              name: params.name,
            }
          case 'create_list':
            return {
              ...baseParams,
              folderId: params.listParent === 'space' ? undefined : params.folderId || undefined,
              spaceId:
                params.listParent === 'space' ? listSpaceId : toolCallArg(context, listSpaceId),
              name: params.name,
              content: params.content || undefined,
              markdownContent: params.markdownContent || undefined,
            }
          case 'set_custom_field_value':
            return {
              ...baseParams,
              taskId: params.taskId,
              fieldId: params.fieldId,
              value:
                isToolCall(context) && (params.fieldValue === undefined || params.fieldValue === '')
                  ? params.value
                  : parseCustomFieldValue(params.fieldValue),
            }
          case 'remove_custom_field_value':
            return {
              ...baseParams,
              taskId: params.taskId,
              fieldId: params.fieldId,
            }
          case 'create_checklist':
            return {
              ...baseParams,
              taskId: params.taskId,
              name: params.name,
            }
          case 'update_checklist':
            return {
              ...baseParams,
              checklistId: params.checklistId,
              name: params.name || undefined,
              position: optionalNumber(params.position),
            }
          case 'delete_checklist':
            return {
              ...baseParams,
              checklistId: params.checklistId,
            }
          case 'create_checklist_item':
            return {
              ...baseParams,
              checklistId: params.checklistId,
              name: params.name,
              assignee:
                optionalNumber(params.itemAssignee) ??
                toolCallArg(context, optionalNumber(params.assignee)),
            }
          case 'update_checklist_item':
            return {
              ...baseParams,
              checklistId: params.checklistId,
              checklistItemId: params.checklistItemId,
              name: params.name || undefined,
              assignee:
                optionalNumber(params.itemAssignee) ??
                toolCallArg(context, optionalNumber(params.assignee)),
              resolved: resolvedFlag,
              parent: params.itemParent || toolCallArg(context, params.parent) || undefined,
            }
          case 'delete_checklist_item':
            return {
              ...baseParams,
              checklistId: params.checklistId,
              checklistItemId: params.checklistItemId,
            }
          case 'get_time_entries':
            return {
              ...baseParams,
              workspaceId,
              startDate:
                optionalNumber(params.timeStartDate) ??
                toolCallArg(context, optionalNumber(params.startDate)),
              endDate:
                optionalNumber(params.timeEndDate) ??
                toolCallArg(context, optionalNumber(params.endDate)),
              assignee: params.timerAssignee || toolCallArg(context, params.assignee) || undefined,
              taskId:
                (params.timeLocationType === 'task' ? params.timeLocationId : undefined) ||
                toolCallArg(context, params.taskId) ||
                undefined,
              listId:
                (params.timeLocationType === 'list' ? params.timeLocationId : undefined) ||
                toolCallArg(context, params.listId) ||
                undefined,
              folderId:
                (params.timeLocationType === 'folder' ? params.timeLocationId : undefined) ||
                toolCallArg(context, params.folderId) ||
                undefined,
              spaceId:
                (params.timeLocationType === 'space' ? params.timeLocationId : undefined) ||
                toolCallArg(context, params.spaceId) ||
                undefined,
              includeTaskTags: params.includeTaskTags ? true : undefined,
              includeLocationNames: params.includeLocationNames ? true : undefined,
            }
          case 'create_time_entry':
            return {
              ...baseParams,
              workspaceId,
              start:
                optionalNumber(params.entryStart) ??
                toolCallArg(context, optionalNumber(params.start)),
              duration:
                optionalNumber(params.entryDuration) ??
                toolCallArg(context, optionalNumber(params.duration)),
              description: entryDescription,
              billable,
              taskId: timerTaskId,
              assignee:
                optionalNumber(params.entryAssignee) ??
                toolCallArg(context, optionalNumber(params.assignee)),
            }
          case 'update_time_entry':
            return {
              ...baseParams,
              workspaceId,
              timerId: params.timerId,
              description: entryDescription,
              start:
                optionalNumber(params.entryStart) ??
                toolCallArg(context, optionalNumber(params.start)),
              end:
                optionalNumber(params.entryEnd) ?? toolCallArg(context, optionalNumber(params.end)),
              duration:
                optionalNumber(params.entryDuration) ??
                toolCallArg(context, optionalNumber(params.duration)),
              taskId: timerTaskId,
              billable,
            }
          case 'delete_time_entry':
            return {
              ...baseParams,
              workspaceId,
              timerId: params.timerId,
            }
          case 'start_timer':
            return {
              ...baseParams,
              workspaceId,
              taskId: timerTaskId,
              description: entryDescription,
              billable,
              tags:
                splitCommaSeparated(params.timerTags) ??
                toolCallArg(context, splitCommaSeparated(params.tags)),
            }
          case 'stop_timer':
            return {
              ...baseParams,
              workspaceId,
            }
          case 'get_running_timer':
            return {
              ...baseParams,
              workspaceId,
              assignee:
                optionalNumber(params.entryAssignee) ??
                toolCallArg(context, optionalNumber(params.assignee)),
            }
          default:
            return baseParams
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'ClickUp OAuth credential' },
    teamId: { type: 'string', description: 'Workspace (team) ID' },
    spaceId: { type: 'string', description: 'Space ID' },
    listSpaceId: { type: 'string', description: 'Space ID for folderless list operations' },
    listParent: {
      type: 'string',
      description: 'Where lists live for list operations (folder or space)',
    },
    folderId: { type: 'string', description: 'Folder ID' },
    listId: { type: 'string', description: 'List ID' },
    taskId: { type: 'string', description: 'Task ID' },
    commentId: { type: 'string', description: 'Comment ID' },
    name: { type: 'string', description: 'Name for the task, folder, or list' },
    description: { type: 'string', description: 'Task description' },
    markdownContent: { type: 'string', description: 'Markdown description' },
    status: { type: 'string', description: 'Task status' },
    priority: { type: 'string', description: 'Task priority (1-4)' },
    dueDate: { type: 'string', description: 'Due date (Unix ms)' },
    dueDateTime: { type: 'boolean', description: 'Whether the due date includes a time of day' },
    startDate: { type: 'string', description: 'Start date (Unix ms)' },
    startDateTime: {
      type: 'boolean',
      description: 'Whether the start date includes a time of day',
    },
    assignees: { type: 'string', description: 'Comma-separated assignee user IDs' },
    assigneesToAdd: { type: 'string', description: 'Comma-separated user IDs to add as assignees' },
    assigneesToRemove: {
      type: 'string',
      description: 'Comma-separated user IDs to remove from assignees',
    },
    tags: { type: 'string', description: 'Comma-separated tag names' },
    timeEstimate: { type: 'string', description: 'Time estimate in milliseconds' },
    points: { type: 'string', description: 'Sprint points' },
    parent: { type: 'string', description: 'Parent task ID' },
    notifyAll: { type: 'boolean', description: 'Notify the creator' },
    archiveAction: { type: 'string', description: 'Archive action (none, archive, unarchive)' },
    includeSubtasks: { type: 'boolean', description: 'Include subtasks' },
    includeMarkdownDescription: {
      type: 'boolean',
      description: 'Return the description in Markdown',
    },
    page: { type: 'string', description: 'Page to fetch (starts at 0)' },
    orderBy: { type: 'string', description: 'Order-by field' },
    reverse: { type: 'boolean', description: 'Reverse order' },
    subtasks: { type: 'boolean', description: 'Include subtasks in results' },
    includeClosed: { type: 'boolean', description: 'Include closed tasks' },
    archived: { type: 'boolean', description: 'Return archived items' },
    statuses: { type: 'string', description: 'Comma-separated status filters' },
    dueDateGt: { type: 'string', description: 'Only tasks due after this Unix ms timestamp' },
    dueDateLt: { type: 'string', description: 'Only tasks due before this Unix ms timestamp' },
    dateCreatedGt: {
      type: 'string',
      description: 'Only tasks created after this Unix ms timestamp',
    },
    dateCreatedLt: {
      type: 'string',
      description: 'Only tasks created before this Unix ms timestamp',
    },
    dateUpdatedGt: {
      type: 'string',
      description: 'Only tasks updated after this Unix ms timestamp',
    },
    dateUpdatedLt: {
      type: 'string',
      description: 'Only tasks updated before this Unix ms timestamp',
    },
    listIds: { type: 'string', description: 'Comma-separated list ID filters' },
    spaceIds: { type: 'string', description: 'Comma-separated space ID filters' },
    folderIds: { type: 'string', description: 'Comma-separated folder ID filters' },
    commentText: { type: 'string', description: 'Comment text' },
    commentAssignee: { type: 'string', description: 'User ID to assign the comment to' },
    resolvedAction: { type: 'string', description: 'Resolved action (none, resolve, unresolve)' },
    start: { type: 'string', description: 'Pagination start timestamp (Unix ms)' },
    startId: { type: 'string', description: 'Pagination start comment ID' },
    tagName: { type: 'string', description: 'Tag name' },
    content: { type: 'string', description: 'List description' },
    file: { type: 'json', description: 'File to upload as an attachment' },
    fieldId: { type: 'string', description: 'Custom field UUID' },
    fieldValue: {
      type: 'string',
      description: 'Custom field value (plain value, or JSON for structured types)',
    },
    checklistId: { type: 'string', description: 'Checklist UUID' },
    checklistItemId: { type: 'string', description: 'Checklist item UUID' },
    position: { type: 'string', description: 'New checklist position on the task' },
    itemAssignee: { type: 'string', description: 'User ID to assign the checklist item to' },
    itemParent: { type: 'string', description: 'Checklist item UUID to nest under' },
    timerId: { type: 'string', description: 'Time entry ID' },
    entryStart: { type: 'string', description: 'Time entry start (Unix ms)' },
    entryEnd: { type: 'string', description: 'Time entry end (Unix ms)' },
    entryDuration: { type: 'string', description: 'Time entry duration in milliseconds' },
    entryDescription: { type: 'string', description: 'Time entry description' },
    billableAction: {
      type: 'string',
      description: 'Billable action (none, billable, non_billable)',
    },
    timerTaskId: { type: 'string', description: 'Task ID to associate the time entry with' },
    timerTags: { type: 'string', description: 'Comma-separated time entry tag names' },
    timerAssignee: {
      type: 'string',
      description: 'Comma-separated user IDs to filter time entries by',
    },
    entryAssignee: { type: 'string', description: 'Single user ID for the time entry' },
    timeStartDate: { type: 'string', description: 'Time entry range start (Unix ms)' },
    timeEndDate: { type: 'string', description: 'Time entry range end (Unix ms)' },
    timeLocationType: {
      type: 'string',
      description: 'Time entry location filter type (none, task, list, folder, space)',
    },
    timeLocationId: { type: 'string', description: 'ID for the time entry location filter' },
    includeTaskTags: { type: 'boolean', description: 'Include task tags in time entries' },
    includeLocationNames: {
      type: 'boolean',
      description: 'Include list, folder, and space names in time entries',
    },
  },
  outputs: {
    task: { type: 'json', description: 'Task details' },
    tasks: { type: 'json', description: 'Array of tasks' },
    lastPage: { type: 'boolean', description: 'Whether Get Tasks returned the last page' },
    comments: { type: 'json', description: 'Array of comments' },
    id: { type: 'string', description: 'ID of the affected resource' },
    histId: { type: 'string', description: 'History ID of the created comment' },
    date: { type: 'number', description: 'Timestamp of the created comment (Unix ms)' },
    updated: { type: 'boolean', description: 'Whether the resource was updated' },
    deleted: { type: 'boolean', description: 'Whether the resource was deleted' },
    attachment: { type: 'json', description: 'Uploaded attachment details' },
    files: { type: 'json', description: 'Uploaded attachment files' },
    taskId: { type: 'string', description: 'Task ID for tag and custom field operations' },
    fieldId: { type: 'string', description: 'Custom field ID for custom field operations' },
    tagName: { type: 'string', description: 'Tag name for tag operations' },
    tags: { type: 'json', description: 'Array of space tags' },
    members: { type: 'json', description: 'Array of members' },
    fields: { type: 'json', description: 'Array of custom fields' },
    workspaces: { type: 'json', description: 'Array of workspaces' },
    spaces: { type: 'json', description: 'Array of spaces' },
    folders: { type: 'json', description: 'Array of folders' },
    folder: { type: 'json', description: 'Created folder details' },
    lists: { type: 'json', description: 'Array of lists' },
    list: { type: 'json', description: 'Created list details' },
    checklist: { type: 'json', description: 'Checklist details including its items' },
    timeEntry: { type: 'json', description: 'Time entry details' },
    timeEntries: { type: 'json', description: 'Array of time entries' },
  },
  triggers: {
    enabled: true,
    available: [
      'clickup_task_created',
      'clickup_task_updated',
      'clickup_task_deleted',
      'clickup_task_status_updated',
      'clickup_task_priority_updated',
      'clickup_task_assignee_updated',
      'clickup_task_due_date_updated',
      'clickup_task_tag_updated',
      'clickup_task_moved',
      'clickup_task_comment_posted',
      'clickup_task_comment_updated',
      'clickup_task_time_estimate_updated',
      'clickup_task_time_tracked_updated',
      'clickup_list_created',
      'clickup_list_updated',
      'clickup_list_deleted',
      'clickup_folder_created',
      'clickup_folder_updated',
      'clickup_folder_deleted',
      'clickup_space_created',
      'clickup_space_updated',
      'clickup_space_deleted',
      'clickup_goal_created',
      'clickup_goal_updated',
      'clickup_goal_deleted',
      'clickup_key_result_created',
      'clickup_key_result_updated',
      'clickup_key_result_deleted',
      'clickup_webhook',
    ],
  },
}

export const ClickUpBlockMeta = {
  tags: ['project-management', 'ticketing', 'automation'],
  url: 'https://clickup.com',
  templates: [
    {
      icon: ClickUpIcon,
      title: 'ClickUp task intake',
      prompt:
        'Build a workflow that turns incoming Slack requests into ClickUp tasks in the right list with a clear name, description, priority, and due date, then replies in the thread with the task link.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ClickUpIcon,
      title: 'ClickUp standup digest',
      prompt:
        'Create a scheduled weekday workflow that pulls open ClickUp tasks for each list, groups them by assignee and status, and posts a morning standup summary to the team Slack channel.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ClickUpIcon,
      title: 'ClickUp overdue-task nudger',
      prompt:
        'Build a scheduled workflow that searches ClickUp for tasks past their due date, adds a comment asking for a status update, and emails each assignee a digest of their overdue work.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'monitoring'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: ClickUpIcon,
      title: 'ClickUp bug triager',
      prompt:
        'Create a workflow that reads newly reported bugs from a ClickUp list, classifies each by severity and component with an agent, sets the priority and tags accordingly, and opens a matching GitHub issue for engineering.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'automation'],
      alsoIntegrations: ['github'],
    },
    {
      icon: ClickUpIcon,
      title: 'ClickUp sprint retro writer',
      prompt:
        'Build a workflow that pulls the ClickUp tasks completed during a sprint, summarizes wins, blockers, and recurring themes with an agent, and shares a retro document with the team in Slack.',
      modules: ['agent', 'files', 'workflows'],
      category: 'productivity',
      tags: ['team', 'reporting'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: ClickUpIcon,
      title: 'ClickUp customer onboarding launcher',
      prompt:
        'Create a workflow that on a closed-won Salesforce opportunity creates a ClickUp onboarding task with the right assignees and due date, attaches the signed order form, and writes the task link back to the opportunity.',
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'crm'],
      alsoIntegrations: ['salesforce'],
    },
    {
      icon: ClickUpIcon,
      title: 'ClickUp meeting action items',
      prompt:
        'Build a workflow that takes meeting notes, extracts action items with an agent, creates a ClickUp task for each with the right assignee and due date, and replies with a checklist of created tasks.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'automation'],
    },
  ],
  skills: [
    {
      name: 'create-task-from-request',
      description:
        'Turn an incoming request or message into a well-formed ClickUp task in the right list with priority, assignees, and due date. Use for intake and ticket creation.',
      content:
        '# Create Task from Request\n\nConvert an incoming request into a structured ClickUp task.\n\n## Steps\n1. Extract the work to be done, the target list, any assignees, a priority, and a due date.\n2. If the list is referenced by name, walk the hierarchy (workspaces, spaces, folders, lists) to resolve its ID.\n3. Create the task with a clear name, a description capturing the request details, and the extracted fields.\n4. Add a comment with any links or source context if helpful.\n\n## Output\nReport the created task name, its URL or ID, list, assignees, and due date.',
    },
    {
      name: 'summarize-list-tasks',
      description:
        'Fetch the tasks in a ClickUp list and summarize status, overdue items, and who owns what. Use for standups and project status checks.',
      content:
        '# Summarize List Tasks\n\nProduce a status snapshot of a ClickUp list.\n\n## Steps\n1. Resolve the list, then fetch its tasks (include closed tasks when a full picture is needed).\n2. For each task capture name, assignees, status, priority, and due date.\n3. Group into completed, in progress, and overdue or due soon.\n4. Note any unassigned tasks or tasks with no due date.\n\n## Output\nA concise status summary: counts per group, overdue tasks called out by name and owner, and any gaps to address.',
    },
    {
      name: 'update-task-status',
      description:
        'Find a ClickUp task and update its fields — status, priority, due date — or add a progress comment. Use to keep tasks current from other systems.',
      content:
        '# Update Task Status\n\nKeep a ClickUp task in sync with the latest state.\n\n## Steps\n1. Identify the target task by ID, or search the workspace to find it.\n2. Read the current task to confirm it is the right one.\n3. Update the relevant fields — status, priority, due date, or archive state.\n4. Add a comment summarizing what changed and why.\n\n## Output\nReport which fields changed and confirm the task ID. If no matching task was found, say so.',
    },
  ],
} as const satisfies BlockMeta
