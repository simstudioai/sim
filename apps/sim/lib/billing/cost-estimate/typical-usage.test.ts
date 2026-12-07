import { describe, expect, it } from 'vitest'
import {
  INDUSTRY_PROFILES,
  modelSizeOf,
  TEAM_PROFILES,
  toEstimateBlock,
  typicalUsageFor,
} from '@/lib/billing/cost-estimate/typical-usage'

const team = (id: string) => TEAM_PROFILES.find((profile) => profile.id === id)!

const LIGHT = { output: 0.5 }
const STANDARD = { output: 2.5 }
const FRONTIER = { output: 20 }

describe('typical usage', () => {
  it('sizes a model from its output price', () => {
    expect(modelSizeOf({ output: 1.5 })).toBe('light')
    expect(modelSizeOf({ output: 2.5 })).toBe('standard')
    expect(modelSizeOf({ output: 12 })).toBe('standard')
    expect(modelSizeOf({ output: 20 })).toBe('frontier')
  })

  it('gives back the measured email triage values on a standard model', () => {
    expect(typicalUsageFor(team('email'), STANDARD)).toEqual({
      inputTokens: 550,
      outputTokens: 25,
      longAnswer: { tokens: 80, sharePct: 20 },
      toolTurns: 0,
    })
  })

  it('gives a frontier model a bigger context and longer answers than a light one', () => {
    const light = typicalUsageFor(team('support'), LIGHT)
    const frontier = typicalUsageFor(team('support'), FRONTIER)

    expect(frontier.inputTokens).toBeGreaterThan(light.inputTokens)
    expect(frontier.outputTokens).toBeGreaterThan(light.outputTokens)
  })

  it('treats an unpriced model as standard', () => {
    expect(typicalUsageFor(team('sales'), null)).toEqual(typicalUsageFor(team('sales'), STANDARD))
  })

  it('lets a value set by the builder win over the typical one', () => {
    const block = toEstimateBlock(
      { id: 'b1', name: 'Agent', model: 'light-model' },
      team('sales'),
      LIGHT,
      { outputTokens: 999 }
    )

    expect(block.outputTokens).toBe(999)
    expect(block.inputTokens).toBe(typicalUsageFor(team('sales'), LIGHT).inputTokens)
    expect(block).toMatchObject({ id: 'b1', name: 'Agent', model: 'light-model' })
  })

  it('marks only the profiles that come from real runs as measured', () => {
    const banking = INDUSTRY_PROFILES.find((profile) => profile.id === 'banking')!

    expect(typicalUsageFor(banking, STANDARD)).toEqual(typicalUsageFor(team('email'), STANDARD))
    expect(TEAM_PROFILES.filter((profile) => profile.measured).map((p) => p.id)).toEqual(['email'])
    expect(INDUSTRY_PROFILES.filter((profile) => profile.measured).map((p) => p.id)).toEqual([
      'banking',
    ])
  })
})
