import { describe, expect, it } from 'vitest'
import {
  addBedrockUsage,
  buildBedrockUsageCost,
  createBedrockUsageAccumulator,
} from '@/providers/bedrock/usage'

function costFor(model: string) {
  const usage = createBedrockUsageAccumulator(model)
  addBedrockUsage(usage, {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheReadInputTokens: 1_000_000,
  })
  return buildBedrockUsageCost(usage)
}

describe('buildBedrockUsageCost', () => {
  it('prices geographic inference profiles at the base model catalog rates', () => {
    // Catalog: input $2.2, cached input $0.11, output $11 per 1M tokens.
    const base = costFor('bedrock/anthropic.claude-sonnet-5-5')
    expect(base).toMatchObject({ input: 2.31, output: 11, total: 13.31 })

    for (const profile of [
      'bedrock/us.anthropic.claude-sonnet-5-5',
      'bedrock/us-gov.anthropic.claude-sonnet-5-5',
      'bedrock/global.anthropic.claude-sonnet-5-5',
    ]) {
      expect(costFor(profile)).toEqual(base)
    }
    expect(costFor('bedrock/in.anthropic.claude-sonnet-5-6')).toEqual(
      costFor('bedrock/anthropic.claude-sonnet-5-6')
    )
  })
})
