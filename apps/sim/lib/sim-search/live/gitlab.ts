import type { GitLabSearchKind } from '@/lib/api/contracts/mothership-assistant-tools'
import {
  dateSortDirection,
  hasDateBounds,
  nativeDateBounds,
  nativeText,
} from '@/lib/sim-search/live/dates'
import { readDiscussionSection } from '@/lib/sim-search/live/discussion'
import {
  array,
  isCommitSha,
  NativeSearchError,
  object,
  segment,
  string,
} from '@/lib/sim-search/live/http'
import { collectNativePages } from '@/lib/sim-search/live/pages'
import { significantTerms, termCoverage } from '@/lib/sim-search/live/text-match'
import type {
  NativeClient,
  NativeDocument,
  NativePage,
  NativeSearchInput,
} from '@/lib/sim-search/live/types'
import { encodeGitLabResourceId } from '@/tools/gitlab/utils'

/** Collections a search without a kind covers; commits must be asked for, as on GitHub. */
const GITLAB_DEFAULT_KINDS = ['issues', 'code', 'merge_requests'] as const

/** Collections searched only when a search names them, whatever else a source serves. */
export const GITLAB_OPT_IN_KINDS: readonly GitLabSearchKind[] = ['commits']

const GITLAB_SCOPES = {
  issues: 'issues',
  code: 'blobs',
  merge_requests: 'merge_requests',
  wiki: 'wiki_blobs',
  commits: 'commits',
} satisfies Record<GitLabSearchKind, string>

/** Scopes GitLab searches on one branch when given a `ref`. */
const GITLAB_REF_SCOPES = new Set(['blobs', 'wiki_blobs', 'commits'])

/** Where a search runs: a group, and the one branch a source is limited to. */
export interface GitLabSearchScope {
  groupId?: number
  ref?: string
}

/** Listing pages one commit search scans for a match when it matches messages itself. */
const GITLAB_COMMIT_LIST_MAX_PAGES = 5

/** Small pages keep long Markdown comments below the provider response byte ceiling. */
const GITLAB_DISCUSSION_PAGE_SIZE = 50
/** Changed files per diff page; each carries its patch, so the page bounds the response. */
const GITLAB_DIFF_PAGE_SIZE = 50

const GITLAB_COMMITS_NEED_ADVANCED_SEARCH =
  "GitLab commit search requires advanced search on this instance. Set project to search a project's recent commits."
const GITLAB_COMMITS_LISTED =
  'GitLab commit search needs advanced search (Premium) on this instance, so recent commits in this project were listed and matched against their messages.'

/**
 * The API path of a project named by ID or full path. A dot segment would let URL parsing resolve
 * the request away from the project, so it is refused.
 */
export function gitLabProjectPath(project: string): string {
  try {
    return `/api/v4/projects/${encodeGitLabResourceId(project)}`
  } catch {
    throw new NativeSearchError('unavailable', 'Invalid GitLab project reference.')
  }
}

/** Where a GitLab document opens in the browser, from its project's web URL. */
export function gitLabDocumentUrl(
  projectUrl: string,
  kind: string | undefined,
  id: string,
  revision?: string
): string {
  const path = id.split('/').map(segment).join('/')
  switch (kind) {
    case 'code':
      return `${projectUrl}/-/blob/${segment(revision || 'HEAD')}/${path}`
    case 'wiki':
      return `${projectUrl}/-/wikis/${path}`
    case 'commits':
      return `${projectUrl}/-/commit/${segment(id)}`
    default:
      return `${projectUrl}/-/${kind}/${segment(id)}`
  }
}

function document(row: Record<string, unknown>, kind: string): NativeDocument {
  return {
    accessMetadata: {
      confidential: row.confidential,
      authorId: object(row.author).id,
      /** Older merge request payloads carry only the single, deprecated `assignee`. */
      assigneeIds: Array.isArray(row.assignees)
        ? array(row.assignees).map((person) => person.id)
        : [object(row.assignee).id].filter((id) => id !== undefined),
      state: row.state,
      labels: row.labels,
      milestone: row.milestone,
    },
    id: kind === 'code' || kind === 'wiki' ? string(row.path) : string(row.iid),
    container: string(row.project_id),
    kind,
    ...(kind === 'code' && string(row.ref) ? { revision: string(row.ref) } : {}),
    title: string(row.title) || string(row.filename) || string(row.path),
    url: string(row.web_url) || string(row.file_url),
    content: string(row.description) || string(row.data) || string(row.title),
    modifiedAt: string(row.updated_at),
    author: string(object(row.author).name),
  }
}

/** A commit as a document: its message is the content and its author date the timeline. */
function commitDocument(row: Record<string, unknown>, container: string): NativeDocument {
  const sha = string(row.id)
  const message = string(row.message) || string(row.title)
  const authored = Date.parse(string(row.authored_date))
  return {
    id: sha,
    container,
    kind: 'commits',
    title: string(row.title) || message.split('\n')[0] || sha.slice(0, 8),
    url: string(row.web_url),
    content: message,
    ...(Number.isFinite(authored) ? { modifiedAt: new Date(authored).toISOString() } : {}),
    author: string(row.author_name),
  }
}

/**
 * Whether the instance runs advanced search, which commit search requires. An administrator
 * token reads it from the application settings; any other token cannot, so the search itself
 * decides.
 */
async function gitLabAdvancedSearch(client: NativeClient): Promise<boolean | undefined> {
  try {
    const enabled = object(
      await client.json('/api/v4/application/settings', { memo: true })
    ).elasticsearch_search
    return typeof enabled === 'boolean' ? enabled : undefined
  } catch (error) {
    if (error instanceof NativeSearchError && [403, 404].includes(error.httpStatus ?? 0))
      return undefined
    throw error
  }
}

/**
 * Lists a project's commits newest first and keeps those whose message holds every query term,
 * for instances without advanced search and for date-bounded commit searches. Pages are the
 * size of one result page, and scanning stops at the first page with a match, so a page's matches
 * always fit the results and the cursor never skips one.
 */
async function listGitLabCommits(
  client: NativeClient,
  input: NativeSearchInput,
  project: string,
  page: number,
  ref?: string
): Promise<NativePage> {
  const dates = nativeDateBounds(input)
  const dated = hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters))
  const terms = significantTerms(nativeText(input))
  const documents: NativeDocument[] = []
  let next: number | undefined = page
  let capped = false
  for (
    let scanned = 0;
    next !== undefined && scanned < GITLAB_COMMIT_LIST_MAX_PAGES && documents.length === 0;
    scanned++
  ) {
    const response = await client.json(`${gitLabProjectPath(project)}/repository/commits`, {
      query: {
        per_page: String(input.limit),
        page: String(next),
        ...(ref ? { ref_name: ref } : {}),
        ...(dates.start ? { since: dates.start } : {}),
        ...(dates.end ? { until: dates.end } : {}),
      },
    })
    if (!Array.isArray(response) || response.length > input.limit)
      throw new NativeSearchError('unavailable', 'GitLab returned an invalid commit listing.')
    const rows = array(response)
    for (const row of rows)
      if (termCoverage(string(row.message), terms) === terms.length)
        documents.push(commitDocument(row, project))
    capped = rows.length === input.limit && next >= 10_000
    next = rows.length === input.limit && !capped ? next + 1 : undefined
  }
  return {
    documents,
    ...(next !== undefined ? { nextCursor: String(next) } : {}),
    ...(capped ? { partial: true, hasMore: true } : {}),
    ...(dated ? {} : { message: GITLAB_COMMITS_LISTED }),
  }
}

/**
 * Whether a commit search lists its project's commits instead of searching: GitLab's commit
 * search needs advanced search and filters neither by date nor oldest first, while the listing
 * does dates. A search without a project that cannot be served throws with a 400 status, which
 * moves a group search on to its projects.
 */
async function listsCommits(
  client: NativeClient,
  input: NativeSearchInput,
  project: string | undefined
): Promise<boolean> {
  if (dateSortDirection(input.filters) === 'asc')
    throw new NativeSearchError(
      'unavailable',
      'GitLab lists commits newest first; sort by newest or omit the sort.'
    )
  const dated = hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters))
  if (!dated && (await gitLabAdvancedSearch(client)) !== false) return false
  if (project) return true
  throw new NativeSearchError(
    'unavailable',
    dated
      ? 'GitLab filters commits by date only within a project. Set project to list its commits in that window.'
      : GITLAB_COMMITS_NEED_ADVANCED_SEARCH,
    undefined,
    400
  )
}

export async function searchGitLab(
  client: NativeClient,
  input: NativeSearchInput,
  { groupId, ref }: GitLabSearchScope = {}
): Promise<NativePage> {
  if (!input.native?.project && groupId === undefined) {
    const projects = array(
      await client.json('/api/v4/projects', {
        query: {
          membership: 'true',
          simple: 'true',
          per_page: '7',
          order_by: 'last_activity_at',
          sort: 'desc',
        },
        memo: true,
      })
    )
    const selected = projects.slice(0, 6)
    const pages: Promise<NativePage>[] = []
    for (const project of selected) {
      pages.push(
        searchGitLab(
          client,
          {
            ...input,
            native: {
              provider: 'gitlab',
              query: input.query,
              ...input.native,
              project: string(project.id),
            },
          },
          { ref }
        )
      )
    }
    const result = await collectNativePages(
      pages,
      'Searched your GitLab projects. Use a project ID or path to narrow the search and paginate.'
    )
    return {
      ...result,
      partial: result.partial || projects.length > 6,
      message:
        projects.length > 6
          ? `${result.message} Only six recently active projects were searched. Target a project for broader coverage.`
          : result.message,
    }
  }
  if (!input.native?.kind)
    return collectNativePages(
      GITLAB_DEFAULT_KINDS.map((kind) =>
        searchGitLab(
          client,
          {
            ...input,
            native: { provider: 'gitlab', query: input.query, ...input.native, kind },
          },
          { groupId, ref }
        )
      ),
      'Searched GitLab issues, merge requests, and code.'
    )
  const kind = input.native?.kind ?? 'issues'
  const scope = Object.hasOwn(GITLAB_SCOPES, kind)
    ? GITLAB_SCOPES[kind as GitLabSearchKind]
    : undefined
  if (!scope)
    throw new NativeSearchError(
      'unavailable',
      `GitLab supports ${Object.keys(GITLAB_SCOPES).join(', ')} search.`
    )
  const page = input.native?.cursor ?? '1'
  if (!/^\d{1,5}$/.test(page) || Number(page) < 1 || Number(page) > 10_000)
    throw new NativeSearchError('unavailable', 'Invalid GitLab page.')
  if (['code', 'wiki'].includes(kind) && hasDateBounds(input.filters))
    throw new NativeSearchError(
      'unavailable',
      'GitLab code/wiki search does not provide modification dates. Use issues or merge_requests for date-filtered search.'
    )
  const project = groupId === undefined ? input.native?.project : undefined
  if (kind === 'commits' && (await listsCommits(client, input, project)) && project)
    return listGitLabCommits(client, input, project, Number(page), ref)
  const groupPageLimit = Math.floor(10_000 / input.limit)
  if (groupId !== undefined && Number(page) > groupPageLimit)
    throw new NativeSearchError(
      'unavailable',
      'GitLab group search reached its result window. Narrow the query or target a project.'
    )
  const dates = nativeDateBounds(input)
  const listing = Boolean(
    project &&
      ['issues', 'merge_requests'].includes(kind) &&
      (hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters)))
  )
  let response: unknown
  try {
    response = await client.json(
      groupId !== undefined
        ? `/api/v4/groups/${groupId}/search`
        : listing
          ? `${gitLabProjectPath(project ?? '')}/${kind}`
          : project
            ? `${gitLabProjectPath(project)}/search`
            : '/api/v4/search',
      {
        query: {
          scope: listing ? 'all' : scope,
          ...(ref && !listing && GITLAB_REF_SCOPES.has(scope) ? { ref } : {}),
          ...(groupId !== undefined ? { exclude_forks: 'false', include_archived: 'true' } : {}),
          ...(nativeText(input) ? { search: nativeText(input) } : {}),
          ...(listing && dates.start ? { updated_after: dates.start } : {}),
          ...(listing && dates.end ? { updated_before: dates.end } : {}),
          ...(listing
            ? { order_by: 'updated_at', sort: dateSortDirection(input.filters) ?? 'desc' }
            : {}),
          per_page: String(input.limit),
          page,
        },
      }
    )
  } catch (error) {
    if (
      kind === 'commits' &&
      error instanceof NativeSearchError &&
      (error.httpStatus === 400 || error.httpStatus === 422)
    ) {
      if (project) return listGitLabCommits(client, input, project, Number(page), ref)
      throw new NativeSearchError(
        'unavailable',
        GITLAB_COMMITS_NEED_ADVANCED_SEARCH,
        undefined,
        error.httpStatus
      )
    }
    if (error instanceof NativeSearchError)
      throw new NativeSearchError(
        error.status,
        `GitLab ${kind} search: ${error.message}`,
        error.retryAfterSeconds,
        error.httpStatus,
        error.diagnosticCode
      )
    throw error
  }
  if (!Array.isArray(response) || response.length > input.limit)
    throw new NativeSearchError('unavailable', 'GitLab returned an invalid search response.')
  const data = array(response)
  const documents = data.map((row) =>
    kind === 'commits' ? commitDocument(row, string(row.project_id)) : document(row, kind)
  )
  const projects = new Map<string, string>()
  for (const item of documents) {
    if (groupId === undefined && !item.url && item.container) {
      let url = projects.get(item.container)
      if (!url) {
        url = string(object(await client.json(gitLabProjectPath(item.container))).web_url)
        projects.set(item.container, url)
      }
      item.url = gitLabDocumentUrl(url, kind, item.id, item.revision)
    }
  }
  const capped =
    groupId !== undefined && Number(page) === groupPageLimit && data.length === input.limit
  return {
    documents,
    ...(capped
      ? { partial: true, hasMore: true }
      : data.length === input.limit
        ? { nextCursor: String(Number(page) + 1) }
        : {}),
    message:
      'GitLab code/wiki/commits/global search availability depends on the instance plan and enabled search backend. Set project to narrow to a project ID or path.',
  }
}

/** One discussion thread: its first note, then each reply. System and internal notes are left out. */
function gitLabDiscussionEntry(discussion: Record<string, unknown>): string {
  return array(discussion.notes)
    .filter((note) => note.system !== true && note.internal !== true && note.confidential !== true)
    .map((note, index) => {
      const position = object(note.position)
      const path = string(position.new_path) || string(position.old_path)
      const line = string(position.new_line) || string(position.old_line)
      return [
        [
          index > 0 ? 'Reply' : note.type === 'DiffNote' ? 'Diff comment' : 'Comment',
          string(note.id),
          string(object(note.author).username) || 'Unknown author',
          string(note.created_at),
        ]
          .filter(Boolean)
          .join(' · '),
        string(note.updated_at) && note.updated_at !== note.created_at
          ? `Updated: ${string(note.updated_at)}`
          : '',
        path ? [path, line ? `line ${line}` : ''].filter(Boolean).join(' · ') : '',
        index === 0 && note.resolvable === true
          ? note.resolved === true
            ? 'Resolved'
            : 'Unresolved'
          : '',
        string(note.body),
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
}

function readGitLabDiscussion(client: NativeClient, path: string, label: string) {
  return readDiscussionSection(label, async (cursor) => {
    const page = cursor ?? '1'
    const response = await client.json(path, {
      query: { per_page: String(GITLAB_DISCUSSION_PAGE_SIZE), page },
    })
    if (!Array.isArray(response))
      throw new NativeSearchError('unavailable', 'returned an invalid discussion response')
    const rows = array(response)
    return {
      entries: rows.map(gitLabDiscussionEntry),
      ...(rows.length >= GITLAB_DISCUSSION_PAGE_SIZE
        ? { nextCursor: String(Number(page) + 1) }
        : {}),
    }
  })
}

/** One changed file's patch, or a line naming a diff GitLab withheld (too large, collapsed, generated). */
function gitLabDiffEntry(row: Record<string, unknown>): string {
  const name = string(row.new_path) || string(row.old_path)
  const change =
    row.new_file === true
      ? 'added'
      : row.deleted_file === true
        ? 'deleted'
        : row.renamed_file === true
          ? `renamed from ${string(row.old_path)}`
          : 'modified'
  const withheld =
    row.too_large === true
      ? 'too large'
      : row.collapsed === true
        ? 'collapsed'
        : row.generated_file === true
          ? 'generated'
          : string(row.diff)
            ? undefined
            : 'no text diff'
  return withheld
    ? `Diff withheld: ${name} (${change}), ${withheld}`
    : `### ${name} (${change})\n${string(row.diff)}`
}

/**
 * The changed files with their patches, within the shared discussion page and text budget.
 * Instances without the paginated merge request diffs endpoint answer it with 404 and serve
 * `legacyPath`'s `changes` instead.
 */
function readGitLabDiffs(client: NativeClient, path: string, legacyPath?: string) {
  return readDiscussionSection('Changes', async (cursor) => {
    const page = cursor ?? '1'
    let rows: Record<string, unknown>[]
    try {
      const response = await client.json(path, {
        query: { per_page: String(GITLAB_DIFF_PAGE_SIZE), page },
      })
      if (!Array.isArray(response))
        throw new NativeSearchError('unavailable', 'returned an invalid diff response')
      rows = array(response)
    } catch (error) {
      if (
        !legacyPath ||
        cursor ||
        !(error instanceof NativeSearchError) ||
        error.httpStatus !== 404
      )
        throw error
      return { entries: array(object(await client.json(legacyPath)).changes).map(gitLabDiffEntry) }
    }
    return {
      entries: rows.map(gitLabDiffEntry),
      ...(rows.length >= GITLAB_DIFF_PAGE_SIZE ? { nextCursor: String(Number(page) + 1) } : {}),
    }
  })
}

export async function readGitLab(
  client: NativeClient,
  id: string,
  project?: string,
  kind?: string,
  revision?: string
): Promise<NativeDocument> {
  if (!project) throw new NativeSearchError('unavailable', 'Missing GitLab project reference.')
  const path = gitLabProjectPath(project)
  if (kind === 'code') {
    const [metadata, row] = await Promise.all([
      client.json(path).then(object),
      client
        .json(`${path}/repository/files/${segment(id)}`, { query: { ref: revision || 'HEAD' } })
        .then(object),
    ])
    return {
      id,
      container: project,
      kind,
      revision,
      title: string(row.file_name),
      url: gitLabDocumentUrl(
        string(metadata.web_url),
        'code',
        id,
        revision || string(metadata.default_branch)
      ),
      content: Buffer.from(string(row.content), 'base64').toString('utf8'),
    }
  }
  if (kind === 'wiki') {
    const [metadata, row] = await Promise.all([
      client.json(path).then(object),
      client.json(`${path}/wikis/${segment(id.replace(/\.md$/, ''))}`).then(object),
    ])
    return {
      id,
      container: project,
      kind,
      title: string(row.title),
      url: `${string(metadata.web_url)}/-/wikis/${segment(id)}`,
      content: string(row.content),
    }
  }
  if (kind === 'commits') {
    if (!isCommitSha(id))
      throw new NativeSearchError('unavailable', 'Invalid GitLab commit reference.')
    const commitPath = `${path}/repository/commits/${segment(id)}`
    const [row, changes] = await Promise.all([
      client.json(commitPath).then(object),
      readGitLabDiffs(client, `${commitPath}/diff`),
    ])
    const commit = commitDocument(row, project)
    const stats = object(row.stats)
    return {
      ...commit,
      content: [
        changes.warning,
        `Commit ${string(row.id)}`,
        [string(row.author_name), string(row.authored_date)].filter(Boolean).join(' · '),
        string(stats.total) ? `+${string(stats.additions)} -${string(stats.deletions)}` : '',
        commit.content,
        changes.content,
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  if (!/^\d+$/.test(id))
    throw new NativeSearchError('unavailable', 'Invalid GitLab issue reference.')
  const mergeRequest = kind === 'merge_requests'
  const collection = mergeRequest ? 'merge_requests' : 'issues'
  const itemPath = `${path}/${collection}/${id}`
  const [row, discussion, changes] = await Promise.all([
    client.json(itemPath).then(object),
    readGitLabDiscussion(
      client,
      `${itemPath}/discussions`,
      mergeRequest ? 'Merge request discussion' : 'Issue discussion'
    ),
    mergeRequest ? readGitLabDiffs(client, `${itemPath}/diffs`, `${itemPath}/changes`) : undefined,
  ])
  return {
    ...document(row, collection),
    content: [
      discussion.warning,
      changes?.warning,
      `${mergeRequest ? `Merge request !${id}` : `Issue #${id}`}: ${string(row.title)}`,
      string(row.state) ? `State: ${string(row.state)}` : '',
      mergeRequest && string(row.source_branch)
        ? `Branches: ${string(row.source_branch)} → ${string(row.target_branch)}`
        : '',
      string(row.description),
      discussion.content,
      changes?.content,
    ]
      .filter(Boolean)
      .join('\n\n'),
  }
}
