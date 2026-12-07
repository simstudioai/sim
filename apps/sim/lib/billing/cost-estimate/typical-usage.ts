import type { EstimateBlock } from '@/lib/billing/cost-estimate/cost-estimate'
import type { ModelPricing } from '@/providers/types'

/**
 * Typical token counts per kind of agent, so a builder picks what the agent does instead
 * of guessing token counts before a first run.
 *
 * These are starting points, not measurements, except the profiles marked `measured`:
 * they come from 6 real runs of an email triage agent. Sim records the tokens of every
 * run, so averages per model and block type could replace these values over time.
 */

export interface UsageProfile {
  id: string
  label: string
  /** What a typical agent of this kind does, in a few words. */
  example: string
  /** Tokens sent per model call: prompt plus input. */
  inputTokens: number
  /** Typical answer, in tokens. */
  outputTokens: number
  /** Some inputs get a longer answer. */
  longAnswer: { tokens: number; sharePct: number }
  /** Extra model calls when the agent uses tools. */
  toolTurns: number
  /** True when the values come from real runs. */
  measured?: boolean
}

const EMAIL_TRIAGE = {
  example: 'Sorts client emails, summarises urgent ones',
  inputTokens: 550, // 300 prompt + 250 email, from 6 real runs
  outputTokens: 25, // normal and spam answers: 22 to 29 tokens
  longAnswer: { tokens: 80, sharePct: 20 }, // urgent with a summary: 68 to 90 tokens
  toolTurns: 0,
  measured: true,
}

export const TEAM_PROFILES: UsageProfile[] = [
  {
    id: 'support',
    label: 'Customer support',
    example: 'Sorts a ticket and drafts a reply',
    inputTokens: 900,
    outputTokens: 180,
    longAnswer: { tokens: 400, sharePct: 25 },
    toolTurns: 1,
  },
  {
    id: 'sales',
    label: 'Sales',
    example: 'Researches a lead and writes a first email',
    inputTokens: 1200,
    outputTokens: 250,
    longAnswer: { tokens: 500, sharePct: 20 },
    toolTurns: 2,
  },
  {
    id: 'marketing',
    label: 'Marketing',
    example: 'Drafts a post or a newsletter section',
    inputTokens: 800,
    outputTokens: 600,
    longAnswer: { tokens: 1200, sharePct: 20 },
    toolTurns: 0,
  },
  {
    id: 'product',
    label: 'Product manager',
    example: 'Summarises user feedback into themes',
    inputTokens: 3000,
    outputTokens: 500,
    longAnswer: { tokens: 1000, sharePct: 20 },
    toolTurns: 0,
  },
  {
    id: 'design',
    label: 'Designer',
    example: 'Reviews UX copy and suggests fixes',
    inputTokens: 1500,
    outputTokens: 400,
    longAnswer: { tokens: 800, sharePct: 20 },
    toolTurns: 0,
  },
  {
    id: 'engineering',
    label: 'Engineer',
    example: 'Reviews a pull request and summarises it',
    inputTokens: 4000,
    outputTokens: 500,
    longAnswer: { tokens: 1200, sharePct: 25 },
    toolTurns: 2,
  },
  {
    id: 'finance',
    label: 'Finance & ops',
    example: 'Reads an invoice and extracts the fields',
    inputTokens: 2000,
    outputTokens: 150,
    longAnswer: { tokens: 300, sharePct: 10 },
    toolTurns: 0,
  },
  { id: 'email', label: 'Email triage', ...EMAIL_TRIAGE },
]

export const INDUSTRY_PROFILES: UsageProfile[] = [
  {
    id: 'tech',
    label: 'Tech & SaaS',
    example: 'Answers product questions from the docs',
    inputTokens: 2500,
    outputTokens: 300,
    longAnswer: { tokens: 700, sharePct: 20 },
    toolTurns: 1,
  },
  // The measured agent was a bank advisor's email triage.
  { id: 'banking', label: 'Banking & insurance', ...EMAIL_TRIAGE },
  {
    id: 'retail',
    label: 'Retail & e-commerce',
    example: 'Answers order and return questions',
    inputTokens: 1000,
    outputTokens: 150,
    longAnswer: { tokens: 350, sharePct: 20 },
    toolTurns: 2,
  },
  {
    id: 'health',
    label: 'Healthcare',
    example: 'Summarises a patient message for the care team',
    inputTokens: 1200,
    outputTokens: 200,
    longAnswer: { tokens: 500, sharePct: 20 },
    toolTurns: 0,
  },
  {
    id: 'legal',
    label: 'Legal',
    example: 'Reviews a contract clause and flags risks',
    inputTokens: 5000,
    outputTokens: 600,
    longAnswer: { tokens: 1500, sharePct: 25 },
    toolTurns: 0,
  },
  {
    id: 'media',
    label: 'Media & marketing',
    example: 'Drafts social posts from an article',
    inputTokens: 2000,
    outputTokens: 500,
    longAnswer: { tokens: 1000, sharePct: 20 },
    toolTurns: 0,
  },
  {
    id: 'logistics',
    label: 'Logistics',
    example: 'Extracts shipment details from emails',
    inputTokens: 800,
    outputTokens: 120,
    longAnswer: { tokens: 250, sharePct: 10 },
    toolTurns: 1,
  },
]

export type ModelSize = 'light' | 'standard' | 'frontier'

/** Model size from its output price per 1M tokens. */
export function modelSizeOf(pricing: Pick<ModelPricing, 'output'>): ModelSize {
  if (pricing.output <= 1.5) return 'light'
  if (pricing.output <= 12) return 'standard'
  return 'frontier'
}

/**
 * Light models get short, routine tasks. Frontier models get bigger contexts and often
 * reason before answering, which is billed as output.
 */
export const MODEL_SIZE_FACTORS: Record<ModelSize, { input: number; output: number }> = {
  light: { input: 0.8, output: 0.8 },
  standard: { input: 1, output: 1 },
  frontier: { input: 1.3, output: 1.8 },
}

export type TypicalUsage = Pick<
  EstimateBlock,
  'inputTokens' | 'outputTokens' | 'longAnswer' | 'toolTurns'
>

/** A profile's token counts, adjusted for the size of the model the block uses. */
export function typicalUsageFor(
  profile: UsageProfile,
  pricing: Pick<ModelPricing, 'output'> | null
): TypicalUsage {
  const factor = MODEL_SIZE_FACTORS[pricing ? modelSizeOf(pricing) : 'standard']
  return {
    inputTokens: Math.round(profile.inputTokens * factor.input),
    outputTokens: Math.round(profile.outputTokens * factor.output),
    longAnswer: {
      tokens: Math.round(profile.longAnswer.tokens * factor.output),
      sharePct: profile.longAnswer.sharePct,
    },
    toolTurns: profile.toolTurns,
  }
}

/** A block for the estimate: the profile's typical values, then any value the builder set. */
export function toEstimateBlock(
  block: { id: string; name: string; model: string },
  profile: UsageProfile,
  pricing: Pick<ModelPricing, 'output'> | null,
  overrides: Partial<EstimateBlock> = {}
): EstimateBlock {
  return { ...typicalUsageFor(profile, pricing), ...overrides, ...block }
}
