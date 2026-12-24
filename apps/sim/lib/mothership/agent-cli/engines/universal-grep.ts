import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { escapeRegExp } from '@sim/utils/string'
import type { ReadFileTextResponse } from 'sim/embed'
import { listCatalogTools } from '@/lib/catalog/application/list-tools'
import { readBlockCatalog } from '@/lib/catalog/application/read-block-catalog'
import { recordContentUse } from '@/lib/content-use/record'
import { compileLinearRegex, isPlainText, literalRegex } from '@/lib/core/security/linear-regex'
import { enginePrincipal } from '@/lib/mothership/agent-cli/engine-principal'
import { CONTENT_SCAN_QUERY_PARAM } from '@/lib/mothership/agent-cli/file-read-transport'
import {
  type AgentCliEngine,
  agentCliFail,
  type AgentCliFlags,
  type AgentCliRuntime,
} from '@/lib/mothership/agent-cli/types'
import { buildIntegrationToolSchemas } from '@/lib/mothership/chat/payload'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { workspaceFileTextFormat } from '@/lib/workspace-files/text-format'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import { OPAQUE_RESOLVED_SECRET_REPLACEMENT } from '@/executor/utils/resolved-secret-matcher'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/**
 * `grep <pattern> [--scope a,b] [--in <world|id|name|world/id>] [-i] [-C n] [-A n] [-B n] [--count] [--limit n]` —
 * ONE search over the materialized text of every world the agent can see (18-agent-
 * surface.md A2). Each resource is rendered to pretty-printed JSON exactly as its
 * `get` command returns it, so a hit names the same path the model would read next:
 *   blocks/slack_v2.triggers[0].configFields.streamOutputs: {...}
 *
 * The VFS grep, with the corpus back — including component definitions, which no
 * list `--search` can see into. Knowledge stays with its semantic `knowledge search`.
 */

const SCOPES = [
  'workflows',
  'blocks',
  'tools',
  'tables',
  'files',
  'integrations',
  'skills',
  'custom-tools',
  'secrets',
  'credentials',
] as const
type Scope = (typeof SCOPES)[number]

const DEFAULT_MATCH_LIMIT = 100
const MAX_MATCH_LIMIT = 500
const MAX_LINE_CHARS = 2_000
const FETCH_CONCURRENCY = 8
/** Past any catalog's size: the use case builds the full list in memory and slices it. */
const CATALOG_ALL = 100_000
export const MAX_GREP_FILES = 300
const FILE_READ_CONCURRENCY = 5
export const MAX_GREP_BYTES_PER_FILE = 262_144
/** Bound scanning after materialization without charging backend read latency. */
const MAX_SCAN_TIME_MS = 5_000
const SCAN_YIELD_INTERVAL_MS = 10
/** `workflow:<uuid>` — a prefixed form no world or resource ever prints as its path. */
const PREFIX_SELECTOR = /^\w+:/
const PLATFORM_SCOPES: ReadonlySet<Scope> = new Set<Scope>(['blocks', 'tools'])

const logger = createLogger('AgentCliGrep')

/**
 * Notes content a search did not cover. `options.readError` marks a file whose text could not be
 * read: the search counts those files for the model and logs each failure's class, never its text.
 */
type ReportIncomplete = (message: string, options?: { readError: unknown }) => void

/** A read failure's class, status, and code: enough to diagnose it, with no file content. */
function readFailureClass(error: unknown): string {
  const { name, code } = describeError(error)
  const status = isRecordLike(error) && typeof error.status === 'number' ? error.status : undefined
  return [name, status, code].filter((part) => part !== undefined).join(':')
}

interface GrepRuntime extends AgentCliRuntime {
  reportIncomplete: ReportIncomplete
}

/**
 * Bound backend reads across active searches. Both direct application reads and
 * client requests use this queue; a released slot belongs to its next waiter.
 */
const NESTED_REQUEST_CONCURRENCY = 8
let activeRequests = 0
const waiting: Array<() => void> = []

/** Runs one backend read in the shared grep read queue; a released slot passes to the next waiter. */
export async function withGrepReadSlot<T>(
  work: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted()
  if (activeRequests >= NESTED_REQUEST_CONCURRENCY) {
    await new Promise<void>((resolve, reject) => {
      const release = () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const abort = () => {
        const index = waiting.indexOf(release)
        if (index !== -1) waiting.splice(index, 1)
        signal?.removeEventListener('abort', abort)
        reject(signal?.reason)
      }
      waiting.push(release)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  } else activeRequests += 1
  try {
    signal?.throwIfAborted()
    return await work()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else activeRequests -= 1
  }
}

function gatedRuntime(runtime: GrepRuntime): GrepRuntime {
  return {
    ...runtime,
    client: {
      request: (path, options) =>
        withGrepReadSlot(() => runtime.client.request(path, options), runtime.signal),
    },
  }
}

export interface GrepMaterialized {
  scope: Scope
  /** Display identity: the resource's name when it has one, else its id. */
  label: string
  id: string
  text: string | null
  /**
   * Skipped unread because it has no text to extract: a note, not an incomplete search.
   * Still returned, so `--in` naming it is not an unknown selector.
   */
  nonText?: true
  /** A file's own id and every file its text was compiled from, when its read reports them. */
  usedFileIds?: readonly string[]
}

interface Page {
  data: Record<string, unknown>[]
  nextCursor?: string | null
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Inventory pages one scope lists before reporting the search incomplete. */
export const MAX_GREP_LIST_PAGES = 50

/** The incomplete-search note for a scope whose inventory hit {@link MAX_GREP_LIST_PAGES}. */
export function grepListingStoppedMessage(scope: string): string {
  return `${scope}: listing stopped after ${MAX_GREP_LIST_PAGES} pages; use ${scope} list to continue discovery.`
}

async function listAll(runtime: GrepRuntime, path: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = []
  let cursor: string | undefined
  for (let pages = 0; pages < MAX_GREP_LIST_PAGES; pages++) {
    const page = await runtime.client.request<Page>(path, {
      query: { workspaceId: runtime.workspaceId, limit: '100', ...(cursor ? { cursor } : {}) },
    })
    out.push(...page.data)
    if (!page.nextCursor) return out
    cursor = page.nextCursor
  }
  runtime.reportIncomplete(grepListingStoppedMessage(path.slice('/api/v2/'.length)))
  return out
}

/** File adapters share bounded reads and wait for every provenance import before returning. */
export function mapGrepFileReads<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  return mapConcurrent(items, FILE_READ_CONCURRENCY, read)
}

async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  await settleAll(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await fn(items[index])
      }
    })
  )
  return results
}

/** Do not return a tool result while sibling reads can still change its provenance. */
async function settleAll<T>(tasks: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(tasks)
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
}

/**
 * The searchable text leads with the resource's own name and description: a workflow's
 * state carries neither, so `grep fx-` in an `fx-*` workspace found nothing.
 */
function render(scope: Scope, id: string, label: string, value: unknown): GrepMaterialized {
  const description =
    isRecordLike(value) && typeof (value as Record<string, unknown>).description === 'string'
      ? (value as Record<string, unknown>).description
      : ''
  const header = `name: ${label}${description ? `\ndescription: ${description}` : ''}\n`
  return { scope, id, label, text: `${header}${JSON.stringify(value, null, 2)}` }
}

interface IndexEntry {
  id: string
  /** Display identity: the resource's name when it has one, else its id. */
  label: string
  raw: unknown
}

function entry(id: string, label: string, raw: unknown): IndexEntry {
  return { id, label, raw }
}

function fileLabel(file: Record<string, unknown>): string {
  // `folderPath` is `/` at the root and `/Ops` below it; the match header already
  // supplies the `files/` prefix, so the label carries no slash of its own.
  const folder = (str(file.folderPath) ?? '').replace(/^\/+|\/+$/g, '')
  const name = str(file.name) ?? str(file.id) ?? ''
  return folder ? `${folder}/${name}` : name
}

/**
 * One cheap index per scope: the listing, which carries ids and names. A `--in` selector
 * resolves against these and fetches only what it names — materializing every world to
 * find one block cost 65 detail calls per `--in agent` (18-34s and the per-user rate
 * limit on dev, 2026-09-03).
 */
const INDEXERS: Record<Scope, (runtime: GrepRuntime) => Promise<IndexEntry[]>> = {
  workflows: async (runtime) =>
    (await listAll(runtime, '/api/v2/workflows')).map((w) =>
      entry(str(w.id) ?? '', str(w.name) ?? str(w.id) ?? '', w)
    ),
  blocks: async (runtime) =>
    (await listAll(runtime, '/api/v2/blocks')).map((b) =>
      entry(str(b.id) ?? '', str(b.id) ?? '', b)
    ),
  tools: async (runtime) => {
    // 5,000 built-in tools at the v2 page cap is fifty round trips through the route
    // stack, each re-resolving the gate and walking the registry — the whole cold cost of
    // a world-wide grep. With the caller's principal the catalog use case the route itself
    // runs answers in one call, same authorization, same projection.
    if (runtime.principal) {
      const principal = enginePrincipal(runtime, listCatalogTools)!
      const page = await withGrepReadSlot(
        () =>
          listCatalogTools.execute({
            principal,
            input: {
              workspaceId: runtime.workspaceId,
              sortBy: 'id',
              sortOrder: 'asc',
              offset: 0,
              limit: CATALOG_ALL,
            },
          }),
        runtime.signal
      )
      if (page.hasMore) runtime.reportIncomplete('tools: catalog exceeds the search limit.')
      return page.entries.map((t) => entry(t.id, t.id, t))
    }
    return (await listAll(runtime, '/api/v2/tools')).map((t) =>
      entry(str(t.id) ?? '', str(t.id) ?? '', t)
    )
  },
  tables: async (runtime) =>
    (await listAll(runtime, '/api/v2/tables')).map((t) =>
      entry(str(t.id) ?? '', str(t.name) ?? str(t.id) ?? '', t)
    ),
  files: async (runtime) =>
    (await listAll(runtime, '/api/v2/files')).map((f) => entry(str(f.id) ?? '', fileLabel(f), f)),
  integrations: async (runtime) => {
    // The viewer's callable connected-service operations — the same projection the
    // chat request carries, so `integrations list` and this world never disagree.
    const tools = await buildIntegrationToolSchemas(
      runtime.userId,
      {
        schemaSurface: 'copilot',
        grants: runtime.invocation
          ? runtime.invocation.secretAuthority.userIsActing
          : principalHoldsGrants(runtime.principal, runtime.userId),
      },
      runtime.workspaceId
    )
    return tools.map((tool) => entry(tool.name, tool.name, tool))
  },
  skills: async (runtime) =>
    (await listAll(runtime, '/api/v2/skills')).map((s) =>
      entry(str(s.id) ?? '', str(s.name) ?? str(s.id) ?? '', s)
    ),
  'custom-tools': async (runtime) =>
    (await listAll(runtime, '/api/v2/custom-tools')).map((t) =>
      entry(str(t.id) ?? '', str(t.title) ?? str(t.name) ?? str(t.id) ?? '', t)
    ),
  secrets: async (runtime) =>
    // Names only, by construction: a secret's value never enters the model window.
    (await listAll(runtime, '/api/v2/secrets')).map((s) =>
      entry(str(s.name) ?? '', str(s.name) ?? '', { name: s.name })
    ),
  credentials: async (runtime) =>
    (await listAll(runtime, '/api/v2/credentials')).map((c) =>
      entry(str(c.id) ?? '', str(c.name) ?? str(c.id) ?? '', {
        id: c.id,
        name: c.name,
        provider: c.provider ?? c.providerId,
        type: c.type,
      })
    ),
}

/** One fetch per scope; a null text preserves the identity of an unreadable resource. */
const FETCHERS: Record<
  Scope,
  (runtime: GrepRuntime, item: IndexEntry) => Promise<GrepMaterialized>
> = {
  workflows: async (runtime, item) => {
    // The draft state, not the export: export is sanitized for sharing and nulls
    // workspace-specific fields (a Table block's `tableId`), so a grep for a table id
    // inside a workflow would miss it. The state route scopes by workflow id alone
    // (`query: noInputSchema`); a workspaceId here is an "Unrecognized key".
    const state = await runtime.client.request<{ data: unknown }>(
      `/api/v2/workflows/${item.id}/state`
    )
    return render('workflows', item.id, item.label, state.data)
  },
  blocks: async (runtime, item) => {
    const detail = await runtime.client.request<{ data: unknown }>(`/api/v2/blocks/${item.id}`, {
      query: { workspaceId: runtime.workspaceId },
    })
    return render('blocks', item.id, item.label, detail.data)
  },
  tools: async (_runtime, item) => render('tools', item.id, item.label, item.raw),
  tables: async (runtime, item) => {
    const detail = await runtime.client.request<{ data: unknown }>(`/api/v2/tables/${item.id}`, {
      query: { workspaceId: runtime.workspaceId },
    })
    return render('tables', item.id, item.label, detail.data)
  },
  files: async (runtime, item) => {
    /** Each invocation must authorize the current read and receive its private provenance. */
    try {
      const response = await runtime.client.request<
        ReadFileTextResponse & { data: { usedFileIds?: string[] } }
      >(`/api/v2/files/${encodeURIComponent(item.id)}/text`, {
        query: {
          workspaceId: runtime.workspaceId,
          maxBytes: String(MAX_GREP_BYTES_PER_FILE),
          [CONTENT_SCAN_QUERY_PARAM]: 'scan',
        },
      })
      if (response.data.degraded || response.data.truncated) {
        runtime.reportIncomplete(
          `files/${item.label} (${item.id}): text extraction is ${response.data.degraded ? 'degraded' : 'truncated'}; use files read or files get to inspect it.`
        )
      }
      if (response.data.degraded)
        return { scope: 'files', id: item.id, label: item.label, text: null }
      return {
        scope: 'files',
        id: item.id,
        label: item.label,
        text: response.data.text,
        usedFileIds: response.data.usedFileIds,
      }
    } catch (error) {
      runtime.signal?.throwIfAborted()
      runtime.reportIncomplete(
        `files/${item.label} (${item.id}): could not read text; use files read to inspect the error.`,
        { readError: error }
      )
      return { scope: 'files', id: item.id, label: item.label, text: null }
    }
  },
  integrations: async (_runtime, item) => render('integrations', item.id, item.label, item.raw),
  skills: async (runtime, item) => {
    const detail = await runtime.client.request<{ data: unknown }>(`/api/v2/skills/${item.id}`, {
      query: { workspaceId: runtime.workspaceId },
    })
    return render('skills', item.id, item.label, detail.data)
  },
  'custom-tools': async (runtime, item) => {
    const detail = await runtime.client.request<{ data: unknown }>(
      `/api/v2/custom-tools/${item.id}`,
      { query: { workspaceId: runtime.workspaceId } }
    )
    return render('custom-tools', item.id, item.label, detail.data)
  },
  secrets: async (_runtime, item) => render('secrets', item.id, item.label, item.raw),
  credentials: async (_runtime, item) => render('credentials', item.id, item.label, item.raw),
}

/**
 * A listed file the agent's text read has no extractor for (fonts, media, archives, images), by
 * the same gate that read applies. A listing without a name cannot say, so that file is read.
 */
function lacksText(file: unknown): boolean {
  if (!isRecordLike(file)) return false
  const name = str(file.name)
  return name !== undefined && !workspaceFileTextFormat({ name, type: str(file.type) ?? '' })
}

async function fetchAll(
  runtime: GrepRuntime,
  scope: Scope,
  entries: IndexEntry[]
): Promise<GrepMaterialized[]> {
  if (scope !== 'files') {
    return mapConcurrent(entries, FETCH_CONCURRENCY, (item) => FETCHERS[scope](runtime, item))
  }
  const skipped: GrepMaterialized[] = []
  const readable: IndexEntry[] = []
  for (const item of entries) {
    if (lacksText(item.raw)) {
      skipped.push({ scope, id: item.id, label: item.label, text: null, nonText: true })
    } else readable.push(item)
  }
  if (readable.length > MAX_GREP_FILES) {
    runtime.reportIncomplete(
      `files: searched the first ${MAX_GREP_FILES} of ${readable.length} selected files; narrow with --in files/<name-or-id>.`
    )
  }
  const read = await mapConcurrent(
    readable.slice(0, MAX_GREP_FILES),
    FILE_READ_CONCURRENCY,
    (item) => FETCHERS.files(runtime, item)
  )
  return [...read, ...skipped]
}

/** A whole world, for a search with no `--in`: every resource the index lists. */
async function materializeScope(runtime: GrepRuntime, scope: Scope): Promise<GrepMaterialized[]> {
  if (scope === 'blocks' && runtime.principal) {
    const principal = enginePrincipal(runtime, readBlockCatalog)!
    const { blocks } = await withGrepReadSlot(
      () =>
        readBlockCatalog.execute({
          principal,
          input: { workspaceId: runtime.workspaceId },
        }),
      runtime.signal
    )
    return blocks.map((block) => render('blocks', block.id, block.id, block))
  }
  return fetchAll(runtime, scope, await INDEXERS[scope](runtime))
}

function selects(nameFilter: string): (id: string, label: string) => boolean {
  return (id, label) => id.toLowerCase() === nameFilter || label.toLowerCase().includes(nameFilter)
}

/**
 * Only the resources a `--in` selector names. Platform ids settle it first: `--in file_v5`
 * is a block id, an exact platform hit means the
 * workspace worlds are never listed. A name fragment (`--in "lead scorer"`) has no such
 * anchor, so every searched world's index is read and only the matches are fetched.
 */
async function materializeWithin(
  runtime: GrepRuntime,
  scopes: Scope[],
  nameFilter: string
): Promise<GrepMaterialized[]> {
  // Cheapest platform world first: a block id answers from 65 definitions, and only a
  // miss there pays for the tool catalog's 5,000 entries.
  const platform: GrepMaterialized[] = []
  for (const scope of scopes.filter((scope) => PLATFORM_SCOPES.has(scope))) {
    const corpus = await materializeScope(runtime, scope)
    const exact = corpus.filter((m) => m.id.toLowerCase() === nameFilter)
    if (exact.length > 0) return exact
    platform.push(...corpus)
  }
  const wanted = selects(nameFilter)
  const perScope = await settleAll(
    scopes.map(async (scope) => {
      if (PLATFORM_SCOPES.has(scope))
        return platform.filter((m) => m.scope === scope && wanted(m.id, m.label))
      const entries = (await INDEXERS[scope](runtime)).filter((e) => wanted(e.id, e.label))
      return fetchAll(runtime, scope, entries)
    })
  )
  return perScope.flat()
}

function compilePattern(raw: string, ignoreCase: boolean): (line: string) => boolean {
  const regex = isPlainText(raw)
    ? literalRegex(raw, { ignoreCase })
    : compileLinearRegex(raw, { ignoreCase })
  if (regex) return (line) => regex.test(line)
  const needle = ignoreCase ? raw.toLowerCase() : raw
  return (line) => (ignoreCase ? line.toLowerCase() : line).includes(needle)
}

/** What redaction leaves in place of a secret: a `{{NAME}}` label or the opaque marker. */
const REDACTION_MARKER = new RegExp(
  `\\{\\{[^{}]+\\}\\}|${escapeRegExp(OPAQUE_RESOLVED_SECRET_REPLACEMENT)}`,
  'g'
)

/** Clips redacted text, cutting before a redaction marker rather than through it. */
function clip(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line
  let cut = MAX_LINE_CHARS
  for (const marker of line.matchAll(REDACTION_MARKER)) {
    if (marker.index >= cut) break
    if (marker.index + marker[0].length > cut) {
      cut = marker.index
      break
    }
  }
  return `${line.slice(0, cut)}… [line truncated]`
}

/**
 * Model egress redacts whole secrets only, so a line clipped, or a multi-line secret split into
 * lines, would carry a fragment it cannot recognize. The text is redacted whole first, through the
 * same provenance egress uses; null means it could not be, and the resource is not searched.
 * Without a registry egress withholds the whole result, so there is nothing to redact against.
 */
function redactForModel(text: string, egress: ResolvedSecretTraceRegistry | undefined) {
  if (!egress) return text
  const projection = projectResolvedSecretModelContent(text, egress, undefined, {
    preserveLineBreaks: true,
  })
  return projection.safe && typeof projection.value === 'string' ? projection.value : null
}

function didYouMean(scope: string): string {
  const close = SCOPES.filter((s) => s.startsWith(scope.slice(0, 2)))
  return close.length > 0 ? ` Did you mean ${close.join(' or ')}?` : ''
}

/** The `--in` forms a match line teaches: a world, a bare id or name, or world/resource. */
function unknownWithin(selector: string): string {
  return `Unknown --in selector ${JSON.stringify(selector)}. Pass a world (workflows, blocks, …), a resource's bare id or name, or world/resource as a match line prints it (e.g. blocks/table_v2).`
}

/**
 * Heads a model reaches for when it wants to grep a knowledge base. Knowledge is not a
 * grep world — chunks are retrieved semantically — so the refusal has to redirect rather
 * than just list the worlds, or the next attempt is the same selector spelled differently.
 */
const KNOWLEDGE_SELECTOR_HEADS = new Set(['knowledge', 'kb'])

function knowledgeWithin(selector: string): string {
  return `${unknownWithin(selector)} Knowledge bases are searched semantically — use knowledge search --kb <id> --query "…"; grep covers ${SCOPES.join(', ')}.`
}

function parseScopes(flags: AgentCliFlags): Scope[] | string {
  const raw = flags.scope
  if (raw === undefined || raw === true) return [...SCOPES]
  const scopes: Scope[] = []
  for (const part of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (!(SCOPES as readonly string[]).includes(part)) {
      return `Unknown scope "${part}".${didYouMean(part)} Scopes: ${SCOPES.join(', ')}.`
    }
    scopes.push(part as Scope)
  }
  return scopes
}

function parseLimit(flags: AgentCliFlags): number | string {
  const raw = flags.limit
  if (raw === undefined || raw === true) return DEFAULT_MATCH_LIMIT
  const n = Number.parseInt(raw, 10)
  if (!Number.isFinite(n) || n < 1) return '--limit needs a positive number'
  return Math.min(n, MAX_MATCH_LIMIT)
}

interface ContextWindow {
  before: number
  after: number
}

function parseContextFlag(raw: unknown, flag: string): number | string | undefined {
  if (raw === undefined || raw === true) return undefined
  const n = Number.parseInt(String(raw), 10)
  if (!Number.isFinite(n) || n < 0) return `-${flag} needs a non-negative number`
  return n
}

/**
 * `-C n` around each hit, `-B n` before, `-A n` after — the grep spelling the model
 * already knows. `-A`/`-B` used to be ignored silently, so `-A 40` returned the bare
 * match line and read as "context flags are non-deterministic".
 */
function parseContext(flags: AgentCliFlags): ContextWindow | string {
  const around = parseContextFlag(flags.C, 'C')
  if (typeof around === 'string') return around
  const before = parseContextFlag(flags.B, 'B')
  if (typeof before === 'string') return before
  const after = parseContextFlag(flags.A, 'A')
  if (typeof after === 'string') return after
  return { before: before ?? around ?? 0, after: after ?? around ?? 0 }
}

/**
 * An owner-specific corpus for {@link executeGrep}: `materialize` returns only authorized text
 * and reports skipped items through `reportIncomplete`; `scopeLimit` refuses any other
 * `--scope`/`--in`.
 */
export interface GrepSource {
  signal?: AbortSignal
  registry?: AgentCliRuntime['resolvedSecretTraceRegistry']
  /** The only scopes this corpus holds, and the refusal for a search that names another. */
  scopeLimit?: { scopes: readonly Scope[]; refusal: string }
  materialize(
    scopes: Scope[],
    nameFilter: string | undefined,
    reportIncomplete: ReportIncomplete
  ): Promise<GrepMaterialized[]>
}

/** Shared bounded matching over a corpus authorized by its owner-specific source. */
export async function executeGrep(positionals: string[], flags: AgentCliFlags, source: GrepSource) {
  const pattern = positionals[0]
  if (!pattern) {
    return agentCliFail(
      'Usage: sim grep <pattern> [--scope workflows,blocks,...] [--in <world|id|name|world/id>] [-i] [-C n] [-A n] [-B n] [--count] [--limit n]'
    )
  }
  const scopes = parseScopes(flags)
  if (typeof scopes === 'string') return agentCliFail(scopes)
  const limit = parseLimit(flags)
  if (typeof limit === 'string') return agentCliFail(limit)
  const context = parseContext(flags)
  if (typeof context === 'string') return agentCliFail(context)
  const ignoreCase = flags.i === true
  const countOnly = flags.count === true
  // `--in tables` reads as "search the tables world", so a world name narrows the scope;
  // `--in blocks/table_v2` is the path a match line prints (world, then resource); a bare
  // value is a resource id or name inside the searched worlds.
  const within = typeof flags.in === 'string' ? flags.in : undefined
  const [withinHead, ...withinRest] = within ? within.toLowerCase().split('/') : []
  if (within && withinHead && KNOWLEDGE_SELECTOR_HEADS.has(withinHead)) {
    return agentCliFail(knowledgeWithin(within))
  }
  const withinScope = SCOPES.find((scope) => scope === withinHead)
  const withinResource = withinScope ? withinRest.join('/') : within?.toLowerCase()
  const searched: Scope[] = withinScope ? [withinScope] : scopes
  const scopeLimit = source.scopeLimit
  if (
    scopeLimit &&
    (scopes.length === 0 ||
      scopes.some((scope) => !scopeLimit.scopes.includes(scope)) ||
      searched.some((scope) => !scopeLimit.scopes.includes(scope)))
  ) {
    return agentCliFail(scopeLimit.refusal)
  }
  const nameFilter = withinResource || undefined
  /**
   * Refused before any fetch: the model learns the accepted forms without paying for
   * a full materialization it would only get an empty result from.
   */
  if (within && nameFilter && PREFIX_SELECTOR.test(nameFilter)) {
    return agentCliFail(unknownWithin(within))
  }
  const matches = compilePattern(pattern, ignoreCase)
  const issues: string[] = []
  let issueCount = 0
  const readFailures = new Map<string, number>()
  const reportIncomplete: ReportIncomplete = (message, options) => {
    issueCount++
    if (options) {
      const failure = readFailureClass(options.readError)
      readFailures.set(failure, (readFailures.get(failure) ?? 0) + 1)
    }
    if (issues.length < 10) issues.push(clip(message))
  }
  const candidates = await source.materialize(searched, nameFilter, reportIncomplete)
  source.signal?.throwIfAborted()
  const unreadableCount = [...readFailures.values()].reduce((sum, count) => sum + count, 0)
  if (unreadableCount > 0) {
    logger.warn('Grep could not read file text', {
      unreadableCount,
      failures: Object.fromEntries(readFailures),
    })
  }
  const nonTextCount = candidates.filter((candidate) => candidate.nonText).length
  /**
   * Listed matches are real whatever else went unread, so a search that found one succeeds with
   * the gaps on stderr. An incomplete search fails when it found nothing, or when it counted:
   * its count is only a lower bound.
   */
  const finish = (stdout: string, total: number) => {
    const skipped = nonTextCount
      ? `Skipped ${nonTextCount} file${nonTextCount === 1 ? '' : 's'} with no searchable text (images, media, archives, and other binary formats).`
      : ''
    const unreadable = unreadableCount
      ? `\nCould not read text from ${unreadableCount} file${unreadableCount === 1 ? '' : 's'}.`
      : ''
    const incomplete =
      issueCount &&
      `Search incomplete (${issueCount} issue${issueCount === 1 ? '' : 's'}); matches and counts cover only the content read.${unreadable}\n${issues.join('\n')}${issueCount > issues.length ? `\n${issueCount - issues.length} further issues omitted.` : ''}`
    return {
      exitCode: issueCount && (countOnly || total === 0) ? 1 : 0,
      stdout,
      stderr: [incomplete, skipped].filter(Boolean).join('\n'),
    }
  }
  /**
   * A resource nothing in the searched worlds answers to is a wrong selector, not a
   * search with no hits — a silent "No matches" would hide the misspelling.
   */
  if (within && nameFilter && candidates.length === 0) {
    return issueCount ? finish('', 0) : agentCliFail(unknownWithin(within))
  }

  const out: string[] = []
  let total = 0
  let shownMatches = 0
  const perScope = new Map<Scope, number>()
  const scanStartedAt = performance.now()
  let lastYieldAt = scanStartedAt
  const checkScan = () => {
    source.signal?.throwIfAborted()
    const now = performance.now()
    if (now - scanStartedAt >= MAX_SCAN_TIME_MS) {
      throw new Error(
        'Search incomplete: scanning exceeded the time budget. Narrow with --scope or --in.'
      )
    }
    return now
  }
  const egress = source.registry?.forkForPropagatedEntries()
  const matchedFileIds: string[] = []
  for (const resource of candidates) {
    if (resource.text === null) continue
    const text = redactForModel(resource.text, egress)
    if (text === null) {
      reportIncomplete(
        `${resource.scope}/${resource.label} (${resource.id}): could not be checked for secret values, so it was not searched.`
      )
      continue
    }
    const lines = text.split('\n')
    const selected = new Map<number, boolean>()
    const remainingLines = limit - out.length
    let nextContextLine = 0
    for (let i = 0; i < lines.length; i++) {
      if (checkScan() - lastYieldAt >= SCAN_YIELD_INTERVAL_MS) {
        await sleep(0)
        lastYieldAt = checkScan()
      }
      if (!matches(lines[i])) continue
      total++
      perScope.set(resource.scope, (perScope.get(resource.scope) ?? 0) + 1)
      if (countOnly) continue
      for (
        let j = Math.max(nextContextLine, i - context.before);
        j <= Math.min(lines.length - 1, i + context.after) && selected.size < remainingLines;
        j++
      ) {
        selected.set(j, false)
        nextContextLine = j + 1
      }
      if (selected.has(i)) selected.set(i, true)
    }
    if (countOnly || selected.size === 0 || out.length >= limit) continue
    const header = `${resource.scope}/${resource.label}${resource.label === resource.id ? '' : ` (${resource.id})`}`
    let showsMatch = false
    for (const [i, isMatch] of selected) {
      out.push(`${header}:${i + 1}: ${clip(lines[i])}`)
      if (isMatch) {
        shownMatches++
        showsMatch = true
      }
    }
    if (showsMatch && resource.scope === 'files')
      matchedFileIds.push(...(resource.usedFileIds ?? [resource.id]))
  }
  checkScan()
  // Files are read as scans; only those a returned matching line comes from are used.
  recordContentUse({ fileIds: matchedFileIds })

  if (countOnly) {
    const breakdown = [...perScope.entries()].map(([s, n]) => `${s}=${n}`).join(' ')
    return finish(`${total}${breakdown ? ` (${breakdown})` : ''}`, total)
  }
  if (out.length === 0) {
    return finish(
      `No matches for ${JSON.stringify(pattern)} in ${searched.join(', ')}${nameFilter ? ` within "${nameFilter}"` : ''}.`,
      total
    )
  }
  const truncated =
    total > shownMatches
      ? `\n[${shownMatches} of ${total} matching lines shown — narrow with --scope, --in, or a tighter pattern]`
      : ''
  return finish(out.join('\n') + truncated, total)
}

export const universalGrepCommand: AgentCliEngine = {
  execute: (positionals, runtime, flags) =>
    executeGrep(positionals, flags, {
      signal: runtime.signal,
      registry: runtime.resolvedSecretTraceRegistry,
      async materialize(scopes, nameFilter, reportIncomplete) {
        const bounded = gatedRuntime({ ...runtime, reportIncomplete })
        return nameFilter
          ? materializeWithin(bounded, scopes, nameFilter)
          : (await settleAll(scopes.map((scope) => materializeScope(bounded, scope)))).flat()
      },
    }),
}
