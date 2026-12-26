import { isRecordLike, toRecord } from '@sim/utils/object'
import { truncate } from '@sim/utils/string'
import type {
  CustomSearchRecordType,
  CustomSearchResults,
  CustomSearchSetup,
} from '@/lib/api/contracts/custom-search-setup'
import { waitWithAbort } from '@/lib/core/utils/concurrency'
import { fillTemplate, placeholders, readField, readPath } from '@/lib/custom-mcp/search-template'
import { nativeText } from '@/lib/knowledge/live/dates'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { collectNativePages } from '@/lib/knowledge/live/pages'
import type { NativeDocument, NativePage, NativeSearchInput } from '@/lib/knowledge/live/types'
import { liveContributor } from '@/lib/knowledge/live/types'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'
import { queryRelevance } from '@/lib/knowledge/search/text-match'

/** Calls one tool of the source with the person's own account and returns its parsed answer. */
export type CustomSearchCall = (
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<unknown>

/** Why a saved setup no longer fits its source. Outages, limits and refusals are never this. */
export type CustomSearchProblem = 'input_rejected' | 'result_fields_missing'

const MAX_READ_CHARACTERS = 512 * 1024
const MAX_REFERENCE_CHARACTERS = 1000
const SECRET_PARAMETER = /(^|[_-])(token|secret|password|signature|sig|apikey|api[_-]key)$/i

/** The setup reads a field the source did not return. */
class MissingFieldsError extends NativeSearchError {
  constructor(message: string) {
    super('unavailable', message, undefined, undefined, 'provider_validation')
  }
}

function customSearchProblem(error: unknown): CustomSearchProblem | undefined {
  if (error instanceof MissingFieldsError) return 'result_fields_missing'
  return error instanceof NativeSearchError && error.diagnosticCode === 'mcp_schema_incompatible'
    ? 'input_rejected'
    : undefined
}

/** The values of a result that opening it needs, which its reference carries. */
function openingFields({ read }: CustomSearchRecordType): string[] {
  const names = placeholders([read.arguments, read.title, read.url, read.modifiedAt, read.startsAt])
    .map(({ name }) => name)
    .filter((name) => name.startsWith('record.'))
  return [...new Set(names)].map((name) => name.slice('record.'.length))
}

function allowedLink(url: string | undefined, hosts: readonly string[]): string | undefined {
  if (!url || !isKnowledgeSourceUrl(url)) return undefined
  const { protocol, hostname, searchParams } = new URL(url)
  return protocol === 'https:' &&
    hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)) &&
    ![...searchParams.keys()].some((name) => SECRET_PARAMETER.test(name))
    ? url
    : undefined
}

function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined
  /** Epoch seconds and milliseconds, which date parsing would misread or refuse. */
  const date = /^\d{9,13}(\.\d+)?$/.test(value)
    ? new Date(Number(value) * (Number(value) < 1e11 ? 1000 : 1))
    : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function hitsOf(payload: unknown, results: CustomSearchResults): unknown[] {
  let hits = readPath(payload, results.hits)
  if (typeof hits === 'string') {
    try {
      hits = JSON.parse(hits)
    } catch {}
  }
  if (Array.isArray(hits)) return hits
  /** Servers leave an empty list out, so it is a changed shape only when the results moved. */
  const moved =
    Array.isArray(payload) ||
    (isRecordLike(payload) &&
      Object.values(payload).some((value) => Array.isArray(value) && value.some(isRecordLike)))
  if (moved) throw new MissingFieldsError('The results are not where the setup reads them.')
  if (
    isRecordLike(payload) &&
    typeof payload.text === 'string' &&
    Object.keys(payload).length === 1
  )
    throw new NativeSearchError('unavailable', 'The answer was text that has no separate results.')
  return []
}

function documentsOf(
  payload: unknown,
  results: CustomSearchResults,
  type: CustomSearchRecordType,
  setup: CustomSearchSetup
): { documents: NativeDocument[]; dropped: number } {
  const hits = hitsOf(payload, results)
  const { keepOnly } = results
  const kept = keepOnly
    ? hits.filter((hit) => readPath(hit, keepOnly.field) === keepOnly.equals)
    : hits
  const fields = openingFields(type)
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
    fields.forEach((field, index) => {
      if (opening[index] === undefined) missing.add(field)
    })
    if (!title || !url || opening.includes(undefined) || id.length > MAX_REFERENCE_CHARACTERS)
      return []
    const author = readField(results.author, lookup)
    return [
      {
        id,
        kind: type.name,
        title,
        url,
        content: readField(results.snippet, lookup) ?? '',
        modifiedAt: isoDate(readField(results.modifiedAt, lookup)),
        eventStartAt: isoDate(readField(results.startsAt, lookup)),
        author,
        contributors: author
          ? liveContributor('author', { name: author, email: author })
          : undefined,
      },
    ]
  })
  if (kept.length && !documents.length)
    throw new MissingFieldsError(`The results are missing ${[...missing].join(', ')}.`)
  return { documents, dropped: kept.length - documents.length }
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

type Step = Pick<CustomSearchRecordType['searches'][number], 'tool' | 'arguments' | 'results'> & {
  ranked?: boolean
}

async function runStep(
  setup: CustomSearchSetup,
  type: CustomSearchRecordType,
  step: Step,
  call: CustomSearchCall,
  input: NativeSearchInput,
  signal: AbortSignal,
  onProblem: ((problem: CustomSearchProblem) => void) | undefined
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
    const payload = await waitWithAbort(call(step.tool, toRecord(args), signal), signal)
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
    const pages = placeholders(step.arguments).some(({ name }) => name === 'cursor')
    return {
      documents: ranked.slice(0, input.limit),
      /** Results past the limit sit on this page, so a cursor would skip them. */
      ...(more && pages && documents.length <= input.limit
        ? { nextCursor: JSON.stringify(next) }
        : { hasMore: more || documents.length > input.limit }),
      ...(dropped
        ? {
            partial: true,
            message: `${type.name}: some results had no title or link and were left out.`,
          }
        : {}),
    }
  } catch (error) {
    const problem = customSearchProblem(error)
    if (problem) onProblem?.(problem)
    if (signal.aborted && !(error instanceof NativeSearchError))
      throw new NativeSearchError('timeout', `${type.name}: this search took too long.`)
    throw named(type, error)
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
  const run = ({ type, step }: (typeof steps)[number]) =>
    runStep(setup, type, step, call, search, signal, onProblem)
  /** Merging drops the cursor, so a single search keeps its own page. */
  const page = steps.length === 1 ? await run(first) : await collectNativePages(steps.map(run), '')
  const seen = new Set<string>()
  return {
    ...page,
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

/** Opens a result from its reference. */
export async function readCustomSource(input: {
  setup: CustomSearchSetup
  call: CustomSearchCall
  reference: Pick<NativeDocument, 'id' | 'kind'>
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
    if (!title || !url)
      throw new MissingFieldsError(
        `The opened record is missing ${[...(title ? [] : ['a title']), ...(url ? [] : ['an allowed link'])].join(' and ')}.`
      )
    const parts = (type.read.content ?? ['']).flatMap((path) => {
      const value = readPath(payload, path)
      if (value === undefined || value === '') return []
      const text = typeof value === 'string' ? value : JSON.stringify(withoutBlanks(value), null, 2)
      return [path ? `${path}: ${text}` : text]
    })
    const content = parts.join('\n\n')
    if (!content) throw new MissingFieldsError('The opened record has no text.')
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
