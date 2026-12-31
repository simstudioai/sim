import { LIST_PRICE_POLICY, type PricedModelCost, priceModelUsage } from '@/providers/cost-policy'
import type { GeminiUsage } from '@/providers/gemini/types'

/**
 * One Gemini response's tokens split into the buckets that price differently.
 * `input` is the uncached remainder, so `input + cacheRead` is the prompt total
 * Gemini reported.
 */
export interface GeminiTokenSplit {
  input: number
  output: number
  cacheRead: number
  /** The audio share of `input` and `cacheRead`, which some models price higher. */
  audio?: { input: number; cacheRead: number }
}

/**
 * Splits a generateContent usage payload into the uncached prompt remainder and
 * the cache read.
 *
 * Gemini's implicit context cache (on by default from 2.5 onward) reports
 * `cachedContentTokenCount` as a subset of `promptTokenCount`. Charging the
 * prompt total at the base input rate therefore bills cache hits at full price;
 * the subtraction is what routes them to the model's discounted `cachedInput`
 * rate instead.
 */
export function splitGeminiUsage(usage: GeminiUsage): GeminiTokenSplit {
  const prompt = Math.max(0, usage.promptTokenCount)
  // Clamped to the prompt total: a payload reporting more cached tokens than it
  // processed would otherwise bill more input than the request contained.
  const cacheRead = Math.min(Math.max(0, usage.cachedContentTokenCount), prompt)
  const input = prompt - cacheRead
  // Each audio count is clamped to the bucket it is part of, for the same reason.
  const audioCacheRead = Math.min(Math.max(0, usage.cachedAudioTokenCount ?? 0), cacheRead)
  const audioInput = Math.min(
    Math.max(0, (usage.audioPromptTokenCount ?? 0) - audioCacheRead),
    input
  )

  return {
    input,
    output: usage.candidatesTokenCount,
    cacheRead,
    ...(audioInput + audioCacheRead > 0 && {
      audio: { input: audioInput, cacheRead: audioCacheRead },
    }),
  }
}

/**
 * Prices a split through the shared cache-aware pricing function. With no cache
 * hit this matches pricing the whole prompt total at the base input rate.
 *
 * Always at list price. Billability and the margin are applied once, centrally,
 * by `executeProviderRequest` — a provider applying them here would double-count
 * the multiplier.
 */
export function priceGeminiTokens(model: string, split: GeminiTokenSplit): PricedModelCost {
  return priceModelUsage(model, split, LIST_PRICE_POLICY)
}
