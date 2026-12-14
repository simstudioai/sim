import { JiraIcon } from '@/components/icons'
import { getDefaultToolScopesForProvider } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta, BlockToolParamsContext } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  failToolCallOnError,
  mapperOperation,
  normalizeFileInput,
  parseOptionalBooleanInput,
  parseOptionalNumberInput,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/** Canonical `issueKey` pair: issue picker (basic) and raw issue key (advanced). */
const ISSUE_FIELD = ['issueKey', 'manualIssueKey'] as const
/** Canonical `projectId` pair: project picker (basic) and raw project id (advanced). */
const PROJECT_FIELD = ['projectId', 'manualProjectId'] as const
/** Canonical `files` pair: upload (basic) and file reference (advanced). */
const ATTACHMENT_FIELD = ['attachmentFiles', 'files'] as const

/** A comma-separated canvas string or a model-sent array as a trimmed list; `undefined` when empty. */
function parseList(value: unknown): string[] | undefined {
  const items = Array.isArray(value)
    ? value.map((item) => String(item).trim())
    : typeof value === 'string'
      ? value.split(',').map((item) => item.trim())
      : []
  const nonEmpty = items.filter((item) => item !== '')
  return nonEmpty.length > 0 ? nonEmpty : undefined
}

/** Parses a worklog duration in seconds; `undefined` when blank, throws when not positive. */
function parseTimeSpentSeconds(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined
  const seconds = Number(String(raw).trim())
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(
      'Time Spent (seconds) must be a positive number of seconds (e.g., 3600 for 1 hour)'
    )
  }
  return seconds
}

/**
 * The role or group a comment or worklog is restricted to. Half-filled block fields fail the call,
 * because sending without the restriction would show the text to everyone.
 */
function parseVisibility(
  params: Record<string, unknown>,
  context: BlockToolParamsContext | undefined
) {
  return failToolCallOnError(context, () => {
    const type = String(params.visibilityType ?? '').trim()
    if (!type) return toolCallArg(context, params.visibility)
    const value = String(params.visibilityValue ?? '').trim()
    if (type !== 'role' && type !== 'group') {
      throw new Error('Restrict Visibility To must be "role" or "group"')
    }
    if (!value) throw new Error('Role or Group Name is required to restrict visibility')
    return { type, value }
  })
}

function parsePage(
  params: Record<string, unknown>,
  context: BlockToolParamsContext | undefined
): { startAt?: number; maxResults?: number } {
  return {
    startAt: parseOptionalNumberInput(
      blockFieldOrToolArg(context, params.listStartAt, params.startAt),
      'Start At',
      { integer: true, min: 0 }
    ),
    maxResults: parseOptionalNumberInput(
      blockFieldOrToolArg(context, params.listMaxResults, params.maxResults),
      'Max Results',
      { integer: true, min: 1 }
    ),
  }
}

export const JiraBlock: BlockConfig = {
  type: 'jira',
  name: 'Jira',
  description: 'Manage Jira issues, comments, attachments, worklogs, and sprints',
  authMode: AuthMode.OAuth,
  triggerAllowed: true,
  longDescription:
    'Read, write, and update issues. Trigger workflows based on Jira webhook events.',
  docsLink: 'https://docs.sim.ai/integrations/jira',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  bgColor: '#FFFFFF',
  icon: JiraIcon,
  canvasPresentation: {
    defaultTitle: 'Jira',
    triggerSentences: {
      default: [
        'Run on',
        { field: 'selectedTriggerId', core: true },
        { text: ', matching', field: 'jqlFilter' },
        { text: ', on changes to', field: 'fieldFilters' },
      ],
    },
    sentences: {
      byOperation: {
        create_sprint: [
          { text: 'Create sprint', field: 'name', core: true },
          { text: 'on board', field: 'originBoardId' },
        ],
        read: [{ text: 'Read issue', field: ISSUE_FIELD, core: true }],
        'read-bulk': [{ text: 'Read all issues in', field: PROJECT_FIELD, core: true }],
        update: [
          { text: 'Update issue', field: ISSUE_FIELD, core: true },
          { text: ', setting summary to', field: 'summary' },
          { text: ', with priority', field: 'priority' },
        ],
        write: [
          { text: 'Create', field: 'issueType', after: 'in', core: true },
          { field: PROJECT_FIELD, core: true },
          { text: ', titled', field: 'summary' },
        ],
        delete: [{ text: 'Delete issue', field: ISSUE_FIELD, core: true }],
        assign: [
          { text: 'Assign issue', field: ISSUE_FIELD, core: true },
          { text: 'to', field: 'accountId' },
        ],
        transition: [
          { text: 'Move issue', field: ISSUE_FIELD, core: true },
          { text: 'via transition', field: 'transitionId' },
          { text: ', resolving as', field: 'resolution' },
        ],
        search: [
          { text: 'Search issues matching', field: 'jql', core: true },
          { text: ', up to', field: 'maxResults', after: 'results' },
        ],
        add_comment: [
          { text: 'Add comment', field: 'commentBody', core: true },
          { text: 'to issue', field: ISSUE_FIELD, core: true },
        ],
        get_comments: [{ text: 'List comments on issue', field: ISSUE_FIELD, core: true }],
        update_comment: [
          { text: 'Update comment', field: 'commentId', core: true },
          { text: 'on issue', field: ISSUE_FIELD, core: true },
          { text: ', setting text to', field: 'commentBody' },
        ],
        delete_comment: [
          { text: 'Delete comment', field: 'commentId', core: true },
          { text: 'from issue', field: ISSUE_FIELD, core: true },
        ],
        get_attachments: [{ text: 'List attachments on issue', field: ISSUE_FIELD, core: true }],
        add_attachment: [
          { text: 'Attach', field: ATTACHMENT_FIELD, core: true },
          { text: 'to issue', field: ISSUE_FIELD, core: true },
        ],
        delete_attachment: [{ text: 'Delete attachment', field: 'attachmentId', core: true }],
        add_worklog: [
          {
            text: 'Log',
            field: 'timeSpentSeconds',
            after: 'seconds on issue',
            core: true,
          },
          { field: ISSUE_FIELD, core: true },
        ],
        get_worklogs: [{ text: 'List worklogs on issue', field: ISSUE_FIELD, core: true }],
        update_worklog: [
          { text: 'Update worklog', field: 'worklogId', core: true },
          { text: 'on issue', field: ISSUE_FIELD, core: true },
          { text: ', setting time to', field: 'timeSpentSecondsUpdate', after: 'seconds' },
        ],
        delete_worklog: [
          { text: 'Delete worklog', field: 'worklogId', core: true },
          { text: 'from issue', field: ISSUE_FIELD, core: true },
        ],
        create_link: [
          { text: 'Create', field: 'linkType', after: 'link from', core: true },
          { field: 'inwardIssueKey', core: true },
          { text: 'to', field: 'outwardIssueKey' },
        ],
        delete_link: [{ text: 'Delete issue link', field: 'linkId', core: true }],
        add_watcher: [
          { text: 'Add watcher', field: 'accountId', core: true },
          { text: 'to issue', field: ISSUE_FIELD, core: true },
        ],
        remove_watcher: [
          { text: 'Remove watcher', field: 'accountId', core: true },
          { text: 'from issue', field: ISSUE_FIELD, core: true },
        ],
        get_users: [
          'List users',
          { text: 'in', field: 'domain', core: true },
          { text: ', limited to account', field: 'userAccountId' },
        ],
        search_users: [{ text: 'Search users matching', field: 'searchUsersQuery', core: true }],
        list_projects: [
          { text: 'List projects in', field: 'domain', core: true },
          { text: ', matching', field: 'projectSearchQuery' },
        ],
        get_project: [{ text: 'Read project', field: PROJECT_FIELD, core: true }],
        get_transitions: [{ text: 'List transitions for issue', field: ISSUE_FIELD, core: true }],
        list_issue_types: [{ text: 'List issue types in', field: 'domain', core: true }],
        get_fields: [{ text: 'List fields in', field: 'domain', core: true }],
        get_changelog: [{ text: 'Read change history of issue', field: ISSUE_FIELD, core: true }],
        get_remote_links: [{ text: 'List remote links on issue', field: ISSUE_FIELD, core: true }],
        add_remote_link: [
          { text: 'Link', field: 'remoteLinkUrl', core: true },
          { text: 'to issue', field: ISSUE_FIELD, core: true },
        ],
        delete_remote_link: [
          { text: 'Delete remote link', field: 'remoteLinkId', core: true },
          { text: 'from issue', field: ISSUE_FIELD, core: true },
        ],
        bulk_create: [
          { text: 'Create issues in', field: PROJECT_FIELD, core: true },
          { text: 'from', field: 'bulkIssues' },
        ],
        list_versions: [
          { text: 'List versions in', field: PROJECT_FIELD, core: true },
          { text: ', matching', field: 'listQuery' },
        ],
        get_version: [{ text: 'Read version', field: 'versionId', core: true }],
        list_components: [
          { text: 'List components in', field: PROJECT_FIELD, core: true },
          { text: ', matching', field: 'listQuery' },
        ],
        list_link_types: [{ text: 'List issue link types in', field: 'domain', core: true }],
        get_project_statuses: [{ text: 'List statuses in', field: PROJECT_FIELD, core: true }],
        get_create_fields: [
          { text: 'List create fields for issue type', field: 'issueTypeId', core: true },
          { text: 'in', field: PROJECT_FIELD, core: true },
        ],
        count_issues: [{ text: 'Count issues matching', field: 'jql', core: true }],
        get_comment: [
          { text: 'Read comment', field: 'commentId', core: true },
          { text: 'on issue', field: ISSUE_FIELD, core: true },
        ],
        list_labels: [
          { text: 'List labels in', field: 'domain', core: true },
          { text: ', starting with', field: 'listQuery' },
        ],
        find_assignable_users: [
          { text: 'Find assignable users matching', field: 'assignableQuery', core: true },
          { text: 'for issue', field: ISSUE_FIELD },
        ],
        get_current_user: [{ text: 'Read the connected user in', field: 'domain', core: true }],
        list_filters: [
          { text: 'List saved filters in', field: 'domain', core: true },
          { text: ', matching', field: 'listQuery' },
        ],
        update_sprint: [
          { text: 'Update sprint', field: 'sprintId', core: true },
          { text: ', renaming it to', field: 'sprintName' },
        ],
        move_issues_to_sprint: [
          { text: 'Move issues', field: 'sprintIssueKeys', core: true },
          { text: 'to sprint', field: 'sprintId', core: true },
        ],
        list_boards: [
          { text: 'List boards in', field: 'domain', core: true },
          { text: ', for project', field: PROJECT_FIELD },
          { text: ', matching', field: 'listQuery' },
        ],
        list_sprints: [
          { text: 'List sprints of board', field: 'boardId', core: true },
          { text: ', with state', field: 'sprintStateFilter' },
        ],
        get_sprint: [{ text: 'Read sprint', field: 'sprintId', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'originBoardId',
      title: 'Board ID',
      type: 'short-input',
      placeholder: 'Numeric Jira Software board ID',
      condition: { field: 'operation', value: 'create_sprint' },
      required: true,
    },
    {
      id: 'name',
      title: 'Sprint name',
      type: 'short-input',
      placeholder: 'Name for the new sprint',
      condition: { field: 'operation', value: 'create_sprint' },
      required: true,
    },
    {
      id: 'goal',
      title: 'Sprint goal',
      type: 'long-input',
      placeholder: 'What this sprint should achieve',
      condition: { field: 'operation', value: 'create_sprint' },
      required: false,
    },
    {
      id: 'startDate',
      title: 'Start date',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp with timezone',
      condition: { field: 'operation', value: 'create_sprint' },
      required: false,
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Return only an ISO 8601 timestamp with timezone.',
      },
    },
    {
      id: 'endDate',
      title: 'End date',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp with timezone',
      condition: { field: 'operation', value: 'create_sprint' },
      required: false,
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Return only an ISO 8601 timestamp with timezone.',
      },
    },
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Read Issue', id: 'read' },
        { label: 'Read Bulk Issues', id: 'read-bulk' },
        { label: 'Update Issue', id: 'update' },
        { label: 'Write Issue', id: 'write' },
        { label: 'Create Sprint', id: 'create_sprint' },
        { label: 'Delete Issue', id: 'delete' },
        { label: 'Assign Issue', id: 'assign' },
        { label: 'Transition Issue', id: 'transition' },
        { label: 'Search Issues', id: 'search' },
        { label: 'Add Comment', id: 'add_comment' },
        { label: 'Get Comments', id: 'get_comments' },
        { label: 'Update Comment', id: 'update_comment' },
        { label: 'Delete Comment', id: 'delete_comment' },
        { label: 'Get Attachments', id: 'get_attachments' },
        { label: 'Add Attachment', id: 'add_attachment' },
        { label: 'Delete Attachment', id: 'delete_attachment' },
        { label: 'Add Worklog', id: 'add_worklog' },
        { label: 'Get Worklogs', id: 'get_worklogs' },
        { label: 'Update Worklog', id: 'update_worklog' },
        { label: 'Delete Worklog', id: 'delete_worklog' },
        { label: 'Create Issue Link', id: 'create_link' },
        { label: 'Delete Issue Link', id: 'delete_link' },
        { label: 'Add Watcher', id: 'add_watcher' },
        { label: 'Remove Watcher', id: 'remove_watcher' },
        { label: 'Get Users', id: 'get_users' },
        { label: 'Search Users', id: 'search_users' },
        { label: 'List Projects', id: 'list_projects' },
        { label: 'Get Project', id: 'get_project' },
        { label: 'Get Transitions', id: 'get_transitions' },
        { label: 'List Issue Types', id: 'list_issue_types' },
        { label: 'Get Fields', id: 'get_fields' },
        { label: 'Get Changelog', id: 'get_changelog' },
        { label: 'Get Remote Links', id: 'get_remote_links' },
        { label: 'Add Remote Link', id: 'add_remote_link' },
        { label: 'Delete Remote Link', id: 'delete_remote_link' },
        { label: 'Bulk Create Issues', id: 'bulk_create' },
        { label: 'List Versions', id: 'list_versions' },
        { label: 'Get Version', id: 'get_version' },
        { label: 'List Components', id: 'list_components' },
        { label: 'List Link Types', id: 'list_link_types' },
        { label: 'Get Project Statuses', id: 'get_project_statuses' },
        { label: 'Get Create Fields', id: 'get_create_fields' },
        { label: 'Count Issues', id: 'count_issues' },
        { label: 'Get Comment', id: 'get_comment' },
        { label: 'List Labels', id: 'list_labels' },
        { label: 'Find Assignable Users', id: 'find_assignable_users' },
        { label: 'Get Current User', id: 'get_current_user' },
        { label: 'List Filters', id: 'list_filters' },
        { label: 'Update Sprint', id: 'update_sprint' },
        { label: 'Move Issues to Sprint', id: 'move_issues_to_sprint' },
        { label: 'List Boards', id: 'list_boards' },
        { label: 'List Sprints', id: 'list_sprints' },
        { label: 'Get Sprint', id: 'get_sprint' },
      ],
      value: () => 'read',
    },
    {
      id: 'domain',
      title: 'Domain',
      type: 'short-input',
      required: true,
      placeholder: 'Enter Jira domain (e.g., company.atlassian.net)',
    },
    {
      id: 'credential',
      title: 'Jira Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      required: true,
      serviceId: 'jira',
      requiredScopes: getDefaultToolScopesForProvider('jira'),
      placeholder: 'Select Jira account',
    },
    {
      id: 'manualCredential',
      title: 'Jira Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'projectId',
      title: 'Select Project',
      type: 'project-selector',
      canonicalParamId: 'projectId',
      serviceId: 'jira',
      selectorKey: 'jira.projects',
      placeholder: 'Select Jira project',
      dependsOn: ['credential', 'domain'],
      mode: 'basic',
      required: {
        field: 'operation',
        value: [
          'write',
          'read-bulk',
          'get_project',
          'bulk_create',
          'list_versions',
          'list_components',
          'get_project_statuses',
          'get_create_fields',
        ],
      },
    },
    {
      id: 'manualProjectId',
      title: 'Project ID',
      type: 'short-input',
      canonicalParamId: 'projectId',
      placeholder: 'Enter Jira project ID',
      dependsOn: ['credential', 'domain'],
      mode: 'advanced',
      required: {
        field: 'operation',
        value: [
          'write',
          'read-bulk',
          'get_project',
          'bulk_create',
          'list_versions',
          'list_components',
          'get_project_statuses',
          'get_create_fields',
        ],
      },
    },
    {
      id: 'issueKey',
      title: 'Select Issue',
      type: 'file-selector',
      canonicalParamId: 'issueKey',
      serviceId: 'jira',
      selectorKey: 'jira.issues',
      placeholder: 'Select Jira issue',
      dependsOn: ['credential', 'domain', 'projectId'],
      condition: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'assign',
          'transition',
          'add_comment',
          'get_comments',
          'update_comment',
          'delete_comment',
          'get_attachments',
          'add_attachment',
          'add_worklog',
          'get_worklogs',
          'update_worklog',
          'delete_worklog',
          'add_watcher',
          'remove_watcher',
          'get_transitions',
          'get_changelog',
          'get_remote_links',
          'add_remote_link',
          'delete_remote_link',
          'get_comment',
          'find_assignable_users',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'assign',
          'transition',
          'add_comment',
          'get_comments',
          'update_comment',
          'delete_comment',
          'get_attachments',
          'add_attachment',
          'add_worklog',
          'get_worklogs',
          'update_worklog',
          'delete_worklog',
          'add_watcher',
          'remove_watcher',
          'get_transitions',
          'get_changelog',
          'get_remote_links',
          'add_remote_link',
          'delete_remote_link',
          'get_comment',
        ],
      },
      mode: 'basic',
    },
    {
      id: 'manualIssueKey',
      title: 'Issue Key',
      type: 'short-input',
      canonicalParamId: 'issueKey',
      placeholder: 'Enter Jira issue key',
      dependsOn: ['credential', 'domain', 'projectId'],
      condition: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'assign',
          'transition',
          'add_comment',
          'get_comments',
          'update_comment',
          'delete_comment',
          'get_attachments',
          'add_attachment',
          'add_worklog',
          'get_worklogs',
          'update_worklog',
          'delete_worklog',
          'add_watcher',
          'remove_watcher',
          'get_transitions',
          'get_changelog',
          'get_remote_links',
          'add_remote_link',
          'delete_remote_link',
          'get_comment',
          'find_assignable_users',
        ],
      },
      required: {
        field: 'operation',
        value: [
          'read',
          'update',
          'delete',
          'assign',
          'transition',
          'add_comment',
          'get_comments',
          'update_comment',
          'delete_comment',
          'get_attachments',
          'add_attachment',
          'add_worklog',
          'get_worklogs',
          'update_worklog',
          'delete_worklog',
          'add_watcher',
          'remove_watcher',
          'get_transitions',
          'get_changelog',
          'get_remote_links',
          'add_remote_link',
          'delete_remote_link',
          'get_comment',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'summary',
      title: 'New Summary',
      type: 'short-input',
      required: { field: 'operation', value: 'write' },
      placeholder: 'Enter new summary for the issue',
      condition: { field: 'operation', value: ['update', 'write'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a concise Jira issue summary/title based on the user's description.
The summary should:
- Be clear and descriptive
- Capture the essence of the issue
- Be suitable for issue tracking

Return ONLY the summary text - no explanations.`,
        placeholder:
          'Describe the issue (e.g., "login page not loading", "add dark mode feature")...',
      },
    },
    {
      id: 'description',
      title: 'New Description',
      type: 'long-input',
      placeholder: 'Enter new description for the issue',
      condition: { field: 'operation', value: ['update', 'write'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a detailed Jira issue description based on the user's description.
The description should:
- Provide context and details about the issue
- Include steps to reproduce (for bugs) or requirements (for features)
- Be professional and clear

Return ONLY the description text - no explanations.`,
        placeholder:
          'Describe the issue details (e.g., "users seeing 500 error when clicking submit")...',
      },
    },
    {
      id: 'issueType',
      title: 'Issue Type',
      type: 'short-input',
      placeholder: 'Issue type (e.g., Task, Story, Bug, Epic)',
      dependsOn: ['projectId'],
      condition: { field: 'operation', value: 'write' },
      value: () => 'Task',
    },
    {
      id: 'parentIssue',
      title: 'Parent Issue Key',
      type: 'short-input',
      placeholder: 'Parent issue key for subtasks (e.g., PROJ-123)',
      dependsOn: ['projectId'],
      condition: { field: 'operation', value: 'write' },
      mode: 'advanced',
    },
    {
      id: 'assignee',
      title: 'Assignee Account ID',
      type: 'short-input',
      placeholder: 'Assignee account ID (e.g., 5b109f2e9729b51b54dc274d)',
      condition: { field: 'operation', value: ['write', 'update'] },
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'short-input',
      placeholder: 'Priority ID or name (e.g., "10000" or "High")',
      condition: { field: 'operation', value: ['write', 'update'] },
    },
    {
      id: 'labels',
      title: 'Labels',
      type: 'short-input',
      placeholder: 'Comma-separated labels (e.g., bug, urgent)',
      condition: { field: 'operation', value: ['write', 'update'] },
    },
    {
      id: 'duedate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD (e.g., 2024-12-31)',
      condition: { field: 'operation', value: ['write', 'update'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.
Examples:
- "tomorrow" -> Calculate tomorrow's date
- "next week" -> Calculate 7 days from now
- "end of month" -> Calculate the last day of the current month
- "in 2 weeks" -> Calculate 14 days from now

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the due date (e.g., "next Friday", "end of month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'reporter',
      title: 'Reporter Account ID',
      type: 'short-input',
      placeholder: 'Reporter account ID',
      dependsOn: ['projectId'],
      condition: { field: 'operation', value: 'write' },
      mode: 'advanced',
    },
    {
      id: 'environment',
      title: 'Environment',
      type: 'long-input',
      placeholder: 'Environment information (e.g., Production, Staging)',
      condition: { field: 'operation', value: ['write', 'update'] },
      mode: 'advanced',
    },
    {
      id: 'customFieldId',
      title: 'Custom Field ID',
      type: 'short-input',
      placeholder: 'e.g., customfield_10001 or 10001',
      condition: { field: 'operation', value: ['write', 'update'] },
      mode: 'advanced',
    },
    {
      id: 'customFieldValue',
      title: 'Custom Field Value',
      type: 'short-input',
      placeholder: 'Value for the custom field',
      condition: { field: 'operation', value: ['write', 'update'] },
      mode: 'advanced',
    },
    {
      id: 'components',
      title: 'Components',
      type: 'short-input',
      placeholder: 'Comma-separated component names',
      condition: { field: 'operation', value: ['write', 'update'] },
      mode: 'advanced',
    },
    {
      id: 'fixVersions',
      title: 'Fix Versions',
      type: 'short-input',
      placeholder: 'Comma-separated fix version names',
      condition: { field: 'operation', value: ['write', 'update'] },
      mode: 'advanced',
    },
    {
      id: 'customFields',
      title: 'Additional Fields',
      type: 'code',
      language: 'json',
      placeholder: '{"customfield_10016": 5, "customfield_10050": {"value": "Option A"}}',
      condition: { field: 'operation', value: ['write', 'update'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object mapping Jira field IDs to values for an issue create or edit request, based on the user's description.
Use Jira REST API v3 value shapes:
- Number or text custom fields: "customfield_10016": 5
- Select lists: "customfield_10050": {"value": "Option A"}
- Multi-select: "customfield_10051": [{"value": "A"}, {"value": "B"}]
- User pickers: "customfield_10060": {"accountId": "5b10a2844c20165700ede21g"}
- Sprint: "customfield_10020": 42

Return ONLY the JSON object - no explanations or markdown formatting.`,
        placeholder: 'Describe the fields to set (e.g., "story points 5, team Platform")...',
        generationType: 'json-object',
      },
    },
    {
      id: 'updateParentIssue',
      title: 'New Parent Issue Key',
      type: 'short-input',
      placeholder: 'Parent issue key or epic key (e.g., PROJ-123)',
      condition: { field: 'operation', value: 'update' },
      mode: 'advanced',
    },
    {
      id: 'notifyUsers',
      title: 'Notify Users',
      type: 'dropdown',
      options: [
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      value: () => 'true',
      condition: { field: 'operation', value: 'update' },
      mode: 'advanced',
    },
    {
      id: 'deleteSubtasks',
      title: 'Delete Subtasks',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      value: () => 'false',
      condition: { field: 'operation', value: 'delete' },
      mode: 'advanced',
    },
    {
      id: 'accountId',
      title: 'Account ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter user account ID to assign',
      condition: { field: 'operation', value: ['assign', 'add_watcher', 'remove_watcher'] },
    },
    {
      id: 'transitionId',
      title: 'Transition ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter transition ID (e.g., 21)',
      condition: { field: 'operation', value: 'transition' },
    },
    {
      id: 'transitionComment',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Add optional comment for transition',
      condition: { field: 'operation', value: 'transition' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a transition comment for a Jira issue based on the user's description.
The comment should:
- Explain the reason for the status change
- Provide any relevant context
- Be professional and informative

Return ONLY the comment text - no explanations.`,
        placeholder: 'Describe the transition reason (e.g., "fixed bug", "ready for QA review")...',
      },
    },
    {
      id: 'resolution',
      title: 'Resolution',
      type: 'short-input',
      placeholder: 'Resolution name (e.g., "Fixed", "Won\'t Fix")',
      condition: { field: 'operation', value: 'transition' },
      mode: 'advanced',
    },
    {
      id: 'transitionFields',
      title: 'Transition Fields',
      type: 'code',
      language: 'json',
      placeholder: '{"assignee": {"accountId": "5b10a2844c20165700ede21g"}}',
      condition: { field: 'operation', value: 'transition' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object of Jira fields to set on a transition screen, keyed by field ID, based on the user's description.
Use Jira REST API v3 value shapes (e.g., "assignee": {"accountId": "..."}, "customfield_10050": {"value": "Option A"}).

Return ONLY the JSON object - no explanations or markdown formatting.`,
        placeholder: 'Describe the fields to set (e.g., "assign to the QA lead")...',
        generationType: 'json-object',
      },
    },
    {
      id: 'jql',
      title: 'JQL Query',
      type: 'long-input',
      required: true,
      placeholder: 'Enter JQL query (e.g., project = PROJ AND status = "In Progress")',
      condition: { field: 'operation', value: ['search', 'count_issues'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JQL (Jira Query Language) query based on the user's description.
JQL syntax examples:
- project = PROJ
- status = "In Progress"
- assignee = currentUser()
- created >= -7d
- priority = High AND status != Done
- labels in (bug, urgent)

Return ONLY the JQL query - no explanations or markdown formatting.`,
        placeholder:
          'Describe what you want to search for (e.g., "open bugs assigned to me", "high priority issues from last week")...',
        generationType: 'sql-query',
      },
    },
    {
      id: 'nextPageToken',
      title: 'Next Page Token',
      type: 'short-input',
      placeholder: 'Cursor token for next page (omit for first page)',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'startAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'Pagination start index (default: 0)',
      condition: { field: 'operation', value: ['get_comments', 'get_worklogs'] },
      mode: 'advanced',
    },
    {
      id: 'maxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Maximum results to return (default: 50)',
      condition: { field: 'operation', value: ['search', 'get_comments', 'get_worklogs'] },
      mode: 'advanced',
    },
    {
      id: 'fields',
      title: 'Fields',
      type: 'short-input',
      placeholder: 'Comma-separated fields to return (e.g., key,summary,status)',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'expand',
      title: 'Expand',
      type: 'short-input',
      placeholder: 'Comma-separated expansions (e.g., names,renderedFields,changelog)',
      condition: { field: 'operation', value: 'search' },
      mode: 'advanced',
    },
    {
      id: 'includeAttachments',
      title: 'Download Attachment Files',
      type: 'switch',
      condition: { field: 'operation', value: ['read', 'get_attachments'] },
      mode: 'advanced',
    },
    {
      id: 'commentBody',
      title: 'Comment Text',
      type: 'long-input',
      required: true,
      placeholder: 'Enter comment text',
      condition: { field: 'operation', value: ['add_comment', 'update_comment'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a Jira issue comment based on the user's description.
The comment should:
- Be professional and informative
- Provide relevant updates or information
- Be suitable for team collaboration

Return ONLY the comment text - no explanations.`,
        placeholder:
          'Describe what you want to comment (e.g., "update on investigation", "requesting review")...',
      },
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter comment ID',
      condition: { field: 'operation', value: ['update_comment', 'delete_comment', 'get_comment'] },
    },
    {
      id: 'attachmentFiles',
      title: 'Attachments',
      type: 'file-upload',
      canonicalParamId: 'files',
      placeholder: 'Upload files',
      condition: { field: 'operation', value: 'add_attachment' },
      mode: 'basic',
      multiple: true,
      required: true,
    },
    {
      id: 'files',
      title: 'File References',
      type: 'short-input',
      canonicalParamId: 'files',
      placeholder: 'File reference from previous block',
      condition: { field: 'operation', value: 'add_attachment' },
      mode: 'advanced',
      required: true,
    },
    {
      id: 'attachmentId',
      title: 'Attachment ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter attachment ID',
      condition: { field: 'operation', value: 'delete_attachment' },
    },
    {
      id: 'timeSpentSeconds',
      title: 'Time Spent (seconds)',
      type: 'short-input',
      required: true,
      placeholder: 'Enter time in seconds (e.g., 3600 for 1 hour)',
      condition: { field: 'operation', value: 'add_worklog' },
    },
    {
      id: 'timeSpentSecondsUpdate',
      title: 'Time Spent (seconds) - Optional',
      type: 'short-input',
      placeholder: 'Enter time in seconds (leave empty to keep unchanged)',
      condition: { field: 'operation', value: 'update_worklog' },
    },
    {
      id: 'worklogComment',
      title: 'Worklog Comment',
      type: 'long-input',
      placeholder: 'Enter optional worklog comment',
      condition: { field: 'operation', value: ['add_worklog', 'update_worklog'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a worklog comment for Jira based on the user's description.
The comment should:
- Describe the work that was done
- Be concise but informative
- Be suitable for time tracking records

Return ONLY the comment text - no explanations.`,
        placeholder:
          'Describe the work done (e.g., "implemented API endpoint", "fixed login bug")...',
      },
    },
    {
      id: 'started',
      title: 'Started At',
      type: 'short-input',
      placeholder: 'ISO timestamp (defaults to now)',
      condition: { field: 'operation', value: ['add_worklog', 'update_worklog'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SS.sssZ (UTC timezone).
Examples:
- "now" -> Current timestamp
- "yesterday at 9am" -> Yesterday's date at 09:00:00.000Z
- "last Monday at 2pm" -> Calculate last Monday at 14:00:00.000Z
- "start of today" -> Today's date at 00:00:00.000Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe when the work started (e.g., "yesterday at 9am")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'worklogId',
      title: 'Worklog ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter worklog ID',
      condition: { field: 'operation', value: ['update_worklog', 'delete_worklog'] },
    },
    {
      id: 'inwardIssueKey',
      title: 'Inward Issue Key',
      type: 'short-input',
      required: true,
      placeholder: 'Enter inward issue key (e.g., PROJ-123)',
      condition: { field: 'operation', value: 'create_link' },
    },
    {
      id: 'outwardIssueKey',
      title: 'Outward Issue Key',
      type: 'short-input',
      required: true,
      placeholder: 'Enter outward issue key (e.g., PROJ-456)',
      condition: { field: 'operation', value: 'create_link' },
    },
    {
      id: 'linkType',
      title: 'Link Type',
      type: 'short-input',
      required: true,
      placeholder: 'Enter link type (e.g., "Blocks", "Relates")',
      condition: { field: 'operation', value: 'create_link' },
    },
    {
      id: 'linkComment',
      title: 'Link Comment',
      type: 'long-input',
      placeholder: 'Add optional comment for the link',
      condition: { field: 'operation', value: 'create_link' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a comment for a Jira issue link based on the user's description.
The comment should:
- Explain why the issues are linked
- Provide context for the relationship
- Be concise and clear

Return ONLY the comment text - no explanations.`,
        placeholder:
          'Describe the relationship (e.g., "blocks deployment", "related to refactoring effort")...',
      },
    },
    {
      id: 'linkId',
      title: 'Link ID',
      type: 'short-input',
      required: true,
      placeholder: 'Enter link ID to delete',
      condition: { field: 'operation', value: 'delete_link' },
    },
    {
      id: 'userAccountId',
      title: 'Account ID',
      type: 'short-input',
      placeholder: 'Enter account ID for specific user',
      condition: { field: 'operation', value: 'get_users' },
      mode: 'advanced',
    },
    {
      id: 'usersStartAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'Pagination start index (default: 0)',
      condition: { field: 'operation', value: 'get_users' },
      mode: 'advanced',
    },
    {
      id: 'usersMaxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Maximum users to return (default: 50)',
      condition: { field: 'operation', value: 'get_users' },
      mode: 'advanced',
    },
    {
      id: 'searchUsersQuery',
      title: 'Search Query',
      type: 'short-input',
      required: true,
      placeholder: 'Enter email address or display name to search',
      condition: { field: 'operation', value: 'search_users' },
    },
    {
      id: 'searchUsersMaxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Maximum users to return (default: 50)',
      condition: { field: 'operation', value: 'search_users' },
      mode: 'advanced',
    },
    {
      id: 'searchUsersStartAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'Pagination start index (default: 0)',
      condition: { field: 'operation', value: 'search_users' },
      mode: 'advanced',
    },
    {
      id: 'projectSearchQuery',
      title: 'Project Filter',
      type: 'short-input',
      placeholder: 'Filter projects by name or key (optional)',
      condition: { field: 'operation', value: 'list_projects' },
    },
    {
      id: 'listProjectsStartAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'Pagination start index (default: 0)',
      condition: { field: 'operation', value: 'list_projects' },
      mode: 'advanced',
    },
    {
      id: 'listProjectsMaxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Maximum projects to return (default: 50, max: 100)',
      condition: { field: 'operation', value: 'list_projects' },
      mode: 'advanced',
    },
    {
      id: 'visibilityType',
      title: 'Restrict Visibility To',
      type: 'dropdown',
      condition: {
        field: 'operation',
        value: ['add_comment', 'update_comment', 'add_worklog', 'update_worklog'],
      },
      mode: 'advanced',
      options: [
        { label: 'Not set', id: '' },
        { label: 'Project role', id: 'role' },
        { label: 'Group', id: 'group' },
      ],
      value: () => '',
    },
    {
      id: 'visibilityValue',
      title: 'Role or Group Name',
      type: 'short-input',
      placeholder: 'Role or group name (e.g., Administrators)',
      condition: {
        field: 'operation',
        value: ['add_comment', 'update_comment', 'add_worklog', 'update_worklog'],
        and: { field: 'visibilityType', value: ['role', 'group'] },
      },
      mode: 'advanced',
    },
    {
      id: 'commentOrderBy',
      title: 'Order',
      type: 'dropdown',
      condition: { field: 'operation', value: 'get_comments' },
      mode: 'advanced',
      options: [
        { label: 'Newest first', id: '' },
        { label: 'Oldest first', id: 'created' },
      ],
      value: () => '',
    },
    {
      id: 'remoteLinkUrl',
      title: 'URL',
      type: 'short-input',
      placeholder: 'URL of the linked item',
      required: true,
      condition: { field: 'operation', value: 'add_remote_link' },
    },
    {
      id: 'remoteLinkTitle',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Title of the linked item',
      required: true,
      condition: { field: 'operation', value: 'add_remote_link' },
    },
    {
      id: 'remoteLinkSummary',
      title: 'Summary',
      type: 'long-input',
      placeholder: 'Summary of the linked item',
      condition: { field: 'operation', value: 'add_remote_link' },
      mode: 'advanced',
    },
    {
      id: 'remoteLinkRelationship',
      title: 'Relationship',
      type: 'short-input',
      placeholder: 'How the item relates to the issue (e.g., causes)',
      condition: { field: 'operation', value: 'add_remote_link' },
      mode: 'advanced',
    },
    {
      id: 'remoteLinkGlobalId',
      title: 'Global ID',
      type: 'short-input',
      placeholder: 'ID on the remote system; updates a link that already has it',
      condition: { field: 'operation', value: 'add_remote_link' },
      mode: 'advanced',
    },
    {
      id: 'remoteLinkId',
      title: 'Remote Link ID',
      type: 'short-input',
      placeholder: 'Enter remote link ID',
      required: true,
      condition: { field: 'operation', value: 'delete_remote_link' },
    },
    {
      id: 'bulkIssues',
      title: 'Issues',
      type: 'code',
      placeholder: '[{"summary": "Fix login", "issueType": "Bug", "labels": ["auth"]}]',
      required: true,
      condition: { field: 'operation', value: 'bulk_create' },
      language: 'json',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of Jira issues to create (at most 50), based on the user's description.
Each issue is an object with:
- summary (required)
- issueType: issue type name, such as "Task", "Bug", "Story", or "Epic"
- description, environment: plain text
- assignee, reporter: account IDs
- priority: priority name or ID
- parent: parent issue or epic key
- duedate: YYYY-MM-DD
- labels, components, fixVersions: arrays of names
- customFields: object mapping field IDs to Jira REST API v3 values

Return ONLY the JSON array - no explanations or markdown formatting.`,
        placeholder: 'Describe the issues to create...',
      },
    },
    {
      id: 'versionId',
      title: 'Version ID',
      type: 'short-input',
      placeholder: 'Enter version ID',
      required: true,
      condition: { field: 'operation', value: 'get_version' },
    },
    {
      id: 'issueTypeId',
      title: 'Issue Type ID',
      type: 'short-input',
      placeholder: 'Enter issue type ID (e.g., 10001)',
      required: true,
      condition: { field: 'operation', value: 'get_create_fields' },
    },
    {
      id: 'assignableQuery',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'Start of a display name or email address',
      required: true,
      condition: { field: 'operation', value: 'find_assignable_users' },
    },
    {
      id: 'listQuery',
      title: 'Filter',
      type: 'short-input',
      placeholder: 'Text to filter the results by',
      condition: {
        field: 'operation',
        value: ['list_versions', 'list_components', 'list_labels', 'list_filters', 'list_boards'],
      },
    },
    {
      id: 'versionStatus',
      title: 'Version Status',
      type: 'short-input',
      placeholder: 'Comma-separated: released, unreleased, archived',
      condition: { field: 'operation', value: 'list_versions' },
      mode: 'advanced',
    },
    {
      id: 'versionOrderBy',
      title: 'Order By',
      type: 'dropdown',
      condition: { field: 'operation', value: 'list_versions' },
      mode: 'advanced',
      options: [
        { label: 'Default', id: '' },
        { label: 'Release date, oldest first', id: 'releaseDate' },
        { label: 'Release date, newest first', id: '-releaseDate' },
        { label: 'Start date, oldest first', id: 'startDate' },
        { label: 'Start date, newest first', id: '-startDate' },
        { label: 'Name', id: 'name' },
        { label: 'Order in Jira', id: 'sequence' },
      ],
      value: () => '',
    },
    {
      id: 'filterOwnerId',
      title: 'Owner Account ID',
      type: 'short-input',
      placeholder: 'Only filters owned by this account ID',
      condition: { field: 'operation', value: 'list_filters' },
      mode: 'advanced',
    },
    {
      id: 'boardType',
      title: 'Board Type',
      type: 'dropdown',
      condition: { field: 'operation', value: 'list_boards' },
      mode: 'advanced',
      options: [
        { label: 'Any', id: '' },
        { label: 'Scrum', id: 'scrum' },
        { label: 'Kanban', id: 'kanban' },
        { label: 'Simple', id: 'simple' },
      ],
      value: () => '',
    },
    {
      id: 'boardId',
      title: 'Board ID',
      type: 'short-input',
      placeholder: 'Numeric board ID',
      required: true,
      condition: { field: 'operation', value: 'list_sprints' },
    },
    {
      id: 'sprintStateFilter',
      title: 'Sprint State',
      type: 'dropdown',
      condition: { field: 'operation', value: 'list_sprints' },
      options: [
        { label: 'Any', id: '' },
        { label: 'Active', id: 'active' },
        { label: 'Future', id: 'future' },
        { label: 'Active and future', id: 'active,future' },
        { label: 'Closed', id: 'closed' },
      ],
      value: () => '',
    },
    {
      id: 'sprintId',
      title: 'Sprint ID',
      type: 'short-input',
      placeholder: 'Numeric sprint ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['update_sprint', 'move_issues_to_sprint', 'get_sprint'],
      },
    },
    {
      id: 'sprintIssueKeys',
      title: 'Issue Keys',
      type: 'short-input',
      placeholder: 'Comma-separated issue keys, up to 50 (e.g., PROJ-1, PROJ-2)',
      required: true,
      condition: { field: 'operation', value: 'move_issues_to_sprint' },
    },
    {
      id: 'rankBeforeIssue',
      title: 'Rank Before Issue',
      type: 'short-input',
      placeholder: 'Issue key to place the moved issues before',
      condition: { field: 'operation', value: 'move_issues_to_sprint' },
      mode: 'advanced',
    },
    {
      id: 'rankAfterIssue',
      title: 'Rank After Issue',
      type: 'short-input',
      placeholder: 'Issue key to place the moved issues after',
      condition: { field: 'operation', value: 'move_issues_to_sprint' },
      mode: 'advanced',
    },
    {
      id: 'sprintState',
      title: 'Sprint State',
      type: 'dropdown',
      condition: { field: 'operation', value: 'update_sprint' },
      options: [
        { label: 'No change', id: '' },
        { label: 'Start sprint', id: 'active' },
        { label: 'Complete sprint', id: 'closed' },
      ],
      value: () => '',
    },
    {
      id: 'sprintName',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'Leave empty to keep the current name',
      condition: { field: 'operation', value: 'update_sprint' },
    },
    {
      id: 'sprintGoal',
      title: 'New Goal',
      type: 'long-input',
      placeholder: 'Leave empty to keep the current goal',
      condition: { field: 'operation', value: 'update_sprint' },
    },
    {
      id: 'sprintStartDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp with timezone',
      condition: { field: 'operation', value: 'update_sprint' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Return only an ISO 8601 timestamp with timezone.',
      },
    },
    {
      id: 'sprintEndDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'ISO 8601 timestamp with timezone',
      condition: { field: 'operation', value: 'update_sprint' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        generationType: 'timestamp',
        prompt: 'Return only an ISO 8601 timestamp with timezone.',
      },
    },
    {
      id: 'listStartAt',
      title: 'Start At',
      type: 'short-input',
      placeholder: 'Pagination start index (default: 0)',
      condition: {
        field: 'operation',
        value: [
          'get_changelog',
          'list_versions',
          'list_components',
          'get_create_fields',
          'list_labels',
          'find_assignable_users',
          'list_filters',
          'list_boards',
          'list_sprints',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'listMaxResults',
      title: 'Max Results',
      type: 'short-input',
      placeholder: 'Maximum results per page',
      condition: {
        field: 'operation',
        value: [
          'get_changelog',
          'list_versions',
          'list_components',
          'get_create_fields',
          'list_labels',
          'find_assignable_users',
          'list_filters',
          'list_boards',
          'list_sprints',
        ],
      },
      mode: 'advanced',
    },
    ...getTrigger('jira_issue_created').subBlocks,
    ...getTrigger('jira_issue_updated').subBlocks,
    ...getTrigger('jira_issue_deleted').subBlocks,
    ...getTrigger('jira_issue_commented').subBlocks,
    ...getTrigger('jira_comment_updated').subBlocks,
    ...getTrigger('jira_comment_deleted').subBlocks,
    ...getTrigger('jira_worklog_created').subBlocks,
    ...getTrigger('jira_worklog_updated').subBlocks,
    ...getTrigger('jira_worklog_deleted').subBlocks,
    ...getTrigger('jira_sprint_created').subBlocks,
    ...getTrigger('jira_sprint_started').subBlocks,
    ...getTrigger('jira_sprint_closed').subBlocks,
    ...getTrigger('jira_project_created').subBlocks,
    ...getTrigger('jira_version_released').subBlocks,
    ...getTrigger('jira_webhook').subBlocks,
  ],
  tools: {
    access: [
      'jira_retrieve',
      'jira_update',
      'jira_write',
      'jira_create_sprint',
      'jira_bulk_read',
      'jira_delete_issue',
      'jira_assign_issue',
      'jira_transition_issue',
      'jira_search_issues',
      'jira_add_comment',
      'jira_get_comments',
      'jira_update_comment',
      'jira_delete_comment',
      'jira_get_attachments',
      'jira_add_attachment',
      'jira_delete_attachment',
      'jira_add_worklog',
      'jira_get_worklogs',
      'jira_update_worklog',
      'jira_delete_worklog',
      'jira_create_issue_link',
      'jira_delete_issue_link',
      'jira_add_watcher',
      'jira_remove_watcher',
      'jira_get_users',
      'jira_search_users',
      'jira_list_projects',
      'jira_get_project',
      'jira_get_transitions',
      'jira_list_issue_types',
      'jira_get_fields',
      'jira_get_changelog',
      'jira_get_remote_links',
      'jira_add_remote_link',
      'jira_delete_remote_link',
      'jira_bulk_create_issues',
      'jira_list_versions',
      'jira_get_version',
      'jira_list_components',
      'jira_list_link_types',
      'jira_get_project_statuses',
      'jira_get_create_fields',
      'jira_count_issues',
      'jira_get_comment',
      'jira_list_labels',
      'jira_find_assignable_users',
      'jira_get_current_user',
      'jira_list_filters',
      'jira_update_sprint',
      'jira_move_issues_to_sprint',
      'jira_list_boards',
      'jira_list_sprints',
      'jira_get_sprint',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'read':
            return 'jira_retrieve'
          case 'update':
            return 'jira_update'
          case 'create_sprint':
            return 'jira_create_sprint'
          case 'write':
            return 'jira_write'
          case 'read-bulk':
            return 'jira_bulk_read'
          case 'delete':
            return 'jira_delete_issue'
          case 'assign':
            return 'jira_assign_issue'
          case 'transition':
            return 'jira_transition_issue'
          case 'search':
            return 'jira_search_issues'
          case 'add_comment':
            return 'jira_add_comment'
          case 'get_comments':
            return 'jira_get_comments'
          case 'update_comment':
            return 'jira_update_comment'
          case 'delete_comment':
            return 'jira_delete_comment'
          case 'get_attachments':
            return 'jira_get_attachments'
          case 'add_attachment':
            return 'jira_add_attachment'
          case 'delete_attachment':
            return 'jira_delete_attachment'
          case 'add_worklog':
            return 'jira_add_worklog'
          case 'get_worklogs':
            return 'jira_get_worklogs'
          case 'update_worklog':
            return 'jira_update_worklog'
          case 'delete_worklog':
            return 'jira_delete_worklog'
          case 'create_link':
            return 'jira_create_issue_link'
          case 'delete_link':
            return 'jira_delete_issue_link'
          case 'add_watcher':
            return 'jira_add_watcher'
          case 'remove_watcher':
            return 'jira_remove_watcher'
          case 'get_users':
            return 'jira_get_users'
          case 'search_users':
            return 'jira_search_users'
          case 'list_projects':
            return 'jira_list_projects'
          case 'get_project':
            return 'jira_get_project'
          case 'get_transitions':
            return 'jira_get_transitions'
          case 'list_issue_types':
            return 'jira_list_issue_types'
          case 'get_fields':
            return 'jira_get_fields'
          case 'get_changelog':
            return 'jira_get_changelog'
          case 'get_remote_links':
            return 'jira_get_remote_links'
          case 'add_remote_link':
            return 'jira_add_remote_link'
          case 'delete_remote_link':
            return 'jira_delete_remote_link'
          case 'bulk_create':
            return 'jira_bulk_create_issues'
          case 'list_versions':
            return 'jira_list_versions'
          case 'get_version':
            return 'jira_get_version'
          case 'list_components':
            return 'jira_list_components'
          case 'list_link_types':
            return 'jira_list_link_types'
          case 'get_project_statuses':
            return 'jira_get_project_statuses'
          case 'get_create_fields':
            return 'jira_get_create_fields'
          case 'count_issues':
            return 'jira_count_issues'
          case 'get_comment':
            return 'jira_get_comment'
          case 'list_labels':
            return 'jira_list_labels'
          case 'find_assignable_users':
            return 'jira_find_assignable_users'
          case 'get_current_user':
            return 'jira_get_current_user'
          case 'list_filters':
            return 'jira_list_filters'
          case 'update_sprint':
            return 'jira_update_sprint'
          case 'move_issues_to_sprint':
            return 'jira_move_issues_to_sprint'
          case 'list_boards':
            return 'jira_list_boards'
          case 'list_sprints':
            return 'jira_list_sprints'
          case 'get_sprint':
            return 'jira_get_sprint'
          default:
            return 'jira_retrieve'
        }
      },
      params: (params, context) => {
        const { oauthCredential, projectId, issueKey } = params
        const operation = mapperOperation(params, context)

        // Use canonical param IDs (raw subBlock IDs are deleted after serialization)
        const effectiveProjectId = projectId ? String(projectId).trim() : ''
        const effectiveIssueKey = issueKey ? String(issueKey).trim() : ''

        const baseParams = {
          oauthCredential,
          domain: params.domain,
        }

        switch (operation) {
          case 'create_sprint': {
            return {
              ...baseParams,
              originBoardId: Number(params.originBoardId),
              name: params.name,
              goal: params.goal || undefined,
              startDate: params.startDate || undefined,
              endDate: params.endDate || undefined,
            }
          }
          case 'write': {
            const customFieldValue = params.customFieldValue || undefined

            const writeParams = {
              projectId: effectiveProjectId,
              summary: params.summary || '',
              description: params.description || '',
              issueType: params.issueType || 'Task',
              parent: params.parentIssue
                ? { key: params.parentIssue }
                : toolCallArg(context, params.parent),
              assignee: params.assignee || undefined,
              priority: params.priority || undefined,
              labels: parseList(params.labels),
              components: parseList(params.components),
              duedate: params.duedate || undefined,
              fixVersions: parseList(params.fixVersions),
              reporter: params.reporter || undefined,
              environment: params.environment || undefined,
              customFieldId: params.customFieldId || undefined,
              customFieldValue: customFieldValue,
              customFields: params.customFields || undefined,
            }
            return {
              ...baseParams,
              ...writeParams,
            }
          }
          case 'update': {
            const updateParams = {
              projectId: effectiveProjectId,
              issueKey: effectiveIssueKey,
              summary: params.summary || undefined,
              description: params.description || undefined,
              assignee: params.assignee || undefined,
              priority: params.priority || undefined,
              labels: parseList(params.labels),
              components: parseList(params.components),
              duedate: params.duedate || undefined,
              fixVersions: parseList(params.fixVersions),
              environment: params.environment || undefined,
              customFieldId: params.customFieldId || undefined,
              customFieldValue: params.customFieldValue || undefined,
              customFields: params.customFields || undefined,
              parent:
                String(params.updateParentIssue ?? '').trim() ||
                toolCallArg(context, params.parent),
              notifyUsers: parseOptionalBooleanInput(params.notifyUsers),
            }
            return {
              ...baseParams,
              ...updateParams,
            }
          }
          case 'read': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              ...(effectiveProjectId && { projectId: effectiveProjectId }),
              includeAttachments: parseOptionalBooleanInput(params.includeAttachments) || undefined,
            }
          }
          case 'read-bulk': {
            return {
              ...baseParams,
              projectId: effectiveProjectId.trim(),
            }
          }
          case 'delete': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              deleteSubtasks: parseOptionalBooleanInput(params.deleteSubtasks) === true,
            }
          }
          case 'assign': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              accountId: params.accountId,
            }
          }
          case 'transition': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              transitionId: params.transitionId,
              comment: params.transitionComment ?? toolCallArg(context, params.comment),
              resolution: params.resolution || undefined,
              fields: params.transitionFields || toolCallArg(context, params.fields),
            }
          }
          case 'search': {
            return {
              ...baseParams,
              jql: params.jql,
              nextPageToken: params.nextPageToken || undefined,
              maxResults: params.maxResults ? Number.parseInt(params.maxResults) : undefined,
              fields: parseList(params.fields),
              expand: params.expand ? String(params.expand).trim() || undefined : undefined,
            }
          }
          case 'add_comment': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              body: params.commentBody ?? toolCallArg(context, params.body),
              visibility: parseVisibility(params, context),
            }
          }
          case 'get_comments': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              startAt: params.startAt ? Number.parseInt(params.startAt) : undefined,
              maxResults: params.maxResults ? Number.parseInt(params.maxResults) : undefined,
              orderBy:
                blockFieldOrToolArg(context, params.commentOrderBy, params.orderBy) || undefined,
            }
          }
          case 'update_comment': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              commentId: params.commentId,
              body: params.commentBody ?? toolCallArg(context, params.body),
              visibility: parseVisibility(params, context),
            }
          }
          case 'delete_comment': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              commentId: params.commentId,
            }
          }
          case 'get_attachments': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              includeAttachments: parseOptionalBooleanInput(params.includeAttachments) || undefined,
            }
          }
          case 'add_attachment': {
            const normalizedFiles = normalizeFileInput(params.files)
            if (!normalizedFiles || normalizedFiles.length === 0) {
              throw new Error('At least one attachment file is required.')
            }
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              files: normalizedFiles,
            }
          }
          case 'delete_attachment': {
            return {
              ...baseParams,
              attachmentId: params.attachmentId,
            }
          }
          case 'add_worklog': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              timeSpentSeconds: parseTimeSpentSeconds(params.timeSpentSeconds),
              comment: params.worklogComment ?? toolCallArg(context, params.comment),
              started: params.started,
              visibility: parseVisibility(params, context),
            }
          }
          case 'get_worklogs': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              startAt: params.startAt ? Number.parseInt(params.startAt) : undefined,
              maxResults: params.maxResults ? Number.parseInt(params.maxResults) : undefined,
            }
          }
          case 'update_worklog': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              worklogId: params.worklogId,
              timeSpentSeconds: parseTimeSpentSeconds(
                params.timeSpentSecondsUpdate ?? toolCallArg(context, params.timeSpentSeconds)
              ),
              comment: params.worklogComment ?? toolCallArg(context, params.comment),
              started: params.started,
              visibility: parseVisibility(params, context),
            }
          }
          case 'delete_worklog': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              worklogId: params.worklogId,
            }
          }
          case 'create_link': {
            return {
              ...baseParams,
              inwardIssueKey: params.inwardIssueKey,
              outwardIssueKey: params.outwardIssueKey,
              linkType: params.linkType,
              comment: params.linkComment ?? toolCallArg(context, params.comment),
            }
          }
          case 'delete_link': {
            return {
              ...baseParams,
              linkId: params.linkId,
            }
          }
          case 'add_watcher': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              accountId: params.accountId,
            }
          }
          case 'remove_watcher': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              accountId: params.accountId,
            }
          }
          case 'get_users': {
            return {
              ...baseParams,
              accountId: params.userAccountId || toolCallArg(context, params.accountId),
              startAt: params.usersStartAt
                ? Number.parseInt(params.usersStartAt)
                : toolCallArg(context, params.startAt),
              maxResults: params.usersMaxResults
                ? Number.parseInt(params.usersMaxResults)
                : toolCallArg(context, params.maxResults),
            }
          }
          case 'search_users': {
            return {
              ...baseParams,
              query: params.searchUsersQuery ?? toolCallArg(context, params.query),
              maxResults: params.searchUsersMaxResults
                ? Number.parseInt(params.searchUsersMaxResults)
                : toolCallArg(context, params.maxResults),
              startAt: params.searchUsersStartAt
                ? Number.parseInt(params.searchUsersStartAt)
                : toolCallArg(context, params.startAt),
            }
          }
          case 'list_projects': {
            return {
              ...baseParams,
              query: params.projectSearchQuery || toolCallArg(context, params.query),
              startAt: params.listProjectsStartAt
                ? Number.parseInt(params.listProjectsStartAt)
                : toolCallArg(context, params.startAt),
              maxResults: params.listProjectsMaxResults
                ? Number.parseInt(params.listProjectsMaxResults)
                : toolCallArg(context, params.maxResults),
            }
          }
          case 'get_project': {
            return {
              ...baseParams,
              projectId: effectiveProjectId,
            }
          }
          case 'get_transitions': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
            }
          }
          case 'list_issue_types': {
            return {
              ...baseParams,
            }
          }
          case 'get_fields': {
            return {
              ...baseParams,
            }
          }
          case 'get_changelog': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              ...parsePage(params, context),
            }
          }
          case 'get_remote_links': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
            }
          }
          case 'add_remote_link': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              url: blockFieldOrToolArg(context, params.remoteLinkUrl, params.url),
              title: blockFieldOrToolArg(context, params.remoteLinkTitle, params.title),
              summary: blockFieldOrToolArg(context, params.remoteLinkSummary, params.summary),
              relationship: blockFieldOrToolArg(
                context,
                params.remoteLinkRelationship,
                params.relationship
              ),
              globalId: blockFieldOrToolArg(context, params.remoteLinkGlobalId, params.globalId),
            }
          }
          case 'delete_remote_link': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              remoteLinkId: params.remoteLinkId,
            }
          }
          case 'bulk_create': {
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              issues: blockFieldOrToolArg(context, params.bulkIssues, params.issues),
            }
          }
          case 'list_versions': {
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              query: blockFieldOrToolArg(context, params.listQuery, params.query),
              status: blockFieldOrToolArg(context, params.versionStatus, params.status),
              orderBy: blockFieldOrToolArg(context, params.versionOrderBy, params.orderBy),
              ...parsePage(params, context),
            }
          }
          case 'get_version': {
            return {
              ...baseParams,
              versionId: params.versionId,
            }
          }
          case 'list_components': {
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              query: blockFieldOrToolArg(context, params.listQuery, params.query),
              ...parsePage(params, context),
            }
          }
          case 'get_project_statuses': {
            return {
              ...baseParams,
              projectId: effectiveProjectId,
            }
          }
          case 'get_create_fields': {
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              issueTypeId: params.issueTypeId,
              ...parsePage(params, context),
            }
          }
          case 'count_issues': {
            return {
              ...baseParams,
              jql: params.jql,
            }
          }
          case 'get_comment': {
            return {
              ...baseParams,
              issueKey: effectiveIssueKey,
              commentId: params.commentId,
            }
          }
          case 'list_labels': {
            return {
              ...baseParams,
              query: blockFieldOrToolArg(context, params.listQuery, params.query),
              ...parsePage(params, context),
            }
          }
          case 'find_assignable_users': {
            return {
              ...baseParams,
              query: blockFieldOrToolArg(context, params.assignableQuery, params.query),
              issueKey: effectiveIssueKey || undefined,
              projectId: effectiveProjectId || undefined,
              ...parsePage(params, context),
            }
          }
          case 'list_filters': {
            return {
              ...baseParams,
              query: blockFieldOrToolArg(context, params.listQuery, params.query),
              accountId: blockFieldOrToolArg(context, params.filterOwnerId, params.accountId),
              ...parsePage(params, context),
            }
          }
          case 'update_sprint': {
            return {
              ...baseParams,
              sprintId: parseOptionalNumberInput(params.sprintId, 'Sprint ID', {
                integer: true,
                min: 1,
              }),
              name: blockFieldOrToolArg(context, params.sprintName, params.name),
              goal: blockFieldOrToolArg(context, params.sprintGoal, params.goal),
              state: blockFieldOrToolArg(context, params.sprintState, params.state),
              startDate: blockFieldOrToolArg(context, params.sprintStartDate, params.startDate),
              endDate: blockFieldOrToolArg(context, params.sprintEndDate, params.endDate),
            }
          }
          case 'move_issues_to_sprint': {
            return {
              ...baseParams,
              sprintId: parseOptionalNumberInput(params.sprintId, 'Sprint ID', {
                integer: true,
                min: 1,
              }),
              issueKeys: parseList(
                blockFieldOrToolArg(context, params.sprintIssueKeys, params.issueKeys)
              ),
              rankBeforeIssue: params.rankBeforeIssue,
              rankAfterIssue: params.rankAfterIssue,
            }
          }
          case 'list_boards': {
            return {
              ...baseParams,
              projectId: effectiveProjectId || undefined,
              type: blockFieldOrToolArg(context, params.boardType, params.type),
              name: blockFieldOrToolArg(context, params.listQuery, params.name),
              ...parsePage(params, context),
            }
          }
          case 'list_sprints': {
            return {
              ...baseParams,
              boardId: parseOptionalNumberInput(params.boardId, 'Board ID', {
                integer: true,
                min: 1,
              }),
              state: blockFieldOrToolArg(context, params.sprintStateFilter, params.state),
              ...parsePage(params, context),
            }
          }
          case 'get_sprint': {
            return {
              ...baseParams,
              sprintId: parseOptionalNumberInput(params.sprintId, 'Sprint ID', {
                integer: true,
                min: 1,
              }),
            }
          }
          default:
            return baseParams
        }
      },
    },
  },
  inputs: {
    originBoardId: { type: 'number', description: 'Jira Software board ID' },
    name: { type: 'string', description: 'Sprint name' },
    goal: { type: 'string', description: 'Sprint goal' },
    startDate: { type: 'string', description: 'Planned sprint start timestamp' },
    endDate: { type: 'string', description: 'Planned sprint end timestamp' },
    operation: { type: 'string', description: 'Operation to perform' },
    domain: { type: 'string', description: 'Jira domain' },
    oauthCredential: { type: 'string', description: 'Jira access token' },
    issueKey: { type: 'string', description: 'Issue key identifier (canonical param)' },
    projectId: { type: 'string', description: 'Project identifier (canonical param)' },
    summary: { type: 'string', description: 'Issue summary' },
    description: { type: 'string', description: 'Issue description' },
    issueType: { type: 'string', description: 'Issue type' },
    parentIssue: { type: 'string', description: 'Parent issue key for subtasks' },
    assignee: { type: 'string', description: 'Assignee account ID' },
    priority: { type: 'string', description: 'Priority ID or name' },
    labels: { type: 'string', description: 'Comma-separated labels for the issue' },
    components: { type: 'string', description: 'Comma-separated component names' },
    duedate: { type: 'string', description: 'Due date in YYYY-MM-DD format' },
    fixVersions: { type: 'string', description: 'Comma-separated fix version names' },
    reporter: { type: 'string', description: 'Reporter account ID' },
    environment: { type: 'string', description: 'Environment information' },
    customFieldId: { type: 'string', description: 'Custom field ID (e.g., customfield_10001)' },
    customFieldValue: { type: 'string', description: 'Value for the custom field' },
    customFields: {
      type: 'json',
      description: 'JSON object mapping field IDs to values for create or update',
    },
    updateParentIssue: { type: 'string', description: 'New parent issue key for update' },
    transitionFields: {
      type: 'json',
      description: 'JSON object of fields to set during a transition',
    },
    expand: { type: 'string', description: 'Comma-separated search expansions' },
    includeAttachments: {
      type: 'boolean',
      description: 'Download attachment file contents for read or get attachments',
    },
    notifyUsers: { type: 'string', description: 'Whether to send notifications on update' },
    deleteSubtasks: { type: 'string', description: 'Whether to delete subtasks (true/false)' },
    accountId: {
      type: 'string',
      description: 'User account ID for assignment or watcher operations',
    },
    transitionId: { type: 'string', description: 'Transition ID for workflow status changes' },
    transitionComment: { type: 'string', description: 'Optional comment for transition' },
    resolution: { type: 'string', description: 'Resolution name for transition (e.g., "Fixed")' },
    nextPageToken: {
      type: 'string',
      description: 'Cursor token for the next page of search results',
    },
    startAt: { type: 'string', description: 'Pagination start index' },
    jql: { type: 'string', description: 'JQL (Jira Query Language) search query' },
    maxResults: { type: 'string', description: 'Maximum number of results to return' },
    fields: {
      type: 'string',
      description: 'Comma-separated field names to return (e.g., key,summary,status)',
    },
    commentBody: { type: 'string', description: 'Text content for comment operations' },
    commentId: { type: 'string', description: 'Comment ID for update/delete operations' },
    files: { type: 'array', description: 'Files to attach (canonical param)' },
    attachmentId: { type: 'string', description: 'Attachment ID for delete operation' },
    timeSpentSeconds: {
      type: 'string',
      description: 'Time spent in seconds for add worklog (required)',
    },
    timeSpentSecondsUpdate: {
      type: 'string',
      description: 'Time spent in seconds for update worklog (optional)',
    },
    worklogComment: { type: 'string', description: 'Optional comment for worklog' },
    started: { type: 'string', description: 'ISO timestamp when work started (optional)' },
    worklogId: { type: 'string', description: 'Worklog ID for update/delete operations' },
    inwardIssueKey: { type: 'string', description: 'Inward issue key for creating link' },
    outwardIssueKey: { type: 'string', description: 'Outward issue key for creating link' },
    linkType: { type: 'string', description: 'Type of link (e.g., "Blocks", "Relates")' },
    linkComment: { type: 'string', description: 'Optional comment for issue link' },
    linkId: { type: 'string', description: 'Link ID for delete operation' },
    userAccountId: {
      type: 'string',
      description: 'Account ID for specific user lookup (optional)',
    },
    usersStartAt: { type: 'string', description: 'Pagination start index for users' },
    usersMaxResults: { type: 'string', description: 'Maximum users to return' },
    searchUsersQuery: {
      type: 'string',
      description: 'Search query (email address or display name)',
    },
    searchUsersMaxResults: { type: 'string', description: 'Maximum users to return from search' },
    searchUsersStartAt: { type: 'string', description: 'Pagination start index for user search' },
    projectSearchQuery: {
      type: 'string',
      description: 'Filter projects by partial name or key match',
    },
    listProjectsStartAt: {
      type: 'string',
      description: 'Pagination start index for listing projects',
    },
    listProjectsMaxResults: {
      type: 'string',
      description: 'Maximum projects to return when listing',
    },
    bulkIssues: { type: 'json', description: 'JSON array of issues to create' },
    visibilityType: {
      type: 'string',
      description: '"role" or "group" to restrict a comment or worklog',
    },
    visibilityValue: {
      type: 'string',
      description: 'Role or group name the comment or worklog is restricted to',
    },
    commentOrderBy: {
      type: 'string',
      description: 'Comment order: blank for newest first, created for oldest first',
    },
    remoteLinkUrl: { type: 'string', description: 'URL of the linked item' },
    remoteLinkTitle: { type: 'string', description: 'Title of the linked item' },
    remoteLinkSummary: { type: 'string', description: 'Summary of the linked item' },
    remoteLinkRelationship: {
      type: 'string',
      description: 'Relationship of the linked item to the issue',
    },
    remoteLinkGlobalId: {
      type: 'string',
      description: 'ID of the linked item on the remote system',
    },
    remoteLinkId: { type: 'string', description: 'Remote link ID to delete' },
    versionId: { type: 'string', description: 'Version ID' },
    issueTypeId: { type: 'string', description: 'Issue type ID' },
    assignableQuery: { type: 'string', description: 'Start of a display name or email address' },
    listQuery: {
      type: 'string',
      description: 'Text to filter listed versions, components, labels, filters, or boards by',
    },
    versionStatus: {
      type: 'string',
      description: 'Comma-separated version statuses: released, unreleased, archived',
    },
    versionOrderBy: { type: 'string', description: 'Field to sort versions by' },
    filterOwnerId: { type: 'string', description: 'Account ID of the filter owner' },
    boardType: { type: 'string', description: 'Board type: scrum, kanban, or simple' },
    boardId: { type: 'string', description: 'Board ID' },
    sprintStateFilter: {
      type: 'string',
      description: 'Comma-separated sprint states to list: future, active, closed',
    },
    sprintId: { type: 'string', description: 'Sprint ID' },
    sprintIssueKeys: {
      type: 'string',
      description: 'Comma-separated issue keys to move to the sprint',
    },
    rankBeforeIssue: { type: 'string', description: 'Issue to rank the moved issues before' },
    rankAfterIssue: { type: 'string', description: 'Issue to rank the moved issues after' },
    sprintState: { type: 'string', description: 'active starts the sprint, closed completes it' },
    sprintName: { type: 'string', description: 'New sprint name' },
    sprintGoal: { type: 'string', description: 'New sprint goal' },
    sprintStartDate: { type: 'string', description: 'New sprint start timestamp' },
    sprintEndDate: { type: 'string', description: 'New sprint end timestamp' },
    listStartAt: { type: 'string', description: 'Pagination start index' },
    listMaxResults: { type: 'string', description: 'Maximum results per page' },
  },
  outputs: {
    ts: { type: 'string', description: 'Timestamp of the operation' },

    issueKey: { type: 'string', description: 'Issue key (e.g., PROJ-123)' },
    summary: { type: 'string', description: 'Issue summary/title' },
    description: { type: 'string', description: 'Issue description content' },
    created: { type: 'string', description: 'Issue creation date' },
    updated: { type: 'string', description: 'Issue last update date' },
    status: { type: 'string', description: 'Issue status name' },
    assignee: { type: 'string', description: 'Issue assignee display name or account ID' },

    descriptionAdf: {
      type: 'json',
      description: 'Issue description as raw Atlassian Document Format (read)',
    },
    renderedDescription: {
      type: 'string',
      description: 'Issue description rendered as HTML (read)',
    },
    environment: { type: 'string', description: 'Environment text (read)' },
    statusName: { type: 'string', description: 'Issue status name (read)' },
    priority: { type: 'json', description: 'Issue priority (id, name, iconUrl) (read)' },
    reporter: {
      type: 'json',
      description: 'Reporter (accountId, displayName, emailAddress, active) (read)',
    },
    creator: {
      type: 'json',
      description: 'Creator (accountId, displayName, emailAddress, active) (read)',
    },
    issuetype: { type: 'json', description: 'Issue type (id, name, subtask) (read)' },
    labels: { type: 'json', description: 'Issue labels as an array of strings (read)' },
    components: { type: 'json', description: 'Components [{id, name, description}] (read)' },
    fixVersions: {
      type: 'json',
      description: 'Fix versions [{id, name, released, releaseDate}] (read)',
    },
    resolution: { type: 'json', description: 'Resolution (id, name, description) (read)' },
    resolutiondate: { type: 'string', description: 'When the issue was resolved (read)' },
    duedate: { type: 'string', description: 'Due date YYYY-MM-DD (read)' },
    timetracking: {
      type: 'json',
      description:
        'Time tracking (originalEstimate, remainingEstimate, timeSpent and their *Seconds) (read)',
    },
    parent: { type: 'json', description: 'Parent issue or epic (id, key, summary) (read)' },
    subtasks: { type: 'json', description: 'Subtasks [{id, key, summary, statusName}] (read)' },
    issuelinks: {
      type: 'json',
      description: 'Issue links [{id, type, inwardIssue, outwardIssue}] (read)',
    },
    watches: { type: 'json', description: 'Watch info (watchCount, isWatching) (read)' },
    watchers: {
      type: 'json',
      description: 'Watching users [{accountId, displayName, emailAddress}] (read)',
    },
    customFields: {
      type: 'json',
      description:
        'Every customfield_* value keyed by field ID, e.g. sprint or story points (read)',
    },
    names: {
      type: 'json',
      description: 'Map of field ID to display name (read; search when expand includes names)',
    },
    url: { type: 'string', description: 'URL to the created/accessed issue' },
    id: { type: 'string', description: 'Jira issue ID' },
    key: { type: 'string', description: 'Jira issue key' },

    total: { type: 'number', description: 'Total number of matching issues' },
    nextPageToken: { type: 'string', description: 'Cursor token for the next page of results' },
    isLast: { type: 'boolean', description: 'Whether this is the last page of results' },
    // Shared pagination outputs (get_comments, get_worklogs, get_users)
    startAt: { type: 'number', description: 'Pagination start index' },
    maxResults: { type: 'number', description: 'Maximum results per page' },
    issues: {
      type: 'json',
      description:
        'Array of matching issues with key, summary, description, status, assignee, reporter, priority, labels, components, fixVersions, parent, timetracking, dates. descriptionAdf, subtasks, issuelinks, attachments, and customFields are only included when Fields is set; renderedDescription needs the renderedFields expansion',
    },

    comments: {
      type: 'json',
      description: 'Array of comments with id, author, body, created, updated',
    },

    commentId: { type: 'string', description: 'Comment ID' },
    commentBody: { type: 'string', description: 'Comment text content' },
    author: { type: 'string', description: 'Comment author display name' },

    attachments: {
      type: 'json',
      description: 'Array of attachments with id, filename, size, mimeType, created, author',
    },
    files: {
      type: 'file[]',
      description:
        'Uploaded attachment files (add attachment) or downloaded attachment files (read or get attachments with Download Attachment Files on)',
    },
    attachmentIds: { type: 'json', description: 'Uploaded attachment IDs' },

    // jira_delete_attachment, jira_delete_comment, jira_delete_issue, jira_delete_worklog, jira_delete_issue_link outputs
    attachmentId: { type: 'string', description: 'Deleted attachment ID' },

    worklogs: {
      type: 'json',
      description:
        'Array of worklogs with id, author, timeSpentSeconds, timeSpent, comment, created, updated, started',
    },

    worklogId: { type: 'string', description: 'Worklog ID' },
    timeSpentSeconds: { type: 'number', description: 'Time spent in seconds' },
    timeSpent: { type: 'string', description: 'Formatted time spent string' },

    assigneeId: { type: 'string', description: 'Assigned user account ID' },

    transitionId: { type: 'string', description: 'Applied transition ID' },
    newStatus: { type: 'string', description: 'New status after transition' },

    linkId: { type: 'string', description: 'Created link ID' },
    inwardIssue: { type: 'string', description: 'Inward issue key' },
    outwardIssue: { type: 'string', description: 'Outward issue key' },
    linkType: { type: 'string', description: 'Type of issue link' },

    watcherAccountId: { type: 'string', description: 'Watcher account ID' },

    users: {
      type: 'json',
      description: 'Array of users with accountId, displayName, emailAddress, active status',
    },

    projects: {
      type: 'json',
      description: 'Array of projects with id, key, name, projectTypeKey, and lead',
    },

    projectTypeKey: { type: 'string', description: 'Project type key (e.g., software, business)' },
    issueTypes: {
      type: 'json',
      description: 'Array of issue types with id, name, description, subtask, hierarchyLevel',
    },

    transitions: {
      type: 'json',
      description: 'Array of available workflow transitions with id, name, and target status',
    },

    fields: {
      type: 'json',
      description: 'Array of Jira fields with id, key, name, custom flag, and schema type',
    },

    changes: {
      type: 'json',
      description:
        'Issue changes, oldest first [{id, author, created, items: [{field, fieldId, fieldType, from, fromText, to, toText}]}]',
    },
    remoteLinks: {
      type: 'json',
      description:
        'Remote links [{id, globalId, relationship, url, title, summary, resolved, applicationName, applicationType, self}]',
    },
    remoteLinkId: { type: 'string', description: 'Created, updated, or deleted remote link ID' },
    errors: {
      type: 'json',
      description: 'Issues Jira refused in a bulk create [{index, status, message}]',
    },
    createdCount: { type: 'number', description: 'Number of issues created (bulk create)' },
    failedCount: { type: 'number', description: 'Number of issues refused (bulk create)' },
    versions: {
      type: 'json',
      description:
        'Project versions [{id, name, description, projectId, archived, released, overdue, startDate, releaseDate, issueCounts, self}]',
    },
    linkTypes: {
      type: 'json',
      description: 'Issue link types [{id, name, inward, outward, self}]',
    },
    count: { type: 'number', description: 'Estimated number of issues matching the JQL query' },
    comment: {
      type: 'json',
      description:
        'Comment (id, body, author, authorName, updateAuthor, created, updated, visibility)',
    },
    filters: {
      type: 'json',
      description: 'Saved filters [{id, name, description, jql, owner, favourite, viewUrl, self}]',
    },
    boards: {
      type: 'json',
      description:
        'Boards [{id, name, type, isPrivate, location: {displayName, projectId, projectKey, projectName, userAccountId}, self}]',
    },
    sprints: {
      type: 'json',
      description:
        'Sprints [{id, self, state, name, originBoardId, goal, startDate, endDate, completeDate}]',
    },
    sprintId: { type: 'number', description: 'Sprint the issues were moved to' },
    issueKeys: { type: 'json', description: 'Issues moved to the sprint' },

    // Note: bulk_read returns an array in the output field, each item contains:
    // ts, issueKey, summary, description, status, assignee, created, updated

    event_type: { type: 'string', description: 'Webhook event type' },
    issue_id: { type: 'string', description: 'Issue ID from webhook' },
    issue_key: { type: 'string', description: 'Issue key from webhook' },
    project_key: { type: 'string', description: 'Project key from webhook' },
    project_name: { type: 'string', description: 'Project name from webhook' },
    issue_type_name: { type: 'string', description: 'Issue type from webhook' },
    priority_name: { type: 'string', description: 'Issue priority from webhook' },
    status_name: { type: 'string', description: 'Issue status from webhook' },
    assignee_name: { type: 'string', description: 'Assignee display name from webhook' },
    assignee_email: { type: 'string', description: 'Assignee email from webhook' },
    reporter_name: { type: 'string', description: 'Reporter display name from webhook' },
    reporter_email: { type: 'string', description: 'Reporter email from webhook' },
    comment_id: { type: 'string', description: 'Comment ID (for comment events)' },
    comment_body: { type: 'string', description: 'Comment text (for comment events)' },
    worklog_id: { type: 'string', description: 'Worklog ID (for worklog events)' },
    time_spent: { type: 'string', description: 'Time spent (for worklog events)' },
    changelog: { type: 'json', description: 'Changelog object (for update events)' },
    issue: { type: 'json', description: 'Complete raw issue object (read, webhook)' },
    sprint: {
      type: 'json',
      description: 'Sprint object (get sprint, create sprint, update sprint, sprint events)',
    },
    project: { type: 'json', description: 'Project object (for project events)' },
    version: { type: 'json', description: 'Version object (get version, version events)' },
    jira: { type: 'json', description: 'Complete webhook payload' },
    user: {
      type: 'json',
      description: 'Connected user (get current user) or the user who triggered the event',
    },
    webhook: { type: 'json', description: 'Webhook metadata' },
  },
  triggers: {
    enabled: true,
    available: [
      'jira_issue_created',
      'jira_issue_updated',
      'jira_issue_deleted',
      'jira_issue_commented',
      'jira_comment_updated',
      'jira_comment_deleted',
      'jira_worklog_created',
      'jira_worklog_updated',
      'jira_worklog_deleted',
      'jira_sprint_created',
      'jira_sprint_started',
      'jira_sprint_closed',
      'jira_project_created',
      'jira_version_released',
      'jira_webhook',
    ],
  },
}

export const JiraBlockMeta = {
  tags: ['project-management', 'ticketing'],
  url: 'https://www.atlassian.com/software/jira',
  templates: [
    {
      icon: JiraIcon,
      title: 'Jira knowledge search',
      prompt:
        'Create a knowledge base connected to my Jira project so all tickets, comments, and resolutions are automatically synced and searchable. Then build an agent I can ask things like "how did we fix the auth timeout issue?" or "what was decided about the API redesign?" and get answers with ticket citations.',
      modules: ['knowledge-base', 'agent'],
      category: 'engineering',
      tags: ['engineering', 'research'],
    },
    {
      icon: JiraIcon,
      title: 'Jira sprint report generator',
      prompt:
        'Create a scheduled workflow that runs at the end of each sprint, pulls all completed, in-progress, and blocked Jira tickets, calculates velocity and carry-over, and generates a sprint summary document with charts and trends to share with the team.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'reporting', 'team'],
    },
    {
      icon: JiraIcon,
      title: 'Jira backlog grooming digest',
      prompt:
        'Build a scheduled weekly workflow that scans Jira backlog for tickets missing estimates, owners, or priorities, generates a grooming queue, and posts the top items to Slack.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'team'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: JiraIcon,
      title: 'Jira stale-ticket sweeper',
      prompt:
        'Create a scheduled workflow that lists Jira tickets with no activity in 14 days, pings the assignee in Slack with a status prompt, and updates the ticket based on the response.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'monitoring'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: JiraIcon,
      title: 'Jira release notes builder',
      prompt:
        'Build a workflow that pulls Jira tickets resolved since the last release tag, groups by feature area, and drafts user-facing release notes for marketing review.',
      modules: ['agent', 'files', 'workflows'],
      category: 'marketing',
      tags: ['engineering', 'content'],
    },
    {
      icon: JiraIcon,
      title: 'Jira to Linear migrator',
      prompt:
        'Create a workflow that imports a Jira project into Linear, preserving status mapping, labels, comments, and assignees, and writes a mapping table for redirect URLs.',
      modules: ['tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'sync'],
      alsoIntegrations: ['linear'],
    },

    {
      icon: JiraIcon,
      title: 'Auto-generate Confluence pages from Jira sprints',
      prompt:
        'Build a workflow that runs at the end of each Jira sprint, pulls all completed and in-progress tickets, and automatically creates a structured Confluence documentation page so sprint reporting requires no manual effort.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['confluence'],
    },
  ],
  skills: [
    {
      name: 'create-bug-from-report',
      description:
        'Turn a bug report into a well-structured Jira issue with steps, severity, and labels.',
      content:
        '# Create a Bug From a Report\n\nConvert a raw bug report into a clean, actionable Jira issue.\n\n## Steps\n1. Parse the report for summary, steps to reproduce, expected vs actual behavior, and environment.\n2. Create an issue in the target project with type Bug, a clear summary, and a structured description.\n3. Set priority based on impact and add relevant labels or components.\n4. Optionally assign it to the right owner.\n\n## Output\nReturn the issue key, URL, priority, and assignee. Confirm the description includes reproduction steps.',
    },
    {
      name: 'triage-open-issues',
      description: 'Search open issues with JQL and propose assignees, priorities, and labels.',
      content:
        '# Triage Open Issues\n\nBring order to a backlog of unassigned or stale issues.\n\n## Steps\n1. Search issues using JQL (e.g. unassigned and recently created in a project).\n2. Read each issue to understand scope and urgency.\n3. For each, propose a priority, suggested assignee, and labels; apply updates where confident.\n4. Add a short triage comment explaining the decision.\n\n## Output\nReturn a table of issues with proposed/applied priority, assignee, and labels, flagging any that need a human decision.',
    },
    {
      name: 'transition-and-comment',
      description: 'Move an issue to a new workflow status and post a progress comment.',
      content:
        '# Transition and Comment\n\nAdvance a Jira issue through its workflow with a clear note.\n\n## Steps\n1. Retrieve the issue and read its current status.\n2. Get available transitions and choose the correct next status (e.g. In Progress, In Review, Done).\n3. Transition the issue to that status.\n4. Add a comment summarizing what changed and any next steps.\n\n## Output\nReturn the issue key, the new status, and the comment that was posted.',
    },
    {
      name: 'sprint-status-digest',
      description: 'Summarize issues in a project or sprint grouped by status and assignee.',
      content:
        '# Sprint Status Digest\n\nProduce a quick read on where work stands.\n\n## Steps\n1. Search issues with JQL scoped to the project or current sprint.\n2. Group results by status and by assignee.\n3. Identify blocked issues, overdue items, and anything unassigned.\n\n## Output\nReturn a digest: counts by status, work per assignee, and a callout list of blocked or at-risk issues with their keys.',
    },
  ],
} as const satisfies BlockMeta
