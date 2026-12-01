import { MAX_ACTIVITY_COLLABORATORS, oldestInstant } from '@/lib/sim-search/live/activity-page'
import { dateSortDirection, nativeDateBounds, nativeText } from '@/lib/sim-search/live/dates'
import {
  array,
  NativeSearchError,
  object,
  segment,
  string,
  textContent,
} from '@/lib/sim-search/live/http'
import { interleaveByRank } from '@/lib/sim-search/live/pages'
import type { LiveSearchPolicy } from '@/lib/sim-search/live/policy-schema'
import { providerText } from '@/lib/sim-search/live/text'
import {
  confluenceTextClause,
  holdsHalfTheTerms,
  jiraTextClause,
} from '@/lib/sim-search/live/text-match'
import type {
  NativeActivityEvent,
  NativeActivityInput,
  NativeActivityPage,
  NativeActivityStream,
  NativeClient,
  NativeDocument,
  NativePage,
  NativeSearchInput,
} from '@/lib/sim-search/live/types'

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

function issue(row: Record<string, unknown>, cloudId: string, site: string): NativeDocument {
  const fields = object(row.fields)
  return {
    id: string(row.key),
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
  }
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

/** The sites a grant can reach that the source settings allow. */
async function policySites(client: NativeClient, policy: LiveSearchPolicy | undefined) {
  return (await sites(client)).filter(
    (site) =>
      !policy?.sites.length || policy.sites.includes(new URL(string(site.url)).host.toLowerCase())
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
  const allSites = await policySites(client, input.policy)
  const selected = input.native?.project
    ? allSites.filter((site) => string(site.id) === input.native?.project)
    : allSites.slice(0, 4)
  if (!selected.length)
    throw new NativeSearchError(
      'reconnect',
      'No accessible Atlassian site matches this account or site ID.'
    )
  const single = selected.length === 1
  const policyScope = policyClause(provider, input.policy)
  const dates = nativeDateBounds(input)
  const field = provider === 'jira' ? 'updated' : 'lastmodified'
  const person = await atlassianPersonClause(client, provider, input.involving, selected)
  const scope =
    [
      policyScope,
      person,
      dates.start
        ? `${field} >= "${new Date(Date.parse(dates.start) - 86400000).toISOString().slice(0, 10)}"`
        : '',
      dates.end
        ? `${field} <= "${new Date(Date.parse(dates.end) + 86400000).toISOString().slice(0, 10)}"`
        : '',
    ]
      .filter(Boolean)
      .join(' AND ') || undefined
  const direction = dateSortDirection(input.filters)
  const order = direction ? `${field} ${direction.toUpperCase()}` : undefined
  // Jira's any-term JQL matches issues sharing two common words; like minimum-should-match,
  // keep only issues holding at least half the terms.
  const relevant = input.textMatch === 'any' && text ? holdsHalfTheTerms(text) : undefined
  const pages = await Promise.all(
    selected.map(async (site): Promise<SitePage> => {
      const cloudId = string(site.id)
      const origin = string(site.url).replace(/\/$/, '')
      if (provider === 'jira') {
        const data = object(
          await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/search/jql`, {
            body: {
              jql: scopeAtlassianQuery(
                input.native?.query || (text ? jiraTextClause(text, input.textMatch) : ''),
                scope,
                order
              ),
              maxResults: input.limit,
              fields: ['summary', 'description', 'updated', 'creator', 'status'],
              ...(input.native?.cursor && single ? { nextPageToken: input.native.cursor } : {}),
            },
            signal: input.signal,
          })
        )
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
          next: string(data.nextPageToken) || undefined,
        }
      }
      const searchPages = async (clause: string, cursor?: string) => {
        const data = object(
          await client.json(`/ex/confluence/${segment(cloudId)}/wiki/rest/api/search`, {
            query: {
              cql: scopeAtlassianQuery(
                input.native?.query || `type IN (page, blogpost)${clause ? ` AND ${clause}` : ''}`,
                scope,
                order
              ),
              limit: String(input.limit),
              expand: 'content.version,content.space',
              ...(cursor ? { cursor } : {}),
            },
            signal: input.signal,
          })
        )
        const next = string(object(data._links).next)
        const rows = array(data.results)
        const documents = rows
          .map((row) => page(row, cloudId, origin))
          .filter((document) => document !== undefined)
        return {
          documents,
          excluded: documents.length < rows.length,
          next: next
            ? (new URL(next, 'https://api.atlassian.com').searchParams.get('cursor') ?? undefined)
            : undefined,
        }
      }
      const exact = await searchPages(
        confluenceClause,
        input.native?.cursor && single ? input.native.cursor : undefined
      )
      const relevance = confluenceTextClause(text, 'any')
      // An all-terms match larger than a page comes back by raw term matches; rank it by relevance.
      if (!relevance || input.native || order || input.textMatch === 'any' || !exact.next)
        return exact
      try {
        const ranked = await searchPages(relevance)
        return { ...ranked, next: undefined, ranking: 'relevance' }
      } catch {
        // A cancelled search stops here; any other failure keeps the all-terms page.
        input.signal?.throwIfAborted()
        return { ...exact, ranking: 'unavailable' }
      }
    })
  )
  const documents = interleaveByRank(pages.map((result) => result.documents))
  const excluded = pages.some((result) => result.excluded)
  return {
    documents,
    partial:
      excluded ||
      pages.some((result) => result.ranking) ||
      (!input.native?.project && allSites.length > selected.length),
    hasMore: pages.some((result) => Boolean(result.next) || result.ranking === 'relevance'),
    nextCursor: single ? pages[0]?.next : undefined,
    message:
      'Searches up to four accessible Atlassian sites. For a specific site and pagination, set project to its cloud ID.' +
      (excluded
        ? ' Matches other than pages, blog posts, and spaces (attachments, comments, whiteboards, folders, databases) were excluded because they cannot be read.'
        : '') +
      (pages.some((result) => result.ranking === 'relevance')
        ? ' More pages contained every word than fit on one page, so this page is ordered by Confluence relevance search; refine the query, or page with a native CQL query.'
        : '') +
      (pages.some((result) => result.ranking === 'unavailable')
        ? ' Relevance ranking was unavailable, so this page keeps the order of the all-terms search.'
        : ''),
  }
}

/** Sites one activity call reads, as for search. */
const MAX_ACTIVITY_SITES = 4

/**
 * JQL and CQL compare dates in the member's profile time zone at day or minute precision, so each
 * bound is widened by a day; the caller checks every returned instant exactly.
 */
function activityDay(instant: string, offsetDays: number): string {
  return new Date(Date.parse(instant) + offsetDays * 86_400_000).toISOString().slice(0, 10)
}

function activityRange(field: string, input: NativeActivityInput): string {
  return `${field} >= "${activityDay(input.start, -1)}" AND ${field} <= "${activityDay(input.end, 1)}"`
}

function displayNames(people: unknown[], except?: string): string[] {
  return [
    ...new Set(
      people
        .map(object)
        .filter((person) => string(person.accountId) && string(person.accountId) !== except)
        .map((person) => string(person.displayName))
        .filter(Boolean)
    ),
  ].slice(0, MAX_ACTIVITY_COLLABORATORS)
}

/**
 * One Jira listing ordered newest first by `field`: issues the member reported, by creation, or
 * issues assigned to them, by their last update. Jira's `updatedBy()` cannot be bounded reliably
 * by date, so an assigned issue's time is its last update, by anyone.
 */
async function jiraActivityStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput,
  kind: 'created' | 'assigned'
): Promise<NativeActivityStream> {
  const cloudId = string(site.id)
  const field = kind === 'created' ? 'created' : 'updated'
  const person = kind === 'created' ? 'reporter = currentUser()' : 'assignee = currentUser()'
  const data = object(
    await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/search/jql`, {
      body: {
        jql: `${[policyClause('jira', input.policy), person, activityRange(field, input)]
          .filter(Boolean)
          .join(' AND ')} ORDER BY ${field} DESC`,
        maxResults: input.limit,
        fields: [
          'summary',
          'description',
          'status',
          'created',
          'updated',
          'creator',
          'reporter',
          'assignee',
        ],
      },
      signal: input.signal,
    })
  )
  const rows = array(data.issues)
  const origin = string(site.url).replace(/\/$/, '')
  return {
    events: rows.flatMap((row): NativeActivityEvent[] => {
      const fields = object(row.fields)
      const at = string(fields[field])
      if (!Number.isFinite(Date.parse(at))) return []
      const self = object(kind === 'created' ? fields.reporter : fields.assignee)
      return [
        {
          document: issue(row, cloudId, origin),
          at: new Date(at).toISOString(),
          action: kind,
          collaborators: displayNames(
            kind === 'created' ? [fields.assignee] : [fields.reporter],
            string(self.accountId)
          ),
          ...(kind === 'assigned' ? { approximateTime: true as const } : {}),
        },
      ]
    }),
    more: Boolean(string(data.nextPageToken)),
    scannedTo: oldestInstant(rows.map((row) => string(object(row.fields)[field]))),
  }
}

/**
 * Pages and blog posts the member contributed to, newest first by last modification. When the
 * last version is the member's, its time is their edit; otherwise the time is someone else's
 * later edit and is marked approximate.
 */
async function confluencePageStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput,
  accountId: string
): Promise<NativeActivityStream> {
  const cloudId = string(site.id)
  const origin = string(site.url).replace(/\/$/, '')
  const data = object(
    await client.json(`/ex/confluence/${segment(cloudId)}/wiki/rest/api/search`, {
      query: {
        cql: `${[
          'type IN (page, blogpost)',
          policyClause('confluence', input.policy),
          'contributor = currentUser()',
          activityRange('lastmodified', input),
        ]
          .filter(Boolean)
          .join(' AND ')} ORDER BY lastmodified DESC`,
        limit: String(input.limit),
        expand: 'content.version,content.space,content.history',
      },
      signal: input.signal,
    })
  )
  const rows = array(data.results)
  return {
    events: rows.flatMap((row): NativeActivityEvent[] => {
      const document = page(row, cloudId, origin)
      const content = object(row.content)
      const version = object(content.version)
      if (!document?.modifiedAt || !Number.isFinite(Date.parse(document.modifiedAt))) return []
      const mine = Boolean(accountId) && string(object(version.by).accountId) === accountId
      return [
        {
          document,
          at: new Date(document.modifiedAt).toISOString(),
          action: mine && version.number === 1 ? 'created' : 'edited',
          collaborators: displayNames(
            [object(content.history).createdBy, version.by],
            accountId || undefined
          ),
          ...(mine ? {} : { approximateTime: true as const }),
        },
      ]
    }),
    more: Boolean(string(object(data._links).next)),
    scannedTo: oldestInstant(
      rows.map(
        (row) => string(object(object(row.content).version).when) || string(row.lastModified)
      )
    ),
  }
}

/**
 * Comments the member wrote, newest first. A comment is not readable on its own, so its entry
 * reads the page or blog post it belongs to and links to the comment itself.
 */
async function confluenceCommentStream(
  client: NativeClient,
  site: Record<string, unknown>,
  input: NativeActivityInput
): Promise<NativeActivityStream> {
  const cloudId = string(site.id)
  const origin = string(site.url).replace(/\/$/, '')
  const data = object(
    await client.json(`/ex/confluence/${segment(cloudId)}/wiki/rest/api/search`, {
      query: {
        cql: `${[
          'type = comment',
          policyClause('confluence', input.policy),
          'creator = currentUser()',
          activityRange('created', input),
        ]
          .filter(Boolean)
          .join(' AND ')} ORDER BY created DESC`,
        limit: String(input.limit),
        expand: 'content.container,content.history,content.space',
      },
      signal: input.signal,
    })
  )
  const rows = array(data.results)
  const createdAt = (row: Record<string, unknown>) =>
    string(object(object(row.content).history).createdDate)
  return {
    events: rows.flatMap((row): NativeActivityEvent[] => {
      const content = object(row.content)
      const container = object(content.container)
      const kind = string(container.type)
      const at = createdAt(row)
      if ((kind !== 'page' && kind !== 'blogpost') || !string(container.id)) return []
      if (!Number.isFinite(Date.parse(at))) return []
      const spaceKey = string(object(content.space).key)
      return [
        {
          document: {
            id: string(container.id),
            kind,
            ...(spaceKey ? { accessMetadata: { spaceKey } } : {}),
            container: cloudId,
            title: string(container.title) || string(row.title),
            url: `${origin}/wiki${string(object(content._links).webui) || string(row.url)}`,
            content: providerText(string(row.excerpt).replace(/@@@(?:end)?hl@@@/g, ''), 'html'),
            modifiedAt: at,
          },
          at: new Date(at).toISOString(),
          action: 'commented',
          collaborators: [],
        },
      ]
    }),
    more: Boolean(string(object(data._links).next)),
    scannedTo: oldestInstant(rows.map(createdAt)),
  }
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
  const allSites = await policySites(client, input.policy)
  if (!allSites.length)
    throw new NativeSearchError('reconnect', 'No accessible Atlassian site matches this account.')
  const selected = allSites.slice(0, MAX_ACTIVITY_SITES)
  const streams = await Promise.all(
    selected.map(async (site) => {
      if (provider === 'jira')
        return Promise.all([
          jiraActivityStream(client, site, input, 'created'),
          jiraActivityStream(client, site, input, 'assigned'),
        ])
      const current = object(
        await client.json(`/ex/confluence/${segment(string(site.id))}/wiki/rest/api/user/current`, {
          memo: true,
          signal: input.signal,
        })
      )
      return Promise.all([
        confluencePageStream(client, site, input, string(current.accountId)),
        confluenceCommentStream(client, site, input),
      ])
    })
  )
  const skipped = allSites.length > selected.length
  return {
    streams: streams.flat(),
    ...(skipped
      ? {
          partial: true,
          message: `Activity covers the first ${MAX_ACTIVITY_SITES} accessible Atlassian sites.`,
        }
      : {}),
  }
}

export async function readAtlassian(
  client: NativeClient,
  provider: 'jira' | 'confluence',
  id: string,
  cloudId?: string,
  kind?: string
): Promise<NativeDocument> {
  const site = (await sites(client)).find((row) => string(row.id) === cloudId)
  if (!site || !cloudId)
    throw new NativeSearchError('reconnect', 'The Atlassian site is no longer accessible.')
  if (provider === 'jira')
    return issue(
      object(
        await client.json(`/ex/jira/${segment(cloudId)}/rest/api/3/issue/${segment(id)}`, {
          query: { fields: 'summary,description,updated,creator,status,comment' },
        })
      ),
      cloudId,
      string(site.url)
    )
  return readConfluence(client, cloudId, string(site.url), id, kind)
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
 * Reads through the v2 API, whose page, blog post, and space endpoints need only the granular
 * read scopes a Search connection grants; v1 content reads also need read:content-details.
 * A space is read as its homepage.
 */
async function readConfluence(
  client: NativeClient,
  cloudId: string,
  site: string,
  id: string,
  kind?: string
): Promise<NativeDocument> {
  const api = `/ex/confluence/${segment(cloudId)}/wiki/api/v2`
  let title: string | undefined
  let contentId = id
  let contentKind = kind === 'blogpost' ? 'blogpost' : 'page'
  if (kind === 'space') {
    const space = object(
      array(object(await client.json(`${api}/spaces`, { query: { keys: id } })).results)[0]
    )
    if (!string(space.homepageId))
      throw new NativeSearchError('unavailable', 'The Confluence space has no readable homepage.')
    title = string(space.name)
    contentId = string(space.homepageId)
    contentKind = 'page'
  }
  const content = (type: string) =>
    client.json(`${api}/${type}/${segment(contentId)}`, { query: { 'body-format': 'view' } })
  /** A reference issued before kinds were recorded may name a blog post; its page read is a 404. */
  const row = object(
    kind === undefined
      ? await content('pages').catch((error: unknown) => {
          if (error instanceof NativeSearchError && error.httpStatus === 404) {
            contentKind = 'blogpost'
            return content('blogposts')
          }
          throw error
        })
      : await content(contentKind === 'blogpost' ? 'blogposts' : 'pages')
  )
  const pageTitle = string(row.title)
  return {
    id,
    kind: kind === 'space' ? 'space' : contentKind,
    container: cloudId,
    title: title || pageTitle,
    url: `${site}/wiki${string(object(row._links).webui) || `/pages/${segment(contentId)}`}`,
    content:
      providerText(string(object(object(row.body).view).value), 'html') || title || pageTitle,
    modifiedAt: string(object(row.version).createdAt) || string(row.createdAt),
  }
}
