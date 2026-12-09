import { Calendar } from '@sim/emcn/icons'
import { GithubIcon } from '@/components/icons'
import type { BlockConfig, BlockMeta } from '@/blocks/types'
import { AuthMode, IntegrationType } from '@/blocks/types'
import {
  blockFieldOrToolArg,
  createVersionedToolSelector,
  failToolCallOnError,
  mapperOperation,
  parseOptionalBooleanInput,
  parseOptionalJsonInput,
  parseOptionalNumberInput,
  withSavedCredential,
} from '@/blocks/utils'
import { getTrigger } from '@/triggers'

/** Reviewers can be named individually or by team slug; either identifies the request. */
const REVIEWER_FIELD = ['reviewers', 'team_reviewers'] as const

/**
 * Block subBlock ids that differ from the tool param they feed, each scoped to
 * the operations whose tool declares that target. `sort` has two sources and
 * `title`/`description`/`state` share their names with fields on other
 * operations, so the scoping is what keeps them from colliding.
 *
 * `toBoolean` marks a dropdown feeding a boolean tool param: a dropdown stores
 * its option id, so the value arrives as the string 'true'/'false' and the
 * generic handler only JSON-parses `json`/`array` inputs. An entry whose
 * `from` equals `to` only coerces; scoping it to the operation whose subBlock
 * owns the field keeps a stale value left from another operation raw.
 */
const GITHUB_PARAM_ALIASES: ReadonlyArray<{
  from: string
  to: string
  operations: readonly string[]
  toBoolean?: true
}> = [
  {
    from: 'reaction_content',
    to: 'content',
    operations: ['github_create_issue_reaction', 'github_create_comment_reaction'],
  },
  {
    from: 'milestone_title',
    to: 'title',
    operations: ['github_create_milestone', 'github_update_milestone'],
  },
  {
    from: 'milestone_description',
    to: 'description',
    operations: ['github_create_milestone', 'github_update_milestone'],
  },
  { from: 'milestone_state', to: 'state', operations: ['github_list_milestones'] },
  { from: 'milestone_sort', to: 'sort', operations: ['github_list_milestones'] },
  { from: 'fork_name', to: 'name', operations: ['github_fork_repo'] },
  { from: 'fork_sort', to: 'sort', operations: ['github_list_forks'] },
  { from: 'gist_public', to: 'public', operations: ['github_create_gist'], toBoolean: true },
  {
    from: 'draft',
    to: 'draft',
    operations: ['github_create_pr', 'github_create_release'],
    toBoolean: true,
  },
  { from: 'prerelease', to: 'prerelease', operations: ['github_create_release'], toBoolean: true },
  {
    from: 'default_branch_only',
    to: 'default_branch_only',
    operations: ['github_fork_repo'],
    toBoolean: true,
  },
]

/**
 * Operations whose tools take no `owner`/`repo`: projects are addressed by owner
 * login or node ID, gists by gist ID, and searches by query alone.
 */
const OPERATIONS_WITHOUT_REPOSITORY = [
  'github_list_projects',
  'github_get_project',
  'github_create_project',
  'github_update_project',
  'github_delete_project',
  'github_search_code',
  'github_search_commits',
  'github_search_issues',
  'github_search_repos',
  'github_search_users',
  'github_create_gist',
  'github_get_gist',
  'github_list_gists',
  'github_update_gist',
  'github_delete_gist',
  'github_fork_gist',
  'github_star_gist',
  'github_unstar_gist',
  'github_list_org_repos',
  'github_list_my_repos',
  'github_get_authenticated_user',
  'github_get_user',
  'github_reply_review_thread',
  'github_resolve_review_thread',
]

/** The operations every version of the block offers; newer versions append their own. */
const GITHUB_OPERATIONS = [
  { label: 'Get PR details', id: 'github_pr' },
  { label: 'Create PR comment', id: 'github_comment' },
  { label: 'Get repository info', id: 'github_repo_info' },
  { label: 'Get latest commit', id: 'github_latest_commit' },
  { label: 'Create issue comment', id: 'github_issue_comment' },
  { label: 'List issue comments', id: 'github_list_issue_comments' },
  { label: 'Update comment', id: 'github_update_comment' },
  { label: 'Delete comment', id: 'github_delete_comment' },
  { label: 'List PR comments', id: 'github_list_pr_comments' },
  { label: 'Create pull request', id: 'github_create_pr' },
  { label: 'Update pull request', id: 'github_update_pr' },
  { label: 'Merge pull request', id: 'github_merge_pr' },
  { label: 'List pull requests', id: 'github_list_prs' },
  { label: 'Get PR files', id: 'github_get_pr_files' },
  { label: 'Close pull request', id: 'github_close_pr' },
  { label: 'Request PR reviewers', id: 'github_request_reviewers' },
  { label: 'Create PR review', id: 'github_create_pr_review' },
  { label: 'Get file content', id: 'github_get_file_content' },
  { label: 'Create file', id: 'github_create_file' },
  { label: 'Update file', id: 'github_update_file' },
  { label: 'Delete file', id: 'github_delete_file' },
  { label: 'Get directory tree', id: 'github_get_tree' },
  { label: 'Get README', id: 'github_get_readme' },
  { label: 'List tags', id: 'github_list_tags' },
  { label: 'List branches', id: 'github_list_branches' },
  { label: 'Get branch', id: 'github_get_branch' },
  { label: 'Create branch', id: 'github_create_branch' },
  { label: 'Delete branch', id: 'github_delete_branch' },
  { label: 'Get branch protection', id: 'github_get_branch_protection' },
  { label: 'Update branch protection', id: 'github_update_branch_protection' },
  { label: 'Create issue', id: 'github_create_issue' },
  { label: 'Update issue', id: 'github_update_issue' },
  { label: 'List issues', id: 'github_list_issues' },
  { label: 'Get issue', id: 'github_get_issue' },
  { label: 'Close issue', id: 'github_close_issue' },
  { label: 'Add issue labels', id: 'github_add_labels' },
  { label: 'Remove issue label', id: 'github_remove_label' },
  { label: 'Add issue assignees', id: 'github_add_assignees' },
  { label: 'Create release', id: 'github_create_release' },
  { label: 'Update release', id: 'github_update_release' },
  { label: 'List releases', id: 'github_list_releases' },
  { label: 'Get release', id: 'github_get_release' },
  { label: 'Get latest release', id: 'github_get_latest_release' },
  { label: 'Delete release', id: 'github_delete_release' },
  { label: 'List workflows', id: 'github_list_workflows' },
  { label: 'Get workflow', id: 'github_get_workflow' },
  { label: 'Trigger workflow', id: 'github_trigger_workflow' },
  { label: 'List workflow runs', id: 'github_list_workflow_runs' },
  { label: 'Get workflow run', id: 'github_get_workflow_run' },
  { label: 'Cancel workflow run', id: 'github_cancel_workflow_run' },
  { label: 'Rerun workflow', id: 'github_rerun_workflow' },
  { label: 'List projects', id: 'github_list_projects' },
  { label: 'Get project', id: 'github_get_project' },
  { label: 'Create project', id: 'github_create_project' },
  { label: 'Update project', id: 'github_update_project' },
  { label: 'Delete project', id: 'github_delete_project' },
  { label: 'Search code', id: 'github_search_code' },
  { label: 'Search commits', id: 'github_search_commits' },
  { label: 'Search issues', id: 'github_search_issues' },
  { label: 'Search repositories', id: 'github_search_repos' },
  { label: 'Search users', id: 'github_search_users' },
  { label: 'List commits', id: 'github_list_commits' },
  { label: 'Get commit', id: 'github_get_commit' },
  { label: 'Compare commits', id: 'github_compare_commits' },
  { label: 'Create gist', id: 'github_create_gist' },
  { label: 'Get gist', id: 'github_get_gist' },
  { label: 'List gists', id: 'github_list_gists' },
  { label: 'Update gist', id: 'github_update_gist' },
  { label: 'Delete gist', id: 'github_delete_gist' },
  { label: 'Fork gist', id: 'github_fork_gist' },
  { label: 'Star gist', id: 'github_star_gist' },
  { label: 'Unstar gist', id: 'github_unstar_gist' },
  { label: 'Fork repository', id: 'github_fork_repo' },
  { label: 'List forks', id: 'github_list_forks' },
  { label: 'Create milestone', id: 'github_create_milestone' },
  { label: 'Get milestone', id: 'github_get_milestone' },
  { label: 'List milestones', id: 'github_list_milestones' },
  { label: 'Update milestone', id: 'github_update_milestone' },
  { label: 'Delete milestone', id: 'github_delete_milestone' },
  { label: 'Add issue reaction', id: 'github_create_issue_reaction' },
  { label: 'Remove issue reaction', id: 'github_delete_issue_reaction' },
  { label: 'Add comment reaction', id: 'github_create_comment_reaction' },
  { label: 'Remove comment reaction', id: 'github_delete_comment_reaction' },
  { label: 'Star repository', id: 'github_star_repo' },
  { label: 'Unstar repository', id: 'github_unstar_repo' },
  { label: 'Check if starred', id: 'github_check_star' },
  { label: 'List stargazers', id: 'github_list_stargazers' },
]

export const GitHubBlock: BlockConfig = {
  type: 'github',
  name: 'GitHub (Legacy)',
  description: 'Interact with GitHub or trigger workflows from GitHub events',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Read and update GitHub repositories, pull requests, issues, and related records. Use trigger mode to start workflows from GitHub events.',
  docsLink: 'https://docs.sim.ai/integrations/github',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  bgColor: '#181C1E',
  icon: GithubIcon,
  canvasPresentation: {
    defaultTitle: 'GitHub',
    sentences: {
      byOperation: {
        github_pr: [
          { text: 'Read pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_comment: [
          { text: 'Comment', field: 'body', core: true },
          { text: 'on pull request', field: 'pullNumber', core: true },
        ],
        github_repo_info: [{ text: 'Read details of repository', field: 'repo', core: true }],
        github_latest_commit: [
          { text: 'Read the latest commit in', field: 'repo', core: true },
          { text: 'on branch', field: 'branch' },
        ],
        github_issue_comment: [
          { text: 'Comment', field: 'body', core: true },
          { text: 'on issue', field: 'issue_number', core: true },
        ],
        github_list_issue_comments: [
          { text: 'List comments on issue', field: 'issue_number', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_update_comment: [
          { text: 'Rewrite comment', field: 'comment_id', core: true },
          { text: 'to say', field: 'body' },
        ],
        github_delete_comment: [
          { text: 'Delete comment', field: 'comment_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_pr_comments: [
          { text: 'List comments on pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_create_pr: [
          { text: 'Open pull request', field: 'title', core: true },
          { text: 'from', field: 'head' },
          { text: 'into', field: 'base' },
        ],
        github_update_pr: [
          { text: 'Update pull request', field: 'pullNumber', core: true },
          { text: ', setting title to', field: 'title' },
          { text: ', setting state to', field: 'state' },
        ],
        github_merge_pr: [
          { text: 'Merge pull request', field: 'pullNumber', core: true },
          { text: 'using', field: 'merge_method' },
          { text: ', titled', field: 'commit_title' },
        ],
        github_list_prs: [
          { text: 'List pull requests in', field: 'repo', core: true },
          { text: ', filtered to', field: 'state' },
        ],
        github_get_pr_files: [
          { text: 'List files changed in pull request', field: 'pullNumber', core: true },
        ],
        github_close_pr: [
          { text: 'Close pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_request_reviewers: [
          { text: 'Request review of pull request', field: 'pullNumber', core: true },
          { text: 'from', field: REVIEWER_FIELD },
        ],
        github_create_pr_review: [
          { text: 'Review pull request', field: 'pullNumber', core: true },
          { text: 'with action', field: 'event' },
        ],
        github_get_file_content: [
          { text: 'Read file', field: 'path', core: true },
          { text: 'at', field: 'ref' },
        ],
        github_create_file: [
          { text: 'Create file', field: 'path', core: true },
          { text: 'on branch', field: 'branch' },
        ],
        github_update_file: [
          { text: 'Rewrite file', field: 'path', core: true },
          { text: 'on branch', field: 'branch' },
        ],
        github_delete_file: [
          { text: 'Delete file', field: 'path', core: true },
          { text: 'on branch', field: 'branch' },
        ],
        github_get_tree: [
          'List the file tree',
          { text: 'under', field: 'path' },
          { text: 'in', field: 'repo', core: true },
        ],
        github_get_readme: [
          { text: 'Read the README of', field: 'repo', core: true },
          { text: 'at', field: 'ref' },
        ],
        github_list_tags: [{ text: 'List tags in', field: 'repo', core: true }],
        github_list_branches: [
          { text: 'List branches in', field: 'repo', core: true },
          { text: ', where protection is', field: 'protected' },
        ],
        github_get_branch: [
          { text: 'Read branch', field: 'branch', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_create_branch: [
          { text: 'Create branch', field: 'branch', core: true },
          { text: 'from', field: 'sha' },
        ],
        github_delete_branch: [
          { text: 'Delete branch', field: 'branch', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_get_branch_protection: [
          { text: 'Read protection rules for branch', field: 'branch', core: true },
        ],
        github_update_branch_protection: [
          { text: 'Update protection rules for branch', field: 'branch', core: true },
          { text: ', requiring checks', field: 'required_status_checks' },
        ],
        github_create_issue: [
          { text: 'Open issue', field: 'title', core: true },
          { text: 'in', field: 'repo' },
          { text: ', assigned to', field: 'assignees' },
        ],
        github_update_issue: [
          { text: 'Update issue', field: 'issue_number', core: true },
          { text: ', setting title to', field: 'title' },
          { text: ', setting state to', field: 'state' },
        ],
        github_list_issues: [
          { text: 'List issues in', field: 'repo', core: true },
          { text: ', filtered to', field: 'state' },
        ],
        github_get_issue: [
          { text: 'Read issue', field: 'issue_number', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_close_issue: [
          { text: 'Close issue', field: 'issue_number', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_add_labels: [
          { text: 'Add labels', field: 'labels', core: true },
          { text: 'to issue', field: 'issue_number', core: true },
        ],
        github_remove_label: [
          { text: 'Remove label', field: 'name', core: true },
          { text: 'from issue', field: 'issue_number' },
        ],
        github_add_assignees: [
          { text: 'Assign', field: 'assignees', core: true },
          { text: 'to issue', field: 'issue_number', core: true },
        ],
        github_create_release: [
          { text: 'Create release', field: 'tag_name', core: true },
          { text: ', titled', field: 'name' },
        ],
        github_update_release: [
          { text: 'Update release', field: 'release_id', core: true },
          { text: ', renaming it to', field: 'name' },
        ],
        github_list_releases: [{ text: 'List releases in', field: 'repo', core: true }],
        github_get_release: [
          { text: 'Read release', field: 'release_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_get_latest_release: [
          { text: 'Read the latest release in', field: 'repo', core: true },
        ],
        github_delete_release: [
          { text: 'Delete release', field: 'release_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_workflows: [{ text: 'List workflows in', field: 'repo', core: true }],
        github_get_workflow: [
          { text: 'Read workflow', field: 'workflow_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_trigger_workflow: [
          { text: 'Run workflow', field: 'workflow_id', core: true },
          { text: 'on', field: 'ref' },
          { text: ', with inputs', field: 'inputs' },
        ],
        github_list_workflow_runs: [
          { text: 'List workflow runs in', field: 'repo', core: true },
          { text: ', for workflow', field: 'workflow_id' },
          { text: ', where status is', field: 'status' },
        ],
        github_get_workflow_run: [
          { text: 'Read workflow run', field: 'run_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_cancel_workflow_run: [
          { text: 'Cancel workflow run', field: 'run_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_rerun_workflow: [
          { text: 'Rerun workflow run', field: 'run_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_projects: [
          { text: 'List projects owned by', field: 'owner_login', core: true },
        ],
        github_get_project: [
          { text: 'Read project', field: 'project_number', core: true },
          { text: 'owned by', field: 'owner_login' },
        ],
        github_create_project: [
          { text: 'Create project', field: 'title', core: true },
          { text: 'under owner', field: 'owner_id' },
        ],
        github_update_project: [
          { text: 'Update project', field: 'project_id', core: true },
          { text: ', renaming it to', field: 'title' },
          { text: ', setting visibility to', field: 'project_public' },
        ],
        github_delete_project: [{ text: 'Delete project', field: 'project_id', core: true }],
        github_search_code: [{ text: 'Search code for', field: 'q', core: true }],
        github_search_commits: [{ text: 'Search commits for', field: 'q', core: true }],
        github_search_issues: [{ text: 'Search issues for', field: 'q', core: true }],
        github_search_repos: [
          { text: 'Search repositories for', field: 'q', core: true },
          { text: ', sorted by', field: 'sort' },
        ],
        github_search_users: [{ text: 'Search users for', field: 'q', core: true }],
        github_list_commits: [
          { text: 'List commits in', field: 'repo', core: true },
          { text: 'on', field: 'sha' },
          { text: ', by', field: 'author' },
        ],
        github_get_commit: [
          { text: 'Read commit', field: 'ref', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_compare_commits: [
          { text: 'Compare', field: 'base', core: true },
          { text: 'with', field: 'head' },
        ],
        github_create_gist: ['Create a gist', { text: 'described as', field: 'description' }],
        github_get_gist: [{ text: 'Read gist', field: 'gist_id', core: true }],
        github_list_gists: [
          'List gists',
          { text: 'for user', field: 'username' },
          { text: ', since', field: 'since' },
        ],
        github_update_gist: [
          { text: 'Update gist', field: 'gist_id', core: true },
          { text: ', described as', field: 'description' },
        ],
        github_delete_gist: [{ text: 'Delete gist', field: 'gist_id', core: true }],
        github_fork_gist: [{ text: 'Fork gist', field: 'gist_id', core: true }],
        github_star_gist: [{ text: 'Star gist', field: 'gist_id', core: true }],
        github_unstar_gist: [{ text: 'Unstar gist', field: 'gist_id', core: true }],
        github_fork_repo: [
          { text: 'Fork repository', field: 'repo', core: true },
          { text: 'into', field: 'organization' },
          { text: ', named', field: 'fork_name' },
        ],
        github_list_forks: [
          { text: 'List forks of', field: 'repo', core: true },
          { text: ', sorted by', field: 'fork_sort' },
        ],
        github_create_milestone: [
          { text: 'Create milestone', field: 'milestone_title', core: true },
          { text: ', due', field: 'due_on' },
        ],
        github_get_milestone: [
          { text: 'Read milestone', field: 'milestone_number', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_milestones: [
          { text: 'List milestones in', field: 'repo', core: true },
          { text: ', filtered to', field: 'milestone_state' },
        ],
        github_update_milestone: [
          { text: 'Update milestone', field: 'milestone_number', core: true },
          { text: ', renaming it to', field: 'milestone_title' },
          { text: ', due', field: 'due_on' },
        ],
        github_delete_milestone: [
          { text: 'Delete milestone', field: 'milestone_number', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_create_issue_reaction: [
          { text: 'React with', field: 'reaction_content', core: true },
          { text: 'to issue', field: 'issue_number', core: true },
        ],
        github_delete_issue_reaction: [
          { text: 'Remove reaction', field: 'reaction_id', core: true },
          { text: 'from issue', field: 'issue_number', core: true },
        ],
        github_create_comment_reaction: [
          { text: 'React with', field: 'reaction_content', core: true },
          { text: 'to comment', field: 'comment_id', core: true },
        ],
        github_delete_comment_reaction: [
          { text: 'Remove reaction', field: 'reaction_id', core: true },
          { text: 'from comment', field: 'comment_id', core: true },
        ],
        github_star_repo: [{ text: 'Star repository', field: 'repo', core: true }],
        github_unstar_repo: [{ text: 'Unstar repository', field: 'repo', core: true }],
        github_check_star: [
          { text: 'Check whether', field: 'repo', after: 'is starred', core: true },
        ],
        github_list_stargazers: [{ text: 'List users who starred', field: 'repo', core: true }],
      },
    },
  },
  triggerAllowed: true,
  hideFromToolbar: true,
  sunset: { status: 'legacy', replacedBy: 'github_v3' },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [...GITHUB_OPERATIONS],
      value: () => 'github_pr',
    },
    {
      id: 'owner',
      title: 'Repository Owner',
      type: 'short-input',
      placeholder: 'e.g., microsoft',
      required: true,
      condition: { field: 'operation', value: OPERATIONS_WITHOUT_REPOSITORY, not: true },
    },
    {
      id: 'repo',
      title: 'Repository Name',
      type: 'short-input',
      placeholder: 'e.g., vscode',
      required: true,
      condition: { field: 'operation', value: OPERATIONS_WITHOUT_REPOSITORY, not: true },
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      condition: { field: 'operation', value: 'github_pr' },
      required: true,
    },
    {
      id: 'body',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Enter comment text',
      condition: { field: 'operation', value: 'github_comment' },
      required: true,
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      condition: { field: 'operation', value: 'github_comment' },
      required: true,
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main (leave empty for default)',
      condition: { field: 'operation', value: 'github_latest_commit' },
      mode: 'advanced',
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_issue_comment' },
    },
    {
      id: 'body',
      title: 'Comment Text',
      type: 'long-input',
      placeholder: 'Enter comment text',
      required: true,
      condition: { field: 'operation', value: 'github_issue_comment' },
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_list_issue_comments' },
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_issue_comments' },
      mode: 'advanced',
    },
    {
      id: 'comment_id',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'e.g., 987654321',
      required: true,
      condition: { field: 'operation', value: 'github_update_comment' },
    },
    {
      id: 'body',
      title: 'Updated Comment Text',
      type: 'long-input',
      placeholder: 'Enter updated comment text',
      required: true,
      condition: { field: 'operation', value: 'github_update_comment' },
    },
    {
      id: 'comment_id',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'e.g., 987654321',
      required: true,
      condition: { field: 'operation', value: 'github_delete_comment' },
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_list_pr_comments' },
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_pr_comments' },
      mode: 'advanced',
    },
    {
      id: 'title',
      title: 'PR Title',
      type: 'short-input',
      placeholder: 'Enter pull request title',
      required: true,
      condition: { field: 'operation', value: 'github_create_pr' },
    },
    {
      id: 'head',
      title: 'Head Branch',
      type: 'short-input',
      placeholder: 'e.g., feature-branch',
      required: true,
      condition: { field: 'operation', value: 'github_create_pr' },
    },
    {
      id: 'base',
      title: 'Base Branch',
      type: 'short-input',
      placeholder: 'e.g., main',
      required: true,
      condition: { field: 'operation', value: 'github_create_pr' },
    },
    {
      id: 'body',
      title: 'PR Description',
      type: 'long-input',
      placeholder: 'Enter pull request description (optional)',
      condition: { field: 'operation', value: 'github_create_pr' },
      mode: 'advanced',
    },
    {
      id: 'draft',
      title: 'Create as Draft',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_create_pr' },
      mode: 'advanced',
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_update_pr' },
    },
    {
      id: 'title',
      title: 'New Title',
      type: 'short-input',
      placeholder: 'Enter new title (optional)',
      condition: { field: 'operation', value: 'github_update_pr' },
      mode: 'advanced',
    },
    {
      id: 'body',
      title: 'New Description',
      type: 'long-input',
      placeholder: 'Enter new description (optional)',
      condition: { field: 'operation', value: 'github_update_pr' },
      mode: 'advanced',
    },
    {
      id: 'state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
      ],
      condition: { field: 'operation', value: 'github_update_pr' },
      mode: 'advanced',
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_merge_pr' },
    },
    {
      id: 'merge_method',
      title: 'Merge Method',
      type: 'dropdown',
      options: [
        { label: 'Merge', id: 'merge' },
        { label: 'Squash', id: 'squash' },
        { label: 'Rebase', id: 'rebase' },
      ],
      condition: { field: 'operation', value: 'github_merge_pr' },
      mode: 'advanced',
    },
    {
      id: 'commit_title',
      title: 'Commit Title',
      type: 'short-input',
      placeholder: 'Enter commit title (optional)',
      condition: { field: 'operation', value: 'github_merge_pr' },
      mode: 'advanced',
    },
    {
      id: 'state',
      title: 'State Filter',
      type: 'dropdown',
      options: [
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
        { label: 'All', id: 'all' },
      ],
      condition: { field: 'operation', value: 'github_list_prs' },
      mode: 'advanced',
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_prs' },
      mode: 'advanced',
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_get_pr_files' },
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_close_pr' },
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_request_reviewers' },
    },
    {
      id: 'reviewers',
      title: 'Reviewer Usernames',
      type: 'short-input',
      placeholder: 'Comma-separated: user1,user2',
      condition: { field: 'operation', value: 'github_request_reviewers' },
    },
    {
      id: 'team_reviewers',
      title: 'Team Slugs',
      type: 'short-input',
      placeholder: 'Comma-separated: team1,team2',
      condition: { field: 'operation', value: 'github_request_reviewers' },
      mode: 'advanced',
    },
    {
      id: 'path',
      title: 'File Path',
      type: 'short-input',
      placeholder: 'e.g., src/main.ts',
      required: true,
      condition: { field: 'operation', value: 'github_get_file_content' },
    },
    {
      id: 'ref',
      title: 'Branch/Tag/Commit',
      type: 'short-input',
      placeholder: 'e.g., main (optional)',
      condition: { field: 'operation', value: 'github_get_file_content' },
      mode: 'advanced',
    },
    {
      id: 'path',
      title: 'File Path',
      type: 'short-input',
      placeholder: 'e.g., src/main.ts',
      required: true,
      condition: { field: 'operation', value: 'github_create_file' },
    },
    {
      id: 'content',
      title: 'File Content',
      type: 'long-input',
      placeholder: 'Enter file content',
      required: true,
      condition: { field: 'operation', value: 'github_create_file' },
    },
    {
      id: 'message',
      title: 'Commit Message',
      type: 'short-input',
      placeholder: 'Enter commit message',
      required: true,
      condition: { field: 'operation', value: 'github_create_file' },
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main (optional)',
      condition: { field: 'operation', value: 'github_create_file' },
      mode: 'advanced',
    },
    {
      id: 'path',
      title: 'File Path',
      type: 'short-input',
      placeholder: 'e.g., src/main.ts',
      required: true,
      condition: { field: 'operation', value: 'github_update_file' },
    },
    {
      id: 'content',
      title: 'New File Content',
      type: 'long-input',
      placeholder: 'Enter updated file content',
      required: true,
      condition: { field: 'operation', value: 'github_update_file' },
    },
    {
      id: 'message',
      title: 'Commit Message',
      type: 'short-input',
      placeholder: 'Enter commit message',
      required: true,
      condition: { field: 'operation', value: 'github_update_file' },
    },
    {
      id: 'sha',
      title: 'File SHA',
      type: 'short-input',
      placeholder: 'File SHA from get operation',
      required: true,
      condition: { field: 'operation', value: 'github_update_file' },
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main (optional)',
      condition: { field: 'operation', value: 'github_update_file' },
      mode: 'advanced',
    },
    {
      id: 'path',
      title: 'File Path',
      type: 'short-input',
      placeholder: 'e.g., src/main.ts',
      required: true,
      condition: { field: 'operation', value: 'github_delete_file' },
    },
    {
      id: 'message',
      title: 'Commit Message',
      type: 'short-input',
      placeholder: 'Enter commit message',
      required: true,
      condition: { field: 'operation', value: 'github_delete_file' },
    },
    {
      id: 'sha',
      title: 'File SHA',
      type: 'short-input',
      placeholder: 'File SHA from get operation',
      required: true,
      condition: { field: 'operation', value: 'github_delete_file' },
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main (optional)',
      condition: { field: 'operation', value: 'github_delete_file' },
      mode: 'advanced',
    },
    {
      id: 'path',
      title: 'Directory Path',
      type: 'short-input',
      placeholder: 'e.g., src (leave empty for root)',
      condition: { field: 'operation', value: 'github_get_tree' },
      mode: 'advanced',
    },
    {
      id: 'ref',
      title: 'Branch/Tag/Commit',
      type: 'short-input',
      placeholder: 'e.g., main (optional)',
      condition: { field: 'operation', value: 'github_get_tree' },
      mode: 'advanced',
    },
    {
      id: 'protected',
      title: 'Filter by Protection',
      type: 'dropdown',
      options: [
        { label: 'All', id: 'all' },
        { label: 'Protected', id: 'true' },
        { label: 'Unprotected', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_list_branches' },
      mode: 'advanced',
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main',
      required: true,
      condition: { field: 'operation', value: 'github_get_branch' },
    },
    {
      id: 'branch',
      title: 'New Branch Name',
      type: 'short-input',
      placeholder: 'e.g., feature-branch',
      required: true,
      condition: { field: 'operation', value: 'github_create_branch' },
    },
    {
      id: 'sha',
      title: 'Source Commit SHA',
      type: 'short-input',
      placeholder: 'SHA to create branch from',
      required: true,
      condition: { field: 'operation', value: 'github_create_branch' },
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., feature-branch',
      required: true,
      condition: { field: 'operation', value: 'github_delete_branch' },
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main',
      required: true,
      condition: { field: 'operation', value: 'github_get_branch_protection' },
    },
    {
      id: 'branch',
      title: 'Branch Name',
      type: 'short-input',
      placeholder: 'e.g., main',
      required: true,
      condition: { field: 'operation', value: 'github_update_branch_protection' },
    },
    {
      id: 'required_status_checks',
      title: 'Required Status Checks',
      type: 'short-input',
      placeholder: 'JSON: {"strict":true,"contexts":["ci/test"]}',
      condition: { field: 'operation', value: 'github_update_branch_protection' },
      mode: 'advanced',
    },
    {
      id: 'enforce_admins',
      title: 'Enforce for Admins',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_update_branch_protection' },
      mode: 'advanced',
    },
    {
      id: 'required_pull_request_reviews',
      title: 'Required PR Reviews',
      type: 'short-input',
      placeholder: 'JSON: {"required_approving_review_count":1}',
      condition: { field: 'operation', value: 'github_update_branch_protection' },
      mode: 'advanced',
    },
    {
      id: 'restrictions',
      title: 'Push Restrictions',
      type: 'short-input',
      placeholder: 'JSON: {"users":["octocat"],"teams":["admins"]}',
      condition: { field: 'operation', value: 'github_update_branch_protection' },
      mode: 'advanced',
    },
    {
      id: 'title',
      title: 'Issue Title',
      type: 'short-input',
      placeholder: 'Enter issue title',
      required: true,
      condition: { field: 'operation', value: 'github_create_issue' },
    },
    {
      id: 'body',
      title: 'Issue Description',
      type: 'long-input',
      placeholder: 'Enter issue description (optional)',
      condition: { field: 'operation', value: 'github_create_issue' },
      mode: 'advanced',
    },
    {
      id: 'labels',
      title: 'Labels',
      type: 'short-input',
      placeholder: 'Comma-separated: bug,enhancement',
      condition: { field: 'operation', value: 'github_create_issue' },
      mode: 'advanced',
    },
    {
      id: 'assignees',
      title: 'Assignees',
      type: 'short-input',
      placeholder: 'Comma-separated: user1,user2',
      condition: { field: 'operation', value: 'github_create_issue' },
      mode: 'advanced',
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_update_issue' },
    },
    {
      id: 'title',
      title: 'New Title',
      type: 'short-input',
      placeholder: 'Enter new title (optional)',
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
    },
    {
      id: 'body',
      title: 'New Description',
      type: 'long-input',
      placeholder: 'Enter new description (optional)',
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
    },
    {
      id: 'state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
      ],
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
    },
    {
      id: 'state',
      title: 'State Filter',
      type: 'dropdown',
      options: [
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
        { label: 'All', id: 'all' },
      ],
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_get_issue' },
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_close_issue' },
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_add_labels' },
    },
    {
      id: 'labels',
      title: 'Labels',
      type: 'short-input',
      placeholder: 'Comma-separated: bug,enhancement',
      required: true,
      condition: { field: 'operation', value: 'github_add_labels' },
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_remove_label' },
    },
    {
      id: 'name',
      title: 'Label Name',
      type: 'short-input',
      placeholder: 'e.g., bug',
      required: true,
      condition: { field: 'operation', value: 'github_remove_label' },
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_add_assignees' },
    },
    {
      id: 'assignees',
      title: 'Assignees',
      type: 'short-input',
      placeholder: 'Comma-separated: user1,user2',
      required: true,
      condition: { field: 'operation', value: 'github_add_assignees' },
    },
    {
      id: 'tag_name',
      title: 'Tag Name',
      type: 'short-input',
      placeholder: 'e.g., v1.0.0',
      required: true,
      condition: { field: 'operation', value: 'github_create_release' },
    },
    {
      id: 'name',
      title: 'Release Name',
      type: 'short-input',
      placeholder: 'e.g., Version 1.0.0',
      condition: { field: 'operation', value: 'github_create_release' },
      mode: 'advanced',
    },
    {
      id: 'body',
      title: 'Release Notes',
      type: 'long-input',
      placeholder: 'Enter release notes (optional)',
      condition: { field: 'operation', value: 'github_create_release' },
      mode: 'advanced',
    },
    {
      id: 'draft',
      title: 'Draft',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_create_release' },
      mode: 'advanced',
    },
    {
      id: 'prerelease',
      title: 'Prerelease',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_create_release' },
      mode: 'advanced',
    },
    {
      id: 'release_id',
      title: 'Release ID',
      type: 'short-input',
      placeholder: 'e.g., 123456',
      required: true,
      condition: { field: 'operation', value: 'github_update_release' },
    },
    {
      id: 'tag_name',
      title: 'New Tag Name',
      type: 'short-input',
      placeholder: 'e.g., v1.0.1 (optional)',
      condition: { field: 'operation', value: 'github_update_release' },
      mode: 'advanced',
    },
    {
      id: 'name',
      title: 'New Release Name',
      type: 'short-input',
      placeholder: 'Enter new name (optional)',
      condition: { field: 'operation', value: 'github_update_release' },
      mode: 'advanced',
    },
    {
      id: 'body',
      title: 'New Release Notes',
      type: 'long-input',
      placeholder: 'Enter updated notes (optional)',
      condition: { field: 'operation', value: 'github_update_release' },
      mode: 'advanced',
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_releases' },
      mode: 'advanced',
    },
    {
      id: 'release_id',
      title: 'Release ID',
      type: 'short-input',
      placeholder: 'e.g., 123456',
      required: true,
      condition: { field: 'operation', value: 'github_get_release' },
    },
    {
      id: 'release_id',
      title: 'Release ID',
      type: 'short-input',
      placeholder: 'e.g., 123456',
      required: true,
      condition: { field: 'operation', value: 'github_delete_release' },
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_workflows' },
      mode: 'advanced',
    },
    {
      id: 'workflow_id',
      title: 'Workflow ID or Filename',
      type: 'short-input',
      placeholder: 'e.g., 123456 or ci.yml',
      required: true,
      condition: { field: 'operation', value: 'github_get_workflow' },
    },
    {
      id: 'workflow_id',
      title: 'Workflow ID or Filename',
      type: 'short-input',
      placeholder: 'e.g., 123456 or ci.yml',
      required: true,
      condition: { field: 'operation', value: 'github_trigger_workflow' },
    },
    {
      id: 'ref',
      title: 'Branch/Tag to Run On',
      type: 'short-input',
      placeholder: 'e.g., main',
      required: true,
      condition: { field: 'operation', value: 'github_trigger_workflow' },
    },
    {
      id: 'inputs',
      title: 'Workflow Inputs',
      type: 'long-input',
      placeholder: 'JSON: {"key":"value"}',
      condition: { field: 'operation', value: 'github_trigger_workflow' },
      mode: 'advanced',
    },
    {
      id: 'workflow_id',
      title: 'Workflow ID or Filename',
      type: 'short-input',
      placeholder: 'e.g., 123456 or ci.yml (optional)',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'status',
      title: 'Status Filter',
      type: 'dropdown',
      options: [
        { label: 'All', id: 'all' },
        { label: 'Queued', id: 'queued' },
        { label: 'In Progress', id: 'in_progress' },
        { label: 'Completed', id: 'completed' },
      ],
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'run_id',
      title: 'Workflow Run ID',
      type: 'short-input',
      placeholder: 'e.g., 123456789',
      required: true,
      condition: { field: 'operation', value: 'github_get_workflow_run' },
    },
    {
      id: 'run_id',
      title: 'Workflow Run ID',
      type: 'short-input',
      placeholder: 'e.g., 123456789',
      required: true,
      condition: { field: 'operation', value: 'github_cancel_workflow_run' },
    },
    {
      id: 'run_id',
      title: 'Workflow Run ID',
      type: 'short-input',
      placeholder: 'e.g., 123456789',
      required: true,
      condition: { field: 'operation', value: 'github_rerun_workflow' },
    },
    {
      id: 'owner_login',
      title: 'Owner Login',
      type: 'short-input',
      placeholder: 'e.g., octocat or org-name',
      required: true,
      condition: { field: 'operation', value: 'github_list_projects' },
    },
    {
      id: 'owner_type',
      title: 'Owner Type',
      type: 'dropdown',
      options: [
        { label: 'User', id: 'user' },
        { label: 'Organization', id: 'org' },
      ],
      required: true,
      condition: { field: 'operation', value: 'github_list_projects' },
    },
    {
      id: 'project_number',
      title: 'Project Number',
      type: 'short-input',
      placeholder: 'e.g., 1',
      required: true,
      condition: { field: 'operation', value: 'github_get_project' },
    },
    {
      id: 'owner_login',
      title: 'Owner Login',
      type: 'short-input',
      placeholder: 'e.g., octocat or org-name',
      required: true,
      condition: { field: 'operation', value: 'github_get_project' },
    },
    {
      id: 'owner_type',
      title: 'Owner Type',
      type: 'dropdown',
      options: [
        { label: 'User', id: 'user' },
        { label: 'Organization', id: 'org' },
      ],
      required: true,
      condition: { field: 'operation', value: 'github_get_project' },
    },
    {
      id: 'owner_id',
      title: 'Owner ID',
      type: 'short-input',
      placeholder: 'User or org node ID',
      required: true,
      condition: { field: 'operation', value: 'github_create_project' },
    },
    {
      id: 'title',
      title: 'Project Title',
      type: 'short-input',
      placeholder: 'Enter project title',
      required: true,
      condition: { field: 'operation', value: 'github_create_project' },
    },
    {
      id: 'project_id',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Project node ID',
      required: true,
      condition: { field: 'operation', value: 'github_update_project' },
    },
    {
      id: 'title',
      title: 'New Title',
      type: 'short-input',
      placeholder: 'Enter new title (optional)',
      condition: { field: 'operation', value: 'github_update_project' },
      mode: 'advanced',
    },
    {
      id: 'project_public',
      title: 'Public',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Private', id: 'false' },
        { label: 'Public', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_update_project' },
      mode: 'advanced',
    },
    {
      id: 'project_id',
      title: 'Project ID',
      type: 'short-input',
      placeholder: 'Project node ID',
      required: true,
      condition: { field: 'operation', value: 'github_delete_project' },
    },
    {
      id: 'q',
      title: 'Search Query',
      type: 'short-input',
      placeholder: 'e.g., react language:typescript',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'github_search_code',
          'github_search_commits',
          'github_search_issues',
          'github_search_repos',
          'github_search_users',
        ],
      },
      wandConfig: {
        enabled: true,
        prompt: `Generate a GitHub search query based on the user's description.
GitHub search supports these qualifiers:
- For repos: language:python, stars:>1000, forks:>100, topic:react, user:owner, org:name, created:>2023-01-01
- For code: repo:owner/name, path:src, extension:ts, language:javascript
- For issues/PRs: is:issue, is:pr, is:open, is:closed, label:bug, author:user, assignee:user
- For commits: repo:owner/name, author:user, committer:user, author-date:>2023-01-01
- For users: type:user, type:org, followers:>100, repos:>10, location:city

Examples:
- "Python repos with more than 1000 stars" -> language:python stars:>1000
- "Open bugs in facebook/react" -> repo:facebook/react is:issue is:open label:bug
- "TypeScript files in src folder" -> language:typescript path:src

Return ONLY the search query - no explanations.`,
        placeholder: 'Describe what you want to search for...',
      },
    },
    {
      id: 'sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Best match', id: '' },
        { label: 'Stars', id: 'stars' },
        { label: 'Forks', id: 'forks' },
        { label: 'Updated', id: 'updated' },
      ],
      condition: { field: 'operation', value: 'github_search_repos' },
      mode: 'advanced',
    },
    {
      id: 'order',
      title: 'Order',
      type: 'dropdown',
      options: [
        { label: 'Descending', id: 'desc' },
        { label: 'Ascending', id: 'asc' },
      ],
      condition: {
        field: 'operation',
        value: [
          'github_search_code',
          'github_search_commits',
          'github_search_issues',
          'github_search_repos',
          'github_search_users',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'sha',
      title: 'SHA or Branch',
      type: 'short-input',
      placeholder: 'e.g., main or abc123',
      condition: { field: 'operation', value: 'github_list_commits' },
      mode: 'advanced',
    },
    {
      id: 'author',
      title: 'Author Filter',
      type: 'short-input',
      placeholder: 'GitHub username or email',
      condition: { field: 'operation', value: 'github_list_commits' },
      mode: 'advanced',
    },
    {
      id: 'since',
      title: 'Since Date',
      type: 'short-input',
      placeholder: 'ISO 8601: 2024-01-01T00:00:00Z',
      condition: { field: 'operation', value: ['github_list_commits', 'github_list_gists'] },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "last week" -> Calculate 7 days ago at 00:00:00Z
- "yesterday" -> Calculate yesterday's date at 00:00:00Z
- "beginning of this month" -> First day of current month at 00:00:00Z
- "30 days ago" -> Calculate 30 days before current time
- "January 1st 2024" -> 2024-01-01T00:00:00Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the start date (e.g., "last week", "beginning of month")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'until',
      title: 'Until Date',
      type: 'short-input',
      placeholder: 'ISO 8601: 2024-12-31T23:59:59Z',
      condition: { field: 'operation', value: 'github_list_commits' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "now" -> Current timestamp
- "end of today" -> Today's date at 23:59:59Z
- "end of last week" -> Calculate end of last week
- "yesterday" -> Yesterday's date at 23:59:59Z

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the end date (e.g., "now", "end of yesterday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'ref',
      title: 'Commit Reference',
      type: 'short-input',
      placeholder: 'SHA, branch, or tag',
      required: true,
      condition: { field: 'operation', value: 'github_get_commit' },
    },
    {
      id: 'base',
      title: 'Base Reference',
      type: 'short-input',
      placeholder: 'Base branch/tag/SHA',
      required: true,
      condition: { field: 'operation', value: 'github_compare_commits' },
    },
    {
      id: 'head',
      title: 'Head Reference',
      type: 'short-input',
      placeholder: 'Head branch/tag/SHA',
      required: true,
      condition: { field: 'operation', value: 'github_compare_commits' },
    },
    {
      id: 'gist_id',
      title: 'Gist ID',
      type: 'short-input',
      placeholder: 'e.g., aa5a315d61ae9438b18d',
      required: true,
      condition: {
        field: 'operation',
        value: [
          'github_get_gist',
          'github_update_gist',
          'github_delete_gist',
          'github_fork_gist',
          'github_star_gist',
          'github_unstar_gist',
        ],
      },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'short-input',
      placeholder: 'Gist description',
      condition: { field: 'operation', value: ['github_create_gist', 'github_update_gist'] },
      mode: 'advanced',
    },
    {
      id: 'files',
      title: 'Files (JSON)',
      type: 'long-input',
      placeholder: '{"file.txt": {"content": "Hello"}}',
      required: true,
      condition: { field: 'operation', value: 'github_create_gist' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for GitHub Gist files based on the user's description.
The format is: {"filename.ext": {"content": "file contents"}}

Examples:
- "A Python hello world file" -> {"hello.py": {"content": "print('Hello, World!')"}}
- "A README with project title" -> {"README.md": {"content": "# My Project\\n\\nDescription here"}}
- "JavaScript function to add numbers" -> {"add.js": {"content": "function add(a, b) {\\n  return a + b;\\n}"}}
- "Two files: index.html and style.css" -> {"index.html": {"content": "<!DOCTYPE html>..."}, "style.css": {"content": "body { margin: 0; }"}}

Return ONLY valid JSON - no explanations, no markdown formatting.`,
        placeholder: 'Describe the files you want to create...',
        generationType: 'json-object',
      },
    },
    {
      id: 'files',
      title: 'Files (JSON)',
      type: 'long-input',
      placeholder: '{"file.txt": {"content": "Updated"}}',
      condition: { field: 'operation', value: 'github_update_gist' },
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON object for updating GitHub Gist files based on the user's description.
The format is: {"filename.ext": {"content": "new contents"}}
To delete a file, set its value to null: {"old-file.txt": null}
To rename a file, set the new filename: {"old-name.txt": {"filename": "new-name.txt", "content": "..."}}

Examples:
- "Update hello.py to print goodbye" -> {"hello.py": {"content": "print('Goodbye!')"}}
- "Delete the old readme" -> {"README.md": null}
- "Rename script.js to main.js" -> {"script.js": {"filename": "main.js"}}

Return ONLY valid JSON - no explanations, no markdown formatting.`,
        placeholder: 'Describe the file changes...',
        generationType: 'json-object',
      },
    },
    {
      id: 'gist_public',
      title: 'Public',
      type: 'dropdown',
      options: [
        { label: 'Secret', id: 'false' },
        { label: 'Public', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_create_gist' },
      mode: 'advanced',
    },
    {
      id: 'username',
      title: 'Username',
      type: 'short-input',
      placeholder: 'GitHub username (optional)',
      condition: { field: 'operation', value: 'github_list_gists' },
      mode: 'advanced',
    },
    {
      id: 'organization',
      title: 'Organization',
      type: 'short-input',
      placeholder: 'Fork to org (optional)',
      condition: { field: 'operation', value: 'github_fork_repo' },
      mode: 'advanced',
    },
    {
      id: 'fork_name',
      title: 'Fork Name',
      type: 'short-input',
      placeholder: 'Custom name (optional)',
      condition: { field: 'operation', value: 'github_fork_repo' },
      mode: 'advanced',
    },
    {
      id: 'default_branch_only',
      title: 'Default Branch Only',
      type: 'dropdown',
      options: [
        { label: 'No', id: 'false' },
        { label: 'Yes', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_fork_repo' },
      mode: 'advanced',
    },
    {
      id: 'fork_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Newest', id: 'newest' },
        { label: 'Oldest', id: 'oldest' },
        { label: 'Stargazers', id: 'stargazers' },
        { label: 'Watchers', id: 'watchers' },
      ],
      condition: { field: 'operation', value: 'github_list_forks' },
      mode: 'advanced',
    },
    {
      id: 'milestone_title',
      title: 'Milestone Title',
      type: 'short-input',
      placeholder: 'e.g., v1.0 Release',
      required: true,
      condition: { field: 'operation', value: 'github_create_milestone' },
    },
    {
      id: 'milestone_title',
      title: 'New Title',
      type: 'short-input',
      placeholder: 'Updated title (optional)',
      condition: { field: 'operation', value: 'github_update_milestone' },
      mode: 'advanced',
    },
    {
      id: 'milestone_description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Milestone description',
      condition: {
        field: 'operation',
        value: ['github_create_milestone', 'github_update_milestone'],
      },
      mode: 'advanced',
    },
    {
      id: 'due_on',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'ISO 8601: 2024-12-31T23:59:59Z',
      condition: {
        field: 'operation',
        value: ['github_create_milestone', 'github_update_milestone'],
      },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp for a milestone due date based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).
Examples:
- "end of this month" -> Last day of current month at 23:59:59Z
- "next Friday" -> Calculate next Friday's date at 23:59:59Z
- "in 2 weeks" -> Calculate 14 days from now at 23:59:59Z
- "December 31st" -> 2024-12-31T23:59:59Z (current year)
- "Q1 2025" -> 2025-03-31T23:59:59Z (end of Q1)

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the due date (e.g., "end of month", "next Friday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'milestone_number',
      title: 'Milestone Number',
      type: 'short-input',
      placeholder: 'e.g., 1',
      required: true,
      condition: {
        field: 'operation',
        value: ['github_get_milestone', 'github_update_milestone', 'github_delete_milestone'],
      },
    },
    {
      id: 'milestone_state',
      title: 'State Filter',
      type: 'dropdown',
      options: [
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
        { label: 'All', id: 'all' },
      ],
      condition: { field: 'operation', value: 'github_list_milestones' },
      mode: 'advanced',
    },
    {
      id: 'milestone_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Due Date', id: 'due_on' },
        { label: 'Completeness', id: 'completeness' },
      ],
      condition: { field: 'operation', value: 'github_list_milestones' },
      mode: 'advanced',
    },
    {
      id: 'reaction_content',
      title: 'Reaction',
      type: 'dropdown',
      options: [
        { label: '👍 +1', id: '+1' },
        { label: '👎 -1', id: '-1' },
        { label: '😄 Laugh', id: 'laugh' },
        { label: '😕 Confused', id: 'confused' },
        { label: '❤️ Heart', id: 'heart' },
        { label: '🎉 Hooray', id: 'hooray' },
        { label: '🚀 Rocket', id: 'rocket' },
        { label: '👀 Eyes', id: 'eyes' },
      ],
      required: true,
      condition: {
        field: 'operation',
        value: ['github_create_issue_reaction', 'github_create_comment_reaction'],
      },
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: {
        field: 'operation',
        value: ['github_create_issue_reaction', 'github_delete_issue_reaction'],
      },
    },
    {
      id: 'reaction_id',
      title: 'Reaction ID',
      type: 'short-input',
      placeholder: 'e.g., 12345678',
      required: true,
      condition: {
        field: 'operation',
        value: ['github_delete_issue_reaction', 'github_delete_comment_reaction'],
      },
    },
    {
      id: 'comment_id',
      title: 'Comment ID',
      type: 'short-input',
      placeholder: 'e.g., 987654321',
      required: true,
      condition: {
        field: 'operation',
        value: ['github_create_comment_reaction', 'github_delete_comment_reaction'],
      },
    },
    // Star operations reuse the existing owner/repo subBlocks
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: {
        field: 'operation',
        value: [
          'github_search_code',
          'github_search_commits',
          'github_search_issues',
          'github_search_repos',
          'github_search_users',
          'github_list_commits',
          'github_list_gists',
          'github_list_forks',
          'github_list_milestones',
          'github_list_stargazers',
          'github_list_branches',
          'github_get_pr_files',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'apiKey',
      title: 'GitHub Token',
      type: 'short-input',
      placeholder: 'Enter GitHub Token',
      password: true,
      required: true,
    },
    ...getTrigger('github_issue_opened').subBlocks,
    ...getTrigger('github_issue_closed').subBlocks,
    ...getTrigger('github_issue_comment').subBlocks,
    ...getTrigger('github_pr_opened').subBlocks,
    ...getTrigger('github_pr_closed').subBlocks,
    ...getTrigger('github_pr_merged').subBlocks,
    ...getTrigger('github_pr_comment').subBlocks,
    ...getTrigger('github_pr_reviewed').subBlocks,
    ...getTrigger('github_push').subBlocks,
    ...getTrigger('github_release_published').subBlocks,
    ...getTrigger('github_workflow_run').subBlocks,
    {
      id: 'commentType',
      title: 'Comment Type',
      type: 'dropdown',
      options: [
        { label: 'General PR Comment', id: 'pr_comment' },
        { label: 'File-specific Comment', id: 'file_comment' },
      ],
      condition: { field: 'operation', value: 'github_comment' },
      mode: 'advanced',
    },
    {
      id: 'path',
      title: 'File Path',
      type: 'short-input',
      placeholder: 'e.g., src/main.ts',
      condition: {
        field: 'operation',
        value: 'github_comment',
        and: {
          field: 'commentType',
          value: 'file_comment',
        },
      },
      mode: 'advanced',
    },
    {
      id: 'line',
      title: 'Line Number',
      type: 'short-input',
      placeholder: 'e.g., 42',
      condition: {
        field: 'operation',
        value: 'github_comment',
        and: {
          field: 'commentType',
          value: 'file_comment',
        },
      },
      mode: 'advanced',
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      required: true,
      condition: { field: 'operation', value: 'github_create_pr_review' },
    },
    {
      id: 'event',
      title: 'Review Action',
      type: 'dropdown',
      options: [
        { label: 'Approve', id: 'APPROVE' },
        { label: 'Request changes', id: 'REQUEST_CHANGES' },
        { label: 'Comment', id: 'COMMENT' },
      ],
      required: true,
      condition: { field: 'operation', value: 'github_create_pr_review' },
    },
    {
      id: 'body',
      title: 'Review Body',
      type: 'long-input',
      placeholder: 'Review text (required for Request changes and Comment)',
      condition: { field: 'operation', value: 'github_create_pr_review' },
    },
    {
      id: 'commit_id',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'e.g., 6dcb09b (defaults to the latest commit)',
      condition: { field: 'operation', value: 'github_create_pr_review' },
      mode: 'advanced',
    },
    {
      id: 'ref',
      title: 'Git Reference',
      type: 'short-input',
      placeholder: 'e.g., main (leave empty for default branch)',
      condition: { field: 'operation', value: 'github_get_readme' },
      mode: 'advanced',
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: { field: 'operation', value: 'github_list_tags' },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page Number',
      type: 'short-input',
      placeholder: 'e.g., 1',
      condition: {
        field: 'operation',
        value: [
          'github_list_tags',
          'github_list_branches',
          'github_list_commits',
          'github_list_forks',
          'github_list_gists',
          'github_list_issue_comments',
          'github_list_issues',
          'github_list_milestones',
          'github_list_pr_comments',
          'github_list_prs',
          'github_list_releases',
          'github_list_stargazers',
          'github_list_workflow_runs',
          'github_list_workflows',
          'github_get_pr_files',
          'github_search_code',
          'github_search_commits',
          'github_search_issues',
          'github_search_repos',
          'github_search_users',
        ],
      },
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'github_pr',
      'github_comment',
      'github_repo_info',
      'github_latest_commit',
      'github_issue_comment',
      'github_list_issue_comments',
      'github_update_comment',
      'github_delete_comment',
      'github_list_pr_comments',
      'github_create_pr',
      'github_update_pr',
      'github_merge_pr',
      'github_list_prs',
      'github_get_pr_files',
      'github_close_pr',
      'github_request_reviewers',
      'github_create_pr_review',
      'github_get_file_content',
      'github_create_file',
      'github_update_file',
      'github_delete_file',
      'github_get_tree',
      'github_get_readme',
      'github_list_tags',
      'github_list_branches',
      'github_get_branch',
      'github_create_branch',
      'github_delete_branch',
      'github_get_branch_protection',
      'github_update_branch_protection',
      'github_create_issue',
      'github_update_issue',
      'github_list_issues',
      'github_get_issue',
      'github_close_issue',
      'github_add_labels',
      'github_remove_label',
      'github_add_assignees',
      'github_create_release',
      'github_update_release',
      'github_list_releases',
      'github_get_release',
      'github_get_latest_release',
      'github_delete_release',
      'github_list_workflows',
      'github_get_workflow',
      'github_trigger_workflow',
      'github_list_workflow_runs',
      'github_get_workflow_run',
      'github_cancel_workflow_run',
      'github_rerun_workflow',
      'github_list_projects',
      'github_get_project',
      'github_create_project',
      'github_update_project',
      'github_delete_project',
      'github_search_code',
      'github_search_commits',
      'github_search_issues',
      'github_search_repos',
      'github_search_users',
      'github_list_commits',
      'github_get_commit',
      'github_compare_commits',
      'github_create_gist',
      'github_get_gist',
      'github_list_gists',
      'github_update_gist',
      'github_delete_gist',
      'github_fork_gist',
      'github_star_gist',
      'github_unstar_gist',
      'github_fork_repo',
      'github_list_forks',
      'github_create_milestone',
      'github_get_milestone',
      'github_list_milestones',
      'github_update_milestone',
      'github_delete_milestone',
      'github_create_issue_reaction',
      'github_delete_issue_reaction',
      'github_create_comment_reaction',
      'github_delete_comment_reaction',
      'github_star_repo',
      'github_unstar_repo',
      'github_check_star',
      'github_list_stargazers',
    ],
    config: {
      tool: (params) => {
        switch (params.operation) {
          case 'github_pr':
            return 'github_pr'
          case 'github_comment':
            return 'github_comment'
          case 'github_repo_info':
            return 'github_repo_info'
          case 'github_latest_commit':
            return 'github_latest_commit'
          case 'github_issue_comment':
            return 'github_issue_comment'
          case 'github_list_issue_comments':
            return 'github_list_issue_comments'
          case 'github_update_comment':
            return 'github_update_comment'
          case 'github_delete_comment':
            return 'github_delete_comment'
          case 'github_list_pr_comments':
            return 'github_list_pr_comments'
          case 'github_create_pr':
            return 'github_create_pr'
          case 'github_update_pr':
            return 'github_update_pr'
          case 'github_merge_pr':
            return 'github_merge_pr'
          case 'github_list_prs':
            return 'github_list_prs'
          case 'github_get_pr_files':
            return 'github_get_pr_files'
          case 'github_close_pr':
            return 'github_close_pr'
          case 'github_request_reviewers':
            return 'github_request_reviewers'
          case 'github_create_pr_review':
            return 'github_create_pr_review'
          case 'github_get_file_content':
            return 'github_get_file_content'
          case 'github_create_file':
            return 'github_create_file'
          case 'github_update_file':
            return 'github_update_file'
          case 'github_delete_file':
            return 'github_delete_file'
          case 'github_get_tree':
            return 'github_get_tree'
          case 'github_get_readme':
            return 'github_get_readme'
          case 'github_list_tags':
            return 'github_list_tags'
          case 'github_list_branches':
            return 'github_list_branches'
          case 'github_get_branch':
            return 'github_get_branch'
          case 'github_create_branch':
            return 'github_create_branch'
          case 'github_delete_branch':
            return 'github_delete_branch'
          case 'github_get_branch_protection':
            return 'github_get_branch_protection'
          case 'github_update_branch_protection':
            return 'github_update_branch_protection'
          case 'github_create_issue':
            return 'github_create_issue'
          case 'github_update_issue':
            return 'github_update_issue'
          case 'github_list_issues':
            return 'github_list_issues'
          case 'github_get_issue':
            return 'github_get_issue'
          case 'github_close_issue':
            return 'github_close_issue'
          case 'github_add_labels':
            return 'github_add_labels'
          case 'github_remove_label':
            return 'github_remove_label'
          case 'github_add_assignees':
            return 'github_add_assignees'
          case 'github_create_release':
            return 'github_create_release'
          case 'github_update_release':
            return 'github_update_release'
          case 'github_list_releases':
            return 'github_list_releases'
          case 'github_get_release':
            return 'github_get_release'
          case 'github_get_latest_release':
            return 'github_get_latest_release'
          case 'github_delete_release':
            return 'github_delete_release'
          case 'github_list_workflows':
            return 'github_list_workflows'
          case 'github_get_workflow':
            return 'github_get_workflow'
          case 'github_trigger_workflow':
            return 'github_trigger_workflow'
          case 'github_list_workflow_runs':
            return 'github_list_workflow_runs'
          case 'github_get_workflow_run':
            return 'github_get_workflow_run'
          case 'github_cancel_workflow_run':
            return 'github_cancel_workflow_run'
          case 'github_rerun_workflow':
            return 'github_rerun_workflow'
          case 'github_list_projects':
            return 'github_list_projects'
          case 'github_get_project':
            return 'github_get_project'
          case 'github_create_project':
            return 'github_create_project'
          case 'github_update_project':
            return 'github_update_project'
          case 'github_delete_project':
            return 'github_delete_project'
          case 'github_search_code':
            return 'github_search_code'
          case 'github_search_commits':
            return 'github_search_commits'
          case 'github_search_issues':
            return 'github_search_issues'
          case 'github_search_repos':
            return 'github_search_repos'
          case 'github_search_users':
            return 'github_search_users'
          case 'github_list_commits':
            return 'github_list_commits'
          case 'github_get_commit':
            return 'github_get_commit'
          case 'github_compare_commits':
            return 'github_compare_commits'
          case 'github_create_gist':
            return 'github_create_gist'
          case 'github_get_gist':
            return 'github_get_gist'
          case 'github_list_gists':
            return 'github_list_gists'
          case 'github_update_gist':
            return 'github_update_gist'
          case 'github_delete_gist':
            return 'github_delete_gist'
          case 'github_fork_gist':
            return 'github_fork_gist'
          case 'github_star_gist':
            return 'github_star_gist'
          case 'github_unstar_gist':
            return 'github_unstar_gist'
          case 'github_fork_repo':
            return 'github_fork_repo'
          case 'github_list_forks':
            return 'github_list_forks'
          case 'github_create_milestone':
            return 'github_create_milestone'
          case 'github_get_milestone':
            return 'github_get_milestone'
          case 'github_list_milestones':
            return 'github_list_milestones'
          case 'github_update_milestone':
            return 'github_update_milestone'
          case 'github_delete_milestone':
            return 'github_delete_milestone'
          case 'github_create_issue_reaction':
            return 'github_create_issue_reaction'
          case 'github_delete_issue_reaction':
            return 'github_delete_issue_reaction'
          case 'github_create_comment_reaction':
            return 'github_create_comment_reaction'
          case 'github_delete_comment_reaction':
            return 'github_delete_comment_reaction'
          case 'github_star_repo':
            return 'github_star_repo'
          case 'github_unstar_repo':
            return 'github_unstar_repo'
          case 'github_check_star':
            return 'github_check_star'
          case 'github_list_stargazers':
            return 'github_list_stargazers'
          default:
            return 'github_repo_info'
        }
      },
      /**
       * Bridges the subBlock ids that do not match their tool's param name.
       *
       * A tool param is populated only when a subBlock's `id` equals it — the
       * serializer keys values by subBlock id, and nothing else renames them.
       * Each aliased field below renders, accepts input, and then arrives under
       * a name its tool never reads.
       *
       * Every alias is scoped to the operations whose tool actually declares
       * the target param, and that scoping is load-bearing. Seven of these
       * sources are `mode: 'advanced'`, and `shouldSerializeSubBlock`
       * (`serializer/index.ts:91-93`) serializes a non-empty advanced field
       * WITHOUT evaluating its condition. So a `milestone_title` left over from
       * an earlier operation is still in `params` after the user switches to,
       * say, Update PR — and an unscoped alias would rewrite it to `title` and
       * clobber the PR's own title with stale milestone data.
       *
       * Presence is tested rather than truthiness so that a deliberate `false`
       * or `'false'` is not mistaken for an unset field; only nullish and empty
       * defer to the tool's own default.
       *
       * `generic/handler.ts` merges `{ ...inputs, ...params(inputs) }` and
       * `providers/utils.ts` installs this as the provider `paramsTransform`,
       * spreading over the model's tool-call arguments — so emitting a key the
       * block did not supply would clobber a model-supplied value on the agent
       * path.
       *
       * On a tool call (Agent tool row, Pi, Human-in-the-loop) the operation
       * arrives only in `context`, so it is read through `mapperOperation`. A
       * value the user stored under a block-only id then reaches its tool param,
       * and an unset one emits nothing, leaving the model's own argument intact.
       */
      params: (params, context) => {
        const result: Record<string, unknown> = {}
        const operation = mapperOperation(params, context)

        const isSet = (value: unknown) => value !== undefined && value !== null && value !== ''

        for (const alias of GITHUB_PARAM_ALIASES) {
          if (!alias.operations.includes(operation)) continue
          const value = params[alias.from]
          if (!isSet(value)) continue
          result[alias.to] = alias.toBoolean ? value === true || value === 'true' : value
        }

        return result
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    owner: { type: 'string', description: 'Repository owner' },
    repo: { type: 'string', description: 'Repository name' },
    pullNumber: { type: 'number', description: 'Pull request number' },
    body: { type: 'string', description: 'Comment text or description' },
    apiKey: { type: 'string', description: 'GitHub access token' },
    commentType: { type: 'string', description: 'Comment type' },
    path: { type: 'string', description: 'File path' },
    line: { type: 'number', description: 'Line number' },
    side: { type: 'string', description: 'Comment side' },
    commitId: { type: 'string', description: 'Commit identifier' },
    branch: { type: 'string', description: 'Branch name' },
    issue_number: { type: 'number', description: 'Issue number' },
    comment_id: { type: 'number', description: 'Comment ID' },
    per_page: { type: 'number', description: 'Results per page' },
    title: { type: 'string', description: 'Title' },
    head: { type: 'string', description: 'Head branch' },
    base: { type: 'string', description: 'Base branch' },
    draft: { type: 'boolean', description: 'Draft status' },
    state: { type: 'string', description: 'State filter or value' },
    merge_method: { type: 'string', description: 'Merge method' },
    commit_title: { type: 'string', description: 'Commit title' },
    reviewers: { type: 'string', description: 'Reviewer usernames' },
    team_reviewers: { type: 'string', description: 'Team reviewer slugs' },
    event: { type: 'string', description: 'PR review action' },
    commit_id: { type: 'string', description: 'Commit SHA' },
    content: { type: 'string', description: 'File content' },
    message: { type: 'string', description: 'Commit message' },
    sha: { type: 'string', description: 'File or commit SHA' },
    ref: { type: 'string', description: 'Branch, tag, or commit reference' },
    protected: { type: 'string', description: 'Protection status filter' },
    required_status_checks: { type: 'json', description: 'Required status checks JSON' },
    enforce_admins: { type: 'boolean', description: 'Enforce for admins' },
    required_pull_request_reviews: { type: 'json', description: 'Required PR reviews JSON' },
    restrictions: { type: 'json', description: 'Push restrictions JSON' },
    labels: { type: 'string', description: 'Comma-separated labels' },
    assignees: { type: 'string', description: 'Comma-separated assignees' },
    name: { type: 'string', description: 'Label or release name' },
    tag_name: { type: 'string', description: 'Release tag name' },
    release_id: { type: 'number', description: 'Release ID' },
    prerelease: { type: 'boolean', description: 'Prerelease status' },
    workflow_id: { type: 'string', description: 'Workflow ID or filename' },
    run_id: { type: 'number', description: 'Workflow run ID' },
    status: { type: 'string', description: 'Status filter' },
    inputs: { type: 'string', description: 'Workflow inputs JSON' },
    owner_login: { type: 'string', description: 'Owner login' },
    owner_type: { type: 'string', description: 'Owner type (user or org)' },
    owner_id: { type: 'string', description: 'Owner node ID' },
    project_number: { type: 'number', description: 'Project number' },
    project_id: { type: 'string', description: 'Project node ID' },
    project_public: { type: 'boolean', description: 'Project public status' },
    q: { type: 'string', description: 'Search query with qualifiers' },
    sort: { type: 'string', description: 'Sort field' },
    order: { type: 'string', description: 'Sort order (asc or desc)' },
    author: { type: 'string', description: 'Author filter' },
    committer: { type: 'string', description: 'Committer filter' },
    since: { type: 'string', description: 'Date filter (since)' },
    until: { type: 'string', description: 'Date filter (until)' },
    gist_id: { type: 'string', description: 'Gist ID' },
    description: { type: 'string', description: 'Description' },
    files: { type: 'string', description: 'Files JSON object' },
    gist_public: { type: 'boolean', description: 'Public gist status' },
    username: { type: 'string', description: 'GitHub username' },
    organization: { type: 'string', description: 'Target organization for fork' },
    fork_name: { type: 'string', description: 'Custom name for fork' },
    default_branch_only: { type: 'boolean', description: 'Fork only default branch' },
    fork_sort: { type: 'string', description: 'Fork list sort field' },
    milestone_title: { type: 'string', description: 'Milestone title' },
    milestone_description: { type: 'string', description: 'Milestone description' },
    due_on: { type: 'string', description: 'Milestone due date' },
    milestone_number: { type: 'number', description: 'Milestone number' },
    milestone_state: { type: 'string', description: 'Milestone state filter' },
    milestone_sort: { type: 'string', description: 'Milestone sort field' },
    reaction_content: { type: 'string', description: 'Reaction type' },
    reaction_id: { type: 'number', description: 'Reaction ID' },
    page: { type: 'number', description: 'Page number for pagination' },
  },
  outputs: {
    content: { type: 'string', description: 'Response content' },
    metadata: { type: 'json', description: 'Response metadata' },
    // Trigger outputs
    action: { type: 'string', description: 'The action that was performed' },
    event_type: { type: 'string', description: 'Type of GitHub event' },
    repository: { type: 'string', description: 'Repository full name' },
    repository_name: { type: 'string', description: 'Repository name only' },
    repository_owner: { type: 'string', description: 'Repository owner username' },
    sender: { type: 'string', description: 'Username of the user who triggered the event' },
    sender_id: { type: 'string', description: 'User ID of the sender' },
    ref: { type: 'string', description: 'Git reference (for push events)' },
    before: { type: 'string', description: 'SHA of the commit before the push' },
    after: { type: 'string', description: 'SHA of the commit after the push' },
    commits: { type: 'string', description: 'Array of commit objects (for push events)' },
    pull_request: { type: 'string', description: 'Pull request object (for pull_request events)' },
    issue: { type: 'string', description: 'Issue object (for issues events)' },
    comment: { type: 'string', description: 'Comment object (for comment events)' },
    branch: { type: 'string', description: 'Branch name extracted from ref' },
    commit_message: { type: 'string', description: 'Latest commit message' },
    commit_author: { type: 'string', description: 'Author of the latest commit' },
  },
  triggers: {
    enabled: true,
    available: [
      'github_issue_opened',
      'github_issue_closed',
      'github_issue_comment',
      'github_pr_opened',
      'github_pr_closed',
      'github_pr_merged',
      'github_pr_comment',
      'github_pr_reviewed',
      'github_push',
      'github_release_published',
      'github_workflow_run',
    ],
  },
}

/** Operations only newer block versions offer. Each one's tool has the operation's own id. */
const GITHUB_V2_ONLY_TOOLS = [
  'github_list_check_runs',
  'github_get_commit_status',
  'github_create_commit_status',
  'github_list_commit_pulls',
  'github_list_pr_reviews',
  'github_list_pr_commits',
  'github_update_pr_branch',
  'github_reply_pr_comment',
  'github_list_review_threads',
  'github_reply_review_thread',
  'github_resolve_review_thread',
  'github_list_workflow_jobs',
  'github_job_logs',
  'github_rerun_failed_jobs',
  'github_list_workflow_artifacts',
  'github_download_artifact',
  'github_list_labels',
  'github_create_label',
  'github_remove_assignees',
  'github_list_sub_issues',
  'github_add_sub_issue',
  'github_remove_sub_issue',
  'github_get_release_by_tag',
  'github_generate_release_notes',
  'github_get_git_tree',
  'github_list_org_repos',
  'github_list_my_repos',
  'github_get_authenticated_user',
  'github_get_user',
] as const

const V2_ONLY_OPERATIONS: ReadonlySet<string> = new Set(GITHUB_V2_ONLY_TOOLS)

/**
 * A list that replaces what is on the issue: a comma-separated string, a JSON array, or an array.
 * Only an explicit `[]` gives an empty list, which clears the issue's current values.
 */
function parseReplacementList(value: unknown): unknown[] | undefined {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string') return undefined
  // Not any leading `[`: `[triage]` is a label name, not JSON.
  if (/^\s*\[\s*["{\]]/.test(value)) return parseOptionalJsonInput<unknown[]>(value, 'list')
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : undefined
}

const GITHUB_V2_PARSERS = {
  boolean: parseOptionalBooleanInput,
  integer: (value: unknown, label: string) =>
    parseOptionalNumberInput(value, label, { integer: true }),
  json: parseOptionalJsonInput,
  list: parseReplacementList,
} as const

/**
 * Fields newer block versions add, and the tool param each one fills. No id may be another tool's
 * param name: a filled advanced field is sent with every operation, so it would leak into that tool.
 */
const GITHUB_V2_FIELDS: ReadonlyArray<{
  from: string
  to: string
  operations: readonly string[]
  parse?: keyof typeof GITHUB_V2_PARSERS
}> = [
  { from: 'pr_include_files', to: 'includeFiles', operations: ['github_pr'], parse: 'boolean' },
  { from: 'comment_side', to: 'side', operations: ['github_comment'] },
  { from: 'comment_commit_id', to: 'commitId', operations: ['github_comment'] },
  { from: 'issue_comments_since', to: 'since', operations: ['github_list_issue_comments'] },
  { from: 'pr_comments_sort', to: 'sort', operations: ['github_list_pr_comments'] },
  { from: 'pr_comments_direction', to: 'direction', operations: ['github_list_pr_comments'] },
  { from: 'pr_comments_since', to: 'since', operations: ['github_list_pr_comments'] },
  { from: 'update_pr_base', to: 'base', operations: ['github_update_pr'] },
  { from: 'merge_commit_message', to: 'commit_message', operations: ['github_merge_pr'] },
  { from: 'merge_expected_head_sha', to: 'expected_head_sha', operations: ['github_merge_pr'] },
  { from: 'prs_head', to: 'head', operations: ['github_list_prs'] },
  { from: 'prs_base', to: 'base', operations: ['github_list_prs'] },
  { from: 'prs_sort', to: 'sort', operations: ['github_list_prs'] },
  { from: 'prs_direction', to: 'direction', operations: ['github_list_prs'] },
  {
    from: 'review_comments',
    to: 'comments',
    operations: ['github_create_pr_review'],
    parse: 'json',
  },
  {
    from: 'create_issue_milestone',
    to: 'milestone',
    operations: ['github_create_issue'],
    parse: 'integer',
  },
  { from: 'replace_labels', to: 'labels', operations: ['github_update_issue'], parse: 'list' },
  {
    from: 'replace_assignees',
    to: 'assignees',
    operations: ['github_update_issue'],
    parse: 'list',
  },
  {
    from: 'update_issue_milestone',
    to: 'milestone',
    operations: ['github_update_issue'],
    parse: 'integer',
  },
  { from: 'update_issue_state_reason', to: 'state_reason', operations: ['github_update_issue'] },
  { from: 'close_issue_reason', to: 'state_reason', operations: ['github_close_issue'] },
  { from: 'issues_assignee', to: 'assignee', operations: ['github_list_issues'] },
  { from: 'issues_creator', to: 'creator', operations: ['github_list_issues'] },
  { from: 'issues_labels', to: 'labels', operations: ['github_list_issues'] },
  { from: 'issues_milestone', to: 'milestone', operations: ['github_list_issues'] },
  { from: 'issues_updated_since', to: 'updated_since', operations: ['github_list_issues'] },
  { from: 'issues_sort', to: 'sort', operations: ['github_list_issues'] },
  { from: 'issues_direction', to: 'direction', operations: ['github_list_issues'] },
  {
    from: 'release_target_commitish',
    to: 'target_commitish',
    operations: ['github_create_release', 'github_update_release'],
  },
  {
    from: 'release_generate_notes',
    to: 'generate_release_notes',
    operations: ['github_create_release'],
    parse: 'boolean',
  },
  { from: 'release_make_latest', to: 'make_latest', operations: ['github_create_release'] },
  {
    from: 'update_release_draft',
    to: 'draft',
    operations: ['github_update_release'],
    parse: 'boolean',
  },
  {
    from: 'update_release_prerelease',
    to: 'prerelease',
    operations: ['github_update_release'],
    parse: 'boolean',
  },
  { from: 'runs_actor', to: 'actor', operations: ['github_list_workflow_runs'] },
  { from: 'runs_branch', to: 'branch', operations: ['github_list_workflow_runs'] },
  { from: 'runs_event', to: 'event', operations: ['github_list_workflow_runs'] },
  { from: 'runs_created', to: 'created', operations: ['github_list_workflow_runs'] },
  { from: 'runs_head_sha', to: 'head_sha', operations: ['github_list_workflow_runs'] },
  {
    from: 'rerun_debug_logging',
    to: 'enable_debug_logging',
    operations: ['github_rerun_workflow', 'github_rerun_failed_jobs'],
    parse: 'boolean',
  },
  {
    from: 'project_short_description',
    to: 'shortDescription',
    operations: ['github_update_project'],
  },
  { from: 'project_closed', to: 'closed', operations: ['github_update_project'], parse: 'boolean' },
  { from: 'commits_search_sort', to: 'sort', operations: ['github_search_commits'] },
  { from: 'issues_search_sort', to: 'sort', operations: ['github_search_issues'] },
  { from: 'users_search_sort', to: 'sort', operations: ['github_search_users'] },
  { from: 'commits_path', to: 'path', operations: ['github_list_commits'] },
  { from: 'commits_committer', to: 'committer', operations: ['github_list_commits'] },
  { from: 'compare_per_page', to: 'per_page', operations: ['github_compare_commits'] },
  { from: 'compare_page', to: 'page', operations: ['github_compare_commits'] },
  { from: 'create_milestone_state', to: 'state', operations: ['github_create_milestone'] },
  { from: 'update_milestone_state', to: 'state', operations: ['github_update_milestone'] },
  { from: 'milestones_direction', to: 'direction', operations: ['github_list_milestones'] },
  {
    from: 'tree_recursive',
    to: 'recursive',
    operations: ['github_get_git_tree'],
    parse: 'boolean',
  },
  { from: 'check_status', to: 'status', operations: ['github_list_check_runs'] },
  {
    from: 'run_attempts',
    to: 'filter',
    operations: ['github_list_check_runs', 'github_list_workflow_jobs'],
  },
  { from: 'status_state', to: 'state', operations: ['github_create_commit_status'] },
  { from: 'status_context', to: 'context', operations: ['github_create_commit_status'] },
  { from: 'status_description', to: 'description', operations: ['github_create_commit_status'] },
  {
    from: 'pullNumber',
    to: 'pullNumber',
    operations: ['github_list_review_threads'],
    parse: 'integer',
  },
  {
    from: 'update_expected_head_sha',
    to: 'expected_head_sha',
    operations: ['github_update_pr_branch'],
  },
  {
    from: 'threads_per_page',
    to: 'threadsPerPage',
    operations: ['github_list_review_threads'],
    parse: 'integer',
  },
  {
    from: 'comments_per_thread',
    to: 'commentsPerThread',
    operations: ['github_list_review_threads'],
    parse: 'integer',
  },
  { from: 'threads_cursor', to: 'cursor', operations: ['github_list_review_threads'] },
  { from: 'job_id', to: 'job_id', operations: ['github_job_logs'], parse: 'integer' },
  {
    from: 'log_max_characters',
    to: 'maxCharacters',
    operations: ['github_job_logs'],
    parse: 'integer',
  },
  { from: 'artifact_name', to: 'name', operations: ['github_list_workflow_artifacts'] },
  { from: 'artifact_file_name', to: 'file_name', operations: ['github_download_artifact'] },
  { from: 'label_name', to: 'name', operations: ['github_create_label'] },
  { from: 'label_color', to: 'color', operations: ['github_create_label'] },
  { from: 'label_description', to: 'description', operations: ['github_create_label'] },
  {
    from: 'sub_issue_id',
    to: 'sub_issue_id',
    operations: ['github_add_sub_issue', 'github_remove_sub_issue'],
    parse: 'integer',
  },
  {
    from: 'replace_parent',
    to: 'replace_parent',
    operations: ['github_add_sub_issue'],
    parse: 'boolean',
  },
  {
    from: 'notes_target_commitish',
    to: 'target_commitish',
    operations: ['github_generate_release_notes'],
  },
  { from: 'org_repo_type', to: 'type', operations: ['github_list_org_repos'] },
  { from: 'my_repo_visibility', to: 'visibility', operations: ['github_list_my_repos'] },
  { from: 'my_repo_affiliation', to: 'affiliation', operations: ['github_list_my_repos'] },
  { from: 'repos_sort', to: 'sort', operations: ['github_list_org_repos', 'github_list_my_repos'] },
  {
    from: 'repos_direction',
    to: 'direction',
    operations: ['github_list_org_repos', 'github_list_my_repos'],
  },
]

/**
 * The legacy mapping plus {@link GITHUB_V2_FIELDS}. On an operation older versions also offer, a
 * blank field emits nothing, so the request stays as it was. On a newer one it also drops a value
 * another operation left under the tool param's own name.
 */
const githubV2Params: NonNullable<NonNullable<BlockConfig['tools']['config']>['params']> = (
  params,
  context
) => {
  const result: Record<string, unknown> = {
    ...GitHubBlock.tools.config?.params?.(params, context),
  }
  const operation = mapperOperation(params, context)
  return failToolCallOnError(context, () => {
    for (const { from, to, operations, parse } of GITHUB_V2_FIELDS) {
      if (!operations.includes(operation)) continue
      const isNew = V2_ONLY_OPERATIONS.has(operation)
      const raw = isNew ? blockFieldOrToolArg(context, params[from], params[to]) : params[from]
      const isBlank = raw === undefined || raw === null || raw === ''
      const value = isBlank ? undefined : parse ? GITHUB_V2_PARSERS[parse](raw, to) : raw
      if (value !== undefined || isNew) result[to] = value
    }
    return result
  })
}

const selectVersionedGitHubTool = createVersionedToolSelector({
  baseToolSelector: (params) => (GitHubBlock.tools?.config as any)?.tool(params),
  suffix: '_v2',
  fallbackToolId: 'github_create_issue_v2',
})

export const GitHubV2Block: BlockConfig = {
  ...GitHubBlock,
  sunset: { status: 'legacy', replacedBy: 'github_v3' },
  type: 'github_v2',
  name: 'GitHub',
  hideFromToolbar: true,
  integrationType: IntegrationType.DevOps,
  canvasPresentation: {
    defaultTitle: 'GitHub',
    sentences: {
      byOperation: {
        ...GitHubBlock.canvasPresentation?.sentences?.byOperation,
        github_list_check_runs: [
          { text: 'List check runs for', field: 'ref', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_get_commit_status: [
          { text: 'Read the commit status of', field: 'ref', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_create_commit_status: [
          { text: 'Set the status of commit', field: 'sha', core: true },
          { text: 'to', field: 'status_state', core: true },
        ],
        github_list_commit_pulls: [
          { text: 'List pull requests for commit', field: 'sha', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_pr_reviews: [
          { text: 'List reviews of pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_pr_commits: [
          { text: 'List commits in pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_update_pr_branch: [
          { text: 'Update the branch of pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_reply_pr_comment: [
          { text: 'Reply', field: 'body', core: true },
          { text: 'to review comment', field: 'comment_id', core: true },
        ],
        github_list_review_threads: [
          { text: 'List review threads on pull request', field: 'pullNumber', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_reply_review_thread: [
          { text: 'Reply', field: 'body', core: true },
          { text: 'to review thread', field: 'threadId', core: true },
        ],
        github_resolve_review_thread: [
          { text: 'Resolve review thread', field: 'threadId', core: true },
        ],
        github_list_workflow_jobs: [
          { text: 'List jobs in workflow run', field: 'run_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_job_logs: [
          { text: 'Read logs of job', field: 'job_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_rerun_failed_jobs: [
          { text: 'Rerun failed jobs in workflow run', field: 'run_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_workflow_artifacts: [
          { text: 'List artifacts of workflow run', field: 'run_id', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_download_artifact: [
          { text: 'Download artifact', field: 'artifact_id', core: true },
          { text: 'from', field: 'repo' },
        ],
        github_list_labels: [{ text: 'List labels in', field: 'repo', core: true }],
        github_create_label: [
          { text: 'Create label', field: 'label_name', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_remove_assignees: [
          { text: 'Unassign', field: 'assignees', core: true },
          { text: 'from issue', field: 'issue_number', core: true },
        ],
        github_list_sub_issues: [
          { text: 'List sub-issues of issue', field: 'issue_number', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_add_sub_issue: [
          { text: 'Add sub-issue', field: 'sub_issue_id', core: true },
          { text: 'to issue', field: 'issue_number', core: true },
        ],
        github_remove_sub_issue: [
          { text: 'Remove sub-issue', field: 'sub_issue_id', core: true },
          { text: 'from issue', field: 'issue_number', core: true },
        ],
        github_get_release_by_tag: [
          { text: 'Read release tagged', field: 'tag_name', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_generate_release_notes: [
          { text: 'Generate release notes for', field: 'tag_name', core: true },
          { text: 'since', field: 'previous_tag_name' },
        ],
        github_get_git_tree: [
          { text: 'List the git tree at', field: 'ref', core: true },
          { text: 'in', field: 'repo' },
        ],
        github_list_org_repos: [
          { text: 'List repositories in organization', field: 'org', core: true },
        ],
        github_list_my_repos: [
          'List my repositories',
          { text: ', sorted by', field: 'repos_sort' },
        ],
        github_get_authenticated_user: ['Read the authenticated user'],
        github_get_user: [{ text: 'Read user', field: 'username', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        ...GITHUB_OPERATIONS,
        { label: 'List check runs', id: 'github_list_check_runs' },
        { label: 'Get commit status', id: 'github_get_commit_status' },
        { label: 'Create commit status', id: 'github_create_commit_status' },
        { label: 'List pull requests for commit', id: 'github_list_commit_pulls' },
        { label: 'List PR reviews', id: 'github_list_pr_reviews' },
        { label: 'List PR commits', id: 'github_list_pr_commits' },
        { label: 'Update PR branch', id: 'github_update_pr_branch' },
        { label: 'Reply to PR comment', id: 'github_reply_pr_comment' },
        { label: 'List review threads', id: 'github_list_review_threads' },
        { label: 'Reply to review thread', id: 'github_reply_review_thread' },
        { label: 'Resolve review thread', id: 'github_resolve_review_thread' },
        { label: 'List workflow jobs', id: 'github_list_workflow_jobs' },
        { label: 'Get job logs', id: 'github_job_logs' },
        { label: 'Rerun failed jobs', id: 'github_rerun_failed_jobs' },
        { label: 'List workflow artifacts', id: 'github_list_workflow_artifacts' },
        { label: 'Download artifact', id: 'github_download_artifact' },
        { label: 'List labels', id: 'github_list_labels' },
        { label: 'Create label', id: 'github_create_label' },
        { label: 'Remove issue assignees', id: 'github_remove_assignees' },
        { label: 'List sub-issues', id: 'github_list_sub_issues' },
        { label: 'Add sub-issue', id: 'github_add_sub_issue' },
        { label: 'Remove sub-issue', id: 'github_remove_sub_issue' },
        { label: 'Get release by tag', id: 'github_get_release_by_tag' },
        { label: 'Generate release notes', id: 'github_generate_release_notes' },
        { label: 'Get git tree', id: 'github_get_git_tree' },
        { label: 'List organization repositories', id: 'github_list_org_repos' },
        { label: 'List my repositories', id: 'github_list_my_repos' },
        { label: 'Get authenticated user', id: 'github_get_authenticated_user' },
        { label: 'Get user', id: 'github_get_user' },
      ],
      value: () => 'github_pr',
    },
    ...GitHubBlock.subBlocks.filter((subBlock) => subBlock.id !== 'operation'),

    {
      id: 'pr_include_files',
      title: 'Changed Files',
      type: 'dropdown',
      options: [
        { label: 'Include (default)', id: '' },
        { label: 'Skip', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_pr' },
      mode: 'advanced',
    },
    {
      id: 'comment_side',
      title: 'Diff Side',
      type: 'dropdown',
      options: [
        { label: 'Default (right)', id: '' },
        { label: 'Left (deletions)', id: 'LEFT' },
        { label: 'Right (additions or context)', id: 'RIGHT' },
      ],
      condition: {
        field: 'operation',
        value: 'github_comment',
        and: { field: 'commentType', value: 'file_comment' },
      },
      mode: 'advanced',
    },
    {
      id: 'comment_commit_id',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Defaults to the latest commit on the pull request',
      condition: {
        field: 'operation',
        value: 'github_comment',
        and: { field: 'commentType', value: 'file_comment' },
      },
      mode: 'advanced',
    },
    {
      id: 'issue_comments_since',
      title: 'Updated Since',
      type: 'short-input',
      placeholder: 'ISO 8601: 2024-01-01T00:00:00Z',
      condition: { field: 'operation', value: 'github_list_issue_comments' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "last week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'pr_comments_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default (created)', id: '' },
        { label: 'Created', id: 'created' },
        { label: 'Updated', id: 'updated' },
      ],
      condition: { field: 'operation', value: 'github_list_pr_comments' },
      mode: 'advanced',
    },
    {
      id: 'pr_comments_direction',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Default (descending)', id: '' },
        { label: 'Ascending', id: 'asc' },
        { label: 'Descending', id: 'desc' },
      ],
      condition: { field: 'operation', value: 'github_list_pr_comments' },
      mode: 'advanced',
    },
    {
      id: 'pr_comments_since',
      title: 'Updated Since',
      type: 'short-input',
      placeholder: 'ISO 8601: 2024-01-01T00:00:00Z',
      condition: { field: 'operation', value: 'github_list_pr_comments' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "last week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'update_pr_base',
      title: 'New Base Branch',
      type: 'short-input',
      placeholder: 'e.g., main (leave empty to keep the current base)',
      condition: { field: 'operation', value: 'github_update_pr' },
      mode: 'advanced',
    },
    {
      id: 'merge_commit_message',
      title: 'Commit Message',
      type: 'long-input',
      placeholder: 'Extra detail for the merge commit message',
      condition: { field: 'operation', value: 'github_merge_pr' },
      mode: 'advanced',
    },
    {
      id: 'merge_expected_head_sha',
      title: 'Expected Head SHA',
      type: 'short-input',
      placeholder: 'Merge only if the head of the pull request is this commit',
      condition: { field: 'operation', value: 'github_merge_pr' },
      mode: 'advanced',
    },
    {
      id: 'prs_head',
      title: 'Head Branch',
      type: 'short-input',
      placeholder: 'user:branch or organization:branch',
      condition: { field: 'operation', value: 'github_list_prs' },
      mode: 'advanced',
    },
    {
      id: 'prs_base',
      title: 'Base Branch',
      type: 'short-input',
      placeholder: 'e.g., main',
      condition: { field: 'operation', value: 'github_list_prs' },
      mode: 'advanced',
    },
    {
      id: 'prs_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default (created)', id: '' },
        { label: 'Created', id: 'created' },
        { label: 'Updated', id: 'updated' },
        { label: 'Popularity (comments)', id: 'popularity' },
        { label: 'Long-running', id: 'long-running' },
      ],
      condition: { field: 'operation', value: 'github_list_prs' },
      mode: 'advanced',
    },
    {
      id: 'prs_direction',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Default (descending)', id: '' },
        { label: 'Ascending', id: 'asc' },
        { label: 'Descending', id: 'desc' },
      ],
      condition: { field: 'operation', value: 'github_list_prs' },
      mode: 'advanced',
    },
    {
      id: 'review_comments',
      title: 'Inline Comments',
      type: 'code',
      placeholder:
        '[{"path": "src/app.ts", "line": 12, "side": "RIGHT", "body": "Handle the empty case"}]',
      condition: { field: 'operation', value: 'github_create_pr_review' },
      mode: 'advanced',
      language: 'json',
      wandConfig: {
        enabled: true,
        prompt: `Generate a JSON array of inline pull request review comments.
Each item needs "path" (file path in the diff), "line" (line number), "side" ("RIGHT" for added or unchanged lines, "LEFT" for deleted lines), and "body" (the comment).
For a multi-line comment also set "start_line" and "start_side".

Return ONLY the JSON array - no explanations, no markdown, no extra text.`,
        placeholder: 'Describe the inline comments...',
        generationType: 'json-object',
      },
    },
    {
      id: 'create_issue_milestone',
      title: 'Milestone Number',
      type: 'short-input',
      placeholder: 'e.g., 1',
      condition: { field: 'operation', value: 'github_create_issue' },
      mode: 'advanced',
    },
    {
      id: 'replace_labels',
      title: 'Replace Labels',
      type: 'short-input',
      placeholder: 'bug,enhancement (replaces all labels; [] clears them)',
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of GitHub label names based on the user's description.

Return ONLY the comma-separated list - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the labels...',
      },
    },
    {
      id: 'replace_assignees',
      title: 'Replace Assignees',
      type: 'short-input',
      placeholder: 'octocat,hubot (replaces all assignees; [] clears them)',
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of GitHub usernames based on the user's description.

Return ONLY the comma-separated list - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the assignees...',
      },
    },
    {
      id: 'update_issue_milestone',
      title: 'Milestone Number',
      type: 'short-input',
      placeholder: 'e.g., 1 (leave empty to keep the current milestone)',
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
    },
    {
      id: 'update_issue_state_reason',
      title: 'State Reason',
      type: 'dropdown',
      options: [
        { label: 'None', id: '' },
        { label: 'Completed', id: 'completed' },
        { label: 'Not planned', id: 'not_planned' },
        { label: 'Duplicate', id: 'duplicate' },
        { label: 'Reopened', id: 'reopened' },
      ],
      condition: { field: 'operation', value: 'github_update_issue' },
      mode: 'advanced',
    },
    {
      id: 'close_issue_reason',
      title: 'Close Reason',
      type: 'dropdown',
      options: [
        { label: 'None', id: '' },
        { label: 'Completed', id: 'completed' },
        { label: 'Not planned', id: 'not_planned' },
        { label: 'Duplicate', id: 'duplicate' },
      ],
      condition: { field: 'operation', value: 'github_close_issue' },
      mode: 'advanced',
    },
    {
      id: 'issues_assignee',
      title: 'Assignee',
      type: 'short-input',
      placeholder: 'Username, * for any assignee, or none',
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'issues_creator',
      title: 'Creator',
      type: 'short-input',
      placeholder: 'e.g., octocat',
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'issues_labels',
      title: 'Labels',
      type: 'short-input',
      placeholder: 'Comma-separated: bug,enhancement',
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of GitHub label names based on the user's description.

Return ONLY the comma-separated list - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the labels...',
      },
    },
    {
      id: 'issues_milestone',
      title: 'Milestone',
      type: 'short-input',
      placeholder: 'Milestone number, * for any, or none',
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'issues_updated_since',
      title: 'Updated Since',
      type: 'short-input',
      placeholder: 'ISO 8601: 2024-01-01T00:00:00Z',
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate an ISO 8601 timestamp based on the user's description.
The timestamp should be in the format: YYYY-MM-DDTHH:MM:SSZ (UTC timezone).

Return ONLY the timestamp string - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date (e.g., "last week")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'issues_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default (created)', id: '' },
        { label: 'Created', id: 'created' },
        { label: 'Updated', id: 'updated' },
        { label: 'Comments', id: 'comments' },
      ],
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'issues_direction',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Default (descending)', id: '' },
        { label: 'Ascending', id: 'asc' },
        { label: 'Descending', id: 'desc' },
      ],
      condition: { field: 'operation', value: 'github_list_issues' },
      mode: 'advanced',
    },
    {
      id: 'release_target_commitish',
      title: 'Target Branch or Commit',
      type: 'short-input',
      placeholder: 'e.g., main (unused if the tag already exists)',
      condition: { field: 'operation', value: ['github_create_release', 'github_update_release'] },
      mode: 'advanced',
    },
    {
      id: 'release_generate_notes',
      title: 'Generate Release Notes',
      type: 'dropdown',
      options: [
        { label: 'Default (no)', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_create_release' },
      mode: 'advanced',
    },
    {
      id: 'release_make_latest',
      title: 'Mark as Latest',
      type: 'dropdown',
      options: [
        { label: 'Default (yes)', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
        { label: 'By date and version', id: 'legacy' },
      ],
      condition: { field: 'operation', value: 'github_create_release' },
      mode: 'advanced',
    },
    {
      id: 'update_release_draft',
      title: 'Draft',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No (publish)', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_update_release' },
      mode: 'advanced',
    },
    {
      id: 'update_release_prerelease',
      title: 'Prerelease',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_update_release' },
      mode: 'advanced',
    },
    {
      id: 'runs_actor',
      title: 'Actor',
      type: 'short-input',
      placeholder: 'e.g., octocat',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'runs_branch',
      title: 'Branch',
      type: 'short-input',
      placeholder: 'e.g., main',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'runs_event',
      title: 'Event',
      type: 'short-input',
      placeholder: 'e.g., push or pull_request',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'runs_created',
      title: 'Created',
      type: 'short-input',
      placeholder: 'e.g., >=2024-01-01 or 2024-01-01..2024-01-31',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
      wandConfig: {
        enabled: true,
        prompt: `Generate a GitHub search date filter based on the user's description.
Examples: >=2024-01-01, <2024-02-01, 2024-01-01..2024-01-31

Return ONLY the date filter - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the date range (e.g., "since last Monday")...',
        generationType: 'timestamp',
      },
    },
    {
      id: 'runs_head_sha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Only runs for this commit',
      condition: { field: 'operation', value: 'github_list_workflow_runs' },
      mode: 'advanced',
    },
    {
      id: 'rerun_debug_logging',
      title: 'Debug Logging',
      type: 'dropdown',
      options: [
        { label: 'Default (off)', id: '' },
        { label: 'On', id: 'true' },
        { label: 'Off', id: 'false' },
      ],
      condition: {
        field: 'operation',
        value: ['github_rerun_workflow', 'github_rerun_failed_jobs'],
      },
      mode: 'advanced',
    },
    {
      id: 'project_short_description',
      title: 'Short Description',
      type: 'short-input',
      placeholder: 'New short description (leave empty for no change)',
      condition: { field: 'operation', value: 'github_update_project' },
      mode: 'advanced',
    },
    {
      id: 'project_closed',
      title: 'Project State',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Open', id: 'false' },
        { label: 'Closed', id: 'true' },
      ],
      condition: { field: 'operation', value: 'github_update_project' },
      mode: 'advanced',
    },
    {
      id: 'commits_search_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Best match', id: '' },
        { label: 'Author date', id: 'author-date' },
        { label: 'Committer date', id: 'committer-date' },
      ],
      condition: { field: 'operation', value: 'github_search_commits' },
      mode: 'advanced',
    },
    {
      id: 'issues_search_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Best match', id: '' },
        { label: 'Created', id: 'created' },
        { label: 'Updated', id: 'updated' },
        { label: 'Comments', id: 'comments' },
        { label: 'Reactions', id: 'reactions' },
        { label: 'Interactions', id: 'interactions' },
      ],
      condition: { field: 'operation', value: 'github_search_issues' },
      mode: 'advanced',
    },
    {
      id: 'users_search_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Best match', id: '' },
        { label: 'Followers', id: 'followers' },
        { label: 'Repositories', id: 'repositories' },
        { label: 'Joined', id: 'joined' },
      ],
      condition: { field: 'operation', value: 'github_search_users' },
      mode: 'advanced',
    },
    {
      id: 'commits_path',
      title: 'File Path',
      type: 'short-input',
      placeholder: 'Only commits that touch this path',
      condition: { field: 'operation', value: 'github_list_commits' },
      mode: 'advanced',
    },
    {
      id: 'commits_committer',
      title: 'Committer',
      type: 'short-input',
      placeholder: 'GitHub username or email address',
      condition: { field: 'operation', value: 'github_list_commits' },
      mode: 'advanced',
    },
    {
      id: 'compare_per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (max: 100)',
      condition: { field: 'operation', value: 'github_compare_commits' },
      mode: 'advanced',
    },
    {
      id: 'compare_page',
      title: 'Page',
      type: 'short-input',
      placeholder: 'e.g., 1',
      condition: { field: 'operation', value: 'github_compare_commits' },
      mode: 'advanced',
    },
    {
      id: 'create_milestone_state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'Default (open)', id: '' },
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
      ],
      condition: { field: 'operation', value: 'github_create_milestone' },
      mode: 'advanced',
    },
    {
      id: 'update_milestone_state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'No change', id: '' },
        { label: 'Open', id: 'open' },
        { label: 'Closed', id: 'closed' },
      ],
      condition: { field: 'operation', value: 'github_update_milestone' },
      mode: 'advanced',
    },
    {
      id: 'milestones_direction',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Default (ascending)', id: '' },
        { label: 'Ascending', id: 'asc' },
        { label: 'Descending', id: 'desc' },
      ],
      condition: { field: 'operation', value: 'github_list_milestones' },
      mode: 'advanced',
    },

    {
      id: 'ref',
      title: 'Commit, Branch, or Tag',
      type: 'short-input',
      placeholder: 'SHA, heads/branch, or tags/tag',
      condition: {
        field: 'operation',
        value: ['github_list_check_runs', 'github_get_commit_status'],
      },
      required: true,
    },
    {
      id: 'ref',
      title: 'Branch, Tag, or Tree SHA',
      type: 'short-input',
      placeholder: 'e.g., main',
      condition: { field: 'operation', value: 'github_get_git_tree' },
      required: true,
    },
    {
      id: 'tree_recursive',
      title: 'Include Subfolders',
      type: 'dropdown',
      options: [
        { label: 'Default (no)', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_get_git_tree' },
      mode: 'advanced',
    },
    {
      id: 'check_name',
      title: 'Check Name',
      type: 'short-input',
      placeholder: 'e.g., build',
      condition: { field: 'operation', value: 'github_list_check_runs' },
      mode: 'advanced',
    },
    {
      id: 'check_status',
      title: 'Status',
      type: 'dropdown',
      options: [
        { label: 'All', id: '' },
        { label: 'Queued', id: 'queued' },
        { label: 'In progress', id: 'in_progress' },
        { label: 'Completed', id: 'completed' },
      ],
      condition: { field: 'operation', value: 'github_list_check_runs' },
      mode: 'advanced',
    },
    {
      id: 'run_attempts',
      title: 'Include',
      type: 'dropdown',
      options: [
        { label: 'Default (latest)', id: '' },
        { label: 'Latest', id: 'latest' },
        { label: 'All', id: 'all' },
      ],
      condition: {
        field: 'operation',
        value: ['github_list_check_runs', 'github_list_workflow_jobs'],
      },
      mode: 'advanced',
    },
    {
      id: 'sha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'e.g., 6dcb09b5b57875f334f61aebed695e2e4193db5e',
      condition: { field: 'operation', value: 'github_create_commit_status' },
      required: true,
    },
    {
      id: 'sha',
      title: 'Commit SHA',
      type: 'short-input',
      placeholder: 'Commit SHA or branch name',
      condition: { field: 'operation', value: 'github_list_commit_pulls' },
      required: true,
    },
    {
      id: 'status_state',
      title: 'State',
      type: 'dropdown',
      options: [
        { label: 'Pending', id: 'pending' },
        { label: 'Success', id: 'success' },
        { label: 'Failure', id: 'failure' },
        { label: 'Error', id: 'error' },
      ],
      condition: { field: 'operation', value: 'github_create_commit_status' },
      required: true,
    },
    {
      id: 'status_context',
      title: 'Context',
      type: 'short-input',
      placeholder: 'e.g., ci/build (default: default)',
      condition: { field: 'operation', value: 'github_create_commit_status' },
      mode: 'advanced',
    },
    {
      id: 'status_description',
      title: 'Description',
      type: 'short-input',
      placeholder: 'e.g., The build succeeded',
      condition: { field: 'operation', value: 'github_create_commit_status' },
      mode: 'advanced',
    },
    {
      id: 'target_url',
      title: 'Target URL',
      type: 'short-input',
      placeholder: 'https://ci.example.com/build/1',
      condition: { field: 'operation', value: 'github_create_commit_status' },
      mode: 'advanced',
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      condition: {
        field: 'operation',
        value: [
          'github_list_pr_reviews',
          'github_list_pr_commits',
          'github_update_pr_branch',
          'github_reply_pr_comment',
        ],
      },
      required: true,
    },
    {
      id: 'pullNumber',
      title: 'Pull Request Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      condition: { field: 'operation', value: 'github_list_review_threads' },
      required: true,
    },
    {
      id: 'update_expected_head_sha',
      title: 'Expected Head SHA',
      type: 'short-input',
      placeholder: 'Update only if the head of the pull request is this commit',
      condition: { field: 'operation', value: 'github_update_pr_branch' },
      mode: 'advanced',
    },
    {
      id: 'comment_id',
      title: 'Review Comment ID',
      type: 'short-input',
      placeholder: 'ID of a top-level review comment',
      condition: { field: 'operation', value: 'github_reply_pr_comment' },
      required: true,
    },
    {
      id: 'threadId',
      title: 'Review Thread ID',
      type: 'short-input',
      placeholder: 'Thread ID from List review threads',
      condition: {
        field: 'operation',
        value: ['github_reply_review_thread', 'github_resolve_review_thread'],
      },
      required: true,
    },
    {
      id: 'body',
      title: 'Reply',
      type: 'long-input',
      placeholder: 'Enter reply text',
      condition: {
        field: 'operation',
        value: ['github_reply_pr_comment', 'github_reply_review_thread'],
      },
      required: true,
    },
    {
      id: 'threads_per_page',
      title: 'Threads Per Page',
      type: 'short-input',
      placeholder: 'e.g., 50 (default: 50, max: 100)',
      condition: { field: 'operation', value: 'github_list_review_threads' },
      mode: 'advanced',
    },
    {
      id: 'comments_per_thread',
      title: 'Comments Per Thread',
      type: 'short-input',
      placeholder: 'e.g., 50 (default: 50, max: 100)',
      condition: { field: 'operation', value: 'github_list_review_threads' },
      mode: 'advanced',
    },
    {
      id: 'threads_cursor',
      title: 'Cursor',
      type: 'short-input',
      placeholder: 'endCursor from the previous page',
      condition: { field: 'operation', value: 'github_list_review_threads' },
      mode: 'advanced',
    },
    {
      id: 'run_id',
      title: 'Run ID',
      type: 'short-input',
      placeholder: 'e.g., 123456789',
      condition: {
        field: 'operation',
        value: [
          'github_list_workflow_jobs',
          'github_rerun_failed_jobs',
          'github_list_workflow_artifacts',
        ],
      },
      required: true,
    },
    {
      id: 'job_id',
      title: 'Job ID',
      type: 'short-input',
      placeholder: 'Job ID from List workflow jobs',
      condition: { field: 'operation', value: 'github_job_logs' },
      required: true,
    },
    {
      id: 'log_max_characters',
      title: 'Max Characters',
      type: 'short-input',
      placeholder: 'e.g., 20000 (default: 20000, max: 200000)',
      condition: { field: 'operation', value: 'github_job_logs' },
      mode: 'advanced',
    },
    {
      id: 'artifact_name',
      title: 'Artifact Name',
      type: 'short-input',
      placeholder: 'Only artifacts with this name',
      condition: { field: 'operation', value: 'github_list_workflow_artifacts' },
      mode: 'advanced',
    },
    {
      id: 'artifact_id',
      title: 'Artifact ID',
      type: 'short-input',
      placeholder: 'Artifact ID from List workflow artifacts',
      condition: { field: 'operation', value: 'github_download_artifact' },
      required: true,
    },
    {
      id: 'artifact_file_name',
      title: 'File Name',
      type: 'short-input',
      placeholder: 'e.g., build.zip',
      condition: { field: 'operation', value: 'github_download_artifact' },
      mode: 'advanced',
    },
    {
      id: 'label_name',
      title: 'Label Name',
      type: 'short-input',
      placeholder: 'e.g., bug',
      condition: { field: 'operation', value: 'github_create_label' },
      required: true,
    },
    {
      id: 'label_color',
      title: 'Color',
      type: 'short-input',
      placeholder: 'Hex code without #, e.g., f29513',
      condition: { field: 'operation', value: 'github_create_label' },
      mode: 'advanced',
    },
    {
      id: 'label_description',
      title: 'Description',
      type: 'short-input',
      placeholder: '100 characters or fewer',
      condition: { field: 'operation', value: 'github_create_label' },
      mode: 'advanced',
    },
    {
      id: 'issue_number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      condition: { field: 'operation', value: 'github_remove_assignees' },
      required: true,
    },
    {
      id: 'assignees',
      title: 'Assignees to Remove',
      type: 'short-input',
      placeholder: 'Comma-separated usernames',
      condition: { field: 'operation', value: 'github_remove_assignees' },
      required: true,
      wandConfig: {
        enabled: true,
        prompt: `Generate a comma-separated list of GitHub usernames based on the user's description.

Return ONLY the comma-separated list - no explanations, no quotes, no extra text.`,
        placeholder: 'Describe the assignees...',
      },
    },
    {
      id: 'issue_number',
      title: 'Parent Issue Number',
      type: 'short-input',
      placeholder: 'e.g., 123',
      condition: {
        field: 'operation',
        value: ['github_list_sub_issues', 'github_add_sub_issue', 'github_remove_sub_issue'],
      },
      required: true,
    },
    {
      id: 'sub_issue_id',
      title: 'Sub-Issue ID',
      type: 'short-input',
      placeholder: 'The id of the issue, not its number',
      condition: { field: 'operation', value: ['github_add_sub_issue', 'github_remove_sub_issue'] },
      required: true,
    },
    {
      id: 'replace_parent',
      title: 'Replace Current Parent',
      type: 'dropdown',
      options: [
        { label: 'Default (no)', id: '' },
        { label: 'Yes', id: 'true' },
        { label: 'No', id: 'false' },
      ],
      condition: { field: 'operation', value: 'github_add_sub_issue' },
      mode: 'advanced',
    },
    {
      id: 'tag_name',
      title: 'Tag Name',
      type: 'short-input',
      placeholder: 'e.g., v1.0.0',
      condition: {
        field: 'operation',
        value: ['github_get_release_by_tag', 'github_generate_release_notes'],
      },
      required: true,
    },
    {
      id: 'notes_target_commitish',
      title: 'Target Branch or Commit',
      type: 'short-input',
      placeholder: 'Required when the tag does not exist yet',
      condition: { field: 'operation', value: 'github_generate_release_notes' },
      mode: 'advanced',
    },
    {
      id: 'previous_tag_name',
      title: 'Previous Tag',
      type: 'short-input',
      placeholder: 'e.g., v0.9.0',
      condition: { field: 'operation', value: 'github_generate_release_notes' },
      mode: 'advanced',
    },
    {
      id: 'configuration_file_path',
      title: 'Configuration File',
      type: 'short-input',
      placeholder: 'e.g., .github/release.yml',
      condition: { field: 'operation', value: 'github_generate_release_notes' },
      mode: 'advanced',
    },
    {
      id: 'org',
      title: 'Organization',
      type: 'short-input',
      placeholder: 'e.g., github',
      condition: { field: 'operation', value: 'github_list_org_repos' },
      required: true,
    },
    {
      id: 'org_repo_type',
      title: 'Repository Type',
      type: 'dropdown',
      options: [
        { label: 'Default (all)', id: '' },
        { label: 'Public', id: 'public' },
        { label: 'Private', id: 'private' },
        { label: 'Forks', id: 'forks' },
        { label: 'Sources', id: 'sources' },
        { label: 'Member', id: 'member' },
      ],
      condition: { field: 'operation', value: 'github_list_org_repos' },
      mode: 'advanced',
    },
    {
      id: 'my_repo_visibility',
      title: 'Visibility',
      type: 'dropdown',
      options: [
        { label: 'Default (all)', id: '' },
        { label: 'Public', id: 'public' },
        { label: 'Private', id: 'private' },
      ],
      condition: { field: 'operation', value: 'github_list_my_repos' },
      mode: 'advanced',
    },
    {
      id: 'my_repo_affiliation',
      title: 'Affiliation',
      type: 'short-input',
      placeholder: 'owner,collaborator,organization_member',
      condition: { field: 'operation', value: 'github_list_my_repos' },
      mode: 'advanced',
    },
    {
      id: 'repos_sort',
      title: 'Sort By',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Created', id: 'created' },
        { label: 'Updated', id: 'updated' },
        { label: 'Pushed', id: 'pushed' },
        { label: 'Full name', id: 'full_name' },
      ],
      condition: { field: 'operation', value: ['github_list_org_repos', 'github_list_my_repos'] },
      mode: 'advanced',
    },
    {
      id: 'repos_direction',
      title: 'Sort Direction',
      type: 'dropdown',
      options: [
        { label: 'Default', id: '' },
        { label: 'Ascending', id: 'asc' },
        { label: 'Descending', id: 'desc' },
      ],
      condition: { field: 'operation', value: ['github_list_org_repos', 'github_list_my_repos'] },
      mode: 'advanced',
    },
    {
      id: 'username',
      title: 'Username',
      type: 'short-input',
      placeholder: 'e.g., octocat',
      condition: { field: 'operation', value: 'github_get_user' },
      required: true,
    },
    {
      id: 'per_page',
      title: 'Results Per Page',
      type: 'short-input',
      placeholder: 'e.g., 30 (default: 30, max: 100)',
      condition: {
        field: 'operation',
        value: [
          'github_list_check_runs',
          'github_get_commit_status',
          'github_list_commit_pulls',
          'github_list_pr_reviews',
          'github_list_pr_commits',
          'github_list_workflow_jobs',
          'github_list_workflow_artifacts',
          'github_list_labels',
          'github_list_sub_issues',
          'github_list_org_repos',
          'github_list_my_repos',
        ],
      },
      mode: 'advanced',
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: 'e.g., 1',
      condition: {
        field: 'operation',
        value: [
          'github_list_check_runs',
          'github_get_commit_status',
          'github_list_commit_pulls',
          'github_list_pr_reviews',
          'github_list_pr_commits',
          'github_list_workflow_jobs',
          'github_list_workflow_artifacts',
          'github_list_labels',
          'github_list_sub_issues',
          'github_list_org_repos',
          'github_list_my_repos',
        ],
      },
      mode: 'advanced',
    },
  ],
  tools: {
    ...GitHubBlock.tools,
    access: [
      ...(GitHubBlock.tools?.access || []).map((toolId) => `${toolId}_v2`),
      ...GITHUB_V2_ONLY_TOOLS,
    ],
    config: {
      ...GitHubBlock.tools?.config,
      tool: (params) =>
        V2_ONLY_OPERATIONS.has(params.operation)
          ? params.operation
          : selectVersionedGitHubTool(params),
      params: githubV2Params,
    },
  },
  inputs: {
    ...GitHubBlock.inputs,
    pr_include_files: { type: 'string', description: 'Changed Files' },
    comment_side: { type: 'string', description: 'Diff Side' },
    comment_commit_id: { type: 'string', description: 'Commit SHA' },
    issue_comments_since: { type: 'string', description: 'Updated Since' },
    pr_comments_sort: { type: 'string', description: 'Sort By' },
    pr_comments_direction: { type: 'string', description: 'Sort Direction' },
    pr_comments_since: { type: 'string', description: 'Updated Since' },
    update_pr_base: { type: 'string', description: 'New Base Branch' },
    merge_commit_message: { type: 'string', description: 'Commit Message' },
    merge_expected_head_sha: { type: 'string', description: 'Expected Head SHA' },
    prs_head: { type: 'string', description: 'Head Branch' },
    prs_base: { type: 'string', description: 'Base Branch' },
    prs_sort: { type: 'string', description: 'Sort By' },
    prs_direction: { type: 'string', description: 'Sort Direction' },
    review_comments: {
      type: 'json',
      description: 'Inline review comments JSON array (needs a commit SHA)',
    },
    create_issue_milestone: { type: 'number', description: 'Milestone Number' },
    replace_labels: { type: 'string', description: 'Replace Labels' },
    replace_assignees: { type: 'string', description: 'Replace Assignees' },
    update_issue_milestone: { type: 'number', description: 'Milestone Number' },
    update_issue_state_reason: { type: 'string', description: 'State Reason' },
    close_issue_reason: { type: 'string', description: 'Close Reason' },
    issues_assignee: { type: 'string', description: 'Assignee' },
    issues_creator: { type: 'string', description: 'Creator' },
    issues_labels: { type: 'string', description: 'Labels' },
    issues_milestone: { type: 'string', description: 'Milestone' },
    issues_updated_since: { type: 'string', description: 'Updated Since' },
    issues_sort: { type: 'string', description: 'Sort By' },
    issues_direction: { type: 'string', description: 'Sort Direction' },
    release_target_commitish: { type: 'string', description: 'Target Branch or Commit' },
    release_generate_notes: { type: 'string', description: 'Generate Release Notes' },
    release_make_latest: { type: 'string', description: 'Mark as Latest' },
    update_release_draft: { type: 'string', description: 'Draft' },
    update_release_prerelease: { type: 'string', description: 'Prerelease' },
    runs_actor: { type: 'string', description: 'Actor' },
    runs_branch: { type: 'string', description: 'Branch' },
    runs_event: { type: 'string', description: 'Event' },
    runs_created: { type: 'string', description: 'Created' },
    runs_head_sha: { type: 'string', description: 'Commit SHA' },
    rerun_debug_logging: { type: 'string', description: 'Debug Logging' },
    project_short_description: { type: 'string', description: 'Short Description' },
    project_closed: { type: 'string', description: 'Project State' },
    commits_search_sort: { type: 'string', description: 'Sort By' },
    issues_search_sort: { type: 'string', description: 'Sort By' },
    users_search_sort: { type: 'string', description: 'Sort By' },
    commits_path: { type: 'string', description: 'File Path' },
    commits_committer: { type: 'string', description: 'Committer' },
    compare_per_page: { type: 'number', description: 'Results Per Page' },
    compare_page: { type: 'number', description: 'Page' },
    create_milestone_state: { type: 'string', description: 'State' },
    update_milestone_state: { type: 'string', description: 'State' },
    milestones_direction: { type: 'string', description: 'Sort Direction' },
    tree_recursive: { type: 'string', description: 'Include Subfolders' },
    check_name: { type: 'string', description: 'Check Name' },
    check_status: { type: 'string', description: 'Status' },
    run_attempts: { type: 'string', description: 'Latest results only, or all' },
    status_state: { type: 'string', description: 'Commit status state' },
    status_context: { type: 'string', description: 'Commit status context' },
    status_description: { type: 'string', description: 'Commit status description' },
    target_url: { type: 'string', description: 'URL linked from the commit status' },
    update_expected_head_sha: { type: 'string', description: 'Expected Head SHA' },
    threadId: { type: 'string', description: 'Review Thread ID' },
    threads_per_page: { type: 'number', description: 'Threads Per Page' },
    comments_per_thread: { type: 'number', description: 'Comments Per Thread' },
    threads_cursor: { type: 'string', description: 'Review thread page cursor' },
    job_id: { type: 'number', description: 'Job ID' },
    log_max_characters: { type: 'number', description: 'Characters of log tail to return' },
    artifact_name: { type: 'string', description: 'Artifact Name' },
    artifact_id: { type: 'number', description: 'Artifact ID' },
    artifact_file_name: { type: 'string', description: 'File Name' },
    label_name: { type: 'string', description: 'Label Name' },
    label_color: { type: 'string', description: 'Label color' },
    label_description: { type: 'string', description: 'Label description' },
    sub_issue_id: { type: 'number', description: 'Issue ID of the sub-issue (not its number)' },
    replace_parent: { type: 'boolean', description: 'Replace Current Parent' },
    notes_target_commitish: {
      type: 'string',
      description: 'Release notes target branch or commit',
    },
    previous_tag_name: { type: 'string', description: 'Previous Tag' },
    configuration_file_path: {
      type: 'string',
      description: 'Release notes configuration file path',
    },
    org: { type: 'string', description: 'Organization' },
    org_repo_type: { type: 'string', description: 'Repository Type' },
    my_repo_visibility: { type: 'string', description: 'Visibility' },
    my_repo_affiliation: { type: 'string', description: 'Affiliation' },
    repos_sort: { type: 'string', description: 'Repository list sort field' },
    repos_direction: { type: 'string', description: 'Repository list sort direction' },
  },
  outputs: {
    data: { type: 'json', description: 'Operation result data (API-aligned)' },
    file: { type: 'file', description: 'Downloaded workflow artifact (Download artifact)' },

    // Trigger outputs
    action: { type: 'string', description: 'The action that was performed' },
    event_type: { type: 'string', description: 'Type of GitHub event' },
    repository: { type: 'string', description: 'Repository full name' },
    repository_name: { type: 'string', description: 'Repository name only' },
    repository_owner: { type: 'string', description: 'Repository owner username' },
    sender: { type: 'string', description: 'Username of the user who triggered the event' },
    sender_id: { type: 'string', description: 'User ID of the sender' },
    ref: { type: 'string', description: 'Git reference (for push events)' },
    before: { type: 'string', description: 'SHA of the commit before the push' },
    after: { type: 'string', description: 'SHA of the commit after the push' },
    commits: { type: 'string', description: 'Array of commit objects (for push events)' },
    pull_request: { type: 'string', description: 'Pull request object (for pull_request events)' },
    issue: { type: 'string', description: 'Issue object (for issues events)' },
    comment: { type: 'string', description: 'Comment object (for comment events)' },
    branch: { type: 'string', description: 'Branch name extracted from ref' },
    commit_message: { type: 'string', description: 'Latest commit message' },
    commit_author: { type: 'string', description: 'Author of the latest commit' },
  },
}

export const GitHubV3Block: BlockConfig = {
  ...GitHubV2Block,
  type: 'github_v3',
  authMode: AuthMode.OAuth,
  hideFromToolbar: false,
  sunset: undefined,
  ...withSavedCredential(GitHubV2Block, {
    id: 'credential',
    type: 'oauth-input',
    serviceId: 'github-token',
    title: 'GitHub Credential',
  }),
}

export const GitHubBlockMeta = {
  tags: ['version-control', 'ci-cd'],
  url: 'https://github.com',
  templates: [
    {
      icon: GithubIcon,
      title: 'GitHub PR review assistant',
      prompt:
        'Create a knowledge base connected to my GitHub repo so it stays synced with my style guide and coding standards. Then build a workflow that reviews new pull requests against it, checks for common issues and security vulnerabilities, and posts a review comment with specific suggestions.',
      modules: ['knowledge-base', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'automation'],
    },
    {
      icon: GithubIcon,
      title: 'GitHub changelog generator',
      prompt:
        'Build a scheduled workflow that runs every Friday, pulls all merged PRs from GitHub for the week, categorizes changes as features, fixes, or improvements, and generates a user-facing changelog document with clear descriptions.',
      modules: ['scheduled', 'agent', 'files', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'product', 'reporting', 'content'],
    },
    {
      icon: GithubIcon,
      title: 'GitHub docs auto-updater',
      prompt:
        'Create a knowledge base connected to my GitHub repository so code and docs stay synced. Then build a scheduled weekly workflow that detects API changes, compares them against the knowledge base to find outdated documentation, and either updates Notion pages directly or creates Linear tickets for the needed changes.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'sync', 'automation'],
      alsoIntegrations: ['notion', 'linear'],
    },
    {
      icon: GithubIcon,
      title: 'GitHub repository search',
      prompt:
        'Create a knowledge base connected to my GitHub repository so all source files, READMEs, and pull request descriptions are automatically synced and searchable. Then build an agent I can ask things like "where do we handle Stripe webhooks?" or "what changed in the auth module last month?" and get answers with file and PR citations.',
      modules: ['knowledge-base', 'agent'],
      category: 'engineering',
      tags: ['engineering', 'research', 'devops'],
    },
    {
      icon: GithubIcon,
      title: 'GitHub release notes drafter',
      prompt:
        'Build a workflow triggered when a GitHub release tag is created. Pull every merged pull request and commit since the previous tag, group them by feature, fix, and chore, draft customer-facing release notes, and post the draft as a comment on the release for final approval.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['engineering', 'content', 'devops'],
    },
    {
      icon: Calendar,
      title: 'GitHub weekly team digest',
      prompt:
        "Build a scheduled workflow that runs every Friday, pulls the week's GitHub commits, closed Linear issues, and key Slack conversations, then emails a formatted weekly summary to the team.",
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'productivity',
      tags: ['engineering', 'team', 'reporting'],
      alsoIntegrations: ['linear', 'slack'],
    },

    {
      icon: GithubIcon,
      title: 'Link GitHub pull requests to Jira tickets',
      prompt:
        'Build a workflow that monitors GitHub pull requests and automatically transitions linked Jira issues when PRs are opened or merged, keeping your project board accurate without any manual updates.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['jira'],
    },
    {
      icon: GithubIcon,
      title: 'Sync GitHub events with Linear issues',
      prompt:
        'Build a workflow that creates Linear issues from GitHub pull requests and commits, and automatically updates their status when a PR is merged.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['linear'],
    },
    {
      icon: GithubIcon,
      title: 'Get GitHub activity alerts in Slack',
      prompt:
        'Create an agent that watches GitHub for new pull requests, commits, issues, or deployments and posts formatted Slack notifications so your engineering team never misses a critical event.',
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['automation', 'communication'],
      featured: true,
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'review-pull-request',
      description:
        'Fetch a GitHub PR, its changed files, and diff, then post a structured review comment.',
      content:
        '# Review Pull Request\n\nUse GitHub to read a pull request and leave a useful review.\n\n## Steps\n1. Get PR details for the given owner, repo, and PR number to read the title, description, and status.\n2. Get the PR files to see the changed paths and diffs.\n3. Assess the changes for correctness, missing tests, and risky edits.\n4. Post a PR comment summarizing the review with specific, actionable feedback.\n\n## Output\nConfirm the comment was posted and return a short summary of the findings: what looks good, what needs changes, and any blocking concerns.',
    },
    {
      name: 'triage-new-issue',
      description:
        'Read a GitHub issue, classify it, apply labels, and assign it to the right owner.',
      content:
        '# Triage New Issue\n\nUse GitHub to triage an incoming issue.\n\n## Steps\n1. Get the issue by owner, repo, and issue number to read its title and body.\n2. Classify it (bug, feature, question, docs) and judge its severity.\n3. Add the appropriate labels with Add issue labels.\n4. Assign the issue to the relevant owner with Add issue assignees.\n\n## Output\nReturn the applied labels, the assignee, and a one-line triage summary. If the issue lacks reproduction details, note what information is missing.',
    },
    {
      name: 'summarize-repo-activity',
      description:
        'Pull recent GitHub PRs, commits, and issues for a repo and produce a concise activity digest.',
      content:
        '# Summarize Repo Activity\n\nUse GitHub to build a status digest for a repository.\n\n## Steps\n1. List open pull requests and recent issues for the owner and repo.\n2. Get the latest commit to anchor the digest in time.\n3. Group activity into in-progress work, newly opened items, and anything stalled or awaiting review.\n\n## Output\nReturn a digest with three sections: open PRs (title, author, status), notable issues, and the latest commit. Keep it short enough to drop into a standup or Slack channel.',
    },
    {
      name: 'open-pull-request-with-changes',
      description:
        'Create a branch, commit a file change, and open a GitHub pull request for review.',
      content:
        '# Open Pull Request With Changes\n\nUse GitHub to land a change as a reviewable PR.\n\n## Steps\n1. Create a new branch off the default branch with Create branch.\n2. Create or update the target file on that branch with Create file or Update file, including a clear commit message.\n3. Open a pull request from the new branch with Create pull request, writing a descriptive title and body.\n4. Optionally request reviewers with Request PR reviewers.\n\n## Output\nReturn the new PR number and URL, the branch name, and the files changed so the requester can track it to merge.',
    },
  ],
} as const satisfies BlockMeta

export const GitHubV2BlockMeta = {
  tags: ['version-control', 'ci-cd'],
  url: 'https://github.com',
} as const satisfies BlockMeta
