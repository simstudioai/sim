import { oldestInstant } from '@/lib/sim-search/live/activity-page'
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
import { collectNativePages, joinMessages } from '@/lib/sim-search/live/pages'
import { withoutStopwords } from '@/lib/sim-search/live/text-match'
import {
  type LiveContributionRole,
  liveContributor,
  type NativeActivityEvent,
  type NativeActivityInput,
  type NativeActivityPage,
  type NativeActivityStream,
  type NativeClient,
  type NativeDocument,
  type NativePage,
  type NativeSearchInput,
} from '@/lib/sim-search/live/types'

/** A commit as a document: its message is the content and its author date the timeline. */
function commitDocument(
  row: Record<string, unknown>,
  container = string(object(row.repository).full_name)
): NativeDocument {
  const commit = object(row.commit)
  const message = string(commit.message)
  const authored = Date.parse(string(object(commit.author).date))
  return {
    id: string(row.sha),
    container,
    kind: 'commits',
    title: `${container} · ${message.split('\n')[0] || string(row.sha).slice(0, 7)}`,
    url: string(row.html_url),
    content: message,
    ...(Number.isFinite(authored) ? { modifiedAt: new Date(authored).toISOString() } : {}),
    author: string(object(row.author).login) || string(object(commit.author).name),
    /**
     * GitHub links a commit to an account by its git author email, which whoever committed wrote,
     * so the author is named, never identified as an account (as GitLab commits are).
     */
    contributors: liveContributor('author', {
      name: string(object(row.author).login) || string(object(commit.author).name),
    }),
  }
}

/** A GitHub account, named by its login: GitHub shares no verified email in search results. */
function githubPerson(role: LiveContributionRole, value: unknown) {
  const login = string(object(value).login)
  return liveContributor(role, { name: login, providerUserId: login })
}

function githubDocument(row: Record<string, unknown>, kind: string): NativeDocument {
  if (kind === 'commits') return commitDocument(row)
  const repository = object(row.repository)
  const repositoryUrl = string(row.repository_url)
  const container =
    string(repository.full_name) ||
    repositoryUrl.replace('https://api.github.com/repos/', '') ||
    string(row.full_name)
  return {
    id:
      kind === 'code'
        ? string(row.path)
        : kind === 'repositories'
          ? string(row.full_name)
          : string(row.number),
    container,
    kind,
    title:
      kind === 'code'
        ? `${container} · ${string(row.path)}`
        : `${container} · ${string(row.title) || string(row.name) || string(row.full_name)}`,
    url: string(row.html_url),
    content:
      array(row.text_matches)
        .map((match) => {
          const fragment = string(match.fragment)
          return fragment
            ? `${match.object_type === 'IssueComment' ? 'Matched comment' : 'Matched text'}: ${fragment}`
            : ''
        })
        .filter(Boolean)
        .join('\n') ||
      string(row.body) ||
      string(row.description) ||
      string(row.path),
    modifiedAt: string(row.updated_at),
    author: string(object(row.user).login) || string(object(row.owner).login),
    contributors: [
      ...githubPerson('author', row.user),
      ...array(row.assignees).flatMap((person) => githubPerson('assignee', person)),
    ],
  }
}

/**
 * Code search rejects a `q` over 1,000 UTF-8 bytes with qualifiers counted, although the
 * documentation cites only 256 characters of text. Batches keep a small margin under it.
 */
const GITHUB_CODE_QUERY_BYTES = 980
/**
 * Issue and repository search limit only free text to 256 characters and accept roughly 4,000
 * bytes of repository qualifiers; batches leave room for type and date qualifiers appended later.
 */
const GITHUB_ISSUE_QUERY_BYTES = 3800
/** Batches per kind; each code batch spends one of GitHub's ten code searches per minute. */
const GITHUB_MAX_REPOSITORY_BATCHES = 4

/** Changed files listed when reading a commit, GitHub's default page size. */
const GITHUB_COMMIT_FILES = 30

const GITHUB_KINDS = ['issues', 'code', 'repositories', 'commits'] as const
type GitHubKind = (typeof GITHUB_KINDS)[number]
const isGitHubKind = (kind: string | undefined): kind is GitHubKind =>
  GITHUB_KINDS.some((supported) => supported === kind)
/**
 * The date each kind filters and sorts by: issues by last update, commits by author date. Code
 * and repository search take no date qualifier.
 */
const GITHUB_DATE_FIELD: Partial<Record<GitHubKind, 'updated' | 'author-date'>> = {
  issues: 'updated',
  commits: 'author-date',
}
/** The qualifier limiting each kind to a person; code and repositories have none. */
const GITHUB_PERSON_QUALIFIER: Partial<Record<GitHubKind, 'involves' | 'author'>> = {
  issues: 'involves',
  commits: 'author',
}

/**
 * The login a person filter names: the connected account's own, or the one GitHub user whose
 * public profile lists the email. Both lookups are memoized across the search's batches.
 */
async function githubPersonLogin(client: NativeClient, involving: string): Promise<string> {
  if (involving === 'me') {
    const login = string(object(await client.json('/user', { memo: true })).login)
    if (!GITHUB_LOGIN.test(login))
      throw new NativeSearchError('unavailable', 'GitHub did not return your account login.')
    return login
  }
  const data = object(
    await client.json('/search/users', {
      query: { q: `${involving} in:email`, per_page: '2' },
      memo: true,
    })
  )
  const logins = array(data.items).map((row) => string(row.login))
  const [login] = logins
  if (logins.length !== 1 || !login || !GITHUB_LOGIN.test(login))
    throw new NativeSearchError(
      'unavailable',
      'No single GitHub user lists this email publicly. Search with an involves:LOGIN native query instead.'
    )
  return login
}

const GITHUB_LOGIN = /^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/

/**
 * GitHub's issue search refuses a query that names neither issues nor pull requests, so a query
 * without an `is:`/`type:` qualifier runs once for each.
 */
function issueTypeQueries(query: string): string[] {
  return /(?:^|\s)(?:is|type):(?:issue|pr|pull-request)(?:\s|$)/i.test(query)
    ? [query]
    : ['issue', 'pull-request'].map((type) => `${query} is:${type}`)
}

/** The most owners in one activity scope, so the qualifiers stay well inside GitHub's query limit. */
const GITHUB_ACTIVITY_SCOPE_BYTES = 2000

/**
 * The accounts that own the member's repositories as `user:`/`org:` qualifiers: the member,
 * their organizations, and the owners of repositories they collaborate on. GitHub refuses some
 * connections' unscoped searches, and owners cover the member's work without a repository cap.
 * `partial` is set when a listing reached its page size or the scope reached its byte bound.
 */
async function githubOwnerScope(
  client: NativeClient,
  login: string
): Promise<{ scope: string; partial: boolean }> {
  const [organizations, collaborations] = await Promise.all([
    client.json('/user/orgs', { query: { per_page: '100' }, memo: true }).then(array),
    client
      .json('/user/repos', {
        query: { affiliation: 'collaborator', per_page: '100', sort: 'pushed' },
        memo: true,
      })
      .then(array),
  ])
  const owners = new Map<string, 'user' | 'org'>([[login.toLowerCase(), 'user']])
  const add = (name: string, kind: 'user' | 'org') => {
    if (GITHUB_LOGIN.test(name) && !owners.has(name.toLowerCase()))
      owners.set(name.toLowerCase(), kind)
  }
  for (const row of organizations) add(string(row.login), 'org')
  for (const row of collaborations) {
    const owner = object(row.owner)
    add(string(owner.login), string(owner.type) === 'Organization' ? 'org' : 'user')
  }
  const qualifiers: string[] = []
  let bytes = 0
  for (const [name, kind] of owners) {
    const qualifier = `${kind}:${name}`
    if (bytes + qualifier.length + 1 > GITHUB_ACTIVITY_SCOPE_BYTES) break
    qualifiers.push(qualifier)
    bytes += qualifier.length + 1
  }
  return {
    scope: qualifiers.join(' '),
    partial:
      qualifiers.length < owners.size ||
      organizations.length === 100 ||
      collaborations.length === 100,
  }
}

/** Whether a query already names a qualifier; GitHub ORs a repeated one rather than ANDing it. */
const hasGitHubQualifier = (query: string, name: string) =>
  githubTokens(query).some((token) => token.toLowerCase().startsWith(`${name}:`))

/** Whether a query uses GitHub's boolean operators: upper-case AND/OR/NOT outside quoted phrases. */
const hasGitHubBoolean = (query: string) =>
  githubTokens(query).some((token) => /^(?:AND|OR|NOT)$/.test(token))

/**
 * Why a search without a kind leaves out code: code search has no file dates and, as legacy REST
 * code search, no boolean operators, so it would silently match nothing for such a query.
 */
function codeExclusion(input: NativeSearchInput): string | undefined {
  if (input.involving) return 'Code has no author and is excluded from person-filtered searches.'
  if (hasDateBounds(input.filters))
    return 'Code has no dates and is excluded from date-filtered searches.'
  if (hasGitHubBoolean(input.native?.query ?? input.query))
    return 'Code search has no AND/OR/NOT operators and is excluded from boolean searches; search code alternatives with kind code.'
  return undefined
}

/** The kinds a search runs: its explicit kind, or issues plus code unless code is excluded. */
function githubKinds(input: NativeSearchInput, exclusion = codeExclusion(input)): GitHubKind[] {
  const kind = input.native?.kind
  if (isGitHubKind(kind)) {
    if (input.involving && !GITHUB_PERSON_QUALIFIER[kind])
      throw new NativeSearchError(
        'unavailable',
        `GitHub ${kind} search cannot filter by person; use kind issues or commits.`
      )
    return [kind]
  }
  if (kind)
    throw new NativeSearchError(
      'unavailable',
      `GitHub search supports these kinds: ${GITHUB_KINDS.join(', ')}.`
    )
  return exclusion ? ['issues'] : ['issues', 'code']
}

/**
 * Splits repositories into qualifier batches that keep each query within `maxBytes`. A
 * repository whose qualifier cannot fit beside the query at all is left out.
 */
function repositoryBatches(query: string, names: readonly string[], maxBytes: number): string[][] {
  const base = Buffer.byteLength(query)
  const batches: string[][] = []
  let batch: string[] = []
  let bytes = base
  for (const name of names) {
    const term = Buffer.byteLength(` repo:${name}`)
    if (base + term > maxBytes) continue
    if (bytes + term > maxBytes) {
      if (batches.push(batch) === GITHUB_MAX_REPOSITORY_BATCHES) return batches
      batch = []
      bytes = base
    }
    batch.push(name)
    bytes += term
  }
  if (batch.length) batches.push(batch)
  return batches
}

/** `key:value` or `key:"quoted value"`, excluding URLs such as `https://…`. */
const GITHUB_QUALIFIER = /^-?[a-z][\w-]*:(?!\/\/)\S/i

/** Search terms, quoted phrases, and `key:"quoted value"` qualifiers as GitHub tokenizes them. */
const githubTokens = (query: string) => query.match(/-?[\w-]+:"[^"]*"|-?"[^"]*"|\S+/g) ?? []

/**
 * Groups free text so appended qualifiers apply to all of it. GitHub treats a qualifier inside
 * parentheses as search text, so qualifiers stay outside the group. A query that already uses
 * parentheses or boolean operators is structured by its author and is left as written.
 */
function groupGitHubText(query: string): string {
  if (!query || /[()]/.test(query) || hasGitHubBoolean(query)) return query
  const tokens = githubTokens(query)
  const qualifiers = tokens.filter((token) => GITHUB_QUALIFIER.test(token))
  const text = tokens.filter((token) => !GITHUB_QUALIFIER.test(token)).join(' ')
  return [text ? `(${text})` : '', ...qualifiers].filter(Boolean).join(' ')
}

const GITHUB_TEXT_CHARACTERS = 256

/** Whether a query's search text exceeds GitHub's 256-character limit; qualifiers do not count toward it. */
export const exceedsGitHubTextLimit = (query: string) =>
  githubTokens(query)
    .filter((token) => !GITHUB_QUALIFIER.test(token))
    .join(' ').length > GITHUB_TEXT_CHARACTERS

/**
 * Kinds whose text is prose. GitHub finds only items holding every word, stopwords included, so
 * their searches drop stopwords; code keeps them, since `if` or `for` can be what is searched for.
 */
const GITHUB_PROSE_KINDS: ReadonlySet<GitHubKind> = new Set<GitHubKind>(['issues', 'commits'])

export async function searchGitHub(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  const query = input.native?.query ?? input.query
  if (!/(?:^|\s)(?:repo|org|user):[^\s]+/i.test(query)) {
    const repositories = array(
      await client.json('/user/repos', {
        query: {
          affiliation: 'owner,collaborator,organization_member',
          per_page: '100',
          sort: 'pushed',
        },
        memo: true,
      })
    )
    const names = repositories
      .map((row) => string(row.full_name))
      .filter((name) => /^[\w.-]+\/[\w.-]+$/.test(name))
    if (!names.length)
      return {
        documents: [],
        message: 'No repositories are accessible through this GitHub connection.',
      }
    const exclusion = input.native?.kind ? undefined : codeExclusion(input)
    const kinds = githubKinds(input, exclusion)
    const planned = kinds.map((kind) => ({
      kind,
      repositories: repositoryBatches(
        query,
        names,
        kind === 'code' ? GITHUB_CODE_QUERY_BYTES : GITHUB_ISSUE_QUERY_BYTES
      ),
    }))
    const batches = planned.filter(({ repositories }) => repositories.length)
    const skipped = planned.filter(({ repositories }) => !repositories.length)
    if (!batches.length)
      throw new NativeSearchError(
        'unavailable',
        'This query is too long to scope to your GitHub repositories. Shorten it or add a repo: qualifier.'
      )
    const searched = Math.min(
      ...batches.map(({ repositories }) =>
        repositories.reduce((count, batch) => count + batch.length, 0)
      )
    )
    /** Batches merge within their kind first, so a kind with more batches cannot crowd out another. */
    const result = await collectNativePages(
      batches.map(({ kind, repositories }) =>
        collectNativePages(
          repositories.map((batch) =>
            searchGitHub(client, {
              ...input,
              native: {
                provider: 'github',
                ...input.native,
                kind,
                query: [query, ...batch.map((name) => `repo:${name}`)].filter(Boolean).join(' '),
              },
            })
          ),
          ''
        )
      ),
      'Searched repositories you own, collaborate on, or access through organization membership. Use a repo: qualifier to narrow results.'
    )
    const capped = repositories.length === 100 || searched < names.length
    return {
      ...result,
      partial: result.partial || capped || skipped.length > 0,
      message: joinMessages([
        result.message,
        ...skipped.map(
          ({ kind }) =>
            `GitHub ${kind} search was skipped because the query is too long to scope to repositories.`
        ),
        exclusion,
        capped
          ? `Only the ${searched} most recently pushed repositories were searched; target a repository for broader coverage.`
          : undefined,
      ]),
    }
  }
  if (!input.native?.kind) {
    const exclusion = codeExclusion(input)
    const kinds = githubKinds(input, exclusion)
    return collectNativePages(
      kinds.map((kind) =>
        searchGitHub(client, {
          ...input,
          native: { provider: 'github', ...input.native, query, kind },
        })
      ),
      exclusion
        ? `Searched GitHub issues and pull requests. ${exclusion}`
        : 'Searched GitHub issues, pull requests, and code.'
    )
  }
  const typed = input.native.kind === 'issues' ? issueTypeQueries(query) : [query]
  if (typed.length > 1)
    return collectNativePages(
      typed.map((typedQuery) =>
        searchGitHub(client, {
          ...input,
          native: { ...input.native!, query: typedQuery },
        })
      ),
      'Searched issues and pull requests separately.'
    )
  const [kind] = githubKinds(input)
  if (kind === 'code' && hasDateBounds(input.filters))
    throw new NativeSearchError(
      'unavailable',
      'GitHub code search does not provide file modification dates. Date-filtered coverage includes issues and pull requests, not code.'
    )
  const dates = nativeDateBounds(input)
  const text = GITHUB_PROSE_KINDS.has(kind)
    ? withoutStopwords(nativeText(input))
    : nativeText(input)
  /**
   * GitHub ORs repeated qualifiers, so both bounds share one range qualifier, and a query that
   * already bounds the same date keeps its own range; results are still checked against the filters.
   */
  const dateField = GITHUB_DATE_FIELD[kind]
  const nativeDateRange = dateField !== undefined && hasGitHubQualifier(text, dateField)
  const dateRange =
    !dateField || nativeDateRange
      ? ''
      : dates.start && dates.end
        ? `${dateField}:${dates.start}..${dates.end}`
        : dates.start
          ? `${dateField}:>=${dates.start}`
          : dates.end
            ? `${dateField}:<=${dates.end}`
            : ''
  const personQualifier = GITHUB_PERSON_QUALIFIER[kind]
  if (input.involving && personQualifier && hasGitHubQualifier(text, personQualifier))
    throw new NativeSearchError(
      'unavailable',
      `GitHub ORs repeated ${personQualifier}: qualifiers; remove it from the query or drop involving.`
    )
  const person =
    input.involving && personQualifier
      ? `${personQualifier}:${await githubPersonLogin(client, input.involving)}`
      : ''
  const qualifiers = [person, dateRange].filter(Boolean)
  const scopedQuery = qualifiers.length
    ? [groupGitHubText(text), ...qualifiers].filter(Boolean).join(' ')
    : text
  if (exceedsGitHubTextLimit(text))
    throw new NativeSearchError(
      'unavailable',
      'GitHub search text is limited to 256 characters. Shorten the query.'
    )
  const page = input.native?.cursor ?? '1'
  if (!/^\d{1,3}$/.test(page) || Number(page) < 1)
    throw new NativeSearchError('unavailable', 'Invalid GitHub page.')
  let response: unknown
  try {
    response = await client.json(`/search/${kind}`, {
      query: {
        q: scopedQuery,
        per_page: String(input.limit),
        page,
        ...(dateField && dateSortDirection(input.filters)
          ? { sort: dateField, order: dateSortDirection(input.filters) }
          : {}),
      },
    })
  } catch (error) {
    if (error instanceof NativeSearchError)
      throw new NativeSearchError(
        error.status,
        `GitHub ${kind} search: ${error.message}`,
        error.retryAfterSeconds
      )
    throw error
  }
  const data = object(response)
  const total = Number(data.total_count)
  const nextCursor =
    Number(page) * input.limit < Math.min(total, 1000) ? String(Number(page) + 1) : undefined
  return {
    documents: array(data.items).map((row) => githubDocument(row, kind)),
    nextCursor,
    hasMore: total > 1000,
    partial: data.incomplete_results === true,
    message:
      kind === 'code'
        ? 'GitHub REST code search covers the default branch and files below 384 KB; code queries have a separate rate limit. Read results for file contents.'
        : 'GitHub native search supports qualifiers and returns at most 1,000 results per query. Narrow large searches.',
  }
}

/** GitHub search dates: whole seconds, inclusive at both ends. */
function githubRange(field: string, start: string, end: string): string {
  const second = (instant: number) => new Date(instant).toISOString().replace(/\.\d{3}Z$/, 'Z')
  /** GitHub dates are whole seconds, so the seconds inside [start, end] are exactly the range. */
  return `${field}:${second(Math.ceil(Date.parse(start) / 1000) * 1000)}..${second(Math.floor(Date.parse(end) / 1000) * 1000)}`
}

/**
 * One GitHub activity listing, newest first by `field` up to the bound: the search names the
 * moment each item sorts by, which is the moment its action is reported at.
 */
async function githubActivityStream(
  client: NativeClient,
  input: NativeActivityInput,
  kind: 'issues' | 'commits',
  query: string,
  field: 'created' | 'updated' | 'author-date',
  action: NativeActivityEvent['action'],
  /** Rows another listing reports; they still count toward how far this one scanned. */
  reportedElsewhere?: (row: Record<string, unknown>) => boolean
): Promise<NativeActivityStream & { incomplete: boolean }> {
  const data = object(
    await client.json(`/search/${kind}`, {
      query: {
        q: `${query} ${githubRange(field, input.start, input.end)}`,
        sort: field,
        order: 'desc',
        /** GitHub's largest page, so many items at one second never fill it on every read. */
        per_page: '100',
      },
      signal: input.signal,
    })
  )
  const rows = array(data.items)
  const sortedAt = (row: Record<string, unknown>) =>
    kind === 'commits'
      ? string(object(object(row.commit).author).date)
      : string(field === 'created' ? row.created_at : row.updated_at)
  return {
    events: rows.flatMap((row): NativeActivityEvent[] => {
      const at = Date.parse(sortedAt(row))
      if (!Number.isFinite(at) || reportedElsewhere?.(row)) return []
      return [
        {
          document: githubDocument(row, kind),
          at: new Date(at).toISOString(),
          action,
          collaborators: [],
        },
      ]
    }),
    more: Number(data.total_count) > rows.length,
    scannedTo: oldestInstant(rows.map(sortedAt)),
    /** GitHub timed out part of the search, so items may be missing. */
    incomplete: data.incomplete_results === true,
  }
}

/**
 * The member's GitHub activity: issues and pull requests they opened (at their creation),
 * commits they authored (at their author date), and the issues and pull requests they are
 * involved in, as author, assignee, commenter or reviewer (at their last update, which may be
 * someone else's).
 */
export async function githubActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const login = await githubPersonLogin(client, 'me')
  const { scope, partial: scopeCapped } = await githubOwnerScope(client, login)
  const start = Date.parse(input.start)
  const windowEnd = Date.parse(input.windowEnd)
  /**
   * `involves:` includes the author, so an item the member opened in the window is left to the
   * created listing, which reports it with the stronger action, and appears once.
   */
  const openedInWindow = (row: Record<string, unknown>) => {
    const created = Date.parse(string(row.created_at))
    return (
      string(object(row.user).login).toLowerCase() === login.toLowerCase() &&
      created >= start &&
      created < windowEnd
    )
  }
  /** Issues and pull requests are separate streams, as GitHub's issue search requires. */
  const issueStreams = (
    person: string,
    field: 'created' | 'updated',
    action: 'created' | 'involved'
  ) =>
    issueTypeQueries(`${person}:${login} ${scope}`).map((query) =>
      githubActivityStream(
        client,
        input,
        'issues',
        query,
        field,
        action,
        action === 'involved' ? openedInWindow : undefined
      )
    )
  const streams = await Promise.all([
    ...issueStreams('author', 'created', 'created'),
    githubActivityStream(
      client,
      input,
      'commits',
      `author:${login} ${scope}`,
      'author-date',
      'committed'
    ),
    ...issueStreams('involves', 'updated', 'involved'),
  ])
  return {
    streams: streams.map(({ incomplete: _, ...stream }) => stream),
    ...(streams.some(({ incomplete }) => incomplete) || scopeCapped
      ? {
          partial: true,
          message: joinMessages([
            streams.some(({ incomplete }) => incomplete)
              ? 'GitHub could not complete part of this search in time.'
              : undefined,
            scopeCapped
              ? 'Only some of the organizations and repository owners you work with were searched.'
              : undefined,
          ]),
        }
      : {}),
  }
}

export async function readGitHub(
  client: NativeClient,
  id: string,
  repository?: string,
  kind?: string
): Promise<NativeDocument> {
  if (
    !repository ||
    !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
    repository.split('/').some((part) => part === '..' || part === '.')
  )
    throw new NativeSearchError('unavailable', 'Invalid GitHub repository reference.')
  const path = `/repos/${repository}`
  if (kind === 'code') {
    if (id.split('/').some((part) => part === '..' || part === '.'))
      throw new NativeSearchError('unavailable', 'Invalid file path.')
    const row = object(
      await client.json(`${path}/contents/${id.split('/').map(segment).join('/')}`)
    )
    if (row.encoding !== 'base64')
      throw new NativeSearchError(
        'unavailable',
        'This file is too large or cannot be read through the contents API.'
      )
    return {
      id,
      container: repository,
      kind,
      title: string(row.name),
      url: string(row.html_url),
      content: Buffer.from(string(row.content), 'base64').toString('utf8'),
    }
  }
  if (kind === 'repositories') {
    const row = object(await client.json(path))
    return githubDocument(row, 'repositories')
  }
  if (kind === 'commits') {
    if (!isCommitSha(id))
      throw new NativeSearchError('unavailable', 'Invalid GitHub commit reference.')
    /** Each changed file carries its patch, so the page bounds the response size. */
    const row = object(
      await client.json(`${path}/commits/${id}`, {
        query: { per_page: String(GITHUB_COMMIT_FILES) },
      })
    )
    const files = array(row.files).map(
      (file) =>
        `${string(file.status)} ${string(file.filename)} (+${string(file.additions)} -${string(file.deletions)})`
    )
    const document = commitDocument(row, repository)
    return {
      ...document,
      content: [
        document.content,
        files.length ? `Files changed:\n${files.join('\n')}` : '',
        files.length === GITHUB_COMMIT_FILES
          ? `At most ${GITHUB_COMMIT_FILES} changed files are listed.`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  if (!/^\d+$/.test(id))
    throw new NativeSearchError('unavailable', 'Invalid GitHub issue reference.')
  const row = object(await client.json(`${path}/issues/${id}`))
  const document = githubDocument(row, 'issues')
  const isPullRequest = Boolean(string(object(row.pull_request).url))
  const discussions = await Promise.all([
    readGitHubDiscussion(
      client,
      `${path}/issues/${id}/comments`,
      'Issue and PR conversation',
      'comment'
    ),
    ...(isPullRequest
      ? [
          readGitHubDiscussion(
            client,
            `${path}/pulls/${id}/reviews`,
            'PR review history (individual review events)',
            'review'
          ),
          readGitHubDiscussion(
            client,
            `${path}/pulls/${id}/comments`,
            'PR inline review comments',
            'inline'
          ),
        ]
      : []),
  ])
  return {
    ...document,
    content: [
      ...discussions.map(({ warning }) => warning),
      `${isPullRequest ? 'Pull request' : 'Issue'} #${id}: ${string(row.title)}`,
      string(row.state) ? `State: ${string(row.state)}` : '',
      document.content,
      ...discussions.map(({ content }) => content),
    ]
      .filter(Boolean)
      .join('\n\n'),
  }
}

/** Small pages keep even long Markdown comments below the provider response byte ceiling. */
const GITHUB_DISCUSSION_PAGE_SIZE = 50

function githubDiscussionEntry(
  row: Record<string, unknown>,
  kind: 'comment' | 'review' | 'inline'
): string {
  if (kind === 'review' && string(row.state) === 'PENDING') return ''
  const location =
    kind === 'inline'
      ? [
          string(row.path),
          row.line != null
            ? `line ${string(row.line)}`
            : row.original_line != null
              ? `original line ${string(row.original_line)} (outdated)`
              : '',
          string(row.side),
        ]
          .filter(Boolean)
          .join(' · ')
      : ''
  return [
    [
      `${kind === 'review' ? 'Review' : kind === 'inline' ? 'Inline comment' : 'Comment'} ${string(row.id)}`,
      string(object(row.user).login) || 'Unknown author',
      kind === 'review' ? string(row.state) : '',
      string(row.submitted_at) || string(row.created_at),
    ]
      .filter(Boolean)
      .join(' · '),
    string(row.updated_at) && row.updated_at !== row.created_at
      ? `Updated: ${string(row.updated_at)}`
      : '',
    string(row.html_url),
    location,
    kind === 'inline' && row.pull_request_review_id != null
      ? `Review: ${string(row.pull_request_review_id)}`
      : '',
    kind === 'inline' && row.in_reply_to_id != null
      ? `Reply to: ${string(row.in_reply_to_id)}`
      : '',
    string(row.body),
    kind === 'inline' && string(row.diff_hunk) ? `Diff context:\n${string(row.diff_hunk)}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

function readGitHubDiscussion(
  client: NativeClient,
  path: string,
  label: string,
  kind: 'comment' | 'review' | 'inline'
) {
  const seen = new Set<string>()
  return readDiscussionSection(label, async (cursor) => {
    const page = cursor ?? '1'
    const response = await client.json(path, {
      query: {
        per_page: String(GITHUB_DISCUSSION_PAGE_SIZE),
        page,
        ...(kind === 'inline' ? { sort: 'created', direction: 'asc' } : {}),
      },
    })
    if (!Array.isArray(response))
      throw new NativeSearchError('unavailable', 'returned an invalid discussion response')
    const rows = array(response)
    const entries = rows.flatMap((row) => {
      const id = string(row.id)
      if (id && seen.has(id)) return []
      if (id) seen.add(id)
      return [githubDiscussionEntry(row, kind)]
    })
    return {
      entries,
      ...(rows.length >= GITHUB_DISCUSSION_PAGE_SIZE
        ? { nextCursor: String(Number(page) + 1) }
        : {}),
    }
  })
}
