import { afterEach, describe, expect, it, vi } from 'vitest'
import { getModelPricing, resolveModelTokenPricing } from '@/providers/pricing'
import type { ModelPricing } from '@/providers/types'

describe('resolveModelTokenPricing', () => {
  const pricing: ModelPricing = {
    input: 1,
    output: 2,
    tiers: [
      { aboveInputTokens: 100, input: 3, output: 4 },
      { aboveInputTokens: 1000, input: 5, output: 6 },
    ],
    updatedAt: '2026-09-04',
  }

  it('uses base pricing through the first threshold', () => {
    expect(resolveModelTokenPricing(pricing, 100)).toMatchObject({ input: 1, output: 2 })
  })

  it('uses the highest matching threshold regardless of declaration order', () => {
    const reversed = { ...pricing, tiers: [...(pricing.tiers ?? [])].reverse() }

    expect(resolveModelTokenPricing(reversed, 101)).toMatchObject({ input: 3, output: 4 })
    expect(resolveModelTokenPricing(reversed, 1001)).toMatchObject({ input: 5, output: 6 })
  })
})

describe('getModelPricing', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['gemini-3.8-flash', 'vertex/gemini-3.8-flash'])(
    'bills %s at the introductory rate until Google raises it at midnight Pacific',
    (model) => {
      vi.useFakeTimers({ now: new Date('2027-01-01T07:59:59Z') })
      expect(getModelPricing(model)).toMatchObject({ input: 0.75, output: 3.75 })

      vi.setSystemTime(new Date('2027-01-01T08:00:00Z'))
      expect(getModelPricing(model)).toMatchObject({ input: 1.5, cachedInput: 0.15, output: 7.5 })
    }
  )

  it.each(['jev-1.16.0', 'jev-preview'])(
    'bills %s at the introductory rate until TypeSafe raises it at midnight UTC',
    (model) => {
      vi.useFakeTimers({ now: new Date('2026-12-31T23:59:59Z') })
      expect(getModelPricing(model)).toMatchObject({ input: 0.021, output: 0 })

      vi.setSystemTime(new Date('2027-01-01T00:00:00Z'))
      expect(getModelPricing(model)).toMatchObject({ input: 0.042, output: 0 })
    }
  )

  it('bills fugu at the listed rate until the announced change takes effect', () => {
    vi.useFakeTimers({ now: new Date('2027-01-05T00:59:59Z') })
    expect(getModelPricing('fugu')).toMatchObject({ cachedInput: 0.5, output: 30 })

    vi.setSystemTime(new Date('2027-01-05T01:00:00Z'))
    expect(getModelPricing('fugu')).toMatchObject({ cachedInput: 0.25, output: 25 })
  })
})
