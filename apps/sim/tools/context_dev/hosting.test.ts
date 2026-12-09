import { describe, expect, it } from 'vitest'
import { contextDevClassifyNaicsTool } from '@/tools/context_dev/classify_naics'
import { CONTEXT_DEV_CREDIT_USD } from '@/tools/context_dev/hosting'
import { contextDevScreenshotTool } from '@/tools/context_dev/screenshot'
import type { ToolConfig } from '@/tools/types'

function cost(tool: ToolConfig<any, any>, params: any, output: Record<string, unknown>) {
  const pricing = tool.hosting?.pricing
  if (!pricing || pricing.type !== 'custom') throw new Error('Expected custom pricing')
  const result = pricing.getCost(params, output)
  return typeof result === 'number' ? { cost: result } : result
}

describe('Context.dev hosted key pricing', () => {
  it('charges the reported credits at the per-credit rate for a 5-credit screenshot', () => {
    expect(cost(contextDevScreenshotTool, {}, { creditsConsumed: 5 }).cost).toBeCloseTo(
      5 * CONTEXT_DEV_CREDIT_USD
    )
  })

  it('charges zero when the response has no credit accounting', () => {
    expect(cost(contextDevClassifyNaicsTool, {}, { creditsConsumed: null }).cost).toBe(0)
    expect(cost(contextDevClassifyNaicsTool, {}, {}).cost).toBe(0)
  })
})
