import type { ConverseCommandInput } from '@aws-sdk/client-bedrock-runtime'
import { buildThinkingConfig, fitThinkingBudget } from '@/providers/anthropic/thinking'
import { getBedrockBaseModelId } from '@/providers/bedrock/model-id'
import { getMaxOutputTokensForModel, getThinkingCapability } from '@/providers/models'

type AdditionalModelRequestFields = NonNullable<
  ConverseCommandInput['additionalModelRequestFields']
>

interface BedrockThinkingRequest {
  /** Claude's `thinking` (and `output_config.effort`) passed through Converse. */
  additionalModelRequestFields: AdditionalModelRequestFields
  /** Output cap to send, set only when a thinking budget needs room above it. */
  maxTokens?: number
  /** Thinking rejects forced tool choice unless the model's capability allows it. */
  restrictsForcedTools: boolean
  /** Whether the fields carry Claude's `output_config` (an effort level). */
  setsOutputConfig: boolean
}

/**
 * Builds the Converse thinking fields for a Claude model on Bedrock, with the same level →
 * config mapping as the Anthropic provider: adaptive thinking with `output_config.effort` on
 * models that support it, `budget_tokens` extended thinking on the rest, and the model's
 * declared `none` mode. Returns null when the catalog declares no thinking for the model
 * (non-Claude models, unknown models, and inference profile ARNs) or the level is not one of
 * its levels, so those requests are sent exactly as before.
 *
 * Sources: https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-adaptive-thinking.html
 * and https://docs.aws.amazon.com/bedrock/latest/userguide/claude-messages-extended-thinking.html
 */
export function buildBedrockThinkingRequest(
  canonicalModelId: string,
  thinkingLevel: string,
  agentEvents: boolean,
  requestedMaxTokens: number | undefined
): BedrockThinkingRequest | null {
  if (!getBedrockBaseModelId(canonicalModelId).startsWith('anthropic.')) return null
  const config = buildThinkingConfig(canonicalModelId, thinkingLevel, agentEvents)
  if (!config) return null

  const { thinking, outputConfig } = config
  const effort = outputConfig?.effort
  const restrictsForcedTools =
    thinking.type !== 'disabled' && !getThinkingCapability(canonicalModelId)?.forcedToolUse

  if (thinking.type === 'enabled') {
    const modelMaxTokens = getMaxOutputTokensForModel(canonicalModelId)
    // Like the Anthropic provider, an unset or unparseable cap starts from the model's maximum.
    const fitted = fitThinkingBudget(
      thinking.budget_tokens,
      requestedMaxTokens || modelMaxTokens,
      modelMaxTokens
    )
    return {
      additionalModelRequestFields: {
        thinking: { type: 'enabled', budget_tokens: fitted.budgetTokens },
      },
      maxTokens: fitted.maxTokens,
      restrictsForcedTools,
      setsOutputConfig: false,
    }
  }

  const display = thinking.type === 'adaptive' ? thinking.display : undefined
  return {
    additionalModelRequestFields: {
      thinking: { type: thinking.type, ...(display ? { display } : {}) },
      ...(effort ? { output_config: { effort } } : {}),
    },
    // Thinking counts toward the output cap, so adaptive thinking gets the model's maximum
    // when none is set, as the Anthropic provider always sends.
    ...(thinking.type === 'adaptive'
      ? { maxTokens: requestedMaxTokens || getMaxOutputTokensForModel(canonicalModelId) }
      : {}),
    restrictsForcedTools,
    setsOutputConfig: Boolean(effort),
  }
}
