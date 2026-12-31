import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/tools/registry')

import { getExposedIntegrationTools } from '@/lib/integrations/tool-catalog'
import { BLOCK_REGISTRY } from '@/blocks/registry-maps'

/**
 * Sweeps the real registry for the invariant the permission gate depends on.
 *
 * A permission group's `deniedTools` holds the ids an admin sees in the access
 * control grid, which are exactly the owning block's `tools.access` entries.
 * The gate compares ids verbatim, so if an exposed tool were ever published
 * under an id its block does not declare — a `_v2` superseding a still-declared
 * v1, say — denying the declared id would leave the exposed one advertised and
 * callable. Pin it here so that authoring mistake fails at CI rather than
 * silently widening what a governed workspace can reach.
 */
describe('exposed integration tool invariants', () => {
  it('publishes every tool under an id its owning block declares', () => {
    const drift = getExposedIntegrationTools()
      .filter(
        (tool) => !(BLOCK_REGISTRY[tool.blockType]?.tools?.access ?? []).includes(tool.toolId)
      )
      .map((tool) => `${tool.blockType} publishes ${tool.toolId}, which it does not declare`)

    expect(drift).toEqual([])
  })

  it('withholds the tools of blocks that act on Sim itself, which Chat reaches through its own tools', () => {
    const exposed = new Set(getExposedIntegrationTools().map((tool) => tool.toolId))
    const withheld = [
      'function_execute',
      'workflow_executor',
      'knowledge_search',
      'table_insert_row',
      'file_write',
      'logs_query_runs',
      'deployments_deploy',
      'enrichment_run',
      'mcp_run_operation',
    ].filter((toolId) => exposed.has(toolId))

    expect(withheld).toEqual([])
    expect(exposed.has('http_request')).toBe(true)
  })

  /** Chat meters hosted keys and its own tools, and would run one of these for free. */
  it('withholds every tool whose reported cost the caller must bill', () => {
    const unmetered = getExposedIntegrationTools()
      .filter((tool) => tool.config.callerBillsCost)
      .map((tool) => tool.toolId)

    expect(unmetered).toEqual([])
  })
})
