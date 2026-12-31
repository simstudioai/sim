import type Anthropic from '@anthropic-ai/sdk'
import { getThinkingCapability } from '@/providers/models'

/**
 * Maps thinking level strings to budget_tokens values for Anthropic extended thinking.
 * These values are calibrated for typical use cases:
 * - low: Quick reasoning for simple tasks
 * - medium: Balanced reasoning for most tasks
 * - high: Deep reasoning for complex problems
 */
const THINKING_BUDGET_TOKENS: Record<string, number> = {
  low: 2048,
  medium: 8192,
  high: 32768,
}

/** Anthropic's documented floor for `budget_tokens` (Messages API reference: "Must be >=1024 and less than max_tokens"). */
const ANTHROPIC_MIN_BUDGET_TOKENS = 1024

/** Headroom reserved for text output above the thinking budget when computing max_tokens. */
const ANTHROPIC_THINKING_OUTPUT_HEADROOM = 4096

/**
 * Checks if a model supports adaptive thinking (thinking.type: "adaptive").
 * Fable 5, Fable 5.1, Fable 5.2, Opus 5.5, Opus 5.6, and Sonnet 5.6 support ONLY adaptive thinking (always on; type: "disabled" and "between_tools" are rejected).
 * Sonnet 5.5 is adaptive by default and rejects type: "disabled"; its lowest setting is "between_tools".
 * Sonnet 5 supports ONLY adaptive thinking (manual budget_tokens returns a 400 error).
 * Haiku 5.5 supports adaptive thinking and rejects manual budget_tokens.
 * Opus 5, Opus 4.8, and Opus 4.7 support ONLY adaptive thinking (no extended thinking / budget_tokens).
 * Opus 4.6 and Sonnet 4.6 support both extended and adaptive thinking — use adaptive.
 * Opus 4.5 supports effort but NOT adaptive thinking — it uses budget_tokens with type: "enabled".
 *
 * Matches by substring, so Bedrock IDs (`bedrock/anthropic.claude-opus-4-6-v1`) resolve the same
 * way as Anthropic IDs; AWS documents the same per-model thinking modes for Claude on Bedrock.
 */
function supportsAdaptiveThinking(modelId: string): boolean {
  const normalizedModel = modelId.toLowerCase()
  return (
    normalizedModel.includes('fable-5') ||
    normalizedModel.includes('sonnet-5') ||
    normalizedModel.includes('haiku-5-5') ||
    normalizedModel.includes('opus-5') ||
    normalizedModel.includes('opus-4-8') ||
    normalizedModel.includes('opus-4.8') ||
    normalizedModel.includes('opus-4-7') ||
    normalizedModel.includes('opus-4.7') ||
    normalizedModel.includes('opus-4-6') ||
    normalizedModel.includes('opus-4.6') ||
    normalizedModel.includes('sonnet-4-6') ||
    normalizedModel.includes('sonnet-4.6')
  )
}

/**
 * Builds the thinking configuration for a Claude model based on its catalog capability and level.
 *
 * - Fable 5.2, Fable 5.1, Fable 5, Sonnet 5.6, Sonnet 5.5, Sonnet 5, Opus 5.6, Opus 5.5, Opus 5, Opus 4.8, Opus 4.7: Uses adaptive thinking only (no extended thinking support)
 * - Opus 4.6, Sonnet 4.6: Uses adaptive thinking with effort parameter
 * - Other models: Uses budget_tokens-based extended thinking
 *
 * The `none` level returns null (send no thinking config) unless the model
 * declares `capabilities.thinking.noneMode`: Sonnet 5.5 uses `between_tools`,
 * while Haiku 5.5 requires `disabled` to turn off its default thinking.
 * Neither mode takes an effort or display field.
 *
 * The newest Claude generations default `thinking.display` to `omitted`
 * (empty thinking blocks, no thinking deltas). Their registry entries mark
 * `capabilities.thinking.streamed: 'summary'`, and for those models Sim opts
 * back in with `display: 'summarized'` — but only on agent-events runs, so
 * legacy runs keep the exact pre-agent-events request shape.
 *
 * Returns both the thinking config and optional output_config for adaptive thinking.
 */
export function buildThinkingConfig(
  modelId: string,
  thinkingLevel: string,
  agentEvents: boolean
): {
  thinking: Anthropic.Messages.ThinkingConfigParam
  outputConfig?: Anthropic.Messages.OutputConfig
} | null {
  const capability = getThinkingCapability(modelId)
  if (!capability) {
    return null
  }

  if (thinkingLevel === 'none') {
    if (capability.noneMode === 'disabled') return { thinking: { type: 'disabled' } }
    if (capability.noneMode !== 'between_tools') return null
    return {
      // double-cast-allowed: @anthropic-ai/sdk 0.115 predates the between_tools thinking type (typed from 0.129)
      thinking: { type: 'between_tools' } as unknown as Anthropic.Messages.ThinkingConfigParam,
    }
  }

  if (!capability.levels.includes(thinkingLevel)) {
    return null
  }

  // Models with effort support use adaptive thinking
  if (supportsAdaptiveThinking(modelId)) {
    const requestSummarizedDisplay = agentEvents && capability.streamed === 'summary'
    return {
      thinking: {
        type: 'adaptive',
        ...(requestSummarizedDisplay ? { display: 'summarized' as const } : {}),
      },
      // Levels are validated against the model's capability list above.
      ...(thinkingLevel !== 'enabled' && {
        outputConfig: { effort: thinkingLevel as Anthropic.Messages.OutputConfig['effort'] },
      }),
    }
  }

  // Other models use budget_tokens-based extended thinking
  const budgetTokens = THINKING_BUDGET_TOKENS[thinkingLevel]
  if (!budgetTokens) {
    return null
  }

  return {
    thinking: {
      type: 'enabled',
      budget_tokens: budgetTokens,
    },
  }
}

/**
 * Keeps `budget_tokens < max_tokens` by shrinking the budget itself when the model's
 * output cap is too tight (clamping max_tokens alone can leave budget_tokens >= max_tokens),
 * then raising max_tokens to leave text headroom above the budget, capped at the model max.
 */
export function fitThinkingBudget(
  budgetTokens: number,
  maxTokens: number,
  modelMaxTokens: number
): { budgetTokens: number; maxTokens: number } {
  let fittedBudget = budgetTokens
  if (fittedBudget + ANTHROPIC_THINKING_OUTPUT_HEADROOM > modelMaxTokens) {
    fittedBudget = Math.max(
      ANTHROPIC_MIN_BUDGET_TOKENS,
      modelMaxTokens - ANTHROPIC_THINKING_OUTPUT_HEADROOM
    )
  }

  const minMaxTokens = fittedBudget + ANTHROPIC_THINKING_OUTPUT_HEADROOM
  return {
    budgetTokens: fittedBudget,
    maxTokens: maxTokens < minMaxTokens ? Math.min(minMaxTokens, modelMaxTokens) : maxTokens,
  }
}
