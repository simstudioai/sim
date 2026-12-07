import { describe, expect, it } from 'vitest'
import {
  blockTokens,
  type EstimateBlock,
  estimateWorkflowCost,
  type PricingLookup,
  type WorkflowCostInput,
} from '@/lib/billing/cost-estimate/cost-estimate'
import type { ModelPricing } from '@/providers/types'

/** Fixed prices, so the tests don't move when Sim's model table changes. */
const PRICES: Record<string, ModelPricing> = {
  'light-model': { input: 0.1, output: 0.5, updatedAt: '2026-11-30' },
  'flash-lite': { input: 0.3, output: 2.5, updatedAt: '2026-11-30' },
  'frontier-model': { input: 4, output: 20, updatedAt: '2026-11-30' },
  'tiered-model': {
    input: 1,
    output: 2,
    tiers: [{ aboveInputTokens: 1000, input: 2, output: 4 }],
    updatedAt: '2026-11-30',
  },
}
const pricing: PricingLookup = (model) => PRICES[model] ?? null

const block = (overrides: Partial<EstimateBlock> = {}): EstimateBlock => ({
  id: 'b1',
  name: 'Agent',
  model: 'light-model',
  inputTokens: 720,
  outputTokens: 144,
  ...overrides,
})

const workflow = (overrides: Partial<WorkflowCostInput> = {}): WorkflowCostInput => ({
  blocks: [block()],
  monthlyRuns: 1000,
  keyMode: 'hosted',
  ...overrides,
})

describe('estimateWorkflowCost', () => {
  it('names the base fee as the driver of a small agent', () => {
    const result = estimateWorkflowCost(workflow(), pricing)

    expect(result.driver?.kind).toBe('base_fee')
    expect(result.driver?.share).toBeGreaterThan(0.9)
  })

  it('names the block as the driver on a frontier model with long answers', () => {
    const result = estimateWorkflowCost(
      workflow({
        blocks: [block({ model: 'frontier-model', inputTokens: 5200, outputTokens: 900 })],
      }),
      pricing
    )

    // (5,200 × $4 + 900 × $20) / 1M = $0.0388 of a $0.0438 run
    expect(result.driver).toMatchObject({ kind: 'block', blockId: 'b1' })
    expect(result.driver?.share).toBeCloseTo(0.0388 / 0.0438, 6)
  })

  it('prices a run from the token counts and the base fee', () => {
    const result = estimateWorkflowCost(workflow(), pricing)
    const modelUsd = (720 * 0.1 + 144 * 0.5) / 1_000_000

    expect(result.perRun.expected.totalUsd).toBeCloseTo(0.005 + modelUsd, 10)
    expect(result.monthly.expected).toBeCloseTo((0.005 + modelUsd) * 1000, 7)
  })

  it('gives back the real average when calibrated on 6 real runs', () => {
    // Token counts read from the logs of 6 real runs of an email triage agent.
    const realRuns = [
      { inputTokens: 91, outputTokens: 68 },
      { inputTokens: 155, outputTokens: 23 },
      { inputTokens: 155, outputTokens: 28 },
      { inputTokens: 123, outputTokens: 22 },
      { inputTokens: 388, outputTokens: 29 },
      { inputTokens: 198, outputTokens: 90 },
    ]
    const result = estimateWorkflowCost(
      workflow({
        blocks: [block({ model: 'flash-lite', inputTokens: 550, outputTokens: 120 })],
        keyMode: 'byok',
        calibration: realRuns,
      }),
      pricing
    )
    const priceOf = (input: number, output: number) => 0.005 + (input * 0.3 + output * 2.5) / 1e6

    expect(result.source).toBe('calibrated')
    expect(result.calibrationRuns).toBe(6)
    expect(result.perRun.expected.totalUsd).toBeCloseTo(priceOf(1110 / 6, 260 / 6), 7)
    expect(result.perRun.low.totalUsd).toBeCloseTo(priceOf(123, 22), 7)
    expect(result.perRun.high.totalUsd).toBeCloseTo(priceOf(198, 90), 7)
  })

  it('puts only the base fee on Sim and the model on the provider with own keys', () => {
    const result = estimateWorkflowCost(workflow({ keyMode: 'byok' }), pricing)

    expect(result.perRun.expected.simUsd).toBe(0.005)
    expect(result.perRun.expected.simCredits).toBeCloseTo(1, 10)
    expect(result.perRun.expected.providerUsd).toBeGreaterThan(0)
  })

  it('bills the model through Sim with hosted keys', () => {
    const result = estimateWorkflowCost(workflow(), pricing)

    expect(result.perRun.expected.providerUsd).toBe(0)
    expect(result.perRun.expected.simUsd).toBeGreaterThan(0.005)
  })

  it('keeps the range around the expected figure', () => {
    const { monthly } = estimateWorkflowCost(
      workflow({ blocks: [block({ toolTurns: 2, longAnswer: { tokens: 400, sharePct: 25 } })] }),
      pricing
    )

    expect(monthly.low).toBeLessThan(monthly.expected)
    expect(monthly.high).toBeGreaterThan(monthly.expected)
  })

  it('scales a block by its loop iterations and the share of runs that reach it', () => {
    const once = estimateWorkflowCost(workflow(), pricing).perRun.expected
    const looped = estimateWorkflowCost(
      workflow({ blocks: [block({ iterations: 4, sharePct: 50 })] }),
      pricing
    ).perRun.expected

    expect(looped.inputTokens).toBeCloseTo(once.inputTokens * 2, 6)
    expect(looped.lines[1].simUsd).toBeCloseTo(once.lines[1].simUsd * 2, 10)
  })

  it('applies input-size price tiers per call, as on a real request', () => {
    const small = estimateWorkflowCost(
      workflow({ blocks: [block({ model: 'tiered-model', inputTokens: 900, outputTokens: 0 })] }),
      pricing
    )
    const large = estimateWorkflowCost(
      workflow({ blocks: [block({ model: 'tiered-model', inputTokens: 1100, outputTokens: 0 })] }),
      pricing
    )

    expect(small.perRun.expected.lines[1].simUsd).toBeCloseTo((900 * 1) / 1e6, 10)
    expect(large.perRun.expected.lines[1].simUsd).toBeCloseTo((1100 * 2) / 1e6, 10)
  })

  it('counts an unpriced model as free and reports it', () => {
    const result = estimateWorkflowCost(
      workflow({ blocks: [block({ model: 'my-local-model' })] }),
      pricing
    )

    expect(result.perRun.expected.totalUsd).toBe(0.005)
    expect(result.unpricedModels).toEqual(['my-local-model'])
  })

  it('reports where the figure comes from', () => {
    expect(estimateWorkflowCost(workflow(), pricing).source).toBe('typical')
    expect(estimateWorkflowCost(workflow({ basis: 'measured' }), pricing).source).toBe('measured')
  })
})

describe('what-ifs', () => {
  it('doubles the monthly cost when volume doubles', () => {
    const volume = estimateWorkflowCost(workflow(), pricing).whatIf.find(
      (w) => w.kind === 'volume_doubles'
    )

    expect(volume?.delta).toBeCloseTo(1, 10)
  })

  it('offers the cheapest candidate model, and drops it when every block already uses it', () => {
    const candidateModels = ['frontier-model', 'light-model', 'flash-lite']
    const onFrontier = estimateWorkflowCost(
      workflow({ blocks: [block({ model: 'frontier-model' })], candidateModels }),
      pricing
    )
    const onLight = estimateWorkflowCost(workflow({ candidateModels }), pricing)

    expect(onFrontier.whatIf.find((w) => w.kind === 'cheapest_model')).toMatchObject({
      label: 'Every block on light-model',
    })
    expect(onFrontier.whatIf.find((w) => w.kind === 'cheapest_model')?.delta).toBeLessThan(0)
    expect(onLight.whatIf.some((w) => w.kind === 'cheapest_model')).toBe(false)
  })

  it('suggests halving loop iterations only when a block loops', () => {
    const plain = estimateWorkflowCost(workflow(), pricing)
    const looped = estimateWorkflowCost(workflow({ blocks: [block({ iterations: 4 })] }), pricing)

    expect(plain.whatIf.some((w) => w.kind === 'iterations_halved')).toBe(false)
    expect(looped.whatIf.some((w) => w.kind === 'iterations_halved')).toBe(true)
  })
})

describe('blockTokens', () => {
  it('re-sends the context and earlier answers on each tool turn', () => {
    // 3 calls: 3 × 100 input, plus the 2 previous answers re-sent (50 + 2 × 50).
    expect(blockTokens(100, 50, 2)).toEqual({ input: 450, output: 150, calls: 3 })
  })

  it('makes a single call without tool turns', () => {
    expect(blockTokens(100, 50)).toEqual({ input: 100, output: 50, calls: 1 })
  })
})
