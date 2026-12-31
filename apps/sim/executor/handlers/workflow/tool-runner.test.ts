import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockExecute } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
}))

vi.mock('@/executor/handlers/workflow/handler', () => ({
  WorkflowBlockHandler: class {
    execute = mockExecute
  },
}))

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

import { projectToolResultForCopilot } from '@/lib/mothership/request/tools/resolved-secret-result'
import type { ToolExecutionResult } from '@/lib/mothership/tool-executor/types'
import { ExecutionState } from '@/executor/execution/state'
import { runWorkflowTool } from '@/executor/handlers/workflow/tool-runner'
import type { ExecutionContext } from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { EnvResolver } from '@/executor/variables/resolvers/env'

const mockDecryptSecret = encryptionMockFns.mockDecryptSecret

describe('runWorkflowTool execution context', () => {
  beforeEach(() => {
    mockExecute.mockResolvedValue({ success: true })
  })

  it("runs the child under the invoking run's environment variables", async () => {
    await runWorkflowTool(
      { workflowId: 'wf-child', _context: { workspaceId: 'ws-1' } },
      { environmentVariables: { MY_API_KEY: 'secret-value' } }
    )

    const [ctxArg] = mockExecute.mock.calls[0]
    expect(ctxArg.environmentVariables).toEqual({ MY_API_KEY: 'secret-value' })
  })

  it('ignores an env map smuggled in through the model-reachable _context bag', async () => {
    const modelSuppliedContext = {
      workspaceId: 'ws-1',
      environmentVariables: { MY_API_KEY: 'model-injected' },
    }

    await runWorkflowTool(
      { workflowId: 'wf-child', _context: modelSuppliedContext },
      { environmentVariables: { MY_API_KEY: 'trusted' } }
    )

    const [ctxArg] = mockExecute.mock.calls[0]
    expect(ctxArg.environmentVariables).toEqual({ MY_API_KEY: 'trusted' })
  })

  it('accepts the execution principal only through trusted runner options', async () => {
    const trustedPrincipal = createSessionPrincipal()
    const modelSuppliedContext = {
      workspaceId: 'ws-1',
      principal: createSessionPrincipal({ userId: 'attacker', sessionId: 'attacker-session' }),
    }

    await runWorkflowTool(
      { workflowId: 'wf-child', _context: modelSuppliedContext },
      { environmentVariables: {}, principal: trustedPrincipal }
    )

    const [ctxArg] = mockExecute.mock.calls[0]
    expect(ctxArg.principal).toEqual(trustedPrincipal)
    expect(ctxArg.metadata.principal).toEqual(trustedPrincipal)
  })

  it('takes the files and runs a child may read only from trusted runner options', async () => {
    const modelSuppliedContext = {
      workspaceId: 'ws-1',
      largeValueExecutionIds: ['model-injected'],
      fileKeys: ['model-injected'],
    }
    const access = { largeValueExecutionIds: ['source-run'], fileKeys: ['granted-key'] }

    await runWorkflowTool(
      { workflowId: 'wf-child', _context: modelSuppliedContext },
      { environmentVariables: {}, ...access }
    )

    const [ctxArg] = mockExecute.mock.calls[0]
    expect(ctxArg).toMatchObject(access)
  })

  it("hands the child the invoking run's unrecorded model total itself, not a copy", async () => {
    const unrecordedModelCost = { total: 1 }

    await runWorkflowTool(
      { workflowId: 'wf-child', _context: { workspaceId: 'ws-1' } },
      { environmentVariables: {}, unrecordedModelCost }
    )

    const [ctxArg] = mockExecute.mock.calls[0]
    expect(ctxArg.unrecordedModelCost).toBe(unrecordedModelCost)
  })
})

const CHILD_SECRET = 'sk-live-7f2c9a41d8be4055b6c3'
const CHILD_SECRET_ENCRYPTED = 'encrypted:CHILD_API_KEY'
const SHORT_SECRET = 'hunter7'
const SHORT_SECRET_ENCRYPTED = 'encrypted:SHORT_KEY'
const SCOPE = { userId: 'user-1', workspaceId: 'ws-1' }

/**
 * Resolves `{{NAME}}` through the real {@link EnvResolver} against the synthetic child context,
 * reproducing how a child block records provenance for an environment variable it consumed.
 */
function resolveChildEnvReference(
  ctx: ExecutionContext,
  reference: string,
  inputPath: readonly string[]
): unknown {
  return new EnvResolver().resolve(reference, {
    executionContext: ctx,
    executionState: new ExecutionState(),
    currentNodeId: 'child-block',
    inputPath,
  })
}

describe('runWorkflowTool model-facing result provenance', () => {
  beforeEach(() => {
    mockDecryptSecret.mockImplementation(async (encryptedValue: string) => {
      if (encryptedValue === CHILD_SECRET_ENCRYPTED) return { decrypted: CHILD_SECRET }
      if (encryptedValue === SHORT_SECRET_ENCRYPTED) return { decrypted: SHORT_SECRET }
      throw new Error(`Unexpected encrypted value: ${encryptedValue}`)
    })
  })

  it('keeps a child-resolved environment secret out of the agent-visible tool result', async () => {
    const registry = new ResolvedSecretTraceRegistry(
      [
        {
          name: 'CHILD_API_KEY',
          plaintext: CHILD_SECRET,
          encryptedValue: CHILD_SECRET_ENCRYPTED,
        },
      ],
      SCOPE
    )

    mockExecute.mockImplementation(async (ctx: ExecutionContext) => {
      const resolved = resolveChildEnvReference(ctx, '{{CHILD_API_KEY}}', ['child-block', 'apiKey'])
      return {
        success: true,
        childWorkflowName: 'Child',
        childWorkflowId: 'wf-child',
        result: { token: resolved },
        childTraceSpans: [
          {
            id: 'span-1',
            name: 'API',
            type: 'api',
            input: { authorization: `Bearer ${resolved}` },
          },
        ],
      }
    })

    const result = await runWorkflowTool(
      { workflowId: 'wf-child', _context: { workspaceId: 'ws-1', userId: 'user-1' } },
      {
        environmentVariables: { CHILD_API_KEY: CHILD_SECRET },
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(JSON.stringify(result.output)).toContain(CHILD_SECRET)

    const projected = projectToolResultForCopilot(result as ToolExecutionResult, registry)
    expect(JSON.stringify(projected)).not.toContain(CHILD_SECRET)
    expect(projected.output).toEqual({
      success: true,
      childWorkflowName: 'Child',
      childWorkflowId: 'wf-child',
      result: { token: '{{CHILD_API_KEY}}' },
      childTraceSpans: [
        {
          id: 'span-1',
          name: 'API',
          type: 'api',
          input: { authorization: 'Bearer {{CHILD_API_KEY}}' },
        },
      ],
    })
  })

  it('keeps a child-resolved environment secret out of a failed tool result', async () => {
    const registry = new ResolvedSecretTraceRegistry(
      [{ name: 'CHILD_API_KEY', plaintext: CHILD_SECRET, encryptedValue: CHILD_SECRET_ENCRYPTED }],
      SCOPE
    )

    mockExecute.mockImplementation(async (ctx: ExecutionContext) => {
      const resolved = resolveChildEnvReference(ctx, '{{CHILD_API_KEY}}', ['child-block', 'apiKey'])
      throw new Error(`Upstream rejected credential ${String(resolved)}`)
    })

    const result = await runWorkflowTool(
      { workflowId: 'wf-child', _context: { workspaceId: 'ws-1', userId: 'user-1' } },
      {
        environmentVariables: { CHILD_API_KEY: CHILD_SECRET },
        resolvedSecretTraceRegistry: registry,
      }
    )

    const projected = projectToolResultForCopilot(result as ToolExecutionResult, registry)
    expect(JSON.stringify(projected)).not.toContain(CHILD_SECRET)
    expect(projected.error).toContain('{{CHILD_API_KEY}}')
  })

  it('leaves an unrelated configured secret inert in the agent-visible tool result', async () => {
    const registry = new ResolvedSecretTraceRegistry(
      [
        {
          name: 'CHILD_API_KEY',
          plaintext: CHILD_SECRET,
          encryptedValue: CHILD_SECRET_ENCRYPTED,
        },
      ],
      SCOPE
    )

    mockExecute.mockResolvedValue({ success: true, result: { note: 'no secret here' } })

    const result = await runWorkflowTool(
      { workflowId: 'wf-child', _context: { workspaceId: 'ws-1', userId: 'user-1' } },
      {
        environmentVariables: { CHILD_API_KEY: CHILD_SECRET },
        resolvedSecretTraceRegistry: registry,
      }
    )

    const projected = projectToolResultForCopilot(result as ToolExecutionResult, registry)
    expect(projected.output).toEqual({ success: true, result: { note: 'no secret here' } })
  })

  it('cannot redact a child-resolved value below the substitutable literal length', async () => {
    const registry = new ResolvedSecretTraceRegistry(
      [{ name: 'SHORT_KEY', plaintext: SHORT_SECRET, encryptedValue: SHORT_SECRET_ENCRYPTED }],
      SCOPE
    )

    mockExecute.mockImplementation(async (ctx: ExecutionContext) => {
      const resolved = resolveChildEnvReference(ctx, '{{SHORT_KEY}}', ['child-block', 'apiKey'])
      return { success: true, result: { token: resolved } }
    })

    const result = await runWorkflowTool(
      { workflowId: 'wf-child', _context: { workspaceId: 'ws-1', userId: 'user-1' } },
      { environmentVariables: { SHORT_KEY: SHORT_SECRET }, resolvedSecretTraceRegistry: registry }
    )

    const projected = projectToolResultForCopilot(result as ToolExecutionResult, registry)
    expect(JSON.stringify(projected)).toContain(SHORT_SECRET)
  })
})
