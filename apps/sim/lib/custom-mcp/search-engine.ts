import { isRecordLike, toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import type {
  CustomSearchProblem,
  CustomSearchRecordType,
  CustomSearchResults,
  CustomSearchSetup,
} from '@/lib/api/contracts/custom-search-setup'
import { isSensitiveKey } from '@/lib/core/security/redaction'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import {
  fieldPaths,
  fillTemplate,
  lacksPath,
  placeholders,
  readField,
  readPath,
  unfilled,
} from '@/lib/custom-mcp/search-template'
import { toDate } from '@/lib/knowledge/connectors/source-modified-at'
import { nativeText } from '@/lib/knowledge/live/dates'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { collectNativePages, joinMessages } from '@/lib/knowledge/live/pages'
import type { NativeDocument, NativePage, NativeSearchInput } from '@/lib/knowledge/live/types'
import { liveContributor } from '@/lib/knowledge/live/types'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'
import { queryRelevance } from '@/lib/knowledge/search/text-match'

/**
 * Calls one tool of the source with the person's own account and returns its parsed answer.
 * `ordinary` is the same call with ordinary words, which tells a query the tool does not take from
 * a tool that no longer takes the setup's calls.
 */
export type CustomSearchCall = (
  tool: string,
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal; ordinary?: Record<string, unknown> }
) => Promise<unknown>

/** Words a search tool takes, used to check a setup without a person's own. */
export const ORDINARY_QUERY = 'example'
const MAX_READ_CHARACTERS = 512 * 1024
const MAX_REFERENCE_CHARACTERS = 1000
/** What a signed continuation has room for. */
const MAX_CURSOR_BYTES = 2048
const SERVER_MESSAGE_CHARACTERS = 1000
const SIGNATURE_PARAMETER = /(^|[_-])(signature|sig)$/i
/** A user name, password or token written before the host, as in `https://token@host`. */
const SIGN_IN_BEFORE_HOST = /^[^/]*\/\/[^/?#]*@/
/** Runs to where the next link starts, since brackets and quotes can be part of a link. */
const LINK_IN_TEXT = /https?:\/\/(?:(?!https?:\/\/)[^\s"<>\\])+/gi

/** The setup reads a field the source did not return. */
class MissingFieldsError extends NativeSearchError {
  constructor(message: string) {
    super('unavailable', message)
  }
}

function customSearchProblem(error: unknown): CustomSearchProblem | undefined {
  if (error instanceof MissingFieldsError) return 'result_fields_missing'
  return error instanceof NativeSearchError && error.diagnosticCode === 'mcp_schema_incompatible'
    ? 'input_rejected'
    : undefined
}

function recordFields(templates: unknown): string[] {
  const names = placeholders(templates)
    .map(({ name }) => name)
    .filter((name) => name.startsWith('record.'))
  return [...new Set(names)].map((name) => name.slice('record.'.length))
}

/** The values of a result that opening it uses, which its reference carries. Dates may be blank. */
function openingFields({ read }: CustomSearchRecordType): string[] {
  return recordFields([read.arguments, read.title, read.url, read.modifiedAt, read.startsAt])
}

/**
 * Whether the link itself lets whoever holds it in, such as a signed download. It reads parameters
 * without parsing the link, so a malformed one is checked too, and reads them in the fragment, where
 * some apps keep their route.
 */
function carriesAccess(link: string): boolean {
  if (SIGN_IN_BEFORE_HOST.test(link)) return true
  const [, ...parts] = link.replaceAll('&amp;', '&').split(/[?#]/)
  return [...new URLSearchParams(parts.join('&'))].some(
    ([name, value]) => value && (isSensitiveKey(name) || SIGNATURE_PARAMETER.test(name))
  )
}

function allowedLink(url: string | undefined, hosts: readonly string[]): string | undefined {
  if (!url || !isKnowledgeSourceUrl(url)) return undefined
  const link = new URL(url)
  return link.protocol === 'https:' &&
    hosts.some((host) => link.hostname === host || link.hostname.endsWith(`.${host}`)) &&
    !carriesAccess(url)
    ? url
    : undefined
}

/** Takes out links that let anyone who holds them in, which some servers put in a record's text. */
export function withoutAccessLinks(text: string): string {
  return text.replace(LINK_IN_TEXT, (link) => {
    if (!carriesAccess(link)) return link
    const [after = ''] = /[)\]'.,;]*$/.exec(link) ?? []
    return `[private link removed]${after}`
  })
}

function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined
  /** Epoch seconds and milliseconds, which date parsing would misread or refuse. */
  return toDate(/^\d{9,13}(\.\d+)?$/.test(value) ? Number(value) : value)?.toISOString()
}

const unreadable = (message: string) => new NativeSearchError('unavailable', message)

/** Whether these look like the setup's results. */
function holdResults(value: unknown, results: CustomSearchResults): value is unknown[] {
  return (
    Array.isArray(value) &&
    value.some((item) =>
      [results.title, results.url].every((field) =>
        readField(field, (path) => readPath(item, path))
      )
    )
  )
}

const RESULTS_MOVED = 'The results are not where the setup reads them.'

function hitsOf(payload: unknown, results: CustomSearchResults): unknown[] {
  let hits = readPath(payload, results.hits)
  if (typeof hits === 'string') {
    try {
      hits = JSON.parse(hits)
    } catch {}
  }
  if (Array.isArray(hits) && hits.length) return hits
  if (isRecordLike(payload) && payload.error && !holdResults([payload], results))
    throw new NativeSearchError(
      'unavailable',
      'The source answered with an error.',
      undefined,
      undefined,
      'mcp_tool_error',
      [truncate(JSON.stringify(payload.error), SERVER_MESSAGE_CHARACTERS)]
    )
  if (Array.isArray(hits)) return hits
  const beside = readPath(payload, results.hits.split('.').slice(0, -1).join('.'))
  const lists = [payload, beside].flatMap((value) => [
    value,
    ...(isRecordLike(value) ? Object.values(value) : []),
  ])
  /** Servers leave an empty list out, so a missing one is a change only when the results moved. */
  if (lists.some((list) => holdResults(list, results))) throw new MissingFieldsError(RESULTS_MOVED)
  if (
    isRecordLike(payload) &&
    typeof payload.text === 'string' &&
    Object.keys(payload).length === 1
  )
    throw unreadable('The answer was text that has no separate results.')
  /** A server that sends one text block per record sends a lone record on its own. */
  if (!results.hits) return holdResults([payload], results) ? [payload] : []
  if (isRecordLike(hits) && Object.keys(hits).length) throw new MissingFieldsError(RESULTS_MOVED)
  if (hits) throw unreadable(RESULTS_MOVED)
  return []
}

function documentsOf(
  payload: unknown,
  results: CustomSearchResults,
  type: CustomSearchRecordType,
  setup: CustomSearchSetup
): { documents: NativeDocument[]; dropped?: string } {
  const hits = hitsOf(payload, results)
  const { keepOnly } = results
  const kept = keepOnly
    ? hits.filter((hit) => readPath(hit, keepOnly.field) === keepOnly.equals)
    : hits
  if (keepOnly && hits.length > 1 && hits.every((hit) => lacksPath(hit, keepOnly.field)))
    throw new MissingFieldsError(`The results are missing ${keepOnly.field}.`)
  const fields = openingFields(type)
  const required = recordFields([type.read.arguments, type.read.title, type.read.url])
  const missing = new Set<string>()
  const documents = kept.flatMap((hit): NativeDocument[] => {
    const lookup = (path: string) => readPath(hit, path)
    const title = readField(results.title, lookup)
    const link = readField(results.url, lookup)
    const url = allowedLink(link, setup.linkHosts)
    const opening = fields.map(lookup)
    const id = JSON.stringify(opening)
    if (!title) missing.add(`title (${results.title})`)
    if (!link) missing.add(`url (${results.url})`)
    else if (!url) missing.add(`a safe link on ${setup.linkHosts.join(' or ')}`)
    /** A blank value, or one its format cannot read, leaves nothing to open the record with. */
    const unopenable = unfilled([type.read.arguments, type.read.title, type.read.url], (name) =>
      lookup(name.slice('record.'.length))
    ).flatMap((name) => (name.startsWith('record.') ? [name.slice('record.'.length)] : []))
    for (const field of unopenable) missing.add(field)
    if (id.length > MAX_REFERENCE_CHARACTERS) missing.add('a short value to open them with')
    if (!title || !url || unopenable.length || id.length > MAX_REFERENCE_CHARACTERS) return []
    const author = readField(results.author, lookup)
    return [
      {
        id,
        kind: type.name,
        title,
        url,
        content: withoutAccessLinks(readField(results.snippet, lookup) ?? ''),
        modifiedAt: isoDate(readField(results.modifiedAt, lookup)),
        eventStartAt: isoDate(readField(results.startsAt, lookup)),
        author,
        contributors: author
          ? liveContributor('author', { name: author, email: author })
          : undefined,
      },
    ]
  })
  if (!missing.size) return { documents }
  if (documents.length)
    return { documents, dropped: 'Some results had no title or link and were left out.' }
  const message = `The results are missing ${[...missing].join(', ')}.`
  /** One incomplete record says nothing about the rest; several without the field do. */
  const needed = [...fieldPaths(results.title), ...fieldPaths(results.url), ...required]
  if (kept.length > 1 && needed.some((path) => kept.every((hit) => lacksPath(hit, path))))
    throw new MissingFieldsError(message)
  return { documents, dropped: message }
}

function named(type: CustomSearchRecordType, error: unknown): unknown {
  if (!(error instanceof NativeSearchError)) return error
  return new NativeSearchError(
    error.status,
    `${type.name}: ${error.message}`,
    error.retryAfterSeconds,
    error.httpStatus,
    error.diagnosticCode,
    error.providerMessages
  )
}

const DATE_FILTERS = ['startDate', 'endDate', 'modifiedAfter', 'modifiedBefore'] as const

export type CustomSearchStep = Pick<
  CustomSearchRecordType['searches'][number],
  'tool' | 'arguments' | 'results'
> & {
  ranked?: boolean
}

/** Runs one search or list of a record type, saying what it left out or could not do. */
export async function runCustomSearchStep(
  setup: CustomSearchSetup,
  type: CustomSearchRecordType,
  step: CustomSearchStep,
  call: CustomSearchCall,
  input: NativeSearchInput,
  signal: AbortSignal,
  onProblem?: (problem: CustomSearchProblem) => void
): Promise<NativePage> {
  const { filters } = input
  const query = nativeText(input)
  const variables: Record<string, unknown> = {
    query,
    limit: input.limit,
    cursor: input.native?.cursor ? JSON.parse(input.native.cursor) : undefined,
    startDate: filters?.startDate,
    endDate: filters?.endDate,
    modifiedAfter: filters?.modifiedAfter,
    modifiedBefore: filters?.modifiedBefore,
  }
  try {
    const args = fillTemplate(step.arguments, (name) => variables[name])
    const ordinary = fillTemplate(step.arguments, (name) =>
      name === 'query' ? ORDINARY_QUERY : name === 'cursor' ? undefined : variables[name]
    )
    const payload = await waitWithAbort(
      call(step.tool, toRecord(args), { signal, ordinary: toRecord(ordinary) }),
      signal
    )
    const results = step.results ?? type.results
    const { documents, dropped } = documentsOf(payload, results, type, setup)
    const relevance = query && step.ranked === false ? queryRelevance(query) : undefined
    const ranked = relevance
      ? documents
          .map((document) => ({ document, score: relevance(document.title, document.content) }))
          .sort(({ score: a }, { score: b }) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])
          .map(({ document }) => document)
      : documents
    const next = results.nextCursor ? readPath(payload, results.nextCursor) : undefined
    const more = next !== undefined && next !== '' && next !== false
    const sent = new Set(placeholders(step.arguments).map(({ name }) => name))
    const cursor = JSON.stringify(next)
    const pages =
      sent.has('cursor') && more && Buffer.byteLength(JSON.stringify(cursor)) <= MAX_CURSOR_BYTES
    const undated = DATE_FILTERS.some((name) => filters?.[name] && !sent.has(name))
    const note = joinMessages([
      dropped,
      undated && documents.length
        ? 'This source cannot filter by date, so older matches may be missing.'
        : undefined,
    ])
    return {
      documents: ranked.slice(0, input.limit),
      /** Results past the limit sit on this page, so a cursor would skip them. */
      ...(pages && documents.length <= input.limit
        ? { nextCursor: cursor }
        : { hasMore: more || documents.length > input.limit }),
      ...(note ? { partial: true, message: note } : {}),
    }
  } catch (error) {
    const problem = customSearchProblem(error)
    if (problem) onProblem?.(problem)
    if (signal.aborted && !(error instanceof NativeSearchError))
      throw new NativeSearchError('timeout', 'This search took too long.')
    throw error
  }
}

/**
 * Runs every search the setup has for the request and returns one page: the first result of each
 * search, then the second of each. `signal` ends the searches early enough that finished ones are
 * still returned when another is slow.
 */
export async function searchCustomSource(input: {
  setup: CustomSearchSetup
  call: CustomSearchCall
  search: NativeSearchInput
  signal: AbortSignal
  onProblem?: (problem: CustomSearchProblem) => void
}): Promise<NativePage> {
  const { setup, call, search, signal, onProblem } = input
  const kind = search.native?.kind?.toLowerCase()
  const types = setup.recordTypes.filter(({ name }) => !kind || name.toLowerCase() === kind)
  if (!types.length)
    throw new NativeSearchError(
      'unavailable',
      `This source has no such kind. Use ${setup.recordTypes.map(({ name }) => name).join(', ')}.`
    )
  const steps = types.flatMap((type) =>
    (nativeText(search) ? type.searches : type.list ? [type.list] : []).map((step) => ({
      type,
      step,
    }))
  )
  const [first] = steps
  if (!first) throw new NativeSearchError('unavailable', 'This source needs words to search for.')
  if (search.native?.cursor && steps.length > 1)
    throw new NativeSearchError(
      'unavailable',
      'This cursor continues one kind. Name the kind it came from.'
    )
  const run = async ({ type, step }: (typeof steps)[number]) => {
    try {
      const page = await runCustomSearchStep(setup, type, step, call, search, signal, onProblem)
      return page.message ? { ...page, message: `${type.name}: ${page.message}` } : page
    } catch (error) {
      throw named(type, error)
    }
  }
  /** Merging drops the cursor, so a single search keeps its own page. */
  const page = steps.length === 1 ? await run(first) : await collectNativePages(steps.map(run), '')
  const needWords = nativeText(search) ? [] : types.filter(({ list }) => !list)
  const seen = new Set<string>()
  return {
    ...page,
    ...(needWords.length
      ? {
          partial: true,
          message: joinMessages([
            page.message,
            `${needWords.map(({ name }) => name).join(', ')}: enter words to search.`,
          ]),
        }
      : {}),
    documents: page.documents.filter(({ kind, id }) => {
      const key = JSON.stringify([kind, id])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }),
  }
}

/** Leaves out fields the source left blank, which can be most of a record. */
export function withoutBlanks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBlanks)
  if (!isRecordLike(value)) return value
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      item === null || item === '' || (Array.isArray(item) && !item.length)
        ? []
        : [[key, withoutBlanks(item)]]
    )
  )
}

/**
 * Opens a result from its reference. `needsText` refuses a record without the text the setup reads,
 * which a trial needs to know; a person opening a blank record gets its title.
 */
export async function readCustomSource(input: {
  setup: CustomSearchSetup
  call: CustomSearchCall
  reference: Pick<NativeDocument, 'id' | 'kind'>
  needsText?: boolean
  onProblem?: (problem: CustomSearchProblem) => void
}): Promise<NativeDocument> {
  const { setup, call, reference, onProblem } = input
  const type = setup.recordTypes.find(({ name }) => name === reference.kind)
  const fields = type ? openingFields(type) : []
  const values: unknown = JSON.parse(reference.id)
  if (!type || !Array.isArray(values) || values.length !== fields.length)
    throw new NativeSearchError('unavailable', 'This source’s Search changed. Search again.')
  const fromResult = new Map(fields.map((field, index) => [`record.${field}`, values[index]]))
  try {
    const args = fillTemplate(type.read.arguments, (name) => fromResult.get(name))
    const payload = await call(type.read.tool, toRecord(args))
    const lookup = (name: string) =>
      fromResult.has(name) ? fromResult.get(name) : readPath(payload, name)
    const title = readField(type.read.title, lookup)
    const url = allowedLink(readField(type.read.url, lookup), setup.linkHosts)
    /** One record without them says nothing about the rest, so this never blames the setup. */
    if (!title || !url)
      throw unreadable(
        `The opened record is missing ${[...(title ? [] : ['a title']), ...(url ? [] : ['an allowed link'])].join(' and ')}.`
      )
    const parts = (type.read.content ?? ['']).flatMap((path) => {
      const value = readPath(payload, path)
      if (value === undefined || value === '') return []
      const text = typeof value === 'string' ? value : JSON.stringify(withoutBlanks(value), null, 2)
      return [path ? `${path}: ${text}` : text]
    })
    if (!parts.length && input.needsText)
      throw unreadable(
        `The opened record has no text in ${(type.read.content ?? ['its answer']).join(', ')}.`
      )
    const content = withoutAccessLinks(parts.join('\n\n')) || title
    return {
      id: reference.id,
      kind: type.name,
      title,
      url,
      content: truncate(
        content,
        MAX_READ_CHARACTERS,
        '\n\n[Cut here because the record is too long.]'
      ),
      modifiedAt: isoDate(readField(type.read.modifiedAt, lookup)),
      eventStartAt: isoDate(readField(type.read.startsAt, lookup)),
    }
  } catch (error) {
    const problem = customSearchProblem(error)
    if (problem) onProblem?.(problem)
    throw error
  }
}
