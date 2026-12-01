/**
 * Every organization tool reaches every surface: the MCP server registers the catalog by looping
 * it, and an entry added without its execution, block tool, block operation or Assistant tool
 * fails here rather than in a run.
 */
import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/tools/registry')

import { assistantToolContracts } from '@/lib/api/contracts/mothership-assistant-tools'
import {
  ORGANIZATION_TOOL_CATALOG,
  ORGANIZATION_TOOL_NAMES,
  type OrganizationToolEntry,
  organizationSearchToolId,
} from '@/lib/internal/organization-search/catalog'
import { ORGANIZATION_TOOLS } from '@/lib/knowledge/application/organization-tool-registry'
import { getRegisteredServerToolNames } from '@/lib/mothership/tools/server/router'
import { OrganizationBlock } from '@/blocks/blocks/organization'
import { tools } from '@/tools/registry'

describe('organization tool catalog', () => {
  it.each(ORGANIZATION_TOOL_NAMES)('offers %s on every surface', (name) => {
    const entry: OrganizationToolEntry = ORGANIZATION_TOOL_CATALOG[name]
    const assistantName = entry.assistantName ?? name
    expect(Object.keys(ORGANIZATION_TOOLS)).toContain(name)
    expect(tools[organizationSearchToolId(name)]?.id).toBe(organizationSearchToolId(name))
    expect(OrganizationBlock.tools.access).toContain(organizationSearchToolId(name))
    expect(assistantToolContracts.map((contract) => contract.id)).toContain(assistantName)
    expect(getRegisteredServerToolNames()).toContain(assistantName)
  })

  it('names no tool twice', () => {
    expect(new Set(ORGANIZATION_TOOL_NAMES).size).toBe(ORGANIZATION_TOOL_NAMES.length)
    expect(Object.keys(ORGANIZATION_TOOL_CATALOG).sort()).toEqual(
      [...ORGANIZATION_TOOL_NAMES].sort()
    )
  })
})
