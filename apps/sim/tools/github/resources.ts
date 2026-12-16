import type {
  GitHubCommitStatus,
  GitHubIssueSummary,
  GitHubLabel,
  GitHubRepositorySummary,
  GitHubUserProfile,
  GitHubUserSummary,
} from '@/tools/github/types'

/** A user as GitHub embeds it in other resources; `null` for a deleted account. */
export function toUserSummary(user: GitHubUserSummary | null): GitHubUserSummary | null {
  if (!user) return null
  return {
    login: user.login,
    id: user.id,
    avatar_url: user.avatar_url,
    html_url: user.html_url,
    type: user.type,
  }
}

/** The profile fields GitHub returns for every account, whichever token asks. */
export function toUserProfile(user: GitHubUserProfile): GitHubUserProfile {
  return {
    login: user.login,
    id: user.id,
    node_id: user.node_id,
    avatar_url: user.avatar_url,
    html_url: user.html_url,
    type: user.type,
    name: user.name ?? null,
    company: user.company ?? null,
    blog: user.blog ?? null,
    location: user.location ?? null,
    email: user.email ?? null,
    bio: user.bio ?? null,
    twitter_username: user.twitter_username ?? null,
    public_repos: user.public_repos,
    public_gists: user.public_gists,
    followers: user.followers,
    following: user.following,
    created_at: user.created_at,
    updated_at: user.updated_at,
  }
}

/** A repository label, without its archive details. */
export function toLabel(label: GitHubLabel): GitHubLabel {
  return {
    id: label.id,
    node_id: label.node_id,
    url: label.url,
    name: label.name,
    description: label.description ?? null,
    color: label.color,
    default: label.default,
  }
}

/** A commit status as it appears on its own and inside a combined status. */
export function toCommitStatus(status: GitHubCommitStatus): GitHubCommitStatus {
  return {
    id: status.id,
    state: status.state,
    context: status.context,
    description: status.description ?? null,
    target_url: status.target_url ?? null,
    created_at: status.created_at,
    updated_at: status.updated_at,
  }
}

/** An issue response, whose labels GitHub documents as either plain names or objects. */
export interface GitHubIssueResource extends Omit<GitHubIssueSummary, 'labels'> {
  labels?: Array<string | { name?: string; color?: string | null; description?: string | null }>
}

/** An issue with its labels in one shape, whichever form GitHub sent. */
export function toIssueSummary(issue: GitHubIssueResource): GitHubIssueSummary {
  return {
    id: issue.id,
    number: issue.number,
    title: issue.title,
    state: issue.state,
    state_reason: issue.state_reason ?? null,
    html_url: issue.html_url,
    repository_url: issue.repository_url,
    body: issue.body ?? null,
    user: toUserSummary(issue.user),
    labels: (issue.labels ?? []).map((label) =>
      typeof label === 'string'
        ? { name: label, color: null, description: null }
        : {
            name: label.name ?? '',
            color: label.color ?? null,
            description: label.description ?? null,
          }
    ),
    assignees: (issue.assignees ?? []).flatMap((assignee) => toUserSummary(assignee) ?? []),
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    closed_at: issue.closed_at ?? null,
  }
}

/** A repository from a list, where GitHub may omit the counts and settings. */
export function toRepositorySummary(repo: GitHubRepositorySummary): GitHubRepositorySummary {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    owner: toUserSummary(repo.owner),
    private: repo.private,
    html_url: repo.html_url,
    description: repo.description ?? null,
    fork: repo.fork,
    archived: repo.archived ?? null,
    visibility: repo.visibility ?? null,
    default_branch: repo.default_branch ?? null,
    language: repo.language ?? null,
    topics: repo.topics ?? [],
    stargazers_count: repo.stargazers_count ?? null,
    forks_count: repo.forks_count ?? null,
    open_issues_count: repo.open_issues_count ?? null,
    created_at: repo.created_at ?? null,
    updated_at: repo.updated_at ?? null,
    pushed_at: repo.pushed_at ?? null,
  }
}
