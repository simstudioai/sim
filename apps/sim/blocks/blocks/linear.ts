import { filterUndefined } from '@sim/utils/object'
import { DevinIcon, LinearIcon } from '@/components/icons'
import { getScopesForService } from '@/lib/oauth/utils'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  isToolCall,
  mapperOperation,
  noChangeOptionsUnless,
  normalizeFileInput,
  parseOptionalBooleanInput,
  toolCallArg,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/**
 * Canonical basic/advanced pairs shared by the card summaries below. Naming
 * every member is what keeps a sentence working for an advanced-mode user, who
 * has only the manual field filled.
 */
const TEAM_FIELD = ['teamId', 'manualTeamId'] as const
const PROJECT_FIELD = ['projectId', 'manualProjectId'] as const

/** True for the operations that change existing issues, where an unset priority means no change. */
function isIssueUpdate(operation: unknown): boolean {
  return operation === 'linear_update_issue' || operation === 'linear_batch_update_issues'
}

/** True for a value a block field holds when nobody filled it. */
function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim())
}

/** A trimmed string from a block string or a model number; blank is `undefined`. */
function trimmedText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/** A number from a block string or a model number; blank is `undefined`, so `0` survives. */
function optionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim()) return Number(value)
  return undefined
}

/** Trimmed ids from a model array, a JSON array string, or a comma-separated block string. */
function idList(value: unknown): string[] | undefined {
  let items: unknown[]
  if (Array.isArray(value)) {
    items = value
  } else if (typeof value === 'string' && value.trim()) {
    const text = value.trim()
    items = text.split(',')
    if (text.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) items = parsed
      } catch {}
    }
  } else {
    return undefined
  }
  const ids = items.map(trimmedText).filter((id): id is string => id !== undefined)
  return ids.length > 0 ? ids : undefined
}

/** {@link idList}, keeping an explicit `[]`, which clears the list it replaces. */
function replacementIds(value: unknown): string[] | undefined {
  const isEmptyList = Array.isArray(value)
    ? value.length === 0
    : typeof value === 'string' && /^\s*\[\s*\]\s*$/.test(value)
  return isEmptyList ? [] : idList(value)
}

export const LinearBlock: BlockConfig = {
  type: 'linear',
  name: 'Linear (Legacy)',
  description: 'Interact with Linear issues, projects, and more',
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'linear_v2' },
  authMode: AuthMode.OAuth,
  triggerAllowed: true,
  longDescription:
    'Manage issues, comments, projects, initiatives, documents, releases, labels, workflow states, cycles, attachments, and more. Trigger workflows based on Linear webhook events.',
  docsLink: 'https://docs.sim.ai/integrations/linear',
  category: 'tools',
  integrationType: IntegrationType.Productivity,
  icon: LinearIcon,
  bgColor: '#5E6AD2',
  canvasPresentation: {
    defaultTitle: 'Linear',
    sentences: {
      byOperation: {
        linear_read_issues: [
          'Read issues',
          { text: 'from', field: TEAM_FIELD },
          { text: ', in project', field: PROJECT_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_issue: [{ text: 'Fetch issue', field: 'issueId', core: true }],
        linear_create_issue: [
          { text: 'Create issue', field: 'title', core: true },
          { text: 'in', field: TEAM_FIELD },
          { text: ', under project', field: PROJECT_FIELD },
        ],
        linear_update_issue: [
          { text: 'Update issue', field: 'issueId', core: true },
          { text: ', setting title to', field: 'title' },
        ],
        linear_archive_issue: [{ text: 'Archive issue', field: 'issueId', core: true }],
        linear_unarchive_issue: [{ text: 'Restore archived issue', field: 'issueId', core: true }],
        linear_delete_issue: [{ text: 'Delete issue', field: 'issueId', core: true }],
        linear_search_issues: [
          { text: 'Search issues for', field: 'query', core: true },
          { text: ', in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_add_label_to_issue: [
          { text: 'Add label', field: 'labelId', core: true },
          { text: 'to issue', field: 'issueId', core: true },
        ],
        linear_remove_label_from_issue: [
          { text: 'Remove label', field: 'labelId', core: true },
          { text: 'from issue', field: 'issueId', core: true },
        ],
        linear_create_comment: [
          { text: 'Add comment', field: 'body', core: true },
          { text: 'to issue', field: 'issueId' },
        ],
        linear_update_comment: [
          { text: 'Edit comment', field: 'commentId', core: true },
          { text: ', setting text to', field: 'body' },
        ],
        linear_delete_comment: [{ text: 'Delete comment', field: 'commentId', core: true }],
        linear_list_comments: [
          { text: 'List comments on issue', field: 'issueId', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_projects: [
          'List projects',
          { text: 'in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_project: [{ text: 'Fetch project', field: PROJECT_FIELD, core: true }],
        linear_create_project: [
          { text: 'Create project', field: 'name', core: true },
          { text: 'in', field: TEAM_FIELD },
          { text: ', due', field: 'targetDate' },
        ],
        linear_update_project: [
          { text: 'Update project', field: PROJECT_FIELD, core: true },
          { text: ', renaming it to', field: 'name' },
          { text: ', due', field: 'targetDate' },
        ],
        linear_archive_project: [{ text: 'Archive project', field: PROJECT_FIELD, core: true }],
        linear_list_users: [
          'List workspace users',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_teams: [
          'List workspace teams',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_viewer: ['Fetch the authenticated user'],
        linear_list_labels: [
          'List labels',
          { text: 'in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_create_label: [
          { text: 'Create label', field: 'name', core: true },
          { text: ', colored', field: 'color' },
        ],
        linear_update_label: [
          { text: 'Update label', field: 'labelId', core: true },
          { text: ', renaming it to', field: 'name' },
          { text: ', colored', field: 'color' },
        ],
        linear_archive_label: [{ text: 'Archive label', field: 'labelId', core: true }],
        linear_list_workflow_states: [
          { text: 'List workflow states in', field: TEAM_FIELD, core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_create_workflow_state: [
          { text: 'Create workflow state', field: 'name', core: true },
          { text: 'in', field: TEAM_FIELD },
          { text: ', of type', field: 'workflowType' },
        ],
        linear_update_workflow_state: [
          { text: 'Update workflow state', field: 'stateId', core: true },
          { text: ', renaming it to', field: 'name' },
          { text: ', colored', field: 'color' },
        ],
        linear_list_cycles: [
          'List cycles',
          { text: 'in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_cycle: [{ text: 'Fetch cycle', field: 'cycleId', core: true }],
        linear_create_cycle: [
          'Create cycle',
          { field: 'name' },
          { text: 'in', field: TEAM_FIELD, core: true },
          { text: ', starting', field: 'startDate' },
          { text: ', ending', field: 'endDate' },
        ],
        linear_get_active_cycle: [
          { text: 'Fetch the active cycle for', field: TEAM_FIELD, core: true },
        ],
        linear_create_attachment: [
          { text: 'Attach', field: 'attachmentTitle', core: true },
          { text: 'to issue', field: 'issueId' },
        ],
        linear_list_attachments: [
          { text: 'List attachments on issue', field: 'issueId', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_update_attachment: [
          { text: 'Update attachment', field: 'attachmentId', core: true },
          { text: ', setting title to', field: 'attachmentTitle' },
        ],
        linear_delete_attachment: [
          { text: 'Delete attachment', field: 'attachmentId', core: true },
        ],
        linear_create_issue_relation: [
          { text: 'Link issue', field: 'issueId', core: true },
          { text: 'to', field: 'relatedIssueId', core: true },
          { text: ', as', field: 'relationType' },
        ],
        linear_list_issue_relations: [
          { text: 'List relations for issue', field: 'issueId', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_delete_issue_relation: [
          { text: 'Delete issue relation', field: 'relationId', core: true },
        ],
        linear_create_favorite: [
          { text: 'Bookmark', field: 'favoriteType', core: true },
          { text: 'with id', field: 'favoriteTargetId', core: true },
        ],
        linear_list_favorites: [
          'List bookmarked items',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_create_project_update: [
          { text: 'Post an update on project', field: PROJECT_FIELD, core: true },
          { text: ', marked', field: 'health' },
          { text: ', saying', field: 'body' },
        ],
        linear_list_project_updates: [
          { text: 'List updates for project', field: PROJECT_FIELD, core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_notifications: [
          'List notifications',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_update_notification: [
          { text: 'Update notification', field: 'notificationId', core: true },
          { text: ', setting read status to', field: 'markAsRead' },
        ],
        linear_create_customer: [
          { text: 'Create customer', field: 'customerName', core: true },
          { text: ', with domains', field: 'customerDomains' },
        ],
        linear_list_customers: [
          'List customers',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_create_customer_request: [
          { text: 'Create request for customer', field: 'customerId', core: true },
          { text: ', saying', field: 'requestBody' },
          { text: ', linked to issue', field: 'linkedIssueId' },
        ],
        linear_update_customer_request: [
          { text: 'Update customer request', field: 'customerNeedId', core: true },
          { text: ', saying', field: 'requestBody' },
          { text: ', linked to issue', field: 'linkedIssueId' },
        ],
        linear_list_customer_requests: [
          'List customer requests',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_customer: [{ text: 'Fetch customer', field: 'customerIdTarget', core: true }],
        linear_update_customer: [
          { text: 'Update customer', field: 'customerIdTarget', core: true },
          { text: ', renaming it to', field: 'customerName' },
          { text: ', with domains', field: 'customerDomains' },
        ],
        linear_delete_customer: [
          { text: 'Delete customer', field: 'customerIdTarget', core: true },
        ],
        linear_merge_customers: [
          { text: 'Merge customer', field: 'sourceCustomerId', core: true },
          { text: 'into', field: 'targetCustomerId' },
        ],
        linear_create_customer_status: [
          { text: 'Create customer status', field: 'statusName', core: true },
          { text: ', colored', field: 'statusColor' },
        ],
        linear_update_customer_status: [
          { text: 'Update customer status', field: 'statusId', core: true },
        ],
        linear_delete_customer_status: [
          { text: 'Delete customer status', field: 'statusId', core: true },
        ],
        linear_list_customer_statuses: [
          'List customer statuses',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_create_customer_tier: [
          { text: 'Create customer tier', field: 'tierName', core: true },
          { text: ', colored', field: 'statusColor' },
        ],
        linear_update_customer_tier: [
          { text: 'Update customer tier', field: 'tierId', core: true },
        ],
        linear_delete_customer_tier: [
          { text: 'Delete customer tier', field: 'tierId', core: true },
        ],
        linear_list_customer_tiers: [
          'List customer tiers',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_delete_project: [{ text: 'Delete project', field: PROJECT_FIELD, core: true }],
        linear_create_project_label: [
          { text: 'Create project label', field: 'projectLabelName', core: true },
          { text: ', colored', field: 'statusColor' },
          { text: ', nested under', field: 'projectLabelParentId' },
        ],
        linear_update_project_label: [
          { text: 'Update project label', field: 'projectLabelId', core: true },
          { text: ', renaming it to', field: 'projectLabelName' },
        ],
        linear_delete_project_label: [
          { text: 'Delete project label', field: 'projectLabelId', core: true },
        ],
        linear_list_project_labels: [
          'List project labels',
          { text: 'on project', field: PROJECT_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_add_label_to_project: [
          { text: 'Add label', field: 'projectLabelId', core: true },
          { text: 'to project', field: 'projectIdForMilestone', core: true },
        ],
        linear_remove_label_from_project: [
          { text: 'Remove label', field: 'projectLabelId', core: true },
          { text: 'from project', field: 'projectIdForMilestone', core: true },
        ],
        linear_create_project_milestone: [
          { text: 'Create milestone', field: 'milestoneName', core: true },
          { text: 'on project', field: 'projectIdForMilestone' },
          { text: ', due', field: 'milestoneTargetDate' },
        ],
        linear_update_project_milestone: [
          { text: 'Update milestone', field: 'milestoneId', core: true },
          { text: ', due', field: 'milestoneTargetDate' },
        ],
        linear_delete_project_milestone: [
          { text: 'Delete milestone', field: 'milestoneId', core: true },
        ],
        linear_list_project_milestones: [
          {
            text: 'List milestones for project',
            field: 'projectIdForMilestone',
            core: true,
          },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_create_project_status: [
          { text: 'Create project status', field: 'projectStatusName', core: true },
          { text: ', of type', field: 'projectStatusType' },
          { text: ', at position', field: 'projectStatusPosition' },
        ],
        linear_update_project_status: [
          { text: 'Update project status', field: 'projectStatusId', core: true },
        ],
        linear_delete_project_status: [
          { text: 'Archive project status', field: 'projectStatusId', core: true },
        ],
        linear_list_project_statuses: [
          'List project statuses',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_documents: [
          'List documents',
          { text: 'in', field: TEAM_FIELD },
          { text: ', in project', field: PROJECT_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_document: [{ text: 'Fetch document', field: 'documentId', core: true }],
        linear_create_document: [
          { text: 'Create document', field: 'documentTitle', core: true },
          { text: 'in project', field: PROJECT_FIELD },
        ],
        linear_update_document: [
          { text: 'Update document', field: 'documentId', core: true },
          { text: ', setting title to', field: 'documentTitle' },
        ],
        linear_delete_document: [{ text: 'Delete document', field: 'documentId', core: true }],
        linear_search_documents: [
          { text: 'Search documents for', field: 'query', core: true },
          { text: ', in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_initiatives: [
          'List initiatives',
          { text: 'with status', field: 'initiativeStatus' },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_initiative: [{ text: 'Fetch initiative', field: 'initiativeId', core: true }],
        linear_create_initiative: [
          { text: 'Create initiative', field: 'initiativeName', core: true },
          { text: ', due', field: 'initiativeTargetDate' },
        ],
        linear_update_initiative: [
          { text: 'Update initiative', field: 'initiativeId', core: true },
          { text: ', renaming it to', field: 'initiativeName' },
        ],
        linear_archive_initiative: [
          { text: 'Archive initiative', field: 'initiativeId', core: true },
        ],
        linear_list_project_initiatives: [
          { text: 'List initiatives of project', field: PROJECT_FIELD, core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_add_project_to_initiative: [
          { text: 'Add project', field: PROJECT_FIELD, core: true },
          { text: 'to initiative', field: 'initiativeId', core: true },
        ],
        linear_remove_project_from_initiative: [
          { text: 'Remove initiative link', field: 'initiativeLinkId', core: true },
        ],
        linear_create_initiative_update: [
          { text: 'Post an update on initiative', field: 'initiativeId', core: true },
          { text: ', marked', field: 'health' },
          { text: ', saying', field: 'body' },
        ],
        linear_list_initiative_updates: [
          { text: 'List updates for initiative', field: 'initiativeId', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_batch_create_issues: ['Create issues in bulk', { text: 'in', field: TEAM_FIELD }],
        linear_batch_update_issues: [{ text: 'Update issues', field: 'batchIssueIds', core: true }],
        linear_find_issue_by_branch: [
          { text: 'Find the issue for branch', field: 'branchName', core: true },
        ],
        linear_subscribe_to_issue: [
          { text: 'Subscribe to issue', field: 'issueId', core: true },
          { text: 'as user', field: 'subscriberId' },
        ],
        linear_unsubscribe_from_issue: [
          { text: 'Unsubscribe from issue', field: 'issueId', core: true },
          { text: 'as user', field: 'subscriberId' },
        ],
        linear_list_issue_history: [
          { text: 'List history of issue', field: 'issueId', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_resolve_comment: [
          { text: 'Resolve comment thread', field: 'commentId', core: true },
        ],
        linear_unresolve_comment: [
          { text: 'Reopen comment thread', field: 'commentId', core: true },
        ],
        linear_create_reaction: [
          { text: 'React with', field: 'emoji', core: true },
          { text: 'to', field: 'reactionTargetId', core: true },
        ],
        linear_delete_reaction: [{ text: 'Remove reaction', field: 'reactionId', core: true }],
        linear_find_attachments_by_url: [
          { text: 'Find issues linked to', field: 'linkUrl', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_link_url: [
          { text: 'Link', field: 'linkUrl', core: true },
          { text: 'to issue', field: 'issueId', core: true },
        ],
        linear_link_slack_message: [
          { text: 'Link Slack message', field: 'linkUrl', core: true },
          { text: 'to issue', field: 'issueId', core: true },
        ],
        linear_update_cycle: [
          { text: 'Update cycle', field: 'cycleId', core: true },
          { text: ', renaming it to', field: 'cycleName' },
        ],
        linear_search_projects: [
          { text: 'Search projects for', field: 'query', core: true },
          { text: ', in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_unarchive_project: [
          { text: 'Restore archived project', field: PROJECT_FIELD, core: true },
        ],
        linear_update_project_update: [
          { text: 'Edit project update', field: 'projectUpdateId', core: true },
          { text: ', saying', field: 'body' },
        ],
        linear_get_user: [{ text: 'Fetch user', field: 'userId', core: true }],
        linear_get_team: [{ text: 'Fetch team', field: TEAM_FIELD, core: true }],
        linear_list_team_members: [
          { text: 'List members of', field: TEAM_FIELD, core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_workspace: ['Fetch the workspace'],
        linear_delete_customer_request: [
          { text: 'Delete customer request', field: 'customerNeedId', core: true },
        ],
        linear_upsert_customer: [
          'Create or update customer',
          { field: 'customerName' },
          { text: ', matching external ID', field: 'customerExternalId' },
        ],
        linear_delete_favorite: [{ text: 'Remove favorite', field: 'favoriteId', core: true }],
        linear_restore_label: [{ text: 'Restore label', field: 'labelId', core: true }],
        linear_list_custom_views: [
          'List custom views',
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_custom_view_issues: [
          { text: 'List issues in view', field: 'customViewId', core: true },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_templates: [
          'List templates',
          { text: 'in', field: TEAM_FIELD },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_list_releases: [
          'List releases',
          { text: 'in pipeline', field: 'pipelineId' },
          { text: ', up to', field: 'first', after: 'results' },
        ],
        linear_get_release: [{ text: 'Fetch release', field: 'releaseId', core: true }],
        linear_create_release: [
          { text: 'Create release', field: 'releaseName', core: true },
          { text: 'in pipeline', field: 'pipelineId' },
        ],
        linear_update_release: [
          { text: 'Update release', field: 'releaseId', core: true },
          { text: ', renaming it to', field: 'releaseName' },
        ],
        linear_list_release_pipelines: [
          'List release pipelines',
          { text: ', up to', field: 'first', after: 'results' },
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
        { label: 'Read Issues', id: 'linear_read_issues' },
        { label: 'Get Issue', id: 'linear_get_issue' },
        { label: 'Create Issue', id: 'linear_create_issue' },
        { label: 'Update Issue', id: 'linear_update_issue' },
        { label: 'Archive Issue', id: 'linear_archive_issue' },
        { label: 'Unarchive Issue', id: 'linear_unarchive_issue' },
        { label: 'Delete Issue', id: 'linear_delete_issue' },
        { label: 'Search Issues', id: 'linear_search_issues' },
        { label: 'Add Label to Issue', id: 'linear_add_label_to_issue' },
        { label: 'Remove Label from Issue', id: 'linear_remove_label_from_issue' },
        { label: 'Create Comment', id: 'linear_create_comment' },
        { label: 'Update Comment', id: 'linear_update_comment' },
        { label: 'Delete Comment', id: 'linear_delete_comment' },
        { label: 'List Comments', id: 'linear_list_comments' },
        { label: 'List Projects', id: 'linear_list_projects' },
        { label: 'Get Project', id: 'linear_get_project' },
        { label: 'Create Project', id: 'linear_create_project' },
        { label: 'Update Project', id: 'linear_update_project' },
        { label: 'Archive Project', id: 'linear_archive_project' },
        { label: 'List Users', id: 'linear_list_users' },
        { label: 'List Teams', id: 'linear_list_teams' },
        { label: 'Get Viewer', id: 'linear_get_viewer' },
        { label: 'List Labels', id: 'linear_list_labels' },
        { label: 'Create Label', id: 'linear_create_label' },
        { label: 'Update Label', id: 'linear_update_label' },
        { label: 'Archive Label', id: 'linear_archive_label' },
        { label: 'List Workflow States', id: 'linear_list_workflow_states' },
        { label: 'Create Workflow State', id: 'linear_create_workflow_state' },
        { label: 'Update Workflow State', id: 'linear_update_workflow_state' },
        { label: 'List Cycles', id: 'linear_list_cycles' },
        { label: 'Get Cycle', id: 'linear_get_cycle' },
        { label: 'Create Cycle', id: 'linear_create_cycle', hidden: true },
        { label: 'Get Active Cycle', id: 'linear_get_active_cycle' },
        { label: 'Create Attachment', id: 'linear_create_attachment' },
        { label: 'List Attachments', id: 'linear_list_attachments' },
        { label: 'Update Attachment', id: 'linear_update_attachment' },
        { label: 'Delete Attachment', id: 'linear_delete_attachment' },
        { label: 'Create Issue Relation', id: 'linear_create_issue_relation' },
        { label: 'List Issue Relations', id: 'linear_list_issue_relations' },
        { label: 'Delete Issue Relation', id: 'linear_delete_issue_relation' },
        { label: 'Create Favorite', id: 'linear_create_favorite' },
        { label: 'List Favorites', id: 'linear_list_favorites' },
        { label: 'Create Project Update', id: 'linear_create_project_update' },
        { label: 'List Project Updates', id: 'linear_list_project_updates' },
        { label: 'List Notifications', id: 'linear_list_notifications' },
        { label: 'Update Notification', id: 'linear_update_notification' },
        { label: 'Create Customer', id: 'linear_create_customer' },
        { label: 'List Customers', id: 'linear_list_customers' },
        { label: 'Create Customer Request', id: 'linear_create_customer_request' },
        { label: 'Update Customer Request', id: 'linear_update_customer_request' },
        { label: 'List Customer Requests', id: 'linear_list_customer_requests' },
        { label: 'Get Customer', id: 'linear_get_customer' },
        { label: 'Update Customer', id: 'linear_update_customer' },
        { label: 'Delete Customer', id: 'linear_delete_customer' },
        { label: 'Merge Customers', id: 'linear_merge_customers' },
        { label: 'Create Customer Status', id: 'linear_create_customer_status' },
        { label: 'Update Customer Status', id: 'linear_update_customer_status' },
        { label: 'Delete Customer Status', id: 'linear_delete_customer_status' },
        { label: 'List Customer Statuses', id: 'linear_list_customer_statuses' },
        { label: 'Create Customer Tier', id: 'linear_create_customer_tier' },
        { label: 'Update Customer Tier', id: 'linear_update_customer_tier' },
        { label: 'Delete Customer Tier', id: 'linear_delete_customer_tier' },
        { label: 'List Customer Tiers', id: 'linear_list_customer_tiers' },
        { label: 'Delete Project', id: 'linear_delete_project' },
        { label: 'Create Project Label', id: 'linear_create_project_label' },
        { label: 'Update Project Label', id: 'linear_update_project_label' },
        { label: 'Delete Project Label', id: 'linear_delete_project_label' },
        { label: 'List Project Labels', id: 'linear_list_project_labels' },
        { label: 'Add Label to Project', id: 'linear_add_label_to_project' },
        { label: 'Remove Label from Project', id: 'linear_remove_label_from_project' },
        { label: 'Create Project Milestone', id: 'linear_create_project_milestone' },
        { label: 'Update Project Milestone', id: 'linear_update_project_milestone' },
        { label: 'Delete Project Milestone', id: 'linear_delete_project_milestone' },
        { label: 'List Project Milestones', id: 'linear_list_project_milestones' },
        { label: 'Create Project Status', id: 'linear_create_project_status' },
        { label: 'Update Project Status', id: 'linear_update_project_status' },
        { label: 'Archive Project Status', id: 'linear_delete_project_status' },
        { label: 'List Project Statuses', id: 'linear_list_project_statuses' },
        { label: 'List Documents', id: 'linear_list_documents' },
        { label: 'Get Document', id: 'linear_get_document' },
        { label: 'Create Document', id: 'linear_create_document' },
        { label: 'Update Document', id: 'linear_update_document' },
        { label: 'Delete Document', id: 'linear_delete_document' },
        { label: 'Search Documents', id: 'linear_search_documents' },
        { label: 'List Initiatives', id: 'linear_list_initiatives' },
        { label: 'Get Initiative', id: 'linear_get_initiative' },
        { label: 'Create Initiative', id: 'linear_create_initiative' },
        { label: 'Update Initiative', id: 'linear_update_initiative' },
        { label: 'Archive Initiative', id: 'linear_archive_initiative' },
        { label: 'List Project Initiatives', id: 'linear_list_project_initiatives' },
        { label: 'Add Project to Initiative', id: 'linear_add_project_to_initiative' },
        { label: 'Remove Project from Initiative', id: 'linear_remove_project_from_initiative' },
        { label: 'Create Initiative Update', id: 'linear_create_initiative_update' },
        { label: 'List Initiative Updates', id: 'linear_list_initiative_updates' },
        { label: 'Batch Create Issues', id: 'linear_batch_create_issues' },
        { label: 'Batch Update Issues', id: 'linear_batch_update_issues' },
        { label: 'Find Issue by Branch', id: 'linear_find_issue_by_branch' },
        { label: 'Subscribe to Issue', id: 'linear_subscribe_to_issue' },
        { label: 'Unsubscribe from Issue', id: 'linear_unsubscribe_from_issue' },
        { label: 'List Issue History', id: 'linear_list_issue_history' },
        { label: 'Resolve Comment', id: 'linear_resolve_comment' },
        { label: 'Unresolve Comment', id: 'linear_unresolve_comment' },
        { label: 'Create Reaction', id: 'linear_create_reaction' },
        { label: 'Delete Reaction', id: 'linear_delete_reaction' },
        { label: 'Find Attachments by URL', id: 'linear_find_attachments_by_url' },
        { label: 'Link URL', id: 'linear_link_url' },
        { label: 'Link Slack Message', id: 'linear_link_slack_message' },
        { label: 'Update Cycle', id: 'linear_update_cycle' },
        { label: 'Search Projects', id: 'linear_search_projects' },
        { label: 'Unarchive Project', id: 'linear_unarchive_project' },
        { label: 'Update Project Update', id: 'linear_update_project_update' },
        { label: 'Get User', id: 'linear_get_user' },
        { label: 'Get Team', id: 'linear_get_team' },
        { label: 'List Team Members', id: 'linear_list_team_members' },
        { label: 'Get Workspace', id: 'linear_get_workspace' },
        { label: 'Delete Customer Request', id: 'linear_delete_customer_request' },
        { label: 'Upsert Customer', id: 'linear_upsert_customer' },
        { label: 'Delete Favorite', id: 'linear_delete_favorite' },
        { label: 'Restore Label', id: 'linear_restore_label' },
        { label: 'List Custom Views', id: 'linear_list_custom_views' },
        { label: 'List Custom View Issues', id: 'linear_list_custom_view_issues' },
        { label: 'List Templates', id: 'linear_list_templates' },
        { label: 'List Releases', id: 'linear_list_releases' },
        { label: 'Get Release', id: 'linear_get_release' },
        { label: 'Create Release', id: 'linear_create_release' },
        { label: 'Update Release', id: 'linear_update_release' },
        { label: 'List Release Pipelines', id: 'linear_list_release_pipelines' },
      ],
      value: () => 'linear_read_issues',
    },
    {
      id: 'credential',
      title: 'Linear Account',
      type: 'oauth-input',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      serviceId: 'linear',
      requiredScopes: getScopesForService('linear'),
      placeholder: 'Select Linear account',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Linear Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'teamId',
      title: 'Team',
      type: 'project-selector',
      canonicalParamId: 'teamId',
      serviceId: 'linear',
      selectorKey: 'linear.teams',
      placeholder: 'Select a team',
      dependsOn: ['credential'],
      mode: 'basic',
      required: {
        field: 'operation',
        value: [
          'linear_create_issue',
          'linear_create_project',
          'linear_list_workflow_states',
          'linear_create_workflow_state',
          'linear_create_cycle',
          'linear_get_active_cycle',
          'linear_get_team',
          'linear_list_team_members',
        ],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_create_issue',
          'linear_search_issues',
          'linear_list_projects',
          'linear_create_project',
          'linear_list_labels',
          'linear_list_workflow_states',
          'linear_create_workflow_state',
          'linear_list_cycles',
          'linear_create_cycle',
          'linear_get_active_cycle',
          'linear_list_project_labels',
          'linear_list_documents',
          'linear_create_document',
          'linear_search_documents',
          'linear_search_projects',
          'linear_get_team',
          'linear_list_team_members',
          'linear_batch_create_issues',
          'linear_list_templates',
          'linear_get_project',
          'linear_update_project',
          'linear_archive_project',
          'linear_delete_project',
          'linear_create_project_update',
          'linear_list_project_updates',
          'linear_unarchive_project',
          'linear_list_project_initiatives',
          'linear_add_project_to_initiative',
        ],
      },
    },
    {
      id: 'manualTeamId',
      title: 'Team ID',
      type: 'short-input',
      canonicalParamId: 'teamId',
      placeholder: 'Enter Linear team ID',
      mode: 'advanced',
      dependsOn: ['credential'],
      required: {
        field: 'operation',
        value: [
          'linear_create_issue',
          'linear_create_project',
          'linear_list_workflow_states',
          'linear_create_workflow_state',
          'linear_create_cycle',
          'linear_get_active_cycle',
          'linear_get_team',
          'linear_list_team_members',
        ],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_create_issue',
          'linear_search_issues',
          'linear_list_projects',
          'linear_create_project',
          'linear_list_labels',
          'linear_list_workflow_states',
          'linear_create_workflow_state',
          'linear_list_cycles',
          'linear_create_cycle',
          'linear_get_active_cycle',
          'linear_list_project_labels',
          'linear_list_documents',
          'linear_create_document',
          'linear_search_documents',
          'linear_search_projects',
          'linear_get_team',
          'linear_list_team_members',
          'linear_batch_create_issues',
          'linear_list_templates',
          'linear_get_project',
          'linear_update_project',
          'linear_archive_project',
          'linear_delete_project',
          'linear_create_project_update',
          'linear_list_project_updates',
          'linear_unarchive_project',
          'linear_list_project_initiatives',
          'linear_add_project_to_initiative',
        ],
      },
    },
    {
      id: 'projectId',
      title: 'Project',
      type: 'project-selector',
      canonicalParamId: 'projectId',
      serviceId: 'linear',
      selectorKey: 'linear.projects',
      placeholder: 'Select a project',
      dependsOn: ['credential', 'teamId'],
      mode: 'basic',
      required: {
        field: 'operation',
        value: [
          'linear_get_project',
          'linear_update_project',
          'linear_archive_project',
          'linear_delete_project',
          'linear_create_project_update',
          'linear_list_project_updates',
          'linear_unarchive_project',
          'linear_list_project_initiatives',
          'linear_add_project_to_initiative',
        ],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_create_issue',
          'linear_get_project',
          'linear_update_project',
          'linear_archive_project',
          'linear_delete_project',
          'linear_create_project_update',
          'linear_list_project_updates',
          'linear_list_project_labels',
          'linear_list_documents',
          'linear_create_document',
          'linear_unarchive_project',
          'linear_list_project_initiatives',
          'linear_add_project_to_initiative',
        ],
      },
    },
    {
      id: 'manualProjectId',
      title: 'Project ID',
      type: 'short-input',
      canonicalParamId: 'projectId',
      placeholder: 'Enter Linear project ID',
      mode: 'advanced',
      dependsOn: ['credential', 'teamId'],
      required: {
        field: 'operation',
        value: [
          'linear_get_project',
          'linear_update_project',
          'linear_archive_project',
          'linear_delete_project',
          'linear_create_project_update',
          'linear_list_project_updates',
          'linear_unarchive_project',
          'linear_list_project_initiatives',
          'linear_add_project_to_initiative',
        ],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_create_issue',
          'linear_get_project',
          'linear_update_project',
          'linear_archive_project',
          'linear_delete_project',
          'linear_create_project_update',
          'linear_list_project_updates',
          'linear_list_project_labels',
          'linear_list_documents',
          'linear_create_document',
          'linear_unarchive_project',
          'linear_list_project_initiatives',
          'linear_add_project_to_initiative',
        ],
      },
    },
    {
      id: 'issueId',
      title: 'Issue ID',
      type: 'short-input',
      placeholder: 'Enter Linear issue ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'linear_get_issue',
          'linear_update_issue',
          'linear_archive_issue',
          'linear_unarchive_issue',
          'linear_delete_issue',
          'linear_add_label_to_issue',
          'linear_remove_label_from_issue',
          'linear_create_comment',
          'linear_list_comments',
          'linear_create_attachment',
          'linear_list_attachments',
          'linear_create_issue_relation',
          'linear_list_issue_relations',
          'linear_subscribe_to_issue',
          'linear_unsubscribe_from_issue',
          'linear_list_issue_history',
          'linear_link_url',
          'linear_link_slack_message',
        ],
      },
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter issue title',
      required: { field: 'operation', value: 'linear_create_issue' },
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a concise Linear issue title based on the user's description.
The title should:
- Be clear and descriptive
- Capture the essence of the issue
- Be suitable for project management tracking

Return ONLY the title text - no explanations.`,
        placeholder: 'Describe the issue (e.g., "login not working", "add export feature")...',
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter description',
      condition: {
        field: 'operation',
        value: [
          'linear_create_issue',
          'linear_update_issue',
          'linear_create_project',
          'linear_update_project',
        ],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a detailed description based on the user's description.
The description should:
- Provide context and details
- Include acceptance criteria or requirements when applicable
- Be professional and clear

Return ONLY the description text - no explanations.`,
        placeholder: 'Describe the details (e.g., "users report errors when logging in")...',
      },
    },
    {
      id: 'body',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Enter comment or update text',
      required: {
        field: 'operation',
        value: [
          'linear_create_comment',
          'linear_create_project_update',
          'linear_create_initiative_update',
        ],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_create_comment',
          'linear_update_comment',
          'linear_create_project_update',
          'linear_create_initiative_update',
          'linear_update_project_update',
        ],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comment or project update based on the user's description.
The comment should:
- Be professional and informative
- Provide relevant updates or information
- Be suitable for team collaboration

Return ONLY the comment text - no explanations.`,
        placeholder:
          'Describe what you want to communicate (e.g., "progress update", "request for review")...',
      },
    },
    {
      id: 'commentId',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'Enter comment ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'linear_update_comment',
          'linear_delete_comment',
          'linear_resolve_comment',
          'linear_unresolve_comment',
        ],
      },
    },
    {
      id: 'labelId',
      title: 'Label ID',
      type: 'short-input',
      placeholder: 'Enter label ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'linear_add_label_to_issue',
          'linear_remove_label_from_issue',
          'linear_update_label',
          'linear_archive_label',
          'linear_restore_label',
        ],
      },
    },
    {
      id: 'name',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Enter name',
      required: {
        field: 'operation',
        value: ['linear_create_label', 'linear_create_project', 'linear_create_workflow_state'],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_create_label',
          'linear_update_label',
          'linear_create_project',
          'linear_update_project',
          'linear_create_workflow_state',
          'linear_update_workflow_state',
          'linear_create_cycle',
        ],
      },
    },
    {
      id: 'color',
      title: 'Color (hex)',
      type: 'short-input',
      placeholder: '#5E6AD2',
      required: { field: 'operation', value: 'linear_create_workflow_state' },
      condition: {
        field: 'operation',
        value: [
          'linear_create_label',
          'linear_update_label',
          'linear_create_workflow_state',
          'linear_update_workflow_state',
        ],
      },
    },
    {
      id: 'stateId',
      title: 'State ID',
      type: 'short-input',
      placeholder: 'Enter workflow state ID',
      required: { field: 'operation', value: 'linear_update_workflow_state' },
      condition: {
        field: 'operation',
        value: [
          'linear_update_issue',
          'linear_update_workflow_state',
          'linear_batch_update_issues',
        ],
      },
    },
    {
      id: 'assigneeId',
      title: 'Assignee ID',
      type: 'short-input',
      placeholder: 'Enter user ID to assign',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'dropdown',
      options: (params) => [
        {
          label: isIssueUpdate(params?.values.operation) ? 'No change' : 'Default',
          id: '',
        },
        { label: 'No Priority', id: '0' },
        { label: 'Urgent', id: '1' },
        { label: 'High', id: '2' },
        { label: 'Medium', id: '3' },
        { label: 'Low', id: '4' },
      ],
      value: (params) =>
        isIssueUpdate(params?.operation) ? '' : params?.operation ? '0' : undefined,
      dependsOn: ['operation'],
      condition: {
        field: 'operation',
        value: [
          'linear_create_issue',
          'linear_update_issue',
          'linear_create_project',
          'linear_batch_update_issues',
        ],
      },
    },
    {
      id: 'estimate',
      title: 'Estimate',
      type: 'short-input',
      placeholder: 'Enter estimate points',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'query',
      title: 'Search Query',
      type: 'long-input',
      placeholder: 'Enter search query',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_search_issues', 'linear_search_documents', 'linear_search_projects'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a search query for Linear issues based on the user's description.
The query should:
- Be specific and targeted
- Use relevant keywords
- Be suitable for finding issues

Return ONLY the search query - no explanations.`,
        placeholder:
          'Describe what you want to search for (e.g., "open bugs", "my assigned tasks")...',
      },
    },
    {
      id: 'includeArchived',
      title: 'Include Archived',
      type: 'switch',
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_search_issues',
          'linear_list_projects',
          'linear_list_customers',
          'linear_list_customer_requests',
          'linear_list_documents',
          'linear_search_documents',
          'linear_list_initiatives',
          'linear_search_projects',
          'linear_list_releases',
        ],
      },
    },
    {
      id: 'labelIds',
      title: 'Label IDs',
      type: 'short-input',
      placeholder: 'Array of label IDs to filter by',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'linear_read_issues',
      },
    },
    {
      id: 'createdAfter',
      title: 'Created After',
      type: 'short-input',
      placeholder: 'Filter issues created after this date (ISO 8601 format)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'linear_read_issues',
      },
    },
    {
      id: 'updatedAfter',
      title: 'Updated After',
      type: 'short-input',
      placeholder: 'Filter issues updated after this date (ISO 8601 format)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'linear_read_issues',
      },
    },
    {
      id: 'orderBy',
      title: 'Order By',
      type: 'short-input',
      placeholder: 'Sort order: "createdAt" or "updatedAt" (default: "createdAt")',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: 'linear_read_issues',
      },
    },
    {
      id: 'cycleId',
      title: 'Cycle ID',
      type: 'short-input',
      placeholder: 'Enter cycle ID',
      required: true,
      condition: { field: 'operation', value: ['linear_get_cycle', 'linear_update_cycle'] },
    },
    {
      id: 'startDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      required: {
        field: 'operation',
        value: ['linear_create_cycle'],
      },
      condition: {
        field: 'operation',
        value: ['linear_create_cycle', 'linear_create_project'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.
Examples:
- "today" -> Today's date
- "next Monday" -> Calculate the next Monday
- "start of next month" -> First day of next month
- "in 2 weeks" -> Calculate 14 days from now

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start date (e.g., "next Monday", "start of next month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'endDate',
      title: 'End Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_cycle'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.
Examples:
- "in 2 weeks" -> Calculate 14 days from now
- "end of month" -> Last day of current month
- "next Friday" -> Calculate the next Friday
- "end of quarter" -> Last day of current quarter

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end date (e.g., "in 2 weeks", "end of month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'targetDate',
      title: 'Target Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: {
        field: 'operation',
        value: ['linear_create_project', 'linear_update_project'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.
Examples:
- "end of quarter" -> Last day of current quarter
- "in 3 months" -> Calculate 3 months from now
- "end of year" -> December 31 of current year
- "next month" -> First day of next month

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the target date (e.g., "end of quarter", "in 3 months")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'attachmentFileUpload',
      title: 'Attachment',
      type: 'file-upload',
      canonicalParamId: 'file',
      placeholder: 'Upload attachment',
      condition: {
        field: 'operation',
        value: ['linear_create_attachment'],
      },
      mode: 'basic',
      multiple: false,
    },
    {
      id: 'file',
      title: 'File Reference',
      type: 'short-input',
      canonicalParamId: 'file',
      placeholder: 'File reference from previous block',
      condition: {
        field: 'operation',
        value: ['linear_create_attachment'],
      },
      mode: 'advanced',
    },
    {
      id: 'url',
      title: 'URL',
      type: 'short-input',
      placeholder: 'Enter URL',
      required: false,
      condition: {
        field: 'operation',
        value: ['linear_create_attachment'],
      },
      mode: 'advanced',
    },
    {
      id: 'attachmentTitle',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter attachment title',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_attachment', 'linear_update_attachment'],
      },
    },
    {
      id: 'attachmentId',
      title: 'Attachment ID',
      type: 'short-input',
      placeholder: 'Enter attachment ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_attachment', 'linear_delete_attachment'],
      },
    },
    {
      id: 'relationType',
      title: 'Relation Type',
      type: 'dropdown',
      options: [
        { label: 'Blocks', id: 'blocks' },
        { label: 'Blocked by', id: 'blocked' },
        { label: 'Duplicate', id: 'duplicate' },
        { label: 'Related', id: 'related' },
      ],
      value: () => 'related',
      condition: {
        field: 'operation',
        value: ['linear_create_issue_relation'],
      },
    },
    {
      id: 'relatedIssueId',
      title: 'Related Issue ID',
      type: 'short-input',
      placeholder: 'Enter related issue ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_issue_relation'],
      },
    },
    {
      id: 'relationId',
      title: 'Relation ID',
      type: 'short-input',
      placeholder: 'Enter relation ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_delete_issue_relation'],
      },
    },
    {
      id: 'favoriteType',
      title: 'Favorite Type',
      type: 'dropdown',
      options: [
        { label: 'Issue', id: 'issue' },
        { label: 'Project', id: 'project' },
        { label: 'Cycle', id: 'cycle' },
        { label: 'Label', id: 'label' },
      ],
      value: () => 'issue',
      condition: {
        field: 'operation',
        value: ['linear_create_favorite'],
      },
    },
    {
      id: 'favoriteTargetId',
      title: 'Target ID',
      type: 'short-input',
      placeholder: 'Enter ID to favorite',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_favorite'],
      },
    },
    {
      id: 'first',
      title: 'Limit',
      type: 'short-input',
      placeholder: 'Number of items to return (default: 50)',
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_search_issues',
          'linear_list_comments',
          'linear_list_projects',
          'linear_list_users',
          'linear_list_teams',
          'linear_list_labels',
          'linear_list_workflow_states',
          'linear_list_cycles',
          'linear_list_attachments',
          'linear_list_issue_relations',
          'linear_list_favorites',
          'linear_list_project_updates',
          'linear_list_notifications',
          'linear_list_customer_statuses',
          'linear_list_customer_tiers',
          'linear_list_customers',
          'linear_list_customer_requests',
          'linear_list_project_labels',
          'linear_list_project_milestones',
          'linear_list_project_statuses',
          'linear_list_documents',
          'linear_search_documents',
          'linear_list_initiatives',
          'linear_list_project_initiatives',
          'linear_list_initiative_updates',
          'linear_list_issue_history',
          'linear_find_attachments_by_url',
          'linear_search_projects',
          'linear_list_team_members',
          'linear_list_custom_views',
          'linear_list_custom_view_issues',
          'linear_list_releases',
          'linear_list_release_pipelines',
          'linear_list_templates',
        ],
      },
    },
    {
      id: 'after',
      title: 'After Cursor',
      type: 'short-input',
      placeholder: 'Cursor for pagination',
      condition: {
        field: 'operation',
        value: [
          'linear_read_issues',
          'linear_search_issues',
          'linear_list_comments',
          'linear_list_projects',
          'linear_list_users',
          'linear_list_teams',
          'linear_list_labels',
          'linear_list_workflow_states',
          'linear_list_cycles',
          'linear_list_attachments',
          'linear_list_issue_relations',
          'linear_list_favorites',
          'linear_list_project_updates',
          'linear_list_notifications',
          'linear_list_customers',
          'linear_list_customer_requests',
          'linear_list_customer_statuses',
          'linear_list_customer_tiers',
          'linear_list_project_labels',
          'linear_list_project_milestones',
          'linear_list_project_statuses',
          'linear_list_documents',
          'linear_search_documents',
          'linear_list_initiatives',
          'linear_list_project_initiatives',
          'linear_list_initiative_updates',
          'linear_list_issue_history',
          'linear_find_attachments_by_url',
          'linear_search_projects',
          'linear_list_team_members',
          'linear_list_custom_views',
          'linear_list_custom_view_issues',
          'linear_list_releases',
          'linear_list_release_pipelines',
        ],
      },
    },
    {
      id: 'health',
      title: 'Project Health',
      type: 'dropdown',
      options: [
        { label: 'On Track', id: 'onTrack' },
        { label: 'At Risk', id: 'atRisk' },
        { label: 'Off Track', id: 'offTrack' },
      ],
      value: () => 'onTrack',
      condition: {
        field: 'operation',
        value: ['linear_create_project_update', 'linear_create_initiative_update'],
      },
    },
    {
      id: 'notificationId',
      title: 'Notification ID',
      type: 'short-input',
      placeholder: 'Enter notification ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_notification'],
      },
    },
    {
      id: 'markAsRead',
      title: 'Mark as Read',
      type: 'switch',
      condition: {
        field: 'operation',
        value: ['linear_update_notification'],
      },
    },
    {
      id: 'workflowType',
      title: 'Workflow Type',
      type: 'dropdown',
      options: [
        { label: 'Backlog', id: 'backlog' },
        { label: 'Unstarted', id: 'unstarted' },
        { label: 'Started', id: 'started' },
        { label: 'Completed', id: 'completed' },
        { label: 'Canceled', id: 'canceled' },
      ],
      value: () => 'started',
      condition: {
        field: 'operation',
        value: ['linear_create_workflow_state'],
      },
    },
    {
      id: 'leadId',
      title: 'Lead ID',
      type: 'short-input',
      placeholder: 'Enter user ID for project lead',
      condition: {
        field: 'operation',
        value: ['linear_create_project', 'linear_update_project'],
      },
    },
    {
      id: 'projectState',
      title: 'Project State',
      type: 'short-input',
      placeholder: 'Enter project state',
      condition: {
        field: 'operation',
        value: ['linear_update_project'],
      },
    },
    {
      id: 'customerName',
      title: 'Customer Name',
      type: 'short-input',
      placeholder: 'Enter customer name',
      required: { field: 'operation', value: 'linear_create_customer' },
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerDomains',
      title: 'Domains',
      type: 'long-input',
      placeholder: 'Enter domains (comma-separated)',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerExternalIds',
      title: 'External IDs',
      type: 'long-input',
      placeholder: 'Enter external IDs (comma-separated)',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer'],
      },
    },
    {
      id: 'customerLogoUrl',
      title: 'Logo URL',
      type: 'short-input',
      placeholder: 'Enter logo URL',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerOwnerId',
      title: 'Owner User ID',
      type: 'short-input',
      placeholder: 'Enter owner user ID',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerRevenue',
      title: 'Annual Revenue',
      type: 'short-input',
      placeholder: 'Enter annual revenue (number)',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerSize',
      title: 'Organization Size',
      type: 'short-input',
      placeholder: 'Enter organization size (number)',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerId',
      title: 'Customer ID',
      type: 'short-input',
      placeholder: 'Enter customer ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_customer_request', 'linear_update_customer_request'],
      },
    },
    {
      id: 'customerNeedId',
      title: 'Customer Request ID',
      type: 'short-input',
      placeholder: 'Enter customer request ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_customer_request', 'linear_delete_customer_request'],
      },
    },
    {
      id: 'requestBody',
      title: 'Request Description',
      type: 'long-input',
      placeholder: 'Enter customer request description',
      condition: {
        field: 'operation',
        value: ['linear_create_customer_request', 'linear_update_customer_request'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a customer request description based on the user's description.
The description should:
- Clearly explain the customer's need or request
- Include relevant context and details
- Be professional and suitable for product feedback

Return ONLY the description text - no explanations.`,
        placeholder:
          'Describe the customer request (e.g., "need bulk export feature", "integration with Slack")...',
      },
    },
    {
      id: 'customerRequestPriority',
      title: 'Urgency',
      type: 'dropdown',
      options: (params) => [
        {
          label:
            params?.values.operation === 'linear_update_customer_request' ? 'No change' : 'Default',
          id: '',
        },
        { label: 'Not Important (0)', id: '0' },
        { label: 'Important (1)', id: '1' },
      ],
      value: (params) =>
        params?.operation === 'linear_update_customer_request'
          ? ''
          : params?.operation
            ? '0'
            : undefined,
      dependsOn: ['operation'],
      condition: {
        field: 'operation',
        value: ['linear_create_customer_request', 'linear_update_customer_request'],
      },
    },
    {
      id: 'linkedIssueId',
      title: 'Link to Issue',
      type: 'short-input',
      placeholder: 'Enter issue ID to link',
      required: { field: 'operation', value: 'linear_create_customer_request' },
      condition: {
        field: 'operation',
        value: ['linear_create_customer_request', 'linear_update_customer_request'],
      },
    },
    {
      id: 'customerIdTarget',
      title: 'Customer ID',
      type: 'short-input',
      placeholder: 'Enter customer ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_get_customer', 'linear_update_customer', 'linear_delete_customer'],
      },
    },
    {
      id: 'sourceCustomerId',
      title: 'Source Customer ID (to merge from)',
      type: 'short-input',
      placeholder: 'Customer ID to merge and delete',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_merge_customers'],
      },
    },
    {
      id: 'targetCustomerId',
      title: 'Target Customer ID (to merge into)',
      type: 'short-input',
      placeholder: 'Customer ID to keep',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_merge_customers'],
      },
    },
    {
      id: 'statusName',
      title: 'Status Name',
      type: 'short-input',
      placeholder: 'Enter status name',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_customer_status'],
      },
    },
    {
      id: 'statusColor',
      title: 'Status Color',
      type: 'short-input',
      placeholder: 'Enter hex color (e.g., #FF0000)',
      required: {
        field: 'operation',
        value: [
          'linear_create_customer_status',
          'linear_create_customer_tier',
          'linear_create_project_status',
        ],
      },
      condition: {
        field: 'operation',
        value: [
          'linear_create_customer_status',
          'linear_create_customer_tier',
          'linear_create_project_status',
          'linear_create_project_label',
        ],
      },
    },
    {
      id: 'statusId',
      title: 'Status ID',
      type: 'short-input',
      placeholder: 'Enter status ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_customer_status', 'linear_delete_customer_status'],
      },
    },
    {
      id: 'tierName',
      title: 'Tier Name',
      type: 'short-input',
      placeholder: 'Enter tier name (e.g., Enterprise, Pro)',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_customer_tier'],
      },
    },
    {
      id: 'tierId',
      title: 'Tier ID',
      type: 'short-input',
      placeholder: 'Enter tier ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_customer_tier', 'linear_delete_customer_tier'],
      },
    },
    {
      id: 'projectLabelName',
      title: 'Label Name',
      type: 'short-input',
      placeholder: 'Enter project label name',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_project_label', 'linear_update_project_label'],
      },
    },
    {
      id: 'projectLabelDescription',
      title: 'Label Description',
      type: 'long-input',
      placeholder: 'Enter project label description',
      condition: {
        field: 'operation',
        value: ['linear_create_project_label', 'linear_update_project_label'],
      },
    },
    {
      id: 'projectLabelIsGroup',
      title: 'Is Label Group',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      value: () => 'false',
      condition: {
        field: 'operation',
        value: ['linear_create_project_label'],
      },
    },
    {
      id: 'projectLabelParentId',
      title: 'Parent Label ID',
      type: 'short-input',
      placeholder: 'Enter parent label ID (for nested labels)',
      condition: {
        field: 'operation',
        value: ['linear_create_project_label'],
      },
    },
    {
      id: 'projectLabelId',
      title: 'Label ID',
      type: 'short-input',
      placeholder: 'Enter project label ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'linear_update_project_label',
          'linear_delete_project_label',
          'linear_add_label_to_project',
          'linear_remove_label_from_project',
        ],
      },
    },
    {
      id: 'milestoneName',
      title: 'Milestone Name',
      type: 'short-input',
      placeholder: 'Enter milestone name',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_project_milestone'],
      },
    },
    {
      id: 'milestoneDescription',
      title: 'Milestone Description',
      type: 'long-input',
      placeholder: 'Enter milestone description',
      condition: {
        field: 'operation',
        value: ['linear_create_project_milestone', 'linear_update_project_milestone'],
      },
    },
    {
      id: 'milestoneId',
      title: 'Milestone ID',
      type: 'short-input',
      placeholder: 'Enter milestone ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_project_milestone', 'linear_delete_project_milestone'],
      },
    },
    {
      id: 'milestoneTargetDate',
      title: 'Target Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: {
        field: 'operation',
        value: ['linear_create_project_milestone', 'linear_update_project_milestone'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.
Examples:
- "in 2 weeks" -> Calculate 14 days from now
- "end of sprint" -> Calculate based on typical 2-week sprint
- "next milestone" -> Calculate a reasonable next milestone date
- "end of month" -> Last day of current month

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the milestone target date (e.g., "in 2 weeks", "end of month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'projectStatusName',
      title: 'Status Name',
      type: 'short-input',
      placeholder: 'Enter project status name',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_project_status'],
      },
    },
    {
      id: 'projectStatusType',
      title: 'Status Type',
      type: 'dropdown',
      options: [
        { label: 'Backlog', id: 'backlog' },
        { label: 'Planned', id: 'planned' },
        { label: 'Started', id: 'started' },
        { label: 'Paused (deprecated)', id: 'paused', hidden: true },
        { label: 'Completed', id: 'completed' },
        { label: 'Canceled', id: 'canceled' },
      ],
      value: () => 'started',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_project_status'],
      },
    },
    {
      id: 'projectStatusPosition',
      title: 'Position',
      type: 'short-input',
      placeholder: 'Enter position (e.g. 0, 1, 2...)',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_create_project_status'],
      },
    },
    {
      id: 'projectStatusId',
      title: 'Status ID',
      type: 'short-input',
      placeholder: 'Enter project status ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_update_project_status', 'linear_delete_project_status'],
      },
    },
    {
      id: 'projectUpdateStatusId',
      title: 'Status ID',
      type: 'short-input',
      placeholder: 'Enter project status ID to move the project to',
      condition: {
        field: 'operation',
        value: 'linear_update_project',
      },
    },
    {
      id: 'projectStatusIndefinite',
      title: 'Can Stay Indefinitely',
      type: 'dropdown',
      dependsOn: ['operation'],
      options: noChangeOptionsUnless(
        ['linear_create_project_status'],
        [
          { label: 'No', id: 'false' },
          { label: 'Yes', id: 'true' },
        ]
      ),
      value: (params) =>
        params?.operation === 'linear_create_project_status' ? 'false' : undefined,
      condition: {
        field: 'operation',
        value: ['linear_create_project_status', 'linear_update_project_status'],
      },
    },
    {
      id: 'projectIdForMilestone',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Enter project ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'linear_create_project_milestone',
          'linear_list_project_milestones',
          'linear_add_label_to_project',
          'linear_remove_label_from_project',
        ],
      },
    },
    {
      id: 'issueStateId',
      title: 'State ID',
      type: 'short-input',
      placeholder: 'Enter workflow state ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_issue' },
    },
    {
      id: 'issueProjectId',
      title: 'Move to Project ID',
      type: 'short-input',
      placeholder: 'Enter project ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'issueLabelIds',
      title: 'Label IDs',
      type: 'short-input',
      placeholder: 'Comma-separated label IDs (replaces labels on update)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear label IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the label IDs...',
      },
    },
    {
      id: 'addedLabelIds',
      title: 'Add Label IDs',
      type: 'short-input',
      placeholder: 'Comma-separated label IDs',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear label IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the label IDs...',
      },
    },
    {
      id: 'removedLabelIds',
      title: 'Remove Label IDs',
      type: 'short-input',
      placeholder: 'Comma-separated label IDs',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear label IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the label IDs...',
      },
    },
    {
      id: 'issueCycleId',
      title: 'Cycle ID',
      type: 'short-input',
      placeholder: 'Enter cycle ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'parentIssueId',
      title: 'Parent Issue ID',
      type: 'short-input',
      placeholder: 'Enter parent issue ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'dueDate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "next Friday", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'projectMilestoneId',
      title: 'Project Milestone ID',
      type: 'short-input',
      placeholder: 'Enter project milestone ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'subscriberIds',
      title: 'Subscriber IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_issue' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear user IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the user IDs...',
      },
    },
    {
      id: 'delegateId',
      title: 'Delegate Agent ID',
      type: 'short-input',
      placeholder: 'Enter agent user ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_issue', 'linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'templateId',
      title: 'Template ID',
      type: 'short-input',
      placeholder: 'Enter issue template ID (set Priority to Default to use its priority)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_issue' },
    },
    {
      id: 'releaseIds',
      title: 'Release IDs',
      type: 'short-input',
      placeholder: 'Comma-separated release IDs',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_issue' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear release IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the release IDs...',
      },
    },
    {
      id: 'addedReleaseIds',
      title: 'Add Release IDs',
      type: 'short-input',
      placeholder: 'Comma-separated release IDs',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear release IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the release IDs...',
      },
    },
    {
      id: 'removedReleaseIds',
      title: 'Remove Release IDs',
      type: 'short-input',
      placeholder: 'Comma-separated release IDs',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear release IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the release IDs...',
      },
    },
    {
      id: 'snoozedUntilAt',
      title: 'Snooze Until',
      type: 'short-input',
      placeholder: '2026-01-31T09:00:00Z',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the time (e.g., "7 days ago", "start of this month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'moveToTeamId',
      title: 'Move to Team ID',
      type: 'short-input',
      placeholder: 'Enter team ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_update_issue', 'linear_batch_update_issues'],
      },
    },
    {
      id: 'batchIssueIds',
      title: 'Issue IDs',
      type: 'long-input',
      placeholder: 'Comma-separated issue IDs (1-50 UUIDs)',
      required: true,
      condition: { field: 'operation', value: 'linear_batch_update_issues' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear issue IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the issue IDs...',
      },
    },
    {
      id: 'batchIssues',
      title: 'Issues',
      type: 'code',
      placeholder: '[{"title": "Fix login", "priority": 2}]',
      required: true,
      condition: { field: 'operation', value: 'linear_batch_create_issues' },
      language: 'json',
      wandConfig: {
        enabled: true,
        generationType: 'json-object',
        prompt: `Generate a JSON array of 1 to 50 Linear issues from the user's description.
Each item needs "title" and can set "description", "priority" (0-4), "estimate", "dueDate" (YYYY-MM-DD), "teamId", "projectId", "stateId", "assigneeId", "labelIds", "cycleId", and "parentId".

Return ONLY the JSON array - no explanations, no markdown.`,
        placeholder: 'Describe the issues to create...',
      },
    },
    {
      id: 'branchName',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'jane/eng-123-fix-login',
      required: true,
      condition: { field: 'operation', value: 'linear_find_issue_by_branch' },
    },
    {
      id: 'subscriberId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'Defaults to the connected user',
      condition: {
        field: 'operation',
        value: ['linear_subscribe_to_issue', 'linear_unsubscribe_from_issue'],
      },
    },
    {
      id: 'filterAssigneeId',
      title: 'Assignee ID',
      type: 'short-input',
      placeholder: 'Enter user ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
    },
    {
      id: 'filterCreatorId',
      title: 'Creator ID',
      type: 'short-input',
      placeholder: 'Enter user ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
    },
    {
      id: 'filterStateId',
      title: 'State ID',
      type: 'short-input',
      placeholder: 'Enter workflow state ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
    },
    {
      id: 'filterStateType',
      title: 'State Type',
      type: 'dropdown',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
      options: [
        { label: 'Any', id: '' },
        { label: 'Triage', id: 'triage' },
        { label: 'Backlog', id: 'backlog' },
        { label: 'Unstarted', id: 'unstarted' },
        { label: 'Started', id: 'started' },
        { label: 'Completed', id: 'completed' },
        { label: 'Canceled', id: 'canceled' },
        { label: 'Duplicate', id: 'duplicate' },
      ],
      value: () => '',
    },
    {
      id: 'filterPriority',
      title: 'Priority',
      type: 'dropdown',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
      options: [
        { label: 'Any', id: '' },
        { label: 'No Priority', id: '0' },
        { label: 'Urgent', id: '1' },
        { label: 'High', id: '2' },
        { label: 'Medium', id: '3' },
        { label: 'Low', id: '4' },
      ],
      value: () => '',
    },
    {
      id: 'filterCycleId',
      title: 'Cycle ID',
      type: 'short-input',
      placeholder: 'Enter cycle ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
    },
    {
      id: 'filterParentId',
      title: 'Parent Issue ID',
      type: 'short-input',
      placeholder: 'Enter parent issue ID to list its sub-issues',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
    },
    {
      id: 'filterCompletedAfter',
      title: 'Completed After',
      type: 'short-input',
      placeholder: '2026-01-01T00:00:00Z',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the time (e.g., "7 days ago", "start of this month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'filterDueBefore',
      title: 'Due Before',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_read_issues' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "next Friday", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'nameFilter',
      title: 'Name Contains',
      type: 'short-input',
      placeholder: 'Filter by name',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'linear_list_users',
          'linear_list_teams',
          'linear_list_projects',
          'linear_list_labels',
          'linear_list_customers',
          'linear_list_documents',
          'linear_list_initiatives',
          'linear_list_custom_views',
          'linear_list_releases',
        ],
      },
    },
    {
      id: 'includeDisabled',
      title: 'Include Disabled Users',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_list_users' },
    },
    {
      id: 'filterCustomerId',
      title: 'Customer ID',
      type: 'short-input',
      placeholder: 'Enter customer ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_list_customer_requests' },
    },
    {
      id: 'filterIssueId',
      title: 'Issue ID',
      type: 'short-input',
      placeholder: 'Enter issue ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_list_customer_requests' },
    },
    {
      id: 'filterProjectId',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Enter project ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_list_customer_requests' },
    },
    {
      id: 'parentCommentId',
      title: 'Reply to Comment ID',
      type: 'short-input',
      placeholder: 'Enter root comment ID to reply in its thread',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_comment' },
    },
    {
      id: 'resolvingCommentId',
      title: 'Resolving Reply ID',
      type: 'short-input',
      placeholder: 'Enter the reply that resolves the thread',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_resolve_comment' },
    },
    {
      id: 'emoji',
      title: 'Emoji',
      type: 'short-input',
      placeholder: 'eyes',
      required: true,
      condition: { field: 'operation', value: 'linear_create_reaction' },
    },
    {
      id: 'reactionTargetType',
      title: 'React To',
      type: 'dropdown',
      condition: { field: 'operation', value: 'linear_create_reaction' },
      options: [
        { label: 'Issue', id: 'issue' },
        { label: 'Comment', id: 'comment' },
        { label: 'Project Update', id: 'projectUpdate' },
        { label: 'Initiative Update', id: 'initiativeUpdate' },
      ],
      value: () => 'issue',
    },
    {
      id: 'reactionTargetId',
      title: 'Target ID',
      type: 'short-input',
      placeholder: 'Enter the ID to react to',
      required: true,
      condition: { field: 'operation', value: 'linear_create_reaction' },
    },
    {
      id: 'reactionId',
      title: 'Reaction ID',
      type: 'short-input',
      placeholder: 'Enter reaction ID',
      required: true,
      condition: { field: 'operation', value: 'linear_delete_reaction' },
    },
    {
      id: 'attachmentSubtitle',
      title: 'Subtitle',
      type: 'short-input',
      placeholder: 'Enter attachment subtitle',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_attachment', 'linear_update_attachment'],
      },
    },
    {
      id: 'linkUrl',
      title: 'URL',
      type: 'short-input',
      placeholder: 'https://github.com/org/repo/pull/1',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_find_attachments_by_url', 'linear_link_url', 'linear_link_slack_message'],
      },
    },
    {
      id: 'linkTitle',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter link title',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_link_url', 'linear_link_slack_message'] },
    },
    {
      id: 'syncToCommentThread',
      title: 'Sync Thread to Comments',
      type: 'switch',
      condition: { field: 'operation', value: 'linear_link_slack_message' },
    },
    {
      id: 'documentId',
      title: 'Document ID',
      type: 'short-input',
      placeholder: 'Enter document ID',
      required: true,
      condition: {
        field: 'operation',
        value: ['linear_get_document', 'linear_update_document', 'linear_delete_document'],
      },
    },
    {
      id: 'documentTitle',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Enter document title',
      required: { field: 'operation', value: ['linear_create_document'] },
      condition: {
        field: 'operation',
        value: ['linear_create_document', 'linear_update_document'],
      },
    },
    {
      id: 'documentContent',
      title: 'Content',
      type: 'long-input',
      placeholder: 'Enter Markdown content',
      condition: {
        field: 'operation',
        value: ['linear_create_document', 'linear_update_document'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Write a Linear document in Markdown based on the user's description.

Return ONLY the Markdown content - no explanations.`,
        placeholder: 'Describe the document (e.g., "spec for CSV export")...',
      },
    },
    {
      id: 'documentIcon',
      title: 'Icon',
      type: 'short-input',
      placeholder: 'Enter an emoji or Linear icon name',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_document', 'linear_update_document'],
      },
    },
    {
      id: 'documentIssueId',
      title: 'Issue ID',
      type: 'short-input',
      placeholder: 'Create the document in this issue',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_document' },
    },
    {
      id: 'documentReleaseId',
      title: 'Release ID',
      type: 'short-input',
      placeholder: 'Create the document in this release',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_document' },
    },
    {
      id: 'parentDocumentId',
      title: 'Parent Document ID',
      type: 'short-input',
      placeholder: 'Create as a page under this document',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_document' },
    },
    {
      id: 'moveToProjectId',
      title: 'Move to Project ID',
      type: 'short-input',
      placeholder: 'Enter project ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_update_document' },
    },
    {
      id: 'initiativeId',
      title: 'Initiative ID',
      type: 'short-input',
      placeholder: 'Enter initiative ID',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'linear_get_initiative',
          'linear_update_initiative',
          'linear_archive_initiative',
          'linear_add_project_to_initiative',
          'linear_create_initiative_update',
          'linear_list_initiative_updates',
        ],
      },
    },
    {
      id: 'initiativeName',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Enter initiative name',
      required: { field: 'operation', value: ['linear_create_initiative'] },
      condition: {
        field: 'operation',
        value: ['linear_create_initiative', 'linear_update_initiative'],
      },
    },
    {
      id: 'initiativeDescription',
      title: 'Summary',
      type: 'long-input',
      placeholder: 'Enter a short summary',
      condition: {
        field: 'operation',
        value: ['linear_create_initiative', 'linear_update_initiative'],
      },
    },
    {
      id: 'initiativeContent',
      title: 'Overview',
      type: 'long-input',
      placeholder: 'Enter the full overview in Markdown',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_initiative', 'linear_update_initiative'],
      },
    },
    {
      id: 'initiativeStatus',
      title: 'Status',
      type: 'dropdown',
      condition: {
        field: 'operation',
        value: ['linear_list_initiatives', 'linear_create_initiative', 'linear_update_initiative'],
      },
      options: (params) => [
        {
          label:
            params?.values.operation === 'linear_list_initiatives'
              ? 'Any'
              : params?.values.operation === 'linear_update_initiative'
                ? 'No change'
                : 'Default',
          id: '',
        },
        { label: 'Proposed', id: 'Proposed' },
        { label: 'Planned', id: 'Planned' },
        { label: 'Active', id: 'Active' },
        { label: 'Completed', id: 'Completed' },
        { label: 'Canceled', id: 'Canceled' },
      ],
      value: () => '',
      dependsOn: ['operation'],
    },
    {
      id: 'initiativeOwnerId',
      title: 'Owner ID',
      type: 'short-input',
      placeholder: 'Enter user ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_initiative', 'linear_update_initiative'],
      },
    },
    {
      id: 'initiativePriority',
      title: 'Priority',
      type: 'dropdown',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_initiative', 'linear_update_initiative'],
      },
      options: [
        { label: 'Not set', id: '' },
        { label: 'No Priority', id: '0' },
        { label: 'Urgent', id: '1' },
        { label: 'High', id: '2' },
        { label: 'Medium', id: '3' },
        { label: 'Low', id: '4' },
      ],
      value: () => '',
    },
    {
      id: 'initiativeTargetDate',
      title: 'Target Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_initiative', 'linear_update_initiative'],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "next Friday", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'initiativeLinkId',
      title: 'Initiative Link ID',
      type: 'short-input',
      placeholder: 'Enter the link ID from List Project Initiatives',
      required: true,
      condition: { field: 'operation', value: 'linear_remove_project_from_initiative' },
    },
    {
      id: 'cycleName',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Enter cycle name',
      condition: { field: 'operation', value: 'linear_update_cycle' },
    },
    {
      id: 'cycleDescription',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter cycle description',
      condition: { field: 'operation', value: 'linear_update_cycle' },
    },
    {
      id: 'cycleStartsAt',
      title: 'Starts At',
      type: 'short-input',
      placeholder: '2026-01-05T00:00:00Z',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_update_cycle' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the time (e.g., "7 days ago", "start of this month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'cycleEndsAt',
      title: 'Ends At',
      type: 'short-input',
      placeholder: '2026-01-19T00:00:00Z',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_update_cycle' },
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the time (e.g., "7 days ago", "start of this month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'projectContent',
      title: 'Overview',
      type: 'long-input',
      placeholder: 'Enter the full project overview in Markdown',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_project', 'linear_update_project'] },
    },
    {
      id: 'projectMemberIds',
      title: 'Member IDs',
      type: 'short-input',
      placeholder: 'Comma-separated user IDs (replaces members on update)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_project', 'linear_update_project'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear user IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the user IDs...',
      },
    },
    {
      id: 'projectLabelIdList',
      title: 'Project Label IDs',
      type: 'short-input',
      placeholder: 'Comma-separated project label IDs (replaces labels on update)',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_project', 'linear_update_project'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of Linear project label IDs from the user's description. Keep only the IDs given.

Return ONLY the comma-separated list - no explanations, no extra text.`,
        placeholder: 'Paste or describe the project label IDs...',
      },
    },
    {
      id: 'initialProjectStatusId',
      title: 'Status ID',
      type: 'short-input',
      placeholder: 'Enter project status ID',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_project' },
    },
    {
      id: 'projectStartDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_update_project' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "next Friday", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'projectPriority',
      title: 'Priority',
      type: 'dropdown',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_update_project' },
      options: [
        { label: 'No change', id: '' },
        { label: 'No Priority', id: '0' },
        { label: 'Urgent', id: '1' },
        { label: 'High', id: '2' },
        { label: 'Medium', id: '3' },
        { label: 'Low', id: '4' },
      ],
      value: () => '',
    },
    {
      id: 'projectUpdateId',
      title: 'Project Update ID',
      type: 'short-input',
      placeholder: 'Enter project update ID',
      required: true,
      condition: { field: 'operation', value: 'linear_update_project_update' },
    },
    {
      id: 'updateHealth',
      title: 'Health',
      type: 'dropdown',
      condition: { field: 'operation', value: 'linear_update_project_update' },
      options: [
        { label: 'No change', id: '' },
        { label: 'On Track', id: 'onTrack' },
        { label: 'At Risk', id: 'atRisk' },
        { label: 'Off Track', id: 'offTrack' },
      ],
      value: () => '',
    },
    {
      id: 'userId',
      title: 'User ID',
      type: 'short-input',
      placeholder: 'Enter user ID',
      required: true,
      condition: { field: 'operation', value: 'linear_get_user' },
    },
    {
      id: 'customerExternalId',
      title: 'External ID',
      type: 'short-input',
      placeholder: 'ID of the customer in your system',
      condition: { field: 'operation', value: 'linear_upsert_customer' },
    },
    {
      id: 'customerStatusId',
      title: 'Customer Status ID',
      type: 'short-input',
      placeholder: 'Enter customer status ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'customerTierId',
      title: 'Customer Tier ID',
      type: 'short-input',
      placeholder: 'Enter customer tier ID',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_customer', 'linear_update_customer', 'linear_upsert_customer'],
      },
    },
    {
      id: 'keepAttachment',
      title: 'Keep Attachment',
      type: 'switch',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_delete_customer_request' },
    },
    {
      id: 'newName',
      title: 'New Name',
      type: 'short-input',
      placeholder: 'Enter new name',
      condition: {
        field: 'operation',
        value: [
          'linear_update_customer_status',
          'linear_update_customer_tier',
          'linear_update_project_status',
          'linear_update_project_milestone',
        ],
      },
    },
    {
      id: 'newColor',
      title: 'New Color',
      type: 'short-input',
      placeholder: '#5E6AD2',
      condition: {
        field: 'operation',
        value: [
          'linear_update_customer_status',
          'linear_update_customer_tier',
          'linear_update_project_status',
          'linear_update_project_label',
        ],
      },
    },
    {
      id: 'statusDescription',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Enter status description',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_customer_status', 'linear_update_customer_status'],
      },
    },
    {
      id: 'statusDisplayName',
      title: 'Display Name',
      type: 'short-input',
      placeholder: 'Enter status display name',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_customer_status', 'linear_update_customer_status'],
      },
    },
    {
      id: 'tierDisplayName',
      title: 'Display Name',
      type: 'short-input',
      placeholder: 'Enter tier display name',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_customer_tier', 'linear_update_customer_tier'],
      },
    },
    {
      id: 'tierDescription',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Enter tier description',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_customer_tier', 'linear_update_customer_tier'],
      },
    },
    {
      id: 'projectStatusDescription',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Enter status description',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: ['linear_create_project_status', 'linear_update_project_status'],
      },
    },
    {
      id: 'newPosition',
      title: 'Position',
      type: 'short-input',
      placeholder: 'Enter position (e.g. 0, 1, 2...)',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'linear_create_customer_status',
          'linear_create_customer_tier',
          'linear_create_workflow_state',
          'linear_update_workflow_state',
          'linear_update_customer_status',
          'linear_update_customer_tier',
          'linear_update_project_status',
        ],
      },
    },
    {
      id: 'labelTeamId',
      title: 'Team ID',
      type: 'short-input',
      placeholder: 'Enter team ID (blank for a workspace label)',
      mode: 'advanced',
      condition: { field: 'operation', value: 'linear_create_label' },
    },
    {
      id: 'itemDescription',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Enter description',
      mode: 'advanced',
      condition: {
        field: 'operation',
        value: [
          'linear_create_label',
          'linear_update_label',
          'linear_create_workflow_state',
          'linear_update_workflow_state',
        ],
      },
    },
    {
      id: 'favoriteId',
      title: 'Favorite ID',
      type: 'short-input',
      placeholder: 'Enter favorite ID',
      required: true,
      condition: { field: 'operation', value: 'linear_delete_favorite' },
    },
    {
      id: 'customViewId',
      title: 'Custom View ID',
      type: 'short-input',
      placeholder: 'Enter custom view ID',
      required: true,
      condition: { field: 'operation', value: 'linear_list_custom_view_issues' },
    },
    {
      id: 'templateType',
      title: 'Template Type',
      type: 'dropdown',
      condition: { field: 'operation', value: 'linear_list_templates' },
      options: [
        { label: 'Any', id: '' },
        { label: 'Issue', id: 'issue' },
        { label: 'Project', id: 'project' },
        { label: 'Document', id: 'document' },
      ],
      value: () => '',
    },
    {
      id: 'pipelineId',
      title: 'Release Pipeline ID',
      type: 'short-input',
      placeholder: 'Enter release pipeline ID',
      required: { field: 'operation', value: ['linear_create_release'] },
      condition: { field: 'operation', value: ['linear_list_releases', 'linear_create_release'] },
    },
    {
      id: 'releaseId',
      title: 'Release ID',
      type: 'short-input',
      placeholder: 'Enter release ID',
      required: true,
      condition: { field: 'operation', value: ['linear_get_release', 'linear_update_release'] },
    },
    {
      id: 'releaseName',
      title: 'Name',
      type: 'short-input',
      placeholder: 'Enter release name',
      required: { field: 'operation', value: ['linear_create_release'] },
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
    },
    {
      id: 'releaseVersion',
      title: 'Version',
      type: 'short-input',
      placeholder: 'v1.2.3',
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
    },
    {
      id: 'releaseDescription',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Enter release description',
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
    },
    {
      id: 'releaseStageType',
      title: 'Stage Type',
      type: 'dropdown',
      condition: { field: 'operation', value: 'linear_list_releases' },
      options: [
        { label: 'Any', id: '' },
        { label: 'Planned', id: 'planned' },
        { label: 'Started', id: 'started' },
        { label: 'Completed', id: 'completed' },
        { label: 'Canceled', id: 'canceled' },
      ],
      value: () => '',
    },
    {
      id: 'releaseStageId',
      title: 'Stage ID',
      type: 'short-input',
      placeholder: 'Enter release stage ID',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
    },
    {
      id: 'releaseCommitSha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Enter commit SHA',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
    },
    {
      id: 'releaseStartDate',
      title: 'Start Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "next Friday", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'releaseTargetDate',
      title: 'Target Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      mode: 'advanced',
      condition: { field: 'operation', value: ['linear_create_release', 'linear_update_release'] },
      wandConfig: {
        enabled: true,
        prompt: `Generate a date in YYYY-MM-DD format based on the user's description.

Return ONLY the date string in YYYY-MM-DD format - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "next Friday", "end of quarter")...',
        generationType: 'timestamp',
      },
    },
    ...getTrigger('linear_issue_created').subBlocks,
    ...getTrigger('linear_issue_updated').subBlocks,
    ...getTrigger('linear_issue_removed').subBlocks,
    ...getTrigger('linear_comment_created').subBlocks,
    ...getTrigger('linear_comment_updated').subBlocks,
    ...getTrigger('linear_project_created').subBlocks,
    ...getTrigger('linear_project_updated').subBlocks,
    ...getTrigger('linear_cycle_created').subBlocks,
    ...getTrigger('linear_cycle_updated').subBlocks,
    ...getTrigger('linear_label_created').subBlocks,
    ...getTrigger('linear_label_updated').subBlocks,
    ...getTrigger('linear_project_update_created').subBlocks,
    ...getTrigger('linear_customer_request_created').subBlocks,
    ...getTrigger('linear_customer_request_updated').subBlocks,
    ...getTrigger('linear_webhook').subBlocks,
  ],
  tools: {
    access: [
      'linear_read_issues',
      'linear_get_issue',
      'linear_create_issue',
      'linear_update_issue',
      'linear_archive_issue',
      'linear_unarchive_issue',
      'linear_delete_issue',
      'linear_search_issues',
      'linear_add_label_to_issue',
      'linear_remove_label_from_issue',
      'linear_create_comment',
      'linear_update_comment',
      'linear_delete_comment',
      'linear_list_comments',
      'linear_list_projects',
      'linear_get_project',
      'linear_create_project',
      'linear_update_project',
      'linear_archive_project',
      'linear_list_users',
      'linear_list_teams',
      'linear_get_viewer',
      'linear_list_labels',
      'linear_create_label',
      'linear_update_label',
      'linear_archive_label',
      'linear_list_workflow_states',
      'linear_create_workflow_state',
      'linear_update_workflow_state',
      'linear_list_cycles',
      'linear_get_cycle',
      'linear_create_cycle',
      'linear_get_active_cycle',
      'linear_create_attachment',
      'linear_list_attachments',
      'linear_update_attachment',
      'linear_delete_attachment',
      'linear_create_issue_relation',
      'linear_list_issue_relations',
      'linear_delete_issue_relation',
      'linear_create_favorite',
      'linear_list_favorites',
      'linear_create_project_update',
      'linear_list_project_updates',
      'linear_list_notifications',
      'linear_update_notification',
      'linear_create_customer',
      'linear_list_customers',
      'linear_create_customer_request',
      'linear_update_customer_request',
      'linear_list_customer_requests',
      'linear_get_customer',
      'linear_update_customer',
      'linear_delete_customer',
      'linear_merge_customers',
      'linear_create_customer_status',
      'linear_update_customer_status',
      'linear_delete_customer_status',
      'linear_list_customer_statuses',
      'linear_create_customer_tier',
      'linear_update_customer_tier',
      'linear_delete_customer_tier',
      'linear_list_customer_tiers',
      'linear_delete_project',
      'linear_create_project_label',
      'linear_update_project_label',
      'linear_delete_project_label',
      'linear_list_project_labels',
      'linear_add_label_to_project',
      'linear_remove_label_from_project',
      'linear_create_project_milestone',
      'linear_update_project_milestone',
      'linear_delete_project_milestone',
      'linear_list_project_milestones',
      'linear_create_project_status',
      'linear_update_project_status',
      'linear_delete_project_status',
      'linear_list_project_statuses',
      'linear_list_documents',
      'linear_get_document',
      'linear_create_document',
      'linear_update_document',
      'linear_delete_document',
      'linear_search_documents',
      'linear_list_initiatives',
      'linear_get_initiative',
      'linear_create_initiative',
      'linear_update_initiative',
      'linear_archive_initiative',
      'linear_list_project_initiatives',
      'linear_add_project_to_initiative',
      'linear_remove_project_from_initiative',
      'linear_create_initiative_update',
      'linear_list_initiative_updates',
      'linear_batch_create_issues',
      'linear_batch_update_issues',
      'linear_find_issue_by_branch',
      'linear_subscribe_to_issue',
      'linear_unsubscribe_from_issue',
      'linear_list_issue_history',
      'linear_resolve_comment',
      'linear_unresolve_comment',
      'linear_create_reaction',
      'linear_delete_reaction',
      'linear_find_attachments_by_url',
      'linear_link_url',
      'linear_link_slack_message',
      'linear_update_cycle',
      'linear_search_projects',
      'linear_unarchive_project',
      'linear_update_project_update',
      'linear_get_user',
      'linear_get_team',
      'linear_list_team_members',
      'linear_get_workspace',
      'linear_delete_customer_request',
      'linear_upsert_customer',
      'linear_delete_favorite',
      'linear_restore_label',
      'linear_list_custom_views',
      'linear_list_custom_view_issues',
      'linear_list_templates',
      'linear_list_releases',
      'linear_get_release',
      'linear_create_release',
      'linear_update_release',
      'linear_list_release_pipelines',
    ],
    config: {
      tool: (params) => {
        return params.operation || 'linear_read_issues'
      },
      params: (params, context) => {
        const operation = mapperOperation(params, context)
        // Use canonical param IDs (raw subBlock IDs are deleted after serialization)
        const effectiveTeamId = params.teamId ? String(params.teamId).trim() : ''
        const effectiveProjectId = params.projectId ? String(params.projectId).trim() : ''

        /**
         * The block-only field when it is filled. On a tool call the model fills the tool's own
         * param instead, so a blank block field falls back to it; the canvas keeps the field as is.
         */
        const fieldOr = (blockValue: unknown, toolValue: unknown): unknown =>
          isBlank(blockValue) && isToolCall(context) ? toolValue : blockValue

        const baseParams: Record<string, any> = {
          oauthCredential: params.oauthCredential,
        }

        /** A block field's text, or the model's arg under the tool's own name on a tool call. */
        const textOr = (blockValue: unknown, toolValue: unknown) =>
          trimmedText(blockValue) ?? toolCallArg(context, trimmedText(toolValue))
        const numberOr = (blockValue: unknown, toolValue: unknown) =>
          optionalNumber(blockValue) ?? toolCallArg(context, optionalNumber(toolValue))
        /** Ids that replace a list, from a block field or the model's arg; `[]` clears the list. */
        const idsOr = (blockValue: unknown, toolValue: unknown) =>
          replacementIds(blockValue) ?? toolCallArg(context, replacementIds(toolValue))

        const pagination = () => ({
          first: optionalNumber(params.first),
          after: trimmedText(params.after),
        })

        /** Issue fields set through block fields named apart from the tool's own params. */
        const issueDetails = () => ({
          labelIds: replacementIds(params.issueLabelIds),
          cycleId: trimmedText(params.issueCycleId),
          parentId: trimmedText(params.parentIssueId),
          dueDate: trimmedText(params.dueDate),
        })

        const issueChanges = () => ({
          ...issueDetails(),
          projectId: trimmedText(params.issueProjectId),
          addedLabelIds: idList(params.addedLabelIds),
          removedLabelIds: idList(params.removedLabelIds),
          addedReleaseIds: idList(params.addedReleaseIds),
          removedReleaseIds: idList(params.removedReleaseIds),
        })

        const releaseDetails = () => ({
          name: textOr(params.releaseName, params.name),
          version: textOr(params.releaseVersion, params.version),
          description: textOr(params.releaseDescription, params.description),
          commitSha: textOr(params.releaseCommitSha, params.commitSha),
          stageId: textOr(params.releaseStageId, params.stageId),
          startDate: textOr(params.releaseStartDate, params.startDate),
          targetDate: textOr(params.releaseTargetDate, params.targetDate),
        })

        const initiativeDetails = () => ({
          name: textOr(params.initiativeName, params.name),
          description: textOr(params.initiativeDescription, params.description),
          content: textOr(params.initiativeContent, params.content),
          status: textOr(params.initiativeStatus, params.status),
          ownerId: textOr(params.initiativeOwnerId, params.ownerId),
          priority: numberOr(params.initiativePriority, params.priority),
          targetDate: textOr(params.initiativeTargetDate, params.targetDate),
        })

        const projectDetails = () => ({
          content: textOr(params.projectContent, params.content),
          memberIds: idsOr(params.projectMemberIds, params.memberIds),
          projectLabelIds: idsOr(params.projectLabelIdList, params.projectLabelIds),
        })

        const customerDetails = () => ({
          domains: idList(params.customerDomains) ?? toolCallArg(context, idList(params.domains)),
          externalIds:
            idList(params.customerExternalIds) ?? toolCallArg(context, idList(params.externalIds)),
          logoUrl: trimmedText(fieldOr(params.customerLogoUrl, params.logoUrl)),
          ownerId: trimmedText(fieldOr(params.customerOwnerId, params.ownerId)),
          revenue: optionalNumber(fieldOr(params.customerRevenue, params.revenue)),
          size: optionalNumber(fieldOr(params.customerSize, params.size)),
        })

        switch (operation) {
          case 'linear_read_issues':
            return {
              ...baseParams,
              teamId: effectiveTeamId || undefined,
              projectId: effectiveProjectId || undefined,
              includeArchived: params.includeArchived,
              labelIds: idList(params.labelIds),
              ...filterUndefined({
                assigneeId: trimmedText(params.filterAssigneeId),
                stateId: trimmedText(params.filterStateId),
                priority: optionalNumber(params.filterPriority),
              }),
              stateType: textOr(params.filterStateType, params.stateType),
              cycleId: textOr(params.filterCycleId, params.cycleId),
              parentId: textOr(params.filterParentId, params.parentId),
              creatorId: textOr(params.filterCreatorId, params.creatorId),
              completedAfter: textOr(params.filterCompletedAfter, params.completedAfter),
              dueBefore: textOr(params.filterDueBefore, params.dueBefore),
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_get_issue':
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
            }

          case 'linear_create_issue':
            if (!effectiveTeamId) {
              throw new Error('Team ID is required.')
            }
            if (!params.title?.trim()) {
              throw new Error('Title is required.')
            }
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              projectId: effectiveProjectId || undefined,
              title: params.title.trim(),
              description: params.description,
              stateId: params.stateId,
              assigneeId: params.assigneeId,
              priority: optionalNumber(params.priority),
              estimate: optionalNumber(params.estimate),
              ...filterUndefined({
                ...issueDetails(),
                stateId: trimmedText(params.issueStateId),
                subscriberIds: idList(params.subscriberIds),
                releaseIds: idList(params.releaseIds),
              }),
            }

          case 'linear_update_issue':
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              title: params.title,
              description: params.description,
              stateId: params.stateId,
              assigneeId: params.assigneeId,
              priority: optionalNumber(params.priority),
              estimate: optionalNumber(params.estimate),
              ...filterUndefined(issueChanges()),
            }

          case 'linear_archive_issue':
          case 'linear_unarchive_issue':
          case 'linear_delete_issue':
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
            }

          case 'linear_search_issues':
            if (!params.query?.trim()) {
              throw new Error('Search query is required.')
            }
            return {
              ...baseParams,
              query: params.query.trim(),
              teamId: effectiveTeamId,
              includeArchived: params.includeArchived,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_add_label_to_issue':
          case 'linear_remove_label_from_issue':
            if (!params.issueId?.trim() || !params.labelId?.trim()) {
              throw new Error('Issue ID and Label ID are required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              labelId: params.labelId.trim(),
            }

          case 'linear_create_comment':
            if (!params.issueId?.trim() || !params.body?.trim()) {
              throw new Error('Issue ID and comment body are required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              body: params.body.trim(),
              parentId: textOr(params.parentCommentId, params.parentId),
            }

          case 'linear_update_comment':
            if (!params.commentId?.trim()) {
              throw new Error('Comment ID is required.')
            }
            return {
              ...baseParams,
              commentId: params.commentId.trim(),
              body: params.body?.trim() || undefined,
            }

          case 'linear_delete_comment':
            if (!params.commentId?.trim()) {
              throw new Error('Comment ID is required.')
            }
            return {
              ...baseParams,
              commentId: params.commentId.trim(),
            }

          case 'linear_list_comments':
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_list_projects':
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              includeArchived: params.includeArchived,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_get_project':
            if (!effectiveProjectId) {
              throw new Error('Project ID is required.')
            }
            return {
              ...baseParams,
              projectId: effectiveProjectId,
            }

          case 'linear_create_project':
            if (!effectiveTeamId || !params.name?.trim()) {
              throw new Error('Team ID and project name are required.')
            }
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              name: params.name.trim(),
              description: params.description,
              ...projectDetails(),
              statusId: textOr(params.initialProjectStatusId, params.statusId),
              leadId: params.leadId,
              startDate: params.startDate,
              targetDate: params.targetDate,
              priority: optionalNumber(params.priority),
            }

          case 'linear_update_project':
            if (!effectiveProjectId) {
              throw new Error('Project ID is required.')
            }
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              name: params.name,
              description: params.description,
              ...projectDetails(),
              ...filterUndefined({
                startDate: trimmedText(params.projectStartDate),
                priority: optionalNumber(params.projectPriority),
              }),
              state: fieldOr(params.projectState, params.state),
              statusId: trimmedText(fieldOr(params.projectUpdateStatusId, params.statusId)),
              leadId: params.leadId,
              targetDate: params.targetDate,
            }

          case 'linear_archive_project':
            if (!effectiveProjectId) {
              throw new Error('Project ID is required.')
            }
            return {
              ...baseParams,
              projectId: effectiveProjectId,
            }

          case 'linear_list_users':
          case 'linear_list_teams':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_get_viewer':
            return baseParams

          case 'linear_list_labels':
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_create_label':
            if (!params.name?.trim()) {
              throw new Error('Label name is required.')
            }
            return {
              ...baseParams,
              name: params.name.trim(),
              color: params.color,
              teamId: trimmedText(params.labelTeamId) ?? effectiveTeamId,
              ...filterUndefined({ description: trimmedText(params.itemDescription) }),
            }

          case 'linear_update_label':
            if (!params.labelId?.trim()) {
              throw new Error('Label ID is required.')
            }
            return {
              ...baseParams,
              labelId: params.labelId.trim(),
              name: params.name,
              color: params.color,
              ...filterUndefined({ description: trimmedText(params.itemDescription) }),
            }

          case 'linear_archive_label':
            if (!params.labelId?.trim()) {
              throw new Error('Label ID is required.')
            }
            return {
              ...baseParams,
              labelId: params.labelId.trim(),
            }

          case 'linear_list_workflow_states':
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_create_workflow_state': {
            const workflowType = fieldOr(params.workflowType, params.type)
            if (!effectiveTeamId || !params.name?.trim() || !workflowType) {
              throw new Error('Team ID, name, and workflow type are required.')
            }
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              name: params.name.trim(),
              type: workflowType,
              color: params.color?.trim() || undefined,
              ...filterUndefined({
                description: trimmedText(params.itemDescription),
                position: optionalNumber(params.newPosition),
              }),
            }
          }

          case 'linear_update_workflow_state':
            if (!params.stateId?.trim()) {
              throw new Error('State ID is required.')
            }
            return {
              ...baseParams,
              stateId: params.stateId.trim(),
              name: params.name,
              color: params.color,
              ...filterUndefined({
                description: trimmedText(params.itemDescription),
                position: optionalNumber(params.newPosition),
              }),
            }

          case 'linear_list_cycles':
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_get_cycle':
            if (!params.cycleId?.trim()) {
              throw new Error('Cycle ID is required.')
            }
            return {
              ...baseParams,
              cycleId: params.cycleId.trim(),
            }

          case 'linear_create_cycle': {
            const startsAt = trimmedText(fieldOr(params.startDate, params.startsAt))
            const endsAt = trimmedText(fieldOr(params.endDate, params.endsAt))
            if (!effectiveTeamId || !startsAt || !endsAt) {
              throw new Error('Team ID, start date, and end date are required.')
            }
            return {
              ...baseParams,
              teamId: effectiveTeamId,
              name: params.name?.trim() || undefined,
              startsAt,
              endsAt,
            }
          }

          case 'linear_get_active_cycle':
            if (!effectiveTeamId) {
              throw new Error('Team ID is required.')
            }
            return {
              ...baseParams,
              teamId: effectiveTeamId,
            }

          case 'linear_create_attachment': {
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            // Canonical param 'file': raw subBlock IDs are deleted after serialization
            const attachmentFile = normalizeFileInput(params.file, {
              single: true,
              errorMessage: 'Attachment file must be a single file.',
            })
            const attachmentUrl =
              params.url?.trim() ||
              (attachmentFile ? (attachmentFile as { url?: string }).url : undefined)
            // A tool call hands over a file reference the executor resolves to a URL later.
            if (!attachmentUrl && !(isToolCall(context) && attachmentFile)) {
              throw new Error('URL or file is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              url: attachmentUrl,
              file: attachmentFile,
              title: fieldOr(params.attachmentTitle, params.title),
              ...filterUndefined({ subtitle: trimmedText(params.attachmentSubtitle) }),
            }
          }

          case 'linear_list_attachments':
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_update_attachment':
            if (!params.attachmentId?.trim()) {
              throw new Error('Attachment ID is required.')
            }
            return {
              ...baseParams,
              attachmentId: params.attachmentId.trim(),
              title: fieldOr(params.attachmentTitle, params.title),
              ...filterUndefined({ subtitle: trimmedText(params.attachmentSubtitle) }),
            }

          case 'linear_delete_attachment':
            if (!params.attachmentId?.trim()) {
              throw new Error('Attachment ID is required.')
            }
            return {
              ...baseParams,
              attachmentId: params.attachmentId.trim(),
            }

          case 'linear_create_issue_relation': {
            const relationType = fieldOr(params.relationType, params.type)
            if (!params.issueId?.trim() || !params.relatedIssueId?.trim() || !relationType) {
              throw new Error('Issue ID, related issue ID, and relation type are required.')
            }
            const issueId = params.issueId.trim()
            const relatedIssueId = params.relatedIssueId.trim()
            // Linear has no "blocked by" type: A blocked by B is stored as B blocks A.
            if (relationType === 'blocked') {
              return {
                ...baseParams,
                issueId: relatedIssueId,
                relatedIssueId: issueId,
                type: 'blocks',
              }
            }
            return {
              ...baseParams,
              issueId,
              relatedIssueId,
              type: relationType,
            }
          }

          case 'linear_list_issue_relations':
            if (!params.issueId?.trim()) {
              throw new Error('Issue ID is required.')
            }
            return {
              ...baseParams,
              issueId: params.issueId.trim(),
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_delete_issue_relation':
            if (!params.relationId?.trim()) {
              throw new Error('Relation ID is required.')
            }
            return {
              ...baseParams,
              relationId: params.relationId.trim(),
            }

          case 'linear_create_favorite':
            if (!params.favoriteTargetId?.trim() || !params.favoriteType) {
              // A tool call names the target with the tool's own issueId/projectId/cycleId/labelId.
              if (isToolCall(context)) return baseParams
              throw new Error('Target ID and favorite type are required.')
            }
            return {
              ...baseParams,
              type: params.favoriteType,
              [`${params.favoriteType}Id`]: params.favoriteTargetId.trim(),
            }

          case 'linear_list_favorites':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_create_project_update':
            if (!effectiveProjectId || !params.body?.trim()) {
              throw new Error('Project ID and update body are required.')
            }
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              body: params.body.trim(),
              health: params.health,
            }

          case 'linear_list_project_updates':
            if (!effectiveProjectId) {
              throw new Error('Project ID is required.')
            }
            return {
              ...baseParams,
              projectId: effectiveProjectId,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_list_notifications':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_update_notification':
            if (!params.notificationId?.trim()) {
              throw new Error('Notification ID is required.')
            }
            // On a tool call with no Mark as Read setting, the model's readAt decides.
            if (isToolCall(context) && isBlank(params.markAsRead)) {
              return { ...baseParams, notificationId: params.notificationId.trim() }
            }
            return {
              ...baseParams,
              notificationId: params.notificationId.trim(),
              readAt: params.markAsRead ? new Date().toISOString() : null,
            }

          case 'linear_create_customer': {
            const name = trimmedText(fieldOr(params.customerName, params.name))
            if (!name) {
              throw new Error('Customer name is required.')
            }
            return {
              ...baseParams,
              name,
              ...customerDetails(),
              ...filterUndefined({
                statusId: trimmedText(params.customerStatusId),
                tierId: trimmedText(params.customerTierId),
              }),
            }
          }

          case 'linear_list_customers':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
              includeArchived: params.includeArchived ?? false,
            }

          case 'linear_create_customer_request': {
            const issueId = trimmedText(fieldOr(params.linkedIssueId, params.issueId))
            if (!params.customerId?.trim()) {
              throw new Error('Customer ID is required.')
            }
            if (!issueId) {
              throw new Error(
                'Link to Issue is required: Linear needs an issue for every customer request created through its API.'
              )
            }
            return {
              ...baseParams,
              customerId: params.customerId.trim(),
              body: trimmedText(fieldOr(params.requestBody, params.body)),
              priority:
                optionalNumber(fieldOr(params.customerRequestPriority, params.priority)) ?? 0,
              issueId,
            }
          }

          case 'linear_update_customer_request':
            if (!params.customerNeedId?.trim()) {
              throw new Error('Customer Request ID is required.')
            }
            return {
              ...baseParams,
              customerNeedId: params.customerNeedId.trim(),
              customerId: params.customerId?.trim(),
              body: trimmedText(fieldOr(params.requestBody, params.body)),
              priority: optionalNumber(fieldOr(params.customerRequestPriority, params.priority)),
              issueId: trimmedText(fieldOr(params.linkedIssueId, params.issueId)),
            }

          case 'linear_list_customer_requests':
            return {
              ...baseParams,
              customerId: textOr(params.filterCustomerId, params.customerId),
              issueId: textOr(params.filterIssueId, params.issueId),
              projectId: textOr(params.filterProjectId, params.projectId),
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
              includeArchived: params.includeArchived ?? false,
            }

          case 'linear_get_customer':
          case 'linear_delete_customer': {
            const customerId = trimmedText(fieldOr(params.customerIdTarget, params.customerId))
            if (!customerId) {
              throw new Error('Customer ID is required.')
            }
            return {
              ...baseParams,
              customerId,
            }
          }

          case 'linear_update_customer': {
            const customerId = trimmedText(fieldOr(params.customerIdTarget, params.customerId))
            if (!customerId) {
              throw new Error('Customer ID is required.')
            }
            return {
              ...baseParams,
              customerId,
              name: trimmedText(fieldOr(params.customerName, params.name)),
              ...customerDetails(),
              statusId: trimmedText(params.customerStatusId) ?? trimmedText(params.statusId),
              tierId: trimmedText(params.customerTierId) ?? trimmedText(params.tierId),
            }
          }

          case 'linear_merge_customers':
            if (!params.sourceCustomerId?.trim() || !params.targetCustomerId?.trim()) {
              throw new Error('Both source and target customer IDs are required.')
            }
            return {
              ...baseParams,
              sourceCustomerId: params.sourceCustomerId.trim(),
              targetCustomerId: params.targetCustomerId.trim(),
            }

          case 'linear_create_customer_status': {
            const name = trimmedText(fieldOr(params.statusName, params.name))
            const color = trimmedText(fieldOr(params.statusColor, params.color))
            if (!name || !color) {
              throw new Error('Status name and color are required.')
            }
            return {
              ...baseParams,
              ...filterUndefined({ position: optionalNumber(params.newPosition) }),
              name,
              color,
              description: trimmedText(fieldOr(params.statusDescription, params.description)),
              displayName: trimmedText(fieldOr(params.statusDisplayName, params.displayName)),
            }
          }

          case 'linear_update_customer_status':
            if (!params.statusId?.trim()) {
              throw new Error('Status ID is required.')
            }
            return {
              ...baseParams,
              ...filterUndefined({ position: optionalNumber(params.newPosition) }),
              statusId: params.statusId.trim(),
              name:
                trimmedText(params.newName) ?? trimmedText(fieldOr(params.statusName, params.name)),
              color:
                trimmedText(params.newColor) ??
                trimmedText(fieldOr(params.statusColor, params.color)),
              description: trimmedText(fieldOr(params.statusDescription, params.description)),
              displayName: trimmedText(fieldOr(params.statusDisplayName, params.displayName)),
            }

          case 'linear_delete_customer_status':
            if (!params.statusId?.trim()) {
              throw new Error('Status ID is required.')
            }
            return {
              ...baseParams,
              statusId: params.statusId.trim(),
            }

          case 'linear_list_customer_statuses':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_create_customer_tier': {
            const name = trimmedText(fieldOr(params.tierName, params.name))
            const color = trimmedText(fieldOr(params.statusColor, params.color))
            if (!name || !color) {
              throw new Error('Tier name and color are required.')
            }
            return {
              ...baseParams,
              ...filterUndefined({ position: optionalNumber(params.newPosition) }),
              name,
              displayName: trimmedText(fieldOr(params.tierDisplayName, params.displayName)) || name,
              color,
              description: trimmedText(fieldOr(params.tierDescription, params.description)),
            }
          }

          case 'linear_update_customer_tier':
            if (!params.tierId?.trim()) {
              throw new Error('Tier ID is required.')
            }
            return {
              ...baseParams,
              ...filterUndefined({ position: optionalNumber(params.newPosition) }),
              tierId: params.tierId.trim(),
              name:
                trimmedText(params.newName) ?? trimmedText(fieldOr(params.tierName, params.name)),
              displayName: trimmedText(fieldOr(params.tierDisplayName, params.displayName)),
              color:
                trimmedText(params.newColor) ??
                trimmedText(fieldOr(params.statusColor, params.color)),
              description: trimmedText(fieldOr(params.tierDescription, params.description)),
            }

          case 'linear_delete_customer_tier':
            if (!params.tierId?.trim()) {
              throw new Error('Tier ID is required.')
            }
            return {
              ...baseParams,
              tierId: params.tierId.trim(),
            }

          case 'linear_list_customer_tiers':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_delete_project':
            if (!effectiveProjectId) {
              throw new Error('Project ID is required.')
            }
            return {
              ...baseParams,
              projectId: effectiveProjectId,
            }

          case 'linear_create_project_label': {
            const name = trimmedText(fieldOr(params.projectLabelName, params.name))
            if (!name) {
              throw new Error('Project label name is required.')
            }
            return {
              ...baseParams,
              name,
              description: trimmedText(fieldOr(params.projectLabelDescription, params.description)),
              color: trimmedText(fieldOr(params.statusColor, params.color)),
              isGroup: isBlank(params.projectLabelIsGroup)
                ? (parseOptionalBooleanInput(toolCallArg(context, params.isGroup)) ?? false)
                : params.projectLabelIsGroup === 'true',
              parentId: trimmedText(fieldOr(params.projectLabelParentId, params.parentId)),
            }
          }

          case 'linear_update_project_label': {
            const labelId = trimmedText(fieldOr(params.projectLabelId, params.labelId))
            if (!labelId) {
              throw new Error('Project label ID is required.')
            }
            return {
              ...baseParams,
              labelId,
              name: trimmedText(fieldOr(params.projectLabelName, params.name)),
              description: trimmedText(fieldOr(params.projectLabelDescription, params.description)),
              color:
                trimmedText(params.newColor) ??
                trimmedText(fieldOr(params.statusColor, params.color)),
            }
          }

          case 'linear_delete_project_label': {
            const labelId = trimmedText(fieldOr(params.projectLabelId, params.labelId))
            if (!labelId) {
              throw new Error('Project label ID is required.')
            }
            return {
              ...baseParams,
              labelId,
            }
          }

          case 'linear_list_project_labels':
            return {
              ...baseParams,
              projectId: effectiveProjectId || undefined,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_add_label_to_project':
          case 'linear_remove_label_from_project': {
            const projectId = trimmedText(fieldOr(params.projectIdForMilestone, params.projectId))
            const labelId = trimmedText(fieldOr(params.projectLabelId, params.labelId))
            if (!projectId || !labelId) {
              throw new Error('Project ID and label ID are required.')
            }
            return {
              ...baseParams,
              projectId,
              labelId,
            }
          }

          case 'linear_create_project_milestone': {
            const projectId = trimmedText(fieldOr(params.projectIdForMilestone, params.projectId))
            const name = trimmedText(fieldOr(params.milestoneName, params.name))
            if (!projectId || !name) {
              throw new Error('Project ID and milestone name are required.')
            }
            return {
              ...baseParams,
              projectId,
              name,
              description: trimmedText(fieldOr(params.milestoneDescription, params.description)),
              targetDate: trimmedText(fieldOr(params.milestoneTargetDate, params.targetDate)),
            }
          }

          case 'linear_update_project_milestone':
            if (!params.milestoneId?.trim()) {
              throw new Error('Milestone ID is required.')
            }
            return {
              ...baseParams,
              milestoneId: params.milestoneId.trim(),
              name:
                trimmedText(params.newName) ??
                trimmedText(fieldOr(params.milestoneName, params.name)),
              description: trimmedText(fieldOr(params.milestoneDescription, params.description)),
              targetDate: trimmedText(fieldOr(params.milestoneTargetDate, params.targetDate)),
            }

          case 'linear_delete_project_milestone':
            if (!params.milestoneId?.trim()) {
              throw new Error('Milestone ID is required.')
            }
            return {
              ...baseParams,
              milestoneId: params.milestoneId.trim(),
            }

          case 'linear_list_project_milestones': {
            const projectId = trimmedText(fieldOr(params.projectIdForMilestone, params.projectId))
            if (!projectId) {
              throw new Error('Project ID is required.')
            }
            return {
              ...baseParams,
              projectId,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }
          }

          case 'linear_create_project_status': {
            const name = trimmedText(fieldOr(params.projectStatusName, params.name))
            const type = trimmedText(fieldOr(params.projectStatusType, params.type))
            const color = trimmedText(fieldOr(params.statusColor, params.color))
            const positionInput = fieldOr(params.projectStatusPosition, params.position)
            const position =
              typeof positionInput === 'number'
                ? positionInput
                : typeof positionInput === 'string' && positionInput.trim()
                  ? Number.parseFloat(positionInput.trim())
                  : undefined
            if (!name || !type || !color || position === undefined) {
              throw new Error('Project status name, type, color, and position are required.')
            }
            return {
              ...baseParams,
              name,
              type,
              color,
              position,
              description: trimmedText(
                fieldOr(params.projectStatusDescription, params.description)
              ),
              indefinite: isBlank(params.projectStatusIndefinite)
                ? (parseOptionalBooleanInput(toolCallArg(context, params.indefinite)) ?? false)
                : params.projectStatusIndefinite === 'true',
            }
          }

          case 'linear_update_project_status': {
            const statusId = trimmedText(fieldOr(params.projectStatusId, params.statusId))
            if (!statusId) {
              throw new Error('Project status ID is required.')
            }
            return {
              ...baseParams,
              ...filterUndefined({ position: optionalNumber(params.newPosition) }),
              statusId,
              name:
                trimmedText(params.newName) ??
                trimmedText(fieldOr(params.projectStatusName, params.name)),
              color:
                trimmedText(params.newColor) ??
                trimmedText(fieldOr(params.statusColor, params.color)),
              description: trimmedText(
                fieldOr(params.projectStatusDescription, params.description)
              ),
              indefinite: params.projectStatusIndefinite
                ? params.projectStatusIndefinite === 'true'
                : parseOptionalBooleanInput(toolCallArg(context, params.indefinite)),
            }
          }

          case 'linear_delete_project_status': {
            const statusId = trimmedText(fieldOr(params.projectStatusId, params.statusId))
            if (!statusId) {
              throw new Error('Project status ID is required.')
            }
            return {
              ...baseParams,
              statusId,
            }
          }

          case 'linear_list_project_statuses':
            return {
              ...baseParams,
              first: params.first ? Number(params.first) : undefined,
              after: params.after?.trim() || undefined,
            }

          case 'linear_list_documents':
          case 'linear_search_documents':
          case 'linear_search_projects':
            return {
              ...baseParams,
              ...pagination(),
              teamId: effectiveTeamId || undefined,
              projectId: effectiveProjectId || undefined,
            }

          case 'linear_create_document':
            return {
              ...baseParams,
              teamId: effectiveTeamId || undefined,
              projectId: effectiveProjectId || undefined,
              title: textOr(params.documentTitle, params.title),
              content: textOr(params.documentContent, params.content),
              icon: textOr(params.documentIcon, params.icon),
              issueId: textOr(params.documentIssueId, params.issueId),
              releaseId: textOr(params.documentReleaseId, params.releaseId),
            }

          case 'linear_update_document':
            return {
              ...baseParams,
              title: textOr(params.documentTitle, params.title),
              content: textOr(params.documentContent, params.content),
              icon: textOr(params.documentIcon, params.icon),
            }

          case 'linear_list_initiatives':
            return {
              ...baseParams,
              ...pagination(),
              status: textOr(params.initiativeStatus, params.status),
            }

          case 'linear_create_initiative':
          case 'linear_update_initiative':
            return { ...baseParams, ...initiativeDetails() }

          case 'linear_unarchive_project':
          case 'linear_add_project_to_initiative':
            return { ...baseParams, projectId: effectiveProjectId }

          case 'linear_list_project_initiatives':
            return { ...baseParams, ...pagination(), projectId: effectiveProjectId }

          case 'linear_batch_create_issues':
            return {
              ...baseParams,
              teamId: effectiveTeamId || undefined,
              issues: fieldOr(params.batchIssues, params.issues),
            }

          case 'linear_batch_update_issues':
            return {
              ...baseParams,
              issueIds: idsOr(params.batchIssueIds, params.issueIds),
              title: toolCallArg(context, params.title),
              description: toolCallArg(context, params.description),
              priority: optionalNumber(params.priority),
              estimate: optionalNumber(params.estimate),
              labelIds: idsOr(params.issueLabelIds, params.labelIds),
              cycleId: textOr(params.issueCycleId, params.cycleId),
              parentId: textOr(params.parentIssueId, params.parentId),
              dueDate: trimmedText(params.dueDate),
              projectId: textOr(params.issueProjectId, params.projectId),
              addedLabelIds: idList(params.addedLabelIds),
              removedLabelIds: idList(params.removedLabelIds),
              addedReleaseIds: idList(params.addedReleaseIds),
              removedReleaseIds: idList(params.removedReleaseIds),
            }

          case 'linear_create_reaction': {
            const reactionTargetId = trimmedText(params.reactionTargetId)
            // A tool call can name the target with the tool's own params instead.
            if (!reactionTargetId && isToolCall(context)) return baseParams
            return {
              ...baseParams,
              issueId: undefined,
              commentId: undefined,
              projectUpdateId: undefined,
              initiativeUpdateId: undefined,
              [`${params.reactionTargetType || 'issue'}Id`]: reactionTargetId,
            }
          }

          case 'linear_find_attachments_by_url':
            return { ...baseParams, ...pagination(), url: textOr(params.linkUrl, params.url) }

          case 'linear_link_url':
          case 'linear_link_slack_message':
            return {
              ...baseParams,
              url: textOr(params.linkUrl, params.url),
              title: textOr(params.linkTitle, params.title),
            }

          case 'linear_update_cycle':
            return {
              ...baseParams,
              name: textOr(params.cycleName, params.name),
              description: textOr(params.cycleDescription, params.description),
              startsAt: textOr(params.cycleStartsAt, params.startsAt),
              endsAt: textOr(params.cycleEndsAt, params.endsAt),
            }

          case 'linear_update_project_update':
            return { ...baseParams, health: textOr(params.updateHealth, params.health) }

          case 'linear_get_team':
            return { ...baseParams, teamId: effectiveTeamId }

          case 'linear_list_team_members':
            return { ...baseParams, ...pagination(), teamId: effectiveTeamId }

          case 'linear_upsert_customer':
            return {
              ...baseParams,
              ...customerDetails(),
              name: textOr(params.customerName, params.name),
              externalId: textOr(params.customerExternalId, params.externalId),
              domains: idsOr(params.customerDomains, params.domains),
              statusId: textOr(params.customerStatusId, params.statusId),
              tierId: textOr(params.customerTierId, params.tierId),
            }

          case 'linear_list_templates':
            return { ...baseParams, ...pagination(), teamId: effectiveTeamId || undefined }

          case 'linear_list_initiative_updates':
          case 'linear_list_issue_history':
          case 'linear_list_custom_views':
          case 'linear_list_custom_view_issues':
          case 'linear_list_release_pipelines':
            return { ...baseParams, ...pagination() }

          case 'linear_list_releases':
            return {
              ...baseParams,
              ...pagination(),
              stageType: textOr(params.releaseStageType, params.stageType),
            }

          case 'linear_create_release':
          case 'linear_update_release':
            return { ...baseParams, ...releaseDetails() }

          default:
            return baseParams
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Linear access token' },
    teamId: { type: 'string', description: 'Linear team identifier (canonical param)' },
    projectId: { type: 'string', description: 'Linear project identifier (canonical param)' },
    issueId: { type: 'string', description: 'Issue identifier' },
    title: { type: 'string', description: 'Title' },
    description: { type: 'string', description: 'Description' },
    body: { type: 'string', description: 'Comment or update body' },
    commentId: { type: 'string', description: 'Comment identifier' },
    labelId: { type: 'string', description: 'Label identifier' },
    name: { type: 'string', description: 'Name field' },
    color: { type: 'string', description: 'Color in hex format' },
    stateId: { type: 'string', description: 'Workflow state identifier' },
    assigneeId: { type: 'string', description: 'Assignee user identifier' },
    priority: { type: 'string', description: 'Priority level' },
    customerRequestPriority: { type: 'string', description: 'Customer request urgency level' },
    estimate: { type: 'string', description: 'Estimate points' },
    query: { type: 'string', description: 'Search query' },
    includeArchived: { type: 'boolean', description: 'Include archived items' },
    labelIds: { type: 'array', description: 'Array of label IDs to filter by' },
    createdAfter: {
      type: 'string',
      description: 'Filter issues created after this date (ISO 8601)',
    },
    updatedAfter: {
      type: 'string',
      description: 'Filter issues updated after this date (ISO 8601)',
    },
    orderBy: { type: 'string', description: 'Sort order: createdAt or updatedAt' },
    cycleId: { type: 'string', description: 'Cycle identifier' },
    startDate: { type: 'string', description: 'Start date' },
    endDate: { type: 'string', description: 'End date' },
    targetDate: { type: 'string', description: 'Target date' },
    url: { type: 'string', description: 'URL' },
    file: { type: 'json', description: 'File to attach (canonical param)' },
    attachmentTitle: { type: 'string', description: 'Attachment title' },
    attachmentId: { type: 'string', description: 'Attachment identifier' },
    relationType: { type: 'string', description: 'Relation type' },
    relatedIssueId: { type: 'string', description: 'Related issue identifier' },
    relationId: { type: 'string', description: 'Relation identifier' },
    favoriteType: { type: 'string', description: 'Favorite type' },
    favoriteTargetId: { type: 'string', description: 'Favorite target identifier' },
    health: { type: 'string', description: 'Project health status' },
    notificationId: { type: 'string', description: 'Notification identifier' },
    markAsRead: { type: 'boolean', description: 'Mark as read flag' },
    workflowType: { type: 'string', description: 'Workflow state type' },
    leadId: { type: 'string', description: 'Project lead identifier' },
    projectState: { type: 'string', description: 'Project state' },
    first: { type: 'number', description: 'Number of items to return for pagination' },
    after: { type: 'string', description: 'Cursor for pagination' },
    customerName: { type: 'string', description: 'Customer name' },
    customerDomains: { type: 'string', description: 'Customer domains (comma-separated)' },
    customerId: { type: 'string', description: 'Customer identifier' },
    customerNeedId: { type: 'string', description: 'Customer request identifier' },
    requestBody: { type: 'string', description: 'Customer request description' },
    linkedIssueId: { type: 'string', description: 'Issue ID to link to customer request' },
    customerIdTarget: { type: 'string', description: 'Customer ID for operations' },
    sourceCustomerId: { type: 'string', description: 'Source customer ID for merge' },
    targetCustomerId: { type: 'string', description: 'Target customer ID for merge' },
    customerExternalIds: { type: 'string', description: 'Customer external IDs (comma-separated)' },
    customerLogoUrl: { type: 'string', description: 'Customer logo URL' },
    customerOwnerId: { type: 'string', description: 'Customer owner user ID' },
    customerRevenue: { type: 'number', description: 'Customer annual revenue' },
    customerSize: { type: 'number', description: 'Customer organization size' },
    statusId: { type: 'string', description: 'Status identifier' },
    statusName: { type: 'string', description: 'Status name' },
    statusColor: { type: 'string', description: 'Status color in hex format' },
    statusDescription: { type: 'string', description: 'Status description' },
    statusDisplayName: { type: 'string', description: 'Status display name' },
    tierId: { type: 'string', description: 'Tier identifier' },
    tierName: { type: 'string', description: 'Tier name' },
    tierDisplayName: { type: 'string', description: 'Tier display name' },
    tierDescription: { type: 'string', description: 'Tier description' },
    projectLabelId: { type: 'string', description: 'Project label identifier' },
    projectLabelName: { type: 'string', description: 'Project label name' },
    projectLabelDescription: { type: 'string', description: 'Project label description' },
    projectLabelIsGroup: { type: 'string', description: 'Whether label is a group (true/false)' },
    projectLabelParentId: {
      type: 'string',
      description: 'Parent label ID for hierarchical labels',
    },
    projectIdForMilestone: { type: 'string', description: 'Project ID for milestone operations' },
    milestoneId: { type: 'string', description: 'Milestone identifier' },
    milestoneName: { type: 'string', description: 'Milestone name' },
    milestoneDescription: { type: 'string', description: 'Milestone description' },
    milestoneTargetDate: { type: 'string', description: 'Milestone target date (YYYY-MM-DD)' },
    projectStatusId: { type: 'string', description: 'Project status identifier' },
    projectUpdateStatusId: {
      type: 'string',
      description: 'Project status ID to move the project to on Update Project',
    },
    projectStatusName: { type: 'string', description: 'Project status name' },
    projectStatusDescription: { type: 'string', description: 'Project status description' },
    projectStatusIndefinite: {
      type: 'string',
      description: 'Whether status can persist indefinitely (true/false)',
    },
    issueStateId: { type: 'string', description: 'Workflow state ID for a new issue' },
    issueProjectId: { type: 'string', description: 'Project ID to move the issue to' },
    issueLabelIds: {
      type: 'string',
      description: 'Label IDs to set on the issue (comma-separated)',
    },
    addedLabelIds: { type: 'string', description: 'Label IDs to add (comma-separated)' },
    removedLabelIds: { type: 'string', description: 'Label IDs to remove (comma-separated)' },
    issueCycleId: { type: 'string', description: 'Cycle ID for the issue' },
    parentIssueId: { type: 'string', description: 'Parent Issue ID' },
    dueDate: { type: 'string', description: 'Issue due date (YYYY-MM-DD)' },
    projectMilestoneId: { type: 'string', description: 'Project Milestone ID' },
    subscriberIds: { type: 'string', description: 'User IDs to subscribe (comma-separated)' },
    delegateId: { type: 'string', description: 'Agent user ID to delegate the issue to' },
    templateId: { type: 'string', description: 'Issue template ID' },
    releaseIds: { type: 'string', description: 'Release IDs for the issue (comma-separated)' },
    addedReleaseIds: { type: 'string', description: 'Release IDs to add (comma-separated)' },
    removedReleaseIds: { type: 'string', description: 'Release IDs to remove (comma-separated)' },
    snoozedUntilAt: { type: 'string', description: 'Hide from triage until (ISO 8601)' },
    moveToTeamId: { type: 'string', description: 'Team ID to move the issue to' },
    batchIssueIds: { type: 'string', description: 'Issue IDs to update (comma-separated)' },
    batchIssues: { type: 'json', description: 'JSON array of issues to create' },
    branchName: { type: 'string', description: 'Git branch name' },
    subscriberId: { type: 'string', description: 'User ID to subscribe or unsubscribe' },
    filterAssigneeId: { type: 'string', description: 'Assignee user ID to filter by' },
    filterCreatorId: { type: 'string', description: 'Creator user ID to filter by' },
    filterStateId: { type: 'string', description: 'Workflow state ID to filter by' },
    filterStateType: { type: 'string', description: 'Workflow state type to filter by' },
    filterPriority: { type: 'string', description: 'Priority to filter by' },
    filterCycleId: { type: 'string', description: 'Cycle ID to filter by' },
    filterParentId: { type: 'string', description: 'Parent issue ID to filter by' },
    filterCompletedAfter: {
      type: 'string',
      description: 'Filter issues completed after this date (ISO 8601)',
    },
    filterDueBefore: { type: 'string', description: 'Filter issues due on or before this date' },
    nameFilter: { type: 'string', description: 'Only return items whose name contains this text' },
    includeDisabled: { type: 'boolean', description: 'Include Disabled Users' },
    filterCustomerId: { type: 'string', description: 'Customer ID to filter requests by' },
    filterIssueId: { type: 'string', description: 'Issue ID to filter requests by' },
    filterProjectId: { type: 'string', description: 'Project ID to filter requests by' },
    parentCommentId: { type: 'string', description: 'Root comment ID to reply to' },
    resolvingCommentId: {
      type: 'string',
      description: 'Reply comment ID that resolves the thread',
    },
    emoji: { type: 'string', description: 'Emoji name or Unicode emoji' },
    reactionTargetType: { type: 'string', description: 'Reaction target type' },
    reactionTargetId: { type: 'string', description: 'Reaction target ID' },
    reactionId: { type: 'string', description: 'Reaction ID' },
    attachmentSubtitle: { type: 'string', description: 'Attachment subtitle' },
    linkUrl: { type: 'string', description: 'URL to link or look up' },
    linkTitle: { type: 'string', description: 'Link title' },
    syncToCommentThread: {
      type: 'boolean',
      description: 'Sync the Slack thread with an issue comment thread',
    },
    documentId: { type: 'string', description: 'Document ID' },
    documentTitle: { type: 'string', description: 'Document title' },
    documentContent: { type: 'string', description: 'Document content (Markdown)' },
    documentIcon: { type: 'string', description: 'Document icon' },
    documentIssueId: { type: 'string', description: 'Issue ID to create the document in' },
    documentReleaseId: { type: 'string', description: 'Release ID to create the document in' },
    parentDocumentId: { type: 'string', description: 'Parent Document ID' },
    moveToProjectId: { type: 'string', description: 'Project ID to move the document to' },
    initiativeId: { type: 'string', description: 'Initiative ID' },
    initiativeName: { type: 'string', description: 'Initiative name' },
    initiativeDescription: { type: 'string', description: 'Short initiative summary' },
    initiativeContent: { type: 'string', description: 'Full initiative overview (Markdown)' },
    initiativeStatus: { type: 'string', description: 'Initiative status' },
    initiativeOwnerId: { type: 'string', description: 'Initiative owner user ID' },
    initiativePriority: { type: 'string', description: 'Initiative priority' },
    initiativeTargetDate: { type: 'string', description: 'Initiative target date (YYYY-MM-DD)' },
    initiativeLinkId: {
      type: 'string',
      description: 'Link ID between a project and an initiative',
    },
    cycleName: { type: 'string', description: 'Cycle name' },
    cycleDescription: { type: 'string', description: 'Cycle description' },
    cycleStartsAt: { type: 'string', description: 'Cycle start time (ISO 8601)' },
    cycleEndsAt: { type: 'string', description: 'Cycle end time (ISO 8601)' },
    projectContent: { type: 'string', description: 'Full project overview (Markdown)' },
    projectMemberIds: { type: 'string', description: 'Project member user IDs (comma-separated)' },
    projectLabelIdList: { type: 'string', description: 'Project label IDs (comma-separated)' },
    initialProjectStatusId: { type: 'string', description: 'Project status ID for a new project' },
    projectStartDate: { type: 'string', description: 'New project start date (YYYY-MM-DD)' },
    projectPriority: { type: 'string', description: 'New project priority' },
    projectUpdateId: { type: 'string', description: 'Project Update ID' },
    updateHealth: { type: 'string', description: 'New project update health' },
    userId: { type: 'string', description: 'User ID' },
    customerExternalId: { type: 'string', description: 'External ID used to find the customer' },
    customerStatusId: { type: 'string', description: 'Customer Status ID' },
    customerTierId: { type: 'string', description: 'Customer Tier ID' },
    keepAttachment: {
      type: 'boolean',
      description: 'Keep the source attachment of the deleted request',
    },
    newName: { type: 'string', description: 'New Name' },
    newColor: { type: 'string', description: 'New color (hex)' },
    newPosition: { type: 'string', description: 'Position in the list' },
    labelTeamId: { type: 'string', description: 'Team ID for a new label' },
    itemDescription: { type: 'string', description: 'Label or workflow state description' },
    favoriteId: { type: 'string', description: 'Favorite ID' },
    customViewId: { type: 'string', description: 'Custom View ID' },
    templateType: { type: 'string', description: 'Template Type' },
    pipelineId: { type: 'string', description: 'Release Pipeline ID' },
    releaseId: { type: 'string', description: 'Release ID' },
    releaseName: { type: 'string', description: 'Release name' },
    releaseVersion: { type: 'string', description: 'Release version' },
    releaseDescription: { type: 'string', description: 'Release description' },
    releaseStageType: { type: 'string', description: 'Release stage type to filter by' },
    releaseStageId: { type: 'string', description: 'Release stage ID' },
    releaseCommitSha: { type: 'string', description: 'Release commit SHA' },
    releaseStartDate: { type: 'string', description: 'Planned release start date' },
    releaseTargetDate: { type: 'string', description: 'Planned release completion date' },
  },
  outputs: {
    issues: { type: 'json', description: 'Issues list' },
    issue: { type: 'json', description: 'Single issue data' },
    issueId: { type: 'string', description: 'Issue ID for operations' },
    comment: { type: 'json', description: 'Comment data' },
    comments: { type: 'json', description: 'Comments list' },
    project: { type: 'json', description: 'Project data' },
    projects: { type: 'json', description: 'Projects list' },
    projectId: { type: 'string', description: 'Project ID for operations' },
    users: { type: 'json', description: 'Users list' },
    teams: { type: 'json', description: 'Teams list' },
    user: { type: 'json', description: 'User data' },
    viewer: { type: 'json', description: 'Current user data' },
    label: { type: 'json', description: 'Label data' },
    labels: { type: 'json', description: 'Labels list' },
    labelId: { type: 'string', description: 'Label ID for operations' },
    state: { type: 'json', description: 'Workflow state data' },
    states: { type: 'json', description: 'Workflow states list' },
    cycle: { type: 'json', description: 'Cycle data' },
    cycles: { type: 'json', description: 'Cycles list' },
    attachment: { type: 'json', description: 'Attachment data' },
    attachments: { type: 'json', description: 'Attachments list' },
    relation: { type: 'json', description: 'Issue relation data' },
    relations: { type: 'json', description: 'Issue relations list' },
    favorite: { type: 'json', description: 'Favorite data' },
    favorites: { type: 'json', description: 'Favorites list' },
    update: { type: 'json', description: 'Project update data' },
    updates: { type: 'json', description: 'Project updates list' },
    notification: { type: 'json', description: 'Notification data' },
    notifications: { type: 'json', description: 'Notifications list' },
    customer: { type: 'json', description: 'Customer data' },
    customers: { type: 'json', description: 'Customers list' },
    customerNeed: { type: 'json', description: 'Customer request data' },
    customerNeeds: { type: 'json', description: 'Customer requests list' },
    customerStatus: { type: 'json', description: 'Customer status data' },
    customerStatuses: { type: 'json', description: 'Customer statuses list' },
    customerTier: { type: 'json', description: 'Customer tier data' },
    customerTiers: { type: 'json', description: 'Customer tiers list' },
    projectLabel: { type: 'json', description: 'Project label data' },
    projectLabels: { type: 'json', description: 'Project labels list' },
    projectMilestone: { type: 'json', description: 'Project milestone data' },
    projectMilestones: { type: 'json', description: 'Project milestones list' },
    projectStatus: { type: 'json', description: 'Project status data' },
    projectStatuses: { type: 'json', description: 'Project statuses list' },
    document: {
      type: 'json',
      description: 'Document (id, title, content, url, project, team, issue)',
    },
    documents: { type: 'json', description: 'Documents [{id, title, url, project, team, issue}]' },
    documentId: { type: 'string', description: 'ID of the deleted document' },
    initiative: {
      type: 'json',
      description: 'Initiative (id, name, description, status, health, targetDate, url, owner)',
    },
    initiatives: {
      type: 'json',
      description: 'Initiatives [{id, name, status, health, targetDate, url, owner}]',
    },
    initiativeId: { type: 'string', description: 'ID of the archived initiative' },
    initiativeLink: {
      type: 'json',
      description: 'Link between a project and an initiative (id, initiative)',
    },
    initiativeLinks: {
      type: 'json',
      description: 'Initiatives a project belongs to [{id, initiative}]',
    },
    initiativeLinkId: { type: 'string', description: 'ID of the removed initiative link' },
    history: {
      type: 'json',
      description: 'Issue history [{id, createdAt, actor, fromState, toState, ...}]',
    },
    reaction: { type: 'json', description: 'Reaction (id, emoji, createdAt, user)' },
    reactionId: { type: 'string', description: 'ID of the removed reaction' },
    team: {
      type: 'json',
      description: 'Team (id, name, key, timezone, activeCycle, defaultIssueState)',
    },
    workspace: { type: 'json', description: 'Workspace (id, name, urlKey, userCount)' },
    customerNeedId: { type: 'string', description: 'ID of the deleted customer request' },
    favoriteId: { type: 'string', description: 'ID of the removed favorite' },
    customViews: {
      type: 'json',
      description: 'Custom views [{id, name, modelName, shared, owner, team}]',
    },
    templates: { type: 'json', description: 'Templates [{id, name, type, team}]' },
    release: {
      type: 'json',
      description: 'Release (id, name, version, url, stage, pipeline, issues)',
    },
    releases: { type: 'json', description: 'Releases [{id, name, version, url, stage, pipeline}]' },
    hasNextPage: { type: 'boolean', description: 'Whether Read Issues has more results' },
    endCursor: { type: 'string', description: 'Cursor for the next page of Read Issues' },
    releasePipelines: { type: 'json', description: 'Release pipelines [{id, name, type, stages}]' },
    pageInfo: {
      type: 'json',
      description: 'Pagination information (hasNextPage, endCursor) for list operations',
    },
    success: { type: 'boolean', description: 'Operation success status' },
    action: { type: 'string', description: 'Webhook action (create, update, remove)' },
    type: {
      type: 'string',
      description: 'Entity type from webhook (Issue, Comment, Project, etc.)',
    },
    webhookId: { type: 'string', description: 'Webhook identifier' },
    webhookTimestamp: { type: 'number', description: 'Webhook timestamp in milliseconds' },
    organizationId: { type: 'string', description: 'Organization identifier' },
    createdAt: { type: 'string', description: 'Event creation timestamp' },
    actor: { type: 'json', description: 'User who triggered the event' },
    data: { type: 'json', description: 'Complete entity data from webhook' },
    updatedFrom: {
      type: 'json',
      description: 'Previous values for changed fields (update events only)',
    },
  },
  triggers: {
    enabled: true,
    available: [
      'linear_issue_created',
      'linear_issue_updated',
      'linear_issue_removed',
      'linear_comment_created',
      'linear_comment_updated',
      'linear_project_created',
      'linear_project_updated',
      'linear_cycle_created',
      'linear_cycle_updated',
      'linear_label_created',
      'linear_label_updated',
      'linear_project_update_created',
      'linear_customer_request_created',
      'linear_customer_request_updated',
      'linear_webhook',
    ],
  },
}

/**
 * Linear V2 Block
 *
 * Uses automatic webhook registration via the Linear GraphQL API.
 * Inherits all tool operations from the legacy block.
 */
export const LinearV2Block: BlockConfig = {
  ...LinearBlock,
  sunset: undefined,
  type: 'linear_v2',
  name: 'Linear',
  hideFromToolbar: false,
  canvasPresentation: {
    ...LinearBlock.canvasPresentation,
    defaultTitle: 'Linear',
    triggerSentences: {
      default: [
        'Run on',
        { field: 'selectedTriggerId', core: true },
        { text: 'in team', field: 'teamId' },
      ],
    },
  },
  subBlocks: [
    ...LinearBlock.subBlocks.filter(
      (sb) =>
        !sb.id?.startsWith('webhookUrlDisplay') &&
        !sb.id?.startsWith('webhookSecret') &&
        !sb.id?.startsWith('triggerInstructions') &&
        !sb.id?.startsWith('selectedTriggerId')
    ),
    ...getTrigger('linear_issue_created_v2').subBlocks,
    ...getTrigger('linear_issue_updated_v2').subBlocks,
    ...getTrigger('linear_issue_removed_v2').subBlocks,
    ...getTrigger('linear_comment_created_v2').subBlocks,
    ...getTrigger('linear_comment_updated_v2').subBlocks,
    ...getTrigger('linear_project_created_v2').subBlocks,
    ...getTrigger('linear_project_updated_v2').subBlocks,
    ...getTrigger('linear_cycle_created_v2').subBlocks,
    ...getTrigger('linear_cycle_updated_v2').subBlocks,
    ...getTrigger('linear_label_created_v2').subBlocks,
    ...getTrigger('linear_label_updated_v2').subBlocks,
    ...getTrigger('linear_project_update_created_v2').subBlocks,
    ...getTrigger('linear_customer_request_created_v2').subBlocks,
    ...getTrigger('linear_customer_request_updated_v2').subBlocks,
    ...getTrigger('linear_webhook_v2').subBlocks,
  ],
  triggers: {
    enabled: true,
    available: [
      'linear_issue_created_v2',
      'linear_issue_updated_v2',
      'linear_issue_removed_v2',
      'linear_comment_created_v2',
      'linear_comment_updated_v2',
      'linear_project_created_v2',
      'linear_project_updated_v2',
      'linear_cycle_created_v2',
      'linear_cycle_updated_v2',
      'linear_label_created_v2',
      'linear_label_updated_v2',
      'linear_project_update_created_v2',
      'linear_customer_request_created_v2',
      'linear_customer_request_updated_v2',
      'linear_webhook_v2',
    ],
  },
}

export const LinearBlockMeta = {
  tags: ['project-management', 'ticketing'],
  url: 'https://linear.app',
  templates: [
    {
      icon: LinearIcon,
      title: 'Linear knowledge search',
      prompt:
        'Create a knowledge base connected to my Linear workspace so all issues, comments, project updates, and decisions are automatically synced and searchable. Then build an agent I can ask things like "why did we deprioritize the mobile app?" or "what was the root cause of the checkout bug?" and get answers traced back to specific issues.',
      modules: ['knowledge-base', 'agent'],
      category: 'engineering',
      tags: ['engineering', 'research', 'product'],
    },
    {
      icon: DevinIcon,
      title: 'Linear ticket to Devin pipeline',
      prompt:
        'Create a workflow that fires when a Linear ticket gets the "devin" label, transforms the ticket description, acceptance criteria, and linked context into a Devin prompt, creates a session, and posts the session link plus an estimated completion window back on the ticket.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'agentic', 'automation'],
      alsoIntegrations: ['devin'],
    },
    {
      icon: LinearIcon,
      title: 'Meeting notes to Linear tasks',
      prompt:
        'Create a workflow that takes meeting notes or a transcript, extracts action items with owners and due dates, creates tasks in Linear or Asana for each one, and posts a summary to the relevant Slack channel.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['team', 'automation'],
      alsoIntegrations: ['asana', 'slack'],
    },

    {
      icon: LinearIcon,
      title: 'Linear issue updates in Slack',
      prompt:
        'Build a workflow that monitors Linear for new issues, assignments, and completions, and posts a formatted Slack message for each event so your team is always in the loop.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['slack'],
    },
    {
      icon: LinearIcon,
      title: 'Bug report to Linear issue',
      prompt:
        'Build a workflow that watches a Slack channel for bug reports, extracts the steps to reproduce and severity with an agent, creates a labeled Linear issue in the right team, and replies in-thread with the issue link.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'automation'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: LinearIcon,
      title: 'Linear triage labeler',
      prompt:
        'Create a workflow that on a newly created Linear issue reads the title and description, adds the right labels for type and priority, assigns it to the correct team based on the area, and comments a triage summary.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'automation', 'project-management'],
    },
    {
      icon: LinearIcon,
      title: 'Linear sprint review digest',
      prompt:
        'Build a scheduled weekly workflow that searches Linear for issues completed and still open in the active cycle, summarizes progress and blockers with an agent, logs velocity to a table, and posts a sprint review digest to Slack.',
      modules: ['scheduled', 'tables', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'reporting', 'project-management'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'create-triaged-issue',
      description:
        'Create a Linear issue in the right team with a clear title, description, priority, and labels.',
      content:
        '# Create Triaged Issue\n\nTurn a request or bug report into a well-formed Linear issue.\n\n## Steps\n1. If the team is unknown, List Teams and pick the team that owns the area.\n2. Write a concise title and a description with context, steps to reproduce, and acceptance criteria.\n3. Create Issue with the team ID, title, description, and a priority that matches severity.\n4. Optionally set Label IDs for type and area labels using IDs from List Labels.\n\n## Output\nThe created issue ID, its identifier and URL, and the team, priority, and labels applied.',
    },
    {
      name: 'triage-new-issue',
      description:
        'Read a Linear issue, apply type and priority labels, set assignee and state, and comment a triage summary.',
      content:
        '# Triage New Issue\n\nTriage an incoming Linear issue so it lands in the right place with the right metadata.\n\n## Steps\n1. Get Issue to read the title and description.\n2. Determine the issue type, priority, and owning area from the content.\n3. Add Label to Issue for type and priority, and Update Issue to set the assignee, state, and priority.\n4. Create Comment with a short triage summary explaining the classification and next step.\n\n## Output\nThe issue identifier, the labels added, the assignee and state set, and the triage comment posted.',
    },
    {
      name: 'summarize-active-cycle',
      description:
        'Pull completed and open issues in the active cycle and produce a sprint progress digest.',
      content:
        '# Summarize Active Cycle\n\nProduce a sprint review digest from the current Linear cycle.\n\n## Steps\n1. Get Active Cycle for the team to find the current cycle.\n2. Read Issues with that Cycle ID, separating completed from still-open issues.\n3. Compute counts, completion percentage, and call out blocked or at-risk issues by priority.\n4. Summarize progress, blockers, and what is likely to slip.\n\n## Output\nA digest with completed vs open counts, completion percentage, a list of blockers, and a short narrative of cycle health.',
    },
    {
      name: 'post-project-update',
      description:
        'Assess a Linear project and post a project update with a health status and progress summary.',
      content:
        '# Post Project Update\n\nWrite a stakeholder-ready project update in Linear.\n\n## Steps\n1. Get Project to read its current state, target date, and lead.\n2. Read Issues for the project to gauge progress against the milestone or target date.\n3. Decide a health status of on track, at risk, or off track based on remaining work and timeline.\n4. Create Project Update with the chosen health and a concise body covering progress, risks, and next steps.\n\n## Output\nConfirmation of the posted update, the health status chosen, and the update body.',
    },
  ],
} as const satisfies BlockMeta
