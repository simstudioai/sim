/**
 * Comprehensive provider definitions - Single source of truth
 * This file contains all provider and model information including:
 * - Model lists
 * - Pricing information
 * - Model capabilities (temperature support, etc.)
 * - Provider configurations
 */

import type React from 'react'
import {
  AnthropicIcon,
  AzureIcon,
  BasetenIcon,
  BedrockIcon,
  CerebrasIcon,
  DeepseekIcon,
  FireworksIcon,
  GeminiIcon,
  GroqIcon,
  KieIcon,
  KimiIcon,
  LitellmIcon,
  MetaIcon,
  MistralIcon,
  NvidiaIcon,
  OllamaIcon,
  OpenAIIcon,
  OpenRouterIcon,
  SakanaIcon,
  TogetherIcon,
  TypeSafeIcon,
  VercelIcon,
  VertexIcon,
  VllmIcon,
  xAIIcon,
  ZaiIcon,
} from '@/components/icons'
import { MiniMaxIcon } from '@/components/icons/minimax'
import { NebiusIcon } from '@/components/icons/nebius'
import { QwenIcon } from '@/components/icons/qwen'
import { ThinkingMachinesIcon } from '@/components/icons/thinking-machines'
import { LARGE_VALUE_THRESHOLD_BYTES } from '@/lib/execution/payloads/large-value-ref'
import { type ProviderDeclaration, resolveProviderDeclarations } from '@/providers/model-mirrors'
import type { OpenModelId } from '@/providers/open-models'
import type { ModelPricing, ProviderId } from '@/providers/types'

/** How a model's thinking appears on the agent-events stream. */
export type ThinkingStreamVisibility = 'full' | 'summary' | 'none'

/** A kind of attached file a model can read, matching the content type an upload resolves to. */
export type ModelInput = 'image' | 'document' | 'audio' | 'video'

export interface ModelCapabilities {
  temperature?: {
    min: number
    max: number
  }
  toolUsageControl?: boolean
  /** Whether tools can be forced. Defaults to toolUsageControl when omitted. */
  forcedToolUse?: boolean
  computerUse?: boolean
  nativeStructuredOutputs?: boolean
  /** Maximum supported output tokens for this model */
  maxOutputTokens?: number
  reasoningEffort?: {
    values: string[]
    /** Overrides the provider's default visibility for streamed reasoning. */
    streamed?: ThinkingStreamVisibility
  }
  verbosity?: {
    values: string[]
  }
  /**
   * Model accepts caller-placed prompt-cache breakpoints, so caching is a real
   * opt-in with a cost tradeoff (writes carry a premium over base input).
   *
   * Absent for providers whose caching is automatic and free — OpenAI and
   * Gemini implicit caching need no switch, and exposing one would imply a
   * control that does not exist.
   */
  promptCaching?: {
    /** Prefixes shorter than this are silently not cached by the vendor. */
    minimumCacheableTokens: number
  }
  thinking?: {
    levels: string[]
    default?: string
    /**
     * What this model's thinking looks like on the agent-events stream:
     * `full` raw thinking deltas, `summary` summaries only, or `none` (the
     * provider withholds thinking text entirely, e.g. the newest Claude
     * models default to omitted thinking display). Anthropic-family models
     * must set this explicitly since visibility varies per model generation —
     * `bun run check:agent-stream-docs` enforces it. Other families fall back
     * to the per-provider defaults in {@link getThinkingStreamVisibility}.
     */
    streamed?: ThinkingStreamVisibility
    /**
     * Explicit API mode for the pickers' `none` level on models that think by
     * default. Omitted, `none` sends no thinking config, except on Gemini 3+, which
     * has no off switch and sends its lowest declared level instead.
     */
    noneMode?: 'between_tools' | 'disabled'
    /** Whether forced tool choice can be combined with configured thinking. */
    forcedToolUse?: boolean
  }
  /** Uses native state and questions instead of a conversational prompt. */
  evaluation?: boolean
  /** Whether this model supports conversation memory. Defaults to true if omitted. */
  memory?: boolean
  /**
   * The kinds of attached file the model reads. A provider sets it for its whole family and a
   * model only where it differs; absent means the model reads no attachments. A model missing a
   * kind here is refused that kind everywhere: in Auto routing, the editor and the run. Which
   * formats of a kind arrive intact is the provider adapter's concern (`providers/attachments.ts`).
   */
  inputs?: readonly ModelInput[]
}

export interface ModelDefinition {
  id: string
  pricing: ModelPricing
  capabilities: ModelCapabilities
  contextWindow?: number
  /** ISO date string (YYYY-MM-DD) when the model was first publicly released */
  releaseDate?: string
  /** Promotes this model on public catalog surfaces, independently of workflow recommendations. */
  featured?: boolean
  recommended?: boolean
  speedOptimized?: boolean
  /**
   * Sim's own key cannot run this model, so it is never hosted or billed even where its
   * provider's other models are: it runs on the workspace's BYOK key or the caller's own.
   */
  byokOnly?: boolean
  /**
   * The open-weight model this entry serves when other providers serve the same weights.
   * Presentation only: pickers group the hosts under one readable name (`open-models.ts`);
   * the id, routing, and billing are unchanged.
   */
  openModel?: OpenModelId
  /**
   * Post-availability lifecycle, mirroring `BlockConfig.sunset`. `legacy` —
   * superseded but still callable (amber); `deprecated` — the provider retired
   * it and API calls now fail (red). `deprecated` models are hidden from pickers
   * but stay {@link isKnownModelId} so existing pinned workflows still validate.
   *
   * `replacedBy` names the model a `deprecated` one runs on instead
   * ({@link getModelSuccessor}): a current model of the same provider, so the
   * workspace's key and BYOK entry still apply. Every `deprecated` model sets it,
   * to `null` where nothing can stand in: Azure always runs the deployment the
   * customer's endpoint names, and a deep-research agent has no chat equivalent.
   */
  sunset?: {
    status: 'legacy' | 'deprecated'
    replacedBy?: string | null
  }
}

export interface ProviderDefinition {
  id: string
  name: string
  description: string
  models: ModelDefinition[]
  defaultModel: string
  modelPatterns?: RegExp[]
  icon?: React.ComponentType<{ className?: string }>
  /** Brand color used in charts and visualizations (hex string) */
  color?: string
  /** True when this provider re-hosts other providers' models (e.g. Azure, Bedrock, OpenRouter) */
  isReseller?: boolean
  capabilities?: ModelCapabilities
  contextInformationAvailable?: boolean
  /** Agent-block file attachment limit and large-file delivery for this provider. */
  fileAttachment?: ProviderFileAttachment
}

/**
 * How a provider accepts agent-block attachments larger than the inline base64 threshold:
 * `files-api` uploads to the provider Files API, `remote-url` passes a signed URL the
 * provider fetches itself, `inline` means base64-only (no large-file path).
 */
export type ProviderFileAttachmentStrategy = 'inline' | 'files-api' | 'remote-url'

export interface ProviderFileAttachment {
  /** Maximum size of a single attachment the provider accepts, in bytes. */
  maxBytes: number
  strategy: ProviderFileAttachmentStrategy
}

/** Inline base64 attachment cap, also the fallback limit for providers without a large-file path. */
export const INLINE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024

/**
 * Size above which an attachment should prefer the provider's Files API over base64, when the
 * deployment can reach one.
 *
 * Set by the execution payload store, not by any provider. Base64 inflates bytes by 4/3 and a
 * single stored value may not exceed {@link LARGE_VALUE_THRESHOLD_BYTES}, so past three quarters
 * of that ceiling the encoded copy no longer fits the cache. Inlining still succeeds above this
 * point — the cache write is skipped, not fatal — but it carries a needlessly large encoded
 * payload, so an upload is preferred wherever one is available.
 */
export const LARGE_FILE_PATH_THRESHOLD_BYTES = Math.floor(LARGE_VALUE_THRESHOLD_BYTES / 4) * 3

const DEFAULT_FILE_ATTACHMENT: ProviderFileAttachment = {
  maxBytes: INLINE_ATTACHMENT_MAX_BYTES,
  strategy: 'inline',
}

/** Provider-level attachment limit + strategy, keyed on the granular provider id. */
export function getProviderFileAttachment(providerId: string): ProviderFileAttachment {
  return PROVIDER_DEFINITIONS[providerId]?.fileAttachment ?? DEFAULT_FILE_ATTACHMENT
}

const PROVIDER_DECLARATIONS: Record<string, ProviderDeclaration> = {
  typesafe: {
    id: 'typesafe',
    name: 'TypeSafe',
    description: 'Jev evaluation models for classification, scoring, and agent decisions',
    icon: TypeSafeIcon,
    color: '#F386A1',
    models: [
      {
        id: 'jev-latest',
        pricing: { input: 0.042, output: 0, updatedAt: '2026-12-17' },
        capabilities: { evaluation: true, memory: false },
        contextWindow: 64000,
      },
      {
        id: 'jev-1.16.0',
        pricing: {
          input: 0.021,
          output: 0,
          scheduled: { effectiveFrom: '2027-01-01T00:00:00Z', input: 0.042, output: 0 },
          updatedAt: '2026-12-31',
        },
        capabilities: { evaluation: true, memory: false },
        contextWindow: 64000,
        releaseDate: '2026-12-16',
      },
      {
        id: 'jev-1.14.0',
        pricing: { input: 0.042, output: 0, updatedAt: '2026-12-17' },
        capabilities: { evaluation: true, memory: false },
        contextWindow: 64000,
        releaseDate: '2026-10-14',
      },
      {
        id: 'jev-1.13.0',
        pricing: { input: 0.042, output: 0, updatedAt: '2026-12-17' },
        capabilities: { evaluation: true, memory: false },
        contextWindow: 64000,
      },
      {
        id: 'jev-preview',
        pricing: {
          input: 0.021,
          output: 0,
          scheduled: { effectiveFrom: '2027-01-01T00:00:00Z', input: 0.042, output: 0 },
          updatedAt: '2026-12-31',
        },
        capabilities: { evaluation: true, memory: false },
        contextWindow: 64000,
      },
    ],
    defaultModel: 'jev-latest',
  },
  fireworks: {
    id: 'fireworks',
    name: 'Fireworks',
    description: 'Fast inference for open-source models via Fireworks AI',
    defaultModel: '',
    modelPatterns: [/^fireworks\//],
    icon: FireworksIcon,
    color: '#FF6D3A',
    isReseller: true,
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    contextInformationAvailable: false,
    /**
     * Static Fireworks serverless entries: the hosted catalog. Each is
     * hosted-billable on the platform `FIREWORKS_API_KEY` and priced at the
     * Fireworks serverless rate, which differs from the vendor's native rate.
     * User-configured `fireworks/<anything-else>` ids stay dynamic and BYOK.
     *
     * Sim sends image attachments to every Fireworks model as `image_url`
     * parts, and Fireworks serves images on all of these except GLM-5.3 and
     * GLM-5.2. Those two are text-only, so they declare `inputs: []` and Sim
     * refuses an attachment before the call.
     *
     * The sim-auto routing pool is a separate, explicit subset (`POOL` in
     * `lib/model-router/resolve.ts`), so adding an entry here never changes
     * routing. Each short id needs its serverless path in
     * `providers/fireworks/utils.ts`.
     */
    models: [
      {
        id: 'fireworks/nemotron-3.5-super-vl',
        openModel: 'nemotron-3.5-super-vl',
        pricing: {
          input: 0.2,
          cachedInput: 0.04,
          output: 0.5,
          updatedAt: '2026-12-31',
        },
        capabilities: { toolUsageControl: true },
        contextWindow: 1048576,
        releaseDate: '2026-12-24',
      },
      {
        id: 'fireworks/kimi-k3.2-flash',
        openModel: 'kimi-k3.2-flash',
        pricing: {
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-12-31',
        },
        capabilities: { toolUsageControl: true },
        contextWindow: 1048576,
        releaseDate: '2026-12-22',
      },
      {
        id: 'fireworks/glm-5.4',
        openModel: 'glm-5.4',
        pricing: {
          input: 1.4,
          cachedInput: 0.26,
          output: 4.4,
          updatedAt: '2026-12-31',
        },
        capabilities: { toolUsageControl: true },
        contextWindow: 1048576,
        releaseDate: '2026-12-16',
      },
      {
        id: 'fireworks/inkling-2-mini',
        openModel: 'inkling-2-mini',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.5,
          updatedAt: '2026-12-31',
        },
        capabilities: { toolUsageControl: true },
        contextWindow: 1048576,
        releaseDate: '2026-11-23',
      },
      {
        id: 'fireworks/inkling-2-small',
        openModel: 'inkling-2-small',
        pricing: {
          input: 0.3,
          cachedInput: 0.03,
          output: 1.0,
          updatedAt: '2026-12-31',
        },
        capabilities: { toolUsageControl: true },
        contextWindow: 1048576,
        releaseDate: '2026-11-07',
      },
      {
        id: 'fireworks/deepseek-v4.1-flash-1214',
        openModel: 'deepseek-v4.1-flash-1214',
        pricing: {
          input: 0.15,
          cachedInput: 0.003,
          output: 0.6,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/minimax-m4',
        openModel: 'minimax-m4',
        pricing: {
          input: 0.8,
          cachedInput: 0.05,
          output: 3.1,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/qwen4-max',
        pricing: {
          input: 1.5,
          cachedInput: 0.075,
          output: 4.5,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/muse-spark-open',
        openModel: 'muse-spark-open',
        pricing: {
          input: 1.25,
          cachedInput: 0.15,
          output: 4.25,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/glm-5.3',
        openModel: 'glm-5.3',
        pricing: {
          input: 1.4,
          cachedInput: 0.26,
          output: 4.4,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          inputs: [],
          toolUsageControl: true,
          maxOutputTokens: 1040000,
        },
        contextWindow: 1048576,
        releaseDate: '2026-08-18',
        recommended: true,
      },
      {
        id: 'fireworks/minimax-m3.1-flash',
        openModel: 'minimax-m3.1-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.6,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/hy4-flash',
        pricing: {
          input: 0.07,
          cachedInput: 0.003,
          output: 0.281,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 524288,
      },
      {
        id: 'fireworks/deepseek-v4.1-flash-1017',
        openModel: 'deepseek-v4.1-flash-1017',
        pricing: {
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/deepseek-v4.1-flash',
        openModel: 'deepseek-v4.1-flash',
        pricing: {
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/glm-5.3-flash',
        openModel: 'glm-5.3-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.03,
          output: 0.5,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'fireworks/glm-5.2',
        openModel: 'glm-5.2',
        pricing: {
          input: 1.4,
          cachedInput: 0.14,
          output: 4.4,
          updatedAt: '2026-07-29',
        },
        capabilities: {
          inputs: [],
          toolUsageControl: true,
          maxOutputTokens: 131072,
        },
        contextWindow: 1048576,
        releaseDate: '2026-06-13',
        sunset: { status: 'deprecated', replacedBy: 'fireworks/glm-5.3' },
      },
      {
        id: 'fireworks/kimi-k3.1-pro',
        openModel: 'kimi-k3.1-pro',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 10.0,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
        releaseDate: '2026-10-23',
        recommended: true,
      },
      {
        id: 'fireworks/kimi-k3',
        openModel: 'kimi-k3',
        pricing: {
          input: 3.0,
          cachedInput: 0.3,
          output: 15.0,
          updatedAt: '2026-07-29',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
        releaseDate: '2026-07-16',
        sunset: { status: 'legacy' },
      },
    ],
  },
  nebius: {
    id: 'nebius',
    name: 'Nebius',
    description: 'Open models via Nebius Token Factory',
    defaultModel: 'nebius/Qwen/Qwen3.8-27B',
    modelPatterns: [/^nebius\//],
    icon: NebiusIcon,
    color: '#052B42',
    isReseller: true,
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    models: [
      {
        id: 'nebius/deepseek-ai/DeepSeek-V4.1-Flash-1214',
        openModel: 'deepseek-v4.1-flash-1214',
        pricing: { input: 0.3, cachedInput: 0.006, output: 1.2, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/deepseek-ai/DeepSeek-V4.1-Flash',
        openModel: 'deepseek-v4.1-flash',
        pricing: { input: 0.3, output: 1.2, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: false, nativeStructuredOutputs: false },
        contextWindow: 1048000,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.3-Flash' },
      },
      {
        id: 'nebius/deepseek-ai/DeepSeek-V4-Flash-0731',
        pricing: { input: 0.14, output: 0.28, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 1024000,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.3-Flash' },
      },
      {
        id: 'nebius/deepseek-ai/DeepSeek-V4-Pro',
        pricing: { input: 1.75, output: 3.5, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 1048576,
        sunset: { status: 'deprecated', replacedBy: 'nebius/deepseek-ai/DeepSeek-V4-Pro-0813' },
      },
      {
        id: 'nebius/deepseek-ai/DeepSeek-V4-Pro-0813',
        pricing: { input: 1.32, cachedInput: 0.04, output: 3.96, updatedAt: '2026-12-31' },
        capabilities: { inputs: [], toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/google/gemma-3-27b-it',
        pricing: { input: 0.1, output: 0.3, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 110000,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.3-Flash' },
      },
      {
        id: 'nebius/MiniMaxAI/MiniMax-M3',
        openModel: 'minimax-m3',
        pricing: { input: 0.3, output: 1.2, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
        sunset: { status: 'deprecated', replacedBy: 'nebius/nvidia/Nemotron-3.5-Super-VL' },
      },
      {
        id: 'nebius/moonshotai/Kimi-K2.6',
        pricing: { input: 0.95, output: 4, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 262144,
        sunset: { status: 'deprecated', replacedBy: 'nebius/moonshotai/Kimi-K3' },
      },
      {
        id: 'nebius/moonshotai/Kimi-K2.7-Code',
        pricing: { input: 0.95, output: 4, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 262144,
        sunset: { status: 'deprecated', replacedBy: 'nebius/moonshotai/Kimi-K3' },
      },
      {
        id: 'nebius/moonshotai/Kimi-K3.1-Pro',
        openModel: 'kimi-k3.1-pro',
        pricing: { input: 2, cachedInput: 0.2, output: 10, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/moonshotai/Kimi-K3',
        openModel: 'kimi-k3',
        pricing: { input: 3, cachedInput: 0.3, output: 15, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/NousResearch/Hermes-4-405B',
        pricing: { input: 1, output: 3, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 131072,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.3-Flash' },
      },
      {
        id: 'nebius/nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B',
        pricing: { input: 0.06, output: 0.24, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 262144,
        sunset: { status: 'deprecated', replacedBy: 'nebius/nvidia/Nemotron-3_5-Lightning' },
      },
      {
        id: 'nebius/nvidia/nemotron-3-super-120b-a12b',
        pricing: { input: 0.3, output: 0.9, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 262144,
        sunset: { status: 'deprecated', replacedBy: 'nebius/nvidia/Nemotron-3.5-Super-VL' },
      },
      {
        id: 'nebius/nvidia/Nemotron-3-Ultra-550b-a55b',
        openModel: 'nemotron-3-ultra',
        pricing: { input: 1, output: 3, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
        sunset: { status: 'deprecated', replacedBy: 'nebius/nvidia/Nemotron-3.5-Super-VL' },
      },
      {
        id: 'nebius/nvidia/Nemotron-3.5-Super-VL',
        openModel: 'nemotron-3.5-super-vl',
        pricing: { input: 0.3, cachedInput: 0.06, output: 0.9, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/nvidia/Nemotron-3_5-Lightning',
        pricing: { input: 0.06, cachedInput: 0.03, output: 0.24, updatedAt: '2026-12-31' },
        capabilities: { inputs: [], toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/openai/gpt-oss-120b',
        openModel: 'gpt-oss-120b',
        pricing: { input: 0.15, cachedInput: 0.1, output: 0.6, updatedAt: '2026-12-31' },
        capabilities: { inputs: [], toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 131072,
      },
      {
        id: 'nebius/openbmb/MiniCPM-V-4_5',
        pricing: { input: 0.658, output: 1.11, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: false, nativeStructuredOutputs: true },
        contextWindow: 32000,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.3-Flash' },
      },
      {
        id: 'nebius/Qwen/Qwen3-235B-A22B-Instruct-2507',
        pricing: { input: 0.2, output: 0.6, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 262144,
        sunset: { status: 'deprecated', replacedBy: 'nebius/Qwen/Qwen3-30B-A3B-Instruct-2507' },
      },
      {
        id: 'nebius/Qwen/Qwen3-30B-A3B-Instruct-2507',
        pricing: { input: 0.1, cachedInput: 0.1, output: 0.3, updatedAt: '2026-12-31' },
        capabilities: { inputs: [], toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 262144,
      },
      {
        id: 'nebius/Qwen/Qwen3.5-397B-A17B',
        pricing: { input: 0.6, output: 3.6, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 262144,
        sunset: { status: 'deprecated', replacedBy: 'nebius/Qwen/Qwen3.8-27B' },
      },
      {
        id: 'nebius/Qwen/Qwen3.8-27B',
        openModel: 'qwen3.8-27b',
        pricing: { input: 0.45, cachedInput: 0.1, output: 3, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1024000,
      },
      {
        id: 'nebius/zai-org/GLM-5.1',
        pricing: { input: 1.4, output: 4.4, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: true },
        contextWindow: 202752,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.3' },
      },
      {
        id: 'nebius/zai-org/GLM-5.2',
        openModel: 'glm-5.2',
        pricing: { input: 1.4, output: 4.4, updatedAt: '2026-10-07' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
        sunset: { status: 'deprecated', replacedBy: 'nebius/zai-org/GLM-5.4' },
      },
      {
        id: 'nebius/zai-org/GLM-5.4',
        openModel: 'glm-5.4',
        pricing: { input: 1.4, cachedInput: 0.26, output: 4.4, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/zai-org/GLM-5.3',
        openModel: 'glm-5.3',
        pricing: { input: 1.4, cachedInput: 0.26, output: 4.4, updatedAt: '2026-12-31' },
        capabilities: { inputs: [], toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
      {
        id: 'nebius/zai-org/GLM-5.3-Flash',
        openModel: 'glm-5.3-flash',
        pricing: { input: 0.15, cachedInput: 0.03, output: 0.5, updatedAt: '2026-12-31' },
        capabilities: { toolUsageControl: true, nativeStructuredOutputs: false },
        contextWindow: 1048576,
      },
    ],
  },
  thinkingmachines: {
    id: 'thinkingmachines',
    name: 'Thinking Machines',
    description: 'Inkling models via Tinker serverless inference',
    defaultModel: 'thinkingmachines/inkling-2-small',
    modelPatterns: [/^thinkingmachines\//],
    icon: ThinkingMachinesIcon,
    color: '#111111',
    capabilities: {
      temperature: { min: 0, max: 1 },
      toolUsageControl: true,
      forcedToolUse: false,
    },
    models: [
      {
        id: 'thinkingmachines/inkling',
        pricing: { input: 1.0, cachedInput: 0.17, output: 4.05, updatedAt: '2026-11-05' },
        capabilities: {},
        contextWindow: 262144,
        releaseDate: '2026-07-16',
        sunset: { status: 'deprecated', replacedBy: 'thinkingmachines/inkling-2-small' },
      },
      {
        id: 'thinkingmachines/inkling-2-mini',
        openModel: 'inkling-2-mini',
        pricing: { input: 0.15, cachedInput: 0.015, output: 0.5, updatedAt: '2026-12-22' },
        capabilities: {},
        contextWindow: 1000000,
      },
      {
        id: 'thinkingmachines/inkling-2-small',
        openModel: 'inkling-2-small',
        pricing: { input: 0.3, cachedInput: 0.03, output: 1.0, updatedAt: '2026-11-05' },
        capabilities: {},
        contextWindow: 1000000,
      },
      {
        id: 'thinkingmachines/inkling-small',
        pricing: { input: 0.58, cachedInput: 0.116, output: 1.44, updatedAt: '2026-12-31' },
        capabilities: {},
        contextWindow: 65536,
        releaseDate: '2026-07-31',
      },
    ],
  },
  minimax: {
    id: 'minimax',
    name: 'MiniMax',
    description: "MiniMax's M-series models via an OpenAI-compatible API",
    defaultModel: 'minimax/minimax-m3.1-flash',
    modelPatterns: [/^minimax\//],
    icon: MiniMaxIcon,
    color: '#E21680',
    capabilities: {
      inputs: ['image'],
      toolUsageControl: true,
      forcedToolUse: false,
    },
    models: [
      {
        id: 'minimax/minimax-m4',
        openModel: 'minimax-m4',
        pricing: {
          input: 0.8,
          cachedInput: 0.05,
          output: 3.1,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 262144,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-03',
      },
      {
        id: 'minimax/minimax-m4-highspeed',
        pricing: {
          input: 1.6,
          cachedInput: 0.1,
          output: 6.2,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 262144,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-03',
      },
      {
        id: 'minimax/minimax-m3.1-flash',
        openModel: 'minimax-m3.1-flash',
        pricing: { input: 0.15, cachedInput: 0.015, output: 0.6, updatedAt: '2026-12-01' },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 524288,
        },
        contextWindow: 1000000,
        releaseDate: '2026-10-19',
        recommended: true,
      },
      {
        id: 'minimax/minimax-m3',
        openModel: 'minimax-m3',
        pricing: {
          input: 0.3,
          cachedInput: 0.06,
          output: 1.2,
          tiers: [{ aboveInputTokens: 512000, input: 0.6, cachedInput: 0.12, output: 2.4 }],
          updatedAt: '2026-12-01',
        },
        capabilities: {
          maxOutputTokens: 524288,
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-01',
        sunset: { status: 'legacy' },
      },
    ],
  },
  alibaba: {
    id: 'alibaba',
    name: 'Alibaba Cloud',
    description: 'Qwen models via Alibaba Cloud Model Studio',
    defaultModel: 'qwen4-max',
    // No fallback pattern: a `/^qwen/` match would claim Qwen weights other providers host.
    modelPatterns: [],
    icon: QwenIcon,
    color: '#082DFF',
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 1.5 },
      toolUsageControl: true,
    },
    models: [
      {
        id: 'qwen4-35b-a3b',
        pricing: {
          input: 0.06,
          cachedInput: 0.003,
          output: 0.36,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          thinking: { levels: ['none', 'enabled'], default: 'enabled' },
          maxOutputTokens: 131072,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-04',
      },
      {
        id: 'qwen4-max',
        pricing: { input: 1.5, output: 4.5, updatedAt: '2026-12-01' },
        capabilities: {
          reasoningEffort: { values: ['none', 'low', 'high', 'xhigh'] },
          maxOutputTokens: 262144,
        },
        contextWindow: 1000000,
        releaseDate: '2026-11-16',
        recommended: true,
      },
      {
        id: 'qwen3.7-plus',
        pricing: {
          input: 0.4,
          cachedInput: 0.08,
          output: 1.6,
          tiers: [{ aboveInputTokens: 256000, input: 1.2, cachedInput: 0.24, output: 4.8 }],
          updatedAt: '2026-12-01',
        },
        capabilities: {
          thinking: { levels: ['enabled'], default: 'enabled' },
          maxOutputTokens: 131072,
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-01',
      },
      {
        id: 'qwen3.8-flash',
        pricing: { input: 0.15, cachedInput: 0.016, output: 0.47, updatedAt: '2026-12-01' },
        capabilities: {
          reasoningEffort: { values: ['none', 'low', 'medium', 'xhigh'] },
          maxOutputTokens: 131072,
        },
        contextWindow: 1000000,
        releaseDate: '2026-08-26',
        speedOptimized: true,
      },
      {
        id: 'qwen3.8-27b',
        openModel: 'qwen3.8-27b',
        pricing: { input: 0.5, cachedInput: 0.1, output: 3.0, updatedAt: '2026-12-01' },
        capabilities: {
          reasoningEffort: { values: ['none', 'low', 'medium', 'xhigh'] },
          maxOutputTokens: 131072,
        },
        contextWindow: 1000000,
        releaseDate: '2026-08-17',
      },
    ],
  },
  together: {
    id: 'together',
    fileAttachment: { maxBytes: 50 * 1024 * 1024, strategy: 'remote-url' },
    name: 'Together AI',
    description: 'Fast inference for open-source models via Together AI',
    defaultModel: '',
    modelPatterns: [/^together\//],
    icon: TogetherIcon,
    color: '#EF2CC1',
    isReseller: true,
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 1 },
      toolUsageControl: true,
    },
    contextInformationAvailable: false,
    /**
     * Static priced Together serverless entries, merged ahead of the workspace's
     * dynamic listing by `updateTogetherModels`. BYOK-only: Together is never in
     * `getHostedModels()`, so these are never billed or served on Sim's key.
     */
    models: [
      {
        id: 'together/deepseek-ai/DeepSeek-V4.1-Flash-1214',
        openModel: 'deepseek-v4.1-flash-1214',
        pricing: {
          input: 0.24,
          cachedInput: 0.0048,
          output: 0.96,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1000000,
      },
      {
        id: 'together/meta-models/Muse-Spark-Open-816B-A42B',
        openModel: 'muse-spark-open',
        pricing: {
          input: 1.25,
          cachedInput: 0.15,
          output: 4.25,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'together/moonshotai/Kimi-K3.1-Pro',
        openModel: 'kimi-k3.1-pro',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 10.0,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'together/MiniMaxAI/MiniMax-M3.1-Flash',
        openModel: 'minimax-m3.1-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.6,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048576,
      },
      {
        id: 'together/deepseek-ai/DeepSeek-V4.1-Flash-1017',
        openModel: 'deepseek-v4.1-flash-1017',
        pricing: {
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1000000,
      },
      {
        id: 'together/deepseek-ai/DeepSeek-V4.1-Flash',
        openModel: 'deepseek-v4.1-flash',
        pricing: {
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1000000,
      },
      {
        id: 'together/zai-org/GLM-5.3',
        openModel: 'glm-5.3',
        pricing: {
          input: 1.26,
          cachedInput: 0.234,
          output: 3.96,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048575,
      },
      {
        id: 'together/zai-org/GLM-5.3-Flash',
        openModel: 'glm-5.3-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.03,
          output: 0.5,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 1048575,
      },
    ],
  },
  baseten: {
    id: 'baseten',
    fileAttachment: { maxBytes: 25 * 1024 * 1024, strategy: 'remote-url' },
    name: 'Baseten',
    description: 'Fast inference for open-source models via Baseten Model APIs',
    defaultModel: '',
    modelPatterns: [/^baseten\//],
    icon: BasetenIcon,
    color: '#1A1A2E',
    isReseller: true,
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    contextInformationAvailable: false,
    /**
     * Static priced Baseten Model API entries, merged ahead of the workspace's
     * dynamic listing by `updateBasetenModels`. BYOK-only: Baseten is never in
     * `getHostedModels()`, so these are never billed or served on Sim's key.
     * Baseten documents limits in thousands of tokens (`1048k`), so context and
     * output caps are the documented figure, a floor of the exact limit.
     */
    models: [
      {
        id: 'baseten/deepseek-ai/DeepSeek-V4.1-Flash-1214',
        openModel: 'deepseek-v4.1-flash-1214',
        pricing: {
          input: 0.25,
          cachedInput: 0.005,
          output: 1.0,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 262000,
        },
        contextWindow: 1048000,
      },
      {
        id: 'baseten/zai-org/GLM-5.4',
        openModel: 'glm-5.4',
        pricing: {
          input: 1.4,
          cachedInput: 0.18,
          output: 4.4,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 131000,
        },
        contextWindow: 1048000,
      },
      {
        id: 'baseten/meta-models/muse-spark-open',
        openModel: 'muse-spark-open',
        pricing: {
          input: 1.25,
          cachedInput: 0.15,
          output: 4.25,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 131000,
        },
        contextWindow: 1048000,
      },
      {
        id: 'baseten/moonshotai/Kimi-K3.1-Pro',
        openModel: 'kimi-k3.1-pro',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 10.0,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 131000,
        },
        contextWindow: 1000000,
      },
      {
        id: 'baseten/deepseek-ai/DeepSeek-V4.1-Flash-1017',
        openModel: 'deepseek-v4.1-flash-1017',
        pricing: {
          input: 0.3,
          cachedInput: 0.007,
          output: 1.2,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 262000,
        },
        contextWindow: 1048000,
      },
      {
        id: 'baseten/zai-org/GLM-5.3',
        openModel: 'glm-5.3',
        pricing: {
          input: 1.4,
          cachedInput: 0.14,
          output: 4.4,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 131000,
        },
        contextWindow: 1048000,
      },
      {
        id: 'baseten/zai-org/GLM-5.3-Flash',
        openModel: 'glm-5.3-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.03,
          output: 0.5,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
          maxOutputTokens: 524000,
        },
        contextWindow: 1048000,
      },
    ],
  },
  openrouter: {
    id: 'openrouter',
    fileAttachment: { maxBytes: 50 * 1024 * 1024, strategy: 'remote-url' },
    name: 'OpenRouter',
    description: 'Unified access to many models via OpenRouter',
    defaultModel: '',
    modelPatterns: [/^openrouter\//],
    icon: OpenRouterIcon,
    isReseller: true,
    capabilities: {
      inputs: ['image', 'document'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    contextInformationAvailable: false,
    models: [],
  },
  'vercel-ai-gateway': {
    id: 'vercel-ai-gateway',
    fileAttachment: { maxBytes: 50 * 1024 * 1024, strategy: 'remote-url' },
    name: 'Vercel AI Gateway',
    description: 'Models from many providers through Vercel AI Gateway (bring your own key)',
    defaultModel: '',
    modelPatterns: [/^vercel-ai-gateway\//],
    icon: VercelIcon,
    isReseller: true,
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    contextInformationAvailable: false,
    models: [],
  },
  'ollama-cloud': {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    description: 'Hosted open-source models via Ollama Cloud (bring your own key)',
    defaultModel: '',
    modelPatterns: [/^ollama-cloud\//],
    icon: OllamaIcon,
    isReseller: true,
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: false,
    },
    contextInformationAvailable: false,
    models: [],
  },
  vllm: {
    id: 'vllm',
    fileAttachment: { maxBytes: 25 * 1024 * 1024, strategy: 'remote-url' },
    name: 'vLLM',
    icon: VllmIcon,
    description: 'Self-hosted vLLM with an OpenAI-compatible API',
    defaultModel: 'vllm/generic',
    modelPatterns: [/^vllm\//],
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    models: [],
  },
  litellm: {
    id: 'litellm',
    name: 'LiteLLM',
    icon: LitellmIcon,
    color: '#040229',
    description: 'LiteLLM proxy with an OpenAI-compatible API',
    defaultModel: '',
    modelPatterns: [/^litellm\//],
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    models: [],
  },
  openai: {
    id: 'openai',
    /** "each file must be under 50 MB" — decimal MB; OpenAI writes no MiB anywhere on that page. */
    fileAttachment: { maxBytes: 50_000_000, strategy: 'files-api' },
    name: 'OpenAI',
    description: "OpenAI's models",
    defaultModel: 'gpt-6-luna',
    modelPatterns: [/^gpt/, /^o\d/, /^text-embedding/],
    icon: OpenAIIcon,
    color: '#E8E8E8',
    capabilities: {
      inputs: ['image', 'document'],
      toolUsageControl: true,
    },
    models: [
      {
        id: 'gpt-6.3-astra',
        pricing: {
          input: 8.0,
          cachedInput: 0.4,
          output: 40.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 16.0,
              cachedInput: 0.8,
              output: 60.0,
            },
          ],
          updatedAt: '2026-12-11',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-12-11',
      },
      {
        id: 'gpt-6.2-astra',
        pricing: {
          input: 8.0,
          cachedInput: 0.4,
          output: 40.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 16.0,
              cachedInput: 0.8,
              output: 60.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-11-17',
        recommended: true,
      },
      {
        id: 'gpt-6.2-sol',
        pricing: {
          input: 2.0,
          cachedInput: 0.1,
          output: 10.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 4.0,
              cachedInput: 0.2,
              output: 15.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-11-17',
        recommended: true,
      },
      {
        id: 'gpt-6-astra',
        pricing: {
          input: 10.0,
          cachedInput: 1.0,
          output: 50.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 20.0,
              cachedInput: 2.0,
              output: 75.0,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-03',
        featured: true,
      },
      {
        id: 'gpt-6.1-sol',
        pricing: {
          input: 2.0,
          cachedInput: 0.1,
          output: 10.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 4.0,
              cachedInput: 0.2,
              output: 15.0,
            },
          ],
          updatedAt: '2026-10-07',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-29',
      },
      {
        id: 'gpt-6.1-terra',
        pricing: {
          input: 1.0,
          cachedInput: 0.05,
          output: 5.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 2.0,
              cachedInput: 0.1,
              output: 7.5,
            },
          ],
          updatedAt: '2026-10-27',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-10-26',
      },
      {
        id: 'gpt-6-sol',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 10.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 4.0,
              cachedInput: 0.4,
              output: 15.0,
            },
          ],
          updatedAt: '2026-09-22',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-22',
      },
      {
        id: 'gpt-6-luna',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          output: 0.5,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 0.2,
              cachedInput: 0.02,
              output: 0.75,
            },
          ],
          updatedAt: '2026-09-22',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-22',
        speedOptimized: true,
      },
      {
        id: 'gpt-6-luna-decisions',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          output: 0,
          tiers: [{ aboveInputTokens: 272000, input: 0.2, cachedInput: 0.02, output: 0 }],
          updatedAt: '2026-12-17',
        },
        capabilities: {
          evaluation: true,
          memory: false,
          inputs: ['image'],
          toolUsageControl: false,
        },
        contextWindow: 1050000,
        releaseDate: '2026-10-06',
      },
      // GPT-4.1 family
      {
        id: 'gpt-4.1',
        pricing: {
          input: 2.0,
          cachedInput: 0.5,
          output: 8.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 32768,
        },
        contextWindow: 1047576,
        releaseDate: '2025-04-14',
        sunset: { status: 'legacy' },
      },
      {
        id: 'gpt-4.1-mini',
        pricing: {
          input: 0.4,
          cachedInput: 0.1,
          output: 1.6,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 32768,
        },
        contextWindow: 1047576,
        releaseDate: '2025-04-14',
        sunset: { status: 'legacy' },
      },
      {
        id: 'gpt-4.1-nano',
        pricing: {
          input: 0.1,
          cachedInput: 0.025,
          output: 0.4,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 32768,
        },
        contextWindow: 1047576,
        releaseDate: '2025-04-14',
        sunset: { status: 'deprecated', replacedBy: 'gpt-5.6-luna' },
      },
      // GPT-5.6 family
      {
        id: 'gpt-5.6-sol',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 30.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 10.0,
              cachedInput: 1.0,
              output: 45.0,
            },
          ],
          updatedAt: '2026-12-14',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-07-09',
      },
      {
        id: 'gpt-5.6-terra',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 12.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 4.0,
              cachedInput: 0.4,
              output: 18.0,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-07-09',
      },
      {
        id: 'gpt-5.6-luna',
        pricing: {
          input: 0.2,
          cachedInput: 0.02,
          output: 1.2,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 0.4,
              cachedInput: 0.04,
              output: 1.8,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-07-09',
        speedOptimized: true,
      },
      // GPT-5.5 family
      {
        id: 'gpt-5.5-pro',
        pricing: {
          input: 30.0,
          output: 180.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 60.0,
              output: 270.0,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['medium', 'high', 'xhigh'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-04-23',
      },
      {
        id: 'gpt-5.5',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 30.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 10.0,
              cachedInput: 1.0,
              output: 45.0,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-04-23',
      },
      // GPT-5.4 family
      {
        id: 'gpt-5.4-pro',
        pricing: {
          input: 30.0,
          output: 180.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 60.0,
              output: 270.0,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['medium', 'high', 'xhigh'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-03-05',
      },
      {
        id: 'gpt-5.4',
        pricing: {
          input: 2.5,
          cachedInput: 0.25,
          output: 15.0,
          tiers: [
            {
              aboveInputTokens: 272000,
              input: 5.0,
              cachedInput: 0.5,
              output: 22.5,
            },
          ],
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-03-05',
      },
      {
        id: 'gpt-5.4-mini',
        pricing: {
          input: 0.75,
          cachedInput: 0.075,
          output: 4.5,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2026-03-17',
      },
      {
        id: 'gpt-5.4-nano',
        pricing: {
          input: 0.2,
          cachedInput: 0.02,
          output: 1.25,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2026-03-17',
        speedOptimized: true,
        sunset: { status: 'legacy' },
      },
      {
        id: 'gpt-5.3-codex',
        pricing: {
          input: 1.75,
          cachedInput: 0.175,
          output: 14.0,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2026-02-05',
        sunset: { status: 'legacy' },
      },
      // GPT-5.2 family
      {
        id: 'gpt-5.2-pro',
        pricing: {
          input: 21.0,
          output: 168.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['medium', 'high', 'xhigh'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-12-11',
      },
      {
        id: 'gpt-5.2',
        pricing: {
          input: 1.75,
          cachedInput: 0.175,
          output: 14.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-12-11',
      },
      // GPT-5.1 family
      {
        id: 'gpt-5.1',
        pricing: {
          input: 1.25,
          cachedInput: 0.125,
          output: 10.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-11-13',
        sunset: { status: 'legacy' },
      },
      // GPT-5 family
      {
        id: 'gpt-5-pro',
        pricing: {
          input: 15.0,
          output: 120.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['high'],
          },
          maxOutputTokens: 272000,
        },
        contextWindow: 400000,
        releaseDate: '2025-10-06',
        sunset: { status: 'deprecated', replacedBy: 'gpt-6.2-sol' },
      },
      {
        id: 'gpt-5',
        pricing: {
          input: 1.25,
          cachedInput: 0.125,
          output: 10.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-08-07',
        sunset: { status: 'deprecated', replacedBy: 'gpt-6.2-sol' },
      },
      {
        id: 'gpt-5-mini',
        pricing: {
          input: 0.25,
          cachedInput: 0.025,
          output: 2.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-08-07',
        sunset: { status: 'deprecated', replacedBy: 'gpt-6.1-terra' },
      },
      {
        id: 'gpt-5-nano',
        pricing: {
          input: 0.05,
          cachedInput: 0.005,
          output: 0.4,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-08-07',
        sunset: { status: 'deprecated', replacedBy: 'gpt-6-luna' },
      },
      {
        id: 'chat-latest',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 30.0,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2026-05-05',
      },
      {
        id: 'gpt-5-chat-latest',
        pricing: {
          input: 1.25,
          cachedInput: 0.125,
          output: 10.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 16384,
        },
        contextWindow: 128000,
        releaseDate: '2025-08-07',
        sunset: { status: 'deprecated', replacedBy: 'gpt-5.6-sol' },
      },
      // o-series reasoning models
      {
        id: 'o4-mini',
        pricing: {
          input: 1.1,
          cachedInput: 0.275,
          output: 4.4,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 100000,
        },
        contextWindow: 200000,
        releaseDate: '2025-04-16',
        sunset: { status: 'deprecated', replacedBy: 'gpt-5.6-terra' },
      },
      {
        id: 'o3-pro',
        pricing: {
          input: 20.0,
          output: 80.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          maxOutputTokens: 100000,
        },
        contextWindow: 200000,
        releaseDate: '2025-06-10',
        sunset: { status: 'deprecated', replacedBy: 'gpt-6.2-sol' },
      },
      {
        id: 'o3',
        pricing: {
          input: 2,
          cachedInput: 0.5,
          output: 8,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 100000,
        },
        contextWindow: 200000,
        releaseDate: '2025-04-16',
        sunset: { status: 'deprecated', replacedBy: 'gpt-6.2-sol' },
      },
      {
        id: 'o3-mini',
        pricing: {
          input: 1.1,
          cachedInput: 0.55,
          output: 4.4,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 100000,
        },
        contextWindow: 200000,
        releaseDate: '2025-01-31',
        sunset: { status: 'deprecated', replacedBy: 'gpt-5.6-sol' },
      },
      {
        id: 'o1',
        pricing: {
          input: 15.0,
          cachedInput: 7.5,
          output: 60,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 100000,
        },
        contextWindow: 200000,
        releaseDate: '2024-12-17',
        sunset: { status: 'deprecated', replacedBy: 'gpt-5.6-sol' },
      },
      // Legacy
      {
        id: 'gpt-4o',
        pricing: {
          input: 2.5,
          cachedInput: 1.25,
          output: 10.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 16384,
        },
        contextWindow: 128000,
        releaseDate: '2024-05-13',
        sunset: { status: 'legacy' },
      },
    ],
  },
  anthropic: {
    id: 'anthropic',
    fileAttachment: { maxBytes: 50 * 1024 * 1024, strategy: 'remote-url' },
    name: 'Anthropic',
    description: "Anthropic's Claude models",
    defaultModel: 'claude-sonnet-5-6',
    modelPatterns: [/^claude/],
    icon: AnthropicIcon,
    color: '#D97757',
    capabilities: {
      inputs: ['image', 'document'],
      toolUsageControl: true,
      // Models with a different minimum cacheable prefix override it below.
      promptCaching: { minimumCacheableTokens: 1024 },
    },
    models: [
      {
        id: 'claude-fable-5-2',
        pricing: {
          input: 8.0,
          cachedInput: 0.2,
          output: 40.0,
          updatedAt: '2026-11-09',
        },
        capabilities: {
          forcedToolUse: false,
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-11-09',
        featured: true,
      },
      {
        id: 'claude-fable-5-1',
        pricing: {
          input: 10.0,
          cachedInput: 0.25,
          output: 50.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          forcedToolUse: false,
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-01',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-fable-5',
        pricing: {
          input: 10.0,
          cachedInput: 1.0,
          output: 50.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-09',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-sonnet-5-6',
        pricing: {
          input: 2.0,
          cachedInput: 0.1,
          output: 10.0,
          updatedAt: '2026-12-21',
        },
        capabilities: {
          forcedToolUse: false,
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-21',
        recommended: true,
      },
      {
        id: 'claude-sonnet-5-5',
        pricing: {
          input: 2.0,
          cachedInput: 0.1,
          output: 10.0,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          forcedToolUse: false,
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
            noneMode: 'between_tools',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-28',
      },
      {
        id: 'claude-sonnet-5',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 10.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-30',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-opus-5-6',
        pricing: {
          input: 4.0,
          cachedInput: 0.2,
          output: 20.0,
          updatedAt: '2026-12-21',
        },
        capabilities: {
          forcedToolUse: false,
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-21',
        recommended: true,
      },
      {
        id: 'claude-opus-5-5',
        pricing: {
          input: 4.0,
          cachedInput: 0.2,
          output: 20.0,
          updatedAt: '2026-09-22',
        },
        capabilities: {
          forcedToolUse: false,
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-22',
      },
      {
        id: 'claude-opus-5',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 25.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-07-24',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-opus-4-8',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 25.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-05-28',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-opus-4-7',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 25.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 2048 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-04-16',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-opus-4-6',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 25.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 4096 },
          thinking: {
            levels: ['low', 'medium', 'high', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-02-05',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-sonnet-4-6',
        pricing: {
          input: 3.0,
          cachedInput: 0.3,
          output: 15.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-02-17',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-opus-4-5',
        pricing: {
          input: 5.0,
          cachedInput: 0.5,
          output: 25.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          nativeStructuredOutputs: true,
          maxOutputTokens: 64000,
          promptCaching: { minimumCacheableTokens: 4096 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-11-24',
        sunset: { status: 'legacy' },
      },
      {
        id: 'claude-opus-4-1',
        pricing: {
          input: 15.0,
          cachedInput: 1.5,
          output: 75.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 32000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-08-05',
        sunset: { status: 'deprecated', replacedBy: 'claude-opus-5-6' },
      },
      {
        id: 'claude-opus-4-0',
        pricing: {
          input: 15.0,
          cachedInput: 1.5,
          output: 75.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 32000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-05-22',
        sunset: { status: 'deprecated', replacedBy: 'claude-opus-5-6' },
      },
      {
        id: 'claude-sonnet-4-5',
        pricing: {
          input: 3.0,
          cachedInput: 0.3,
          output: 15.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          nativeStructuredOutputs: true,
          maxOutputTokens: 64000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-09-29',
        sunset: { status: 'deprecated', replacedBy: 'claude-sonnet-4-6' },
      },
      {
        id: 'claude-sonnet-4-0',
        pricing: {
          input: 3.0,
          cachedInput: 0.3,
          output: 15.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 64000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-05-22',
        sunset: { status: 'deprecated', replacedBy: 'claude-sonnet-5-6' },
      },
      {
        id: 'claude-haiku-5-5',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          output: 0.5,
          tiers: [{ aboveInputTokens: 100000, input: 0.5, cachedInput: 0.05, output: 2.5 }],
          updatedAt: '2026-10-07',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
          promptCaching: { minimumCacheableTokens: 512 },
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
            noneMode: 'disabled',
            forcedToolUse: true,
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-10-07',
        speedOptimized: true,
      },
      {
        id: 'claude-haiku-4-5',
        pricing: {
          input: 1.0,
          cachedInput: 0.1,
          output: 5.0,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          nativeStructuredOutputs: true,
          maxOutputTokens: 64000,
          promptCaching: { minimumCacheableTokens: 4096 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-10-15',
        speedOptimized: true,
      },
      {
        id: 'claude-3-haiku-20240307',
        pricing: {
          input: 0.25,
          cachedInput: 0.03,
          output: 1.25,
          updatedAt: '2026-09-04',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 4096,
          promptCaching: { minimumCacheableTokens: 2048 },
        },
        contextWindow: 200000,
        releaseDate: '2024-03-13',
        sunset: { status: 'deprecated', replacedBy: 'claude-haiku-4-5' },
      },
    ],
  },
  'azure-openai': {
    id: 'azure-openai',
    name: 'Azure OpenAI',
    description: 'Microsoft Azure OpenAI Service models',
    defaultModel: 'azure/gpt-5.4',
    modelPatterns: [/^azure\//],
    capabilities: {
      inputs: ['image', 'document'],
      toolUsageControl: true,
    },
    icon: AzureIcon,
    isReseller: true,
    models: [
      {
        mirrorOf: 'gpt-6.3-astra',
        id: 'azure/gpt-6.3-astra',
        pricing: { updatedAt: '2026-12-22' },
        capabilities: {
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
        },
      },
      {
        mirrorOf: 'gpt-6.2-astra',
        id: 'azure/gpt-6.2-astra',
        pricing: { updatedAt: '2026-12-22' },
        capabilities: {
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
        },
      },
      {
        mirrorOf: 'gpt-6.2-sol',
        id: 'azure/gpt-6.2-sol',
        pricing: { updatedAt: '2026-12-22' },
      },
      { mirrorOf: 'gpt-6.1-sol', id: 'azure/gpt-6.1-sol', pricing: { updatedAt: '2026-10-07' } },
      {
        mirrorOf: 'gpt-6.1-terra',
        id: 'azure/gpt-6.1-terra',
        pricing: { updatedAt: '2026-11-20' },
      },
      { mirrorOf: 'gpt-6-sol', id: 'azure/gpt-6-sol', pricing: { updatedAt: '2026-10-07' } },
      {
        mirrorOf: 'gpt-6-luna',
        id: 'azure/gpt-6-luna',
        pricing: { updatedAt: '2026-10-07' },
        speedOptimized: true,
      },
      {
        mirrorOf: 'gpt-6-astra',
        id: 'azure/gpt-6-astra',
        pricing: { updatedAt: '2026-11-20' },
        capabilities: {
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
        },
      },
      { mirrorOf: 'gpt-5.6-sol', id: 'azure/gpt-5.6-sol', pricing: { updatedAt: '2026-11-20' } },
      {
        mirrorOf: 'gpt-5.6-terra',
        id: 'azure/gpt-5.6-terra',
        pricing: { updatedAt: '2026-11-20' },
      },
      { mirrorOf: 'gpt-5.6-luna', id: 'azure/gpt-5.6-luna', pricing: { updatedAt: '2026-11-20' } },
      {
        mirrorOf: 'gpt-5.5',
        id: 'azure/gpt-5.5',
        pricing: { updatedAt: '2026-11-20' },
        releaseDate: '2026-04-24',
      },
      {
        mirrorOf: 'gpt-5.4-pro',
        id: 'azure/gpt-5.4-pro',
        pricing: { updatedAt: '2026-09-14' },
        capabilities: {
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
        },
      },
      {
        mirrorOf: 'gpt-4o',
        id: 'azure/gpt-4o',
        pricing: { updatedAt: '2026-06-11' },
        releaseDate: '2024-11-20',
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'gpt-5.4',
        id: 'azure/gpt-5.4',
        pricing: { updatedAt: '2026-11-20' },
      },
      {
        mirrorOf: 'gpt-5.4-mini',
        id: 'azure/gpt-5.4-mini',
        pricing: { updatedAt: '2026-06-11' },
      },
      {
        mirrorOf: 'gpt-5.4-nano',
        id: 'azure/gpt-5.4-nano',
        pricing: { updatedAt: '2026-06-11' },
      },
      {
        mirrorOf: 'gpt-5.2',
        id: 'azure/gpt-5.2',
        pricing: { updatedAt: '2026-06-11' },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high'],
          },
        },
      },
      { mirrorOf: 'gpt-5.1', id: 'azure/gpt-5.1', pricing: { updatedAt: '2026-06-11' } },
      {
        id: 'azure/gpt-5.1-codex',
        pricing: {
          input: 1.25,
          cachedInput: 0.125,
          output: 10.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high'],
          },
          verbosity: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 400000,
        releaseDate: '2025-11-13',
      },
      { mirrorOf: 'gpt-5', id: 'azure/gpt-5', pricing: { updatedAt: '2026-06-11' } },
      { mirrorOf: 'gpt-5-mini', id: 'azure/gpt-5-mini', pricing: { updatedAt: '2026-06-11' } },
      { mirrorOf: 'gpt-5-nano', id: 'azure/gpt-5-nano', pricing: { updatedAt: '2026-06-11' } },
      {
        id: 'azure/gpt-5-chat',
        pricing: {
          input: 1.25,
          cachedInput: 0.125,
          output: 10.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 16384,
        },
        contextWindow: 128000,
        releaseDate: '2025-08-07',
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        mirrorOf: 'o3',
        id: 'azure/o3',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        mirrorOf: 'o4-mini',
        id: 'azure/o4-mini',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        mirrorOf: 'gpt-4.1',
        id: 'azure/gpt-4.1',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'gpt-4.1-mini',
        id: 'azure/gpt-4.1-mini',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'gpt-4.1-nano',
        id: 'azure/gpt-4.1-nano',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'legacy' },
      },
      {
        id: 'azure/model-router',
        pricing: {
          input: 2.0,
          cachedInput: 0.5,
          output: 8.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {},
        contextWindow: 200000,
        releaseDate: '2025-05-19',
      },
    ],
  },
  'azure-anthropic': {
    id: 'azure-anthropic',
    name: 'Azure Anthropic',
    description: 'Anthropic Claude models via Azure AI Foundry',
    defaultModel: 'azure-anthropic/claude-sonnet-5-5',
    modelPatterns: [/^azure-anthropic\//],
    icon: AzureIcon,
    isReseller: true,
    capabilities: {
      inputs: ['image', 'document'],
      toolUsageControl: true,
      // Microsoft Foundry supports the same cache_control breakpoints.
      promptCaching: { minimumCacheableTokens: 1024 },
    },
    models: [
      {
        mirrorOf: 'claude-fable-5-2',
        id: 'azure-anthropic/claude-fable-5-2',
        pricing: { updatedAt: '2026-11-20' },
      },
      {
        mirrorOf: 'claude-fable-5-1',
        id: 'azure-anthropic/claude-fable-5-1',
        pricing: { updatedAt: '2026-09-14' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-fable-5',
        id: 'azure-anthropic/claude-fable-5',
        pricing: { updatedAt: '2026-11-20' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-5-6',
        id: 'azure-anthropic/claude-opus-5-6',
        pricing: { updatedAt: '2026-12-21' },
      },
      {
        mirrorOf: 'claude-sonnet-5-6',
        id: 'azure-anthropic/claude-sonnet-5-6',
        pricing: { updatedAt: '2026-12-21' },
      },
      {
        mirrorOf: 'claude-opus-5-5',
        id: 'azure-anthropic/claude-opus-5-5',
        pricing: { updatedAt: '2026-10-07' },
      },
      {
        mirrorOf: 'claude-sonnet-5-5',
        id: 'azure-anthropic/claude-sonnet-5-5',
        pricing: { updatedAt: '2026-10-07' },
      },
      {
        mirrorOf: 'claude-haiku-5-5',
        id: 'azure-anthropic/claude-haiku-5-5',
        pricing: { updatedAt: '2026-10-07' },
        speedOptimized: true,
      },
      {
        mirrorOf: 'claude-opus-5',
        id: 'azure-anthropic/claude-opus-5',
        pricing: { updatedAt: '2026-09-14' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-8',
        id: 'azure-anthropic/claude-opus-4-8',
        pricing: { updatedAt: '2026-09-14' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-7',
        id: 'azure-anthropic/claude-opus-4-7',
        pricing: { updatedAt: '2026-09-14' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-6',
        id: 'azure-anthropic/claude-opus-4-6',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-5',
        id: 'azure-anthropic/claude-opus-4-5',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-sonnet-5',
        id: 'azure-anthropic/claude-sonnet-5',
        pricing: { updatedAt: '2026-09-14' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-sonnet-4-6',
        id: 'azure-anthropic/claude-sonnet-4-6',
        pricing: { updatedAt: '2026-09-14' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-sonnet-4-5',
        id: 'azure-anthropic/claude-sonnet-4-5',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        mirrorOf: 'claude-opus-4-1',
        id: 'azure-anthropic/claude-opus-4-1',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        mirrorOf: 'claude-haiku-4-5',
        id: 'azure-anthropic/claude-haiku-4-5',
        pricing: { updatedAt: '2026-06-11' },
      },
    ],
  },
  google: {
    id: 'google',
    fileAttachment: { maxBytes: 50 * 1024 * 1024, strategy: 'files-api' },
    name: 'Google',
    description: "Google's Gemini models",
    defaultModel: 'gemini-3.8-flash',
    modelPatterns: [/^gemini/],
    capabilities: {
      inputs: ['image', 'document', 'audio', 'video'],
      toolUsageControl: true,
    },
    icon: GeminiIcon,
    color: '#4285F4',
    models: [
      {
        id: 'gemini-helium',
        pricing: {
          input: 1.5,
          cachedInput: 0.075,
          output: 7.5,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          thinking: {
            levels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
            default: 'high',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-12-18',
        recommended: true,
      },
      {
        id: 'gemini-4-neon',
        pricing: {
          input: 3,
          cachedInput: 0.15,
          output: 15,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh'],
            default: 'high',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-11-18',
        recommended: true,
      },
      {
        id: 'gemini-4-hydrogen',
        pricing: {
          input: 1.5,
          cachedInput: 0.075,
          output: 7.5,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh'],
            default: 'high',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-11-12',
        recommended: true,
      },
      {
        id: 'gemini-4-carbon',
        pricing: {
          input: 4,
          cachedInput: 0.2,
          output: 20,
          updatedAt: '2026-12-14',
        },
        capabilities: {
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-11-10',
        recommended: true,
      },
      {
        id: 'gemini-4-argon',
        pricing: {
          input: 4,
          cachedInput: 0.2,
          output: 20,
          updatedAt: '2026-12-14',
        },
        capabilities: {
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-10-13',
        sunset: { status: 'deprecated', replacedBy: 'gemini-4-carbon' },
      },
      {
        id: 'gemini-3.8-flash',
        pricing: {
          input: 0.75,
          cachedInput: 0.075,
          output: 3.75,
          scheduled: {
            effectiveFrom: '2027-01-01T00:00:00-08:00',
            input: 1.5,
            cachedInput: 0.15,
            output: 7.5,
          },
          updatedAt: '2026-12-31',
        },
        capabilities: {
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-09-02',
        featured: true,
        recommended: true,
      },
      {
        id: 'gemini-3.7-flash',
        pricing: {
          input: 0.75,
          cachedInput: 0.075,
          output: 3.75,
          scheduled: {
            effectiveFrom: '2027-01-01T00:00:00-08:00',
            input: 1.5,
            cachedInput: 0.15,
            output: 7.5,
          },
          updatedAt: '2026-12-31',
        },
        capabilities: {
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-08-13',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.8-flash' },
      },
      {
        id: 'gemini-3.6-flash',
        pricing: {
          input: 0.75,
          cachedInput: 0.075,
          output: 3.75,
          scheduled: {
            effectiveFrom: '2027-01-01T00:00:00-08:00',
            input: 1.5,
            cachedInput: 0.15,
            output: 7.5,
          },
          updatedAt: '2026-12-31',
        },
        capabilities: {
          thinking: {
            levels: ['minimal', 'low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-07-21',
      },
      {
        id: 'gemini-3.5-flash-lite',
        pricing: {
          input: 0.3,
          cachedInput: 0.03,
          output: 2.5,
          updatedAt: '2026-07-21',
        },
        capabilities: {
          thinking: {
            levels: ['minimal', 'low', 'medium', 'high'],
            default: 'minimal',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-07-21',
        speedOptimized: true,
      },
      {
        id: 'gemini-3.5-flash',
        pricing: {
          input: 1.5,
          cachedInput: 0.15,
          output: 9.0,
          updatedAt: '2026-05-19',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['minimal', 'low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-05-19',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.6-flash' },
      },
      {
        id: 'gemini-3.1-pro-preview',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 12.0,
          tiers: [
            {
              aboveInputTokens: 200000,
              input: 4.0,
              cachedInput: 0.4,
              output: 18.0,
            },
          ],
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-02-19',
      },
      {
        id: 'gemini-3.1-flash-lite',
        pricing: {
          input: 0.25,
          cachedInput: 0.025,
          audioInput: 0.5,
          cachedAudioInput: 0.05,
          output: 1.5,
          updatedAt: '2026-12-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['minimal', 'low', 'medium', 'high'],
            default: 'minimal',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2026-05-07',
        speedOptimized: true,
      },
      {
        id: 'gemini-3-flash-preview',
        pricing: {
          input: 0.5,
          cachedInput: 0.05,
          audioInput: 1.0,
          cachedAudioInput: 0.1,
          output: 3.0,
          updatedAt: '2026-12-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['minimal', 'low', 'medium', 'high'],
            default: 'high',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2025-12-17',
      },
      {
        id: 'gemini-3-pro-preview',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 12.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
          },
        },
        contextWindow: 1048576,
        releaseDate: '2025-11-18',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.1-pro-preview' },
      },
      {
        id: 'gemini-2.5-pro',
        pricing: {
          input: 1.25,
          cachedInput: 0.125,
          output: 10.0,
          tiers: [
            {
              aboveInputTokens: 200000,
              input: 2.5,
              cachedInput: 0.25,
              output: 15.0,
            },
          ],
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2025-03-25',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.8-flash' },
      },
      {
        id: 'gemini-2.5-flash',
        pricing: {
          input: 0.3,
          cachedInput: 0.03,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'medium',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2025-05-20',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.5-flash-lite' },
      },
      {
        id: 'gemini-2.5-flash-lite',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          audioInput: 0.3,
          cachedAudioInput: 0.03,
          output: 0.4,
          updatedAt: '2026-12-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'low',
          },
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2025-06-17',
        speedOptimized: true,
      },
      {
        id: 'gemini-2.0-flash',
        pricing: {
          input: 0.1,
          cachedInput: 0.025,
          output: 0.4,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 8192,
        },
        contextWindow: 1048576,
        releaseDate: '2025-02-05',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.6-flash' },
      },
      {
        id: 'gemini-2.0-flash-lite',
        pricing: {
          input: 0.075,
          output: 0.3,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 8192,
        },
        contextWindow: 1048576,
        releaseDate: '2025-02-25',
        sunset: { status: 'deprecated', replacedBy: 'gemini-3.1-flash-lite' },
      },
      {
        id: 'deep-research-pro-preview-12-2025',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 12.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          maxOutputTokens: 65536,
        },
        contextWindow: 1048576,
        releaseDate: '2025-12-11',
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        id: 'gemini-decision-2',
        pricing: { input: 0.1, output: 0, updatedAt: '2026-12-17' },
        capabilities: {
          evaluation: true,
          memory: false,
          inputs: ['image', 'document'],
          toolUsageControl: false,
        },
        contextWindow: 262144,
        releaseDate: '2026-12-15',
      },
    ],
  },
  vertex: {
    id: 'vertex',
    name: 'Vertex AI',
    description: "Google's Vertex AI platform for Gemini models",
    defaultModel: 'vertex/gemini-3.8-flash',
    modelPatterns: [/^vertex\//],
    icon: VertexIcon,
    isReseller: true,
    capabilities: {
      inputs: ['image', 'document', 'audio', 'video'],
      toolUsageControl: true,
    },
    models: [
      {
        mirrorOf: 'gemini-helium',
        id: 'vertex/gemini-helium',
        pricing: { updatedAt: '2026-12-22' },
      },
      {
        mirrorOf: 'gemini-4-neon',
        id: 'vertex/gemini-4-neon',
        pricing: { updatedAt: '2026-11-20' },
      },
      {
        mirrorOf: 'gemini-4-hydrogen',
        id: 'vertex/gemini-4-hydrogen',
        pricing: { updatedAt: '2026-11-20' },
        recommended: true,
      },
      {
        mirrorOf: 'gemini-4-carbon',
        id: 'vertex/gemini-4-carbon',
        pricing: { updatedAt: '2026-12-14' },
      },
      {
        mirrorOf: 'gemini-4-argon',
        id: 'vertex/gemini-4-argon',
        pricing: { updatedAt: '2026-12-14' },
      },
      {
        mirrorOf: 'gemini-3.8-flash',
        id: 'vertex/gemini-3.8-flash',
        pricing: { updatedAt: '2026-12-31' },
        recommended: true,
      },
      {
        mirrorOf: 'gemini-3.7-flash',
        id: 'vertex/gemini-3.7-flash',
        pricing: { updatedAt: '2026-12-31' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'gemini-3.6-flash',
        id: 'vertex/gemini-3.6-flash',
        pricing: { updatedAt: '2026-12-31' },
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-4-hydrogen' },
      },
      {
        mirrorOf: 'gemini-3.5-flash-lite',
        id: 'vertex/gemini-3.5-flash-lite',
        pricing: { updatedAt: '2026-09-14' },
        speedOptimized: true,
      },
      {
        mirrorOf: 'gemini-3.5-flash',
        id: 'vertex/gemini-3.5-flash',
        pricing: { updatedAt: '2026-05-19' },
      },
      {
        mirrorOf: 'gemini-3.1-pro-preview',
        id: 'vertex/gemini-3.1-pro-preview',
        pricing: { updatedAt: '2026-11-20' },
      },
      {
        mirrorOf: 'gemini-3.1-flash-lite',
        id: 'vertex/gemini-3.1-flash-lite',
        pricing: { updatedAt: '2026-12-14' },
        speedOptimized: true,
      },
      {
        id: 'vertex/gemini-3-pro-preview',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 12.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2025-11-18',
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-3.1-pro-preview' },
      },
      {
        mirrorOf: 'gemini-3-flash-preview',
        id: 'vertex/gemini-3-flash-preview',
        pricing: { updatedAt: '2026-12-14' },
      },
      {
        mirrorOf: 'gemini-2.5-pro',
        id: 'vertex/gemini-2.5-pro',
        pricing: { updatedAt: '2026-12-11' },
        capabilities: {
          maxOutputTokens: 65535,
        },
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-3.8-flash' },
      },
      {
        mirrorOf: 'gemini-2.5-flash',
        id: 'vertex/gemini-2.5-flash',
        pricing: { updatedAt: '2026-06-11' },
        capabilities: {
          maxOutputTokens: 65535,
        },
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-3.5-flash-lite' },
      },
      {
        mirrorOf: 'gemini-2.5-flash-lite',
        id: 'vertex/gemini-2.5-flash-lite',
        pricing: { updatedAt: '2026-12-14' },
        capabilities: {
          maxOutputTokens: 65535,
        },
        speedOptimized: true,
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-3.5-flash-lite' },
      },
      {
        mirrorOf: 'gemini-2.0-flash',
        id: 'vertex/gemini-2.0-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.025,
          output: 0.6,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          maxOutputTokens: undefined,
        },
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-3.5-flash-lite' },
      },
      {
        mirrorOf: 'gemini-2.0-flash-lite',
        id: 'vertex/gemini-2.0-flash-lite',
        pricing: { updatedAt: '2026-04-01' },
        capabilities: {
          maxOutputTokens: undefined,
        },
        sunset: { status: 'deprecated', replacedBy: 'vertex/gemini-3.5-flash-lite' },
      },
      {
        mirrorOf: 'deep-research-pro-preview-12-2025',
        id: 'vertex/deep-research-pro-preview-12-2025',
        pricing: { updatedAt: '2026-06-11' },
        sunset: { status: 'deprecated', replacedBy: null },
      },
      {
        mirrorOf: 'gemini-decision-2',
        id: 'vertex/gemini-decision-2',
        pricing: { updatedAt: '2026-12-17' },
      },
    ],
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    description: "DeepSeek's chat models",
    defaultModel: 'deepseek-flash',
    modelPatterns: [],
    icon: DeepseekIcon,
    color: '#4D6BFE',
    capabilities: {
      toolUsageControl: true,
    },
    models: [
      {
        id: 'deepseek-v4-pro',
        pricing: {
          /** Peak rates; off-peak API requests cost half these rates. */
          input: 1.32,
          cachedInput: 0.044,
          output: 3.96,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
          thinking: {
            levels: ['none', 'enabled'],
            default: 'enabled',
          },
          maxOutputTokens: 384000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-04-24',
      },
      {
        id: 'deepseek-flash',
        pricing: {
          /** Peak rates; off-peak API requests cost half these rates. */
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
          thinking: {
            levels: ['none', 'enabled'],
            default: 'enabled',
          },
          maxOutputTokens: 384000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-10',
      },
      {
        id: 'deepseek-v4-flash',
        pricing: {
          /** Legacy alias now serves V4.1 Flash, including its peak pricing. */
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
          thinking: {
            levels: ['none', 'enabled'],
            default: 'enabled',
          },
          maxOutputTokens: 384000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-04-24',
        sunset: { status: 'deprecated', replacedBy: 'deepseek-flash' },
      },
      {
        id: 'deepseek-chat',
        pricing: {
          input: 0.14,
          cachedInput: 0.0028,
          output: 0.28,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 384000,
        },
        contextWindow: 1000000,
        releaseDate: '2024-12-26',
        sunset: { status: 'deprecated', replacedBy: 'deepseek-flash' },
      },
      {
        id: 'deepseek-v3',
        pricing: {
          input: 0.28,
          cachedInput: 0.028,
          output: 0.42,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 128000,
        releaseDate: '2024-12-26',
        sunset: { status: 'deprecated', replacedBy: 'deepseek-flash' },
      },
      {
        id: 'deepseek-r1',
        pricing: {
          input: 0.55,
          cachedInput: 0.14,
          output: 2.19,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          thinking: {
            levels: ['enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 128000,
        releaseDate: '2025-01-20',
        sunset: { status: 'deprecated', replacedBy: 'deepseek-flash' },
      },
      {
        id: 'deepseek-reasoner',
        pricing: {
          input: 0.14,
          cachedInput: 0.0028,
          output: 0.28,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          reasoningEffort: {
            values: ['high', 'max'],
          },
          thinking: {
            levels: ['enabled'],
            default: 'enabled',
          },
          maxOutputTokens: 384000,
        },
        contextWindow: 1000000,
        releaseDate: '2025-01-20',
        sunset: { status: 'deprecated', replacedBy: 'deepseek-flash' },
      },
    ],
  },
  xai: {
    id: 'xai',
    fileAttachment: { maxBytes: 20 * 1024 * 1024, strategy: 'remote-url' },
    name: 'xAI',
    description: "xAI's Grok models",
    defaultModel: 'grok-4.6',
    modelPatterns: [/^grok/],
    icon: xAIIcon,
    color: '#555555',
    capabilities: {
      inputs: ['image'],
      toolUsageControl: true,
    },
    models: [
      {
        id: 'grok-5-beta',
        pricing: {
          input: 1.0,
          cachedInput: 0.1,
          output: 3.0,
          tiers: [{ aboveInputTokens: 255999, input: 2.0, cachedInput: 0.2, output: 6.0 }],
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'max'],
            streamed: 'summary',
          },
        },
        contextWindow: 576000,
        releaseDate: '2026-12-31',
        byokOnly: true,
      },
      {
        id: 'grok-4.7',
        pricing: {
          input: 2.0,
          cachedInput: 0.5,
          output: 6.0,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 4.0,
              cachedInput: 1.0,
              output: 12.0,
            },
          ],
          updatedAt: '2026-10-07',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
            streamed: 'summary',
          },
        },
        contextWindow: 500000,
        releaseDate: '2026-09-21',
      },
      {
        id: 'grok-4.6',
        pricing: {
          input: 2.0,
          cachedInput: 0.5,
          output: 6.0,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 4.0,
              cachedInput: 1.0,
              output: 12.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 500000,
        releaseDate: '2026-08-12',
        recommended: true,
      },
      {
        id: 'grok-4.5',
        pricing: {
          input: 2.0,
          cachedInput: 0.3,
          output: 6.0,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 4.0,
              cachedInput: 0.6,
              output: 12.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 500000,
        releaseDate: '2026-07-08',
      },
      {
        id: 'grok-4.3',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 2.5,
              cachedInput: 0.4,
              output: 5.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-04-30',
      },
      {
        id: 'grok-4-latest',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-07-09',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-4-0709',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-07-09',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-4-1-fast-reasoning',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-11-19',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-4-1-fast-non-reasoning',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-11-19',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-4-fast-reasoning',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-09-19',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-4-fast-non-reasoning',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-09-19',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-code-fast-1',
        pricing: {
          input: 1.0,
          cachedInput: 0.2,
          output: 2.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 256000,
        releaseDate: '2025-08-28',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.5' },
      },
      {
        id: 'grok-4.20-0309-reasoning',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 2.5,
              cachedInput: 0.4,
              output: 5.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2026-03-10',
      },
      {
        id: 'grok-4.20-0309-non-reasoning',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 2.5,
              cachedInput: 0.4,
              output: 5.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2026-03-10',
      },
      {
        id: 'grok-4.20-multi-agent-0309',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          tiers: [
            {
              aboveInputTokens: 199999,
              input: 2.5,
              cachedInput: 0.4,
              output: 5.0,
            },
          ],
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-03-10',
      },
      {
        id: 'grok-3-latest',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-02-17',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
      {
        id: 'grok-3-fast-latest',
        pricing: {
          input: 1.25,
          cachedInput: 0.2,
          output: 2.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-02-17',
        sunset: { status: 'deprecated', replacedBy: 'grok-4.3' },
      },
    ],
  },
  cerebras: {
    id: 'cerebras',
    name: 'Cerebras',
    description: 'Cerebras Cloud LLMs',
    defaultModel: 'cerebras/gpt-oss-120b',
    modelPatterns: [/^cerebras/],
    icon: CerebrasIcon,
    color: '#6D5BF7',
    capabilities: {
      toolUsageControl: true,
    },
    models: [
      {
        id: 'cerebras/inkling-2-small',
        openModel: 'inkling-2-small',
        pricing: {
          input: 0.19,
          output: 1.5,
          updatedAt: '2026-12-31',
        },
        capabilities: { maxOutputTokens: 40000 },
        contextWindow: 262000,
      },
      {
        id: 'cerebras/qwen-3.8-27b',
        openModel: 'qwen3.8-27b',
        pricing: {
          input: 0.99,
          output: 1.49,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high'],
          },
          maxOutputTokens: 40960,
        },
        contextWindow: 131072,
        releaseDate: '2026-08-14',
      },
      {
        id: 'cerebras/gpt-oss-120b',
        openModel: 'gpt-oss-120b',
        pricing: {
          input: 0.35,
          output: 0.75,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 40000,
        },
        contextWindow: 131072,
        releaseDate: '2025-08-05',
      },
      {
        id: 'cerebras/llama3.1-8b',
        pricing: {
          input: 0.1,
          output: 0.1,
          updatedAt: '2026-04-01',
        },
        capabilities: {},
        contextWindow: 32768,
        releaseDate: '2024-08-27',
        sunset: { status: 'deprecated', replacedBy: 'cerebras/gpt-oss-120b' },
      },
      {
        id: 'cerebras/qwen-3-235b-a22b-instruct-2507',
        pricing: {
          input: 0.6,
          output: 1.2,
          updatedAt: '2026-04-01',
        },
        capabilities: {},
        contextWindow: 131072,
        releaseDate: '2025-07-29',
        sunset: { status: 'deprecated', replacedBy: 'cerebras/gpt-oss-120b' },
      },
      {
        id: 'cerebras/zai-glm-4.7',
        pricing: {
          input: 2.25,
          output: 2.75,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 40000,
        },
        contextWindow: 131072,
        releaseDate: '2025-12-22',
        sunset: { status: 'deprecated', replacedBy: 'cerebras/qwen-3.8-27b' },
      },
      {
        id: 'cerebras/gemma-4-31b',
        pricing: {
          input: 0.99,
          output: 1.49,
          updatedAt: '2026-07-10',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          maxOutputTokens: 40000,
        },
        contextWindow: 131072,
        releaseDate: '2026-04-02',
        sunset: { status: 'deprecated', replacedBy: 'cerebras/qwen-3.8-27b' },
      },
    ],
  },
  groq: {
    id: 'groq',
    fileAttachment: { maxBytes: 20 * 1024 * 1024, strategy: 'remote-url' },
    name: 'Groq',
    description: "Groq's LLM models with high-performance inference",
    defaultModel: 'groq/openai/gpt-oss-120b',
    modelPatterns: [/^groq/],
    icon: GroqIcon,
    color: '#F55036',
    capabilities: {
      inputs: ['image'],
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    models: [
      {
        id: 'groq/openai/gpt-oss-120b',
        openModel: 'gpt-oss-120b',
        pricing: {
          input: 0.33,
          cachedInput: 0.17,
          output: 0.71,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: [],
          maxOutputTokens: 65536,
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
        },
        contextWindow: 131072,
        releaseDate: '2025-08-05',
        recommended: true,
      },
      {
        id: 'groq/openai/gpt-oss-20b',
        openModel: 'gpt-oss-20b',
        pricing: {
          input: 0.17,
          cachedInput: 0.09,
          output: 0.36,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: [],
          maxOutputTokens: 65536,
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
        },
        contextWindow: 131072,
        releaseDate: '2025-08-05',
      },
      {
        id: 'groq/openai/gpt-oss-safeguard-20b',
        pricing: {
          input: 0.17,
          cachedInput: 0.09,
          output: 0.36,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: [],
          maxOutputTokens: 65536,
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
        },
        contextWindow: 131072,
        releaseDate: '2025-10-29',
      },
      {
        id: 'groq/qwen/qwen3-32b',
        pricing: {
          input: 0.29,
          output: 0.59,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          maxOutputTokens: 40960,
          thinking: {
            levels: ['enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 131072,
        releaseDate: '2025-04-29',
        sunset: { status: 'deprecated', replacedBy: 'groq/openai/gpt-oss-120b' },
      },
      {
        id: 'groq/qwen/qwen3.8-27b',
        openModel: 'qwen3.8-27b',
        pricing: {
          input: 0.8,
          output: 4.0,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          reasoningEffort: {
            values: ['none', 'low', 'medium', 'high'],
          },
          maxOutputTokens: 16384,
        },
        contextWindow: 131072,
        releaseDate: '2026-08-14',
      },
      {
        id: 'groq/qwen/qwen3.6-27b',
        pricing: {
          input: 0.6,
          output: 3.0,
          updatedAt: '2026-07-10',
        },
        capabilities: {
          maxOutputTokens: 16384,
          thinking: {
            levels: ['enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 131072,
        releaseDate: '2026-04-21',
        sunset: { status: 'deprecated', replacedBy: 'groq/qwen/qwen3.8-27b' },
      },
      {
        id: 'groq/llama-3.1-8b-instant',
        pricing: {
          input: 0.05,
          output: 0.08,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          maxOutputTokens: 131072,
        },
        contextWindow: 131072,
        releaseDate: '2024-07-23',
        speedOptimized: true,
        sunset: { status: 'deprecated', replacedBy: 'groq/openai/gpt-oss-20b' },
      },
      {
        id: 'groq/llama-3.3-70b-versatile',
        pricing: {
          input: 0.59,
          output: 0.79,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          maxOutputTokens: 32768,
        },
        contextWindow: 131072,
        releaseDate: '2024-12-06',
        sunset: { status: 'deprecated', replacedBy: 'groq/openai/gpt-oss-120b' },
      },
      {
        id: 'groq/meta-llama/llama-4-scout-17b-16e-instruct',
        pricing: {
          input: 0.11,
          output: 0.34,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          maxOutputTokens: 8192,
        },
        contextWindow: 131072,
        releaseDate: '2025-04-05',
        sunset: { status: 'deprecated', replacedBy: 'groq/openai/gpt-oss-120b' },
      },
      {
        id: 'groq/moonshotai/kimi-k2-instruct-0905',
        pricing: {
          input: 1.0,
          output: 3.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {},
        contextWindow: 262144,
        releaseDate: '2025-09-05',
        sunset: { status: 'deprecated', replacedBy: 'groq/openai/gpt-oss-120b' },
      },
    ],
  },
  sakana: {
    id: 'sakana',
    name: 'Sakana AI',
    description: 'Sakana AI Fugu and Namazu models via an OpenAI-compatible API',
    defaultModel: 'fugu',
    modelPatterns: [/^fugu/],
    icon: SakanaIcon,
    color: '#E60000',
    capabilities: {
      toolUsageControl: true,
    },
    models: [
      {
        id: 'fugu-ultra-v2.0',
        pricing: {
          input: 5,
          cachedInput: 0.5,
          output: 30,
          tiers: [{ aboveInputTokens: 272000, input: 10, cachedInput: 1, output: 45 }],
          updatedAt: '2026-09-14',
        },
        capabilities: {},
        releaseDate: '2026-09-11',
      },
      {
        id: 'fugu-max',
        pricing: {
          input: 1,
          cachedInput: 0.1,
          output: 4.5,
          updatedAt: '2026-12-31',
        },
        capabilities: {},
        releaseDate: '2026-09-11',
      },
      {
        id: 'fugu-max-v2.0',
        pricing: {
          input: 1,
          cachedInput: 0.1,
          output: 4.5,
          updatedAt: '2026-12-31',
        },
        capabilities: {},
      },
      {
        id: 'fugu-max-v1.0',
        pricing: {
          input: 2,
          cachedInput: 0.25,
          output: 6,
          updatedAt: '2026-09-14',
        },
        capabilities: {},
        releaseDate: '2026-09-11',
      },
      {
        id: 'sakana-namazu',
        pricing: {
          input: 1.9,
          cachedInput: 0.3,
          output: 6,
          updatedAt: '2026-12-31',
        },
        capabilities: {},
      },
      {
        id: 'sakana-namazu-v1.0',
        pricing: {
          input: 1.9,
          cachedInput: 0.3,
          output: 6,
          updatedAt: '2026-12-31',
        },
        capabilities: {},
      },
      {
        id: 'fugu',
        pricing: {
          input: 5,
          cachedInput: 0.5,
          output: 30,
          scheduled: {
            effectiveFrom: '2027-01-05T01:00:00Z',
            input: 5,
            cachedInput: 0.25,
            output: 25,
            tiers: [{ aboveInputTokens: 271999, input: 7, cachedInput: 0.35, output: 35 }],
          },
          updatedAt: '2026-12-31',
        },
        capabilities: {},
        contextWindow: 1000000,
        releaseDate: '2026-06-15',
        speedOptimized: true,
      },
      {
        id: 'fugu-ultra',
        pricing: {
          input: 5,
          cachedInput: 0.5,
          output: 30,
          tiers: [{ aboveInputTokens: 272000, input: 10, cachedInput: 1, output: 45 }],
          updatedAt: '2026-09-14',
        },
        capabilities: {},
        contextWindow: 1000000,
        releaseDate: '2026-06-15',
        recommended: true,
      },
    ],
  },
  nvidia: {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    description: "NVIDIA's Nemotron models via NIM's OpenAI-compatible API",
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    modelPatterns: [/^nvidia\//],
    icon: NvidiaIcon,
    color: '#77B900',
    isReseller: true,
    contextInformationAvailable: true,
    capabilities: {
      toolUsageControl: true,
    },
    models: [
      {
        id: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        pricing: {
          input: 0,
          output: 0,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          nativeStructuredOutputs: false,
        },
        contextWindow: 1000000,
        releaseDate: '2026-08-11',
      },
      {
        id: 'nvidia/llama-3.1-nemotron-70b-instruct',
        pricing: {
          input: 1.2,
          output: 1.2,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          toolUsageControl: true,
          maxOutputTokens: 4096,
        },
        contextWindow: 128000,
        releaseDate: '2024-10-15',
        sunset: { status: 'deprecated', replacedBy: 'nvidia/nemotron-3-ultra-550b-a55b' },
      },
      {
        id: 'nvidia/llama-3.1-nemotron-ultra-253b-v1',
        pricing: {
          input: 0.6,
          output: 1.8,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          toolUsageControl: true,
          maxOutputTokens: 8192,
        },
        contextWindow: 131072,
        releaseDate: '2025-04-07',
        sunset: { status: 'deprecated', replacedBy: 'nvidia/nemotron-3-ultra-550b-a55b' },
      },
      {
        id: 'nvidia/llama-3.3-nemotron-super-49b-v1.5',
        pricing: {
          input: 0.4,
          output: 0.4,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          toolUsageControl: true,
          maxOutputTokens: 8192,
        },
        contextWindow: 131072,
        releaseDate: '2025-07-25',
        sunset: { status: 'deprecated', replacedBy: 'nvidia/nemotron-3-ultra-550b-a55b' },
      },
      {
        id: 'nvidia/nemotron-3-nano-30b-a3b',
        pricing: {
          input: 0.05,
          output: 0.2,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          toolUsageControl: true,
          maxOutputTokens: 8192,
        },
        contextWindow: 262144,
        releaseDate: '2025-12-15',
        speedOptimized: true,
        sunset: { status: 'deprecated', replacedBy: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
      },
      {
        id: 'nvidia/nemotron-3-super-120b-a12b',
        pricing: {
          input: 0.08,
          output: 0.45,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          temperature: { min: 0, max: 2 },
          toolUsageControl: true,
          maxOutputTokens: 8192,
        },
        contextWindow: 1048576,
        releaseDate: '2026-03-11',
        sunset: { status: 'deprecated', replacedBy: 'nvidia/nemotron-3-ultra-550b-a55b' },
      },
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b',
        openModel: 'nemotron-3-ultra',
        pricing: {
          input: 0.5,
          output: 2.2,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 32768,
        },
        contextWindow: 1048576,
        releaseDate: '2026-06-04',
      },
    ],
  },
  meta: {
    id: 'meta',
    name: 'Meta',
    description: "Meta's Muse models via the Meta Model API (OpenAI-compatible)",
    defaultModel: 'muse-spark-1.3',
    modelPatterns: [/^muse-(?:wonder|spark|ember)-\d/],
    icon: MetaIcon,
    color: '#0082FB',
    capabilities: {
      temperature: { min: 0, max: 2 },
      toolUsageControl: true,
    },
    models: [
      {
        id: 'muse-wonder-1.0',
        pricing: {
          input: 4.0,
          cachedInput: 0.2,
          output: 20.0,
          updatedAt: '2026-12-10',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
        },
        contextWindow: 1048576,
        releaseDate: '2026-10-12',
      },
      {
        id: 'muse-spark-1.3',
        pricing: {
          input: 1.25,
          cachedInput: 0.15,
          output: 4.25,
          updatedAt: '2026-09-02',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
        },
        contextWindow: 1048576,
        releaseDate: '2026-09-02',
        recommended: true,
      },
      {
        id: 'muse-spark-1.2',
        pricing: {
          input: 1.25,
          cachedInput: 0.15,
          output: 4.25,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          reasoningEffort: { values: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
        },
        contextWindow: 1048576,
      },
      {
        id: 'muse-spark-1.1',
        pricing: {
          input: 1.25,
          cachedInput: 0.15,
          output: 4.25,
          updatedAt: '2026-07-09',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 1048576,
        releaseDate: '2026-07-09',
      },
      {
        id: 'muse-ember-1.1',
        pricing: {
          input: 0.07,
          cachedInput: 0.002,
          output: 0.35,
          updatedAt: '2026-12-10',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 524288,
        },
        contextWindow: 1048576,
        releaseDate: '2026-12-08',
        speedOptimized: true,
      },
      {
        id: 'muse-ember-1.0',
        pricing: {
          input: 0.1,
          cachedInput: 0.004,
          output: 0.5,
          tiers: [{ aboveInputTokens: 200000, input: 0.3, cachedInput: 0.012, output: 1.5 }],
          updatedAt: '2026-12-10',
        },
        capabilities: {
          reasoningEffort: {
            values: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 524288,
        },
        contextWindow: 1048576,
        releaseDate: '2026-11-09',
      },
    ],
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi',
    description: "Moonshot AI's Kimi models via an OpenAI-compatible API",
    defaultModel: 'kimi-k3',
    // No fallback pattern — an unscoped `/^kimi/` would overmatch Kimi weights re-hosted by
    // other providers (e.g. `moonshotai/kimi-*` on aggregators) and misroute them here.
    modelPatterns: [],
    icon: KimiIcon,
    color: '#1783FF',
    contextInformationAvailable: true,
    capabilities: {
      inputs: ['image'],
      toolUsageControl: true,
    },
    models: [
      {
        id: 'kimi-k3.2-flash',
        openModel: 'kimi-k3.2-flash',
        pricing: {
          input: 0.3,
          cachedInput: 0.006,
          output: 1.2,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          toolUsageControl: true,
          reasoningEffort: { values: ['low', 'medium', 'high', 'xhigh', 'max'] },
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
      },
      {
        id: 'kimi-k3.1-pro',
        openModel: 'kimi-k3.1-pro',
        pricing: {
          input: 2.0,
          cachedInput: 0.2,
          output: 10.0,
          updatedAt: '2026-12-01',
        },
        capabilities: {
          toolUsageControl: true,
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
        releaseDate: '2026-10-23',
      },
      {
        id: 'kimi-k3.1-pro-highspeed',
        pricing: {
          input: 4,
          cachedInput: 0.2,
          output: 20,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          toolUsageControl: true,
          reasoningEffort: { values: ['low', 'high', 'max'] },
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
        speedOptimized: true,
      },
      {
        id: 'kimi-k3',
        openModel: 'kimi-k3',
        pricing: {
          input: 3.0,
          cachedInput: 0.3,
          output: 15.0,
          updatedAt: '2026-07-16',
        },
        capabilities: {
          toolUsageControl: true,
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
        releaseDate: '2026-07-16',
        recommended: true,
      },
      {
        id: 'kimi-k2.7-code',
        pricing: {
          input: 0.95,
          cachedInput: 0.19,
          output: 4.0,
          updatedAt: '2026-07-16',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 262144,
        releaseDate: '2026-06-12',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kimi-k2.7-code-highspeed',
        pricing: {
          input: 1.9,
          cachedInput: 0.38,
          output: 8.0,
          updatedAt: '2026-07-16',
        },
        capabilities: {
          toolUsageControl: true,
        },
        contextWindow: 262144,
        releaseDate: '2026-06-12',
        speedOptimized: true,
        sunset: { status: 'legacy' },
      },
      {
        id: 'kimi-k2.6',
        pricing: {
          input: 0.95,
          cachedInput: 0.16,
          output: 4.0,
          updatedAt: '2026-07-16',
        },
        capabilities: {
          toolUsageControl: true,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 262144,
        sunset: { status: 'legacy' },
      },
    ],
  },
  kie: {
    id: 'kie',
    name: 'Kie',
    description: 'Claude, GPT, Grok, and Kimi models through the Kie.ai API',
    defaultModel: 'kie/claude-opus-5-5',
    modelPatterns: [/^kie\//],
    icon: KieIcon,
    color: '#1D4ED8',
    isReseller: true,
    capabilities: {
      toolUsageControl: true,
    },
    models: [
      {
        id: 'kie/claude-opus-5-6',
        pricing: {
          input: 1.6,
          cachedInput: 0.08,
          output: 8,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-21',
      },
      {
        id: 'kie/claude-sonnet-5-6',
        pricing: {
          input: 0.8,
          cachedInput: 0.04,
          output: 4,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-21',
      },
      {
        id: 'kie/claude-fable-5-2',
        pricing: {
          input: 3.2,
          cachedInput: 0.08,
          output: 16,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-11-09',
      },
      {
        id: 'kie/claude-sonnet-5-5',
        pricing: {
          input: 0.8,
          output: 4,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          forcedToolUse: false,
          thinking: {
            levels: ['enabled'],
            default: 'enabled',
            noneMode: 'between_tools',
          },
        },
        releaseDate: '2026-09-28',
      },
      {
        id: 'kie/claude-opus-5-5',
        pricing: {
          input: 1.6,
          output: 8.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'medium',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-22',
        recommended: true,
      },
      {
        id: 'kie/claude-opus-5',
        pricing: {
          input: 2.0,
          output: 10.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-07-24',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-fable-5',
        pricing: {
          input: 4.0,
          output: 20.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-09',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-sonnet-5',
        pricing: {
          input: 0.85,
          output: 4.275,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-30',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-opus-4-8',
        pricing: {
          input: 2.0,
          output: 10.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-05-28',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-opus-4-7',
        pricing: {
          input: 1.425,
          output: 7.15,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'xhigh', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-04-16',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-opus-4-6',
        pricing: {
          input: 1.425,
          output: 7.15,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          temperature: {
            min: 0,
            max: 1,
          },
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-02-05',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-sonnet-4-6',
        pricing: {
          input: 0.85,
          output: 4.275,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          temperature: {
            min: 0,
            max: 1,
          },
          maxOutputTokens: 128000,
          thinking: {
            levels: ['low', 'medium', 'high', 'max'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-02-17',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-opus-4-5',
        pricing: {
          input: 1.425,
          output: 7.15,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          temperature: {
            min: 0,
            max: 1,
          },
          maxOutputTokens: 64000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-11-24',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-sonnet-4-5',
        pricing: {
          input: 0.85,
          output: 4.275,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          temperature: {
            min: 0,
            max: 1,
          },
          maxOutputTokens: 64000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-09-29',
        sunset: { status: 'legacy' },
      },
      {
        id: 'kie/claude-haiku-4-5',
        pricing: {
          input: 0.275,
          output: 1.425,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          temperature: {
            min: 0,
            max: 1,
          },
          maxOutputTokens: 64000,
          thinking: {
            levels: ['low', 'medium', 'high'],
            default: 'high',
            streamed: 'summary',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-10-15',
      },
      {
        id: 'kie/gpt-6-3-astra',
        pricing: {
          input: 2.4,
          cachedInput: 0.12,
          output: 12,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          reasoningEffort: { values: ['low', 'medium', 'high', 'xhigh', 'max'] },
        },
        contextWindow: 1050000,
        releaseDate: '2026-12-11',
      },
      {
        id: 'kie/gpt-6-2-astra',
        pricing: {
          input: 2.4,
          cachedInput: 0.12,
          output: 12,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          reasoningEffort: { values: ['low', 'medium', 'high', 'xhigh', 'max'] },
        },
        contextWindow: 1050000,
        releaseDate: '2026-11-17',
      },
      {
        id: 'kie/gpt-6-2-sol',
        pricing: {
          input: 0.6,
          cachedInput: 0.03,
          output: 3,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          reasoningEffort: { values: ['low', 'medium', 'high', 'xhigh', 'max'] },
        },
        contextWindow: 1050000,
        releaseDate: '2026-11-17',
      },
      {
        id: 'kie/gpt-6-1-terra',
        pricing: {
          input: 0.3,
          cachedInput: 0.015,
          output: 1.5,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          reasoningEffort: { values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] },
        },
        contextWindow: 1050000,
        releaseDate: '2026-10-26',
      },
      {
        id: 'kie/gpt-6-1-sol',
        pricing: {
          input: 0.6,
          cachedInput: 0.03,
          output: 3,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          forcedToolUse: false,
          maxOutputTokens: 128000,
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-29',
      },
      {
        id: 'kie/gpt-6-astra',
        pricing: {
          input: 2.8,
          cachedInput: 0.28,
          output: 14.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 272000,
        releaseDate: '2026-09-03',
        recommended: true,
      },
      {
        id: 'kie/gpt-6-sol',
        pricing: {
          input: 0.6,
          cachedInput: 0.06,
          output: 3.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 272000,
        releaseDate: '2026-09-22',
      },
      {
        id: 'kie/gpt-6-luna',
        pricing: {
          input: 0.03,
          cachedInput: 0.003,
          output: 0.15,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-22',
        sunset: { status: 'deprecated', replacedBy: 'kie/gpt-5-6-luna' },
      },
      {
        id: 'kie/gpt-5-6-sol',
        pricing: {
          input: 1.4,
          cachedInput: 0.14,
          output: 8.4,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 272000,
        releaseDate: '2026-07-09',
      },
      {
        id: 'kie/gpt-5-6-terra',
        pricing: {
          input: 0.56,
          cachedInput: 0.056,
          output: 3.36,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 272000,
        releaseDate: '2026-07-09',
      },
      {
        id: 'kie/gpt-5-6-luna',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          output: 0.6,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 272000,
        releaseDate: '2026-07-09',
      },
      {
        id: 'kie/gpt-5-5',
        pricing: {
          input: 1.4,
          cachedInput: 0.14,
          output: 8.4,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-04-23',
        sunset: { status: 'deprecated', replacedBy: 'kie/gpt-6-1-sol' },
      },
      {
        id: 'kie/grok-4-6',
        pricing: {
          input: 0.8,
          cachedInput: 0.2,
          output: 2.4,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 500000,
        releaseDate: '2026-08-12',
      },
      {
        id: 'kie/grok-4-5',
        pricing: {
          input: 0.8,
          cachedInput: 0.12,
          output: 2.4,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 500000,
        releaseDate: '2026-07-08',
      },
      {
        id: 'kie/grok-4-3',
        pricing: {
          input: 0.5,
          cachedInput: 0.08,
          output: 1.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-04-30',
      },
      {
        id: 'kie/kimi-k3',
        openModel: 'kimi-k3',
        pricing: {
          input: 2.4,
          cachedInput: 0.24,
          output: 12.0,
          updatedAt: '2026-09-28',
        },
        capabilities: {
          reasoningEffort: {
            values: ['low', 'medium', 'high'],
          },
          maxOutputTokens: 1048576,
        },
        contextWindow: 1048576,
        releaseDate: '2026-07-16',
      },
    ],
  },
  zai: {
    id: 'zai',
    name: 'Z.ai',
    description: "Z.ai's GLM models via an OpenAI-compatible API",
    defaultModel: 'glm-4.6',
    modelPatterns: [],
    icon: ZaiIcon,
    color: '#2D2D2D',
    contextInformationAvailable: true,
    capabilities: {
      temperature: { min: 0, max: 1 },
      toolUsageControl: true,
    },
    models: [
      {
        id: 'glm-5.4',
        openModel: 'glm-5.4',
        pricing: {
          input: 1.4,
          cachedInput: 0.26,
          output: 4.4,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          forcedToolUse: false,
          maxOutputTokens: 131072,
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-11-23',
      },
      {
        id: 'glm-5.3',
        openModel: 'glm-5.3',
        pricing: {
          input: 1.4,
          cachedInput: 0.26,
          output: 4.4,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          forcedToolUse: false,
          maxOutputTokens: 131072,
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-08-18',
        recommended: true,
      },
      {
        id: 'glm-5.3-flashx',
        pricing: {
          input: 0.37,
          cachedInput: 0.075,
          output: 1.25,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          forcedToolUse: false,
          maxOutputTokens: 131072,
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
        },
        contextWindow: 1000000,
        speedOptimized: true,
      },
      {
        id: 'glm-5.3-flash',
        openModel: 'glm-5.3-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.03,
          output: 0.5,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          forcedToolUse: false,
          maxOutputTokens: 131072,
          reasoningEffort: {
            values: ['low', 'high', 'max'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-08-26',
        speedOptimized: true,
      },
      {
        id: 'glm-5.2',
        openModel: 'glm-5.2',
        pricing: {
          input: 1.4,
          cachedInput: 0.26,
          output: 4.4,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
          reasoningEffort: {
            values: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          },
        },
        contextWindow: 1000000,
        releaseDate: '2026-06-13',
      },
      {
        id: 'glm-5.1',
        pricing: {
          input: 1.4,
          cachedInput: 0.26,
          output: 4.4,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 200000,
        releaseDate: '2026-04-07',
      },
      {
        id: 'glm-5',
        openModel: 'glm-5',
        pricing: {
          input: 1.0,
          cachedInput: 0.2,
          output: 3.2,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 200000,
        releaseDate: '2026-02-11',
      },
      {
        id: 'glm-5-turbo',
        pricing: {
          input: 1.2,
          output: 4.0,
          updatedAt: '2026-07-10',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 200000,
        releaseDate: '2026-03-15',
        sunset: { status: 'legacy' },
      },
      {
        id: 'glm-4.7',
        pricing: {
          input: 0.6,
          cachedInput: 0.11,
          output: 2.2,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-12-22',
      },
      {
        id: 'glm-4.7-flashx',
        pricing: {
          input: 0.07,
          cachedInput: 0.01,
          output: 0.4,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
        },
        contextWindow: 200000,
        releaseDate: '2025-12-22',
      },
      {
        id: 'glm-4.6',
        pricing: {
          input: 0.6,
          cachedInput: 0.11,
          output: 2.2,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 131072,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 200000,
        releaseDate: '2025-09-30',
      },
      {
        id: 'glm-4.5',
        pricing: {
          input: 0.6,
          cachedInput: 0.11,
          output: 2.2,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 98304,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 128000,
        releaseDate: '2025-07-28',
      },
      {
        id: 'glm-4.5-air',
        pricing: {
          input: 0.2,
          cachedInput: 0.03,
          output: 1.1,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 98304,
          thinking: {
            levels: ['disabled', 'enabled'],
            default: 'enabled',
          },
        },
        contextWindow: 128000,
        releaseDate: '2025-07-28',
      },
      {
        id: 'glm-4.5-x',
        pricing: {
          input: 2.2,
          cachedInput: 0.45,
          output: 8.9,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 98304,
        },
        contextWindow: 128000,
        releaseDate: '2025-07-28',
      },
      {
        id: 'glm-4.5-airx',
        pricing: {
          input: 1.1,
          cachedInput: 0.22,
          output: 4.5,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 98304,
        },
        contextWindow: 128000,
        releaseDate: '2025-07-28',
      },
      {
        id: 'glm-4-32b-0414-128k',
        pricing: {
          input: 0.1,
          output: 0.1,
          updatedAt: '2026-07-10',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          toolUsageControl: true,
          maxOutputTokens: 16384,
        },
        contextWindow: 128000,
        releaseDate: '2025-04-14',
      },
    ],
  },
  mistral: {
    id: 'mistral',
    name: 'Mistral AI',
    description: "Mistral AI's language models",
    defaultModel: 'mistral-large-latest',
    modelPatterns: [
      /^mistral/,
      /^magistral/,
      /^open-mistral/,
      /^codestral/,
      /^ministral/,
      /^devstral/,
    ],
    icon: MistralIcon,
    color: '#F7D046',
    capabilities: {
      inputs: ['image'],
      toolUsageControl: true,
    },
    models: [
      {
        id: 'mistral-5-flash',
        pricing: {
          input: 0.21,
          cachedInput: 0.025,
          output: 0.6,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          maxOutputTokens: 256000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-17',
      },
      {
        id: 'mistral-5-nano',
        pricing: {
          input: 0.105,
          cachedInput: 0.0125,
          output: 0.3,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          maxOutputTokens: 256000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-17',
      },
      {
        id: 'mistral-large-4',
        pricing: {
          input: 0.7,
          cachedInput: 0.07,
          output: 2.1,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 1000000,
        releaseDate: '2026-11-05',
      },
      {
        id: 'mistral-medium-3-5',
        pricing: {
          input: 1.5,
          cachedInput: 0.15,
          output: 7.5,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2026-04-28',
        sunset: { status: 'legacy' },
      },
      {
        id: 'mistral-medium-3',
        pricing: {
          input: 1.5,
          cachedInput: 0.15,
          output: 7.5,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2026-04-28',
        sunset: { status: 'legacy' },
      },
      {
        id: 'zai-glm-5-4',
        openModel: 'glm-5.4',
        pricing: {
          input: 1.4,
          cachedInput: 0.18,
          output: 4.4,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
          maxOutputTokens: 128000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-02',
      },
      {
        id: 'zai-glm-5-3-flash',
        openModel: 'glm-5.3-flash',
        pricing: {
          input: 0.15,
          cachedInput: 0.03,
          output: 0.5,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
          maxOutputTokens: 128000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-10-22',
      },
      {
        id: 'zai-glm-5-3',
        openModel: 'glm-5.3',
        pricing: {
          input: 1.4,
          cachedInput: 0.14,
          output: 4.4,
          updatedAt: '2026-10-07',
        },
        capabilities: {
          inputs: [],
          temperature: { min: 0, max: 1.5 },
          maxOutputTokens: 128000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-15',
      },
      {
        id: 'zai-glm-5-2',
        openModel: 'glm-5.2',
        pricing: {
          input: 1.4,
          cachedInput: 0.14,
          output: 4.4,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
          maxOutputTokens: 128000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-08-06',
        sunset: { status: 'deprecated', replacedBy: 'zai-glm-5-3' },
      },
      {
        /** Free preview retires September 30, 2026: https://docs.mistral.ai/resources/changelogs */
        id: 'labs-leanstral-1-5',
        pricing: {
          input: 0,
          cachedInput: 0,
          output: 0,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
          maxOutputTokens: 128000,
        },
        contextWindow: 256000,
        releaseDate: '2026-06-30',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'mistral-large-latest',
        pricing: {
          input: 0.7,
          cachedInput: 0.07,
          output: 2.1,
          updatedAt: '2026-11-20',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 1000000,
        releaseDate: '2026-11-05',
        recommended: true,
      },
      {
        id: 'mistral-large-2512',
        pricing: {
          input: 0.5,
          cachedInput: 0.05,
          output: 1.5,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        sunset: { status: 'legacy' },
      },
      {
        id: 'mistral-small-2603',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.6,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2026-03-16',
      },
      {
        id: 'devstral-2512',
        pricing: {
          input: 0.4,
          output: 2.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-09',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'mistral-large-2411',
        pricing: {
          input: 2.0,
          output: 6.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2024-11-18',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'magistral-medium-latest',
        pricing: {
          input: 2.0,
          output: 5.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-09-18',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'magistral-medium-2509',
        pricing: {
          input: 2.0,
          output: 5.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-09-18',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'magistral-small-latest',
        pricing: {
          input: 0.5,
          output: 1.5,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-09-18',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'magistral-small-2509',
        pricing: {
          input: 0.5,
          output: 1.5,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-09-18',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'mistral-medium-latest',
        pricing: {
          input: 1.5,
          cachedInput: 0.15,
          output: 7.5,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2026-04-28',
        sunset: { status: 'legacy' },
      },
      {
        id: 'mistral-medium-2604',
        pricing: {
          input: 1.5,
          cachedInput: 0.15,
          output: 7.5,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2026-04-29',
        sunset: { status: 'legacy' },
      },
      {
        id: 'mistral-medium-2508',
        pricing: {
          input: 0.4,
          output: 2.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-08-12',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'mistral-medium-2505',
        pricing: {
          input: 0.4,
          output: 2.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-05-07',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'mistral-small-latest',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.6,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2026-03-16',
      },
      {
        id: 'mistral-small-2506',
        pricing: {
          input: 0.1,
          output: 0.3,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-06-20',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'open-mistral-nemo',
        pricing: {
          input: 0.15,
          output: 0.15,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2024-07-18',
        sunset: { status: 'deprecated', replacedBy: 'ministral-8b-2512' },
      },
      {
        id: 'codestral-latest',
        pricing: {
          input: 0.3,
          output: 0.9,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-07-30',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'codestral-2508',
        pricing: {
          input: 0.3,
          output: 0.9,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-07-30',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'devstral-latest',
        pricing: {
          input: 0.4,
          output: 2.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-09',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'devstral-small-latest',
        pricing: {
          input: 0.1,
          output: 0.3,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-09',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'devstral-small-2507',
        pricing: {
          input: 0.1,
          output: 0.3,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-07-10',
        sunset: { status: 'deprecated', replacedBy: 'mistral-small-2603' },
      },
      {
        id: 'devstral-medium-2507',
        pricing: {
          input: 0.4,
          output: 2.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 128000,
        releaseDate: '2025-07-10',
        sunset: { status: 'deprecated', replacedBy: 'mistral-large-4' },
      },
      {
        id: 'ministral-14b-latest',
        pricing: {
          input: 0.2,
          cachedInput: 0.02,
          output: 0.2,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        speedOptimized: true,
      },
      {
        id: 'ministral-14b-2512',
        pricing: {
          input: 0.2,
          cachedInput: 0.02,
          output: 0.2,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        speedOptimized: true,
      },
      {
        id: 'ministral-8b-latest',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.15,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        speedOptimized: true,
      },
      {
        id: 'ministral-8b-2512',
        pricing: {
          input: 0.15,
          cachedInput: 0.015,
          output: 0.15,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        speedOptimized: true,
      },
      {
        id: 'ministral-3b-latest',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          output: 0.1,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        speedOptimized: true,
      },
      {
        id: 'ministral-3b-2512',
        pricing: {
          input: 0.1,
          cachedInput: 0.01,
          output: 0.1,
          updatedAt: '2026-12-31',
        },
        capabilities: {
          temperature: { min: 0, max: 1.5 },
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
        speedOptimized: true,
      },
    ],
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama',
    description: 'Local LLM models via Ollama',
    defaultModel: '',
    modelPatterns: [/^ollama\//],
    icon: OllamaIcon,
    capabilities: {
      inputs: ['image'],
      toolUsageControl: false, // Ollama does not support tool_choice parameter
    },
    contextInformationAvailable: false,
    models: [], // Populated dynamically
  },
  bedrock: {
    id: 'bedrock',
    name: 'AWS Bedrock',
    description: 'AWS Bedrock foundation models',
    defaultModel: 'bedrock/anthropic.claude-sonnet-5-5',
    modelPatterns: [/^bedrock\//],
    icon: BedrockIcon,
    color: '#FF9900',
    isReseller: true,
    capabilities: {
      inputs: ['image', 'document'],
      toolUsageControl: true,
    },
    models: [
      {
        id: 'bedrock/openai.gpt-6.3-astra',
        pricing: {
          input: 8.8,
          cachedInput: 0.44,
          output: 44,
          tiers: [{ aboveInputTokens: 272000, input: 17.6, cachedInput: 0.88, output: 66 }],
          updatedAt: '2026-12-22',
        },
        capabilities: {
          inputs: ['image'],
          forcedToolUse: false,
          maxOutputTokens: 130000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-12-11',
      },
      {
        id: 'bedrock/openai.gpt-6.2-astra',
        pricing: {
          input: 8.8,
          cachedInput: 0.44,
          output: 44,
          tiers: [{ aboveInputTokens: 272000, input: 17.6, cachedInput: 0.88, output: 66 }],
          updatedAt: '2026-12-22',
        },
        capabilities: {
          inputs: ['image'],
          forcedToolUse: false,
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-11-17',
      },
      {
        id: 'bedrock/openai.gpt-6.2-sol',
        pricing: {
          input: 2.2,
          cachedInput: 0.11,
          output: 11,
          tiers: [{ aboveInputTokens: 272000, input: 4.4, cachedInput: 0.22, output: 16.5 }],
          updatedAt: '2026-12-22',
        },
        capabilities: {
          inputs: ['image'],
          forcedToolUse: false,
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-11-17',
      },
      {
        mirrorOf: 'claude-opus-5-6',
        id: 'bedrock/anthropic.claude-opus-5-6',
        pricing: {
          input: 4.4,
          cachedInput: 0.22,
          output: 22,
          updatedAt: '2026-12-22',
        },
      },
      {
        mirrorOf: 'claude-sonnet-5-6',
        id: 'bedrock/anthropic.claude-sonnet-5-6',
        pricing: {
          input: 2.2,
          cachedInput: 0.11,
          output: 11,
          updatedAt: '2026-12-22',
        },
      },
      {
        id: 'bedrock/amazon.ergo-1.0',
        pricing: {
          input: 1.1,
          cachedInput: 0.033,
          output: 3.3,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          inputs: [],
          forcedToolUse: false,
          maxOutputTokens: 131072,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-01',
      },
      {
        id: 'bedrock/openai.gpt-6.1-terra',
        pricing: {
          input: 1.1,
          cachedInput: 0.055,
          output: 5.5,
          tiers: [{ aboveInputTokens: 272000, input: 2.2, cachedInput: 0.11, output: 8.25 }],
          updatedAt: '2026-12-31',
        },
        capabilities: { inputs: ['image'], forcedToolUse: false, maxOutputTokens: 128000 },
        contextWindow: 1050000,
        releaseDate: '2026-10-26',
      },
      {
        id: 'bedrock/xai.grok-4.7',
        pricing: {
          input: 2.2,
          cachedInput: 0.55,
          output: 6.6,
          updatedAt: '2026-12-31',
        },
        capabilities: { inputs: ['image'], forcedToolUse: false },
        contextWindow: 524288,
        releaseDate: '2026-09-28',
      },
      {
        id: 'bedrock/openai.gpt-6.1-sol',
        pricing: {
          input: 2.2,
          cachedInput: 0.11,
          output: 11,
          tiers: [{ aboveInputTokens: 272000, input: 4.4, cachedInput: 0.22, output: 16.5 }],
          updatedAt: '2026-10-07',
        },
        capabilities: {
          inputs: ['image'],
          forcedToolUse: false,
          maxOutputTokens: 131072,
        },
        contextWindow: 1000000,
        releaseDate: '2026-09-29',
      },
      {
        id: 'bedrock/openai.gpt-6-sol',
        pricing: {
          input: 2.2,
          cachedInput: 0.22,
          output: 11,
          tiers: [{ aboveInputTokens: 272000, input: 4.4, cachedInput: 0.44, output: 16.5 }],
          updatedAt: '2026-12-31',
        },
        capabilities: { inputs: ['image'], forcedToolUse: false, maxOutputTokens: 128000 },
        contextWindow: 1050000,
        releaseDate: '2026-09-22',
      },
      {
        id: 'bedrock/openai.gpt-6-luna',
        pricing: {
          input: 0.11,
          cachedInput: 0.011,
          output: 0.55,
          tiers: [{ aboveInputTokens: 272000, input: 0.22, cachedInput: 0.022, output: 0.825 }],
          updatedAt: '2026-12-31',
        },
        capabilities: { inputs: ['image'], forcedToolUse: false, maxOutputTokens: 128000 },
        contextWindow: 1050000,
        releaseDate: '2026-09-22',
      },
      {
        mirrorOf: 'claude-fable-5-2',
        id: 'bedrock/anthropic.claude-fable-5-2',
        pricing: {
          input: 8.8,
          cachedInput: 0.22,
          output: 44,
          updatedAt: '2026-11-20',
        },
      },
      {
        mirrorOf: 'claude-opus-5-5',
        id: 'bedrock/anthropic.claude-opus-5-5',
        pricing: {
          input: 4.4,
          cachedInput: 0.22,
          output: 22,
          updatedAt: '2026-11-20',
        },
      },
      {
        mirrorOf: 'claude-sonnet-5-5',
        id: 'bedrock/anthropic.claude-sonnet-5-5',
        pricing: {
          input: 2.2,
          cachedInput: 0.11,
          output: 11,
          updatedAt: '2026-11-20',
        },
        recommended: true,
      },
      {
        mirrorOf: 'claude-haiku-5-5',
        id: 'bedrock/anthropic.claude-haiku-5-5',
        pricing: {
          input: 0.11,
          cachedInput: 0.011,
          output: 0.55,
          tiers: [
            {
              aboveInputTokens: 100000,
              input: 0.55,
              cachedInput: 0.055,
              output: 2.75,
            },
          ],
          updatedAt: '2026-11-20',
        },
      },
      {
        mirrorOf: 'claude-fable-5-1',
        id: 'bedrock/anthropic.claude-fable-5-1',
        pricing: {
          input: 11,
          cachedInput: 0.275,
          output: 55,
          updatedAt: '2026-11-20',
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-5',
        id: 'bedrock/anthropic.claude-opus-5',
        pricing: {
          input: 5.5,
          cachedInput: 0.55,
          output: 27.5,
          updatedAt: '2026-09-14',
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-sonnet-5',
        id: 'bedrock/anthropic.claude-sonnet-5',
        pricing: {
          input: 2.2,
          cachedInput: 0.22,
          output: 11,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          promptCaching: { minimumCacheableTokens: 1024 },
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-fable-5',
        id: 'bedrock/anthropic.claude-fable-5',
        pricing: {
          input: 11,
          cachedInput: 1.1,
          output: 55,
          updatedAt: '2026-09-14',
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-8',
        id: 'bedrock/anthropic.claude-opus-4-8',
        pricing: {
          input: 5.5,
          cachedInput: 0.55,
          output: 27.5,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          promptCaching: { minimumCacheableTokens: 1024 },
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-7',
        id: 'bedrock/anthropic.claude-opus-4-7',
        pricing: {
          input: 5.5,
          cachedInput: 0.55,
          output: 27.5,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          promptCaching: { minimumCacheableTokens: 4096 },
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-sonnet-4-6',
        id: 'bedrock/anthropic.claude-sonnet-4-6',
        pricing: {
          input: 3.3,
          cachedInput: 0.33,
          output: 16.5,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          maxOutputTokens: 64000,
          promptCaching: { minimumCacheableTokens: 1024 },
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-6',
        id: 'bedrock/anthropic.claude-opus-4-6-v1',
        pricing: {
          input: 5.5,
          cachedInput: 0.55,
          output: 27.5,
          updatedAt: '2026-09-14',
        },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-opus-4-5',
        id: 'bedrock/anthropic.claude-opus-4-5-20251101-v1:0',
        pricing: { input: 5.5, cachedInput: 0.55, output: 27.5, updatedAt: '2026-12-31' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-sonnet-4-5',
        id: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
        pricing: { input: 3.3, cachedInput: 0.33, output: 16.5, updatedAt: '2026-12-31' },
        sunset: { status: 'legacy' },
      },
      {
        mirrorOf: 'claude-haiku-4-5',
        id: 'bedrock/anthropic.claude-haiku-4-5-20251001-v1:0',
        pricing: { input: 1.1, cachedInput: 0.11, output: 5.5, updatedAt: '2026-12-31' },
        speedOptimized: true,
      },
      {
        mirrorOf: 'claude-opus-4-1',
        id: 'bedrock/anthropic.claude-opus-4-1-20250805-v1:0',
        pricing: { updatedAt: '2026-06-11' },
        capabilities: {
          nativeStructuredOutputs: true,
          thinking: undefined,
        },
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/openai.gpt-6-astra',
        pricing: {
          input: 11,
          cachedInput: 1.1,
          output: 55,
          tiers: [{ aboveInputTokens: 272000, input: 22, cachedInput: 2.2, output: 82.5 }],
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: ['image'],
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-09-08',
      },
      {
        id: 'bedrock/openai.gpt-5.6-sol',
        pricing: {
          input: 4.4,
          cachedInput: 0.44,
          output: 22,
          tiers: [{ aboveInputTokens: 272000, input: 8.8, cachedInput: 0.88, output: 33 }],
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: ['image'],
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-07-13',
      },
      {
        id: 'bedrock/openai.gpt-5.6-terra',
        pricing: {
          input: 2.2,
          cachedInput: 0.22,
          output: 13.2,
          tiers: [{ aboveInputTokens: 272000, input: 4.4, cachedInput: 0.44, output: 19.8 }],
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: ['image'],
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-07-13',
      },
      {
        id: 'bedrock/openai.gpt-5.6-luna',
        pricing: {
          input: 0.22,
          cachedInput: 0.022,
          output: 1.32,
          tiers: [{ aboveInputTokens: 272000, input: 0.44, cachedInput: 0.044, output: 1.98 }],
          updatedAt: '2026-12-31',
        },
        capabilities: {
          inputs: ['image'],
          maxOutputTokens: 128000,
        },
        contextWindow: 1050000,
        releaseDate: '2026-07-13',
      },
      {
        id: 'bedrock/openai.gpt-oss-120b-1:0',
        openModel: 'gpt-oss-120b',
        pricing: {
          input: 0.15,
          output: 0.6,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          inputs: ['document'],
          nativeStructuredOutputs: true,
          maxOutputTokens: 16000,
        },
        contextWindow: 128000,
        releaseDate: '2025-08-05',
      },
      {
        id: 'bedrock/openai.gpt-oss-20b-1:0',
        openModel: 'gpt-oss-20b',
        pricing: {
          input: 0.07,
          output: 0.3,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          inputs: ['document'],
          nativeStructuredOutputs: true,
          maxOutputTokens: 16000,
        },
        contextWindow: 128000,
        releaseDate: '2025-08-05',
      },
      {
        id: 'bedrock/minimax.minimax-m2.5',
        pricing: {
          input: 0.3,
          output: 1.2,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          inputs: ['document'],
          nativeStructuredOutputs: true,
          maxOutputTokens: 8000,
        },
        contextWindow: 196000,
        releaseDate: '2026-02-12',
      },
      {
        id: 'bedrock/zai.glm-5.4',
        openModel: 'glm-5.4',
        pricing: {
          input: 1.54,
          cachedInput: 0.286,
          output: 4.84,
          updatedAt: '2026-12-22',
        },
        capabilities: {
          inputs: ['image'],
          forcedToolUse: false,
          maxOutputTokens: 128000,
        },
        contextWindow: 1000000,
        releaseDate: '2026-12-04',
      },
      {
        id: 'bedrock/zai.glm-5',
        openModel: 'glm-5',
        pricing: {
          input: 1,
          output: 3.2,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          inputs: ['document'],
          nativeStructuredOutputs: true,
          maxOutputTokens: 128000,
        },
        contextWindow: 200000,
        releaseDate: '2026-02-11',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/moonshotai.kimi-k2.5',
        pricing: {
          input: 0.6,
          output: 3,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          nativeStructuredOutputs: true,
          maxOutputTokens: 16000,
        },
        contextWindow: 256000,
        releaseDate: '2026-01-27',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/deepseek.v3.2',
        pricing: {
          input: 0.62,
          output: 1.85,
          updatedAt: '2026-09-14',
        },
        capabilities: {
          inputs: ['document'],
          nativeStructuredOutputs: true,
          maxOutputTokens: 8000,
        },
        contextWindow: 164000,
        releaseDate: '2025-12-01',
      },
      {
        id: 'bedrock/amazon.nova-2-lite-v1:0',
        pricing: {
          input: 0.33,
          cachedInput: 0.0825,
          output: 2.75,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['image', 'document', 'video'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 64000,
        },
        contextWindow: 1000000,
        releaseDate: '2025-12-02',
      },
      {
        id: 'bedrock/amazon.nova-premier-v1:0',
        pricing: {
          input: 2.5,
          cachedInput: 0.625,
          output: 12.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['image', 'document', 'video'],
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 1000000,
        releaseDate: '2025-04-30',
        sunset: { status: 'deprecated', replacedBy: 'bedrock/amazon.nova-2-lite-v1:0' },
      },
      {
        id: 'bedrock/amazon.nova-pro-v1:0',
        pricing: {
          input: 0.8,
          cachedInput: 0.2,
          output: 3.2,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['image', 'document', 'video'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 5120,
        },
        contextWindow: 300000,
        releaseDate: '2024-12-03',
      },
      {
        id: 'bedrock/amazon.nova-lite-v1:0',
        pricing: {
          input: 0.06,
          cachedInput: 0.015,
          output: 0.24,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['image', 'document', 'video'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 5120,
        },
        contextWindow: 300000,
        releaseDate: '2024-12-03',
      },
      {
        id: 'bedrock/amazon.nova-micro-v1:0',
        pricing: {
          input: 0.035,
          cachedInput: 0.00875,
          output: 0.14,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: [],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 5120,
        },
        contextWindow: 128000,
        releaseDate: '2024-12-03',
        speedOptimized: true,
      },
      {
        id: 'bedrock/meta.llama4-maverick-17b-instruct-v1:0',
        pricing: {
          input: 0.24,
          output: 0.97,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 8192,
        },
        contextWindow: 1000000,
        releaseDate: '2025-04-05',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/meta.llama4-scout-17b-instruct-v1:0',
        pricing: {
          input: 0.17,
          output: 0.66,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 8192,
        },
        contextWindow: 10000000,
        releaseDate: '2025-04-05',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/meta.llama3-3-70b-instruct-v1:0',
        pricing: {
          input: 0.72,
          output: 0.72,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['document'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 4096,
        },
        contextWindow: 128000,
        releaseDate: '2024-12-06',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/meta.llama3-2-90b-instruct-v1:0',
        pricing: {
          input: 0.72,
          output: 0.72,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        releaseDate: '2024-09-25',
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/mistral.mistral-large-3-675b-instruct',
        },
      },
      {
        id: 'bedrock/meta.llama3-2-11b-instruct-v1:0',
        pricing: {
          input: 0.16,
          output: 0.16,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        releaseDate: '2024-09-25',
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/amazon.nova-lite-v1:0',
        },
      },
      {
        id: 'bedrock/meta.llama3-2-3b-instruct-v1:0',
        pricing: {
          input: 0.15,
          output: 0.15,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        releaseDate: '2024-09-25',
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/amazon.nova-lite-v1:0',
        },
      },
      {
        id: 'bedrock/meta.llama3-2-1b-instruct-v1:0',
        pricing: {
          input: 0.1,
          output: 0.1,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        releaseDate: '2024-09-25',
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/amazon.nova-lite-v1:0',
        },
      },
      {
        id: 'bedrock/meta.llama3-1-405b-instruct-v1:0',
        pricing: {
          input: 2.4,
          output: 2.4,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/mistral.mistral-large-3-675b-instruct',
        },
      },
      {
        id: 'bedrock/meta.llama3-1-70b-instruct-v1:0',
        pricing: {
          input: 0.72,
          output: 0.72,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['document'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 4096,
        },
        contextWindow: 128000,
        releaseDate: '2024-07-23',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/meta.llama3-1-8b-instruct-v1:0',
        pricing: {
          input: 0.22,
          output: 0.22,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['document'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 4096,
        },
        contextWindow: 128000,
        releaseDate: '2024-07-23',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/mistral.mistral-large-3-675b-instruct',
        pricing: {
          input: 0.5,
          output: 1.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 32768,
        },
        contextWindow: 256000,
        releaseDate: '2025-12-02',
      },
      {
        id: 'bedrock/mistral.mistral-large-2407-v1:0',
        pricing: {
          input: 2.0,
          output: 6.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/mistral.pixtral-large-2502-v1:0',
        pricing: {
          input: 2.0,
          output: 6.0,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 16384,
        },
        contextWindow: 128000,
      },
      {
        id: 'bedrock/mistral.magistral-small-2509',
        pricing: {
          input: 0.5,
          output: 1.5,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 40000,
        },
        contextWindow: 128000,
      },
      {
        id: 'bedrock/mistral.ministral-3-14b-instruct',
        pricing: {
          input: 0.2,
          output: 0.2,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 8192,
        },
        contextWindow: 128000,
        releaseDate: '2025-12-02',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/mistral.ministral-3-8b-instruct',
        pricing: {
          input: 0.15,
          output: 0.15,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 8192,
        },
        contextWindow: 128000,
        releaseDate: '2025-12-02',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/mistral.ministral-3-3b-instruct',
        pricing: {
          input: 0.1,
          output: 0.1,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 8192,
        },
        contextWindow: 128000,
        releaseDate: '2025-12-02',
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/mistral.mixtral-8x7b-instruct-v0:1',
        pricing: {
          input: 0.45,
          output: 0.7,
          updatedAt: '2026-06-11',
        },
        capabilities: {
          inputs: ['document'],
          temperature: { min: 0, max: 1 },
          maxOutputTokens: 4096,
        },
        contextWindow: 32000,
        sunset: { status: 'legacy' },
      },
      {
        id: 'bedrock/amazon.titan-text-premier-v1:0',
        pricing: {
          input: 0.5,
          output: 1.5,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 32000,
        sunset: { status: 'deprecated', replacedBy: 'bedrock/amazon.nova-pro-v1:0' },
      },
      {
        id: 'bedrock/cohere.command-r-plus-v1:0',
        pricing: {
          input: 3.0,
          output: 15.0,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/mistral.mistral-large-3-675b-instruct',
        },
      },
      {
        id: 'bedrock/cohere.command-r-v1:0',
        pricing: {
          input: 0.5,
          output: 1.5,
          updatedAt: '2026-04-01',
        },
        capabilities: {
          temperature: { min: 0, max: 1 },
        },
        contextWindow: 128000,
        sunset: {
          status: 'deprecated',
          replacedBy: 'bedrock/mistral.mistral-large-3-675b-instruct',
        },
      },
    ],
  },
}

export const PROVIDER_DEFINITIONS = resolveProviderDeclarations(PROVIDER_DECLARATIONS)

export function getProviderModels(providerId: string): string[] {
  return PROVIDER_DEFINITIONS[providerId]?.models.map((m) => m.id) || []
}

interface ModelCatalogEntry {
  providerId: string
  declIndex: number
  releaseTime: number
}

/**
 * Lowercased model ID → catalog position metadata, built once from the static
 * provider catalog, including built-in models of dynamic providers. Models added
 * by runtime discovery are excluded.
 */
const MODEL_CATALOG_INDEX: Map<string, ModelCatalogEntry> = new Map(
  Object.entries(PROVIDER_DEFINITIONS).flatMap(([providerId, provider]) =>
    provider.models.map((model, declIndex): [string, ModelCatalogEntry] => {
      const parsed = model.releaseDate ? Date.parse(model.releaseDate) : Number.NaN
      return [
        model.id.toLowerCase(),
        {
          providerId,
          declIndex,
          releaseTime: Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed,
        },
      ]
    })
  )
)

/** Returns built-in public models, excluding names added by runtime discovery. */
export function getStaticProviderModels(providerId: string): ModelDefinition[] {
  return (PROVIDER_DEFINITIONS[providerId]?.models ?? []).filter(
    (model) => MODEL_CATALOG_INDEX.get(model.id.toLowerCase())?.providerId === providerId
  )
}

/**
 * Reorders model IDs so that, within each provider, newer models (by release date)
 * come first — while preserving the caller's existing provider grouping order. The
 * relative order of providers is taken from the order they first appear in `modelIds`,
 * so the cross-provider layout the user already sees is never reshuffled.
 *
 * Models without a known release date keep their declaration order and sort after
 * dated models within the same provider. IDs not found in the catalog (e.g.
 * dynamically-discovered provider models) are left in their original order at the end.
 */
export function orderModelIdsByReleaseDate(modelIds: string[]): string[] {
  const groups = new Map<string, string[]>()
  const unknown: string[] = []

  for (const id of modelIds) {
    const meta = MODEL_CATALOG_INDEX.get(id.toLowerCase())
    if (!meta) {
      unknown.push(id)
      continue
    }
    const bucket = groups.get(meta.providerId)
    if (bucket) bucket.push(id)
    else groups.set(meta.providerId, [id])
  }

  const ordered: string[] = []
  for (const bucket of groups.values()) {
    bucket.sort((a, b) => {
      const ma = MODEL_CATALOG_INDEX.get(a.toLowerCase())!
      const mb = MODEL_CATALOG_INDEX.get(b.toLowerCase())!
      if (ma.releaseTime !== mb.releaseTime) return mb.releaseTime - ma.releaseTime
      return ma.declIndex - mb.declIndex
    })
    ordered.push(...bucket)
  }
  ordered.push(...unknown)
  return ordered
}

export const DYNAMIC_MODEL_PROVIDERS = [
  'ollama',
  'ollama-cloud',
  'vllm',
  'litellm',
  'openrouter',
  'fireworks',
  'together',
  'baseten',
  'vercel-ai-gateway',
] as const

/** Providers whose adapter accepts namespaced IDs, rather than only a native model-family name. */
const NAMESPACED_MODEL_PROVIDERS = new Set(
  Object.entries(PROVIDER_DEFINITIONS)
    .filter(
      ([providerId, provider]) =>
        provider.isReseller ||
        (DYNAMIC_MODEL_PROVIDERS as readonly string[]).includes(providerId) ||
        provider.models.some((model) => model.id.startsWith(`${providerId}/`))
    )
    .map(([providerId]) => providerId)
)

function getAllStaticModelIds(): string[] {
  const ids: string[] = []
  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if ((DYNAMIC_MODEL_PROVIDERS as readonly string[]).includes(providerId)) continue
    for (const model of provider.models) ids.push(model.id)
  }
  return ids
}

const STATIC_MODEL_ID_SET = new Set(getAllStaticModelIds().map((id) => id.toLowerCase()))

export function isKnownModelId(modelId: string): boolean {
  if (!modelId || typeof modelId !== 'string') return false
  const trimmed = modelId.trim()
  if (!trimmed) return false

  if (STATIC_MODEL_ID_SET.has(trimmed.toLowerCase())) return true

  const lowered = trimmed.toLowerCase()
  for (const provider of DYNAMIC_MODEL_PROVIDERS) {
    if (lowered.startsWith(`${provider}/`) && lowered.slice(provider.length + 1).trim()) return true
  }

  return false
}

const VERCEL_AI_GATEWAY_MODEL_PREFIX = 'vercel-ai-gateway/'

/** The gateway's own model id (`google/gemini-3.6-flash`) for a Sim id, prefix matched in any case. */
export function toGatewayModelId(modelId: string): string {
  return modelId.toLowerCase().startsWith(VERCEL_AI_GATEWAY_MODEL_PREFIX)
    ? modelId.slice(VERCEL_AI_GATEWAY_MODEL_PREFIX.length)
    : modelId
}

/**
 * The Sim provider that serves each gateway vendor's models on its own first-party API. Only
 * these are matched: hosts that resell other vendors' models (Bedrock, Vertex, Groq, Kie, …) are
 * not upstreams, and the gateway names some vendors differently from Sim (`spacexai`, `moonshotai`).
 */
const GATEWAY_VENDOR_PROVIDERS: Readonly<Record<string, ProviderId>> = {
  alibaba: 'alibaba',
  anthropic: 'anthropic',
  deepseek: 'deepseek',
  google: 'google',
  meta: 'meta',
  minimax: 'minimax',
  mistral: 'mistral',
  moonshotai: 'kimi',
  nvidia: 'nvidia',
  openai: 'openai',
  sakana: 'sakana',
  spacexai: 'xai',
  thinkingmachines: 'thinkingmachines',
  zai: 'zai',
}

/** Speed tiers the gateway lists as their own ids (`claude-opus-5.5-fast`); same model, same levels. */
const GATEWAY_SPEED_SUFFIX = /-(fast|highspeed)$/

let gatewayCatalogIndex: Map<string, Map<string, string>> | null = null

/** Per Sim provider, its catalogue ids keyed by lowercase id; built once, the static catalogue never changes. */
function getGatewayCatalogIndex(): Map<string, Map<string, string>> {
  if (gatewayCatalogIndex) return gatewayCatalogIndex
  gatewayCatalogIndex = new Map()
  for (const provider of new Set(Object.values(GATEWAY_VENDOR_PROVIDERS))) {
    const ids = new Map<string, string>()
    for (const model of PROVIDER_DEFINITIONS[provider].models)
      ids.set(model.id.toLowerCase(), model.id)
    gatewayCatalogIndex.set(provider, ids)
  }
  return gatewayCatalogIndex
}

/**
 * The catalogue model behind a Vercel AI Gateway id. A gateway id names its upstream
 * (`vercel-ai-gateway/google/gemini-3.6-flash`), and the gateway forwards one shared reasoning
 * setting to every upstream, so the model takes the tuning levels Sim declares for the same
 * model on the vendor's own provider ({@link GATEWAY_VENDOR_PROVIDERS}). Candidates, in order:
 * the name as written, with dots as dashes (the gateway writes `claude-sonnet-4.5` where the
 * catalogue has `claude-sonnet-4-5`), each also under the provider's prefix for catalogues that
 * key ids as `minimax/<name>`, and all of that again without a `-fast` / `-highspeed` speed tier.
 * Null for any other id, and for an upstream model the catalogue does not hold.
 */
export function getGatewayCatalogModelId(modelId: string): string | null {
  const lowered = modelId.trim().toLowerCase()
  if (!lowered.startsWith(VERCEL_AI_GATEWAY_MODEL_PREFIX)) return null
  const [vendor, ...rest] = lowered.slice(VERCEL_AI_GATEWAY_MODEL_PREFIX.length).split('/')
  const name = rest.join('/')
  if (!vendor || !name || !Object.hasOwn(GATEWAY_VENDOR_PROVIDERS, vendor)) return null
  const provider = GATEWAY_VENDOR_PROVIDERS[vendor]
  const catalogIds = getGatewayCatalogIndex().get(provider)
  if (!catalogIds) return null
  const names = [name, name.replace(GATEWAY_SPEED_SUFFIX, '')]
  for (const base of names) {
    for (const candidate of [base, base.replace(/\./g, '-')]) {
      const match = catalogIds.get(candidate) ?? catalogIds.get(`${provider}/${candidate}`)
      if (match) return match
    }
  }
  return null
}

/** The model whose catalogue entry decides which tuning levels `modelId` accepts. */
export function resolveTuningModelId(modelId: string): string {
  return getGatewayCatalogModelId(modelId) ?? modelId
}

const MODEL_SUNSET_STATUS = new Map<string, 'legacy' | 'deprecated'>()
const MODEL_SUCCESSOR = new Map<string, string>()
for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
  for (const model of provider.models) {
    if (!model.sunset) continue
    MODEL_SUNSET_STATUS.set(model.id.toLowerCase(), model.sunset.status)
    if (model.sunset.status === 'deprecated' && model.sunset.replacedBy) {
      MODEL_SUCCESSOR.set(model.id.toLowerCase(), model.sunset.replacedBy)
    }
  }
}

/**
 * The model a retired (`deprecated`) model runs on instead, or `undefined` when
 * `modelId` is not retired or names no successor. Legacy models are still
 * callable, so they never resolve.
 */
export function getModelSuccessor(modelId: string | undefined | null): string | undefined {
  return modelId ? MODEL_SUCCESSOR.get(modelId.toLowerCase()) : undefined
}

/**
 * The sunset tier of a static-catalog model — `legacy` (superseded, callable) or
 * `deprecated` (retired, API fails) — or `undefined` when not sunset. Mirrors
 * reading `BlockConfig.sunset.status`. Runtime-discovered and unknown ids return
 * `undefined` (no static catalog entry).
 */
export function getModelSunsetStatus(
  modelId: string | undefined | null
): 'legacy' | 'deprecated' | undefined {
  return modelId ? MODEL_SUNSET_STATUS.get(modelId.toLowerCase()) : undefined
}

/** Whether a stored model id is sunset (either tier). */
export function isModelDeprecated(modelId: string | undefined | null): boolean {
  return getModelSunsetStatus(modelId) !== undefined
}

function getRecommendedModels(): string[] {
  const models: string[] = []
  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if ((DYNAMIC_MODEL_PROVIDERS as readonly string[]).includes(providerId)) continue
    for (const model of provider.models) {
      if (model.recommended) models.push(model.id)
    }
  }
  return models
}

export function suggestModelIdsForUnknownModel(_modelId: string, limit = 5): string[] {
  const recommended = getRecommendedModels()
  if (recommended.length > 0) return recommended.slice(0, limit)

  return [
    PROVIDER_DEFINITIONS.anthropic.defaultModel,
    PROVIDER_DEFINITIONS.openai.defaultModel,
    PROVIDER_DEFINITIONS.google.defaultModel,
  ]
    .filter(Boolean)
    .slice(0, limit)
}

/**
 * Pseudo-model id for the agent block's automatic model. Not a real catalog
 * entry: at execution time the resolver (lib/model-router) classifies the task
 * via mothership and swaps in a concrete model from the hosted Fireworks pool
 * before any provider/pricing lookup runs. Hosted Sim only.
 */
export const SIM_AUTO_MODEL_ID = 'sim-auto'

/** True when the configured model is the sim-auto pseudo-model. */
export function isAutoModel(model: string): boolean {
  return model.trim().toLowerCase() === SIM_AUTO_MODEL_ID
}

export function getBaseModelProviders(): Record<string, ProviderId> {
  return Object.entries(PROVIDER_DEFINITIONS)
    .filter(
      ([providerId]) =>
        ![
          'ollama',
          'ollama-cloud',
          'vllm',
          'litellm',
          'openrouter',
          'fireworks',
          'together',
          'baseten',
          'vercel-ai-gateway',
        ].includes(providerId)
    )
    .reduce(
      (map, [providerId, provider]) => {
        provider.models.forEach((model) => {
          map[model.id.toLowerCase()] = providerId as ProviderId
        })
        return map
      },
      {} as Record<string, ProviderId>
    )
}

/** An Ollama model name, `[host/][namespace/]name[:tag]`: `llama3.1:8b`, `hf.co/org/model:Q4_K_M`. */
export const OLLAMA_MODEL_NAME = /^[\w.-]+(\/[\w.-]+)*(:[\w.-]+)?$/

/**
 * The provider that declares `model`, or `null` when none does. Resolves catalog entries and
 * provider patterns without guessing a fallback provider.
 *
 * The non-guessing half of `getProviderFromModel` in `@/providers/utils`. A caller that *gates*
 * on the answer needs "unknown" to stay distinct from "ollama": this registry holds chat models
 * only, so every embedding, speech, image and video model id would otherwise read as an Ollama
 * model and be judged against an allowlist that was never about it.
 */
export function findProviderFromModel(model: string): ProviderId | null {
  const normalizedModel = model.toLowerCase()

  /** Explicit provider namespaces take precedence over names discovered on a local server. */
  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if (
      NAMESPACED_MODEL_PROVIDERS.has(providerId) &&
      provider.modelPatterns?.some((pattern) => pattern.test(normalizedModel))
    ) {
      return providerId as ProviderId
    }
  }

  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if (
      provider.models.some((providerModel) => providerModel.id.toLowerCase() === normalizedModel)
    ) {
      return providerId as ProviderId
    }
  }

  /**
   * Provider patterns are cloud model-name prefixes, and no cloud model id carries an Ollama
   * `:tag`. Ollama lists every installed model with its tag (`gpt-oss:20b`, `mistral:latest`),
   * so a tagged name a pattern would claim is a local model that only shares a prefix with a
   * cloud family. The server never holds the installed list, so the name itself has to say so.
   */
  if (normalizedModel.includes(':') && OLLAMA_MODEL_NAME.test(normalizedModel)) return null

  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if (provider.modelPatterns?.some((pattern) => pattern.test(normalizedModel))) {
      return providerId as ProviderId
    }
  }

  return null
}

export function getProviderFromModel(model: string): ProviderId {
  return findProviderFromModel(model) ?? 'ollama'
}

/** Recognized provider namespaces accept deployment and model IDs outside the static catalog. */
export function isCustomModelId(modelId: string): boolean {
  const separator = modelId.indexOf('/')
  if (separator < 1 || modelId.slice(separator + 1).trim().length === 0) return false

  const providerId = findProviderFromModel(modelId)
  return providerId !== null && NAMESPACED_MODEL_PROVIDERS.has(providerId)
}

export function getProviderIcon(model: string): React.ComponentType<{ className?: string }> | null {
  const providerId = getProviderFromModel(model)
  return PROVIDER_DEFINITIONS[providerId]?.icon || null
}

export function getProviderDefaultModel(providerId: string): string {
  return PROVIDER_DEFINITIONS[providerId]?.defaultModel || ''
}

export function getModelPricing(modelId: string): ModelPricing | null {
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    const model = provider.models.find((m) => m.id.toLowerCase() === modelId.toLowerCase())
    if (model) {
      return resolveScheduledPricing(model.pricing)
    }
  }
  return null
}

/** The rates in force now: the scheduled ones once their `effectiveFrom` has passed. */
function resolveScheduledPricing(pricing: ModelPricing): ModelPricing {
  const { scheduled, ...listed } = pricing
  if (!scheduled || Date.now() < Date.parse(scheduled.effectiveFrom)) return listed
  const { effectiveFrom, ...rates } = scheduled
  return { ...rates, updatedAt: pricing.updatedAt }
}

export function getModelCapabilities(modelId: string): ModelCapabilities | null {
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    const model = provider.models.find((m) => m.id.toLowerCase() === modelId.toLowerCase())
    if (model) {
      const capabilities: ModelCapabilities = { ...provider.capabilities, ...model.capabilities }
      return capabilities
    }
  }

  const providerId = findProviderFromModel(modelId)
  return providerId ? PROVIDER_DEFINITIONS[providerId]?.capabilities || null : null
}

/**
 * The kinds of attached file `modelId` reads, from its `inputs` or its provider's; empty for none.
 * A name no provider claims runs on Ollama ({@link getProviderFromModel}), so it reads what Ollama's
 * models read.
 */
export function getModelInputs(modelId: string): readonly ModelInput[] {
  const capabilities =
    getModelCapabilities(modelId) ??
    PROVIDER_DEFINITIONS[getProviderFromModel(modelId)]?.capabilities
  return capabilities?.inputs ?? []
}

export function getProvidersWithToolUsageControl(): string[] {
  const providers: string[] = []
  for (const [providerId, provider] of Object.entries(PROVIDER_DEFINITIONS)) {
    if (provider.capabilities?.toolUsageControl) {
      providers.push(providerId)
    }
  }
  return providers
}

const BYOK_ONLY_MODELS: ReadonlySet<string> = new Set(
  Object.values(PROVIDER_DEFINITIONS).flatMap((provider) =>
    provider.models.filter((model) => model.byokOnly).map((model) => model.id.toLowerCase())
  )
)

/** Whether `modelId` never runs on Sim's key ({@link ModelDefinition.byokOnly}). */
export function isBYOKOnlyModel(modelId: string): boolean {
  return BYOK_ONLY_MODELS.has(modelId.toLowerCase())
}

export function getHostedModels(): string[] {
  return [
    ...getProviderModels('typesafe'),
    ...getProviderModels('openai'),
    ...getProviderModels('anthropic'),
    ...getProviderModels('google'),
    ...getProviderModels('zai'),
    ...getProviderModels('xai'),
    ...getProviderModels('kimi'),
    // The STATIC Fireworks catalog only (the hosted catalog, platform key) —
    // deliberately not the live provider list, which `updateFireworksModels`
    // merges a workspace's own dynamic ids into. Those must never enter the
    // hosted set: it gates both billing and the platform-key handout.
    ...STATIC_FIREWORKS_MODELS.map((model) => model.id),
  ].filter((modelId) => !isBYOKOnlyModel(modelId))
}

export function getComputerUseModels(): string[] {
  const models: string[] = []
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.computerUse) {
        models.push(model.id)
      }
    }
  }
  return models
}

export function supportsTemperature(modelId: string): boolean {
  const capabilities = getModelCapabilities(modelId)
  return !!capabilities?.temperature
}

export function getMaxTemperature(modelId: string): number | undefined {
  const capabilities = getModelCapabilities(modelId)
  return capabilities?.temperature?.max
}

export function supportsToolUsageControl(providerId: string): boolean {
  return getProvidersWithToolUsageControl().includes(providerId)
}

/** Whether the model accepts forced tool choice. */
export function supportsForcedToolUse(modelId: string): boolean {
  const capabilities = getModelCapabilities(modelId)
  return capabilities?.forcedToolUse ?? capabilities?.toolUsageControl ?? false
}

/** Discovered model ids as unpriced, capability-less catalog entries. */
function toUnpricedModels(models: string[]): ModelDefinition[] {
  const updatedAt = new Date().toISOString().split('T')[0]
  return models.map((id) => ({ id, pricing: { input: 0, output: 0, updatedAt }, capabilities: {} }))
}

export function updateOllamaModels(models: string[]): void {
  PROVIDER_DEFINITIONS.ollama.models = toUnpricedModels(models)
}

export function updateVLLMModels(models: string[]): void {
  PROVIDER_DEFINITIONS.vllm.models = toUnpricedModels(models)
}

export function updateLiteLLMModels(models: string[]): void {
  PROVIDER_DEFINITIONS.litellm.models = toUnpricedModels(models)
}

/** The static priced entries followed by the discovered ids they do not already cover. */
function mergeDiscoveredModels(
  staticModels: ModelDefinition[],
  discovered: string[]
): ModelDefinition[] {
  const staticIds = new Set(staticModels.map((model) => model.id.toLowerCase()))
  return [
    ...staticModels,
    ...toUnpricedModels(discovered.filter((modelId) => !staticIds.has(modelId.toLowerCase()))),
  ]
}

/**
 * The static Fireworks catalog (the hosted catalog the sim-auto pool draws
 * from), captured at module load before any dynamic sync runs. Hosted billing,
 * pricing, and the agent block's API-key condition all key on these ids, so a
 * workspace's own Fireworks models are merged on top of them rather than
 * replacing them.
 */
const STATIC_FIREWORKS_MODELS = PROVIDER_DEFINITIONS.fireworks.models

/** Static priced Together and Baseten entries (BYOK-only), kept across dynamic syncs. */
const STATIC_TOGETHER_MODELS = PROVIDER_DEFINITIONS.together.models
const STATIC_BASETEN_MODELS = PROVIDER_DEFINITIONS.baseten.models

export function updateFireworksModels(models: string[]): void {
  PROVIDER_DEFINITIONS.fireworks.models = mergeDiscoveredModels(STATIC_FIREWORKS_MODELS, models)
}

export function updateTogetherModels(models: string[]): void {
  PROVIDER_DEFINITIONS.together.models = mergeDiscoveredModels(STATIC_TOGETHER_MODELS, models)
}

export function updateBasetenModels(models: string[]): void {
  PROVIDER_DEFINITIONS.baseten.models = mergeDiscoveredModels(STATIC_BASETEN_MODELS, models)
}

export function updateOllamaCloudModels(models: string[]): void {
  PROVIDER_DEFINITIONS['ollama-cloud'].models = toUnpricedModels(models)
}

export function updateVercelAIGatewayModels(models: string[]): void {
  PROVIDER_DEFINITIONS['vercel-ai-gateway'].models = toUnpricedModels(models)
}

export function updateOpenRouterModels(models: string[]): void {
  PROVIDER_DEFINITIONS.openrouter.models = toUnpricedModels(models)
}

export const EMBEDDING_MODEL_PRICING: Record<string, ModelPricing> = {
  'text-embedding-3-small': {
    input: 0.02, // $0.02 per 1M tokens
    output: 0.0,
    updatedAt: '2026-04-01',
  },
  'text-embedding-3-large': {
    input: 0.13, // $0.13 per 1M tokens
    output: 0.0,
    updatedAt: '2026-04-01',
  },
  'text-embedding-ada-002': {
    input: 0.1, // $0.1 per 1M tokens
    output: 0.0,
    updatedAt: '2026-04-01',
  },
  'amazon.titan-embed-text-v2:0': {
    input: 0.02, // $0.02 per 1M tokens, the commercial-Region list price
    output: 0.0,
    updatedAt: '2026-12-11',
  },
  'gemini-embedding-001': {
    input: 0.15, // $0.15 per 1M tokens
    output: 0.0,
    updatedAt: '2026-04-29',
  },
  'embed-v4.0': {
    input: 0.12, // $0.12 per 1M tokens
    output: 0.0,
    updatedAt: '2026-08-05',
  },
  'mistral-embed': {
    input: 0.1, // $0.1 per 1M tokens
    output: 0.0,
    updatedAt: '2026-08-05',
  },
  'codestral-embed': {
    input: 0.15, // $0.15 per 1M tokens
    output: 0.0,
    updatedAt: '2026-08-05',
  },
  'pplx-embed-v2-context-0.6b': {
    input: 0.02, // $0.02 per 1M text tokens
    output: 0.0,
    updatedAt: '2026-12-21',
  },
  'pplx-embed-v2-context-9b': {
    input: 0.12, // $0.12 per 1M text tokens
    output: 0.0,
    updatedAt: '2026-12-21',
  },
  'pplx-embed-v1-0.6b': {
    input: 0.004, // $0.004 per 1M tokens
    output: 0.0,
    updatedAt: '2026-11-09',
  },
  'pplx-embed-v1-4b': {
    input: 0.03, // $0.03 per 1M tokens
    output: 0.0,
    updatedAt: '2026-11-09',
  },
}

export function getEmbeddingModelPricing(modelId: string): ModelPricing | null {
  return EMBEDDING_MODEL_PRICING[modelId] || null
}

/**
 * Cohere rerank pricing in USD per single search unit (one query × ≤100 docs).
 * Sim caps every rerank request to ≤100 documents, so each call = 1 unit.
 */
export const RERANK_MODEL_PRICING: Record<string, { perSearchUnit: number; updatedAt: string }> = {
  'rerank-v4.0-pro': { perSearchUnit: 0.0025, updatedAt: '2026-04-29' },
  'rerank-v4.0-fast': { perSearchUnit: 0.002, updatedAt: '2026-04-29' },
  'rerank-v3.5': { perSearchUnit: 0.002, updatedAt: '2026-04-29' },
}

export function getRerankModelPricing(
  modelId: string
): { perSearchUnit: number; updatedAt: string } | null {
  return RERANK_MODEL_PRICING[modelId] || null
}

export function getModelsWithReasoningEffort(): string[] {
  const models: string[] = []
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.reasoningEffort) {
        models.push(model.id)
      }
    }
  }
  return models
}

/**
 * Get the reasoning effort values for a specific model
 * Returns the valid options for that model, or null if the model doesn't support reasoning effort
 */
export function getReasoningEffortValuesForModel(modelId: string): string[] | null {
  const tuningModelId = resolveTuningModelId(modelId).toLowerCase()
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    const model = provider.models.find((m) => m.id.toLowerCase() === tuningModelId)
    if (model?.capabilities.reasoningEffort) {
      return model.capabilities.reasoningEffort.values
    }
  }
  return null
}

export function getModelsWithVerbosity(): string[] {
  const models: string[] = []
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.verbosity) {
        models.push(model.id)
      }
    }
  }
  return models
}

/**
 * Get the verbosity values for a specific model
 * Returns the valid options for that model, or null if the model doesn't support verbosity
 */
export function getVerbosityValuesForModel(modelId: string): string[] | null {
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    const model = provider.models.find((m) => m.id.toLowerCase() === modelId.toLowerCase())
    if (model?.capabilities.verbosity) {
      return model.capabilities.verbosity.values
    }
  }
  return null
}

/**
 * Check if a model supports native structured outputs.
 * Handles model IDs with date suffixes (e.g., claude-sonnet-4-5-20250514).
 */
export function supportsNativeStructuredOutputs(modelId: string): boolean {
  const normalizedModelId = modelId.toLowerCase()

  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.nativeStructuredOutputs) {
        const baseModelId = model.id.toLowerCase()
        // Check exact match or date-suffixed version (e.g., claude-sonnet-4-5-20250514)
        if (normalizedModelId === baseModelId || normalizedModelId.startsWith(`${baseModelId}-`)) {
          return true
        }
      }
    }
  }
  return false
}

/**
 * Check if a model supports thinking/reasoning features.
 * Returns the thinking capability config if supported, null otherwise.
 */
export function getThinkingCapability(
  modelId: string
): NonNullable<ModelCapabilities['thinking']> | null {
  const normalizedModelId = resolveTuningModelId(modelId).toLowerCase()

  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.thinking) {
        const baseModelId = model.id.toLowerCase()
        if (normalizedModelId === baseModelId || normalizedModelId.startsWith(`${baseModelId}-`)) {
          return model.capabilities.thinking
        }
      }
    }
  }
  return null
}

/**
 * Get all models that accept caller-placed prompt-cache breakpoints.
 *
 * Reads merged provider+model capabilities because prompt caching is declared
 * once per provider (every Claude model supports it) with per-model overrides
 * only for the minimum prefix length.
 */
export function getModelsWithPromptCaching(): string[] {
  const models: string[] = []
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.promptCaching ?? provider.capabilities?.promptCaching) {
        models.push(model.id)
      }
    }
  }
  return models
}

/**
 * Get all models that support thinking capability
 */
export function getModelsWithThinking(): string[] {
  const models: string[] = []
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.thinking) {
        models.push(model.id)
      }
    }
  }
  return models
}

/**
 * Get the thinking levels for a specific model
 * Returns the valid levels for that model, or null if the model doesn't support thinking
 */
export function getThinkingLevelsForModel(modelId: string): string[] | null {
  const capability = getThinkingCapability(modelId)
  return capability?.levels ?? null
}

const ALL_MODEL_LEVEL_VALUES = new Set<string>()
for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
  for (const model of provider.models) {
    for (const value of model.capabilities.reasoningEffort?.values ?? []) {
      ALL_MODEL_LEVEL_VALUES.add(value)
    }
    for (const value of model.capabilities.verbosity?.values ?? []) {
      ALL_MODEL_LEVEL_VALUES.add(value)
    }
    for (const level of model.capabilities.thinking?.levels ?? []) {
      ALL_MODEL_LEVEL_VALUES.add(level)
    }
  }
}

/**
 * Whether a string is a tuning level some model in the catalogue declares, regardless of which.
 *
 * Callers that need to put a caller-supplied level into a log or an error gate on this first.
 * These fields accept variable and environment references, so an unrecognized value is not
 * necessarily a mistyped level — it can be whatever that reference resolved to, up to and
 * including secret content that must never be echoed.
 */
export function isKnownModelLevelValue(value: string): boolean {
  return ALL_MODEL_LEVEL_VALUES.has(value)
}

/**
 * Per-provider defaults for thinking stream visibility, used when a model does
 * not declare thinking or reasoning-effort stream visibility explicitly. Gemini and OpenAI
 * stream summaries only; Meta and Bedrock models without a declared visibility (Bedrock's
 * Claude entries declare theirs) do not expose reasoning text;
 * OpenAI-compatible vendors that expose reasoning stream the raw chain of
 * thought.
 */
const PROVIDER_THINKING_STREAM_DEFAULTS: Record<string, ThinkingStreamVisibility> = {
  google: 'summary',
  vertex: 'summary',
  openai: 'summary',
  'azure-openai': 'summary',
  // Kie proxies the Responses and Messages APIs, which return reasoning summaries only.
  kie: 'summary',
  bedrock: 'none',
  meta: 'none',
}

/**
 * What a reasoning-capable model's thinking looks like on the agent-events
 * stream (canvas terminal, opted-in deployed chat). Returns null for models
 * with no thinking or reasoning-effort capability. Explicit per-model
 * thinking or reasoning-effort stream visibility wins over the provider default; providers
 * without a default stream the raw chain of thought when the vendor emits it.
 */
export function getThinkingStreamVisibility(modelId: string): ThinkingStreamVisibility | null {
  const normalizedModelId = modelId.toLowerCase()

  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      const baseModelId = model.id.toLowerCase()
      if (normalizedModelId !== baseModelId && !normalizedModelId.startsWith(`${baseModelId}-`)) {
        continue
      }
      if (!model.capabilities.thinking && !model.capabilities.reasoningEffort) {
        return null
      }
      return (
        model.capabilities.thinking?.streamed ??
        model.capabilities.reasoningEffort?.streamed ??
        PROVIDER_THINKING_STREAM_DEFAULTS[provider.id] ??
        'full'
      )
    }
  }
  return null
}

/** Models that answer typed questions about a state in the Agent block, rather than chat. */
export function getEvaluationModels(): string[] {
  return Object.values(PROVIDER_DEFINITIONS).flatMap((provider) =>
    provider.models.filter((model) => model.capabilities.evaluation).map((model) => model.id)
  )
}

export function isEvaluationModel(modelId: string): boolean {
  return getModelCapabilities(modelId)?.evaluation === true
}

/** Decision models that read files beside their state: those whose `inputs` name a kind. */
export function getFileReadingEvaluationModels(): string[] {
  return getEvaluationModels().filter((modelId) => getModelInputs(modelId).length > 0)
}

/**
 * Get all models that explicitly disable memory support (memory: false).
 * Models without this capability default to supporting memory.
 */
export function getModelsWithoutMemory(): string[] {
  const models: string[] = []
  for (const provider of Object.values(PROVIDER_DEFINITIONS)) {
    for (const model of provider.models) {
      if (model.capabilities.memory === false) {
        models.push(model.id)
      }
    }
  }
  return models
}

/**
 * Get the max output tokens for a specific model.
 *
 * @param modelId - The model ID
 */
export function getMaxOutputTokensForModel(modelId: string): number {
  const normalizedModelId = modelId.toLowerCase()
  const STANDARD_MAX_OUTPUT_TOKENS = 4096
  const allModels = Object.values(PROVIDER_DEFINITIONS).flatMap((provider) => provider.models)

  const exactMatch = allModels.find((model) => model.id.toLowerCase() === normalizedModelId)
  if (exactMatch) {
    return exactMatch.capabilities.maxOutputTokens || STANDARD_MAX_OUTPUT_TOKENS
  }

  for (const model of allModels) {
    const baseModelId = model.id.toLowerCase()
    if (normalizedModelId.startsWith(`${baseModelId}-`)) {
      return model.capabilities.maxOutputTokens || STANDARD_MAX_OUTPUT_TOKENS
    }
  }

  return STANDARD_MAX_OUTPUT_TOKENS
}
