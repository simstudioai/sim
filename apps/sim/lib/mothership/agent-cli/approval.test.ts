import { resolveEmbeddedCliCommand } from 'sim/embed'
import { describe, expect, it } from 'vitest'
import { cliRequestRequiresApproval } from '@/lib/mothership/agent-cli/approval'

/** A command the CLI's own parser resolves to each gated v2 operation. */
const ARGV_BY_GATED_OPERATION: Record<string, string[]> = {
  activateWorkflowVersion: ['workflows', 'activate', 'create', 'wf-1', '1'],
  rollbackWorkflow: ['workflows', 'rollback', 'wf-1', '--to-version', '1'],
  deployWorkflow: ['workflows', 'deploy', 'wf-1'],
  undeployWorkflow: ['workflows', 'undeploy', 'wf-1'],
  replaceWorkflowChatDeployment: [
    'workflows',
    'chat',
    'publish',
    'wf-1',
    '--identifier',
    'support',
    '--title',
    'Support',
  ],
  deleteWorkflowChatDeployment: ['workflows', 'chat', 'unpublish', 'wf-1'],
  deployWorkflowMcpTool: ['workflow-mcp-servers', 'tools', 'create', 'srv-1', '--workflow', 'wf-1'],
  undeployWorkflowMcpTool: ['workflow-mcp-servers', 'tools', 'delete', 'srv-1', 'wf-1'],
  deleteWorkflowMcpServer: ['workflow-mcp-servers', 'delete', 'srv-1'],
  executeWorkflow: ['workflows', 'run', 'wf-1'],
  resumeWorkflow: ['workflows', 'runs', 'resume', 'run-1', '--workflow', 'wf-1', '--context', '{}'],
  cancelWorkflowRun: ['workflows', 'runs', 'cancel', 'run-1', '--workflow', 'wf-1'],
  executeTool: ['tools', 'execute', 'slack_message'],
}

function cliRequest(argv: string[]) {
  return { invocation: { kind: 'cli', argv } }
}

describe('cliRequestRequiresApproval', () => {
  /**
   * Each gated operation must still be one the CLI calls: an operation renamed or dropped
   * from the v2 surface no longer resolves from any command, and its gate would silently
   * hold nothing.
   */
  it.each(Object.entries(ARGV_BY_GATED_OPERATION))(
    'holds a command that calls %s',
    (operation, argv) => {
      expect(resolveEmbeddedCliCommand(argv)?.operations).toContain(operation)
      expect(cliRequestRequiresApproval(cliRequest(argv))).toBe(true)
    }
  )

  it.each([
    [['workflows', 'list']],
    [['workflows', 'get', 'wf-1']],
    [['logs', 'get', 'run-1', '--trace']],
  ])('does not hold %j, which calls no gated operation', (argv) => {
    expect(resolveEmbeddedCliCommand(argv)).toBeTruthy()
    expect(cliRequestRequiresApproval(cliRequest(argv))).toBe(false)
  })

  it.each([
    ['custom_save', true],
    ['custom_try', false],
    ['custom_call', false],
  ])('for search_sources %s answers %s', (action, held) => {
    const invocation = { kind: 'service', name: 'search_sources', input: { action } }
    expect(cliRequestRequiresApproval({ invocation })).toBe(held)
  })
})
