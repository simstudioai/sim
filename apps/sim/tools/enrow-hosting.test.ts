import { describe, expect, it } from 'vitest'
import { enrowFindEmailTool } from '@/tools/enrow/find_email'
import { ENROW_CREDIT_USD } from '@/tools/enrow/hosting'
import { enrowVerifyEmailTool } from '@/tools/enrow/verify_email'
import type { ToolConfig } from '@/tools/types'

function cost(
  tool: ToolConfig<unknown, unknown>,
  params: unknown,
  output: Record<string, unknown>
) {
  const pricing = tool.hosting?.pricing
  if (!pricing || pricing.type !== 'custom') throw new Error('Expected custom pricing')
  const result = pricing.getCost(params, output)
  return typeof result === 'number' ? { cost: result } : result
}

describe('Enrow find_email pricing', () => {
  it('charges 1 credit when qualification is valid (case-insensitive)', () => {
    expect(cost(enrowFindEmailTool, {}, { qualification: 'valid' }).cost).toBeCloseTo(
      1 * ENROW_CREDIT_USD
    )
    expect(cost(enrowFindEmailTool, {}, { qualification: 'VALID' }).cost).toBeCloseTo(
      1 * ENROW_CREDIT_USD
    )
  })

  it('charges 0 credits when qualification is invalid', () => {
    expect(cost(enrowFindEmailTool, {}, { qualification: 'invalid' }).cost).toBe(0)
  })
})

describe('Enrow verify_email pricing', () => {
  it('charges 0.25 credits for a completed verification (valid or invalid)', () => {
    expect(cost(enrowVerifyEmailTool, {}, { qualification: 'valid' }).cost).toBeCloseTo(
      0.25 * ENROW_CREDIT_USD
    )
    expect(cost(enrowVerifyEmailTool, {}, { qualification: 'invalid' }).cost).toBeCloseTo(
      0.25 * ENROW_CREDIT_USD
    )
  })

  it('charges 0 credits when the job did not complete (no qualification)', () => {
    expect(cost(enrowVerifyEmailTool, {}, { qualification: null }).cost).toBe(0)
    expect(cost(enrowVerifyEmailTool, {}, {}).cost).toBe(0)
  })
})
