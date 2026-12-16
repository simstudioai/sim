import { mapWithConcurrency } from '@sim/utils/concurrency'
import { toRecord } from '@sim/utils/object'
import { z } from 'zod'
import { openAICompatibleModelListSchema } from '@/lib/api/contracts/providers'
import { getRotatingApiKey, hasRotatingApiKey } from '@/lib/core/config/api-keys'
import { env } from '@/lib/core/config/env'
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
  stage?: string
  replacement?: string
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
 * not-found answer, or its unknown-model code. Anything unclear is `unread`, never a retirement.
 */
export type ModelObservation =
  | ({ kind: 'served' } & ServedDetails)
  | { kind: 'gone'; evidence: string }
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
  goneEvidence: string,
  isNotFound: (body: unknown) => boolean = isJsonBody
): ModelObservation | null {
  if (reply.status === 200) return null
  if (reply.status === 404 && isNotFound(reply.body)) {
    return { kind: 'gone', evidence: goneEvidence }
  }
  return unreadStatus(reply.status)
}

const calendarDateSchema = z.object({ year: z.number(), month: z.number(), day: z.number() })

/** A provider date (ISO string, Unix seconds, or `{ year, month, day }`) as `YYYY-MM-DD`. */
function toIsoDate(value: unknown): string | undefined {
  let time = Number.NaN
  if (typeof value === 'string') time = Date.parse(value)
  else if (typeof value === 'number') time = value * 1000
  else {
    const date = calendarDateSchema.safeParse(value).data
    if (date) time = Date.UTC(date.year, date.month - 1, date.day)
  }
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

/** The lifecycle a list item or lookup carries, and any aliases it answers to besides its id. */
interface ModelCard {
  details: ServedDetails
  aliases?: string[]
}

/**
 * A provider whose `GET {baseUrl}/models` lists the ids it serves. A catalog model the list leaves
 * out (an alias) is looked up at `GET {baseUrl}/models/{id}`, and a 404 there means it is gone,
 * once a listed id has resolved the same way (so a provider without that route reads as unread).
 */
interface ListedCatalog {
  baseUrl: string
  headers: (key: string) => Record<string, string>
  read?: (item: Record<string, unknown>) => ModelCard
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
  const read = catalog.read ?? (() => ({ details: {} }))
  const lookUp = (modelId: string) =>
    call(`${catalog.baseUrl}/models/${encodeURIComponent(modelId)}`, { headers }, deadline)

  const list = await call(`${catalog.baseUrl}/models`, { headers }, deadline)
  if (list.status !== 200) throw new ProviderStatusError(list.status)
  const cards = openAICompatibleModelListSchema
    .parse(list.body)
    .data.map((item) => ({ id: item.id, ...read(item) }))
  const listed = new Map(cards.map((card) => [card.id.toLowerCase(), card.details]))
  for (const card of cards) {
    for (const alias of card.aliases ?? []) {
      if (!listed.has(alias.toLowerCase())) listed.set(alias.toLowerCase(), card.details)
    }
  }

  const unlisted = modelIds.some((modelId) => !listed.has(modelId.toLowerCase()))
  const lookupBroken = unlisted ? await lookupUnavailable(lookUp, cards[0]?.id) : null

  return observeEach(modelIds, async (modelId) => {
    const details = listed.get(modelId.toLowerCase())
    if (details) return { kind: 'served', ...details }
    if (lookupBroken) return lookupBroken
    const reply = await lookUp(modelId)
    return (
      refusal(reply, 'not listed; lookup HTTP 404', catalog.isNotFound) ?? {
        kind: 'served',
        ...read(toRecord(reply.body)).details,
      }
    )
  })
}

const bearer = (key: string) => ({ Authorization: `Bearer ${key}` })

/** OpenAI's model objects carry `shutdown_date` once a retirement is announced. */
const readOpenAIModel = (item: Record<string, unknown>): ModelCard => ({
  details: { retiresOn: toIsoDate(item.shutdown_date) },
})

const mistralCardSchema = z.object({
  aliases: z.array(z.string()).nullish(),
  deprecation: z.string().nullish(),
  deprecation_replacement_model: z.string().nullish(),
})

/** Mistral's model cards name their aliases, deprecation date and replacement model. */
function readMistralModel(item: Record<string, unknown>): ModelCard {
  const card = mistralCardSchema.safeParse(item).data
  return {
    aliases: card?.aliases ?? [],
    details: {
      retiresOn: toIsoDate(card?.deprecation),
      replacement: card?.deprecation
        ? (card.deprecation_replacement_model ?? undefined)
        : undefined,
    },
  }
}

/** Anthropic's list names dated ids, not the aliases the catalog uses; its lookup resolves both. */
const lookUpAnthropicModel: ModelProbe = async (modelId, key, deadline) => {
  const reply = await call(
    `https://api.anthropic.com/v1/models/${encodeURIComponent(modelId)}`,
    { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } },
    deadline
  )
  const isNotFound = (body: unknown) => errorField(body, 'type') === 'not_found_error'
  return refusal(reply, 'lookup HTTP 404', isNotFound) ?? { kind: 'served' }
}

const geminiProbeReplySchema = z.object({
  modelStatus: z
    .object({ modelStage: z.string().optional(), retirementTime: z.string().optional() })
    .optional(),
})

/** Gemini stages after which a model is on its way out. */
const GEMINI_RETIRING_STAGES = new Set(['LEGACY', 'DEPRECATED', 'RETIRED'])

/** Gemini's model list shows no lifecycle, but a generation reports the model's status. */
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
  const refused = refusal(reply, 'generateContent HTTP 404', isNotFound)
  if (refused) return refused
  const status = geminiProbeReplySchema.safeParse(reply.body).data?.modelStatus
  const stage = status?.modelStage
  return {
    kind: 'served',
    retiresOn: toIsoDate(status?.retirementTime),
    stage: stage && GEMINI_RETIRING_STAGES.has(stage) ? stage : undefined,
  }
}

/** Z.ai's code for a model it does not know. */
const ZAI_UNKNOWN_MODEL_CODE = '1211'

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
  const rawCode = errorField(reply.body, 'code')
  const code = rawCode === undefined ? undefined : String(rawCode)
  if (code === ZAI_UNKNOWN_MODEL_CODE) {
    return { kind: 'gone', evidence: `HTTP ${reply.status}, code ${code}` }
  }
  return unreadStatus(reply.status, code ? `HTTP ${reply.status}, code ${code}` : undefined)
}

const fireworksModelSchema = z.object({
  supportsServerless: z.boolean().optional(),
  deprecationDate: z.unknown().optional(),
})

/** Fireworks' own model record carries the date its serverless deployment is taken down. */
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
  const refused = refusal(reply, 'model record HTTP 404')
  if (refused) return refused
  const record = fireworksModelSchema.parse(reply.body)
  if (record.supportsServerless === false) {
    return { kind: 'gone', evidence: 'no longer served serverless' }
  }
  return { kind: 'served', retiresOn: toIsoDate(record.deprecationDate) }
}

/** How the check reads each provider it can: a model list where there is one, else a probe. */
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
  mistral: { baseUrl: 'https://api.mistral.ai/v1', headers: bearer, read: readMistralModel },
}

export const RETIREMENT_PROVIDERS = Object.keys(RETIREMENT_SOURCES)

/**
 * Sim's own key for `provider`: its hosted key pool, or Mistral's platform key, whose model list
 * announces deprecation dates for every Mistral model.
 */
function platformKey(provider: string): string | undefined {
  if (provider === 'mistral') return env.MISTRAL_API_KEY
  const pool = hostedKeyPool(provider)
  return hasRotatingApiKey(pool) ? getRotatingApiKey(pool) : undefined
}

/**
 * Asks `provider` about `modelIds` with Sim's own key, giving up at `deadline`; never throws. A
 * hosted provider with no source is unread but not lasting: that gap is known, not a breakage.
 */
export async function observeProvider(
  provider: string,
  modelIds: string[],
  deadline: AbortSignal
): Promise<ProviderObservation> {
  const source = RETIREMENT_SOURCES[provider]
  if (!source) return { kind: 'unread', evidence: 'no retirement source', lasting: false }
  const key = platformKey(provider)
  if (!key) return { kind: 'unread', evidence: 'no platform key', lasting: true }
  try {
    const models =
      typeof source === 'function'
        ? await observeEach(modelIds, (modelId) => source(modelId, key, deadline))
        : await observeListedCatalog(source, modelIds, key, deadline)
    return { kind: 'read', models }
  } catch (error) {
    return unreadFailure(error)
  }
}
