import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  mothershipEnvironmentContextMock,
  mothershipEnvironmentContextMockFns,
} from '@sim/testing/mocks/mothership-environment-context.mock'
import {
  mothershipWorkspaceTargetMock,
  mothershipWorkspaceTargetMockFns,
} from '@sim/testing/mocks/mothership-workspace-target.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE } from '@/lib/mothership/application/errors'
import { getBlockTypesByToolName } from '@/blocks/registry'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const { getToolEntry, isKnownTool, isSimExecuted, isClientExecuted } = vi.hoisted(() => ({
  getToolEntry: vi.fn(),
  isKnownTool: vi.fn(),
  isSimExecuted: vi.fn(),
  isClientExecuted: vi.fn(),
}))

const { recordSecretUsage } = vi.hoisted(() => ({
  recordSecretUsage: vi.fn(),
}))

vi.mock('@/lib/mothership/application/workspace-target', () => mothershipWorkspaceTargetMock)
vi.mock('@/lib/mothership/environment-context', () => mothershipEnvironmentContextMock)
vi.mock('./router', () => ({
  getToolEntry,
  isKnownTool,
  isSimExecuted,
  isClientExecuted,
}))

vi.mock('@/tools', () => toolsMock)
vi.mock('@/lib/secrets/usage/record', () => ({ recordSecretUsage }))

import { clearHandlers, executeTool, registerHandler } from './executor'

const executeAppTool = toolsMockFns.mockExecuteTool
const targets = {
  resolve: mothershipWorkspaceTargetMockFns.mockResolveInvocationWorkspace,
  environment: mothershipEnvironmentContextMockFns.mockPrepareCopilotEnvironmentContext,
}
targets.environment.mockResolvedValue({ resolvedSecretTraceRegistry: undefined })

const toolExecutorLogger = getMockLogger('ToolExecutor')

describe('copilot tool executor fallback', () => {
  beforeEach(() => {
    clearHandlers()
    getToolEntry.mockReturnValue(undefined)
  })

  it.each(['run_workflow', 'unknown_tool'])(
    'refuses %s in Assistant even for an admin and forged handler',
    async (toolId) => {
      isKnownTool.mockReturnValue(true)
      isSimExecuted.mockReturnValue(true)
      const handler = vi.fn()
      registerHandler(toolId, handler)
      const result = await executeTool(
        toolId,
        {},
        {
          userId: 'person',
          workspaceId: 'workspace',
          workflowId: '',
          userPermission: 'admin',
          requestMode: 'assistant',
        }
      )
      expect(result.success).toBe(false)
      expect(handler).not.toHaveBeenCalled()
      expect(executeAppTool).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['organization', 'call_integration_tool'],
    ['workspace', 'gmail_send'],
  ])('rejects %s Search Assistant integration calls to %s', async (scope, toolId) => {
    isKnownTool.mockReturnValue(false)
    isClientExecuted.mockReturnValue(false)
    const handler = vi.fn()
    registerHandler(toolId, handler)
    const result = await executeTool(
      toolId,
      { credentialId: 'own', toolId: 'gmail_send', arguments: { credentialId: 'own' } },
      {
        userId: 'person',
        ...(scope === 'organization' ? { organizationId: 'org' } : { workspaceId: 'workspace' }),
        requestMode: 'assistant',
        copilotToolExecution: true,
        chatId: 'chat',
        toolCallId: 'call',
      }
    )
    expect(result).toEqual({
      success: false,
      error: 'This operation is not available in Search Assistant.',
    })
    expect(handler).not.toHaveBeenCalled()
    expect(executeAppTool).not.toHaveBeenCalled()
    expect(targets.resolve).not.toHaveBeenCalled()
  })

  it.each(['run_function', 'mcp_remote_tool'])(
    'keeps %s outside organization Assistant',
    async (toolId) => {
      const result = await executeTool(
        toolId,
        {},
        { userId: 'person', workflowId: '', organizationId: 'org', requestMode: 'assistant' }
      )
      expect(result.success).toBe(false)
      expect(executeAppTool).not.toHaveBeenCalled()
    }
  )

  it.each([{ organizationId: 'org-1' }, { workspaceId: 'workspace-1' }])(
    'rejects the retired inventory tool before dispatch for %j',
    async (scope) => {
      const handler = vi.fn()
      registerHandler('list_integrations', handler)
      const result = await executeTool(
        'list_integrations',
        {},
        {
          userId: 'user-1',
          requestMode: 'assistant',
          ...scope,
        }
      )
      expect(result.success).toBe(false)
      expect(handler).not.toHaveBeenCalled()
      expect(executeAppTool).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['run_workflow', undefined],
    ['gmail_send', undefined],
    ['search_workspace', 'workspace-1'],
  ])('refuses organization authority for %s in workspace %s', async (toolId, workspaceId) => {
    const handler = vi.fn()
    registerHandler(toolId, handler)
    expect(
      (await executeTool(toolId, {}, { userId: 'user-1', organizationId: 'org-1', workspaceId }))
        .success
    ).toBe(false)
    expect(handler).not.toHaveBeenCalled()
    expect(executeAppTool).not.toHaveBeenCalled()
  })

  it('enforces catalog-required permissions before dispatch and fails closed when absent', async () => {
    getToolEntry.mockReturnValue({ requiredPermission: 'write' })
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(true)
    isClientExecuted.mockReturnValue(false)
    const handler = vi.fn().mockResolvedValue({ success: true })
    registerHandler('run_function', handler)

    await expect(
      executeTool('run_function', { code: 'return 1' }, { userId: 'user-1', workflowId: '' })
    ).resolves.toEqual({
      success: false,
      error: "Permission denied: run_function requires write access. You have 'none' permission.",
    })
    await expect(
      executeTool(
        'run_function',
        { code: 'return 1' },
        { userId: 'user-1', workflowId: '', userPermission: 'read' }
      )
    ).resolves.toEqual({
      success: false,
      error: "Permission denied: run_function requires write access. You have 'read' permission.",
    })
    expect(handler).not.toHaveBeenCalled()
  })

  it('keeps display activity out of native execution parameters', async () => {
    getToolEntry.mockReturnValue({ requiredPermission: 'write' })
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(true)
    isClientExecuted.mockReturnValue(false)
    const handler = vi.fn().mockResolvedValue({ success: true })
    registerHandler('run_function', handler)
    const context = { userId: 'user-1', workflowId: '', userPermission: 'write' as const }
    await executeTool(
      'run_function',
      {
        activity: { id: 'inputs', title: 'Checking inputs', completedTitle: 'Checked inputs' },
        code: 'return 1',
        arguments: { activity: 'business input' },
      },
      context
    )
    expect(handler).toHaveBeenCalledWith(
      { code: 'return 1', arguments: { activity: 'business input' } },
      context
    )
  })

  it('logs the class of a registered handler failure, never its message', async () => {
    const secret = 'mounted-secret-value'
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: secret, encryptedValue: 'encrypted-secret' },
    ])
    registry.recordResolved('API_KEY', secret, { propagated: true })
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(true)
    isClientExecuted.mockReturnValue(false)
    registerHandler('throwing_tool', async () => {
      throw new OrchestrationError('validation', `Provider reflected ${secret}`)
    })

    await expect(
      executeTool(
        'throwing_tool',
        {},
        {
          userId: 'user-1',
          workflowId: '',
          resolvedSecretTraceRegistry: registry,
        }
      )
    ).resolves.toEqual({ success: false, error: `Provider reflected ${secret}` })

    expect(toolExecutorLogger?.error).toHaveBeenCalledWith('Tool execution failed', {
      toolId: 'throwing_tool',
      error: expect.objectContaining({ name: 'OrchestrationError', code: 'validation' }),
      abortSignalAborted: false,
    })
    expect(JSON.stringify(vi.mocked(toolExecutorLogger?.error).mock.calls)).not.toContain(
      'Provider reflected'
    )
  })

  it('falls back to app tool executor for dynamic sim tools', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValue({ success: true, output: { emails: [] } })

    const result = await executeTool(
      'gmail_read',
      { maxResults: 10, credentialId: 'cred-123' },
      { userId: 'user-1', workflowId: 'workflow-1', workspaceId: 'ws-1', chatId: 'chat-1' }
    )

    expect(executeAppTool).toHaveBeenCalledWith(
      'gmail_read',
      expect.objectContaining({
        maxResults: 10,
        credentialId: 'cred-123',
        credential: 'cred-123',
        _context: expect.objectContaining({
          userId: 'user-1',
          workflowId: 'workflow-1',
          workspaceId: 'ws-1',
          chatId: 'chat-1',
          enforceCredentialAccess: true,
        }),
      }),
      expect.objectContaining({
        operationContext: expect.objectContaining({
          userId: 'user-1',
          workflowId: 'workflow-1',
          workspaceId: 'ws-1',
        }),
      })
    )
    expect(result).toEqual({ success: true, output: { emails: [] } })
  })

  it('forwards trusted authority and cancellation to dynamic custom tools', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValue({ success: true, output: { result: 'custom output' } })
    const abortController = new AbortController()

    const result = await executeTool(
      'custom_weather-tool',
      {
        location: 'San Francisco',
        _context: { userId: 'attacker', workspaceId: 'evil-workspace' },
      },
      {
        userId: 'user-1',
        workflowId: 'workflow-1',
        workspaceId: 'ws-1',
        executionId: 'execution-1',
        abortSignal: abortController.signal,
      }
    )

    expect(executeAppTool).toHaveBeenCalledWith(
      'custom_weather-tool',
      expect.objectContaining({
        location: 'San Francisco',
        _context: expect.objectContaining({
          userId: 'user-1',
          workspaceId: 'ws-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
      }),
      expect.objectContaining({
        signal: abortController.signal,
        operationContext: expect.objectContaining({
          userId: 'user-1',
          workspaceId: 'ws-1',
          workflowId: 'workflow-1',
          executionId: 'execution-1',
        }),
      })
    )
    expect(result).toEqual({ success: true, output: { result: 'custom output' } })
  })

  it('threads billing attribution into _context for dynamic tools (MCP)', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValue({ success: true, output: {} })

    const billingAttribution = {
      actorUserId: 'user-1',
      workspaceId: 'ws-1',
      organizationId: null,
      billedAccountUserId: 'owner-1',
      billingEntity: { type: 'user', id: 'owner-1' },
      billingPeriod: { start: '2026-07-01T00:00:00.000Z', end: '2026-08-01T00:00:00.000Z' },
      payerSubscription: null,
    }

    await executeTool(
      'mcp-server-1-web_search_exa',
      { query: 'test' },
      {
        userId: 'user-1',
        workflowId: '',
        workspaceId: 'ws-1',
        billingAttribution: billingAttribution as never,
      }
    )

    expect(executeAppTool).toHaveBeenCalledWith(
      'mcp-server-1-web_search_exa',
      expect.objectContaining({
        _context: expect.objectContaining({
          userId: 'user-1',
          workspaceId: 'ws-1',
          billingAttribution,
        }),
      }),
      expect.objectContaining({
        operationContext: expect.objectContaining({
          userId: 'user-1',
          workspaceId: 'ws-1',
          billingAttribution,
        }),
      })
    )
  })

  describe('a run with no caller, such as an outside inbox sender', () => {
    const context = {
      userId: 'owner-1',
      workflowId: '',
      workspaceId: 'ws-1',
      userPermission: 'read',
      secretActorUserId: null,
      userIsActing: false,
    }

    it("cannot use an integration through the owner's connections, even to read", async () => {
      isKnownTool.mockReturnValue(false)
      isSimExecuted.mockReturnValue(false)

      const result = await executeTool('gmail_read_v2', { credentialId: 'owner-cred' }, context)

      expect(result.success).toBe(false)
      expect(executeAppTool).not.toHaveBeenCalled()
    })

    it.each([
      ['search_workspace', false],
      ['sim_cli', true],
    ])("holds Sim's own %s to what reads the workspace", async (toolId, allowed) => {
      isKnownTool.mockReturnValue(true)
      isSimExecuted.mockReturnValue(true)
      registerHandler(toolId, async () => ({ success: true }))

      expect((await executeTool(toolId, {}, context)).success).toBe(allowed)
    })
  })

  it.each([
    ['a read-only member', { userPermission: 'read', userIsActing: true }],
    ['a scheduled run', { secretActorUserId: 'user-1', userIsActing: false }],
    ['a person whose turn mounts no secrets', { secretActorUserId: null, userIsActing: true }],
  ])('keeps integration tools for %s', async (_case, authority) => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValueOnce({ success: true, output: {} })

    const result = await executeTool(
      'gmail_send_v2',
      { credentialId: 'own-credential' },
      { userId: 'user-1', workflowId: '', workspaceId: 'ws-1', ...authority }
    )

    expect(result.success).toBe(true)
  })

  it('holds app tools to the turn secret authority over a model-supplied _context', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValue({ success: true, output: {} })
    const modelContext = {
      envReferenceMode: 'explicit-and-bare',
      secretMountPolicy: { secretScope: 'all', mountedSecrets: [] },
    }
    const secretMountPolicy = { secretScope: 'selected' as const, mountedSecrets: ['SLACK_TOKEN'] }

    await executeTool(
      'a2a_send_message',
      { agentUrl: 'https://agent.example', apiKey: '{{OPENAI_API_KEY}}', _context: modelContext },
      {
        userId: 'user-1',
        workflowId: '',
        workspaceId: 'ws-1',
        secretActorUserId: null,
        userIsActing: true,
      }
    )
    await executeTool(
      'a2a_send_message',
      { agentUrl: 'https://agent.example', apiKey: '{{OPENAI_API_KEY}}', _context: modelContext },
      { userId: 'user-1', workflowId: '', workspaceId: 'ws-1', secretMountPolicy }
    )

    const [actorless, attributed] = executeAppTool.mock.calls.map(([, params]) => params._context)
    expect(actorless).toMatchObject({ envReferenceMode: 'off' })
    expect(attributed).toMatchObject({ envReferenceMode: undefined, secretMountPolicy })
  })

  it('builds app tool _context from the trusted context only, never from model arguments', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValue({ success: true, output: {} })

    await executeTool(
      'gmail_send',
      {
        to: 'a@example.com',
        _context: {
          callChain: ['workflow-a', 'workflow-a', 'workflow-a'],
          isDeployedContext: true,
          blockId: 'forged-block',
          billingAttribution: { billedAccountUserId: 'someone-else' },
        },
      },
      { userId: 'user-1', workflowId: '', workspaceId: 'ws-1' }
    )

    const [[, params]] = executeAppTool.mock.calls
    expect(params._context).not.toHaveProperty('callChain')
    expect(params._context).not.toHaveProperty('isDeployedContext')
    expect(params._context).not.toHaveProperty('blockId')
    expect(params._context).not.toHaveProperty('billingAttribution')
    expect(params._context).toMatchObject({ userId: 'user-1', workspaceId: 'ws-1' })
  })

  it('keeps a database failure out of the model and its query out of the server log', async () => {
    const queryText = 'Failed query: select "key" from "api_key" where "user_id" = $1'
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(true)
    isClientExecuted.mockReturnValue(false)
    registerHandler('throwing_tool', async () => {
      throw new Error(queryText)
    })

    const result = await executeTool(
      'throwing_tool',
      {},
      {
        userId: 'user-1',
        workflowId: '',
        workspaceId: 'ws-1',
        resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([]),
      }
    )

    expect(result).toEqual({ success: false, error: COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE })
    expect(toolExecutorLogger?.error).toHaveBeenCalledWith(
      'Tool execution failed',
      expect.objectContaining({ error: expect.objectContaining({ name: 'Error' }) })
    )
    expect(JSON.stringify(vi.mocked(toolExecutorLogger?.error).mock.calls)).not.toContain('api_key')
  })

  it('refuses a Sim block tool on the integration lane, leaving it to its dedicated tool', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    vi.mocked(getBlockTypesByToolName).mockReturnValueOnce(['function'])

    const result = await executeTool(
      'function_execute',
      { code: 'return 1', _sandboxFiles: [{ path: '/x', content: '' }] },
      { userId: 'user-1', workflowId: '', workspaceId: 'ws-1', userPermission: 'write' }
    )

    expect(result.success).toBe(false)
    expect(executeAppTool).not.toHaveBeenCalled()
  })

  it('passes trace provenance out-of-band without exposing it in app tool parameters', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    executeAppTool.mockResolvedValue({ success: true, output: { result: 'unchanged' } })
    const registry = {} as ResolvedSecretTraceRegistry

    const result = await executeTool(
      'gmail_read',
      { query: 'hello' },
      {
        userId: 'user-1',
        workflowId: 'workflow-1',
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(executeAppTool).toHaveBeenCalledWith(
      'gmail_read',
      expect.objectContaining({
        query: 'hello',
        _context: expect.not.objectContaining({ resolvedSecretTraceRegistry: expect.anything() }),
      }),
      expect.objectContaining({
        resolvedSecretTraceRegistry: registry,
        operationContext: expect.objectContaining({
          userId: 'user-1',
          workflowId: 'workflow-1',
          resolvedSecretTraceRegistry: registry,
        }),
      })
    )
    const appParams = executeAppTool.mock.calls[0]?.[1]
    expect(JSON.stringify(appParams)).not.toContain('resolvedSecretTraceRegistry')
    expect(result).toEqual({ success: true, output: { result: 'unchanged' } })
  })

  it('uses the registered handler for client-routed tools when running headless (Mothership block)', async () => {
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(false)
    isClientExecuted.mockReturnValue(true)

    const runWorkflowHandler = vi.fn().mockResolvedValue({ success: true, output: { ran: true } })
    registerHandler('run_workflow', runWorkflowHandler)

    const context = {
      userId: 'user-1',
      workflowId: 'workflow-1',
      workspaceId: 'ws-1',
      userPermission: 'write',
    }
    const result = await executeTool('run_workflow', { workflow_input: {} }, context)

    expect(runWorkflowHandler).toHaveBeenCalledWith({ workflow_input: {} }, context)
    expect(executeAppTool).not.toHaveBeenCalled()
    expect(result).toEqual({ success: true, output: { ran: true } })
  })

  /**
   * `run_workflow` carries no catalog permission — the browser path authorizes it through the
   * workflow APIs against the caller's own session. The headless fallback has no session, so
   * without a bar of its own a deliberately capped run (an unattributed inbox message) would
   * still execute workflows under the principal it was capped away from.
   */
  it.each([['read'], [undefined]] as const)(
    'refuses the headless client fallback for a %s permission',
    async (userPermission) => {
      isKnownTool.mockReturnValue(true)
      isSimExecuted.mockReturnValue(false)
      isClientExecuted.mockReturnValue(true)

      const runWorkflowHandler = vi.fn().mockResolvedValue({ success: true })
      registerHandler('run_workflow', runWorkflowHandler)

      const result = await executeTool(
        'run_workflow',
        { workflow_input: {} },
        { userId: 'user-1', workflowId: 'workflow-1', workspaceId: 'ws-1', userPermission }
      )

      expect(result.success).toBe(false)
      expect(result.error).toContain('requires write access')
      expect(runWorkflowHandler).not.toHaveBeenCalled()
      expect(executeAppTool).not.toHaveBeenCalled()
    }
  )

  /**
   * An integration tool resolves `{{SECRET}}` into its user-only params, which is a real use
   * of a workspace secret. This is the branch that carries it — a gateway call the worker resolves to
   * `slack_send` is not in the copilot catalog, so it lands here rather than on a handler.
   */
  it('records the secrets an integration tool call resolved', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'SLACK_TOKEN', plaintext: 'xoxb-value', encryptedValue: 'enc', scope: 'workspace' },
    ])
    registry.recordResolved('SLACK_TOKEN', 'xoxb-value')
    executeAppTool.mockResolvedValue({ success: true })

    await executeTool(
      'slack_send',
      { token: '{{SLACK_TOKEN}}' },
      {
        userId: 'user-1',
        workflowId: '',
        workspaceId: 'ws-1',
        copilotToolExecution: true,
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(recordSecretUsage).toHaveBeenCalledWith(
      [{ name: 'SLACK_TOKEN', scope: 'workspace', ownerUserId: null }],
      {
        workspaceId: 'ws-1',
        source: 'copilot',
        actorUserId: 'user-1',
        trigger: 'copilot',
      }
    )
  })

  /** A failed call still resolved the secret, so the trail must not lose it. */
  it('records usage even when the integration tool throws', async () => {
    isKnownTool.mockReturnValue(false)
    isSimExecuted.mockReturnValue(false)
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'SLACK_TOKEN', plaintext: 'xoxb-value', encryptedValue: 'enc', scope: 'workspace' },
    ])
    registry.recordResolved('SLACK_TOKEN', 'xoxb-value')
    executeAppTool.mockRejectedValue(new Error('provider rejected the call'))

    await expect(
      executeTool(
        'slack_send',
        {},
        {
          userId: 'user-1',
          workflowId: '',
          workspaceId: 'ws-1',
          resolvedSecretTraceRegistry: registry,
        }
      )
    ).rejects.toThrow('provider rejected the call')

    expect(recordSecretUsage).toHaveBeenCalledTimes(1)
  })

  /**
   * `function_execute` records its own mounted secrets in the copilot handler. If it also
   * recorded here, every Sim agent code run would count each secret twice.
   */
  it('does not record from the handler branch, which owns its own accounting', async () => {
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(true)
    isClientExecuted.mockReturnValue(false)
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'API_KEY', plaintext: 'a-value', encryptedValue: 'enc', scope: 'workspace' },
    ])
    registry.recordResolved('API_KEY', 'a-value')
    registerHandler('function_execute', async () => ({ success: true }))

    await executeTool(
      'function_execute',
      { code: 'return 1' },
      {
        userId: 'user-1',
        workflowId: '',
        workspaceId: 'ws-1',
        resolvedSecretTraceRegistry: registry,
      }
    )

    expect(recordSecretUsage).not.toHaveBeenCalled()
  })
})

describe('organization direct tool targets', () => {
  beforeEach(() => {
    clearHandlers()
    getToolEntry.mockReturnValue({ requiredPermission: 'write' })
    isKnownTool.mockReturnValue(true)
    isSimExecuted.mockReturnValue(true)
    isClientExecuted.mockReturnValue(false)
    targets.resolve.mockResolvedValue({ workspaceId: 'selected', permission: 'write' })
    targets.environment.mockImplementation(async () => ({
      resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([], {
        userId: 'actor',
        workspaceId: 'selected',
      }),
    }))
  })
  it('separates the invocation target from provider-owned workspace arguments and retains org billing', async () => {
    const handler = vi.fn().mockResolvedValue({ success: true })
    registerHandler('provider_operation', handler)
    const registry = new ResolvedSecretTraceRegistry([], { userId: 'actor' })
    const result = await executeTool(
      'provider_operation',
      { workspaceId: 'provider-owned-id' },
      {
        userId: 'actor',
        workflowId: '',
        organizationId: 'org',
        chatId: 'chat',
        requestMode: 'agent',
        targetWorkspaceId: 'selected',
        resolvedSecretTraceRegistry: registry,
      }
    )
    expect(result.success).toBe(true)
    expect(handler).toHaveBeenCalledWith(
      { workspaceId: 'provider-owned-id' },
      expect.objectContaining({
        workspaceId: 'selected',
        organizationId: undefined,
        chatOrganizationId: 'org',
        userPermission: 'write',
      })
    )
    expect(targets.resolve).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org', chatId: 'chat' }),
      'selected'
    )
    expect(registry.isComplete()).toBe(true)
  })
  it('never makes the stand-in of a run with no caller its secret actor in the target', async () => {
    getToolEntry.mockReturnValue(undefined)
    const handler = vi.fn().mockResolvedValue({ success: true })
    registerHandler('provider_operation', handler)
    registerHandler('dashboards', handler)
    const context = {
      userId: 'stand-in',
      workflowId: '',
      organizationId: 'org',
      chatId: 'chat',
      requestMode: 'agent',
      targetWorkspaceId: 'selected',
      secretActorUserId: null,
      userIsActing: false,
    }

    expect((await executeTool('provider_operation', {}, context)).success).toBe(false)
    expect(targets.environment).not.toHaveBeenCalled()

    await executeTool('dashboards', {}, context)
    expect(handler).toHaveBeenCalledExactlyOnceWith(
      {},
      expect.objectContaining({ workspaceId: 'selected', secretActorUserId: null })
    )
  })
  it('keeps a workspace run’s cap when it names its own workspace as the target', async () => {
    const handler = vi.fn().mockResolvedValue({ success: true })
    registerHandler('provider_operation', handler)
    const result = await executeTool(
      'provider_operation',
      {},
      {
        userId: 'owner',
        workflowId: '',
        workspaceId: 'selected',
        chatId: 'chat',
        requestMode: 'agent',
        targetWorkspaceId: 'selected',
        userPermission: 'read',
      }
    )
    expect(result).toEqual({
      success: false,
      error:
        "Permission denied: provider_operation requires write access. You have 'read' permission.",
    })
    expect(handler).not.toHaveBeenCalled()
  })
  it('stamps returned organization resources with the actual authorized target', async () => {
    registerHandler(
      'provider_operation',
      vi.fn().mockResolvedValue({
        success: true,
        resources: [{ type: 'workflow', id: 'workflow', title: 'Edited', workspaceId: 'forged' }],
      })
    )
    const result = await executeTool(
      'provider_operation',
      {},
      {
        userId: 'actor',
        workflowId: '',
        organizationId: 'org',
        chatId: 'chat',
        requestMode: 'agent',
        targetWorkspaceId: 'selected',
      }
    )
    expect(result.resources).toEqual([
      { type: 'workflow', id: 'workflow', title: 'Edited', workspaceId: 'selected' },
    ])
  })
  it('denies removed target access before environment resolution or provider dispatch', async () => {
    targets.resolve.mockRejectedValue(new OrchestrationError('forbidden', 'Target access revoked'))
    const handler = vi.fn()
    registerHandler('provider_operation', handler)
    const result = await executeTool(
      'provider_operation',
      {},
      {
        userId: 'actor',
        workflowId: '',
        organizationId: 'org',
        chatId: 'chat',
        requestMode: 'agent',
        targetWorkspaceId: 'selected',
      }
    )
    expect(result).toMatchObject({ success: false, error: 'Target access revoked' })
    expect(targets.environment).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })
  it('keeps a database failure resolving the target out of the model', async () => {
    targets.environment.mockRejectedValue(
      new Error('Failed query: select "value" from "environment" where "user_id" = $1')
    )
    const handler = vi.fn()
    registerHandler('provider_operation', handler)
    const result = await executeTool(
      'provider_operation',
      {},
      {
        userId: 'actor',
        workflowId: '',
        organizationId: 'org',
        chatId: 'chat',
        requestMode: 'agent',
        targetWorkspaceId: 'selected',
      }
    )
    expect(result).toEqual({ success: false, error: COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE })
    expect(handler).not.toHaveBeenCalled()
  })
  it('routes organization code with its trusted scope for Generic Secrets', async () => {
    getToolEntry.mockReturnValue(undefined)
    const handler = vi.fn().mockResolvedValue({ success: true })
    registerHandler('run_code', handler)
    await executeTool(
      'run_code',
      { code: 'print(1)' },
      {
        userId: 'actor',
        workflowId: '',
        organizationId: 'org',
        chatId: 'chat',
        requestMode: 'agent',
      }
    )
    expect(handler).toHaveBeenCalledWith(
      { code: 'print(1)' },
      expect.objectContaining({
        organizationId: 'org',
        requestMode: 'agent',
        userId: 'actor',
      })
    )
    expect(targets.environment).not.toHaveBeenCalled()
  })
})
