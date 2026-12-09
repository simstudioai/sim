/**
 * Every organization tool can be called from a workflow run, because each operation it performs
 * admits the executor delegation.
 */
import { toArray, toRecord } from '@sim/utils/object'
import { describe, expect, it } from 'vitest'
import type { ApplicationOperation } from '@/lib/core/application'
import {
  ORGANIZATION_TOOL_NAMES,
  type OrganizationToolName,
} from '@/lib/internal/organization-search/catalog'
import { ORGANIZATION_TOOLS } from '@/lib/knowledge/application/organization-tool-registry'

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
})
