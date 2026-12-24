import { describe, expect, it } from 'vitest'
import {
  getToolEntry,
  isSimExecuted,
  toolRequiresApproval,
} from '@/lib/mothership/tool-executor/router'

describe('workflow-run cancellation tool routing', () => {
  it('routes cancellation through Sim with write permission and explicit approval', () => {
    expect(getToolEntry('cancel_workflow_run')).toMatchObject({
      requiredPermission: 'write',
      route: 'sim',
    })
    expect(isSimExecuted('cancel_workflow_run')).toBe(true)
    expect(toolRequiresApproval('cancel_workflow_run')).toBe(true)
  })
})

describe('toolRequiresApproval', () => {
  it.each([
    [['workflows', 'activate', 'create', 'wf-1', '1', '--yes'], true],
    [['workflows', 'rollback', 'wf-1', '--to-version', '1', '--yes'], true],
    [['workflows', 'list'], false],
  ])('answers sim_cli %j by the command it runs: %s', (argv, gated) => {
    expect(
      toolRequiresApproval('sim_cli', { request: { invocation: { kind: 'cli', argv } } })
    ).toBe(gated)
  })
})
