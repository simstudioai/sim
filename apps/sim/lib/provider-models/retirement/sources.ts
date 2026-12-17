import { mapWithConcurrency } from '@sim/utils/concurrency'
import { toRecord } from '@sim/utils/object'
import { z } from 'zod'
import { openAICompatibleModelListSchema } from '@/lib/api/contracts/providers'
import { getRotatingApiKey, hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { hostedKeyPool } from '@/lib/core/config/key-pool'
import { tryParseJson } from '@/lib/core/utils/stream-limits'
import { resolveFireworksWireModel } from '@/providers/fireworks/utils'

/** How long one provider request may take before its model counts as unread for the day. */
const REQUEST_TIMEOUT_MS = 10_000
/** Requests one provider has in flight at once. */
const PROVIDER_CONCURRENCY = 8
const PROBE_PROMPT = 'Hi'

/** The lifecycle a provider announces for a model it still serves. */
interface ServedDetails {
  /** Shutdown date, as `YYYY-MM-DD`. */
  retiresOn?: string
  /** What puts the model on its way out (`lifecycle deprecated`, `stage LEGACY`). */
  announcement?: string
  /**
   * `retiresOn` is only the earliest date the provider may shut a current model down (Gemini's
   * stable models), not an announcement: worth a warning in the two weeks before it, not after.
   */
  tentative?: boolean
}

/**
 * Why a provider or model could not be read. `lasting` marks a cause that will not clear by itself
 * (a refused key, another 4xx, a changed response), which leaves the check blind until fixed; an
 * outage, a rate limit or a timeout is not lasting. `evidence` is a status or code, never
 * provider text, which can echo a key.
 */
interface Unread {
  kind: 'unread'
  evidence: string
  lasting: boolean
}

/**
 * What a provider said about one catalog model. `gone` is a definite refusal: the provider's own
 * not-found answer, its unknown-model code, or a lifecycle it calls retired. `verify` marks a
 * not-found, which may mean the model is retired or only that Sim's key cannot reach it (project
 * access, an unsupported method, a wrong wire name). Anything unclear is `unread`, never a
 * retirement.
 */
export type ModelObservation =
  | ({ kind: 'served' } & ServedDetails)
  | { kind: 'gone'; evidence: string; verify?: boolean }
  | Unread

/** One provider's answer: an observation per model, in the order asked, or why it was unreadable. */
type ProviderObservation = { kind: 'read'; models: ModelObservation[] } | Unread

interface ProviderReply {
  status: number
  body: unknown
}

class ProviderStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}

async function call(url: string, init: RequestInit, deadline: AbortSignal): Promise<ProviderReply> {
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
  // egress-direct: Sim's own platform key reading the provider's catalog, for no workspace
  const response = await fetch(url, { ...init, signal })
  return { status: response.status, body: tryParseJson(await response.text(), null) }
}

/** A 4xx other than a timeout or a rate limit will answer the same tomorrow. */
function unreadStatus(status: number, evidence = `HTTP ${status}`): Unread {
  const lasting = status >= 400 && status < 500 && status !== 408 && status !== 429
  return { kind: 'unread', evidence, lasting }
}

function unreadFailure(error: unknown): Unread {
  if (error instanceof ProviderStatusError) return unreadStatus(error.status)
  if (error instanceof z.ZodError) {
    return { kind: 'unread', evidence: 'unexpected response', lasting: true }
  }
  const timedOut = error instanceof Error && error.name === 'TimeoutError'
  return { kind: 'unread', evidence: timedOut ? 'timed out' : 'request failed', lasting: false }
}

/** The `error.<field>` of a provider's JSON error body. */
function errorField(body: unknown, field: string): unknown {
  return toRecord(toRecord(body).error)[field]
}

/** Without a provider-specific marker, any JSON 404 from the provider's own API counts. */
const isJsonBody = (body: unknown) => body !== null

/**
 * Reads a reply that is not a 200. A 404 is `gone` only when its body is the provider's own
 * not-found answer (`isNotFound`), so a proxy's page or a moved route never reads as a retirement.
 */
function refusal(
  reply: ProviderReply,
  gone: Extract<ModelObservation, { kind: 'gone' }>,
  isNotFound: (body: unknown) => boolean = isJsonBody
): ModelObservation | null {
  if (reply.status === 200) return null
  if (reply.status === 404 && isNotFound(reply.body)) return gone
  return unreadStatus(reply.status)
}

/** An ISO date or timestamp from a provider as `YYYY-MM-DD`. */
function toIsoDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const time = Date.parse(value)
  return Number.isNaN(time) ? undefined : new Date(time).toISOString().slice(0, 10)
}

/** Asks about one model, using Sim's key for the provider. */
type ModelProbe = (modelId: string, key: string, deadline: AbortSignal) => Promise<ModelObservation>

/** Probes every model concurrently, results in `modelIds` order; a failed request is `unread`. */
function observeEach(
  modelIds: string[],
  probe: (modelId: string) => Promise<ModelObservation>
): Promise<ModelObservation[]> {
  return mapWithConcurrency(modelIds, PROVIDER_CONCURRENCY, async (modelId) => {
    try {
      return await probe(modelId)
    } catch (error) {
      return unreadFailure(error)
    }
  })
}

/**
 * A provider whose `GET {baseUrl}/models` lists the ids it serves. A catalog model the list leaves
 * out (an alias) is looked up at `GET {baseUrl}/models/{id}`, and a 404 there means it is gone,
 * once a listed id has resolved the same way (so a provider without that route reads as unread).
 */
interface ListedCatalog {
  baseUrl: string
  headers: (key: string) => Record<string, string>
  /** The lifecycle a list item or lookup carries, where the provider announces one. */
  read?: (item: Record<string, unknown>) => ServedDetails
  isNotFound?: (body: unknown) => boolean
}

/** Why lookups cannot be trusted: the provider's lookup does not resolve an id its own list names. */
async function lookupUnavailable(
  lookUp: (modelId: string) => Promise<ProviderReply>,
  listedId: string | undefined
): Promise<Unread | null> {
  if (!listedId) return { kind: 'unread', evidence: 'empty model list', lasting: true }
  try {
    const reply = await lookUp(listedId)
    if (reply.status === 200) return null
    return unreadStatus(reply.status, `lookup unavailable, HTTP ${reply.status}`)
  } catch (error) {
    return unreadFailure(error)
  }
}

async function observeListedCatalog(
  catalog: ListedCatalog,
  modelIds: string[],
  key: string,
  deadline: AbortSignal
): Promise<ModelObservation[]> {
  const headers = catalog.headers(key)
  const read: (item: Record<string, unknown>) => ServedDetails = catalog.read ?? (() => ({}))
  const lookUp = (modelId: string) =>
    call(`${catalog.baseUrl}/models/${encodeURIComponent(modelId)}`, { headers }, deadline)

  const list = await call(`${catalog.baseUrl}/models`, { headers }, deadline)
  if (list.status !== 200) throw new ProviderStatusError(list.status)
  const items = openAICompatibleModelListSchema.parse(list.body).data
  const listed = new Map(items.map((item) => [item.id.toLowerCase(), read(item)]))

  const unlisted = modelIds.some((modelId) => !listed.has(modelId.toLowerCase()))
  const lookupBroken = unlisted ? await lookupUnavailable(lookUp, items[0]?.id) : null

  return observeEach(modelIds, async (modelId) => {
    const details = listed.get(modelId.toLowerCase())
    if (details) return { kind: 'served', ...details }
    if (lookupBroken) return lookupBroken
    const reply = await lookUp(modelId)
    const notFound = {
      kind: 'gone',
      evidence: 'not listed; lookup HTTP 404',
      verify: true,
    } as const
    const refused = refusal(reply, notFound, catalog.isNotFound)
    return refused ?? { kind: 'served', ...read(toRecord(reply.body)) }
  })
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` })

/** OpenAI's model objects carry `shutdown_date` once a retirement is announced. */
const readOpenAIModel = (item: Record<string, unknown>): ServedDetails => ({
  retiresOn: toIsoDate(item.shutdown_date),
})

const anthropicModelSchema = z.object({
  lifecycle: z.enum(['active', 'deprecated', 'retired']),
  retires_at: z.string().nullish(),
})

/**
 * Anthropic's lookup resolves the aliases the catalog uses and reports each model's `lifecycle`.
 * A retired model stays in the catalogue and answers 200, so `lifecycle: 'retired'` is the
 * retirement signal; `retires_at` on a deprecated model is the scheduled date, and a past one
 * means overdue rather than retired. A reply without a known lifecycle proves nothing. The API
 * version is the one the Anthropic SDK sends; new output fields reach every version.
 */
const lookUpAnthropicModel: ModelProbe = async (modelId, key, deadline) => {
  const reply = await call(
    `https://api.anthropic.com/v1/models/${encodeURIComponent(modelId)}`,
    { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } },
    deadline
  )
  const isNotFound = (body: unknown) => errorField(body, 'type') === 'not_found_error'
  const notFound = { kind: 'gone', evidence: 'lookup HTTP 404', verify: true } as const
  const refused = refusal(reply, notFound, isNotFound)
  if (refused) return refused
  const model = anthropicModelSchema.safeParse(reply.body).data
  if (!model) return { kind: 'unread', evidence: 'unexpected response', lasting: true }
  if (model.lifecycle === 'retired') return { kind: 'gone', evidence: 'lifecycle retired' }
  if (model.lifecycle === 'deprecated') {
    const retiresOn = toIsoDate(model.retires_at)
    return { kind: 'served', announcement: 'lifecycle deprecated', retiresOn }
  }
  return { kind: 'served' }
}

const geminiProbeReplySchema = z.object({
  modelStatus: z
    .object({ modelStage: z.string().optional(), retirementTime: z.string().optional() })
    .optional(),
})

/**
 * Gemini's model list shows no lifecycle, but a generation reports the model's status. A stable
 * model's `retirementTime` is only Google's earliest possible shutdown; with any other stage
 * (preview and experimental models are shut down at short notice) it is a real date.
 */
const probeGemini: ModelProbe = async (modelId, key, deadline) => {
  const reply = await call(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
    {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: PROBE_PROMPT }] }],
        generationConfig: { maxOutputTokens: 1 },
      }),
    },
    deadline
  )
  const isNotFound = (body: unknown) => errorField(body, 'status') === 'NOT_FOUND'
  const notFound = { kind: 'gone', evidence: 'generateContent HTTP 404', verify: true } as const
  const refused = refusal(reply, notFound, isNotFound)
  if (refused) return refused
  const parsed = geminiProbeReplySchema.safeParse(reply.body)
  if (!parsed.success) return { kind: 'unread', evidence: 'unexpected response', lasting: true }
  const status = parsed.data.modelStatus
  const stage = status?.modelStage
  const retiresOn = toIsoDate(status?.retirementTime)
  if (stage === 'RETIRED') return { kind: 'gone', evidence: 'model stage RETIRED' }
  if (stage === 'LEGACY') return { kind: 'served', announcement: 'stage LEGACY', retiresOn }
  if (stage === 'STABLE') return { kind: 'served', retiresOn, tentative: true }
  return { kind: 'served', retiresOn }
}

/** Z.ai's code for a model it does not know. */
const ZAI_UNKNOWN_MODEL_CODE = '1211'
/** Z.ai's code for an account out of balance; it arrives as a 429 but does not clear by itself. */
const ZAI_NO_BALANCE_CODE = '1113'
/** Z.ai's business codes are short numbers; anything else is provider text and stays out. */
const ZAI_CODE = /^\d{1,6}$/

/** Z.ai lists no models, so each gets a one-token completion. */
const probeZai: ModelProbe = async (modelId, key, deadline) => {
  const reply = await call(
    'https://api.z.ai/api/paas/v4/chat/completions',
    {
      method: 'POST',
      headers: { ...bearer(key), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: 'user', content: PROBE_PROMPT }],
        max_tokens: 1,
      }),
    },
    deadline
  )
  if (reply.status === 200) return { kind: 'served' }
  const rawCode = String(errorField(reply.body, 'code') ?? '')
  const code = ZAI_CODE.test(rawCode) ? rawCode : undefined
  if (code === ZAI_UNKNOWN_MODEL_CODE) {
    return { kind: 'gone', evidence: `HTTP ${reply.status}, code ${code}` }
  }
  if (!code) return unreadStatus(reply.status)
  const unread = unreadStatus(reply.status, `HTTP ${reply.status}, code ${code}`)
  return code === ZAI_NO_BALANCE_CODE ? { ...unread, lasting: true } : unread
}

const fireworksModelSchema = z.object({
  supportsServerless: z.boolean().optional(),
  deprecationDate: z.unknown().optional(),
})

/** A protobuf `google.type.Date`: an omitted or zero part means the date is partial or unset. */
const protoDateSchema = z.object({
  year: z.number().int().min(0).max(9999).optional(),
  month: z.number().int().min(0).max(12).optional(),
  day: z.number().int().min(0).max(31).optional(),
})

/**
 * Fireworks' `deprecationDate` as a shutdown date. A date without a day falls on the 1st of its
 * month; a year alone announces a retirement without a date. A day with no month, or a day the
 * month does not have, is no date at all.
 */
function readDeprecationDate(value: unknown): ServedDetails {
  const { year = 0, month = 0, day = 0 } = protoDateSchema.safeParse(value).data ?? {}
  if (!year || (!month && day)) return {}
  if (!month) return { announcement: `deprecation set for ${year}` }
  const date = new Date(Date.UTC(year, month - 1, day || 1))
  if (date.getUTCMonth() !== month - 1) return {}
  return { retiresOn: date.toISOString().slice(0, 10) }
}

/**
 * Fireworks' own model record carries the date its serverless deployment is taken down. Only an
 * explicit `supportsServerless: false` means retired; a record without the field (protobuf JSON
 * may omit a false one) proves nothing either way and reads as an unexpected response.
 */
const readFireworksModel: ModelProbe = async (modelId, key, deadline) => {
  const wireName = resolveFireworksWireModel(modelId.replace(/^fireworks\//i, ''))
  if (!wireName.startsWith('accounts/')) {
    return { kind: 'unread', evidence: 'no Fireworks model path', lasting: true }
  }
  const reply = await call(
    `https://api.fireworks.ai/v1/${wireName}`,
    { headers: bearer(key) },
    deadline
  )
  const refused = refusal(reply, { kind: 'gone', evidence: 'model record HTTP 404', verify: true })
  if (refused) return refused
  const record = fireworksModelSchema.parse(reply.body)
  if (record.supportsServerless === undefined) {
    return { kind: 'unread', evidence: 'unexpected response', lasting: true }
  }
  if (!record.supportsServerless) return { kind: 'gone', evidence: 'no longer served serverless' }
  return { kind: 'served', ...readDeprecationDate(record.deprecationDate) }
}

/**
 * How the check reads each provider whose models Sim runs on its own keys: a model list where
 * there is one, else a per-model lookup or one-token request.
 */
const RETIREMENT_SOURCES: Record<string, ListedCatalog | ModelProbe> = {
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    headers: bearer,
    read: readOpenAIModel,
    isNotFound: (body) => errorField(body, 'code') === 'model_not_found',
  },
  anthropic: lookUpAnthropicModel,
  google: probeGemini,
  zai: probeZai,
  xai: { baseUrl: 'https://api.x.ai/v1', headers: bearer },
  kimi: { baseUrl: 'https://api.moonshot.ai/v1', headers: bearer },
  fireworks: readFireworksModel,
}

export const RETIREMENT_PROVIDERS = Object.keys(RETIREMENT_SOURCES)

/**
 * Providers serving hosted models that the check deliberately does not read, each with why. Any
 * other hosted provider without a source reads as a lasting blind spot, so a new one cannot go
 * unchecked silently.
 */
export const UNCHECKED_HOSTED_PROVIDERS: Readonly<Record<string, string>> = {
  typesafe:
    'its API exposes no model list or lookup, and its only endpoint takes a request shape no one-token probe fits',
}

/** Sim's own key for `provider`, from its hosted key pool. */
function platformKey(provider: string): string | undefined {
  const pool = hostedKeyPool(provider)
  return hasRotatingApiKey(pool) ? getRotatingApiKey(pool) : undefined
}

/**
 * Asks `provider` about `modelIds` with Sim's own key, giving up at `deadline`; never throws.
 *
 * Retirements are trusted only when they are the exception: a moved route or a broken key that
 * answers not-found for everything would otherwise read as many models retired at once. A run
 * where nothing resolved, or where two or more models and over half of those read were refused,
 * reads as unread instead, for a person to verify before any model is marked.
 */
export async function observeProvider(
  provider: string,
  modelIds: string[],
  deadline: AbortSignal
): Promise<ProviderObservation> {
  const source = RETIREMENT_SOURCES[provider]
  if (!source) return { kind: 'unread', evidence: 'no retirement source', lasting: true }
  const key = platformKey(provider)
  if (!key) return { kind: 'unread', evidence: 'no platform key', lasting: true }
  try {
    const models =
      typeof source === 'function'
        ? await observeEach(modelIds, (modelId) => source(modelId, key, deadline))
        : await observeListedCatalog(source, modelIds, key, deadline)
    const gone = models.filter((model) => model.kind === 'gone').length
    const read = models.filter((model) => model.kind !== 'unread').length
    if (gone > 0 && gone === read && gone < models.length) {
      const evidence = `${gone} of ${models.length} models refused and none resolved`
      const lasting = models.some((model) => model.kind === 'unread' && model.lasting)
      return { kind: 'unread', evidence, lasting }
    }
    if (gone > 0 && (gone === read || (gone >= 2 && gone * 2 > read))) {
      const evidence = `${gone} of ${read} models refused at once; verify before marking any`
      return { kind: 'unread', evidence, lasting: true }
    }
    return { kind: 'read', models }
  } catch (error) {
    return unreadFailure(error)
  }
}
