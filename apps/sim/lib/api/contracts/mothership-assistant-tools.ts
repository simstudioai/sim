import { z } from 'zod'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/knowledge/search/live-provider-catalog'

export const liveSearchProviderSchema = z.enum(LIVE_SEARCH_PROVIDER_IDS)
export type LiveSearchProvider = z.output<typeof liveSearchProviderSchema>

/** A source an organization added itself, named by its own ID. */
const customSearchSourceSchema = z.templateLiteral(['custom_mcp:', z.string().regex(/[\w-]{1,64}/)])
export type CustomSearchSource = z.output<typeof customSearchSourceSchema>

/** Anything live Search can search: a built-in provider or an organization's own source. */
export const liveSearchSourceSchema = z.union([liveSearchProviderSchema, customSearchSourceSchema])
export type LiveSearchSource = z.output<typeof liveSearchSourceSchema>

export function isCustomSearchSource(source: string): source is CustomSearchSource {
  return customSearchSourceSchema.safeParse(source).success
}

/**
 * Native queries one call may send to the same provider account. Alternatives run as separate
 * provider searches and fuse into one ranking, so the bound keeps a call within the provider's
 * burst limits (Slack allows about ten searches per user per minute) while leaving room for the
 * four independently searchable kinds in GitHub, GitLab, or HubSpot.
 */
export const MAX_NATIVE_QUERIES_PER_ACCOUNT = 4

/**
 * Providers whose kind selects a distinct search collection. A query without a kind fans out
 * across its provider's default collections, so it cannot share an account with kinded queries;
 * the per-account request limit bounds the rest.
 */
const PROVIDER_KIND_SCHEMAS = {
  github: z.enum(['issues', 'code', 'repositories', 'commits']),
  gitlab: z.enum(['issues', 'code', 'merge_requests', 'wiki', 'commits']),
  hubspot: z.enum(['contacts', 'companies', 'deals', 'tickets']),
  lucid: z.enum(['lucidchart', 'lucidspark']),
  google_meet: z.enum(['transcript', 'smart_notes']),
  zoom: z.enum(['meeting']),
} as const

/** A collection one GitLab search selects. */
export type GitLabSearchKind = z.output<typeof PROVIDER_KIND_SCHEMAS.gitlab>

function hasSearchKinds(
  provider: LiveSearchSource
): provider is keyof typeof PROVIDER_KIND_SCHEMAS {
  return Object.hasOwn(PROVIDER_KIND_SCHEMAS, provider)
}

/** Whether a query to the source may name a kind, and searches its default kinds without one. */
function selectsKinds(source: LiveSearchSource): boolean {
  return hasSearchKinds(source) || isCustomSearchSource(source)
}

const nativeSearchKindSchema = z.enum([
  ...PROVIDER_KIND_SCHEMAS.github.options,
  ...PROVIDER_KIND_SCHEMAS.gitlab.options,
  ...PROVIDER_KIND_SCHEMAS.hubspot.options,
  ...PROVIDER_KIND_SCHEMAS.lucid.options,
  ...PROVIDER_KIND_SCHEMAS.google_meet.options,
  ...PROVIDER_KIND_SCHEMAS.zoom.options,
])

/** Queries are data for fixed read-only provider endpoints, never URLs or credentials. */
export const nativeSearchQuerySchema = z
  .object({
    provider: liveSearchSourceSchema,
    query: z.string().trim().max(2000),
    accountId: z.string().min(1).max(200).optional(),
    kind: z
      .union([nativeSearchKindSchema, z.string().trim().min(1).max(60)])
      .optional()
      .describe('For a custom_mcp source, one of the kinds its guidance names.'),
    project: z.string().min(1).max(300).optional(),
    browse: z
      .enum(['folder', 'private', 'shared', 'favorites', 'recent'])
      .optional()
      .describe(
        'Queryless discovery: Lucid folder lists one folder page (omit project for root; otherwise use a returned numeric folder ID). Notion private/shared list sidebar pages, favorites lists pinned pages, recent lists recently viewed pages, not recently modified pages. These lists are not an exhaustive workspace inventory. Follow the returned cursor with the same account, browse mode, project, filters and topK.'
      ),
    cursor: z.string().max(4000).optional(),
    termClauses: z.array(z.string().max(500)).max(10).optional(),
    modifiers: z.string().max(1000).optional(),
    keywordOnly: z.boolean().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.kind && !isCustomSearchSource(input.provider)) {
      const kinds = hasSearchKinds(input.provider) ? PROVIDER_KIND_SCHEMAS[input.provider] : null
      if (!kinds?.safeParse(input.kind).success)
        context.addIssue({
          code: 'custom',
          path: ['kind'],
          message: kinds
            ? `${input.provider} kind must be one of: ${kinds.options.join(', ')}.`
            : `${input.provider} does not support kind selection.`,
        })
    }
    if (
      input.browse &&
      (input.query ||
        input.modifiers ||
        input.keywordOnly ||
        input.termClauses?.length ||
        (input.browse === 'folder' ? input.provider !== 'lucid' : input.provider !== 'notion') ||
        (input.provider === 'notion' && input.project))
    )
      context.addIssue({
        code: 'custom',
        path: ['browse'],
        message:
          'Browse requires an empty query and a supported provider mode; Notion lists cannot be scoped to a page.',
      })
    if (input.browse === 'folder' && input.project && !/^[1-9]\d{0,14}$/.test(input.project))
      context.addIssue({
        code: 'custom',
        path: ['project'],
        message: 'Lucid folder browsing requires a numeric folder ID returned by the provider.',
      })
    if (input.provider === 'lucid' && !input.query && !input.browse)
      context.addIssue({
        code: 'custom',
        path: ['query'],
        message: 'Lucid requires title keywords or explicit browse: folder.',
      })
  })
export type NativeSearchQuery = z.output<typeof nativeSearchQuerySchema>

/** Checks the queries of one call against each other: duplicates, and how many reach one account. */
export function refineNativeSearchQueries(
  queries: NativeSearchQuery[],
  context: z.core.$RefinementCtx<NativeSearchQuery[]>
): void {
  /** A query without an account ID targets every account of its provider. */
  const overlaps = (left: NativeSearchQuery, right: NativeSearchQuery) =>
    left.provider === right.provider &&
    (!left.accountId || !right.accountId || left.accountId === right.accountId)
  /**
   * Queries already bound for the busiest account a new query reaches: every account-wide
   * query, plus the most queries any one targeted account has.
   */
  const busiestAccountLoad = (earlier: NativeSearchQuery[]) => {
    const perAccount = new Map<string, number>()
    for (const { accountId } of earlier)
      if (accountId) perAccount.set(accountId, (perAccount.get(accountId) ?? 0) + 1)
    return (
      earlier.filter(({ accountId }) => !accountId).length + Math.max(0, ...perAccount.values())
    )
  }
  /** The search a query runs, ignoring its account and any kind its provider does not use. */
  const searchKey = ({ accountId: _, kind, ...query }: NativeSearchQuery) =>
    JSON.stringify({
      ...query,
      kind: selectsKinds(query.provider) ? kind?.toLowerCase() : undefined,
    })
  for (const [index, query] of queries.entries()) {
    const addIssue = (message: string) =>
      context.addIssue({ code: 'custom', path: [index], message })
    const earlier = queries.slice(0, index).filter((previous) => overlaps(previous, query))
    if (earlier.some((previous) => searchKey(previous) === searchKey(query)))
      addIssue('Duplicate native query.')
    else if (
      selectsKinds(query.provider) &&
      earlier.some(
        (previous) => !previous.browse && !query.browse && (!previous.kind || !query.kind)
      )
    )
      addIssue(
        'A GitHub, GitLab, HubSpot, Lucid, Google Meet, Zoom, or custom source query without a kind already searches its default kinds; give each query on this account a kind.'
      )
    else if (busiestAccountLoad(earlier) >= MAX_NATIVE_QUERIES_PER_ACCOUNT)
      addIssue(
        `Send at most ${MAX_NATIVE_QUERIES_PER_ACCOUNT} native queries per provider account in one call; queries without an accountId count toward every account of their provider.`
      )
  }
}

export const nativeSearchQueriesSchema = z
  .array(nativeSearchQuerySchema)
  .min(1)
  .max(9)
  .superRefine(refineNativeSearchQueries)

const liveSearchAccountStatusSchema = z.object({
  accountId: z.string(),
  provider: liveSearchSourceSchema,
  /** Index of the native query in the request that this status and its cursor belong to. */
  queryIndex: z.number().int().min(0).optional(),
  displayName: z.string(),
  status: z.enum(['ok', 'partial', 'reconnect', 'rate_limited', 'unavailable', 'timeout']),
  message: z.string().optional(),
  nextCursor: z.string().optional(),
  folders: z
    .array(z.object({ id: z.string(), name: z.string() }))
    .max(10)
    .optional(),
  retryAfterSeconds: z.number().optional(),
  /** On `reconnect`: the provider to connect and the page where the caller connects it. */
  connect: z.object({ providerId: z.string(), url: z.string() }).optional(),
})
export type LiveSearchAccountStatus = z.output<typeof liveSearchAccountStatusSchema>

const liveSearchCoverageSchema = z.object({
  backend: z.literal('live'),
  accounts: z.array(liveSearchAccountStatusSchema),
  guidance: z.string(),
})

/** Connected-source filters are shared by composer search and Assistant retrieval. */
export const workspaceSearchFiltersSchema = z.object({
  startDate: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      'Live search: inclusive lower date bound. For a specific day or bounded date range, always supply endDate too, including exact-title lookups; startDate alone means an open-ended "since" search. Calendar, Google Meet, Zoom, Fireflies and Granola use event or meeting start; Gmail/Slack use message time; other sources use modification time. Include the user’s timezone offset.'
    ),
  endDate: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      'Live search: exclusive upper date bound. Include this with startDate whenever the request names a specific day or bounded range, even if the title uniquely identifies a result. For whole days, startDate is local midnight on the first included day and endDate is local midnight after the final included day. Preserve the timezone offset at each boundary.'
    ),
  sortBy: z
    .enum(['relevance', 'newest', 'oldest'])
    .optional()
    .describe(
      'Live search ordering by relevance or the provider date used by startDate/endDate. Date sorting covers retrieved results; inspect partial coverage before claiming latest or earliest overall. Without search terms or dates, newest or oldest lists items up to now.'
    ),
  source: z
    .string()
    .trim()
    .min(1, 'Source cannot be empty')
    .max(100)
    .optional()
    .describe('Connector type or upload source; narrows the selected search scope.'),
  modifiedAfter: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe('ISO datetime; restricts results to documents modified after this time.'),
  modifiedBefore: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe('ISO datetime; restricts results to documents modified before this time.'),
  documentIds: z
    .array(z.string().min(1).max(4000))
    .min(1)
    .max(20)
    .optional()
    .describe(
      'Document IDs returned by search or selected by the user; narrows retrieval to these documents.'
    ),
})

export const searchWorkspaceInputFieldsSchema = workspaceSearchFiltersSchema.extend({
  nativeQueries: nativeSearchQueriesSchema
    .optional()
    .describe(
      `Live search only: queries in a provider's own language (Drive q, Gmail operators, JQL, CQL, GitHub qualifiers, Slack RTS, plain Linear/Fireflies/HubSpot/Lucid/Zoom/Airtable terms, bounded local Google Meet text matching, Granola natural-language questions, Notion keywords or AI questions when available). Blank queries require a date bound, sortBy newest/oldest, or explicit browse mode. Lucid browse folder lists root or a numeric folder project; Notion browse private/shared/favorites/recent lists sidebar pages. Recent means viewed, not modified. Up to ${MAX_NATIVE_QUERIES_PER_ACCOUNT} per account run separately and merge; one GitHub, GitLab, or HubSpot query without a kind searches GitHub issues (plus code when the query has no date bound or boolean operators, as its status message says), GitLab issues, merge requests, and code, or every HubSpot CRM kind; other collections, and multiple content queries on one account, each need a kind, which may repeat; explicit browse queries may select distinct folders or sidebar sections without a kind. HubSpot kinds are contacts, companies, deals, and tickets; Lucid kinds are lucidchart and lucidspark. Google Meet kinds are transcript and smart_notes (note metadata and Docs link only); it searches bounded recent conference artifacts with 30-day retention. Zoom kind is meeting and searches past occurrences; read for transcripts and separately labeled summaries. Use Drive for saved Meet note bodies and older transcripts; Drive dates mean file modification time. HubSpot, Lucid, Zoom and Meet reject ownership filters. Lucid title search has no continuation; folder browsing is paginated and returns child folders in account coverage; project can scope a literal shape-text query to one known document UUID or Lucid URL. Read for structured diagram evidence. Dates and sorting cover only retrieved candidates, not globally newest/oldest matches. Write queries from the returned live guidance and account IDs; each account status names the queryIndex its cursor belongs to. Omit for simple cross-provider terms.`
    ),
  query: z
    .string()
    .trim()
    .max(2000)
    .default('')
    .describe(
      'Search terms, without dates already supplied as filters. May be empty for a live listing with a date bound or sortBy newest or oldest where supported, or use an explicit native browse mode. Notion date-only search depends on plan capabilities.'
    ),
  involving: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .optional()
    .describe(
      'Only items this person acted on: "me" (you) or a colleague\'s email address, never a name. Each source applies its own meaning (sent, authored, owns, assigned, attended; your own mail means mail you sent) and skips sources that cannot filter by person. Use it for what someone did or is assigned, not for your exchanges with others, which it would cut to one side; with an empty query and a date range it lists that person\'s activity.'
    ),
  topK: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe(
      'Maximum matching passage previews; retrieval ranking is independent of preview length.'
    ),
})

/** Rules shared by every search input schema built from {@link searchWorkspaceInputFieldsSchema}. */
export function refineSearchWorkspaceInput(
  input: Omit<z.output<typeof searchWorkspaceInputFieldsSchema>, 'topK'>,
  context: z.RefinementCtx
) {
  const bounded = Boolean(
    input.startDate ||
    input.endDate ||
    input.modifiedAfter ||
    input.modifiedBefore ||
    input.sortBy === 'newest' ||
    input.sortBy === 'oldest'
  )
  if (
    !input.query &&
    !input.nativeQueries?.some((query) => query.query || query.browse) &&
    !bounded
  )
    context.addIssue({
      code: 'custom',
      path: ['query'],
      message: 'Supply search terms, a native query, a date bound, or sortBy newest or oldest.',
    })
  if (input.startDate && input.endDate && Date.parse(input.startDate) >= Date.parse(input.endDate))
    context.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: 'endDate must be after startDate.',
    })
  if (input.nativeQueries?.some((query) => !query.query && !query.browse) && !bounded)
    context.addIssue({
      code: 'custom',
      path: ['nativeQueries'],
      message: 'Empty native queries require a date bound or sortBy newest or oldest.',
    })
}

export const searchWorkspaceInputSchema = searchWorkspaceInputFieldsSchema.superRefine(
  refineSearchWorkspaceInput
)

export const readDocumentInputSchema = z.object({
  documentId: z
    .string()
    .min(1)
    .max(4000)
    .describe('Canonical document ID returned by search or selected document context.'),
  /** A larger request is capped rather than refused: the server returns at most 8 chunks anyway. */
  limit: z
    .preprocess(
      (limit) => (typeof limit === 'number' && limit > 8 ? 8 : limit),
      z.number().int().min(1).max(8)
    )
    .default(3)
    .describe(
      'Maximum number of chunks, from 1 to 8 (default 3), for indexed documents; live connected-source documents are one chunk and ignore it. The server may return fewer to fit its text budget. Follow next for more context.'
    ),
  startChunkIndex: z
    .number()
    .int()
    .min(0)
    .max(2147483647)
    .optional()
    .describe(
      'Inclusive chunk index from search or a prior read next object. Disabled chunk gaps are skipped.'
    ),
  startOffset: z
    .number()
    .int()
    .min(0)
    .max(2147483647)
    .optional()
    .describe(
      'UTF-16 character offset within startChunkIndex. Copy next.startOffset to continue a partial chunk.'
    ),
})

/** Days one activity listing may span, about a quarter. */
export const MAX_ACTIVITY_WINDOW_DAYS = 92
/** Activity entries one page returns when the caller sets no topK. */
export const DEFAULT_ACTIVITY_TOP_K = 50

/** The activity filters, shared by every surface; refine with {@link refineActivityWindow}. */
export const listMyActivityInputFieldsSchema = z
  .object({
    startDate: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        `Inclusive start of the window, an ISO datetime with the user’s timezone offset. Defaults to 7 days before endDate; the window spans at most ${MAX_ACTIVITY_WINDOW_DAYS} days.`
      ),
    endDate: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        'Exclusive end of the window, an ISO datetime with the user’s timezone offset. Defaults to now; a later time reads up to now. For whole days, use local midnight after the final day.'
      ),
    source: liveSearchProviderSchema
      .optional()
      .describe(
        'One source to read, such as slack, gmail, google_calendar, jira, confluence, github, linear or google_drive. Omit for every connected source.'
      ),
    topK: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe(`Maximum entries on this page: ${DEFAULT_ACTIVITY_TOP_K} by default.`),
    cursor: z
      .string()
      .min(1)
      .max(40_000)
      .optional()
      .describe(
        'nextCursor from the previous page, with the same startDate, endDate and source; topK may change. Pages continue newest first without gaps.'
      ),
  })
  .strict()

/** Rules shared by every activity input schema built from {@link listMyActivityInputFieldsSchema}. */
export function refineActivityWindow(
  input: {
    startDate?: string | undefined
    endDate?: string | undefined
    cursor?: string | undefined
  },
  context: z.RefinementCtx
) {
  /** A continuation reads the window its signed cursor fixed, however long ago that was. */
  if (!input.startDate || input.cursor) return
  const start = Date.parse(input.startDate)
  /** Without endDate the window runs to now, so a startDate alone is checked against now. */
  const end = input.endDate ? Date.parse(input.endDate) : Date.now()
  if (input.endDate && start >= end)
    context.addIssue({
      code: 'custom',
      path: ['endDate'],
      message: 'endDate must be after startDate.',
    })
  /** A later endDate reads up to now, so the span counts only up to now. */ else if (
    Math.min(end, Date.now()) - start >
    MAX_ACTIVITY_WINDOW_DAYS * 86_400_000
  )
    context.addIssue({
      code: 'custom',
      path: ['startDate'],
      message: `The window spans at most ${MAX_ACTIVITY_WINDOW_DAYS} days.`,
    })
}

export const listMyActivityInputSchema =
  listMyActivityInputFieldsSchema.superRefine(refineActivityWindow)

/**
 * How one source served a multi-source result. `not_connected` and `reconnect` carry `connect`:
 * the provider to connect and the page where the caller connects it.
 */
const liveSourceStatusSchema = z.object({
  source: liveSearchSourceSchema,
  accountId: z.string().optional(),
  displayName: z.string().optional(),
  status: z.enum(['ok', 'partial', 'not_connected', 'reconnect', 'failed']),
  reason: z.enum(['rate_limited', 'timeout', 'unavailable']).optional(),
  retryAfterSeconds: z.number().optional(),
  message: z.string().optional(),
  connect: z.object({ providerId: z.string(), url: z.string() }).optional(),
})
export type LiveSourceStatus = z.output<typeof liveSourceStatusSchema>

/** What the person did to an item, as one activity entry reports it. */
const activityActionSchema = z.enum([
  'created',
  'edited',
  'commented',
  'sent',
  'replied',
  'attended',
  'assigned',
  'committed',
  'involved',
])
export type ActivityAction = z.output<typeof activityActionSchema>

const activityItemSchema = z.object({
  /** Reads the item with read_document. */
  documentId: z.string(),
  timestamp: z.string(),
  source: liveSearchProviderSchema,
  action: activityActionSchema,
  title: z.string(),
  /** The item's link to cite, as search results name it. */
  citationUrl: z.string().nullable(),
  container: z.string().optional(),
  collaborators: z.array(z.string()),
  snippet: z.string(),
})

const listMyActivityResultSchema = z.object({
  window: z.object({ startDate: z.string(), endDate: z.string() }),
  items: z.array(activityItemSchema),
  /** Present while more entries remain; pass it as cursor for the next page. */
  nextCursor: z.string().optional(),
  /** `complete` when every connected source that reports activity was read in full. */
  coverage: z.enum(['complete', 'partial']),
  sources: z.array(liveSourceStatusSchema.extend({ itemCount: z.number().int().min(0) })),
  /** Connected sources this listing does not cover, named once rather than one status each. */
  unsupported: z
    .object({ sources: z.array(liveSearchSourceSchema), message: z.string() })
    .optional(),
})
export type ListMyActivityResult = z.output<typeof listMyActivityResultSchema>

/**
 * Organization directory lookups. The bounds mirror the People page's search limits
 * (`lib/people/validation`) as literals, so the worker's generated copy stays standalone.
 */
function peopleFieldFilter(description: string) {
  return z.string().trim().min(1).max(200).optional().describe(description)
}

/**
 * A start date bound, inclusive, with surrounding spaces ignored. Postgres has no year 0000, so it
 * is refused here rather than as a failed query.
 */
function startDateBound(side: 'after' | 'before') {
  return z
    .string()
    .trim()
    .pipe(z.iso.date().refine((date) => !date.startsWith('0000'), 'There is no year 0000.'))
    .meta({ format: 'date' })
    .optional()
    .describe(
      `Only people whose start date is on or ${side} this date (YYYY-MM-DD). People with no start date are left out; withoutStartDate says how many.`
    )
}

export const searchPeopleInputSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'Up to 8 words from a name, email, title, department, or location; a person matches when every word appears in one of them.'
      ),
    personId: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe(
        'A personId from an earlier result, to show that person with their managers and direct reports. Used instead of query.'
      ),
    name: peopleFieldFilter('Only people whose name contains this text.'),
    email: z
      .string()
      .trim()
      .min(3)
      .max(320)
      .optional()
      .describe('Only the person with this exact email address.'),
    title: peopleFieldFilter('Only people whose title contains this text.'),
    department: peopleFieldFilter('Only people whose department contains this text.'),
    location: peopleFieldFilter('Only people whose location contains this text.'),
    costCenter: peopleFieldFilter('Only people whose cost center contains this text.'),
    division: peopleFieldFilter('Only people whose division contains this text.'),
    employeeType: peopleFieldFilter(
      'Only people with this employee type, such as Employee or Contractor, ignoring case.'
    ),
    managerPersonId: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Only the direct reports of this personId.'),
    underPersonId: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe(
        'Only the people under this personId at any depth: their direct reports, their reports’ reports, and so on.'
      ),
    startedAfter: startDateBound('after'),
    startedBefore: startDateBound('before'),
    groupBy: z
      .enum([
        'department',
        'division',
        'costCenter',
        'employeeType',
        'location',
        'timezone',
        'manager',
      ])
      .optional()
      .describe(
        'Count the people the filters match instead of listing them, by department, division, costCenter, employeeType, location, timezone or manager: total, then each value with its count, largest first, with unset for people with no value and other for values past the first 50. Values that differ only in case or spacing count together. manager counts each manager’s direct reports and gives their personId. Field filters match text a value contains, so listing a group with its field filter can also return values that contain it (such as Platform Engineering for Engineering); list a manager’s group exactly with managerPersonId.'
      ),
    changedSince: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        'Lists directory changes since this ISO datetime, with your timezone offset, instead of people, newest first, with values before and after and a count of each kind. underPersonId keeps changes of people under that person now, or when they joined, changed manager or left; managerPersonId, of their direct reports before or after the change. Other filters match the details before or after. Changes are kept 90 days.'
      ),
    changeKinds: z
      .array(z.enum(['joined', 'changed', 'no_longer_in_directory']))
      .max(3)
      .optional()
      .describe('With changedSince, only these kinds of change.'),
    cursor: z
      .string()
      .min(1)
      .max(1024)
      .optional()
      .describe('nextCursor from the previous page of the same query and filters.'),
  })
  .strict()
  .refine(
    ({ personId, ...listing }) =>
      !personId || Object.values(listing).every((value) => value === undefined),
    {
      path: ['personId'],
      message: 'Pass either personId or a query with its filters and cursor, not both.',
    }
  )
  .refine(({ groupBy, cursor }) => !groupBy || !cursor, {
    path: ['cursor'],
    message: 'groupBy returns counts, not pages: leave out cursor.',
  })
  .refine(
    ({ startedAfter, startedBefore }) =>
      !startedAfter || !startedBefore || startedAfter <= startedBefore,
    { path: ['startedBefore'], message: 'startedBefore must be on or after startedAfter.' }
  )
  .refine(({ changedSince, changeKinds }) => changedSince || !changeKinds?.length, {
    path: ['changeKinds'],
    message: 'changeKinds needs changedSince.',
  })
  .refine(
    ({ changedSince, groupBy, startedAfter, startedBefore }) =>
      !changedSince || !(groupBy || startedAfter || startedBefore),
    {
      path: ['changedSince'],
      message: 'changedSince lists changes: leave out groupBy, startedAfter and startedBefore.',
    }
  )

/**
 * The caller's own questions to Sim over a window, newest first by default. The 92-day window
 * and the page bounds are literals so the worker's generated copy stays standalone.
 */
export const listMyChatHistoryInputFieldsSchema = z
  .object({
    startDate: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        'Inclusive start of the window, an ISO datetime with your timezone offset. Defaults to 7 days before endDate; the window spans at most 92 days.'
      ),
    endDate: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        'Exclusive end of the window, an ISO datetime with your timezone offset. Defaults to now; a later time reads up to now. For whole days, use local midnight after the final day.'
      ),
    sortBy: z
      .enum(['newest', 'oldest'])
      .optional()
      .describe('newest (the default) or oldest first.'),
    topK: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe('Questions per page, 50 by default.'),
    cursor: z
      .string()
      .min(1)
      .max(1024)
      .optional()
      .describe('nextCursor from the previous page of the same window and order.'),
    includeAnswers: z
      .boolean()
      .optional()
      .describe(
        "Adds the start of Sim's answer to each question. Answers reflect the sources as they were when asked."
      ),
  })
  .strict()

export const listMyChatHistoryInputSchema =
  listMyChatHistoryInputFieldsSchema.superRefine(refineActivityWindow)
export type ListMyChatHistoryInput = z.output<typeof listMyChatHistoryInputSchema>

/** Who knows a topic, ranked by what they did on matching items the caller can read. */
export const searchExpertsInputFieldsSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('The topic, system, customer or project to find people for.'),
    source: workspaceSearchFiltersSchema.shape.source.describe(
      'Only this source, such as jira, confluence, google_drive, slack, gitlab or github.'
    ),
    startDate: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe(
        `Inclusive start of the activity window, an ISO datetime with offset. At most ${MAX_ACTIVITY_WINDOW_DAYS} days before endDate (now by default); without startDate or endDate, all time, with recent work weighted higher.`
      ),
    endDate: z
      .string()
      .datetime({ offset: true })
      .optional()
      .describe('Exclusive end of the activity window, an ISO datetime with offset.'),
    department: peopleFieldFilter('Only experts whose directory department contains this text.'),
    location: peopleFieldFilter('Only experts whose directory location contains this text.'),
    topK: z.number().int().min(1).max(25).default(10).describe('Maximum experts to return.'),
  })
  .strict()

export const searchExpertsInputSchema =
  searchExpertsInputFieldsSchema.superRefine(refineActivityWindow)

/** What `search_people` does on every surface; each one adds where to look for anyone else. */
export const SEARCH_PEOPLE_DESCRIPTION =
  'Look up people in this organization’s directory by name, email, title, department, or location, with query across all of them or a filter per field, which also covers cost center, division, and employee type; managerPersonId lists someone’s direct reports, and underPersonId everyone under them at any depth (add name to check whether someone is in their org). Returns each person’s title, department, location, email, start date, time zone, cost center, division, employee type, Slack user ID, manager, and direct report count. When exactly one person matches, or with a personId, returns that person with managerChain (direct manager first), directReports, and totalOrgSize, the number of people under them at every level. To count the matching people, or break them down by a field or by manager (span of control), use groupBy instead of paging through them; startedAfter and startedBefore narrow to people who started between two dates, such as new hires. With changedSince, lists directory changes instead: who joined, who is no longer in the directory, and whose details changed.'

export const SEARCH_EXPERTS_DESCRIPTION =
  'Find who in this organization knows a topic: people ranked by what they did on matching items you can read (Jira issues assigned or reported, Confluence pages written or edited, Google Docs, Sheets and Slides owned or edited, mail they sent, meetings they organized, Slack messages, GitLab and GitHub merge and pull requests, Linear issues); a file someone only posted or uploaded counts little. Each expert comes with a score, their directory profile (with their direct manager) when they are in it, what they did by source, and up to 5 evidence items, each with its documentId, title, citationUrl, source, role and date. Only items your own access returns count. To see what an expert did, read their evidence with read_document by documentId instead of searching again. Narrow with source, a date window, department or location.'

/** Connection requests name a provider and optionally an owned account to repair. */
export const oauthGetAuthLinkInputSchema = z.object({
  providerName: z
    .string()
    .min(1)
    .describe(
      'Integration provider value (for example google-email or slack), or its service display name. Avoid ambiguous base providers such as google.'
    ),
  credentialId: z
    .string()
    .optional()
    .describe(
      'Existing owned credential ID, only when the user requests reconnect or repair. Omit when adding another account.'
    ),
})

/** Organization discovery returns explicit operation targets; it never selects a default workspace. */
export const listWorkspacesInputSchema = z.object({
  workspaceId: z
    .string()
    .uuid()
    .optional()
    .describe('Exact workspace ID to revalidate, when known.'),
  query: z.string().trim().max(200).optional().describe('Case-insensitive workspace name filter.'),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional().describe('Copy nextCursor from the preceding page.'),
})

/** Project discovery accepts pagination only; the conversation determines the accessible scope. */
export const listUserProjectsInputSchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(50),
})
export type ListUserProjectsInput = z.output<typeof listUserProjectsInputSchema>

/** Executor identity belongs to Sim; model-facing profile guidance belongs to its caller. */
export const assistantToolContracts = [
  {
    id: 'list_user_projects',
    route: 'sim',
    description:
      'List accessible Projects within this conversation, with visible environments and current capabilities. Follow nextCursor for more results; discovery does not grant file write access.',
    inputSchema: listUserProjectsInputSchema,
  },
  {
    id: 'list_workspaces',
    route: 'sim',
    description:
      'List currently accessible workspaces with roles and explicit capability restrictions. Bulk results report copilotAllowed and deniedCapabilities; exact workspaceId returns the full capability map. Omitted restrictions never authorize an operation.',
    inputSchema: listWorkspacesInputSchema,
  },
  {
    id: 'search_workspace',
    route: 'sim',
    description: 'Search accessible connected-source passage previews.',
    inputSchema: searchWorkspaceInputSchema,
  },
  {
    id: 'read_document',
    route: 'sim',
    description: 'Read more context from an accessible connected-source document.',
    inputSchema: readDocumentInputSchema,
  },
  {
    id: 'search_people',
    route: 'sim',
    description: `${SEARCH_PEOPLE_DESCRIPTION} Covers only this organization’s people; use search_workspace for customers, vendors, and other outside contacts. Who knows a topic: search_experts.`,
    inputSchema: searchPeopleInputSchema,
  },
  {
    id: 'list_my_chat_history',
    route: 'sim',
    description:
      'List the questions you asked Sim (the Assistant, agent chats, the Slack app and Search MCP chat) in a time window, newest first, each with a link to its conversation. Defaults to the last 7 days; the window spans at most 92 days. Covers only your own conversations that still exist.',
    inputSchema: listMyChatHistoryInputSchema,
  },
  {
    id: 'list_my_activity',
    route: 'sim',
    description:
      'List what you did across your connected sources in a date window, always newest first: Slack messages and Gmail mail you sent (replied when the message answers another), Google Calendar meetings you organized or accepted, Jira issues you created or that were assigned to you, Confluence pages you created or edited and comments you wrote, GitHub issues and pull requests you opened and commits you authored, GitLab issues and merge requests you opened, changed, approved or commented on and commits you pushed, Linear issues you created, Google Drive files you created or edited, and the GitHub issues and pull requests you take part in, such as by being assigned, reviewing or commenting, and the Linear issues assigned to you (involved, at the item’s last update, which may be someone else’s). Each item has a documentId for read_document. Follow nextCursor for more; a source that failed and recovers on a later page can return entries older than that page. sources reports each source: not_connected and reconnect carry the provider to connect with oauth_get_auth_link; unsupported names connected sources it does not cover; search_workspace reaches them with the filters each supports. Defaults to the last 7 days; the window spans at most 92 days. For a colleague’s activity, use search_workspace with involving.',
    inputSchema: listMyActivityInputSchema,
  },
  {
    id: 'search_experts',
    route: 'sim',
    description: SEARCH_EXPERTS_DESCRIPTION,
    inputSchema: searchExpertsInputSchema,
  },
  {
    id: 'oauth_get_auth_link',
    route: 'sim',
    description: 'Prepare connection guidance for your own account.',
    inputSchema: oauthGetAuthLinkInputSchema,
  },
] as const

/** Bulk discovery reports restrictions explicitly; only exact lookup returns the complete capability map. */
const workspaceCapabilityDetailSchema = z.discriminatedUnion('capabilityDetail', [
  z.object({
    capabilityDetail: z.literal('full'),
    capabilities: z.record(z.string(), z.boolean()),
  }),
  z.object({
    capabilityDetail: z.literal('restrictions'),
    copilotAllowed: z.boolean(),
    deniedCapabilities: z
      .array(z.string())
      .describe(
        'Static capabilities explicitly withheld by current workspace policy. Absence does not grant an operation; use exact workspaceId for the full map.'
      ),
  }),
])

/** Canonical organization discovery; authorized exact-target recall may include stored notes. */
export const listWorkspacesResultSchema = z.object({
  success: z.literal(true),
  workspaces: z.array(
    z
      .object({ id: z.uuid(), name: z.string(), role: z.enum(['read', 'write', 'admin']) })
      .and(workspaceCapabilityDetailSchema)
  ),
  nextCursor: z.uuid().nullable(),
  storedNotes: z
    .array(
      z
        .object({
          id: z.string(),
          content: z.string(),
          updatedAt: z.iso.datetime(),
          by: z.enum(['this user', 'another workspace member', 'another user']).optional(),
          chat: z.enum(['this chat', 'another chat']).optional(),
        })
        .and(
          z.union([
            z.object({ kind: z.enum(['user_pref', 'workspace_fact']) }),
            z.object({
              scope: z.enum(['personal', 'project', 'workspace']),
              visibility: z.enum(['private', 'shared']),
              projectId: z.uuid().nullable(),
              workspaceId: z.uuid().nullable(),
              revision: z.number().int().positive(),
            }),
          ])
        )
    )
    .optional(),
})

/** One document a workspace search matched, with the best chunk of it. */
const workspaceKnowledgeSearchResultSchema = z.object({
  documentId: z.string(),
  knowledgeBaseId: z.string(),
  knowledgeBaseName: z.string(),
  documentName: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  connectorType: z.string().nullable(),
  sourceModifiedAt: z.string().nullable(),
  sourceDate: z.string().nullable().optional(),
  sourceContainerName: z.string().optional(),
  sourceContainerUrl: z.string().optional(),
  /** Zero-based nativeQueries entries that returned this result, retained through rank fusion. */
  queryIndexes: z.array(z.number().int().min(0).max(8)).min(1).max(9).optional(),
  sourceDateType: z.enum(['event_start', 'message', 'modified']).optional(),
  /** The person behind the document, from its author-like tag; null when the source names none. */
  author: z.string().nullable(),
  content: z.string(),
  chunkIndex: z.number(),
  similarity: z.number(),
})
export type WorkspaceKnowledgeSearchResult = z.output<typeof workspaceKnowledgeSearchResultSchema>

export const workspaceKnowledgeSearchDataSchema = z.object({
  live: liveSearchCoverageSchema.optional(),
  query: z.string(),
  results: z.array(workspaceKnowledgeSearchResultSchema),
  retrieval: z.object({
    status: z.enum(['complete', 'partial']),
    timedOutLegs: z.array(z.enum(['vector', 'keyword', 'tags'])).max(3),
  }),
})
export type WorkspaceKnowledgeSearchData = z.output<typeof workspaceKnowledgeSearchDataSchema>
