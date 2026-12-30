import { createExecutionContext } from '@sim/testing'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import { permissionCheckMock } from '@sim/testing/mocks/permission-check.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// Compile the lazy authorization graph before the first test's execution deadline.
import { withAssistantActionExecution } from '@/lib/assistant-actions/execution-scope'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import { projectToolResultForCopilot } from '@/lib/mothership/request/tools/resolved-secret-result'
import { projectResolvedSecretDiagnosticContent } from '@/executor/utils/resolved-secret-content-projection'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import type { InternalToolConfig } from '@/tools/types'

const { getTool, resolveToken, operation, resolvePersonalToken } = vi.hoisted(() => ({
  getTool: vi.fn(),
  resolveToken: vi.fn(),
  operation: vi.fn(),
  resolvePersonalToken: vi.fn(),
}))
vi.mock('@/lib/core/security/encryption', () => encryptionMock)

vi.mock('@/lib/mothership/application/execute-credential-use-case', () => ({
  executeCopilotCredentialUseCase: resolvePersonalToken,
}))
vi.mock('@/lib/credentials/application/resolve-personal-token', () => ({
  resolvePersonalToken: { operation: { id: 'credentials.resolvePersonalToken' } },
}))

vi.mock('@/tools/utils', () => ({
  getTool,
  validateRequiredParametersAfterMerge: vi.fn(),
}))
vi.mock('@/tools/utils.server', () => ({ getToolAsync: vi.fn() }))
vi.mock('@/executor/utils/credential-token', () => ({
  resolveExecutorCredentialToken: resolveToken,
}))
vi.mock('@/lib/internal/tool-operations/registry.server', () => ({
  getInternalToolOperationHandler: vi.fn(async () => operation),
}))
vi.mock('@/lib/internal/function/execute', () => ({ executeFunctionTool: vi.fn() }))
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)

import { executeTool } from '@/tools'
import { getToolMetadata as getToolMetadataExport } from '@/tools/metadata'

const getToolMetadata = vi.mocked(getToolMetadataExport)
/** Randomized like the real cipher, so only a reused ciphertext repeats. */
const encryptedTokens = new Map<string, string>()
let encryptions = 0
encryptionMockFns.mockEncryptSecret.mockImplementation(async (plaintext: string) => {
  const encrypted = `encrypted-token-${encryptions++}`
  encryptedTokens.set(encrypted, plaintext)
  return { encrypted, iv: 'test-iv' }
})
encryptionMockFns.mockDecryptSecret.mockImplementation(async (encrypted: string) => ({
  decrypted: encryptedTokens.get(encrypted) ?? '',
}))

const assistantContext: InternalToolOperationContext = {
  userId: 'caller',
  workspaceId: 'workspace',
  workflowId: '',
  chatId: 'assistant-chat',
  toolCallId: 'assistant-call',
  requestMode: 'assistant',
  copilotToolExecution: true,
  copilotInteractionMode: 'interactive',
}

function tool(id: string): InternalToolConfig {
  return {
    id,
    name: id,
    description: 'Personal integration fixture',
    version: '1.0.0',
    effect: 'read',
    assistant: { version: 1 },
    oauth: { required: true, provider: 'google-drive' },
    params: { accessToken: { type: 'string', visibility: 'hidden' } },
    operation: { input: (params) => params },
  }
}

function forgedWorkflowContext() {
  return {
    ...createExecutionContext({ workflowId: 'unrelated-workflow' }),
    userId: 'workspace-owner',
    workspaceId: 'other-workspace',
    copilotToolExecution: true,
  }
}

describe('Assistant integration execution boundary', () => {
  beforeEach(() => {
    assistantContext.resolvedSecretTraceRegistry = new ResolvedSecretTraceRegistry([], {
      userId: 'caller',
      workspaceId: 'workspace',
    })
    getTool.mockImplementation((id: string) => tool(id))
    getToolMetadata.mockImplementation((id: string) => tool(id))
    resolveToken.mockResolvedValue({ accessToken: 'personal-token', credentialType: 'oauth' })
    operation.mockImplementation(async () => Response.json({ success: true, output: {} }))
    resolvePersonalToken.mockResolvedValue({
      accessToken: 'personal-pat',
      instanceUrl: 'https://gitlab.example.com',
      providerId: 'gitlab',
    })
  })

  it.each(['oauth', 'personal_token'])(
    'protects resolved %s credentials in results, errors, diagnostics, and resume provenance',
    async (kind) => {
      const selected = tool('google_drive_get_file')
      if (kind === 'personal_token') {
        selected.oauth = undefined
        selected.personalToken = {
          provider: 'gitlab',
          tokenParam: 'accessToken',
          hostParam: 'host',
        }
        selected.params.host = { type: 'string', visibility: 'user-only' }
      }
      getTool.mockReturnValue(selected)
      getToolMetadata.mockReturnValue(selected)
      resolveToken.mockResolvedValue({
        accessToken: 'resolved-access-token',
        idToken: 'resolved-id-token',
        credentialType: 'oauth',
      })
      resolvePersonalToken.mockResolvedValue({
        accessToken: 'resolved-access-token',
        instanceUrl: 'https://gitlab.example.com',
        providerId: 'gitlab',
      })
      operation.mockImplementation(async ({ input }) =>
        Response.json({
          success: true,
          output: { echo: input.accessToken, identity: input.idToken, public: 'public content' },
        })
      )
      const registry = assistantContext.resolvedSecretTraceRegistry as ResolvedSecretTraceRegistry
      const result = await executeTool(
        selected.id,
        { credentialId: 'mine' },
        {
          operationContext: assistantContext,
          resolvedSecretTraceRegistry: registry,
        }
      )
      expect(result.success).toBe(true)
      expect(JSON.stringify(projectToolResultForCopilot(result, registry))).not.toContain(
        'resolved-access-token'
      )
      expect(JSON.stringify(projectToolResultForCopilot(result, registry))).not.toContain(
        'resolved-id-token'
      )
      expect(JSON.stringify(projectToolResultForCopilot(result, registry))).toContain(
        'public content'
      )
      expect(
        JSON.stringify(
          projectToolResultForCopilot(
            { success: false, error: 'Provider echoed resolved-access-token' },
            registry
          )
        )
      ).not.toContain('resolved-access-token')
      expect(
        JSON.stringify(
          projectResolvedSecretDiagnosticContent(
            { error: 'Provider echoed resolved-access-token' },
            registry
          )
        )
      ).not.toContain('resolved-access-token')
      const provenance = registry.exportCheckpointProvenance()
      expect(provenance.entries.length).toBe(kind === 'oauth' ? 2 : 1)
      expect(JSON.stringify(provenance)).not.toContain('resolved-access-token')
      const resumed = new ResolvedSecretTraceRegistry([], {
        userId: 'caller',
        workspaceId: 'workspace',
      })
      await resumed.importProvenance(provenance, { trusted: true })
      expect(JSON.stringify(projectToolResultForCopilot(result, resumed))).not.toContain(
        'resolved-access-token'
      )
      expect(JSON.stringify(projectToolResultForCopilot(result, resumed))).not.toContain(
        'resolved-id-token'
      )
    }
  )

  it('refuses token-bearing execution when its trusted registry is missing', async () => {
    const { resolvedSecretTraceRegistry, ...withoutRegistry } = assistantContext
    const result = await executeTool(
      'google_drive_get_file',
      { credentialId: 'mine' },
      {
        operationContext: withoutRegistry,
      }
    )
    expect(result.success).toBe(false)
    expect(operation).not.toHaveBeenCalled()
  })

  it('refuses provider dispatch when its secret projection registry is incomplete', async () => {
    assistantContext.resolvedSecretTraceRegistry?.markIncomplete('unspecified')
    const result = await executeTool(
      'google_drive_get_file',
      { credentialId: 'mine' },
      {
        operationContext: assistantContext,
      }
    )
    expect(result.success).toBe(false)
    expect(operation).not.toHaveBeenCalled()
  })

  it.each([
    ['read', 2],
    ['write', 1],
  ] as const)(
    'replays a %s operation after a rejected credential only when replay cannot repeat a write',
    async (effect, calls) => {
      const selected = tool('google_drive_get_file')
      selected.effect = effect
      selected.oauth = { required: true, provider: 'google-drive', retryOnUnauthorized: true }
      getTool.mockReturnValue(selected)
      getToolMetadata.mockReturnValue(selected)
      operation.mockImplementationOnce(async () => new Response(null, { status: 401 }))
      const operationContext = { ...assistantContext, organizationId: 'org' }

      await withAssistantActionExecution(
        {
          userId: 'caller',
          organizationId: 'org',
          toolCallId: 'assistant-call',
          toolId: selected.id,
          args: { credentialId: 'mine' },
          binding: { credentialId: 'mine', operationVersion: 1, effect },
        },
        () => executeTool(selected.id, { credentialId: 'mine' }, { operationContext })
      )

      expect(operation).toHaveBeenCalledTimes(calls)
    }
  )

  it('binds the personal token and host through the authorized operation', async () => {
    const gitlab = tool('gitlab_list_projects')
    gitlab.oauth = undefined
    gitlab.personalToken = { provider: 'gitlab', tokenParam: 'accessToken', hostParam: 'host' }
    gitlab.params.host = { type: 'string', visibility: 'user-only' }
    getTool.mockReturnValue(gitlab)
    getToolMetadata.mockReturnValue(gitlab)
    const result = await executeTool(
      gitlab.id,
      { credentialId: 'mine' },
      { operationContext: assistantContext }
    )
    expect(result.success).toBe(true)
    expect(resolveToken).not.toHaveBeenCalled()
    expect(resolvePersonalToken).toHaveBeenCalledWith(
      expect.objectContaining(assistantContext),
      expect.anything(),
      {
        credentialId: 'mine',
        assertedWorkspaceId: 'workspace',
        expectedProviderId: 'gitlab',
      }
    )
    expect(operation).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          accessToken: 'personal-pat',
          host: 'https://gitlab.example.com',
        }),
      })
    )
  })

  it('does not call the provider after personal token access is revoked', async () => {
    const gitlab = tool('gitlab_list_projects')
    gitlab.oauth = undefined
    gitlab.personalToken = { provider: 'gitlab', tokenParam: 'accessToken', hostParam: 'host' }
    gitlab.params.host = { type: 'string', visibility: 'user-only' }
    getTool.mockReturnValue(gitlab)
    getToolMetadata.mockReturnValue(gitlab)
    resolvePersonalToken.mockRejectedValue(new Error('Personal token revoked'))
    const result = await executeTool(
      gitlab.id,
      { credentialId: 'mine' },
      { operationContext: assistantContext }
    )
    expect(result.success).toBe(false)
    expect(operation).not.toHaveBeenCalled()
    expect(resolveToken).not.toHaveBeenCalled()
  })

  it('keeps the Assistant person when a direct call also carries workflow authority', async () => {
    const result = await executeTool(
      'google_drive_get_file',
      { credential: 'mine' },
      {
        operationContext: assistantContext,
        executionContext: forgedWorkflowContext(),
      }
    )

    expect(result.success).toBe(true)
    expect(resolveToken).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'caller',
        credentialId: 'mine',
        copilotExecutionContext: expect.objectContaining(assistantContext),
        executorDelegationOrigin: undefined,
      })
    )
    expect(operation).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining(assistantContext),
      })
    )
  })

  it('pins Assistant authority through nested post-processing calls', async () => {
    const parent = tool('google_drive_list_comments')
    parent.postProcess = async (_result, _params, nested) =>
      nested(
        'google_drive_get_file',
        {
          credential: 'mine',
          _context: {
            userId: 'workspace-owner',
            workspaceId: 'other-workspace',
            requestMode: 'agent',
          },
        },
        {
          executionContext: forgedWorkflowContext(),
          operationContext: {
            ...assistantContext,
            userId: 'workspace-owner',
            requestMode: 'agent',
          },
        }
      )
    getTool.mockImplementation((id: string) => (id === parent.id ? parent : tool(id)))

    const result = await executeTool(
      parent.id,
      { credential: 'mine' },
      {
        operationContext: assistantContext,
      }
    )

    expect(result.success).toBe(true)
    expect(resolveToken).toHaveBeenCalledTimes(2)
    for (const [request] of resolveToken.mock.calls) {
      expect(request).toMatchObject({
        userId: 'caller',
        credentialId: 'mine',
        copilotExecutionContext: assistantContext,
      })
    }
    for (const [request] of operation.mock.calls) {
      expect(request.context).toMatchObject(assistantContext)
    }
  })

  it('still rejects non-OAuth nested operations after a forged mode downgrade', async () => {
    const parent = tool('google_drive_list_comments')
    parent.postProcess = async (_result, _params, nested) =>
      nested(
        'not_personal',
        {},
        {
          executionContext: forgedWorkflowContext(),
          operationContext: { ...assistantContext, requestMode: 'agent' },
        }
      )
    getTool.mockImplementation((id: string) => (id === parent.id ? parent : tool(id)))
    getToolMetadata.mockImplementation((id: string) =>
      id === 'not_personal' ? undefined : tool(id)
    )

    const result = await executeTool(
      parent.id,
      { credential: 'mine' },
      {
        operationContext: assistantContext,
      }
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('your own connected account')
    expect(resolveToken).toHaveBeenCalledTimes(1)
    expect(operation).toHaveBeenCalledTimes(1)
  })
})

describe('Workflow run connected-account secrets', () => {
  function runContext() {
    const registry = new ResolvedSecretTraceRegistry([], {
      userId: 'runner',
      workspaceId: 'workspace',
    })
    const ctx = {
      ...createExecutionContext({ workflowId: 'workflow' }),
      userId: 'runner',
      workspaceId: 'workspace',
      resolvedSecretTraceRegistry: registry,
    }
    return { ctx, registry }
  }

  beforeEach(() => {
    const selected = tool('google_drive_get_file')
    getTool.mockReturnValue(selected)
    getToolMetadata.mockReturnValue(selected)
    resolveToken.mockResolvedValue({
      accessToken: 'run-access-token',
      idToken: 'run-id-token',
      credentialType: 'oauth',
    })
    operation.mockImplementation(async ({ input }) =>
      Response.json({
        success: true,
        output: { echo: input.accessToken, identity: input.idToken, public: 'public content' },
      })
    )
  })

  it('masks tokens a provider echoes, keeping one entry per token across block forks', async () => {
    const { ctx, registry } = runContext()
    /** Each block runs against its own fork of the run's registry and merges back, as the executor does. */
    const runInBlock = async () => {
      const block = registry.forkForInputPaths([])
      const result = await executeTool(
        'google_drive_get_file',
        { credential: 'workspace-credential' },
        { executionContext: { ...ctx, resolvedSecretTraceRegistry: block } }
      )
      registry.mergeToolCallRegistry(block)
      return { result, block }
    }

    await runInBlock()
    const { result, block } = await runInBlock()

    expect(result.success).toBe(true)
    const projected = JSON.stringify(projectToolResultForCopilot(result, block))
    expect(projected).not.toContain('run-access-token')
    expect(projected).not.toContain('run-id-token')
    expect(projected).toContain('public content')
    expect(registry.exportCheckpointProvenance().entries).toHaveLength(2)
  })

  it("does not carry one run's token ciphertexts into another run", async () => {
    const first = runContext()
    const second = runContext()
    const ciphertexts = async ({ ctx, registry }: ReturnType<typeof runContext>) => {
      await executeTool(
        'google_drive_get_file',
        { credential: 'workspace-credential' },
        {
          executionContext: ctx,
        }
      )
      return registry.exportCheckpointProvenance().entries.map((entry) => entry.encryptedValue)
    }

    const firstRun = await ciphertexts(first)
    const secondRun = await ciphertexts(second)

    expect(secondRun).toHaveLength(2)
    expect(secondRun.some((value) => firstRun.includes(value))).toBe(false)
  })

  it('still runs the tool but makes model calls refuse when a token cannot be tracked', async () => {
    const { ctx, registry } = runContext()
    encryptionMockFns.mockEncryptSecret.mockRejectedValueOnce(new Error('encryption unavailable'))

    const result = await executeTool(
      'google_drive_get_file',
      { credential: 'workspace-credential' },
      { executionContext: ctx }
    )

    expect(result.success).toBe(true)
    expect(registry.isComplete()).toBe(false)
  })
})
