import { BASE_EXECUTION_CHARGE, CREDITS_PER_DOLLAR } from '@/lib/billing/constants'
import { getModelPricing, priceTokenUsage } from '@/providers/pricing'
import type { ModelPricing } from '@/providers/types'

/**
 * Pre-deploy cost estimate for a workflow: what one run and one month will cost before
 * anything runs, and what drives that cost.
 *
 * Pure. Model prices come from Sim's model table through `getModelPricing`, and each
 * call is priced with `priceTokenUsage`, the computation the billing path uses, so the
 * estimate and the bill cannot drift apart. The token counts are the uncertain part:
 * they come from typical values, measured averages, or this workflow's own runs.
 */

export type KeyMode = 'hosted' | 'byok'

export interface EstimateBlock {
  id: string
  name: string
  model: string
  /** Tokens sent per model call: system prompt, context and the run's input. */
  inputTokens: number
  /** Typical answer length, in tokens. */
  outputTokens: number
  /** Some inputs get a longer answer, e.g. urgent emails get a summary. */
  longAnswer?: { tokens: number; sharePct: number }
  /** Extra model calls when the block uses tools. Each one re-sends the context. */
  toolTurns?: number
  /** Times the block runs per workflow run, e.g. inside a loop. Defaults to 1. */
  iterations?: number
  /** Share of runs that reach this block, 0 to 100. Defaults to 100. */
  sharePct?: number
}

/** Total tokens of one real run, as recorded in its log. */
export interface RealRunUsage {
  inputTokens: number
  outputTokens: number
}

/** Where the figure comes from, most reliable last. */
export type EstimateSource = 'typical' | 'measured' | 'calibrated'

export interface WorkflowCostInput {
  blocks: EstimateBlock[]
  monthlyRuns: number
  keyMode: KeyMode
  /** Whether the block token counts are typical values or measured averages. Defaults to 'typical'. */
  basis?: Exclude<EstimateSource, 'calibrated'>
  /** Real runs of this workflow. Their average replaces the block token counts. */
  calibration?: RealRunUsage[]
  /** Models the cheaper-model what-if may pick from. No what-if when empty. */
  candidateModels?: string[]
}

export interface CostLine {
  kind: 'base_fee' | 'block'
  label: string
  blockId?: string
  /** Billed by Sim, in USD. */
  simUsd: number
  /** Billed by the model provider, in USD (own keys only). */
  providerUsd: number
  /** Share of the run's total cost, 0 to 1. */
  share: number
}

export interface RunCost {
  simUsd: number
  simCredits: number
  providerUsd: number
  totalUsd: number
  lines: CostLine[]
  inputTokens: number
  outputTokens: number
}

export interface CostDriver {
  kind: CostLine['kind']
  label: string
  blockId?: string
  share: number
}

export interface CostWhatIf {
  kind: 'volume_doubles' | 'cheapest_model' | 'iterations_halved'
  label: string
  monthlyUsd: number
  /** Change against the expected monthly cost, e.g. 1 for +100%. */
  delta: number
}

export interface WorkflowCostEstimate {
  source: EstimateSource
  calibrationRuns: number
  perRun: { low: RunCost; expected: RunCost; high: RunCost }
  monthly: { low: number; expected: number; high: number }
  driver: CostDriver | null
  whatIf: CostWhatIf[]
  /** Models with no price in Sim's table (custom, local). Their calls are counted as free. */
  unpricedModels: string[]
}

export type PricingLookup = (model: string) => ModelPricing | null

type Scenario = 'low' | 'expected' | 'high'

interface TokenScale {
  input: number
  output: number
}

const NO_SCALE: TokenScale = { input: 1, output: 1 }

/**
 * Tokens for one pass through a block, tool turns included. Turn k re-sends the
 * original input plus the k answers before it.
 */
export function blockTokens(inputPerCall: number, outputPerCall: number, toolTurns = 0) {
  const turns = Math.max(0, Math.floor(toolTurns))
  const calls = 1 + turns
  const input = calls * inputPerCall + (outputPerCall * turns * (turns + 1)) / 2
  const output = calls * outputPerCall
  return { input, output, calls }
}

/**
 * Answer length per call for a scenario. Without a long-answer share, the low end is −70%:
 * on real runs, answers came in far below the guess (22 to 90 tokens for a guess of 120).
 */
function outputPerCall(block: EstimateBlock, scenario: Scenario): number {
  const long = block.longAnswer && block.longAnswer.sharePct > 0 ? block.longAnswer : null
  if (!long) {
    const factor = scenario === 'low' ? 0.3 : scenario === 'high' ? 1.3 : 1
    return block.outputTokens * factor
  }
  if (scenario === 'low') return block.outputTokens * 0.8
  if (scenario === 'high') return Math.max(block.outputTokens, long.tokens) * 1.2
  const share = Math.min(100, long.sharePct) / 100
  return (1 - share) * block.outputTokens + share * long.tokens
}

function runCost(
  input: WorkflowCostInput,
  getPricing: PricingLookup,
  scenario: Scenario,
  scale: TokenScale = NO_SCALE
): RunCost {
  const hosted = input.keyMode === 'hosted'
  const inputFactor = scenario === 'low' ? 0.9 : scenario === 'high' ? 1.3 : 1
  const lines: CostLine[] = [
    {
      kind: 'base_fee',
      label: 'Base fee',
      simUsd: BASE_EXECUTION_CHARGE,
      providerUsd: 0,
      share: 0,
    },
  ]
  let inputTokens = 0
  let outputTokens = 0

  for (const block of input.blocks) {
    const tokens = blockTokens(
      block.inputTokens * inputFactor * scale.input,
      outputPerCall(block, scenario) * scale.output,
      scenario === 'low' ? 0 : block.toolTurns
    )
    const reach =
      Math.max(0, block.iterations ?? 1) * (Math.min(100, Math.max(0, block.sharePct ?? 100)) / 100)
    inputTokens += tokens.input * reach
    outputTokens += tokens.output * reach

    // Priced per call, so input-size tiers apply as they would on a real request.
    const pricing = getPricing(block.model)
    const modelUsd = pricing
      ? priceTokenUsage(pricing, {
          input: tokens.input / tokens.calls,
          output: tokens.output / tokens.calls,
        }).total *
        tokens.calls *
        reach
      : 0

    lines.push({
      kind: 'block',
      label: `${block.name || 'Agent'} (${block.model})`,
      blockId: block.id,
      simUsd: hosted ? modelUsd : 0,
      providerUsd: hosted ? 0 : modelUsd,
      share: 0,
    })
  }

  const simUsd = lines.reduce((total, line) => total + line.simUsd, 0)
  const providerUsd = lines.reduce((total, line) => total + line.providerUsd, 0)
  const totalUsd = simUsd + providerUsd
  for (const line of lines) {
    line.share = totalUsd > 0 ? (line.simUsd + line.providerUsd) / totalUsd : 0
  }

  return {
    simUsd,
    simCredits: simUsd * CREDITS_PER_DOLLAR,
    providerUsd,
    totalUsd,
    lines,
    inputTokens,
    outputTokens,
  }
}

function driverOf(cost: RunCost): CostDriver | null {
  const top = [...cost.lines].sort((a, b) => b.share - a.share)[0]
  if (!top || top.share === 0) return null
  return { kind: top.kind, label: top.label, blockId: top.blockId, share: top.share }
}

function averageRun(runs: RealRunUsage[]): RealRunUsage {
  return {
    inputTokens: runs.reduce((total, run) => total + run.inputTokens, 0) / runs.length,
    outputTokens: runs.reduce((total, run) => total + run.outputTokens, 0) / runs.length,
  }
}

/**
 * Estimates a workflow's cost per run and per month.
 *
 * Without real runs, the range comes from the block token counts: shorter answers and no
 * tool turns at the low end, longer answers and a bigger context at the high end. With
 * real runs, their average replaces the token counts and the range runs from the cheapest
 * to the dearest real run.
 */
export function estimateWorkflowCost(
  input: WorkflowCostInput,
  getPricing: PricingLookup = getModelPricing
): WorkflowCostEstimate {
  const realRuns = (input.calibration ?? []).filter(
    (run) => run.inputTokens > 0 && run.outputTokens > 0
  )
  const calibrated = realRuns.length > 0
  const baseline = runCost(input, getPricing, 'expected')
  const scaleTo = (run: RealRunUsage): TokenScale => ({
    input: baseline.inputTokens > 0 ? run.inputTokens / baseline.inputTokens : 1,
    output: baseline.outputTokens > 0 ? run.outputTokens / baseline.outputTokens : 1,
  })

  let scale = NO_SCALE
  let perRun: WorkflowCostEstimate['perRun']
  if (calibrated) {
    scale = scaleTo(averageRun(realRuns))
    const expected = runCost(input, getPricing, 'expected', scale)
    if (realRuns.length >= 2) {
      const sorted = realRuns
        .map((run) => runCost(input, getPricing, 'expected', scaleTo(run)))
        .sort((a, b) => a.totalUsd - b.totalUsd)
      perRun = { low: sorted[0], expected, high: sorted[sorted.length - 1] }
    } else {
      perRun = {
        low: runCost(input, getPricing, 'expected', {
          input: scale.input * 0.9,
          output: scale.output * 0.5,
        }),
        expected,
        high: runCost(input, getPricing, 'expected', {
          input: scale.input * 1.1,
          output: scale.output * 1.5,
        }),
      }
    }
  } else {
    perRun = {
      low: runCost(input, getPricing, 'low'),
      expected: baseline,
      high: runCost(input, getPricing, 'high'),
    }
  }

  const runs = Math.max(0, input.monthlyRuns)
  const monthly = {
    low: perRun.low.totalUsd * runs,
    expected: perRun.expected.totalUsd * runs,
    high: perRun.high.totalUsd * runs,
  }

  const whatIfFor = (
    kind: CostWhatIf['kind'],
    label: string,
    variant: WorkflowCostInput
  ): CostWhatIf => {
    const monthlyUsd =
      runCost(variant, getPricing, 'expected', scale).totalUsd * Math.max(0, variant.monthlyRuns)
    return {
      kind,
      label,
      monthlyUsd,
      delta: monthly.expected > 0 ? monthlyUsd / monthly.expected - 1 : 0,
    }
  }

  const whatIf: CostWhatIf[] = [
    whatIfFor('volume_doubles', 'Volume doubles', { ...input, monthlyRuns: runs * 2 }),
  ]

  const cheapest = (input.candidateModels ?? [])
    .map((model) => ({ model, pricing: getPricing(model) }))
    .filter((entry): entry is { model: string; pricing: ModelPricing } => entry.pricing !== null)
    .sort((a, b) => a.pricing.input + a.pricing.output - (b.pricing.input + b.pricing.output))[0]
  if (cheapest && input.blocks.some((block) => block.model !== cheapest.model)) {
    whatIf.push(
      whatIfFor('cheapest_model', `Every block on ${cheapest.model}`, {
        ...input,
        blocks: input.blocks.map((block) => ({ ...block, model: cheapest.model })),
      })
    )
  }

  if (input.blocks.some((block) => (block.iterations ?? 1) > 1)) {
    whatIf.push(
      whatIfFor('iterations_halved', 'Loop iterations halved', {
        ...input,
        blocks: input.blocks.map((block) => ({
          ...block,
          iterations: Math.max(1, (block.iterations ?? 1) / 2),
        })),
      })
    )
  }

  return {
    source: calibrated ? 'calibrated' : (input.basis ?? 'typical'),
    calibrationRuns: realRuns.length,
    perRun,
    monthly,
    driver: driverOf(perRun.expected),
    whatIf,
    unpricedModels: [
      ...new Set(input.blocks.map((block) => block.model).filter((model) => !getPricing(model))),
    ],
  }
}
