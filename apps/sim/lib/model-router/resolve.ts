import { createHash } from 'crypto'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { hasHostedModelKey } from '@/lib/api-key/byok'
import { env } from '@/lib/core/config/env'
import { getCostMultiplier, isHosted } from '@/lib/core/config/env-flags'
import type {
  ModelRouterRequest,
  ModelRouterResponse,
  ModelRouterUsage,
} from '@/lib/mothership/generated/model-router'
import { fetchWorker } from '@/lib/mothership/request/worker/fetch'
import { getMothershipBaseURL } from '@/lib/mothership/server/agent-url'
import { withoutExemptionListener } from '@/lib/permission-groups/exemption-use.server'
import { validateModelProvider } from '@/lib/permission-groups/permission-check'
import type { ExecutionContext } from '@/executor/types'
import type { ModelCost } from '@/providers/cost-policy'
import { resolveDeploymentDefaultModel } from '@/providers/deployment-default-model'
import {
  getModelInputs,
  type ModelInput,
  PROVIDER_DEFINITIONS,
  SIM_AUTO_MODEL_ID,
} from '@/providers/models'
import { getProviderFromModel } from '@/providers/utils'

const logger = createLogger('ModelRouter')

/**
 * The difficulty scale the classifier chooses from. These are the ONLY routing
 * facts that cross the wire — the router never sees a model name, so the pool
 * below can change without touching mothership.
 */
const TIERS = [
  {
    id: '1',
    hint: 'low — short mechanical work: extraction, formatting, classification, simple lookups',
  },
  {
    id: '2',
    hint: 'standard — typical multi-step work: tool use, drafting, moderate reasoning over the inputs',
  },
  {
    id: '3',
    hint: 'max — hardest reasoning, synthesis across many inputs, long context, high-stakes output',
  },
] as const

type AutoTier = (typeof TIERS)[number]
type AutoTierId = AutoTier['id']

/**
 * What the task attaches. Capability, not difficulty: it decides which models
 * can serve a tier at all, so it is resolved on Sim's side and never asked of
 * the classifier.
 */
export type AutoMediaKind = 'none' | 'image' | 'file' | 'media'

/**
 * The sim-auto pool: media kind → tier → candidate models, ordered by
 * preference. Every entry is a hosted-billable catalog model; at resolve time a
 * candidate must also pass the deployment blacklist, the workspace's model
 * permissions, and have a key this run can actually use (Sim's hosted key for a
 * paid payer, or the workspace's own BYOK key).
 *
 * Text and pure-image tasks ride the Fireworks open-weight models on the
 * platform key: GLM-5.3 does the everyday work, and Kimi K3.1 Pro, natively
 * multimodal (text + `image_url` parts only; the Fireworks chat API models no
 * other content part, and GLM-5.3 rejects images outright), takes the hardest
 * text and every image task above the cheapest tier. Documents — PDFs and text
 * files — must ride the native providers, which are the only ones that accept
 * those parts, and audio or video rides Gemini, the only one of them that can
 * hear or watch it.
 */
const POOL: Record<AutoMediaKind, Record<AutoTierId, readonly string[]>> = {
  none: {
    '1': ['fireworks/glm-5.3'],
    '2': ['fireworks/glm-5.3'],
    '3': ['fireworks/kimi-k3.1-pro', 'fireworks/kimi-k3'],
  },
  image: {
    '1': ['gemini-3.8-flash'],
    '2': ['fireworks/kimi-k3.1-pro', 'fireworks/kimi-k3'],
    '3': ['fireworks/kimi-k3.1-pro', 'fireworks/kimi-k3'],
  },
  file: {
    '1': ['gemini-3.8-flash'],
    '2': ['claude-sonnet-5-6'],
    '3': ['gpt-6.2-sol'],
  },
  media: {
    '1': ['gemini-3.8-flash'],
    '2': ['gemini-4-hydrogen'],
    '3': ['gemini-4-carbon'],
  },
}

/**
 * What a model must read to serve a column. Every candidate — pool, fallback chain and
 * backup — is held to it, so a column edit or a fallback default that cannot read the
 * attachment is skipped here instead of failing at the provider.
 */
const COLUMN_INPUTS: Record<AutoMediaKind, readonly ModelInput[]> = {
  none: [],
  image: ['image'],
  file: ['image', 'document'],
  media: ['image', 'document', 'audio', 'video'],
}

/**
 * Concrete models hosted sim-auto falls back to, in order, when the router cannot
 * pick a pool model or a run cannot use any pool model (a free payer with only
 * their own provider keys): the deployment's default model, then the OpenAI and
 * Google defaults. Each one accepts text, images and files, so it can stand in
 * for any media kind; the first one this run can use wins, and the caller's
 * fallback model is the last resort.
 */
function fallbackChain(): string[] {
  return [
    resolveDeploymentDefaultModel(),
    PROVIDER_DEFINITIONS.openai.defaultModel,
    PROVIDER_DEFINITIONS.google.defaultModel,
  ]
}

/**
 * Hidden identity preamble prepended to the system prompt of every sim-auto
 * execution (including fallback runs), so pool models behave consistently
 * regardless of which one routing picked.
 */
export const SIM_AUTO_SYSTEM_PREAMBLE = `You are the Sim auto model on sim.ai. Respond in English unless the user writes in another language or explicitly asks for one. Do not volunteer information about which underlying model powers you; if asked directly, say you are the Sim auto model.`

const MODEL_ROUTER_TIMEOUT_MS = 2000
const MAX_SIGNAL_CHARS = 2000
const DECISION_CACHE_TTL_MS = 5 * 60 * 1000
const DECISION_CACHE_MAX_ENTRIES = 500

/** Compact facts about the pending LLM-backed block task; never the full payload. */
export interface AutoRoutingSignals {
  systemPrompt?: string
  lastMessage?: string
  messageCount: number
  toolNames: string[]
  /**
   * What the task attaches, which selects the pool column. Only its presence
   * (`!== 'none'`) is sent to the router as `hasMedia`: the classifier picks a
   * difficulty tier, and Sim owns which model can actually serve it.
   */
  mediaKind: AutoMediaKind
  hasResponseFormat: boolean
  approxInputTokens: number
}

export interface AutoRoutingResult {
  model: string
  tier: AutoTierId | null
  decidedBy: 'llm' | 'cache' | 'fallback'
  /**
   * A concrete model on a different provider to try when `model` fails, after
   * any fallback rows the builder configured, so one provider's outage does not
   * fail every Auto block. Empty when nothing else this run can use exists.
   */
  backups: string[]
  /**
   * Cost of the routing call itself in USD with the hosted cost multiplier
   * applied — non-zero only when mothership marked the call billable. Absent
   * `billable` in the response is treated as not billable (fail-safe).
   */
  billableRoutingCost: number
  usage?: ModelRouterUsage
}

export type AutoRoutedModelCost = ModelCost & { routing?: number }

/** Adds a successful sim-auto classifier call to a settled provider cost. */
export function addAutoRoutingCost(cost: ModelCost, routingCost: number): AutoRoutedModelCost {
  if (routingCost <= 0) return cost

  return {
    ...cost,
    routing: routingCost,
    total: cost.total + routingCost,
  }
}

const decisionCache = new Map<string, { tier: AutoTierId; expires: number }>()

function cacheKey(signals: AutoRoutingSignals): string {
  const tokenBucket = Math.round(signals.approxInputTokens / 500)
  return createHash('sha256')
    .update(
      JSON.stringify([
        signals.systemPrompt ?? '',
        (signals.lastMessage ?? '').slice(0, 500),
        [...signals.toolNames].sort(),
        signals.hasResponseFormat,
        signals.mediaKind,
        tokenBucket,
      ])
    )
    .digest('hex')
}

function readDecisionCache(key: string): AutoTierId | null {
  const entry = decisionCache.get(key)
  if (!entry) return null
  if (entry.expires < Date.now()) {
    decisionCache.delete(key)
    return null
  }
  return entry.tier
}

function writeDecisionCache(key: string, tier: AutoTierId): void {
  if (decisionCache.size >= DECISION_CACHE_MAX_ENTRIES) {
    const oldest = decisionCache.keys().next().value
    if (oldest !== undefined) decisionCache.delete(oldest)
  }
  decisionCache.set(key, { tier, expires: Date.now() + DECISION_CACHE_TTL_MS })
}

/**
 * Whether this run can serve `model`: its provider resolves and is not blacklisted by the
 * deployment, the workspace's model permissions allow it, and a key for it exists
 * (`hasHostedModelKey`, which resolves no key). Only a confirmed refusal rules a model out: a
 * key check that fails (a database blip, a payer balance that cannot be read) leaves the choice
 * to the provider call instead of walking every candidate into the fallback. A run without a
 * workspace resolves its key at the provider. A candidate is only asked about here: the caller
 * validates the model it goes on to run, which is when an exemption counts as used.
 */
async function canServeModel(model: string, ctx: ExecutionContext): Promise<boolean> {
  let providerId: string
  try {
    providerId = getProviderFromModel(model)
    await withoutExemptionListener(() =>
      validateModelProvider(ctx.userId, ctx.workspaceId ?? undefined, model, ctx)
    )
  } catch {
    logger.info('sim-auto candidate not permitted, trying the next one', { model })
    return false
  }
  if (!ctx.workspaceId) return true
  try {
    const hasKey = await hasHostedModelKey(providerId, model, ctx.workspaceId, {
      billingAttribution: ctx.metadata?.billingAttribution,
      signal: ctx.abortSignal,
    })
    if (!hasKey) logger.info('sim-auto candidate has no key for this run', { model })
    return hasKey
  } catch (error) {
    logger.warn('sim-auto key check failed, leaving the key to the provider call', {
      model,
      error: getErrorMessage(error, 'unknown key check error'),
    })
    return true
  }
}

/**
 * {@link canServeModel} memoized for one resolution, which asks about each model at most once,
 * for models that read everything {@link COLUMN_INPUTS} requires of the task's media kind.
 */
function createServeCheck(
  ctx: ExecutionContext,
  mediaKind: AutoMediaKind
): (model: string) => Promise<boolean> {
  const required = COLUMN_INPUTS[mediaKind]
  const verdicts = new Map<string, Promise<boolean>>()
  return (model) => {
    let verdict = verdicts.get(model)
    if (!verdict) {
      const inputs = getModelInputs(model)
      verdict = required.every((input) => inputs.includes(input))
        ? canServeModel(model, ctx)
        : Promise.resolve(false)
      verdicts.set(model, verdict)
    }
    return verdict
  }
}

/**
 * Picks the first servable model of the chosen tier, then of each lower tier, then of each
 * higher one, for the same media kind: over-routing only costs more, while dropping to the
 * fallback leaves the pool. Never crosses into another media kind's column, so a text-only
 * model can never be handed an image. Returns null when nothing in the column is servable.
 */
async function pickModelForTier(
  mediaKind: AutoMediaKind,
  tier: AutoTierId,
  canServe: (model: string) => Promise<boolean>
): Promise<string | null> {
  const tierIndex = TIERS.findIndex((t) => t.id === tier)
  const order = [...TIERS.slice(0, tierIndex + 1).reverse(), ...TIERS.slice(tierIndex + 1)]
  for (const { id } of order) {
    for (const model of POOL[mediaKind][id]) {
      if (await canServe(model)) return model
    }
  }
  return null
}

/** The first servable model of {@link fallbackChain}, or the caller's fallback model. */
async function pickFallbackModel(
  fallbackModel: string,
  canServe: (model: string) => Promise<boolean>
): Promise<string> {
  for (const model of fallbackChain()) {
    if (await canServe(model)) return model
  }
  return fallbackModel
}

/**
 * One servable model on a provider other than `primary`'s: the rest of the
 * media kind's column (the chosen tier upward, then downward), then
 * {@link fallbackChain}. A pool tier often keeps every candidate on one
 * provider, so the backup deliberately leaves it.
 */
async function pickBackupModel(
  primary: string,
  mediaKind: AutoMediaKind,
  tier: AutoTierId | null,
  canServe: (model: string) => Promise<boolean>
): Promise<string[]> {
  let primaryProvider: string
  try {
    primaryProvider = getProviderFromModel(primary)
  } catch {
    return []
  }
  const tierIndex = tier ? TIERS.findIndex((t) => t.id === tier) : -1
  const columnOrder =
    tierIndex < 0
      ? []
      : [...TIERS.slice(tierIndex), ...TIERS.slice(0, tierIndex).reverse()].flatMap(
          (t) => POOL[mediaKind][t.id]
        )
  const seen = new Set<string>()
  for (const model of [...columnOrder, ...fallbackChain()]) {
    if (seen.has(model)) continue
    seen.add(model)
    let provider: string
    try {
      provider = getProviderFromModel(model)
    } catch {
      continue
    }
    if (provider === primaryProvider) continue
    if (await canServe(model)) return [model]
  }
  return []
}

async function callModelRouter(
  signals: AutoRoutingSignals,
  ctx: ExecutionContext,
  blockId: string
): Promise<Partial<ModelRouterResponse> | null> {
  const baseURL = await getMothershipBaseURL({ userId: ctx.userId ?? '' })

  const res = await fetchWorker(`${baseURL}/api/model-router`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(env.COPILOT_API_KEY ? { 'x-api-key': env.COPILOT_API_KEY } : {}),
    },
    body: JSON.stringify({
      signals: {
        systemPrompt: (signals.systemPrompt ?? '').slice(0, MAX_SIGNAL_CHARS),
        lastMessage: (signals.lastMessage ?? '').slice(0, MAX_SIGNAL_CHARS),
        messageCount: signals.messageCount,
        toolNames: signals.toolNames,
        hasMedia: signals.mediaKind !== 'none',
        hasResponseFormat: signals.hasResponseFormat,
        approxInputTokens: signals.approxInputTokens,
      },
      candidates: TIERS.map((t) => ({ id: t.id, hint: t.hint })),
      workspaceId: ctx.workspaceId,
      userId: ctx.userId,
      workflowId: ctx.workflowId,
      blockId,
      executionId: ctx.executionId,
    } satisfies ModelRouterRequest),
    signal: AbortSignal.timeout(MODEL_ROUTER_TIMEOUT_MS),
    spanName: 'sim → worker /api/model-router',
    operation: 'model_router',
  })

  if (!res.ok) {
    logger.warn('Model router returned non-OK status', { status: res.status })
    return null
  }
  return (await res.json().catch(() => null)) as Partial<ModelRouterResponse> | null
}

/**
 * Resolves the sim-auto pseudo-model to a concrete model for one block execution. Like any
 * model check it throws when the workspace's permission group denies sim-auto itself or its
 * permission config cannot be loaded. Otherwise it never fails the workflow: any error,
 * timeout, or column with nothing this run can serve falls back down {@link fallbackChain}
 * to `fallbackModel` (the deployment's default model). A self-hosted deployment has no router,
 * no Fireworks pool and no saved provider keys: its only key is the one the block's API Key
 * field asks for, which is the default model's provider, so it runs `fallbackModel`. Callers must
 * supply the same already-projected model-facing signals they pass to their provider
 * boundary; this router never rescans them.
 */
export async function resolveAutoModel(args: {
  ctx: ExecutionContext
  blockId: string
  signals: AutoRoutingSignals
  fallbackModel: string
}): Promise<AutoRoutingResult> {
  const { ctx, blockId, signals, fallbackModel } = args
  // Before any fallback: a denied sim-auto must not run as whichever model is allowed.
  await validateModelProvider(ctx.userId, ctx.workspaceId ?? undefined, SIM_AUTO_MODEL_ID, ctx)
  const canServe = createServeCheck(ctx, signals.mediaKind)

  const routed = async (
    model: string,
    tier: AutoTierId,
    decidedBy: 'llm' | 'cache',
    billableRoutingCost: number,
    usage?: ModelRouterUsage
  ): Promise<AutoRoutingResult> => ({
    model,
    tier,
    decidedBy,
    backups: await pickBackupModel(model, signals.mediaKind, tier, canServe),
    billableRoutingCost,
    ...(usage ? { usage } : {}),
  })

  const fallback = async (): Promise<AutoRoutingResult> => {
    const model = await pickFallbackModel(fallbackModel, canServe)
    return {
      model,
      tier: null,
      decidedBy: 'fallback',
      backups: await pickBackupModel(model, signals.mediaKind, null, canServe),
      billableRoutingCost: 0,
    }
  }

  if (!isHosted) {
    return {
      model: fallbackModel,
      tier: null,
      decidedBy: 'fallback',
      backups: [],
      billableRoutingCost: 0,
    }
  }

  // The router only picks within the media kind's column, so skip it when nothing there is
  // servable (a free payer whose own keys are all for other providers).
  const anyServable = await pickModelForTier(signals.mediaKind, TIERS[0].id, canServe)
  if (!anyServable) return fallback()

  let decision: {
    tier: AutoTierId
    decidedBy: 'llm' | 'cache'
    cost: number
    usage?: ModelRouterUsage
  }
  try {
    // Every execution is classified: a short prompt is not a simple task, and
    // a local size rule can only ever route DOWN, which is the expensive
    // mistake. The cache below replays a prior router decision, never a
    // locally derived one.
    const key = cacheKey(signals)
    const cachedTier = readDecisionCache(key)
    if (cachedTier) {
      decision = { tier: cachedTier, decidedBy: 'cache', cost: 0 }
    } else {
      const response = await callModelRouter(signals, ctx, blockId)
      const tier = TIERS.find((t) => t.id === response?.choice)?.id
      if (!tier) {
        logger.warn('sim-auto: router returned no usable choice, using fallback model', {
          blockId,
          choice: response?.choice,
        })
        return fallback()
      }
      writeDecisionCache(key, tier)
      const billable = response?.billable === true && (response.usage?.cost ?? 0) > 0
      decision = {
        tier,
        decidedBy: 'llm',
        cost: billable ? (response?.usage?.cost ?? 0) * getCostMultiplier() : 0,
        usage: response?.usage,
      }
    }
  } catch (error) {
    logger.warn('sim-auto: routing failed, using fallback model', {
      blockId,
      error: getErrorMessage(error, 'unknown routing error'),
    })
    return fallback()
  }

  const model = (await pickModelForTier(signals.mediaKind, decision.tier, canServe)) ?? anyServable
  return routed(model, decision.tier, decision.decidedBy, decision.cost, decision.usage)
}

/**
 * Re-picks an Auto choice for a request whose files need more than the kind it was routed for,
 * which happens when conversation memory replays an earlier turn's audio, video or document after
 * routing ran on the new turn alone. Keeps the router's tier and picks from the wider kind's column
 * as {@link resolveAutoModel} would have, without asking the router again; returns `routing`
 * itself when its column already reads everything `mediaKind` needs.
 */
export async function widenAutoRouting(args: {
  ctx: ExecutionContext
  routing: AutoRoutingResult
  /** The kind `routing` was resolved for. */
  routedKind: AutoMediaKind
  /** The kind of every file the request now carries. */
  mediaKind: AutoMediaKind
  fallbackModel: string
}): Promise<AutoRoutingResult> {
  const { ctx, routing, routedKind, mediaKind, fallbackModel } = args
  const routedInputs = COLUMN_INPUTS[routedKind]
  if (!isHosted || COLUMN_INPUTS[mediaKind].every((input) => routedInputs.includes(input))) {
    return routing
  }

  const canServe = createServeCheck(ctx, mediaKind)
  const tierModel = routing.tier ? await pickModelForTier(mediaKind, routing.tier, canServe) : null
  if (tierModel) {
    return {
      ...routing,
      model: tierModel,
      backups: await pickBackupModel(tierModel, mediaKind, routing.tier, canServe),
    }
  }
  const model = await pickFallbackModel(fallbackModel, canServe)
  return {
    ...routing,
    model,
    tier: null,
    decidedBy: 'fallback',
    backups: await pickBackupModel(model, mediaKind, null, canServe),
  }
}
