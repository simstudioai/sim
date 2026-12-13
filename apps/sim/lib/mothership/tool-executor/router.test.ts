import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getToolEntry,
  isSimExecuted,
  toolRequiresApproval,
  toolRequiresApprovalLane,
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

describe('toolRequiresApprovalLane', () => {
  afterEach(resetEnvFlagsMock)

  /**
   * Asked by lanes that cannot hold a prompt, so it answers from the catalog and the
   * feature flag alone: there is no streaming context to consult, and the stored
   * auto-allow list is deliberately not read (an auto-allowed tool is admitted on the
   * checkpoint lane without prompting anyone).
   */
  it('is false while copilot tool permissions are off, whatever the catalog says', () => {
    expect(toolRequiresApproval('run_function')).toBe(true)
    expect(toolRequiresApprovalLane('run_function')).toBe(false)
  })

  it('is true for a catalog-gated tool once the feature is on', () => {
    setEnvFlags({ isCopilotToolPermissionsEnabled: true })
    expect(toolRequiresApprovalLane('run_function')).toBe(true)
  })

  it('is false for a tool the catalog does not gate, feature on', () => {
    setEnvFlags({ isCopilotToolPermissionsEnabled: true })
    expect(toolRequiresApproval('read')).toBe(false)
    expect(toolRequiresApprovalLane('read')).toBe(false)
  })

  it('is false for a tool that is not in the catalog at all', () => {
    setEnvFlags({ isCopilotToolPermissionsEnabled: true })
    expect(toolRequiresApprovalLane('not_a_real_tool')).toBe(false)
  })

  it.each([
    [['workflows', 'activate', 'create', 'wf-1', '1', '--yes'], true],
    [['workflows', 'rollback', 'wf-1', '--to-version', '1', '--yes'], true],
    [['workflows', 'list'], false],
  ])('answers sim_cli %j by the command it runs: %s', (argv, gated) => {
    setEnvFlags({ isCopilotToolPermissionsEnabled: true })
    expect(
      toolRequiresApprovalLane('sim_cli', { request: { invocation: { kind: 'cli', argv } } })
    ).toBe(gated)
  })
})
