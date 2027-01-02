import type { ToolResponse } from '@/tools/types'

export interface TodoistAuthParams {
  accessToken: string
}

interface TodoistPageParams {
  cursor?: string
  limit?: number
}

interface TodoistDue {
  date: string | null
  timezone: string | null
  string: string | null
  lang: string | null
  isRecurring: boolean | null
}

interface TodoistDeadline {
  date: string | null
  lang: string | null
}

interface TodoistDuration {
  amount: number | null
  unit: string | null
}

export interface TodoistTask {
  id: string
  userId: string | null
  projectId: string | null
  sectionId: string | null
  parentId: string | null
  content: string
  description: string
  labels: string[]
  priority: number | null
  due: TodoistDue | null
  deadline: TodoistDeadline | null
  duration: TodoistDuration | null
  checked: boolean | null
  isDeleted: boolean | null
  isCollapsed: boolean | null
  childOrder: number | null
  dayOrder: number | null
  orderKey: string | null
  addedByUid: string | null
  assignedByUid: string | null
  responsibleUid: string | null
  completedByUid: string | null
  addedAt: string | null
  updatedAt: string | null
  completedAt: string | null
  completedCount: number | null
  postponedCount: number | null
}

export interface TodoistProject {
  id: string
  name: string
  description: string
  color: string | null
  icon: string | null
  parentId: string | null
  viewStyle: string | null
  isFavorite: boolean | null
  isArchived: boolean | null
  isDeleted: boolean | null
  isFrozen: boolean | null
  isShared: boolean | null
  isCollapsed: boolean | null
  inboxProject: boolean | null
  canAssignTasks: boolean | null
  canComment: boolean | null
  role: string | null
  creatorUid: string | null
  createdAt: string | null
  updatedAt: string | null
  orderKey: string | null
  defaultOrderKey: string | null
  publicKey: string | null
  workspaceId: string | null
  folderId: string | null
  status: string | null
}

export interface TodoistSection {
  id: string
  userId: string | null
  projectId: string | null
  name: string
  description: string | null
  orderKey: string | null
  isCollapsed: boolean | null
  isArchived: boolean | null
  isDeleted: boolean | null
  addedAt: string | null
  updatedAt: string | null
  archivedAt: string | null
}

export interface TodoistLabel {
  id: string
  name: string
  color: string | null
  orderKey: string | null
  isFavorite: boolean | null
}

export interface TodoistComment {
  id: string
  content: string
  postedUid: string | null
  postedAt: string | null
  fileAttachment: Record<string, unknown> | null
  uidsToNotify: string[] | null
  reactions: Record<string, unknown> | null
  isDeleted: boolean | null
}

export interface TodoistCollaborator {
  id: string
  name: string | null
  email: string | null
}

/** Fields a task create or update sends, named as the tool params. */
export interface TodoistTaskFields {
  content?: string
  description?: string
  labels?: string[] | string
  priority?: number
  dueString?: string
  dueDate?: string
  dueDatetime?: string
  dueLang?: string
  assigneeId?: string
  duration?: number
  durationUnit?: string
  deadlineDate?: string
}

export interface TodoistTaskIdParams extends TodoistAuthParams {
  taskId: string
}

export interface TodoistListTasksParams extends TodoistAuthParams, TodoistPageParams {
  projectId?: string
  sectionId?: string
  parentId?: string
  label?: string
  ids?: string
}

export interface TodoistFilterTasksParams extends TodoistAuthParams, TodoistPageParams {
  query: string
  lang?: string
  projectId?: string
  sectionId?: string
  parentId?: string
}

export interface TodoistCreateTaskParams extends TodoistAuthParams, TodoistTaskFields {
  content: string
  projectId?: string
  sectionId?: string
  parentId?: string
  order?: number
}

export interface TodoistUpdateTaskParams extends TodoistTaskIdParams, TodoistTaskFields {}

export interface TodoistQuickAddTaskParams extends TodoistAuthParams {
  text: string
  note?: string
  reminder?: string
  autoReminder?: boolean
}

export interface TodoistMoveTaskParams extends TodoistTaskIdParams {
  projectId?: string
  sectionId?: string
  parentId?: string
}

export interface TodoistListCompletedTasksParams extends TodoistAuthParams, TodoistPageParams {
  since: string
  until: string
  by?: string
  workspaceId?: string
  projectId?: string
  sectionId?: string
  parentId?: string
  filterQuery?: string
  filterLang?: string
}

export interface TodoistProjectIdParams extends TodoistAuthParams {
  projectId: string
}

export interface TodoistListProjectsParams extends TodoistAuthParams, TodoistPageParams {
  folderId?: string
  workspaceId?: string
}

export interface TodoistPageOnlyParams extends TodoistAuthParams, TodoistPageParams {}

export interface TodoistSearchParams extends TodoistAuthParams, TodoistPageParams {
  query: string
}

export interface TodoistCreateProjectParams extends TodoistAuthParams {
  name: string
  description?: string
  parentId?: string
  color?: string
  icon?: string
  isFavorite?: boolean
  viewStyle?: string
  workspaceId?: string
}

export interface TodoistUpdateProjectParams extends TodoistProjectIdParams {
  name?: string
  description?: string
  color?: string
  icon?: string
  isFavorite?: boolean
  viewStyle?: string
  folderId?: string
}

export interface TodoistListCollaboratorsParams extends TodoistProjectIdParams, TodoistPageParams {}

export interface TodoistListSectionsParams extends TodoistAuthParams, TodoistPageParams {
  projectId?: string
  workspaceId?: string
}

export interface TodoistSearchSectionsParams extends TodoistSearchParams {
  projectId?: string
  workspaceId?: string
}

export interface TodoistSectionIdParams extends TodoistAuthParams {
  sectionId: string
}

export interface TodoistCreateSectionParams extends TodoistAuthParams {
  name: string
  projectId: string
  description?: string
}

export interface TodoistUpdateSectionParams extends TodoistSectionIdParams {
  name?: string
  description?: string
}

export interface TodoistLabelIdParams extends TodoistAuthParams {
  labelId: string
}

export interface TodoistCreateLabelParams extends TodoistAuthParams {
  name: string
  color?: string
  isFavorite?: boolean
}

export interface TodoistUpdateLabelParams extends TodoistLabelIdParams {
  name?: string
  color?: string
  isFavorite?: boolean
}

export interface TodoistListCommentsParams extends TodoistAuthParams, TodoistPageParams {
  taskId?: string
  projectId?: string
}

export interface TodoistCommentIdParams extends TodoistAuthParams {
  commentId: string
}

export interface TodoistCreateCommentParams extends TodoistAuthParams {
  content: string
  taskId?: string
  projectId?: string
  uidsToNotify?: string[] | string
}

export interface TodoistUpdateCommentParams extends TodoistCommentIdParams {
  content: string
}

export interface TodoistTaskResponse extends ToolResponse {
  output: { task: TodoistTask }
}

export interface TodoistTaskListResponse extends ToolResponse {
  output: { tasks: TodoistTask[]; nextCursor: string | null }
}

export interface TodoistProjectResponse extends ToolResponse {
  output: { project: TodoistProject }
}

export interface TodoistProjectListResponse extends ToolResponse {
  output: { projects: TodoistProject[]; nextCursor: string | null }
}

export interface TodoistCollaboratorListResponse extends ToolResponse {
  output: { collaborators: TodoistCollaborator[]; nextCursor: string | null }
}

export interface TodoistSectionResponse extends ToolResponse {
  output: { section: TodoistSection }
}

export interface TodoistSectionListResponse extends ToolResponse {
  output: { sections: TodoistSection[]; nextCursor: string | null }
}

export interface TodoistLabelResponse extends ToolResponse {
  output: { label: TodoistLabel }
}

export interface TodoistLabelListResponse extends ToolResponse {
  output: { labels: TodoistLabel[]; nextCursor: string | null }
}

export interface TodoistCommentResponse extends ToolResponse {
  output: { comment: TodoistComment }
}

export interface TodoistUpdateCommentResponse extends ToolResponse {
  output: { comment: TodoistComment | null }
}

export interface TodoistCommentListResponse extends ToolResponse {
  output: { comments: TodoistComment[]; nextCursor: string | null }
}

/** The result of an action Todoist answers with an empty 204. */
export interface TodoistIdResponse extends ToolResponse {
  output: { id: string }
}
