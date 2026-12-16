import { interruptibleSleep } from '@sim/utils/helpers'
import { truncate } from '@sim/utils/string'
import { dateSortDirection, hasDateBounds, nativeText } from '@/lib/sim-search/live/dates'
import {
  array,
  NATIVE_SEARCH_REQUEST_BUDGET,
  NativeSearchError,
  object,
  string,
} from '@/lib/sim-search/live/http'
import { collectNativePages, joinMessages } from '@/lib/sim-search/live/pages'
import { significantTerms } from '@/lib/sim-search/live/text-match'
import type {
  NativeClient,
  NativeDocument,
  NativePage,
  NativeReadOptions,
  NativeSearchInput,
} from '@/lib/sim-search/live/types'
import { extractTitle, recordToPlainText } from '@/connectors/airtable/airtable'

/** An Airtable object ID: a type prefix and 14 letters or digits. */
const id = (prefix: string) => `${prefix}[A-Za-z0-9]{14}`
const BASE_TABLE = new RegExp(`^(${id('app')})(?:/(${id('tbl')}))?$`)
const RECORD_PATH = new RegExp(
  `^/(${id('app')})/(${id('tbl')})(?:/${id('viw')})?/(${id('rec')})/?$`
)
const BASE_ID = new RegExp(`^${id('app')}$`)
const TABLE_ID = new RegExp(`^${id('tbl')}$`)
const RECORD_ID = new RegExp(`^${id('rec')}$`)
const FIELD_ID = new RegExp(`^${id('fld')}$`)

/**
 * Airtable has no cross-base search, so a search lists bases, reads each one's schema and filters
 * tables by formula, all within one query's request budget, which the bases split evenly.
 */
const MAX_BASES = 7
/** Table searches every base gets when {@link MAX_BASES} bases share one query's budget. */
const MIN_TABLES_PER_BASE = Math.floor((NATIVE_SEARCH_REQUEST_BUDGET - 1 - MAX_BASES) / MAX_BASES)
/** One query's table searches in one base: 2.5 seconds at the base's paced rate. */
const MAX_TABLES_PER_BASE = 10
/**
 * Table searches one base serves across every native query of a search, which share its pace:
 * 6 seconds, inside an account's deadline. A table-scoped query is one request and not counted.
 */
const MAX_TABLES_PER_BASE_PER_SEARCH = 24
const MAX_RECORDS_PER_TABLE = 20
const MAX_PAGE_SIZE = 100
const MAX_SEARCH_FIELDS = 20
const MAX_TERMS = 6
const MAX_RECORD_TEXT = 120_000
/** Airtable allows 5 requests per second per base; one search stays under it. */
const BASE_REQUESTS_PER_SECOND = 4
/** Airtable says to wait 30 seconds after a 429 and documents no Retry-After header. */
const RATE_LIMIT_WAIT_SECONDS = 30
const REQUIRED_SCOPES = ['data.records:read', 'schema.bases:read']
/** Base permission levels that read records; `none`, `interfaceOnly` and `permissionSetOnly` may not. */
const RECORD_READING_LEVELS = new Set(['read', 'comment', 'edit', 'create'])

/** Field types whose cell value a formula reads as the text the member sees. */
const TEXT_FIELD_TYPES = new Set([
  'singleLineText',
  'multilineText',
  'richText',
  'email',
  'url',
  'phoneNumber',
  'singleSelect',
])

const GUIDANCE = `Airtable has no cross-base search: Sim matches every query word, case-insensitively, against up to ${MAX_SEARCH_FIELDS} text fields per table in the first ${MAX_BASES} readable bases Airtable lists, at least ${MIN_TABLES_PER_BASE} tables per base and up to ${MAX_TABLES_PER_BASE} when fewer bases are granted, returning up to ${MAX_RECORDS_PER_TABLE} records per table; all queries of one search share ${MAX_TABLES_PER_BASE_PER_SEARCH} table searches per base. Set project to a base ID (appXXX, up to ${MAX_TABLES_PER_BASE} tables) or a table (appXXX/tblXXX) to search further; only a table search continues with a cursor. No date filters: records carry no modification time.`

interface AirtableTable {
  id: string
  name: string
  primaryFieldId?: string
  primaryFieldName?: string
  searchFieldIds: string[]
  /** More text fields exist than a search formula checks. */
  fieldsClipped: boolean
}

/** A base, and optionally one of its tables, from `appXXX` or `appXXX/tblXXX`. */
function parseBaseTable(value: string): { base: string; table?: string } | undefined {
  const [, base, table] = BASE_TABLE.exec(value) ?? []
  return base ? { base, ...(table ? { table } : {}) } : undefined
}

/** The record an `airtable.com/appXXX/tblXXX[/viwXXX]/recXXX` link names. */
export function airtableRecordReference(
  path: string
): Pick<NativeDocument, 'id' | 'container' | 'kind'> | undefined {
  const [, base, table, record] = RECORD_PATH.exec(path) ?? []
  return base && table && record
    ? { id: record, container: `${base}/${table}`, kind: 'record' }
    : undefined
}

/**
 * One base within one session: memoizes its schema, paces its requests to at most 4 started per
 * rolling second across every native query sharing the client, and splits its table searches
 * between those queries. After a 429 nothing more is sent to the base.
 */
class BaseState {
  tables?: Promise<AirtableTable[]>
  /** Table searches still open to this search's queries; see {@link MAX_TABLES_PER_BASE_PER_SEARCH}. */
  unclaimedTables = MAX_TABLES_PER_BASE_PER_SEARCH
  private rateLimited?: NativeSearchError
  private starts: number[] = []
  private admissions: Promise<void> = Promise.resolve()

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    // Admissions run one at a time, so only the next request in line waits for a slot.
    const admitted = this.admissions.then(() => this.admit(signal))
    this.admissions = admitted.catch(() => undefined)
    await admitted
    try {
      return await work()
    } catch (error) {
      if (error instanceof NativeSearchError && isAirtableRateLimit(error))
        this.rateLimited ??= error
      throw error
    }
  }

  private async admit(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (this.rateLimited) throw this.rateLimited
      signal?.throwIfAborted()
      const now = Date.now()
      this.starts = this.starts.filter((start) => now - start < 1000)
      if (this.starts.length < BASE_REQUESTS_PER_SECOND) {
        this.starts.push(now)
        return
      }
      await interruptibleSleep(1000 - (now - (this.starts[0] ?? now)), signal)
    }
  }
}

/** Airtable's own 429, as opposed to Sim's outbound admission throttle, which passes through. */
function isAirtableRateLimit(error: NativeSearchError): boolean {
  return error.status === 'rate_limited' && error.httpStatus === 429
}

/** Keyed on the session's client, which every native query of one account search shares. */
const sessions = new WeakMap<NativeClient, Map<string, BaseState>>()

function baseState(client: NativeClient, base: string): BaseState {
  let bases = sessions.get(client)
  if (!bases) {
    bases = new Map()
    sessions.set(client, bases)
  }
  let state = bases.get(base)
  if (!state) {
    state = new BaseState()
    bases.set(base, state)
  }
  return state
}

type AirtableRequest = Parameters<NativeClient['json']>[1] & {
  /** The 422 message, which depends on what the request sent. */
  rejection?: string
  /** Treats a 403 as a missing grant: a request that names no base or table cannot be missing one. */
  forbiddenMeansReconnect?: true
}

/** Maps Airtable's HTTP failures to what the member can do about them. */
async function airtableJson(
  client: NativeClient,
  path: string,
  options?: AirtableRequest
): Promise<Record<string, unknown>> {
  const { rejection, forbiddenMeansReconnect, ...request } = options ?? {}
  try {
    return object(await client.json(path, request))
  } catch (error) {
    if (!(error instanceof NativeSearchError)) throw error
    const remap = (status: NativeSearchError['status'], message: string, retry?: number) =>
      new NativeSearchError(status, message, retry, error.httpStatus, error.diagnosticCode)
    if (isAirtableRateLimit(error))
      throw remap(
        'rate_limited',
        'Airtable rate limit reached (5 requests per second per base). Try again in 30 seconds.',
        error.retryAfterSeconds ?? RATE_LIMIT_WAIT_SECONDS
      )
    if (error.httpStatus === 401 || (error.httpStatus === 403 && forbiddenMeansReconnect))
      throw remap('reconnect', 'Airtable denied access. Reconnect your Airtable account.')
    // Airtable answers 403 both for a missing model and for one the token was not granted.
    if (error.httpStatus === 403 || error.httpStatus === 404)
      throw remap(
        'unavailable',
        'Airtable could not find this base, table or record, or it is no longer shared with you.'
      )
    if (error.httpStatus === 422)
      throw remap('unavailable', rejection ?? 'Airtable rejected this request (422).')
    throw error
  }
}

/** A request to one base, paced by {@link BaseState}. */
function baseJson(
  client: NativeClient,
  base: string,
  path: string,
  options?: AirtableRequest
): Promise<Record<string, unknown>> {
  return baseState(client, base).run(() => airtableJson(client, path, options), options?.signal)
}

function tableSchema(table: Record<string, unknown>): AirtableTable[] {
  const tableId = string(table.id)
  if (!TABLE_ID.test(tableId)) return []
  const fields = array(table.fields)
  const primary = fields.find((field) => string(field.id) === string(table.primaryFieldId))
  const searchable = fields
    .filter((field) => TEXT_FIELD_TYPES.has(string(field.type)))
    .map((field) => string(field.id))
    .filter((fieldId) => FIELD_ID.test(fieldId))
  const primaryFieldId = string(primary?.id)
  return [
    {
      id: tableId,
      name: string(table.name),
      primaryFieldId: FIELD_ID.test(primaryFieldId) ? primaryFieldId : undefined,
      primaryFieldName: string(primary?.name) || undefined,
      searchFieldIds: searchable.slice(0, MAX_SEARCH_FIELDS),
      fieldsClipped: searchable.length > MAX_SEARCH_FIELDS,
    },
  ]
}

const isSearchable = (table: AirtableTable) => table.searchFieldIds.length > 0

/** A base's tables with the fields a search formula can check; one request per base per session. */
function baseTables(
  client: NativeClient,
  base: string,
  signal?: AbortSignal
): Promise<AirtableTable[]> {
  const state = baseState(client, base)
  if (!state.tables) {
    const tables = baseJson(client, base, `/v0/meta/bases/${base}/tables`, { signal }).then(
      (schema) => {
        if (!Array.isArray(schema.tables))
          throw new NativeSearchError(
            'unavailable',
            'Airtable returned an unsupported base schema.'
          )
        return array(schema.tables).flatMap(tableSchema)
      }
    )
    // A rate limit already stops the base; any other failure may pass on a later query's retry.
    tables.catch((error: unknown) => {
      if (!(error instanceof NativeSearchError && error.status === 'rate_limited'))
        state.tables = undefined
    })
    state.tables = tables
  }
  return state.tables
}

/**
 * Keeps a record when every term occurs in at least one searchable field, named by field ID.
 * `&""` turns an empty cell into text, so FIND returns 0 rather than an error that would drop the
 * whole record.
 */
function searchFormula(terms: readonly string[], fieldIds: readonly string[]): string {
  const clauses = terms.map((term) => {
    // queryTerms already removed these; never let a term close the string literal.
    const literal = `"${term.replace(/["\\]/g, '')}"`
    return `OR(${fieldIds.map((field) => `FIND(${literal}, LOWER({${field}}&""))`).join(', ')})`
  })
  return `AND(${clauses.join(', ')})`
}

/**
 * The query's words, matched literally: quotes, grouping, `|`, backslashes and other operator
 * punctuation become spaces, excluded words and bare AND/OR go, and so do stopwords.
 */
function queryTerms(input: NativeSearchInput): { terms: string[]; clipped: boolean } {
  const text = nativeText(input)
    .replace(/[\p{Cc}"()|\\{}[\]<>*~^]/gu, ' ')
    // An excluded word cannot be a required one, so `-word` and `NOT word` drop it entirely.
    .replace(/(^|\s)(?:-\S*|NOT\s+\S+)/g, '$1')
    .replace(/(^|\s)(?:AND|OR)(?=\s|$)/g, '$1')
  const terms = [...new Set(significantTerms(text, 2).map((term) => term.toLowerCase()))]
  return { terms: terms.slice(0, MAX_TERMS), clipped: terms.length > MAX_TERMS }
}

function recordDocument(
  row: Record<string, unknown>,
  base: string,
  table: AirtableTable
): NativeDocument | undefined {
  const recordId = string(row.id)
  if (!RECORD_ID.test(recordId)) return undefined
  const fields = object(row.fields)
  const created = string(row.createdTime)
  return {
    id: recordId,
    kind: 'record',
    container: `${base}/${table.id}`,
    containerName: table.name || undefined,
    containerUrl: `https://airtable.com/${base}/${table.id}`,
    title: extractTitle(fields, table.primaryFieldName),
    url: `https://airtable.com/${base}/${table.id}/${recordId}`,
    content: [
      truncate(recordToPlainText(fields), MAX_RECORD_TEXT, '\n[Record text truncated]'),
      created && `Created: ${created}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  }
}

async function searchTable(
  client: NativeClient,
  base: string,
  table: AirtableTable,
  terms: readonly string[],
  pageSize: number,
  signal?: AbortSignal,
  offset?: string
): Promise<NativePage> {
  const name = table.name || table.id
  if (!table.searchFieldIds.length)
    return { documents: [], partial: true, message: `${name} has no text fields to search.` }
  const response = await baseJson(client, base, `/v0/${base}/${table.id}/listRecords`, {
    body: {
      filterByFormula: searchFormula(terms, table.searchFieldIds),
      // Only the searched fields and the title, so a wide table's other cells stay unread.
      fields: [
        ...new Set([
          ...table.searchFieldIds,
          ...(table.primaryFieldId ? [table.primaryFieldId] : []),
        ]),
      ],
      pageSize,
      ...(offset ? { offset } : {}),
    },
    signal,
    rejection: offset
      ? 'The Airtable cursor expired; search the table again without a cursor.'
      : `Airtable rejected the search for ${name}.`,
  })
  if (!Array.isArray(response.records))
    throw new NativeSearchError('unavailable', 'Airtable returned an unsupported record list.')
  const rows = array(response.records).slice(0, pageSize)
  const documents = rows.flatMap((row) => {
    const document = recordDocument(row, base, table)
    return document ? [document] : []
  })
  const next = string(response.offset)
  return {
    documents,
    nextCursor: next || undefined,
    hasMore: Boolean(next),
    partial: table.fieldsClipped || documents.length < rows.length,
    message: joinMessages([
      next ? `More records in ${name} match.` : undefined,
      table.fieldsClipped
        ? `Only the first ${MAX_SEARCH_FIELDS} text fields of ${name} were searched.`
        : undefined,
    ]),
  }
}

/**
 * Searches up to `share` of a base's tables, starting once its own schema arrives, so a slow base
 * delays only itself. The tables come out of the base's allowance for the whole search.
 */
async function searchBase(
  client: NativeClient,
  base: string,
  share: number,
  terms: readonly string[],
  pageSize: number,
  signal?: AbortSignal
): Promise<NativePage> {
  const tables = await baseTables(client, base, signal)
  const searchable = tables.filter(isSearchable)
  const unsearchable = tables.length - searchable.length
  const state = baseState(client, base)
  const wanted = Math.min(share, searchable.length)
  const claimed = Math.min(wanted, state.unclaimedTables)
  state.unclaimedTables -= claimed
  const page = await collectNativePages(
    searchable
      .slice(0, claimed)
      .map((table) => searchTable(client, base, table, terms, pageSize, signal)),
    ''
  )
  const clipped = searchable.length > claimed
  return {
    documents: page.documents,
    hasMore: page.hasMore,
    // A table's cursor cannot continue a search across tables, so more matches only make it partial.
    partial: page.partial || page.hasMore || clipped || unsearchable > 0,
    message: joinMessages([
      page.message,
      clipped
        ? `Only ${claimed} of ${searchable.length} tables in base ${base} were searched.`
        : undefined,
      claimed < wanted
        ? `Other queries in this search used the rest of base ${base}'s ${MAX_TABLES_PER_BASE_PER_SEARCH} table searches.`
        : undefined,
      unsearchable
        ? `${unsearchable} tables in base ${base} have no text fields to search.`
        : undefined,
    ]),
  }
}

/** The bases the member granted that can read records, as Airtable lists them, capped. */
async function grantedBases(client: NativeClient): Promise<{ bases: string[]; clipped: boolean }> {
  const response = await airtableJson(client, '/v0/meta/bases', {
    memo: true,
    forbiddenMeansReconnect: true,
  })
  if (!Array.isArray(response.bases))
    throw new NativeSearchError('unavailable', 'Airtable returned an unsupported base list.')
  const bases = array(response.bases)
    .filter((base) => RECORD_READING_LEVELS.has(string(base.permissionLevel)))
    .map((base) => string(base.id))
    .filter((baseId) => BASE_ID.test(baseId))
  return {
    bases: bases.slice(0, MAX_BASES),
    clipped: bases.length > MAX_BASES || Boolean(string(response.offset)),
  }
}

/** Searches the member's readable bases, or one base or table, for records holding every query word. */
export async function searchAirtable(
  client: NativeClient,
  input: NativeSearchInput
): Promise<NativePage> {
  if (input.scopes.length && REQUIRED_SCOPES.some((scope) => !input.scopes.includes(scope)))
    throw new NativeSearchError(
      'reconnect',
      'Reconnect your Airtable account to grant permission to read bases and records.'
    )
  if (hasDateBounds(input.filters) || dateSortDirection(input.filters))
    throw new NativeSearchError(
      'unavailable',
      'Airtable records carry no modification time, so Airtable search does not support date filters or newest/oldest sorting.'
    )
  const project = input.native?.project?.trim()
  const scope = project ? parseBaseTable(project) : undefined
  if (project && !scope)
    throw new NativeSearchError(
      'unavailable',
      'Airtable project scope takes a base ID (appXXXXXXXXXXXXXX) or a base and table (appXXXXXXXXXXXXXX/tblXXXXXXXXXXXXXX).'
    )
  const cursor = input.native?.cursor
  if (cursor && !scope?.table)
    throw new NativeSearchError(
      'unavailable',
      'Only a single-table Airtable search continues with a cursor; set project to appXXX/tblXXX.'
    )
  const { terms, clipped: termsClipped } = queryTerms(input)
  if (!terms.length)
    throw new NativeSearchError(
      'unavailable',
      'Airtable search needs keywords: Airtable cannot list records across bases without them.'
    )

  const page = scope?.table
    ? await searchOneTable(client, input, scope.base, scope.table, terms, cursor)
    : await searchBases(client, input, terms, scope?.base)
  return {
    ...page,
    partial: page.partial || termsClipped,
    message: joinMessages([
      page.message,
      termsClipped ? `Only the first ${MAX_TERMS} query words were matched.` : undefined,
    ]),
  }
}

async function searchOneTable(
  client: NativeClient,
  input: NativeSearchInput,
  base: string,
  tableId: string,
  terms: readonly string[],
  cursor?: string
): Promise<NativePage> {
  const table = (await baseTables(client, base, input.signal)).find((item) => item.id === tableId)
  if (!table)
    throw new NativeSearchError(
      'unavailable',
      'Airtable could not find this table in the base, or it is no longer shared with you.'
    )
  const page = await searchTable(
    client,
    base,
    table,
    terms,
    Math.min(input.limit, MAX_PAGE_SIZE),
    input.signal,
    cursor
  )
  return { ...page, message: joinMessages([GUIDANCE, page.message]) }
}

async function searchBases(
  client: NativeClient,
  input: NativeSearchInput,
  terms: readonly string[],
  scopedBase?: string
): Promise<NativePage> {
  const { bases, clipped: basesClipped } = scopedBase
    ? { bases: [scopedBase], clipped: false }
    : await grantedBases(client)
  // Each base's even share of what the base list and schemas leave of one query's budget.
  const spare = NATIVE_SEARCH_REQUEST_BUDGET - (scopedBase ? 0 : 1) - bases.length
  const share = Math.min(MAX_TABLES_PER_BASE, Math.floor(spare / Math.max(1, bases.length)))
  const pageSize = Math.min(input.limit, MAX_RECORDS_PER_TABLE)
  const result = await collectNativePages(
    bases.map((base) => searchBase(client, base, share, terms, pageSize, input.signal)),
    GUIDANCE
  )
  const documents = result.documents.slice(0, input.limit)
  const clipped = result.documents.length > documents.length
  return {
    documents,
    hasMore: result.hasMore || clipped,
    partial: result.partial || basesClipped || clipped,
    message: joinMessages([
      result.message,
      basesClipped ? `Only the first ${MAX_BASES} readable bases were searched.` : undefined,
    ]),
  }
}

/** Re-reads the exact record under the member's token; a different record is never returned. */
export async function readAirtable(
  client: NativeClient,
  reference: Pick<NativeDocument, 'id' | 'container'>,
  options?: Pick<NativeReadOptions, 'signal'>
): Promise<NativeDocument> {
  const scope = parseBaseTable(reference.container ?? '')
  if (!scope?.table || !RECORD_ID.test(reference.id))
    throw new NativeSearchError('unavailable', 'Invalid Airtable record reference.')
  const { base, table } = scope
  const [tables, record] = await Promise.all([
    baseTables(client, base, options?.signal),
    baseJson(client, base, `/v0/${base}/${table}/${reference.id}`, { signal: options?.signal }),
  ])
  const schema = tables.find((item) => item.id === table)
  if (!schema || string(record.id) !== reference.id)
    throw new NativeSearchError(
      'unavailable',
      'Airtable record identity changed or is no longer readable.'
    )
  const document = recordDocument(record, base, schema)
  if (!document)
    throw new NativeSearchError('unavailable', 'Airtable returned an unsupported record format.')
  return document
}
