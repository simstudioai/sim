import { oldestInstant } from '@/lib/knowledge/live/activity-page'
import { dateSortDirection, nativeText } from '@/lib/knowledge/live/dates'
import { readDiscussionSection } from '@/lib/knowledge/live/discussion'
import { array, NativeSearchError, object, string } from '@/lib/knowledge/live/http'
import {
  liveContributor,
  type NativeActivityEvent,
  type NativeActivityInput,
  type NativeActivityPage,
  type NativeActivityStream,
  type NativeClient,
  type NativeDocument,
  type NativePage,
  type NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const COMMENT_PAGE_SIZE = 50
/** Issues one activity listing reads per call. */
const LINEAR_ACTIVITY_PAGE_SIZE = 100
/** An issue's fields; an expert search also asks for the creator's and assignee's emails. */
function issueFields(contributors = false) {
  const person = contributors ? '{ name email }' : '{ name }'
  return `
  id identifier title description url createdAt updatedAt archivedAt
  creator ${person} assignee ${person} state { name }
  team { id name } project { id name }
`
}

/** Linear returns GraphQL failures with HTTP 200, including quota and revoked access. */
async function linearQuery(
  client: NativeClient,
  query: string,
  variables: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = object(await client.json('/graphql', { body: { query, variables } }))
  const errors = array(result.errors)
  if (errors.length) {
    const codes = errors.map((error) => string(object(error.extensions).code).toUpperCase())
    if (codes.some((code) => ['RATELIMITED', 'RATE_LIMITED', 'RATE_LIMIT_EXCEEDED'].includes(code)))
      throw new NativeSearchError(
        'rate_limited',
        'Linear search rate limit reached. Try again later.'
      )
    if (
      codes.some((code) => ['AUTHENTICATION_ERROR', 'UNAUTHENTICATED', 'FORBIDDEN'].includes(code))
    )
      throw new NativeSearchError('reconnect', 'Linear denied access. Reconnect your account.')
    throw new NativeSearchError(
      'unavailable',
      'Linear could not complete this query. Check your query and access.'
    )
  }
  if (!result.data)
    throw new NativeSearchError('unavailable', 'Linear returned an unsupported response format.')
  return object(result.data)
}

function linearUrl(value: unknown): string {
  try {
    const url = new URL(string(value))
    return url.protocol === 'https:' &&
      url.hostname === 'linear.app' &&
      !url.port &&
      !url.username &&
      !url.password
      ? url.toString()
      : ''
  } catch {
    return ''
  }
}

function issueDocument(issue: Record<string, unknown>): NativeDocument | undefined {
  const id = string(issue.id)
  const url = linearUrl(issue.url)
  if (!UUID.test(id) || !url) return undefined
  const project = object(issue.project)
  const team = object(issue.team)
  const metadata = [
    string(object(issue.state).name) && `Status: ${string(object(issue.state).name)}`,
    string(object(issue.assignee).name) && `Assignee: ${string(object(issue.assignee).name)}`,
    string(project.name) && `Project: ${string(project.name)}`,
    issue.archivedAt ? 'Archived issue' : '',
  ].filter(Boolean)
  return {
    id,
    kind: 'issue',
    title: [string(issue.identifier), string(issue.title)].filter(Boolean).join(' — '),
    url,
    content: [string(issue.description), metadata.join('\n')].filter(Boolean).join('\n\n'),
    container: string(team.id) || undefined,
    containerName: string(team.name) || undefined,
    modifiedAt: string(issue.updatedAt) || undefined,
    author: string(object(issue.creator).name) || undefined,
    contributors: [
      ...liveContributor('author', {
        name: string(object(issue.creator).name),
        email: string(object(issue.creator).email),
      }),
      ...liveContributor('assignee', {
        name: string(object(issue.assignee).name),
        email: string(object(issue.assignee).email),
      }),
    ],
  }
}

export async function searchLinear(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  if (input.native?.project && !UUID.test(input.native.project))
    throw new NativeSearchError('unavailable', 'Linear project scope requires a project UUID.')
  const term = nativeText(input)
  const bounds = nativeDateBounds(input)
  const direction = dateSortDirection(input.filters)
  const backwards = direction === 'asc'
  const person = input.involving
    ? input.involving === 'me'
      ? { isMe: { eq: true } }
      : { email: { eqIgnoreCase: input.involving } }
    : undefined
  const filter: Record<string, unknown> = {
    ...(input.native?.project ? { project: { id: { eq: input.native.project } } } : {}),
    ...(person ? { or: [{ assignee: person }, { creator: person }] } : {}),
    ...(bounds.start || bounds.end
      ? {
          updatedAt: {
            ...(bounds.start ? { gte: bounds.start } : {}),
            ...(bounds.end ? { lt: bounds.end } : {}),
          },
        }
      : {}),
  }
  const pagination = backwards
    ? { last: Math.min(input.limit, 50), before: input.native?.cursor }
    : { first: Math.min(input.limit, 50), after: input.native?.cursor }
  const variables = {
    ...pagination,
    filter,
    includeArchived: true,
    ...(direction || !term ? { orderBy: 'updatedAt' } : {}),
    ...(term ? { term, includeComments: true } : {}),
  }
  const field = term ? 'searchIssues' : 'issues'
  const data = await linearQuery(
    client,
    `
    query SearchLinearIssues(
      $first: Int, $after: String, $last: Int, $before: String,
      $filter: IssueFilter, $includeArchived: Boolean, $orderBy: PaginationOrderBy
      ${term ? ', $term: String!, $includeComments: Boolean' : ''}
    ) {
      ${field}(
        first: $first, after: $after, last: $last, before: $before,
        filter: $filter, includeArchived: $includeArchived, orderBy: $orderBy
        ${term ? ', term: $term, includeComments: $includeComments' : ''}
      ) {
        nodes { ${issueFields(input.contributors)} }
        pageInfo { hasNextPage endCursor hasPreviousPage startCursor }
      }
    }
  `,
    variables
  )
  const result = object(data[field])
  if (
    !Array.isArray(result.nodes) ||
    typeof object(result.pageInfo)[backwards ? 'hasPreviousPage' : 'hasNextPage'] !== 'boolean'
  )
    throw new NativeSearchError(
      'unavailable',
      'Linear search returned an unsupported result format.'
    )
  const rows = array(result.nodes)
  const ordered = backwards ? [...rows].reverse() : rows
  const documents = ordered.slice(0, input.limit).flatMap((row) => {
    const document = issueDocument(row)
    return document ? [document] : []
  })
  const pageInfo = object(result.pageInfo)
  const hasMore = backwards ? pageInfo.hasPreviousPage === true : pageInfo.hasNextPage === true
  const cursor = string(backwards ? pageInfo.startCursor : pageInfo.endCursor)
  const clipped = rows.length > input.limit
  return {
    documents,
    nextCursor: hasMore && cursor && !clipped ? cursor : undefined,
    hasMore,
    partial: documents.length < rows.length || (hasMore && !cursor),
    message: `Linear searches issue titles, descriptions, and comments, including archived issues. Read an issue to inspect its discussion. Project scope uses a project UUID; date filters use issue modification time.${
      hasMore && !cursor
        ? ' Linear omitted its continuation; narrow the query for more results.'
        : ''
    }`,
  }
}

/**
 * One Linear activity listing, newest first by `field` up to the bound: issues the member created
 * (at their creation), or issues assigned to them (at their last update, which may be someone
 * else's).
 */
async function linearActivityStream(
  client: NativeClient,
  input: NativeActivityInput,
  person: 'creator' | 'assignee',
  field: 'createdAt' | 'updatedAt',
  action: NativeActivityEvent['action']
): Promise<NativeActivityStream> {
  const data = await linearQuery(
    client,
    `
    query LinearActivity($first: Int, $filter: IssueFilter, $orderBy: PaginationOrderBy) {
      issues(first: $first, filter: $filter, orderBy: $orderBy, includeArchived: true) {
        nodes { ${issueFields()} }
        pageInfo { hasNextPage }
      }
    }
  `,
    {
      /**
       * A fixed, large page: a bulk edit can give many issues one timestamp, and a continuation
       * resumes at that instant, so a small page could hold only issues already returned.
       */
      first: LINEAR_ACTIVITY_PAGE_SIZE,
      orderBy: field,
      filter: {
        [person]: { isMe: { eq: true } },
        [field]: { gte: input.start, lte: input.end },
      },
    }
  )
  const result = object(data.issues)
  if (!Array.isArray(result.nodes) || typeof object(result.pageInfo).hasNextPage !== 'boolean')
    throw new NativeSearchError('unavailable', 'Linear returned an unsupported result format.')
  const rows = array(result.nodes)
  return {
    events: rows.flatMap((row): NativeActivityEvent[] => {
      const document = issueDocument(row)
      const at = Date.parse(string(row[field]))
      if (!document || !Number.isFinite(at)) return []
      return [{ document, at: new Date(at).toISOString(), action, collaborators: [] }]
    }),
    more: object(result.pageInfo).hasNextPage === true,
    scannedTo: oldestInstant(rows.map((row) => string(row[field]))),
  }
}

/** The member's Linear activity: issues they created and issues assigned to them. */
export async function linearActivity(
  client: NativeClient,
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const streams = await Promise.all([
    linearActivityStream(client, input, 'creator', 'createdAt', 'created'),
    linearActivityStream(client, input, 'assignee', 'updatedAt', 'involved'),
  ])
  return { streams }
}

/**
 * The issue a link's key names in the account's own workspace, or undefined when the account's
 * workspace is another one: issue keys repeat across Linear workspaces.
 */
export async function linearIssueReference(
  client: NativeClient,
  workspace: string,
  issueKey: string
): Promise<Pick<NativeDocument, 'id' | 'container' | 'kind'> | undefined> {
  const data = await linearQuery(
    client,
    `
    query LocateLinearIssue($id: String!) {
      issue(id: $id) { id url team { id } }
    }
  `,
    { id: issueKey }
  )
  const issue = object(data.issue)
  const id = string(issue.id)
  const url = linearUrl(issue.url)
  if (!UUID.test(id) || !url) return undefined
  if (new URL(url).pathname.split('/')[1]?.toLowerCase() !== workspace) return undefined
  const team = string(object(issue.team).id)
  return { id, kind: 'issue', ...(team ? { container: team } : {}) }
}

export async function readLinear(client: NativeClient, id: string): Promise<NativeDocument> {
  if (!UUID.test(id)) throw new NativeSearchError('unavailable', 'Invalid Linear issue reference.')
  const data = await linearQuery(
    client,
    `
    query ReadLinearIssue($id: String!) {
      issue(id: $id) { ${issueFields()} }
    }
  `,
    { id }
  )
  const issue = object(data.issue)
  if (string(issue.id) !== id)
    throw new NativeSearchError(
      'unavailable',
      'Linear issue identity changed or is no longer readable.'
    )
  const document = issueDocument(issue)
  if (!document)
    throw new NativeSearchError('unavailable', 'Linear returned an unsupported issue format.')
  const seen = new Set<string>()
  const discussion = await readDiscussionSection('Issue discussion', async (after) => {
    const data = await linearQuery(
      client,
      `
      query ReadLinearComments($id: String!, $first: Int!, $after: String) {
        issue(id: $id) {
          id
          comments(first: $first, after: $after, orderBy: createdAt) {
            nodes { id body url createdAt updatedAt user { name } parent { id } }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
    `,
      { id, first: COMMENT_PAGE_SIZE, after }
    )
    const issue = object(data.issue)
    if (string(issue.id) !== id)
      throw new NativeSearchError(
        'unavailable',
        'Linear issue identity changed while reading comments.'
      )
    const connection = object(issue.comments)
    const pageInfo = object(connection.pageInfo)
    if (
      !Array.isArray(connection.nodes) ||
      typeof pageInfo.hasNextPage !== 'boolean' ||
      (pageInfo.hasNextPage && !string(pageInfo.endCursor))
    )
      throw new NativeSearchError('unavailable', 'Linear returned an incomplete discussion page.')
    function* entries() {
      for (const comment of array(connection.nodes).slice(0, COMMENT_PAGE_SIZE)) {
        const commentId = string(comment.id)
        if (!commentId)
          throw new NativeSearchError('unavailable', 'Linear returned an incomplete comment.')
        if (seen.has(commentId)) continue
        seen.add(commentId)
        yield [
          [string(object(comment.user).name) || 'Unknown author', string(comment.createdAt)]
            .filter(Boolean)
            .join(' · '),
          string(object(comment.parent).id) ? `Reply to ${string(object(comment.parent).id)}` : '',
          linearUrl(comment.url),
          string(comment.body),
        ]
          .filter(Boolean)
          .join('\n')
      }
    }
    return {
      entries: entries(),
      nextCursor: pageInfo.hasNextPage ? string(pageInfo.endCursor) : undefined,
    }
  })
  return {
    ...document,
    content: [discussion.warning, document.content, discussion.content]
      .filter(Boolean)
      .join('\n\n'),
  }
}
