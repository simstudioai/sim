import { describe, expect, it, vi } from 'vitest'
import type { ToolConfig } from '../apps/sim/tools/types'

vi.mock('../apps/sim/tools/registry', () => ({ tools: {} }))

import { findCostsNobodyBills } from './check-tool-param-reachability'

function tool(id: string, overrides: Partial<ToolConfig>): ToolConfig {
  return {
    id,
    name: id,
    description: id,
    version: '1.0.0',
    effect: 'read',
    params: {},
    operation: { input: (params: unknown) => params },
    ...overrides,
  } as ToolConfig
}

const reportsCost = { cost: { type: 'object', description: 'Cost breakdown' } } as const

describe('direct call billing audit', () => {
  it('reports a tool that declares its own cost without marking it for billing', () => {
    expect(
      findCostsNobodyBills({
        unmarked: tool('unmarked', { outputs: reportsCost }),
        marked: tool('marked', { outputs: reportsCost, callerBillsCost: true }),
        provider_price: tool('provider_price', {
          outputs: { cost: { type: 'number', description: 'Price the provider quoted' } },
        }),
      })
    ).toEqual(['unmarked'])
  })

  it('fails when no tool declares a cost to check', () => {
    expect(() => findCostsNobodyBills({ plain: tool('plain', {}) })).toThrow('nothing to check')
  })
})
