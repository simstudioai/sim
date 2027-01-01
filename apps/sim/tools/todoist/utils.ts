import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { splitList } from '@/tools/shared/list'
import type {
  TodoistAuthParams,
  TodoistCollaborator,
  TodoistComment,
  TodoistLabel,
  TodoistProject,
  TodoistSection,
  TodoistTask,
  TodoistTaskFields,
} from '@/tools/todoist/types'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Base of Todoist's unified API v1: https://developer.todoist.com/api/v1/ */
const TODOIST_API_BASE = 'https://api.todoist.com/api/v1'

/** Todoist tools authenticate with a saved personal API token. */
export const TODOIST_OAUTH = {
  required: true,
  provider: 'todoist',
  credentialKind: 'service-account',
} as const

/** Todoist errors are `{ "error": "…", "error_tag": "…", "http_code": … }`. */
export const TODOIST_ERROR_EXTRACTOR = ErrorExtractorId.NESTED_ERROR_OBJECT

export const TODOIST_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Todoist API token resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

export const TODOIST_PAGE_PARAMS = {
  cursor: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Cursor from the nextCursor of the previous call, to fetch the next page. Send the same filters as that call',
  },
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page, from 1 to 200 (default 50)',
  },
} as const satisfies ToolConfig['params']

/** The task fields a create or update takes, besides `content`. */
export const TASK_FIELD_PARAMS = {
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Task description (Markdown)',
  },
  labels: {
    type: 'array',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Label names, as an array or comma-separated. On update this replaces every label, and an empty array removes them all',
    items: { type: 'string' },
  },
  priority: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Priority from 1 (normal) to 4 (urgent). Todoist shows 4 as p1 and 1 as p4',
  },
  dueString: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date in natural language, such as "tomorrow at 5pm" or "every Monday"',
  },
  dueDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date as YYYY-MM-DD, for a due date with no time',
  },
  dueDatetime: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date and time in RFC 3339, such as 2026-01-15T17:00:00Z',
  },
  dueLang: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Language of dueString as a two-letter code, such as en or de',
  },
  assigneeId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the user to assign the task to, in a shared project',
  },
  duration: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'How long the task takes, as a whole number of durationUnit. Needs durationUnit',
  },
  durationUnit: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Unit of duration: minute or day',
  },
  deadlineDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Deadline date as YYYY-MM-DD',
  },
} as const satisfies ToolConfig['params']

const COLOR_DESCRIPTION =
  'Color name: berry_red, red, orange, yellow, olive_green, lime_green, green, mint_green, teal, sky_blue, light_blue, blue, grape, violet, lavender, magenta, salmon, charcoal, grey or taupe'

/** The project fields a create or update takes, besides `name`. */
export const PROJECT_FIELD_PARAMS = {
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Project description',
  },
  color: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `${COLOR_DESCRIPTION}. New projects default to charcoal`,
  },
  icon: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Project icon name, such as briefcase, folder, flag, house, star, calendar, book or lightbulb. Leave blank for the default icon',
  },
  isFavorite: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the project is a favorite',
  },
  viewStyle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'How the project is shown: list, board, calendar or table',
  },
} as const satisfies ToolConfig['params']

/** The label fields a create or update takes, besides `name`. */
export const LABEL_FIELD_PARAMS = {
  color: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `${COLOR_DESCRIPTION}. New labels default to charcoal`,
  },
  isFavorite: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the label is a favorite',
  },
} as const satisfies ToolConfig['params']

/** Todoist answers too many requests with a 429; only reads are retried, so no write repeats. */
const TODOIST_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

export function todoistHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
}

function todoistJsonHeaders(params: TodoistAuthParams): Record<string, string> {
  return { ...todoistHeaders(params.accessToken), 'Content-Type': 'application/json' }
}

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const TODOIST_READ = {
  method: 'GET',
  headers: (params: TodoistAuthParams) => todoistHeaders(params.accessToken),
  retry: TODOIST_RETRY,
} as const

/** A POST that sends a JSON body. Writes are never retried. */
export const TODOIST_WRITE = {
  method: 'POST',
  headers: todoistJsonHeaders,
} as const

/** A POST or DELETE with no body, such as closing or deleting a task. */
export const TODOIST_ACTION = {
  headers: (params: TodoistAuthParams) => todoistHeaders(params.accessToken),
} as const

type QueryValue = string | number | boolean | null | undefined

/** A Todoist API URL. Blank query values are left out, so unset filters are never sent. */
export function todoistUrl(path: string, query: Record<string, QueryValue> = {}): string {
  const url = new URL(`${TODOIST_API_BASE}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    const text = String(value).trim()
    if (text === '') continue
    url.searchParams.set(key, text)
  }
  return url.toString()
}

/** A caller-supplied Todoist ID as an encoded, traversal-guarded path segment. */
export function todoistId(value: unknown, paramName: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error(`${paramName} is required`)
  }
  return safeUrlPathSegment(value, paramName)
}

/** A trimmed optional text param, or `undefined` when it is blank. */
export function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text === '' ? undefined : text
}

/**
 * A numeric Todoist ID (a user, workspace or folder) as the integer the API takes in a JSON body,
 * or `undefined` when it is blank.
 * @throws when the value is not a whole number
 */
export function integerId(value: unknown, paramName: string): number | undefined {
  const text = optionalText(value)
  if (text === undefined) return undefined
  if (!/^\d+$/.test(text)) throw new Error(`${paramName} must be a numeric Todoist ID`)
  return Number(text)
}

/** Todoist user IDs from an array or a comma-separated list, as integers. */
export function userIdList(value: unknown, paramName: string): number[] | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  return splitList(value)
    .map((entry) => integerId(entry, paramName))
    .filter((id): id is number => id !== undefined)
}

/**
 * The body fields a task create or update shares, in Todoist's names. A blank field is left out
 * so it keeps its value, a blank `labels` string included. `labels` replaces the whole list when
 * given; an empty array clears it.
 */
export function taskFieldsBody(params: TodoistTaskFields): Record<string, unknown> {
  return filterUndefined({
    content: optionalText(params.content),
    description: optionalText(params.description),
    labels:
      params.labels === undefined ||
      params.labels === null ||
      (typeof params.labels === 'string' && !params.labels.trim())
        ? undefined
        : splitList(params.labels),
    priority: params.priority ?? undefined,
    due_string: optionalText(params.dueString),
    due_date: optionalText(params.dueDate),
    due_datetime: optionalText(params.dueDatetime),
    due_lang: optionalText(params.dueLang),
    assignee_id: integerId(params.assigneeId, 'assigneeId'),
    duration: params.duration ?? undefined,
    duration_unit: optionalText(params.durationUnit),
    deadline_date: optionalText(params.deadlineDate),
  })
}

/** The `results` and `next_cursor` of a paginated Todoist list. */
export async function readPage(
  response: Response
): Promise<{ results: unknown[]; nextCursor: string | null }> {
  const data = toRecord(await response.json())
  return { results: toArray(data.results), nextCursor: toStringOrNull(data.next_cursor) }
}

function stringList(value: unknown): string[] {
  return toArray(value).filter((entry): entry is string => typeof entry === 'string')
}

export function mapTask(value: unknown): TodoistTask {
  const raw = toRecord(value)
  const due = toRecordOrNull(raw.due)
  const deadline = toRecordOrNull(raw.deadline)
  const duration = toRecordOrNull(raw.duration)
  return {
    id: toStringOrNull(raw.id) ?? '',
    userId: toStringOrNull(raw.user_id),
    projectId: toStringOrNull(raw.project_id),
    sectionId: toStringOrNull(raw.section_id),
    parentId: toStringOrNull(raw.parent_id),
    content: toStringOrNull(raw.content) ?? '',
    description: toStringOrNull(raw.description) ?? '',
    labels: stringList(raw.labels),
    priority: toNumberOrNull(raw.priority),
    due: due
      ? {
          date: toStringOrNull(due.date),
          timezone: toStringOrNull(due.timezone),
          string: toStringOrNull(due.string),
          lang: toStringOrNull(due.lang),
          isRecurring: toBooleanOrNull(due.is_recurring),
        }
      : null,
    deadline: deadline
      ? { date: toStringOrNull(deadline.date), lang: toStringOrNull(deadline.lang) }
      : null,
    duration: duration
      ? { amount: toNumberOrNull(duration.amount), unit: toStringOrNull(duration.unit) }
      : null,
    checked: toBooleanOrNull(raw.checked),
    isDeleted: toBooleanOrNull(raw.is_deleted),
    isCollapsed: toBooleanOrNull(raw.is_collapsed),
    childOrder: toNumberOrNull(raw.child_order),
    dayOrder: toNumberOrNull(raw.day_order),
    orderKey: toStringOrNull(raw.order_key),
    addedByUid: toStringOrNull(raw.added_by_uid),
    assignedByUid: toStringOrNull(raw.assigned_by_uid),
    responsibleUid: toStringOrNull(raw.responsible_uid),
    completedByUid: toStringOrNull(raw.completed_by_uid),
    addedAt: toStringOrNull(raw.added_at),
    updatedAt: toStringOrNull(raw.updated_at),
    completedAt: toStringOrNull(raw.completed_at),
    completedCount: toNumberOrNull(raw.completed_count),
    postponedCount: toNumberOrNull(raw.postponed_count),
  }
}

export function mapProject(value: unknown): TodoistProject {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    name: toStringOrNull(raw.name) ?? '',
    description: toStringOrNull(raw.description) ?? '',
    color: toStringOrNull(raw.color),
    icon: toStringOrNull(raw.icon),
    parentId: toStringOrNull(raw.parent_id),
    viewStyle: toStringOrNull(raw.view_style),
    isFavorite: toBooleanOrNull(raw.is_favorite),
    isArchived: toBooleanOrNull(raw.is_archived),
    isDeleted: toBooleanOrNull(raw.is_deleted),
    isFrozen: toBooleanOrNull(raw.is_frozen),
    isShared: toBooleanOrNull(raw.is_shared),
    isCollapsed: toBooleanOrNull(raw.is_collapsed),
    inboxProject: toBooleanOrNull(raw.inbox_project),
    canAssignTasks: toBooleanOrNull(raw.can_assign_tasks),
    canComment: toBooleanOrNull(raw.can_comment),
    role: toStringOrNull(raw.role),
    creatorUid: toStringOrNull(raw.creator_uid),
    createdAt: toStringOrNull(raw.created_at),
    updatedAt: toStringOrNull(raw.updated_at),
    orderKey: toStringOrNull(raw.order_key),
    defaultOrderKey: toStringOrNull(raw.default_order_key),
    publicKey: toStringOrNull(raw.public_key),
    workspaceId: toStringOrNull(raw.workspace_id),
    folderId: toStringOrNull(raw.folder_id),
    status: toStringOrNull(raw.status),
  }
}

export function mapSection(value: unknown): TodoistSection {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    userId: toStringOrNull(raw.user_id),
    projectId: toStringOrNull(raw.project_id),
    name: toStringOrNull(raw.name) ?? '',
    description: toStringOrNull(raw.description),
    orderKey: toStringOrNull(raw.order_key),
    isCollapsed: toBooleanOrNull(raw.is_collapsed),
    isArchived: toBooleanOrNull(raw.is_archived),
    isDeleted: toBooleanOrNull(raw.is_deleted),
    addedAt: toStringOrNull(raw.added_at),
    updatedAt: toStringOrNull(raw.updated_at),
    archivedAt: toStringOrNull(raw.archived_at),
  }
}

export function mapLabel(value: unknown): TodoistLabel {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    name: toStringOrNull(raw.name) ?? '',
    color: toStringOrNull(raw.color),
    orderKey: toStringOrNull(raw.order_key),
    isFavorite: toBooleanOrNull(raw.is_favorite),
  }
}

export function mapComment(value: unknown): TodoistComment {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    content: toStringOrNull(raw.content) ?? '',
    postedUid: toStringOrNull(raw.posted_uid),
    postedAt: toStringOrNull(raw.posted_at),
    fileAttachment: toRecordOrNull(raw.file_attachment),
    uidsToNotify: Array.isArray(raw.uids_to_notify) ? stringList(raw.uids_to_notify) : null,
    reactions: toRecordOrNull(raw.reactions),
    isDeleted: toBooleanOrNull(raw.is_deleted),
  }
}

export function mapCollaborator(value: unknown): TodoistCollaborator {
  const raw = toRecord(value)
  return {
    id: toStringOrNull(raw.id) ?? '',
    name: toStringOrNull(raw.name),
    email: toStringOrNull(raw.email),
  }
}

const NULLABLE_STRING = { type: 'string', nullable: true } as const

export const TASK_PROPERTIES = {
  id: { type: 'string', description: 'Task ID' },
  userId: { ...NULLABLE_STRING, description: 'ID of the user who owns the task' },
  projectId: { ...NULLABLE_STRING, description: 'ID of the project the task is in' },
  sectionId: { ...NULLABLE_STRING, description: 'ID of the section the task is in, if any' },
  parentId: { ...NULLABLE_STRING, description: 'ID of the parent task, if it is a sub-task' },
  content: { type: 'string', description: 'Task name (content)' },
  description: { type: 'string', description: 'Task description' },
  labels: {
    type: 'array',
    description: 'Names of the labels on the task',
    items: { type: 'string', description: 'Label name' },
  },
  priority: {
    type: 'number',
    description: 'Priority from 1 (normal) to 4 (urgent). 4 is shown as p1 in Todoist',
    nullable: true,
  },
  due: {
    type: 'object',
    description: 'Due date, or null when the task has none',
    nullable: true,
    properties: {
      date: {
        ...NULLABLE_STRING,
        description:
          'YYYY-MM-DD, or a date and time for a due time (ending in Z when fixed to a timezone)',
      },
      timezone: { ...NULLABLE_STRING, description: 'Timezone of a fixed-zone due time' },
      string: { ...NULLABLE_STRING, description: 'Due date as written, such as every day' },
      lang: { ...NULLABLE_STRING, description: 'Language the due string is parsed in' },
      isRecurring: {
        type: 'boolean',
        description: 'Whether the due date repeats',
        nullable: true,
      },
    },
  },
  deadline: {
    type: 'object',
    description: 'Deadline, or null when the task has none',
    nullable: true,
    properties: {
      date: { ...NULLABLE_STRING, description: 'Deadline date as YYYY-MM-DD' },
      lang: { ...NULLABLE_STRING, description: 'Deadline language' },
    },
  },
  duration: {
    type: 'object',
    description: 'How long the task takes, or null when it has no duration',
    nullable: true,
    properties: {
      amount: { type: 'number', description: 'Duration amount', nullable: true },
      unit: { ...NULLABLE_STRING, description: 'minute or day' },
    },
  },
  checked: { type: 'boolean', description: 'Whether the task is completed', nullable: true },
  isDeleted: { type: 'boolean', description: 'Whether the task is deleted', nullable: true },
  isCollapsed: {
    type: 'boolean',
    description: "Whether the task is collapsed in the user's view",
    nullable: true,
  },
  childOrder: {
    type: 'number',
    description: 'Position among sibling tasks',
    nullable: true,
  },
  dayOrder: {
    type: 'number',
    description: 'Position in day-based views',
    nullable: true,
  },
  orderKey: { ...NULLABLE_STRING, description: 'Order key among sibling tasks' },
  addedByUid: { ...NULLABLE_STRING, description: 'ID of the user who created the task' },
  assignedByUid: { ...NULLABLE_STRING, description: 'ID of the user who assigned the task' },
  responsibleUid: { ...NULLABLE_STRING, description: 'ID of the user the task is assigned to' },
  completedByUid: { ...NULLABLE_STRING, description: 'ID of the user who completed the task' },
  addedAt: { ...NULLABLE_STRING, description: 'When the task was created' },
  updatedAt: { ...NULLABLE_STRING, description: 'When the task was last updated' },
  completedAt: { ...NULLABLE_STRING, description: 'When the task was completed' },
  completedCount: {
    type: 'number',
    description: 'How many times the task has been completed',
    nullable: true,
  },
  postponedCount: {
    type: 'number',
    description: 'How many times the due date has been rescheduled',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const PROJECT_PROPERTIES = {
  id: { type: 'string', description: 'Project ID' },
  name: { type: 'string', description: 'Project name' },
  description: { type: 'string', description: 'Project description' },
  color: { ...NULLABLE_STRING, description: 'Color name, such as charcoal' },
  icon: { ...NULLABLE_STRING, description: 'Icon name, or null for the default icon' },
  parentId: { ...NULLABLE_STRING, description: 'ID of the parent project, if any' },
  viewStyle: { ...NULLABLE_STRING, description: 'list, board, calendar or table' },
  isFavorite: { type: 'boolean', description: 'Whether it is a favorite', nullable: true },
  isArchived: { type: 'boolean', description: 'Whether it is archived', nullable: true },
  isDeleted: { type: 'boolean', description: 'Whether it is deleted', nullable: true },
  isFrozen: {
    type: 'boolean',
    description: 'Whether it is frozen and cannot be changed',
    nullable: true,
  },
  isShared: { type: 'boolean', description: 'Whether it is shared', nullable: true },
  isCollapsed: { type: 'boolean', description: 'Whether it is collapsed', nullable: true },
  inboxProject: {
    type: 'boolean',
    description: "Whether it is the user's Inbox (personal projects only)",
    nullable: true,
  },
  canAssignTasks: {
    type: 'boolean',
    description: 'Whether the user can assign tasks in it',
    nullable: true,
  },
  canComment: {
    type: 'boolean',
    description: 'Whether the user can comment in it',
    nullable: true,
  },
  role: { ...NULLABLE_STRING, description: "The user's role in the project" },
  creatorUid: { ...NULLABLE_STRING, description: 'ID of the user who created it' },
  createdAt: { ...NULLABLE_STRING, description: 'When it was created' },
  updatedAt: { ...NULLABLE_STRING, description: 'When it was last updated' },
  orderKey: { ...NULLABLE_STRING, description: 'Order key among sibling projects' },
  defaultOrderKey: {
    ...NULLABLE_STRING,
    description: "Order key in the workspace's shared order (workspace projects only)",
  },
  publicKey: {
    ...NULLABLE_STRING,
    description: 'Public access key, or an empty string when public access is off',
  },
  workspaceId: {
    ...NULLABLE_STRING,
    description: 'ID of the workspace it belongs to (workspace projects only)',
  },
  folderId: {
    ...NULLABLE_STRING,
    description: 'ID of the folder it is in (workspace projects only)',
  },
  status: {
    ...NULLABLE_STRING,
    description: 'PLANNED, IN_PROGRESS, PAUSED, COMPLETED or CANCELED (workspace projects only)',
  },
} as const satisfies Record<string, OutputProperty>

export const SECTION_PROPERTIES = {
  id: { type: 'string', description: 'Section ID' },
  userId: { ...NULLABLE_STRING, description: 'ID of the user who owns the section' },
  projectId: { ...NULLABLE_STRING, description: 'ID of the project the section is in' },
  name: { type: 'string', description: 'Section name' },
  description: { ...NULLABLE_STRING, description: 'Section description' },
  orderKey: { ...NULLABLE_STRING, description: 'Order key within the project' },
  isCollapsed: { type: 'boolean', description: 'Whether it is collapsed', nullable: true },
  isArchived: { type: 'boolean', description: 'Whether it is archived', nullable: true },
  isDeleted: { type: 'boolean', description: 'Whether it is deleted', nullable: true },
  addedAt: { ...NULLABLE_STRING, description: 'When it was created' },
  updatedAt: { ...NULLABLE_STRING, description: 'When it was last updated' },
  archivedAt: { ...NULLABLE_STRING, description: 'When it was archived' },
} as const satisfies Record<string, OutputProperty>

export const LABEL_PROPERTIES = {
  id: { type: 'string', description: 'Label ID' },
  name: { type: 'string', description: 'Label name' },
  color: { ...NULLABLE_STRING, description: 'Color name, such as charcoal' },
  orderKey: { ...NULLABLE_STRING, description: 'Order key in the label list' },
  isFavorite: { type: 'boolean', description: 'Whether it is a favorite', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const COMMENT_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID' },
  content: { type: 'string', description: 'Comment text' },
  postedUid: { ...NULLABLE_STRING, description: 'ID of the user who posted it' },
  postedAt: { ...NULLABLE_STRING, description: 'When it was posted' },
  fileAttachment: {
    type: 'json',
    description: 'File attachment (file_name, file_url, file_type, resource_type), if any',
    nullable: true,
  },
  uidsToNotify: {
    type: 'array',
    description: 'IDs of the users notified about it',
    nullable: true,
    items: { type: 'string', description: 'User ID' },
  },
  reactions: {
    type: 'json',
    description: 'Reaction emoji mapped to the IDs of users who reacted',
    nullable: true,
  },
  isDeleted: { type: 'boolean', description: 'Whether it is deleted', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const COLLABORATOR_PROPERTIES = {
  id: { type: 'string', description: 'User ID' },
  name: { ...NULLABLE_STRING, description: 'Full name' },
  email: { ...NULLABLE_STRING, description: 'Email address' },
} as const satisfies Record<string, OutputProperty>

export const NEXT_CURSOR_OUTPUT = {
  type: 'string',
  description: 'Cursor for the next page, or null when there are no more results',
  nullable: true,
} as const satisfies OutputProperty
