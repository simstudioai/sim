import type {
  LinearBatchCreateIssuesParams,
  LinearBatchIssue,
  LinearCreateIssueParams,
  LinearIssueRecord,
  LinearIssueUpdateFields,
} from '@/tools/linear/types'

/** Selection for issues returned in full by the tools that use {@link presentIssue}. */
export const ISSUE_FIELDS = `
  id
  identifier
  title
  description
  priority
  priorityLabel
  estimate
  url
  branchName
  dueDate
  createdAt
  updatedAt
  startedAt
  completedAt
  canceledAt
  archivedAt
  state { id name type }
  assignee { id name email }
  creator { id name email }
  team { id name }
  project { id name }
  cycle { id number name }
`

export interface LinearIssueNode
  extends Omit<
    LinearIssueRecord,
    | 'teamId'
    | 'teamName'
    | 'projectId'
    | 'projectName'
    | 'cycleId'
    | 'cycleNumber'
    | 'cycleName'
    | 'labels'
  > {
  team?: { id: string; name: string } | null
  project?: { id: string; name: string } | null
  cycle?: { id: string; number: number; name: string | null } | null
  labels?: { nodes: LinearIssueRecord['labels'] } | null
}

/** Flattens an issue selected with {@link ISSUE_FIELDS} and `labels { nodes { … } }`. */
export function presentIssue(issue: LinearIssueNode): LinearIssueRecord {
  const { team, project, cycle, labels, ...fields } = issue
  return {
    ...fields,
    teamId: team?.id ?? null,
    teamName: team?.name ?? null,
    projectId: project?.id ?? null,
    projectName: project?.name ?? null,
    cycleId: cycle?.id ?? null,
    cycleNumber: cycle?.number ?? null,
    cycleName: cycle?.name ?? null,
    labels: labels?.nodes ?? [],
  }
}

const CREATE_TEXT_FIELDS = [
  'projectId',
  'description',
  'stateId',
  'assigneeId',
  'cycleId',
  'parentId',
  'dueDate',
  'projectMilestoneId',
  'delegateId',
  'templateId',
] as const
const CREATE_LIST_FIELDS = ['labelIds', 'subscriberIds', 'releaseIds'] as const

const UPDATE_TEXT_FIELDS = [
  'title',
  'description',
  'stateId',
  'assigneeId',
  'projectId',
  'cycleId',
  'parentId',
  'dueDate',
  'projectMilestoneId',
  'delegateId',
  'snoozedUntilAt',
] as const
const UPDATE_LIST_FIELDS = [
  'labelIds',
  'addedLabelIds',
  'removedLabelIds',
  'addedReleaseIds',
  'removedReleaseIds',
] as const

/** Copies each set text, number, and list field; a list that is not an array is ignored. */
function copySetFields<T extends object>(
  params: T,
  textFields: readonly (keyof T & string)[],
  listFields: readonly (keyof T & string)[]
): Record<string, unknown> {
  const input: Record<string, unknown> = {}
  for (const field of textFields) {
    const value = params[field]
    if (value != null && value !== '') input[field] = value
  }
  for (const field of listFields) {
    if (Array.isArray(params[field])) input[field] = params[field]
  }
  return input
}

/** The `IssueCreateInput` a call sends: its title and team, and each optional field it sets. */
export function issueCreateInput(params: LinearCreateIssueParams): Record<string, unknown> {
  if (!params.title?.trim()) {
    throw new Error('Title is required to create a Linear issue')
  }
  const input: Record<string, unknown> = {
    teamId: params.teamId,
    title: params.title,
    ...copySetFields(params, CREATE_TEXT_FIELDS, CREATE_LIST_FIELDS),
  }
  if (params.priority != null) input.priority = Number(params.priority)
  if (params.estimate != null) input.estimate = Number(params.estimate)
  return input
}

/** The `IssueUpdateInput` a call sends: only the fields it sets. */
export function issueUpdateInput(params: LinearIssueUpdateFields): Record<string, unknown> {
  const input = copySetFields(params, UPDATE_TEXT_FIELDS, UPDATE_LIST_FIELDS)
  if (params.priority != null) input.priority = Number(params.priority)
  if (params.estimate != null) input.estimate = Number(params.estimate)
  if (params.moveToTeamId?.trim()) input.teamId = params.moveToTeamId.trim()
  return input
}

const MAX_BATCH_ISSUES = 50

/** The `IssueCreateInput` list for a batch, with the call's team where an issue names none. */
export function batchIssueInputs(
  params: LinearBatchCreateIssuesParams
): Array<Record<string, unknown>> {
  let issues: unknown = params.issues
  if (typeof issues === 'string') {
    try {
      issues = JSON.parse(issues)
    } catch {
      throw new Error('Issues must be a JSON array')
    }
  }
  if (!Array.isArray(issues) || issues.length < 1 || issues.length > MAX_BATCH_ISSUES) {
    throw new Error(`Provide between 1 and ${MAX_BATCH_ISSUES} issues as an array`)
  }
  return (issues as Array<LinearBatchIssue | null>).map((issue, index) => {
    if (!issue || typeof issue !== 'object' || typeof issue.title !== 'string') {
      throw new Error(`Issue ${index + 1} needs a title`)
    }
    const teamId = issue.teamId?.trim() || params.teamId?.trim()
    if (!teamId) throw new Error(`Issue ${index + 1} needs a team ID`)
    return issueCreateInput({ ...issue, teamId })
  })
}
