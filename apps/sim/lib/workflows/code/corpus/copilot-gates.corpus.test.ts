/**
 * Source apply holds a Copilot principal to checks no other caller meets (`isCopilot` in
 * `gateSourceDiff`), so a benchmark or test that applies as a user never sees them refuse. Here
 * every tool the editor's picker writes (the corpus `agent-tools` cases) is printed as source and
 * written into the same workflow without its tools, as Mothership adds a tool, then gated as
 * Copilot and as a user. A finding only Copilot gets is source the SDK itself prints that
 * Mothership cannot apply.
 */
import { billingSubscriptionMock } from '@sim/testing/mocks/billing-subscription.mock'
import { integrationsAvailabilityMock } from '@sim/testing/mocks/integrations-availability.mock'
import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata-outputs')
vi.unmock('@/tools/registry')
vi.mock('@/lib/integrations/availability.server', () => integrationsAvailabilityMock)
vi.mock('@/lib/billing/core/subscription', () => billingSubscriptionMock)

import { SOURCE_ENTRY_FILE } from '@sim/workflow-code/limits'
import { gateSourceDiff } from '@/lib/workflows/code/apply/gates'
import { diffGraphs, type SourceGraph } from '@/lib/workflows/code/apply/graph-diff'
import { registryCatalog as catalog } from '@/lib/workflows/code/catalog/registry-catalog.test-helpers'
import { toolInputIds } from '@/lib/workflows/code/catalog/workspace'
import { generateRegistryCorpus } from '@/lib/workflows/code/corpus'
import { applySource, getSource } from '@/lib/workflows/code/corpus/source-harness.test-helpers'
import { validateToolBindingAuthoring } from '@/lib/workflows/tool-input/authoring'
import { getBlock } from '@/blocks/registry'
import type { WorkflowState } from '@/stores/workflows/workflow/types'
import { getToolIdForOperation } from '@/tools/params'

interface ToolAddition {
  printed: string
  base: SourceGraph
  target: SourceGraph
}

/** `state` with every tool-input field emptied: the workflow before its tools were added. */
function withoutTools(state: WorkflowState): WorkflowState {
  const stripped = structuredClone(state)
  for (const block of Object.values(stripped.blocks)) {
    for (const field of toolInputIds(block.type)) {
      const subBlock = block.subBlocks?.[field]
      if (subBlock) subBlock.value = []
    }
  }
  return stripped
}

/** The printed source of `state`, applied over the same workflow without its tools. */
function addPrintedTools(state: WorkflowState): ToolAddition {
  const before = withoutTools(state)
  const { files } = getSource(state, catalog)
  const applied = applySource(before, getSource(before, catalog), files, catalog)
  if (!applied.materialized) {
    const errors = applied.compiled.diagnostics.filter((d) => d.severity === 'error')
    throw new Error(errors.map((d) => `${d.code}: ${d.message}`).join('; '))
  }
  const { blocks, edges } = applied.materialized.state
  return {
    printed: files[SOURCE_ENTRY_FILE],
    base: { blocks: before.blocks, edges: before.edges },
    target: { blocks, edges },
  }
}

function gate({ base, target }: ToolAddition, isCopilot: boolean) {
  return gateSourceDiff({
    base,
    target,
    diff: diffGraphs(base, target),
    catalog,
    keyOf: () => undefined,
    permissionConfig: null,
    subjectUserId: 'corpus-user',
    workspaceId: 'corpus-workspace',
    isCopilot,
  })
}

// No block types: the agent-tools cases come from the registry itself, not the per-type families.
const additions = generateRegistryCorpus({ blocks: [] })
  .filter((corpusCase) => corpusCase.kind === 'agent-tools')
  .map((corpusCase) => [corpusCase.id, addPrintedTools(corpusCase.state)] as const)

describe('tools the picker writes, printed and added as Copilot', () => {
  it('prints every tool form the SDK has', () => {
    const printed = additions.map(([, addition]) => addition.printed).join('\n')
    for (const form of ['.tool.', "customTool('", 'mcp(', 'childWorkflow(', 'raw({']) {
      expect(printed).toContain(form)
    }
    expect(new Set(additions.map(([id]) => id.split(':')[1]))).toEqual(
      new Set(['agent', 'mothership'])
    )
  })

  it.each(additions)('%s: Copilot is refused nothing a user is not', async (_, addition) => {
    const [asCopilot, asUser] = await Promise.all([gate(addition, true), gate(addition, false)])
    const copilotOnly = asCopilot.filter(
      (finding) => !asUser.some((userFinding) => userFinding.message === finding.message)
    )
    expect(copilotOnly).toEqual([])
  })
})

const slack = getBlock('slack_v2')
const slackSend = getToolIdForOperation('slack_v2', 'send', slack)
const blockTool = { type: 'slack_v2', operation: 'send', params: { channel: 'support' } }
const inlineTool = {
  type: 'custom-tool',
  title: 'lookup',
  code: 'return 1',
  schema: { function: { name: 'lookup', parameters: { type: 'object' } } },
}

describe('a label only the binding derives', () => {
  it.each([
    [
      'a block tool with its picker labels',
      { ...blockTool, title: slack?.name, toolId: slackSend },
      undefined,
    ],
    [
      "a block tool naming another operation's tool",
      { ...blockTool, toolId: slack?.tools.access.find((toolId) => toolId !== slackSend) },
      'read-only',
    ],
    [
      'an inline custom tool with its picker id',
      { ...inlineTool, toolId: 'custom-lookup' },
      undefined,
    ],
    [
      'an inline custom tool with another id',
      { ...inlineTool, toolId: 'custom-other' },
      'read-only',
    ],
  ])('%s is judged by Copilot authoring', (_, tool, refusal) => {
    const error = validateToolBindingAuthoring('agent', [tool])
    if (refusal) expect(error).toContain(refusal)
    else expect(error).toBeUndefined()
  })
})
