import type { TokenUsage } from '@aws-sdk/client-bedrock-runtime'
import { toAnthropicModelUsage } from '@/providers/anthropic/usage'
import { getBedrockBaseModelId } from '@/providers/bedrock/model-id'
import { LIST_PRICE_POLICY, priceModelUsage } from '@/providers/cost-policy'
import { type ModelUsage, roundCost } from '@/providers/pricing'
import type { ModelPricing } from '@/providers/types'

export interface BedrockStreamUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens?: number
  cacheWriteInputTokens?: number
  cacheDetails?: TokenUsage['cacheDetails']
}

/**
 * Converse reports uncached input separately from cache reads and writes
 * (`total input = inputTokens + cacheReadInputTokens + cacheWriteInputTokens`).
 */
export function toBedrockConversationUsage(
  usage: Partial<BedrockStreamUsage> | undefined,
  model: string
): ModelUsage | undefined {
  if (!usage) return undefined
  if (getBedrockBaseModelId(model).startsWith('anthropic.')) {
    return toAnthropicModelUsage({
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cache_read_input_tokens: usage.cacheReadInputTokens,
      cache_creation_input_tokens: usage.cacheWriteInputTokens,
      ...(usage.cacheDetails
        ? {
            cache_creation: {
              ephemeral_5m_input_tokens: usage.cacheDetails.reduce(
                (total, detail) => total + (detail.ttl === '5m' ? (detail.inputTokens ?? 0) : 0),
                0
              ),
              ephemeral_1h_input_tokens: usage.cacheDetails.reduce(
                (total, detail) => total + (detail.ttl === '1h' ? (detail.inputTokens ?? 0) : 0),
                0
              ),
            },
          }
        : {}),
    })
  }
  return {
    input: usage.inputTokens ?? 0,
    output: usage.outputTokens ?? 0,
    ...(usage.cacheReadInputTokens ? { cacheRead: usage.cacheReadInputTokens } : {}),
    ...(usage.cacheWriteInputTokens
      ? { cacheWrites: [{ tokens: usage.cacheWriteInputTokens, inputRateMultiplier: 1 }] }
      : {}),
  }
}

/** One provider request's Bedrock usage, kept per model call so pricing tiers apply per prompt. */
interface BedrockUsageAccumulator {
  model: string
  turns: ModelUsage[]
}

/**
 * Starts a request's usage. The catalog prices base models, so a geographic or global
 * inference profile (`bedrock/us.…`, `bedrock/us-gov.…`, `bedrock/global.…`) prices as the
 * model it routes to; unknown models and ARNs keep their id and price as before.
 */
export function createBedrockUsageAccumulator(model: string): BedrockUsageAccumulator {
  return { model: `bedrock/${getBedrockBaseModelId(model)}`, turns: [] }
}

/** Adds one Converse or ConverseStream response's usage. */
export function addBedrockUsage(
  accumulator: BedrockUsageAccumulator,
  usage: Partial<BedrockStreamUsage> | undefined
): void {
  const turn = toBedrockConversationUsage(usage, accumulator.model)
  if (turn) accumulator.turns.push(turn)
}

/** Block tokens for one request; cache fields appear only when a call reported cache usage. */
interface BedrockUsageTokens {
  input: number
  output: number
  total: number
  cacheRead?: number
  cacheWrite?: number
}

function sumCacheWrites(usage: ModelUsage): number {
  return (usage.cacheWrites ?? []).reduce((total, write) => total + write.tokens, 0)
}

/**
 * Block tokens for the accumulated calls. Cache reads and writes count toward the total and
 * appear only when a call reported them, so a request that never touched the cache keeps the
 * `{ input, output, total }` shape.
 */
export function buildBedrockUsageTokens(accumulator: BedrockUsageAccumulator): BedrockUsageTokens {
  let input = 0
  let output = 0
  let cacheRead = 0
  let cacheWrite = 0
  for (const turn of accumulator.turns) {
    input += turn.input
    output += turn.output
    cacheRead += turn.cacheRead ?? 0
    cacheWrite += sumCacheWrites(turn)
  }
  return {
    input,
    output,
    total: input + output + cacheRead + cacheWrite,
    ...(cacheRead > 0 || cacheWrite > 0 ? { cacheRead, cacheWrite } : {}),
  }
}

/**
 * List-price cost of the accumulated calls: uncached input at the input rate, cache reads at
 * the catalog's `cachedInput` rate, and cache writes at the input rate times their premium.
 * Billability and margin are applied centrally by `executeProviderRequest`.
 */
export function buildBedrockUsageCost(accumulator: BedrockUsageAccumulator): {
  input: number
  output: number
  total: number
  pricing: ModelPricing
} {
  const emptyCost = priceModelUsage(accumulator.model, { input: 0, output: 0 }, LIST_PRICE_POLICY)
  let input = 0
  let output = 0
  for (const turn of accumulator.turns) {
    const turnCost = priceModelUsage(accumulator.model, turn, LIST_PRICE_POLICY)
    input += turnCost.input
    output += turnCost.output
  }
  input = roundCost(input)
  output = roundCost(output)
  return { input, output, total: roundCost(input + output), pricing: emptyCost.pricing }
}
