/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { collectTracedRunNotices } from '@/lib/workflows/executor/run-notices'

const CONNECT_URL = 'https://sim.test/workspace/ws-1/integrations'
const nothingSearched = {
  results: [],
  retrieval: { status: 'partial', reason: 'no_connected_sources', connectUrl: CONNECT_URL },
}

function agentSpan(children: unknown[], blockId = 'agent-1') {
  return { id: blockId, blockId, type: 'agent', name: 'Agent', output: { content: '' }, children }
}

function toolSpan(output: unknown) {
  return { id: 'agent-1-tool-0', name: 'organization_search', type: 'tool', output }
}

describe('collectTracedRunNotices', () => {
  it('reads an Agent search from its tool child span when the span output keeps no tool calls', () => {
    const notices = collectTracedRunNotices([
      { id: 'wf', type: 'workflow', children: [agentSpan([toolSpan(nothingSearched)])] },
    ])
    expect(notices).toEqual([
      expect.objectContaining({
        code: 'organization_search_not_connected',
        connectUrl: CONNECT_URL,
      }),
    ])
  })

  it('does not enter a Workflow Input block span, whose children belong to a child run', () => {
    const childRun = {
      id: 'child',
      blockId: 'child',
      type: 'workflow_input',
      output: {},
      children: [agentSpan([toolSpan(nothingSearched)], 'child-agent')],
    }
    expect(collectTracedRunNotices([{ id: 'wf', type: 'workflow', children: [childRun] }])).toEqual(
      []
    )
  })

  it('does not enter a workflow an Agent called as a tool, which ran as its own child run', () => {
    const workflowTool = {
      id: 'agent-1-tool-0',
      name: 'workflow_executor',
      type: 'tool',
      childExecutionId: 'child-execution',
      output: {},
      children: [agentSpan([toolSpan(nothingSearched)], 'child-agent')],
    }
    expect(
      collectTracedRunNotices([
        { id: 'wf', type: 'workflow', children: [agentSpan([workflowTool])] },
      ])
    ).toEqual([])
  })
})
