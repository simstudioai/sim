import { mapWithConcurrency } from '@sim/utils/concurrency'
import { LRUCache } from 'lru-cache'
import { collaboratorNames, oldestInstant } from '@/lib/knowledge/live/activity-page'
import { dateSortDirection, inSourceDateOrder, nativeText } from '@/lib/knowledge/live/dates'
import {
  array,
  NativeSearchError,
  object,
  segment,
  string,
  textContent,
} from '@/lib/knowledge/live/http'
import { interleaveByRank } from '@/lib/knowledge/live/pages'
import type { LiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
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
} from '@/lib/knowledge/live/types'
import { providerText } from '@/lib/knowledge/provider-text'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'
import { recordSearchProviderSignal } from '@/lib/knowledge/search/diagnostics'
import {
  confluenceTextClause,
  holdsHalfTheTerms,
  jiraTextClause,
} from '@/lib/knowledge/search/text-match'
import { confluenceStorageToPlainText } from '@/connectors/confluence/confluence'

/** Place trusted scope before ORDER BY while respecting quoted JQL/CQL values. */
export function scopeAtlassianQuery(query: string, scope?: string, order?: string): string {
  if (!scope && !order) return query
  let quote = ''
  for (let i = 0; i < query.length; i++) {
    const char = query[i]
    if (char === '\\') {
      i++
      continue
    }
    if (quote) {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if ((i === 0 || /\s/.test(query[i - 1]!)) && /^order\s+by\b/i.test(query.slice(i))) {
      const filter = query.slice(0, i).trim()
      return `${scope ? `${filter ? `(${filter}) AND ` : ''}${scope}` : filter} ${order ? `ORDER BY ${order}` : query.slice(i)}`.trim()
    }
  }
  const result = scope ? (query.trim() ? `(${query}) AND ${scope}` : scope) : query
  return order ? `${result} ORDER BY ${order}`.trim() : result
}

/** The connected account no longer reaches the Atlassian site a search or read needs. */
function noAccessibleSite(message: string): NativeSearchError {
  return new NativeSearchError('reconnect', message, undefined, undefined, 'no_accessible_site')
}

function issue(row: Record<string, unknown>, cloudId: string, site: string): NativeDocument {
  const fields = object(row.fields)
  const projectKey = string(object(fields.project).key)
  return {
    id: string(row.key),
    ...(projectKey ? { accessMetadata: { projectKey } } : {}),
    container: cloudId,
    title: `${string(row.key)}: ${string(fields.summary)}`,
    url: `${site}/browse/${segment(string(row.key))}`,
    content: [
      string(fields.summary),
      textContent(fields.description),
      `Status: ${string(object(fields.status).name)}`,
      ...array(object(fields.comment).comments).map((c) => textContent(c.body)),
    ]
      .filter(Boolean)
      .join('\n'),
    modifiedAt: string(fields.updated),
    author: string(object(fields.creator).displayName),
    contributors: [
      ...atlassianPerson('author', fields.creator),
      ...atlassianPerson('reporter', fields.reporter),
      ...atlassianPerson('assignee', fields.assignee),
    ],
  }
}

/** An Atlassian user object; its email is present only where the user's profile allows it. */
function atlassianPerson(role: LiveContributionRole, value: unknown) {
  const person = object(value)
  return liveContributor(role, {
    name: string(person.displayName),
    email: string(person.emailAddress),
    providerUserId: string(person.accountId),
  })
}

/** A page or blog post row without an ID: readable in kind, but Sim cannot open it. */
function isMalformedPage(row: unknown): boolean {
  const record = object(row)
  const content = Object.keys(object(record.content)).length ? object(record.content) : record
  const kind = string(content.type)
  return (kind === 'page' || kind === 'blogpost') && !string(content.id)
}

/**
 * Maps a CQL search hit to a readable document, or `undefined` for kinds the v2 page and blog
 * post reads cannot open. Native CQL can match attachments, comments, whiteboards, folders,
 * databases, and users; returning those would hand the caller a reference whose read is a 404.
 */
function page(
  row: Record<string, unknown>,
  cloudId: string,
  site: string
): NativeDocument | undefined {
  if (string(row.entityType) === 'space') {
    const space = object(row.space)
    return {
      id: string(space.key),
      kind: 'space',
      accessMetadata: { spaceKey: string(space.key) },
      container: cloudId,
      title: string(row.title) || string(space.name),
      url: `${site}/wiki${string(row.url) || `/spaces/${segment(string(space.key))}`}`,
      content: providerText(string(row.excerpt), 'html') || string(row.title),
      modifiedAt: string(row.lastModified),
    }
  }
  const content = Object.keys(object(row.content)).length ? object(row.content) : row
  const links = object(content._links)
  const version = object(content.version)
  const spaceKey = string(object(content.space).key)
  const kind = string(content.type)
  if ((kind !== 'page' && kind !== 'blogpost') || !string(content.id)) return undefined
  return {
    id: string(content.id),
    kind,
    ...(spaceKey ? { accessMetadata: { spaceKey } } : {}),
    container: cloudId,
    title: string(content.title) || string(row.title),
    url: `${site}/wiki${string(links.webui) || `/pages/${segment(string(content.id))}`}`,
    content:
      providerText(string(object(object(content.body).view).value), 'html') ||
      providerText(string(row.excerpt).replace(/@@@(?:end)?hl@@@/g, ''), 'html') ||
      string(content.title),
    modifiedAt: string(version.when) || string(row.lastModified),
    author: string(object(version.by).displayName),
    contributors: [
      ...atlassianPerson('author', object(content.history).createdBy),
      ...atlassianPerson('editor', version.by),
    ],
  }
}
/** The sites a grant can reach, requested once per client and shared with its verifier. */
async function sites(client: NativeClient) {
  return array(await client.json('/oauth/token/accessible-resources', { memo: true }))
}

/** The cloud ID of the grant's site served at `host`, as a link to one of its pages names it. */
export async function atlassianSiteId(
  client: NativeClient,
  host: string
): Promise<string | undefined> {
  const site = (await sites(client)).find((row) => {
    try {
      return new URL(string(row.url)).host === host
    } catch {
      return false
    }
  })
  return string(site?.id) || undefined
}

/**
 * One Atlassian site's page; `ranking` marks a page whose order or completeness differs from the
 * all-terms search.
 */
interface SitePage {
  documents: NativeDocument[]
  excluded: boolean
  /** A page or blog post the provider returned without an ID, a match Sim missed. */
  unreadable: boolean
  next?: string
  ranking?: 'relevance' | 'unavailable'
}

/**
 * The account ID of the one user a site finds for an email, or undefined. Jira hides most email
 * addresses, so a lone match with a hidden address is taken as that person. Account IDs span sites, so a
 * person found on any searched site applies to all of them.
 */
async function jiraAccountId(
  client: NativeClient,
  cloudId: string,
  email: string
): Promise<string | undefined> {
  const found = array(
    await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/user/search`, {
      query: { query: email, maxResults: '2' },
      memo: true,
    })
  )
  const exact = found.filter((row) => string(row.emailAddress).toLowerCase() === email)
  /** Search also matches prefixes, so a user showing a different address is never this person. */
  const users = exact.length
    ? exact
    : found.length === 1 && !string(found[0]?.emailAddress)
      ? found
      : []
  const accountId = string(users[0]?.accountId)
  return users.length === 1 && /^[\w:-]+$/.test(accountId) ? accountId : undefined
}

/**
 * The JQL or CQL clause limiting a search to a person: issues they are assigned or reported, or
 * pages they created or edited. Jira finds anyone else by email (Atlassian account IDs span
 * sites); Confluence has no email lookup, so it filters only to the connected user.
 */
async function atlassianPersonClause(
  client: NativeClient,
  provider: 'jira' | 'confluence',
  involving: string | undefined,
  sites: Record<string, unknown>[]
): Promise<string | undefined> {
  if (!involving) return undefined
  if (provider === 'confluence') {
    if (involving !== 'me')
      throw new NativeSearchError(
        'unavailable',
        'Confluence filters only to you (involving: me); for anyone else, search their name.'
      )
    return 'contributor = currentUser()'
  }
  let user = 'currentUser()'
  if (involving !== 'me') {
    const lookups = await Promise.allSettled(
      sites.map((site) => jiraAccountId(client, string(site.id), involving))
    )
    const failed = lookups.find((lookup) => lookup.status === 'rejected')
    if (failed && lookups.every((lookup) => lookup.status === 'rejected')) throw failed.reason
    const accountIds = new Set(
      lookups.flatMap((lookup) =>
        lookup.status === 'fulfilled' && lookup.value ? [lookup.value] : []
      )
    )
    const [accountId] = accountIds
    if (accountIds.size !== 1 || !accountId)
      throw new NativeSearchError('unavailable', 'No single Jira user has this email.')
    user = JSON.stringify(accountId)
  }
  return `(assignee = ${user} OR reporter = ${user})`
}

const PRODUCT_NAMES = { jira: 'Jira', confluence: 'Confluence' } as const

/** The first few allowed site hosts, so a long admin list stays readable. */
const allowedSites = (hosts: string[]) =>
  hosts.length > 3
    ? `${hosts.slice(0, 3).join(', ')} and ${hosts.length - 3} more`
    : hosts.join(', ')

/** The sites among `granted` whose host the source settings allow. */
function sitesAllowedBy<Site extends { url?: unknown }>(
  granted: Site[],
  policy: LiveSearchPolicy | undefined
) {
  return granted.filter(
    (site) =>
      !policy?.sites.length || policy.sites.includes(new URL(string(site.url)).host.toLowerCase())
  )
}

/**
 * The grant's sites the source settings allow. When none remain, the error names the fix: the
 * grant reaches no site at all, or only sites outside the ones the source allows.
 */
function policySites(
  granted: Record<string, unknown>[],
  provider: 'jira' | 'confluence',
  policy: LiveSearchPolicy | undefined
) {
  const allowed = sitesAllowedBy(granted, policy)
  if (allowed.length) return allowed
  const product = PRODUCT_NAMES[provider]
  throw noAccessibleSite(
    granted.length && policy?.sites.length
      ? `This ${product} connection reaches no site this source allows (${allowedSites(policy.sites)}). Reconnect and choose one of those sites.`
      : `This ${product} connection reaches no Atlassian site. Reconnect and choose the site that has ${product}.`
  )
}

/** The JQL or CQL clause keeping a query to the projects or spaces the source settings select. */
function policyClause(
  provider: 'jira' | 'confluence',
  policy: LiveSearchPolicy | undefined
): string | undefined {
  return policy?.mode === 'selected'
    ? `(${policy.included.map((id) => `${provider === 'jira' ? 'project' : 'space'} = ${JSON.stringify(id)}`).join(' OR ')})`
    : undefined
}

/** A site an Atlassian grant listed: what predicting a search's sites needs, never a token. */
interface ListedSite {
  id: string
  url: string
}

/**
 * The sites each connection's grant listed in the last few minutes, by connection ID, so its next
 * search can start them while the current list loads. A hint only: results come only from the
 * sites the current list selects, mapped with the current list's rows.
 */
const RECENT_SITES = new LRUCache<string, ListedSite[]>({ max: 10_000, ttl: 5 * 60_000 })

export async function searchAtlassian(
  client: NativeClient,
  provider: 'jira' | 'confluence',
  input: NativeSearchInput
): Promise<NativePage> {
  const text = nativeText(input)
  const confluenceClause =
    provider === 'confluence' && text && !input.native?.query
      ? confluenceTextClause(text, input.textMatch)
      : ''
  if (confluenceClause === undefined) return { documents: [] }
  const pick = <Site extends { id?: unknown }>(rows: Site[]) =>
    input.native?.project
      ? rows.filter((site) => string(site.id) === input.native?.project)
      : rows.slice(0, 4)
  const policyScope = policyClause(provider, input.policy)
  const field = provider === 'jira' ? 'updated' : 'lastmodified'
  const dateClauses = () => {
    const dates = nativeDateBounds(input)
    return atlassianDateClauses(field, dates.start, dates.end)
  }
  const scopeOf = (person: string | undefined, dated: string[]) =>
    [policyScope, person, ...dated].filter(Boolean).join(' AND ') || undefined
  const direction = dateSortDirection(input.filters)
  const order = direction ? `${field} ${direction.toUpperCase()}` : undefined
  const searchIssues = async (
    cloudId: string,
    single: boolean,
    scope?: string,
    early?: AbortSignal
  ) =>
    object(
      await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/search/jql`, {
        body: {
          jql: scopeAtlassianQuery(
            input.native?.query || (text ? jiraTextClause(text, input.textMatch) : ''),
            scope,
            order
          ),
          maxResults: input.limit,
          fields: [
            'summary',
            'description',
            'updated',
            'creator',
            ...(input.contributors ? ['reporter', 'assignee'] : []),
            'status',
            'project',
          ],
          ...(input.native?.cursor && single ? { nextPageToken: input.native.cursor } : {}),
        },
        ...requestSignal(early),
      })
    )
  const searchPages = async (
    cloudId: string,
    clause: string,
    scope?: string,
    cursor?: string,
    early?: AbortSignal
  ) =>
    object(
      await client.json(`/ex/confluence/${segment(cloudId)}/wiki/rest/api/search`, {
        query: {
          cql: scopeAtlassianQuery(
            input.native?.query || `type IN (page, blogpost)${clause ? ` AND ${clause}` : ''}`,
            scope,
            order
          ),
          limit: String(input.limit),
          expand: `content.version,content.space${input.contributors ? ',content.history' : ''}`,
          ...(cursor ? { cursor } : {}),
        },
        ...requestSignal(early),
      })
    )
  /** The first request a site's search sends, before any relevance search. */
  const firstSearch = (cloudId: string, single: boolean, scope?: string, early?: AbortSignal) =>
    provider === 'jira'
      ? searchIssues(cloudId, single, scope, early)
      : searchPages(
          cloudId,
          confluenceClause,
          scope,
          input.native?.cursor && single ? input.native.cursor : undefined,
          early
        )
  /** An early request also stops with this search's own signal, as today's request would. */
  function requestSignal(early: AbortSignal | undefined) {
    if (!early) return { signal: input.signal }
    return {
      signal: input.signal ? AbortSignal.any([input.signal, early]) : early,
      uncharged: true,
    }
  }
  /**
   * The first searches of the sites the connection listed recently start before the current list
   * arrives, uncharged. Those the current list still selects are charged in its order, as today's
   * requests would be, so the budget sees exactly the same spend; the rest are cancelled without
   * ever counting. None start for a person filter, whose clause needs the current sites, nor
   * unless the budget could charge them all.
   */
  const recent =
    client.charge && client.remaining && input.accountId && !input.involving
      ? RECENT_SITES.get(input.accountId)
      : undefined
  const unused = new AbortController()
  try {
    const listing = sites(client)
    let predicted: ListedSite[] = []
    let earlyScope: string | undefined
    try {
      predicted = recent ? pick(sitesAllowedBy(recent, input.policy)) : []
      earlyScope = scopeOf(undefined, dateClauses())
    } catch {
      predicted = []
    }
    const predictedSingle = predicted.length === 1
    const affordable = predicted.length <= (client.remaining?.() ?? 0)
    const started = new Map(
      (affordable ? predicted : []).map((site) => {
        const request = firstSearch(site.id, predictedSingle, earlyScope, unused.signal)
        request.catch(() => {})
        return [site.id, request] as const
      })
    )
    const granted = await listing
    if (input.accountId)
      RECENT_SITES.set(
        input.accountId,
        granted.map((site) => ({ id: string(site.id), url: string(site.url) }))
      )
    const allSites = policySites(granted, provider, input.policy)
    const selected = pick(allSites)
    if (!selected.length)
      throw noAccessibleSite(
        `No ${PRODUCT_NAMES[provider]} site this connection can search has this site ID. Set project to a cloud ID from an earlier result, or use a site this source allows.`
      )
    const single = selected.length === 1
    const dated = dateClauses()
    const person = await atlassianPersonClause(client, provider, input.involving, selected)
    const scope = scopeOf(person, dated)
    /**
     * A page cursor is sent only to a lone site, so an early request is reusable only when the
     * recent and current selections agree on that.
     */
    const early = !input.native?.cursor || predictedSingle === single ? started : undefined
    /**
     * A site's first search: its early request, charged here as today's request would be or refused
     * as it would be, else a new one.
     */
    const first = (cloudId: string) => {
      const request = early?.get(cloudId)
      early?.delete(cloudId)
      if (!request) return firstSearch(cloudId, single, scope)
      try {
        client.charge?.()
        return request
      } catch (error) {
        return Promise.reject(error)
      }
    }
    // Jira's any-term JQL matches issues sharing two common words; like minimum-should-match,
    // keep only issues holding at least half the terms.
    const relevant = input.textMatch === 'any' && text ? holdsHalfTheTerms(text) : undefined
    const pages = await Promise.all(
      selected.map(async (site): Promise<SitePage> => {
        const cloudId = string(site.id)
        const origin = string(site.url).replace(/\/$/, '')
        if (provider === 'jira') {
          const data = await first(cloudId)
          return {
            documents: array(data.issues)
              .filter((row) => {
                const fields = object(row.fields)
                return (
                  !relevant ||
                  relevant(`${string(fields.summary)}\n${textContent(fields.description)}`)
                )
              })
              .map((row) => issue(row, cloudId, origin)),
            excluded: false,
            unreadable: false,
            next: string(data.nextPageToken) || undefined,
          }
        }
        const pageOf = (data: Record<string, unknown>) => {
          const next = string(object(data._links).next)
          const rows = array(data.results)
          const documents = rows
            .map((row) => page(row, cloudId, origin))
            .filter((document) => document !== undefined)
          const malformed = rows.filter(isMalformedPage).length
          return {
            documents,
            excluded: documents.length + malformed < rows.length,
            unreadable: malformed > 0,
            next: next
              ? (new URL(next, 'https://api.atlassian.com').searchParams.get('cursor') ?? undefined)
              : undefined,
          }
        }
        const exact = pageOf(await first(cloudId))
        const relevance = confluenceTextClause(text, 'any')
        // An all-terms match larger than a page comes back by raw term matches; rank it by relevance.
        if (!relevance || input.native || order || input.textMatch === 'any' || !exact.next)
          return exact
        try {
          const ranked = pageOf(await searchPages(cloudId, relevance, scope))
          // A page the all-terms search returned but Sim could not open stays a miss after ranking.
          return {
            ...ranked,
            unreadable: ranked.unreadable || exact.unreadable,
            next: undefined,
            ranking: 'relevance',
          }
        } catch {
          // A cancelled search stops here; any other failure keeps the all-terms page.
          input.signal?.throwIfAborted()
          return { ...exact, ranking: 'unavailable' }
        }
      })
    ).catch((error: unknown) => {
      throw input.native?.query && error instanceof NativeSearchError
        ? error.refusing(scopeAtlassianQuery(input.native.query, scope, order))
        : error
    })
    const documents = interleaveByRank(pages.map((result) => result.documents))
    const excluded = pages.some((result) => result.excluded)
    const unreadable = pages.some((result) => result.unreadable)
    return {
      documents,
      // Sites interleave by rank, so only a lone site's page keeps the order it was asked for.
      ...(single && direction && inSourceDateOrder(documents, provider, direction)
        ? { dateOrdered: true as const }
        : {}),
      /** Excluded matches are kinds Sim cannot read, filtered out by design rather than missed. */
      partial:
        unreadable ||
        pages.some((result) => result.ranking === 'unavailable') ||
        (!input.native?.project && allSites.length > selected.length),
      hasMore: pages.some((result) => Boolean(result.next) || result.ranking === 'relevance'),
      nextCursor: single ? pages[0]?.next : undefined,
      message: `Searches up to four accessible Atlassian sites. For a specific site and pagination, set project to its cloud ID.${
        excluded
          ? ' Matches other than pages, blog posts, and spaces (attachments, comments, whiteboards, folders, databases) were excluded because they cannot be read.'
          : ''
      }${
        pages.some((result) => result.ranking === 'relevance')
          ? ' More pages contained every word than fit on one page, so this page is ordered by Confluence relevance search; refine the query, or page with a native CQL query.'
          : ''
      }${
        pages.some((result) => result.ranking === 'unavailable')
          ? ' Relevance ranking was unavailable, so this page keeps the order of the all-terms search.'
          : ''
      }`,
    }
  } finally {
    unused.abort()
  }
}

/** Sites one activity call reads, as for search. */
const MAX_ACTIVITY_SITES = 4

/**
 * Search's JQL and CQL date bounds: dates compare in the member's profile time zone at day
 * precision, so each bound is widened by a day; returned instants are checked exactly.
 */
function atlassianDateClauses(field: string, start?: string, end?: string): string[] {
  const day = (instant: string, offsetDays: number) =>
    new Date(Date.parse(instant) + offsetDays * 86_400_000).toISOString().slice(0, 10)
  return [
    start ? `${field} >= "${day(start, -1)}"` : '',
    end ? `${field} <= "${day(end, 1)}"` : '',
  ].filter(Boolean)
}

/** A JQL or CQL query of every clause given, newest first by `field`. */
function activityQuery(clauses: (string | undefined)[], field: string): string {
  return `${clauses.filter(Boolean).join(' AND ')} ORDER BY ${field} DESC`
}

function displayNames(people: unknown[], except?: string): string[] {
  return collaboratorNames(
    people
      .map(object)
      .filter((person) => string(person.accountId) && string(person.accountId) !== except)
      .map((person) => string(person.displayName))
  )
}

/** The base URL of a site's pages, without a trailing slash. */
function siteOrigin(site: Record<string, unknown>): string {
  return string(site.url).replace(/\/$/, '')
}

const MINUTE_MS = 60_000

/**
 * A JQL date as minutes before now, which Jira resolves without the member's time zone. Each
 * bound widens by a minute for clock drift; every returned instant is checked exactly.
 */
function jiraMinutesAgo(instant: string, widen: 1 | -1): string {
  const minutes = Math.floor((Date.now() - Date.parse(instant)) / MINUTE_MS) + widen
  return `"-${Math.max(0, minutes)}m"`
}

/**
 * Confluence reads a CQL date in the member's configured time zone, which its API does not
 * return. A wall-clock bound shifted by the widest offsets (UTC-12 to UTC+14) plus a minute holds
 * the instant in any zone; every returned instant is checked exactly.
 */
function confluenceWallClock(instant: string, offsetHours: number): string {
  const shifted = new Date(
    Date.parse(instant) + offsetHours * 3_600_000 + Math.sign(offsetHours) * MINUTE_MS
  )
  return `"${shifted.toISOString().slice(0, 16).replace('T', ' ').replaceAll('-', '/')}"`
}

/** Results per provider request of a listing read whole, the same on every page of a listing. */
const LISTING_PAGE_SIZE = 50
/** Provider pages one bounded listing reads; more is reported as partial coverage. */
const MAX_LISTING_PAGES = 2
/** Provider requests one bounded listing makes, including pages newer than its bound. */
const MAX_LISTING_REQUESTS = 6

/**
 * Reads a whole listing, up to {@link MAX_LISTING_PAGES} provider pages. Listings whose order
 * is not the person's own action time are read whole and ordered here, so paging by the action
 * never skips an item a later edit moved.
 */
async function readListing(
  readPage: (cursor?: string) => Promise<{ rows: Record<string, unknown>[]; next?: string }>,
  /**
   * Whether a page reached the bound. Pages wholly newer than it (a date filter widened for time
   * zones) are read past without counting, up to {@link MAX_LISTING_REQUESTS} requests.
   */
  reachesBound: (rows: Record<string, unknown>[]) => boolean = () => true
) {
  const rows: Record<string, unknown>[] = []
  let next: string | undefined
  let pages = 0
  for (let requests = 0; requests < MAX_LISTING_REQUESTS && pages < MAX_LISTING_PAGES; requests++) {
    const result = await readPage(next)
    rows.push(...result.rows)
    if (reachesBound(result.rows)) pages++
    next = result.next
    if (!next) break
  }
  return { rows, capped: Boolean(next) }
}

/** Newest first, with the events at or before the bound. */
function newestWithin(events: NativeActivityEvent[], input: NativeActivityInput) {
  const start = Date.parse(input.start)
  const end = Date.parse(input.end)
  return events
    .filter((event) => Date.parse(event.at) >= start && Date.parse(event.at) <= end)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
}

/** One activity listing and, when it could not be read whole, why its coverage is short. */
interface ActivityListing {
  stream: NativeActivityStream
  note?: string
}

const JIRA_FIELDS = [
  'summary',
  'description',
  'status',
  'created',
  'updated',
  'creator',
  'assignee',
]

async function jiraSearch(
  client: NativeClient,
  cloudId: string,
  input: NativeActivityInput,
  jql: string,
  extra: Record<string, unknown> = {},
  cursor?: string
) {
  return object(
    await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/search/jql`, {
      body: {
        jql,
        maxResults: input.limit,
        fields: JIRA_FIELDS,
        ...extra,
        ...(cursor ? { nextPageToken: cursor } : {}),
      },
      signal: input.signal,
    })
  )
}

/** Provider pages the created listing reads past issues created after the bound. */
const MAX_CREATED_PAGES = 4

/**
 * Issues the member created, newest first by creation, read up to the bound. JQL dates are whole
 * minutes, so the query reaches a minute past the bound; pages of issues created in that minute
 * are read past rather than counted, so a bulk create there cannot stall the listing.
 */
async function jiraCreatedStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput
): Promise<ActivityListing> {
  const cloudId = string(site.id)
  const jql = activityQuery(
    [
      policyClause('jira', input.policy),
      'creator = currentUser()',
      `created >= ${jiraMinutesAgo(input.start, 1)}`,
      `created <= ${jiraMinutesAgo(input.end, -1)}`,
    ],
    'created'
  )
  const end = Date.parse(input.end)
  const createdAt = (row: Record<string, unknown>) => string(object(row.fields).created)
  const rows: Record<string, unknown>[] = []
  let next: string | undefined
  for (let page = 0; page < MAX_CREATED_PAGES; page++) {
    const data = await jiraSearch(client, cloudId, input, jql, {}, next)
    rows.push(...array(data.issues))
    next = string(data.nextPageToken) || undefined
    if (!next || rows.some((row) => Date.parse(createdAt(row)) <= end)) break
  }
  return {
    stream: {
      events: rows.flatMap((row): NativeActivityEvent[] => {
        const fields = object(row.fields)
        const at = Date.parse(createdAt(row))
        if (!Number.isFinite(at)) return []
        return [
          {
            document: issue(row, cloudId, siteOrigin(site)),
            at: new Date(at).toISOString(),
            action: 'created',
            collaborators: displayNames(
              [fields.assignee],
              string(object(fields.creator).accountId)
            ),
          },
        ]
      }),
      more: Boolean(next),
      scannedTo: oldestInstant(rows.map(createdAt)),
    },
  }
}

/**
 * Issues assigned to the member in the window, at the moment of that assignment from each
 * issue's history. Jira orders them by last update, which a later edit moves, so the listing is
 * read whole and ordered by the assignment here.
 */
async function jiraAssignedStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput
): Promise<ActivityListing> {
  const cloudId = string(site.id)
  const me = string(
    object(
      await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/myself`, {
        memo: true,
        signal: input.signal,
      })
    ).accountId
  )
  if (!me)
    return {
      stream: { events: [], more: false },
      note: 'Jira did not return your account, so issues assigned to you were not read.',
    }
  const jql = activityQuery(
    [
      policyClause('jira', input.policy),
      /** CHANGED takes no functions such as currentUser(), so the assignee is named by account. */
      `assignee CHANGED TO ${JSON.stringify(me)} DURING (${jiraMinutesAgo(input.start, 1)}, ${jiraMinutesAgo(input.windowEnd, -1)})`,
    ],
    'updated'
  )
  const { rows, capped } = await readListing(async (cursor) => {
    /** A fixed page size, so a continuation that asks for fewer entries reads the same issues. */
    const data = await jiraSearch(
      client,
      cloudId,
      input,
      jql,
      { expand: 'changelog', maxResults: LISTING_PAGE_SIZE },
      cursor
    )
    return { rows: array(data.issues), next: string(data.nextPageToken) || undefined }
  })
  const start = Date.parse(input.start)
  /** The latest assignment in the whole window, so every page picks the same moment. */
  const windowEnd = Date.parse(input.windowEnd)
  let unmatched = false
  const events = rows.flatMap((row): NativeActivityEvent[] => {
    const assignedAt = array(object(row.changelog).histories)
      .filter((history) =>
        array(history.items).some(
          (item) => string(item.field) === 'assignee' && string(item.to) === me
        )
      )
      .map((history) => Date.parse(string(history.created)))
      .filter((time) => Number.isFinite(time) && time >= start && time < windowEnd)
      .sort((left, right) => right - left)[0]
    if (assignedAt === undefined) {
      unmatched = true
      return []
    }
    const fields = object(row.fields)
    return [
      {
        document: issue(row, cloudId, siteOrigin(site)),
        at: new Date(assignedAt).toISOString(),
        action: 'assigned',
        collaborators: displayNames([fields.creator], me),
      },
    ]
  })
  return {
    stream: { events: newestWithin(events, input), more: false },
    ...(capped || unmatched
      ? {
          note: capped
            ? 'More Jira issues were assigned in this window than one call reads. Narrow the dates.'
            : 'Some assigned Jira issues have a history too long to show when they were assigned, and were left out.',
        }
      : {}),
  }
}

async function confluenceSearch(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput,
  cql: string,
  expand: string,
  reachesBound?: (rows: Record<string, unknown>[]) => boolean
) {
  return readListing(async (cursor) => {
    const data = object(
      await client.json(`/ex/confluence/${segment(string(site.id))}/wiki/rest/api/search`, {
        query: { cql, limit: CONFLUENCE_PAGE_SIZE, expand, ...(cursor ? { cursor } : {}) },
        signal: input.signal,
      })
    )
    const next = string(object(data._links).next)
    return {
      rows: array(data.results),
      next: next
        ? (new URL(next, 'https://api.atlassian.com').searchParams.get('cursor') ?? undefined)
        : undefined,
    }
  }, reachesBound)
}

/** Version histories one activity call reads to find the member's own edit of a page. */
const MAX_VERSION_CHECKS = 10
/** Version histories read at once. */
const VERSION_CHECK_CONCURRENCY = 5
/** Results per Confluence search request. */
const CONFLUENCE_PAGE_SIZE = String(LISTING_PAGE_SIZE)

/**
 * The member's latest version of a page within the window, from its version history, or
 * undefined when they made none there.
 */
async function ownVersion(
  client: NativeClient,
  site: Record<string, unknown>,
  page: NativeDocument,
  accountId: string,
  input: NativeActivityInput
): Promise<{ own?: { at: number; number: number }; incomplete: boolean }> {
  const collection = page.kind === 'blogpost' ? 'blogposts' : 'pages'
  const data = object(
    await client.json(
      `/ex/confluence/${segment(string(site.id))}/wiki/api/v2/${collection}/${segment(page.id)}/versions`,
      { query: { sort: '-modified-date', limit: CONFLUENCE_PAGE_SIZE }, signal: input.signal }
    )
  )
  const start = Date.parse(input.start)
  const windowEnd = Date.parse(input.windowEnd)
  const versions = array(data.results).map((version) => ({
    at: Date.parse(string(version.createdAt)),
    number: Number(version.number),
    mine: string(version.authorId) === accountId,
  }))
  const own = versions
    .filter(({ at, mine }) => mine && Number.isFinite(at) && at >= start && at < windowEnd)
    .sort((left, right) => right.at - left.at)[0]
  /** Older history the window still reaches is unread, so a missing edit proves nothing. */
  const oldestRead = Math.min(...versions.map(({ at }) => at).filter(Number.isFinite))
  const incomplete = !own && Boolean(string(object(data._links).next)) && !(oldestRead < start)
  return { ...(own ? { own } : {}), incomplete }
}

/**
 * Pages and blog posts the member created or edited in the window, at their own latest edit.
 * Confluence orders contributed pages by anyone's last edit, so the listing is read whole: a page
 * whose last edit is the member's needs nothing more, and up to {@link MAX_VERSION_CHECKS} others
 * have their history read. A page the member did not edit in the window is left out.
 */
async function confluencePageStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput,
  accountId: string
): Promise<ActivityListing> {
  if (!accountId)
    return {
      stream: { events: [], more: false },
      note: 'Confluence did not return your account, so pages you created or edited were not read.',
    }
  const cloudId = string(site.id)
  const { rows, capped } = await confluenceSearch(
    client,
    site,
    input,
    activityQuery(
      [
        'type IN (page, blogpost)',
        policyClause('confluence', input.policy),
        'contributor = currentUser()',
        `lastmodified >= ${confluenceWallClock(input.start, -12)}`,
      ],
      'lastmodified'
    ),
    'content.version,content.space,content.history'
  )
  const start = Date.parse(input.start)
  /** Each page is placed at its latest edit in the whole window, so every page picks the same moment. */
  const windowEnd = Date.parse(input.windowEnd)
  /** Pages whose last edit is the member's own, in the window, need no history read. */
  const candidates = rows.flatMap((row) => {
    const document = page(row, cloudId, siteOrigin(site))
    if (!document) return []
    const content = object(row.content)
    const version = object(content.version)
    const last = Date.parse(string(version.when))
    const mine = string(object(version.by).accountId) === accountId
    const own =
      mine && last >= start && last < windowEnd
        ? { at: last, number: Number(version.number) }
        : undefined
    if (!own && mine && !(last >= windowEnd)) return []
    return [{ document, content, version, own }]
  })
  const toCheck = candidates.filter(({ own }) => !own)
  const checked = new Set(toCheck.slice(0, MAX_VERSION_CHECKS))
  const unchecked = toCheck.length > checked.size
  const owned = await mapWithConcurrency(
    candidates,
    VERSION_CHECK_CONCURRENCY,
    async (candidate) =>
      candidate.own
        ? { own: candidate.own, incomplete: false }
        : checked.has(candidate)
          ? await ownVersion(client, site, candidate.document, accountId, input)
          : { incomplete: false }
  )
  const historyCut = owned.some(({ incomplete }) => incomplete)
  const events = candidates.flatMap(
    ({ document, content, version }, index): NativeActivityEvent[] => {
      const own = owned[index]?.own
      if (!own) return []
      return [
        {
          document,
          at: new Date(own.at).toISOString(),
          action: own.number === 1 ? 'created' : 'edited',
          collaborators: displayNames(
            [object(content.history).createdBy, version.by],
            accountId || undefined
          ),
        },
      ]
    }
  )
  return {
    stream: { events: newestWithin(events, input), more: false },
    ...(capped || unchecked || historyCut
      ? {
          note: 'Confluence holds more pages or page history you contributed to than one call checks. Narrow the dates.',
        }
      : {}),
  }
}

function commentCreated(row: Record<string, unknown>): string {
  return string(object(object(row.content).history).createdDate)
}

/**
 * Comments the member wrote, newest first. A comment is not readable on its own, so its entry
 * reads the page or blog post it belongs to and links to the comment itself.
 */
async function confluenceCommentStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput
): Promise<ActivityListing> {
  const cloudId = string(site.id)
  const { rows, capped } = await confluenceSearch(
    client,
    site,
    input,
    activityQuery(
      [
        'type = comment',
        policyClause('confluence', input.policy),
        'creator = currentUser()',
        `created >= ${confluenceWallClock(input.start, -12)}`,
        `created <= ${confluenceWallClock(input.end, 14)}`,
      ],
      'created'
    ),
    'content.container,content.history,content.space',
    (page) => page.some((row) => Date.parse(commentCreated(row)) <= Date.parse(input.end))
  )
  const events = rows.flatMap((row): NativeActivityEvent[] => {
    const content = object(row.content)
    const container = object(content.container)
    const kind = string(container.type)
    const at = Date.parse(commentCreated(row))
    if ((kind !== 'page' && kind !== 'blogpost') || !string(container.id)) return []
    if (!Number.isFinite(at)) return []
    const spaceKey = string(object(content.space).key)
    return [
      {
        document: {
          id: string(container.id),
          /** Each comment is its own entry, though several read the same page. */
          dedupeKey: `comment:${string(content.id)}`,
          kind,
          ...(spaceKey ? { accessMetadata: { spaceKey } } : {}),
          container: cloudId,
          title: string(container.title) || string(row.title),
          url: `${siteOrigin(site)}/wiki${string(object(content._links).webui) || string(row.url)}`,
          content: providerText(string(row.excerpt).replace(/@@@(?:end)?hl@@@/g, ''), 'html'),
          modifiedAt: new Date(at).toISOString(),
        },
        at: new Date(at).toISOString(),
        action: 'commented',
        collaborators: [],
      },
    ]
  })
  /** The search runs newest comment first, so a capped read continues from its oldest comment. */
  return {
    stream: {
      events: newestWithin(events, input),
      more: capped,
      ...(capped
        ? {
            scannedTo: oldestInstant(rows.map(commentCreated)),
          }
        : {}),
    },
  }
}

/** HTTP statuses with which Jira refuses a query it cannot run, as opposed to a passing outage. */
const REFUSED_QUERY_STATUSES = new Set([400, 404, 422])

/**
 * Listings that fail on their own: one the provider refuses leaves the others and notes what is
 * missing, unless every listing failed, when the first failure is the account's.
 */
async function independentListings(
  listings: readonly (readonly [label: string, listing: Promise<ActivityListing>])[]
): Promise<ActivityListing[]> {
  const settled = await Promise.allSettled(listings.map(([, listing]) => listing))
  const failure = settled.find((result) => result.status === 'rejected')
  if (failure && settled.every((result) => result.status === 'rejected')) throw failure.reason
  return settled.map((result, index) => {
    if (result.status === 'fulfilled') return result.value
    /**
     * Only a refused query stands alone: a timeout or rate limit fails the account, so the
     * account-level retry reads both listings again rather than paging past the missing one.
     */
    if (
      !(result.reason instanceof NativeSearchError) ||
      !REFUSED_QUERY_STATUSES.has(result.reason.httpStatus ?? 0)
    )
      throw result.reason
    return {
      stream: { events: [], more: false },
      note: `Jira could not list the ${listings[index]?.[0]}: ${result.reason.message}`,
    }
  })
}

/**
 * The member's Jira or Confluence activity on each site the grant reaches (up to four), one
 * newest-first listing per kind and site.
 */
export async function atlassianActivity(
  client: NativeClient,
  provider: 'jira' | 'confluence',
  input: NativeActivityInput
): Promise<NativeActivityPage> {
  const allSites = policySites(await sites(client), provider, input.policy)
  const selected = allSites.slice(0, MAX_ACTIVITY_SITES)
  const listings = (
    await Promise.all(
      selected.map(async (site) => {
        if (provider === 'jira')
          return independentListings([
            ['issues you created', jiraCreatedStream(client, site, input)],
            ['issues assigned to you', jiraAssignedStream(client, site, input)],
          ])
        const current = object(
          await client.json(
            `/ex/confluence/${segment(string(site.id))}/wiki/rest/api/user/current`,
            { memo: true, signal: input.signal }
          )
        )
        return Promise.all([
          confluencePageStream(client, site, input, string(current.accountId)),
          confluenceCommentStream(client, site, input),
        ])
      })
    )
  ).flat()
  const notes = [
    ...new Set(listings.flatMap((listing) => (listing.note ? [listing.note] : []))),
    ...(allSites.length > selected.length
      ? [`Activity covers the first ${MAX_ACTIVITY_SITES} accessible Atlassian sites.`]
      : []),
  ]
  return {
    streams: listings.map((listing) => listing.stream),
    ...(notes.length ? { partial: true, message: notes.join(' ') } : {}),
  }
}

export async function readAtlassian(
  client: NativeClient,
  provider: 'jira' | 'confluence',
  id: string,
  cloudId?: string,
  kind?: string
): Promise<NativeDocument> {
  /** The read needs only the cloud ID, so it runs beside the site lookup that supplies the link. */
  const site = sites(client).then((rows) => rows.find((row) => string(row.id) === cloudId))
  const reading = new AbortController()
  const document = cloudId
    ? provider === 'jira'
      ? client
          .json(`/ex/jira/${segment(cloudId)}/rest/api/3/issue/${segment(id)}`, {
            query: { fields: 'summary,description,updated,creator,status,comment' },
            signal: reading.signal,
          })
          .then((row) => (url: string) => issue(object(row), cloudId, url))
      : readConfluence(client, cloudId, id, kind, reading.signal)
    : undefined
  document?.catch(() => {})
  site.then(
    (row) => {
      if (!row) reading.abort()
    },
    () => reading.abort()
  )
  const reached = await site
  if (!reached || !document)
    throw noAccessibleSite(
      `This ${PRODUCT_NAMES[provider]} connection no longer reaches this item's site.`
    )
  return (await document)(string(reached.url))
}

/** Page and blog post text for a search preview: one v2 read, reusing the search's site list. */
export async function previewConfluence(
  client: NativeClient,
  document: NativeDocument
): Promise<string | undefined> {
  if (document.kind !== 'page' && document.kind !== 'blogpost') return undefined
  const page = await readAtlassian(
    client,
    'confluence',
    document.id,
    document.container,
    document.kind
  )
  /** A body without text reads as its title, which says less than the search excerpt. */
  return page.content === page.title ? undefined : page.content
}

/**
 * How long a Confluence page gets to render before it is read unrendered. Confluence renders
 * macros such as Jira issue lists before it answers, which can take far longer than the page.
 */
const CONFLUENCE_VIEW_WAIT_MS = 4_000

const CONFLUENCE_UNRENDERED_NOTICE =
  'Coverage incomplete: Confluence was too slow to render this page, so it was read without macro output such as Jira issue lists, included pages and app content. Open the source for the full page.'

/**
 * Reads through the v2 API, whose page, blog post, and space endpoints need only the granular
 * read scopes a Search connection grants; v1 content reads also need read:content-details.
 * A space is read as its homepage. A page Confluence is slow to render is read from its stored
 * body instead, without macro output and with a notice saying so. The document is completed with
 * the site URL once known.
 */
async function readConfluence(
  client: NativeClient,
  cloudId: string,
  id: string,
  kind: string | undefined,
  signal: AbortSignal
): Promise<(site: string) => NativeDocument> {
  const api = `/ex/confluence/${segment(cloudId)}/wiki/api/v2`
  let title: string | undefined
  let contentId = id
  let contentKind = kind === 'blogpost' ? 'blogpost' : 'page'
  if (kind === 'space') {
    const space = object(
      array(object(await client.json(`${api}/spaces`, { query: { keys: id }, signal })).results)[0]
    )
    if (!string(space.homepageId))
      throw new NativeSearchError('unavailable', 'The Confluence space has no readable homepage.')
    title = string(space.name)
    contentId = string(space.homepageId)
    contentKind = 'page'
  }
  const content = async (
    type: string
  ): Promise<{ row: Record<string, unknown>; text: string; notice?: string }> => {
    const path = `${api}/${type}/${segment(contentId)}`
    const rendering = new AbortController()
    const wait = setTimeout(
      () => rendering.abort(new DOMException('Confluence page render timed out', 'TimeoutError')),
      CONFLUENCE_VIEW_WAIT_MS
    )
    try {
      const row = object(
        await client.json(path, {
          query: { 'body-format': 'view' },
          signal: AbortSignal.any([signal, rendering.signal]),
        })
      )
      return { row, text: providerText(string(object(object(row.body).view).value), 'html') }
    } catch (error) {
      if (!rendering.signal.aborted || signal.aborted) throw error
    } finally {
      clearTimeout(wait)
    }
    recordSearchProviderSignal('confluence.view_unrendered')
    // The conversion drops include and app macros, which can show each reader different content.
    const row = object(await client.json(path, { query: { 'body-format': 'storage' }, signal }))
    return {
      row,
      text: confluenceStorageToPlainText(string(object(object(row.body).storage).value)),
      notice: CONFLUENCE_UNRENDERED_NOTICE,
    }
  }
  /** A reference issued before kinds were recorded may name a blog post; its page read is a 404. */
  const { row, text, notice } =
    kind === undefined
      ? await content('pages').catch((error: unknown) => {
          if (error instanceof NativeSearchError && error.httpStatus === 404) {
            contentKind = 'blogpost'
            return content('blogposts')
          }
          throw error
        })
      : await content(contentKind === 'blogpost' ? 'blogposts' : 'pages')
  const pageTitle = string(row.title)
  const body = text || title || pageTitle
  return (site) => ({
    id,
    kind: kind === 'space' ? 'space' : contentKind,
    container: cloudId,
    title: title || pageTitle,
    url: `${site}/wiki${string(object(row._links).webui) || `/pages/${segment(contentId)}`}`,
    content: [notice, body].filter(Boolean).join('\n\n'),
    modifiedAt: string(object(row.version).createdAt) || string(row.createdAt),
  })
}
