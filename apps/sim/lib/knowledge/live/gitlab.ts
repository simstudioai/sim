import { normalizeEmail } from '@sim/utils/string'
import { LRUCache } from 'lru-cache'
import type { GitLabSearchKind } from '@/lib/api/contracts/mothership-assistant-tools'
import { dateSortDirection, hasDateBounds, nativeText } from '@/lib/knowledge/live/dates'
import { readDiscussionSection } from '@/lib/knowledge/live/discussion'
import {
  array,
  isCommitSha,
  NativeRefusal,
  NativeSearchError,
  object,
  segment,
  string,
} from '@/lib/knowledge/live/http'
import { collectNativePages, joinMessages } from '@/lib/knowledge/live/pages'
import {
  type LiveContributionRole,
  liveContributor,
  type NativeClient,
  type NativeDocument,
  type NativePage,
  type NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'
import { significantTerms, termCoverage, withoutStopwords } from '@/lib/knowledge/search/text-match'
import { verifiedGitLabEmail } from '@/connectors/gitlab/permissions'
import { encodeGitLabResourceId } from '@/tools/gitlab/utils'

/**
 * Collections every GitLab search backend matches word by word, requiring each one, so a
 * question's stopwords would be required words. Basic search matches code, wiki and commits
 * against the whole query as one string, where dropping a word would break an exact phrase.
 */
const GITLAB_WORD_MATCHED_KINDS: ReadonlySet<string> = new Set<GitLabSearchKind>([
  'issues',
  'merge_requests',
])

/**
 * The text GitLab searches for, without stopwords where every word is required. Dropping them in
 * this one pass avoids a retry, which a slow group search has no deadline left for. This applies
 * to native queries too: the kind fan-out passes every query on as a native one.
 */
const gitLabSearchText = (input: NativeSearchInput, kind: string) =>
  GITLAB_WORD_MATCHED_KINDS.has(kind) ? withoutStopwords(nativeText(input)) : nativeText(input)

/** Collections a search without a kind covers; commits must be asked for, as on GitHub. */
const GITLAB_DEFAULT_KINDS = ['issues', 'code', 'merge_requests'] as const

/** Collections whose items have an author, the only ones a person filter can apply to. */
const GITLAB_AUTHORED_KINDS: ReadonlySet<string> = new Set<GitLabSearchKind>([
  'issues',
  'merge_requests',
  'commits',
])
const GITLAB_NO_AUTHOR =
  'GitLab code and wiki have no author and are excluded from person-filtered searches; use kind issues, merge_requests or commits.'

/** Collections whose items carry no date, so a date-bounded search cannot filter them. */
export const GITLAB_UNDATED_KINDS: ReadonlySet<string> = new Set<GitLabSearchKind>(['code', 'wiki'])
const GITLAB_NO_DATES =
  'GitLab code and wiki have no dates and are excluded from date-filtered searches; use kind issues, merge_requests or commits.'

/** Whether a search naming no kind covers `kind`: a person filter needs an author, dates a date. */
export function coversGitLabKind(
  kind: string,
  person: unknown,
  filters: NativeSearchInput['filters']
): boolean {
  return (
    (!person || GITLAB_AUTHORED_KINDS.has(kind)) &&
    !(hasDateBounds(filters) && GITLAB_UNDATED_KINDS.has(kind))
  )
}

/** Why a search naming no kind and no person left out code and wiki: its date filter. */
export function undatedKindsNote(
  search: Pick<NativeSearchInput, 'native' | 'filters'>,
  person: unknown
): string | undefined {
  return !search.native?.kind && !person && hasDateBounds(search.filters)
    ? GITLAB_NO_DATES
    : undefined
}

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

/**
 * What of a repository a read may show: the paths a source's code scope covers and, for a source
 * limited to one ref, that ref. Merge request diffs and diff comments outside it are left out;
 * `null` shows no repository content at all, for a source that does not serve code.
 */
export interface GitLabCodeScope {
  allows: (path: string) => boolean
  ref?: string
}

/** Where a search runs: a group or the whole instance, and the one branch a source is limited to. */
export interface GitLabSearchScope {
  groupId?: number
  /** Searches every project the token can read, as a group search does its group's. */
  instance?: true
  /**
   * Names what a search backend's refusals are remembered under: whether it takes `exclude_forks`
   * depends only on the instance and the group's top-level group.
   */
  backend?: string
  ref?: string
  /** Limits results to the work of this GitLab user. */
  person?: GitLabPerson
}

/** The GitLab user a person filter names, and the verified emails their commits may carry. */
export interface GitLabPerson {
  id: number
  emails: string[]
  /** The person confirmed more emails than a commit search covers. */
  emailsCapped?: true
}

/** Secondary emails a person's commit filter accepts besides the primary one. */
const GITLAB_PERSON_MAX_EMAILS = 5

/**
 * The one active GitLab user whose primary email is `email`, as an administrator token sees it.
 * Only an administrator sees private primary emails; a public profile email is something a user
 * sets, not proof of who they are, so it never names a person here.
 */
export async function resolveGitLabPerson(
  client: NativeClient,
  email: string
): Promise<GitLabPerson> {
  const target = normalizeEmail(email)
  const rows = array(
    await client.json('/api/v4/users', {
      query: { search: target, per_page: '20' },
      memo: true,
    })
  )
  if (rows.length && rows.every((row) => !('email' in row)))
    throw new NativeRefusal(
      'person_filter_needs_admin',
      'GitLab person filters need an administrator token for this source.'
    )
  const matches = rows.filter((row) => verifiedGitLabEmail(row) === target)
  const [match] = matches
  const id = Number(match?.id)
  if (matches.length !== 1 || !Number.isSafeInteger(id))
    throw new NativeRefusal(
      'person_not_found',
      'No single active GitLab user has this verified email. Search without involving.'
    )
  const secondary = array(await client.json(`/api/v4/users/${id}/emails`, { memo: true }))
    .filter((row) => Number.isFinite(Date.parse(string(row.confirmed_at))))
    .map((row) => normalizeEmail(string(row.email)))
  const emails = [...new Set([target, ...secondary])].filter(Boolean)
  return {
    id,
    emails: emails.slice(0, GITLAB_PERSON_MAX_EMAILS),
    ...(emails.length > GITLAB_PERSON_MAX_EMAILS ? { emailsCapped: true as const } : {}),
  }
}

/** A person search's continuation: each listing's row offset, or `x` once it is exhausted. */
const GITLAB_MERGED_CURSOR = /^p(?:\.(?:\d{1,7}|x)){1,5}$/

/** Whether a cursor continues a person search rather than naming a page. */
export const isGitLabMergedCursor = (cursor: string) => GITLAB_MERGED_CURSOR.test(cursor)

/**
 * Up to one result page of rows from several listings of one endpoint (one per role or email),
 * merged in date order. Each listing is read from its own offset and only the rows the page takes
 * advance it, so no row is skipped and the merged order holds across pages. A row several
 * listings share is returned once.
 */
async function mergedListings(
  client: NativeClient,
  path: string,
  variants: Record<string, string>[],
  query: Record<string, string>,
  limit: number,
  cursor: string | undefined,
  order: { key: (row: Record<string, unknown>) => string; date: string; direction: 'asc' | 'desc' }
): Promise<{
  rows: Record<string, unknown>[]
  page: Pick<NativePage, 'nextCursor' | 'partial' | 'hasMore'>
}> {
  const offsets = cursor
    ? cursor
        .split('.')
        .slice(1)
        .map((part) => (part === 'x' ? null : Number(part)))
    : variants.map(() => 0)
  if (offsets.length !== variants.length)
    throw new NativeRefusal('cursor_stale', 'GitLab search options changed. Restart the search.')
  let capped = false
  const lists = await Promise.all(
    variants.map(async (variant, index) => {
      const offset = offsets[index] ?? null
      if (offset === null) return { offset, rows: [], exhausted: true }
      const page = Math.floor(offset / limit) + 1
      if (page > 10_000) {
        capped = true
        return { offset: null, rows: [], exhausted: true }
      }
      const response = await client.json(path, {
        query: { ...query, ...variant, per_page: String(limit), page: String(page) },
      })
      if (!Array.isArray(response) || response.length > limit)
        throw new NativeRefusal('invalid_response', 'GitLab returned an invalid listing.')
      return {
        offset,
        rows: array(response).slice(offset % limit),
        exhausted: response.length < limit,
      }
    })
  )
  const taken = lists.map(() => 0)
  const emitted = new Set<string>()
  const rows: Record<string, unknown>[] = []
  const sign = order.direction === 'asc' ? 1 : -1
  const time = (row: Record<string, unknown>) => Date.parse(string(row[order.date])) || 0
  while (rows.length < limit) {
    // A listing with more rows beyond what was read cannot be ordered against the others.
    if (lists.some((list, index) => !list.exhausted && taken[index] === list.rows.length)) break
    let best = -1
    for (const [index, list] of lists.entries()) {
      const head = list.rows[taken[index] ?? 0]
      const current = lists[best]?.rows[taken[best] ?? 0]
      if (head && (!current || sign * (time(head) - time(current)) < 0)) best = index
    }
    const row = lists[best]?.rows[taken[best] ?? 0]
    if (!row) break
    const key = order.key(row)
    for (const [index, list] of lists.entries())
      if (list.rows[taken[index] ?? 0] && order.key(list.rows[taken[index] ?? 0] ?? {}) === key)
        taken[index] = (taken[index] ?? 0) + 1
    if (!emitted.has(key)) rows.push(row)
    emitted.add(key)
  }
  const next = lists.map((list, index) =>
    list.offset === null || (list.exhausted && taken[index] === list.rows.length)
      ? 'x'
      : String(list.offset + (taken[index] ?? 0))
  )
  return {
    rows,
    page: next.some((part) => part !== 'x')
      ? { nextCursor: `p.${next.join('.')}` }
      : capped
        ? { partial: true, hasMore: true }
        : {},
  }
}

/**
 * Issues or merge requests the person authored, is assigned to, or (merge requests) reviews:
 * one listing per role, merged without duplicates. Each listing is a result page, and the cursor
 * continues all of them, so no item of a returned page is ever skipped.
 */
async function listGitLabPersonItems(
  client: NativeClient,
  input: NativeSearchInput,
  path: string,
  kind: 'issues' | 'merge_requests',
  person: GitLabPerson,
  cursor: string | undefined,
  wide: 'group' | 'instance' | undefined
): Promise<NativePage> {
  const roles =
    kind === 'merge_requests'
      ? ['author_id', 'assignee_id', 'reviewer_id']
      : ['author_id', 'assignee_id']
  const dates = nativeDateBounds(input)
  const text = gitLabSearchText(input, kind)
  const direction = dateSortDirection(input.filters) ?? 'desc'
  const { rows, page: continuation } = await mergedListings(
    client,
    path,
    roles.map((role) => ({ [role]: String(person.id) })),
    {
      ...(text ? { search: text } : {}),
      ...(dates.start ? { updated_after: dates.start } : {}),
      ...(dates.end ? { updated_before: dates.end } : {}),
      order_by: 'updated_at',
      sort: direction,
      /** Group listings leave out archived projects by default; group search includes them. */
      ...(wide ? { non_archived: 'false' } : {}),
      /** Instance listings default to the token's own items. */
      ...(wide === 'instance' ? { scope: 'all' } : {}),
    },
    input.limit,
    cursor,
    {
      key: (row) => `${string(row.project_id)}:${string(row.iid)}`,
      date: 'updated_at',
      direction,
    }
  )
  return { documents: rows.map((row) => document(row, kind)), ...continuation }
}

/** Listing pages one commit search scans for a match when it matches messages itself. */
const GITLAB_COMMIT_LIST_MAX_PAGES = 5

/** Small pages keep long Markdown comments below the provider response byte ceiling. */
const GITLAB_DISCUSSION_PAGE_SIZE = 50
/** Changed files per diff page; each carries its patch, so the page bounds the response. */
const GITLAB_DIFF_PAGE_SIZE = 50

const GITLAB_COMMITS_NEED_ADVANCED_SEARCH =
  "GitLab searches commits across a group only with advanced search. Set project to search one project's commits."
const GITLAB_COMMITS_LISTED =
  "GitLab could not search this project's commits, so its recent commits were listed and matched against their messages."

/**
 * The API path of a project named by ID or full path. A dot segment would let URL parsing resolve
 * the request away from the project, so it is refused.
 */
export function gitLabProjectPath(project: string): string {
  try {
    return `/api/v4/projects/${encodeGitLabResourceId(project)}`
  } catch {
    throw new NativeRefusal('invalid_reference', 'Invalid GitLab project reference.')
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
    contributors: [
      ...gitlabPerson('author', row.author),
      ...(Array.isArray(row.assignees)
        ? array(row.assignees).flatMap((person) => gitlabPerson('assignee', person))
        : gitlabPerson('assignee', row.assignee)),
      ...array(row.reviewers).flatMap((person) => gitlabPerson('reviewer', person)),
    ],
  }
}

/**
 * A commit as a document: its message is the content and its commit date the timeline, the date
 * GitLab's `since` and `until` filter on, so a rebased or cherry-picked commit dates where it
 * landed.
 */
function commitDocument(
  row: Record<string, unknown>,
  container: string,
  ref?: string
): NativeDocument {
  const sha = string(row.id)
  const message = string(row.message) || string(row.title)
  const committed = Date.parse(string(row.committed_date) || string(row.authored_date))
  return {
    // A ref-scoped search or listing returns only commits in that ref's history.
    ...(ref ? { accessMetadata: { ref } } : {}),
    id: sha,
    container,
    kind: 'commits',
    title: string(row.title) || message.split('\n')[0] || sha.slice(0, 8),
    url: string(row.web_url),
    content: message,
    ...(Number.isFinite(committed) ? { modifiedAt: new Date(committed).toISOString() } : {}),
    author: string(row.author_name),
    // A commit's author email is whatever the committer wrote, so it never names a person.
    contributors: liveContributor('author', { name: string(row.author_name) }),
  }
}

/** A GitLab account: its name and username. Its public email is self-declared, so it is not used. */
function gitlabPerson(role: LiveContributionRole, value: unknown) {
  const person = object(value)
  return liveContributor(role, {
    name: string(person.name),
    providerUserId: string(person.username),
  })
}

/**
 * Whether the instance runs advanced search, which group commit search requires. An administrator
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
      throw new NativeRefusal('invalid_response', 'GitLab returned an invalid commit listing.')
    const rows = array(response)
    for (const row of rows)
      if (termCoverage(string(row.message), terms) === terms.length)
        documents.push(commitDocument(row, project, ref))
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
 * Commits the person authored under any of their verified emails: one listing per email, which
 * GitLab filters by author, merged by SHA newest first. Each listing is a result page and the
 * cursor continues all of them, so no commit of a returned page is skipped.
 */
async function listGitLabPersonCommits(
  client: NativeClient,
  input: NativeSearchInput,
  project: string,
  cursor: string | undefined,
  person: GitLabPerson,
  ref?: string
): Promise<NativePage> {
  const dates = nativeDateBounds(input)
  const terms = significantTerms(nativeText(input))
  const emails = new Set(person.emails)
  const { rows, page: continuation } = await mergedListings(
    client,
    `${gitLabProjectPath(project)}/repository/commits`,
    person.emails.map((author) => ({ author })),
    {
      ...(ref ? { ref_name: ref } : {}),
      ...(dates.start ? { since: dates.start } : {}),
      ...(dates.end ? { until: dates.end } : {}),
    },
    input.limit,
    cursor,
    // GitLab lists commits newest committed first.
    { key: (row) => string(row.id), date: 'committed_date', direction: 'desc' }
  )
  return {
    documents: rows
      .filter(
        (row) =>
          emails.has(normalizeEmail(string(row.author_email))) &&
          termCoverage(string(row.message), terms) === terms.length
      )
      .map((row) => commitDocument(row, project, ref)),
    ...continuation,
    ...(person.emailsCapped
      ? {
          partial: true,
          message: `Commits were searched under the person's first ${GITLAB_PERSON_MAX_EMAILS} verified emails; they have more.`,
        }
      : {}),
  }
}

/**
 * The project whose commits a commit search lists instead of searching, if any. A project's
 * commits are searchable under basic search, but GitLab's commit search filters by neither date
 * nor author and never sorts oldest first, so dated and person searches list instead. Across a group, commit search needs advanced
 * search: a group search that cannot run throws with a 400 status, which moves it on to its
 * projects.
 */
async function commitListingProject(
  client: NativeClient,
  input: NativeSearchInput,
  project: string | undefined,
  person?: GitLabPerson
): Promise<string | undefined> {
  if (dateSortDirection(input.filters) === 'asc')
    throw new NativeRefusal(
      'unsupported_sort',
      'GitLab lists commits newest first; sort by newest or omit the sort.'
    )
  const listed =
    hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters)) || Boolean(person)
  if (project) return listed ? project : undefined
  if (!listed && (await gitLabAdvancedSearch(client)) !== false) return undefined
  throw new NativeRefusal(
    'commits_unsupported',
    listed
      ? 'GitLab filters commits by date or author only within a project. Set project to list its commits.'
      : GITLAB_COMMITS_NEED_ADVANCED_SEARCH,
    400
  )
}

/** Backends that last refused `exclude_forks`, a hint that lets their next code search send both at once. */
const REFUSED_FORK_OPTION = new LRUCache<string, true>({ max: 1000, ttl: 24 * 60 * 60 * 1000 })

/**
 * Backends that refused `exclude_forks` in the last hour, whose code searches leave it out. GitLab
 * counts a refused search against the account's searches per minute, and each server remembers
 * this per top-level group, so asking again sooner would spend a search on most code searches of
 * groups searched only a few times an hour; forks can be missing for this long once an instance
 * turns on exact code search.
 */
const PAUSED_FORK_OPTION = new LRUCache<string, true>({ max: 1000, ttl: 60 * 60 * 1000 })

/**
 * Exact code search leaves forks out of a group unless `exclude_forks` is false, and every other
 * search backend refuses the parameter with a 400, whatever its value, so the search retries
 * without it. For a backend that last refused it, the search without it starts at the same time
 * instead of after the refusal, or alone while the refusal is recent. When both are sent, the
 * answer with the parameter is used unless it was refused. A backend is remembered as refusing
 * only once the search without the parameter succeeds, so a 400 for the query itself is never
 * mistaken for one, and forgotten as soon as it accepts the parameter.
 */
async function searchGroupCode(
  request: (options?: Record<string, string>) => Promise<unknown>,
  backend: string | undefined
): Promise<unknown> {
  if (backend && PAUSED_FORK_OPTION.has(backend)) return request()
  // The request whose answer is used starts first, so it takes the search's request budget first.
  const withForkOption = request({ exclude_forks: 'false' })
  const withoutForkOption = backend && REFUSED_FORK_OPTION.has(backend) ? request() : undefined
  withoutForkOption?.catch(() => {})
  try {
    const response = await withForkOption
    if (backend) REFUSED_FORK_OPTION.delete(backend)
    return response
  } catch (error) {
    if (!(error instanceof NativeSearchError && error.httpStatus === 400)) throw error
    const response = await (withoutForkOption ?? request())
    if (backend) {
      REFUSED_FORK_OPTION.set(backend, true)
      PAUSED_FORK_OPTION.set(backend, true)
    }
    return response
  }
}

/**
 * Searches GitLab; a date-filtered search naming no kind says once why it left out code and wiki,
 * however many projects and kinds it fanned out to.
 */
export async function searchGitLab(
  client: NativeClient,
  input: NativeSearchInput,
  searchScope: GitLabSearchScope = {}
): Promise<NativePage> {
  const page = await searchGitLabScope(client, input, searchScope)
  const note = undatedKindsNote(input, searchScope.person)
  return note ? { ...page, message: joinMessages([page.message, note]) } : page
}

async function searchGitLabScope(
  client: NativeClient,
  input: NativeSearchInput,
  searchScope: GitLabSearchScope = {}
): Promise<NativePage> {
  const { groupId, instance, backend, ref, person } = searchScope
  const wide = groupId !== undefined ? 'group' : instance ? 'instance' : undefined
  if (!input.native?.project && !wide) {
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
        searchGitLabScope(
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
          { ref, person }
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
      GITLAB_DEFAULT_KINDS.filter((kind) => coversGitLabKind(kind, person, input.filters)).map(
        (kind) =>
          searchGitLabScope(
            client,
            {
              ...input,
              native: { provider: 'gitlab', query: input.query, ...input.native, kind },
            },
            searchScope
          )
      ),
      person
        ? `Searched GitLab issues and merge requests involving the person. ${GITLAB_NO_AUTHOR}`
        : hasDateBounds(input.filters)
          ? 'Searched GitLab issues and merge requests.'
          : 'Searched GitLab issues, merge requests, and code.'
    )
  const kind = input.native?.kind ?? 'issues'
  const scope = Object.hasOwn(GITLAB_SCOPES, kind)
    ? GITLAB_SCOPES[kind as GitLabSearchKind]
    : undefined
  if (!scope)
    throw new NativeRefusal(
      'unsupported_kind',
      `GitLab supports ${Object.keys(GITLAB_SCOPES).join(', ')} search.`
    )
  const cursor = input.native?.cursor
  // A person search continues several listings at once; every other search names one page.
  const merged = person ? cursor : undefined
  const page = person ? '1' : (cursor ?? '1')
  if (
    (merged !== undefined && !isGitLabMergedCursor(merged)) ||
    !/^\d{1,5}$/.test(page) ||
    Number(page) < 1 ||
    Number(page) > 10_000
  )
    throw new NativeRefusal('invalid_cursor', 'Invalid GitLab page.')
  if (GITLAB_UNDATED_KINDS.has(kind) && hasDateBounds(input.filters))
    throw new NativeRefusal(
      'date_filter_unsupported',
      'GitLab code/wiki search does not provide modification dates. Use issues or merge_requests for date-filtered search.'
    )
  if (person && !GITLAB_AUTHORED_KINDS.has(kind))
    throw new NativeRefusal('person_filter_unsupported', GITLAB_NO_AUTHOR)
  const project = wide ? undefined : input.native?.project
  const listed =
    kind === 'commits' ? await commitListingProject(client, input, project, person) : undefined
  if (listed)
    return person
      ? listGitLabPersonCommits(client, input, listed, merged, person, ref)
      : listGitLabCommits(client, input, listed, Number(page), ref)
  if (person && (kind === 'issues' || kind === 'merge_requests'))
    return listGitLabPersonItems(
      client,
      input,
      wide === 'group'
        ? `/api/v4/groups/${groupId}/${kind}`
        : wide === 'instance'
          ? `/api/v4/${kind}`
          : `${gitLabProjectPath(project ?? '')}/${kind}`,
      kind,
      person,
      merged,
      wide
    )
  const groupPageLimit = Math.floor(10_000 / input.limit)
  if (wide && Number(page) > groupPageLimit)
    throw new NativeRefusal(
      'result_window',
      `GitLab ${wide === 'instance' ? 'instance-wide' : 'group'} search reached its result window. Narrow the query or target a project.`
    )
  const dates = nativeDateBounds(input)
  const text = gitLabSearchText(input, kind)
  /** Only listings filter and sort by date: a project's, or across the instance. */
  const listing = Boolean(
    (project || wide === 'instance') &&
    ['issues', 'merge_requests'].includes(kind) &&
    (hasDateBounds(input.filters) || Boolean(dateSortDirection(input.filters)))
  )
  const request = (options: Record<string, string> = {}) =>
    client.json(
      groupId !== undefined
        ? `/api/v4/groups/${groupId}/search`
        : listing
          ? `${project ? gitLabProjectPath(project) : '/api/v4'}/${kind}`
          : project
            ? `${gitLabProjectPath(project)}/search`
            : '/api/v4/search',
      {
        query: {
          scope: listing ? 'all' : scope,
          ...(ref && !listing && GITLAB_REF_SCOPES.has(scope) ? { ref } : {}),
          ...(wide ? (listing ? { non_archived: 'false' } : { include_archived: 'true' }) : {}),
          ...(text ? { search: text } : {}),
          ...(listing && dates.start ? { updated_after: dates.start } : {}),
          ...(listing && dates.end ? { updated_before: dates.end } : {}),
          ...(listing
            ? { order_by: 'updated_at', sort: dateSortDirection(input.filters) ?? 'desc' }
            : {}),
          per_page: String(input.limit),
          page,
          ...options,
        },
      }
    )
  let response: unknown
  try {
    response = wide && kind === 'code' ? await searchGroupCode(request, backend) : await request()
  } catch (error) {
    if (
      kind === 'commits' &&
      error instanceof NativeSearchError &&
      (error.httpStatus === 400 || error.httpStatus === 422)
    ) {
      if (project) return listGitLabCommits(client, input, project, Number(page), ref)
      throw new NativeRefusal(
        'commits_unsupported',
        GITLAB_COMMITS_NEED_ADVANCED_SEARCH,
        error.httpStatus
      )
    }
    if (error instanceof NativeSearchError && !(error instanceof NativeRefusal))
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
    throw new NativeRefusal('invalid_response', 'GitLab returned an invalid search response.')
  const data = array(response)
  const documents = data.map((row) =>
    kind === 'commits'
      ? commitDocument(
          row,
          string(row.project_id),
          ref && GITLAB_REF_SCOPES.has(scope) ? ref : undefined
        )
      : document(row, kind)
  )
  const projects = new Map<string, string>()
  for (const item of documents) {
    if (!wide && !item.url && item.container) {
      let url = projects.get(item.container)
      if (!url) {
        url = string(
          object(await client.json(gitLabProjectPath(item.container), { memo: true })).web_url
        )
        projects.set(item.container, url)
      }
      item.url = gitLabDocumentUrl(url, kind, item.id, item.revision)
    }
  }
  const capped = wide && Number(page) === groupPageLimit && data.length === input.limit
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
function gitLabDiscussionEntry(
  discussion: Record<string, unknown>,
  codeScope?: GitLabCodeScope | null
): string {
  const notes = array(discussion.notes)
  // A thread opened on a diff line discusses that code, so it follows the code's scope.
  const anchor = object(notes[0]?.position)
  const anchorPaths = [string(anchor.new_path), string(anchor.old_path)].filter(Boolean)
  if (
    anchorPaths.length &&
    codeScope !== undefined &&
    !anchorPaths.every((path) => codeScope?.allows(path))
  )
    return ''
  return notes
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

function readGitLabDiscussion(
  client: NativeClient,
  path: string,
  label: string,
  codeScope?: GitLabCodeScope | null
) {
  return readDiscussionSection(label, async (cursor) => {
    const page = cursor ?? '1'
    const response = await client.json(path, {
      query: { per_page: String(GITLAB_DISCUSSION_PAGE_SIZE), page },
    })
    if (!Array.isArray(response))
      throw new NativeSearchError('unavailable', 'returned an invalid discussion response')
    const rows = array(response)
    return {
      entries: rows.map((row) => gitLabDiscussionEntry(row, codeScope)),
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
async function readGitLabDiffs(
  client: NativeClient,
  path: string,
  legacyPath?: string,
  codeScope?: GitLabCodeScope
): Promise<{ content: string; warning?: string }> {
  /** A diff shows a file only when every path it names is in scope. */
  const shown = (row: Record<string, unknown>) =>
    !codeScope ||
    [string(row.new_path), string(row.old_path)].filter(Boolean).every(codeScope.allows)
  const seen = new Set<string>()
  let hidden = 0
  const inScope = (rows: Record<string, unknown>[]) => {
    const kept = rows.filter(shown)
    hidden += rows.length - kept.length
    return kept
  }
  /** Files not listed before; an instance that ignores paging repeats them, ending the read. */
  const fresh = (rows: Record<string, unknown>[]) =>
    rows.filter((row) => {
      const key = `${string(row.old_path)}\u0000${string(row.new_path)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  const section = await readDiscussionSection('Changes', async (cursor) => {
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
      return {
        entries: inScope(fresh(array(object(await client.json(legacyPath)).changes))).map(
          gitLabDiffEntry
        ),
      }
    }
    const added = fresh(rows)
    return {
      entries: inScope(added).map(gitLabDiffEntry),
      ...(rows.length >= GITLAB_DIFF_PAGE_SIZE && added.length
        ? { nextCursor: String(Number(page) + 1) }
        : {}),
    }
  })
  return hidden
    ? {
        ...section,
        content: `${section.content}\n\n${hidden} changed ${hidden === 1 ? 'file falls' : 'files fall'} outside this source and ${hidden === 1 ? 'is' : 'are'} not shown.`,
      }
    : section
}

export async function readGitLab(
  client: NativeClient,
  id: string,
  project?: string,
  kind?: string,
  revision?: string,
  codeScope?: GitLabCodeScope | null
): Promise<NativeDocument> {
  if (!project) throw new NativeRefusal('invalid_reference', 'Missing GitLab project reference.')
  const path = gitLabProjectPath(project)
  if (kind === 'code') {
    const [metadata, row] = await Promise.all([
      client.json(path, { memo: true }).then(object),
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
      client.json(path, { memo: true }).then(object),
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
      throw new NativeRefusal('invalid_reference', 'Invalid GitLab commit reference.')
    const commitPath = `${path}/repository/commits/${segment(id)}`
    const [row, changes] = await Promise.all([
      client.json(commitPath).then(object),
      codeScope === null
        ? undefined
        : readGitLabDiffs(client, `${commitPath}/diff`, undefined, codeScope),
    ])
    const commit = commitDocument(row, project)
    const stats = object(row.stats)
    return {
      ...commit,
      content: [
        changes?.warning,
        `Commit ${string(row.id)}`,
        [string(row.author_name), string(row.authored_date)].filter(Boolean).join(' · '),
        string(stats.total) ? `+${string(stats.additions)} -${string(stats.deletions)}` : '',
        commit.content,
        changes?.content ?? 'Changes are not shown: they fall outside this source.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  if (!/^\d+$/.test(id))
    throw new NativeRefusal('invalid_reference', 'Invalid GitLab issue reference.')
  const mergeRequest = kind === 'merge_requests'
  const collection = mergeRequest ? 'merge_requests' : 'issues'
  const itemPath = `${path}/${collection}/${id}`
  const discussionIn = (scope: GitLabCodeScope | null | undefined) =>
    readGitLabDiscussion(
      client,
      `${itemPath}/discussions`,
      mergeRequest ? 'Merge request discussion' : 'Issue discussion',
      scope
    )
  /** An issue's discussion does not depend on the issue, so it is read alongside it. */
  const issueDiscussion = mergeRequest ? undefined : discussionIn(codeScope)
  // Memoized: a check that fetched the item just before the read shares its response.
  const row = object(await client.json(itemPath, { memo: true }))
  /**
   * A source limited to a ref shows the code of merge requests into that ref only: their diffs
   * and diff-line threads. Ordinary comments are kept either way.
   */
  const itemScope =
    mergeRequest && codeScope?.ref && string(row.target_branch) !== codeScope.ref ? null : codeScope
  const [discussion, changes] = await Promise.all([
    issueDiscussion ?? discussionIn(itemScope),
    mergeRequest && itemScope !== null
      ? readGitLabDiffs(client, `${itemPath}/diffs`, `${itemPath}/changes`, itemScope)
      : undefined,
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
      changes?.content ??
        (mergeRequest ? 'Changes are not shown: they fall outside this source.' : ''),
    ]
      .filter(Boolean)
      .join('\n\n'),
  }
}
