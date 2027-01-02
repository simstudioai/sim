import {
  type Content,
  FunctionCallingConfigMode,
  type GenerateContentConfig,
  type Schema,
} from '@google/genai'
import type { GeminiProviderType } from '@/providers/gemini/types'
import { cleanSchemaForGemini } from '@/providers/google/utils'
import type { ProviderRequest } from '@/providers/types'
import { isGemini3OrLaterModel, isGemini4OrLaterModel } from '@/providers/utils'

/** Applies the response schema only on turns that can accept it alongside their tool configuration. */
export function applyGeminiResponseFormat(
  config: GenerateContentConfig,
  responseFormat: ProviderRequest['responseFormat'],
  model: string
): void {
  if (!responseFormat) return

  if (config.toolConfig?.functionCallingConfig?.mode === FunctionCallingConfigMode.ANY) {
    config.responseMimeType = undefined
    config.responseSchema = undefined
    config.responseJsonSchema = undefined
    return
  }

  if (config.tools?.length && !isGemini3OrLaterModel(model)) return

  config.responseMimeType = 'application/json'
  if (isGemini3OrLaterModel(model)) {
    config.responseJsonSchema = responseFormat.schema
  } else {
    config.responseSchema = cleanSchemaForGemini(responseFormat.schema) as Schema
  }
}

/**
 * The shortest prefix Gemini 4 caches, 4,096 tokens, at three UTF-8 bytes a token. That is a low
 * estimate for prose, so a system prompt near the limit keeps its cache.
 */
const MIN_CACHEABLE_PREFIX_BYTES = 4_096 * 3

/**
 * Turns off cache writes on a Gemini 4 request whose prompt nothing will reuse. Google bills those
 * writes at 1.25x the input rate from 2027-01-12 and does not report them, so they cannot be priced.
 * Cache reads still apply.
 *
 * Unless the caller says, a prompt counts as reused when it has tools, an earlier reply, or a system
 * prompt long enough to be cached alone. Vertex AI does not accept the setting. It goes through
 * `extraBody` because the installed SDK has no field for it.
 */
export function disableUnusedCacheWrites(
  config: GenerateContentConfig,
  contents: Content[],
  systemPrompt: string,
  request: ProviderRequest,
  providerType: GeminiProviderType
): void {
  if (providerType !== 'google' || !isGemini4OrLaterModel(request.model)) return

  const reusesPrompt =
    request.reusesPrompt ??
    (Boolean(config.tools?.length) ||
      contents.some((content) => content.role === 'model') ||
      Buffer.byteLength(systemPrompt, 'utf8') >= MIN_CACHEABLE_PREFIX_BYTES)
  if (reusesPrompt) return

  config.httpOptions = { extraBody: { cacheControl: { mode: 'OFF' } } }
}
