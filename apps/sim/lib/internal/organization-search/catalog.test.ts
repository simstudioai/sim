/**
 * Every organization tool reaches the surfaces its catalog entry does not build by itself: a
 * workflow run can call it, because each operation it performs admits the executor delegation,
 * and the Assistant has it, under its contract's name.
 */
import { toArray, toRecord } from '@sim/utils/object'
import { describe, expect, it } from 'vitest'
import { assistantToolContracts } from '@/lib/api/contracts/mothership-assistant-tools'
import type { ApplicationOperation } from '@/lib/core/application'
import {
  ORGANIZATION_TOOL_NAMES,
  type OrganizationToolName,
} from '@/lib/internal/organization-search/catalog'
import { ORGANIZATION_TOOLS } from '@/lib/knowledge/application/organization-tool-registry'
import { getRegisteredServerToolNames } from '@/lib/mothership/tools/server/router'

/** The Assistant's names that differ from the Search MCP's. */
const ASSISTANT_NAMES: Partial<Record<OrganizationToolName, string>> = {
  search: 'search_workspace',
}

/** Inputs that steer a tool to each operation it can perform. */
const INPUTS: Partial<Record<OrganizationToolName, unknown[]>> = {
  search_people: [{}, { personId: 'person-1' }],
}

/** The delegated services an operation admits from an organization caller. */
function organizationDelegatedServices(operation: ApplicationOperation): string[] {
  const organizational =
    'organizationOperation' in operation ? operation.organizationOperation : operation
  return toArray<string>(toRecord(organizational).delegatedServices)
}

describe('organization tool catalog', () => {
  it.each(ORGANIZATION_TOOL_NAMES)('lets a workflow run call %s', (name) => {
    for (const input of INPUTS[name] ?? [{}]) {
      const { operation } = ORGANIZATION_TOOLS[name].prepare(input)
      expect(organizationDelegatedServices(operation)).toContain('executor')
    }
  })

  it.each(ORGANIZATION_TOOL_NAMES)('gives the Assistant %s', (name) => {
    const assistantName = ASSISTANT_NAMES[name] ?? name
    expect(assistantToolContracts.map((contract) => contract.id)).toContain(assistantName)
    expect(getRegisteredServerToolNames()).toContain(assistantName)
  })
})
