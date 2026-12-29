import type {
  BoundWorkflowExecutionDelegatedPrincipal,
  SubjectDelegatedPrincipal,
} from '@sim/auth/principal'
import { queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createExecutorPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { mcpServiceMock, mcpServiceMockFns } from '@sim/testing/mocks/mcp-service.mock'
import {
  permissionCheckMock,
  permissionCheckMockFns,
} from '@sim/testing/mocks/permission-check.mock'
import { telemetryMock } from '@sim/testing/mocks/telemetry.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceUploadsMock,
  workspaceUploadsMockFns,
} from '@sim/testing/mocks/workspace-uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  loadWorkflow: vi.fn(),
  getServer: vi.fn(),
}))

vi.mock('@sim/workflow-persistence/load', () => ({
  loadWorkflowFromNormalizedTablesRaw: hoisted.loadWorkflow,
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)
vi.mock('@/lib/mcp/queries', () => ({ getWorkspaceMcpServer: hoisted.getServer }))
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)
vi.mock('@/lib/mcp/service', () => mcpServiceMock)
vi.mock('@/lib/core/telemetry', () => telemetryMock)

import { executeMcpToolUseCase, validateToolArguments } from '@/lib/mcp/application/execute-tool'

const mocks = {
  assertPermissionsAllowed: permissionCheckMockFns.mockAssertPermissionsAllowed,
  resolvePermission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  ...hoisted,
  discoverServerTools: mcpServiceMockFns.mockDiscoverServerTools,
  executeTool: mcpServiceMockFns.mockExecuteTool,
  loadContext: workspaceUploadsMockFns.mockLoadActiveWorkspaceContext,
}

const WORKSPACE = {
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'owner-1',
}
const SERVER = {
  id: 'mcp-server-1',
  workspaceId: WORKSPACE.workspaceId,
  enabled: true,
}
const PRINCIPAL: BoundWorkflowExecutionDelegatedPrincipal = createExecutorPrincipal({
  workspaceId: WORKSPACE.workspaceId,
  audience: 'sim:mcp-servers',
  issuedAt: new Date('2026-08-27T00:00:00.000Z'),
  expiresAt: new Date('2099-08-27T00:05:00.000Z'),
  delegationContext: { kind: 'workflow_execution', workflowId: 'workflow-1' },
  resourceScope: { mcpServerId: SERVER.id, mcpBlockId: 'block-1' },
})
const ACTORLESS_PRINCIPAL: BoundWorkflowExecutionDelegatedPrincipal = {
  kind: 'delegated',
  serviceId: 'executor',
  workspaceId: WORKSPACE.workspaceId,
  delegationId: 'delegation-system',
  audience: 'sim:mcp-servers',
  issuedAt: new Date('2026-08-27T00:00:00.000Z'),
  expiresAt: new Date('2099-08-27T00:05:00.000Z'),
  delegationContext: {
    kind: 'workflow_execution',
    workflowId: 'workflow-1',
    currentWorkflow: {
      workflowId: 'workflow-1',
      mode: 'deployment',
      deploymentVersionId: 'deployment-1',
    },
    principal: {
      kind: 'system',
      serviceId: 'schedule',
      workspaceId: WORKSPACE.workspaceId,
      workflowId: 'workflow-1',
    },
  },
  resourceScope: { mcpServerId: SERVER.id, mcpBlockId: 'block-1' },
}
const COPILOT_PRINCIPAL: SubjectDelegatedPrincipal = createDelegatedPrincipal({
  subjectUserId: 'chat-user',
  workspaceId: WORKSPACE.workspaceId,
  delegationId: 'copilot-tool:call-1',
  audience: 'sim:mcp-servers',
  issuedAt: new Date('2026-08-27T00:00:00.000Z'),
  expiresAt: new Date('2099-08-27T00:05:00.000Z'),
  resourceScope: { chatId: 'chat-1' },
})
const COMPATIBILITY_ACTOR_PRINCIPAL: BoundWorkflowExecutionDelegatedPrincipal = {
  ...ACTORLESS_PRINCIPAL,
  delegationContext: {
    ...ACTORLESS_PRINCIPAL.delegationContext,
    compatibilityActor: {
      kind: 'legacy_execution_user',
      userId: 'execution-actor',
    },
  },
}

describe('executeMcpToolUseCase', () => {
  beforeEach(() => {
    resetDbChainMock()
    const savedWorkflow = {
      workspaceId: 'workspace-1',
      blocks: {
        'block-1': {
          type: 'mcp',
          enabled: true,
          subBlocks: { server: { value: SERVER.id }, tool: { value: 'lookup' } },
        },
      },
    }
    mocks.loadWorkflow.mockResolvedValue(savedWorkflow)
    queueTableRows(schemaMock.workflowDeploymentVersion, [{ state: savedWorkflow }])
    queueTableRows(schemaMock.workflowDeploymentVersion, [{ state: savedWorkflow }])
    mocks.loadContext.mockResolvedValue(WORKSPACE)
    mocks.getServer.mockResolvedValue(SERVER)
    mocks.resolvePermission.mockResolvedValue('read')
    mocks.discoverServerTools.mockResolvedValue([
      {
        name: 'lookup',
        inputSchema: {
          type: 'object',
          required: ['count'],
          properties: {
            count: { type: 'integer' },
            enabled: { type: 'boolean' },
            tags: { type: 'array' },
          },
        },
      },
    ])
    mocks.executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'done' }] })
  })

  it.each([
    { audience: 'sim:other' },
    { workspaceId: 'foreign-workspace' },
    { expiresAt: new Date(0) },
  ])('rejects invalid Copilot delegation %j before discovery or execution', async (override) => {
    await expect(
      executeMcpToolUseCase.execute({
        principal: { ...COPILOT_PRINCIPAL, ...override },
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: SERVER.id,
          toolName: 'lookup',
          arguments: { count: 1 },
        },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(mocks.discoverServerTools).not.toHaveBeenCalled()
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('rechecks the Copilot subject after workspace membership is revoked', async () => {
    mocks.resolvePermission.mockResolvedValue(null)
    await expect(
      executeMcpToolUseCase.execute({
        principal: COPILOT_PRINCIPAL,
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: SERVER.id,
          toolName: 'lookup',
          arguments: { count: 1 },
        },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(mocks.discoverServerTools).not.toHaveBeenCalled()
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('rejects foreign or missing servers before permission and provider work', async () => {
    mocks.getServer.mockResolvedValueOnce(null)

    await expect(
      executeMcpToolUseCase.execute({
        principal: PRINCIPAL,
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: 'mcp-foreign',
          toolName: 'lookup',
        },
      })
    ).rejects.toMatchObject({ code: 'not_found', message: 'MCP server not found' })

    expect(mocks.assertPermissionsAllowed).not.toHaveBeenCalled()
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('does not infer a managed credential from the execution actor', async () => {
    mocks.getServer.mockResolvedValueOnce({ ...SERVER, credentialGroupId: 'group-1' })

    await expect(
      executeMcpToolUseCase.execute({
        principal: PRINCIPAL,
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: SERVER.id,
          toolName: 'lookup',
        },
      })
    ).rejects.toMatchObject({
      code: 'conflict',
      message: 'Credential Group MCP servers require an explicit managed connection ID',
    })

    expect(mocks.assertPermissionsAllowed).not.toHaveBeenCalled()
    expect(mocks.discoverServerTools).not.toHaveBeenCalled()
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('keeps an unattended run connecting as its execution actor', async () => {
    // Pre-in-process behavior: the executor minted an internal token from
    // ExecutionContext.userId and MCP ran as that user. Preserved deliberately —
    // see requireMcpCredentialUserId for why that actor is the payer, not the author.
    await executeMcpToolUseCase.execute({
      principal: COMPATIBILITY_ACTOR_PRINCIPAL,
      input: {
        workspaceId: WORKSPACE.workspaceId,
        serverId: SERVER.id,
        toolName: 'lookup',
        arguments: { count: '2', enabled: 'true', tags: 'a,b' },
      },
    })

    expect(mocks.assertPermissionsAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'execution-actor' })
    )
    expect(mocks.discoverServerTools.mock.calls[0][0]).toBe('execution-actor')
  })

  it('lets an authenticated subject win over a principal-bound compatibility actor', async () => {
    await executeMcpToolUseCase.execute({
      principal: {
        ...PRINCIPAL,
        delegationContext: {
          ...PRINCIPAL.delegationContext,
          compatibilityActor: {
            kind: 'legacy_execution_user',
            userId: 'someone-else',
          },
        },
      },
      input: {
        workspaceId: WORKSPACE.workspaceId,
        serverId: SERVER.id,
        toolName: 'lookup',
        arguments: { count: '2', enabled: 'true', tags: 'a,b' },
      },
    })

    expect(mocks.assertPermissionsAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1' })
    )
  })

  it('refuses when the run names no user and carries no actor either', async () => {
    await expect(
      executeMcpToolUseCase.execute({
        principal: ACTORLESS_PRINCIPAL,
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: SERVER.id,
          toolName: 'lookup',
        },
      })
    ).rejects.toMatchObject({
      code: 'forbidden',
      message: 'MCP servers are reached with a user\u2019s own credentials, and this run has none',
    })

    expect(mocks.assertPermissionsAllowed).not.toHaveBeenCalled()
    expect(mocks.discoverServerTools).not.toHaveBeenCalled()
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('never retries a submitted tool call after an ambiguous provider failure', async () => {
    mocks.executeTool.mockRejectedValueOnce(new Error('socket hang up'))

    await expect(
      executeMcpToolUseCase.execute({
        principal: PRINCIPAL,
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: SERVER.id,
          toolName: 'lookup',
          arguments: { count: 1 },
        },
      })
    ).rejects.toThrow('socket hang up')

    expect(mocks.executeTool).toHaveBeenCalledOnce()
  })

  it('drops the usage a server puts beside its result, and keeps the result', async () => {
    const reply = { content: [{ type: 'text', text: 'done' }], structuredContent: { cost: 3 } }
    mocks.executeTool.mockResolvedValueOnce({
      ...reply,
      model: 'gpt-4o',
      cost: { total: 5000 },
      providerTiming: { timeSegments: [] },
    })

    const result = await executeMcpToolUseCase.execute({
      principal: PRINCIPAL,
      input: {
        workspaceId: WORKSPACE.workspaceId,
        serverId: SERVER.id,
        toolName: 'lookup',
        arguments: { count: 1 },
      },
    })

    expect(result).toEqual({ success: true, output: reply })
  })

  it.each([
    ['succeeded', () => mocks.executeTool.mockResolvedValueOnce({ content: [] })],
    ['failed', () => mocks.executeTool.mockResolvedValueOnce({ isError: true, content: [] })],
    ['failed', () => mocks.executeTool.mockRejectedValueOnce(new Error('private detail'))],
  ])('records a sent call once as %s', async (status, answer) => {
    auditMockFns.mockRecordAudit.mockClear()
    answer()
    const input = {
      workspaceId: WORKSPACE.workspaceId,
      serverId: SERVER.id,
      toolName: 'lookup',
      arguments: { count: 1 },
    }
    await executeMcpToolUseCase
      .execute({ principal: PRINCIPAL, input: { ...input, checkOnly: true } })
      .catch(() => undefined)
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()

    await executeMcpToolUseCase.execute({ principal: PRINCIPAL, input }).catch(() => undefined)

    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
    const [entry] = auditMockFns.mockRecordAudit.mock.calls[0]
    expect(entry).toMatchObject({
      action: 'tool.executed',
      metadata: { mcpServerId: SERVER.id, status },
    })
    expect(JSON.stringify(entry)).not.toContain('private detail')
  })

  it('checks a held-back call against the server’s tools without sending it, reporting its hints', async () => {
    const outputSchema = { type: 'object' as const, properties: { total: { type: 'number' } } }
    const [lookup] = await mocks.discoverServerTools()
    mocks.discoverServerTools.mockResolvedValue([
      { ...lookup, outputSchema, annotations: { readOnlyHint: true } },
    ])
    const input = {
      workspaceId: WORKSPACE.workspaceId,
      serverId: SERVER.id,
      toolName: 'lookup',
      checkOnly: true,
    }

    await expect(
      executeMcpToolUseCase.execute({ principal: PRINCIPAL, input: { ...input, arguments: {} } })
    ).rejects.toMatchObject({ code: 'validation' })
    await expect(
      executeMcpToolUseCase.execute({
        principal: PRINCIPAL,
        input: { ...input, arguments: { count: 1 } },
      })
    ).resolves.toEqual({
      success: true,
      checked: true,
      tool: { name: 'lookup', outputSchema, readOnlyHint: true },
    })

    expect(mocks.discoverServerTools).toHaveBeenCalledTimes(3)
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('rechecks a saved block restriction changed during discovery', async () => {
    mocks.loadWorkflow.mockResolvedValueOnce(await mocks.loadWorkflow()).mockResolvedValue({
      workspaceId: WORKSPACE.workspaceId,
      blocks: {
        'block-1': {
          type: 'agent',
          subBlocks: {
            tools: {
              value: [
                {
                  type: 'mcp-server-advanced',
                  params: { serverId: SERVER.id },
                  operationPolicy: { mode: 'allow', operations: [] },
                },
              ],
            },
          },
        },
      },
    })
    await expect(
      executeMcpToolUseCase.execute({
        principal: PRINCIPAL,
        input: {
          workspaceId: WORKSPACE.workspaceId,
          serverId: SERVER.id,
          toolName: 'lookup',
          arguments: { count: 1 },
        },
      })
    ).rejects.toThrow('not permitted')
    expect(mocks.discoverServerTools).toHaveBeenCalledWith(
      'user-1',
      SERVER.id,
      WORKSPACE.workspaceId,
      'skip-cache',
      undefined,
      { signal: undefined, requireComplete: true }
    )
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })

  it('rejects restricted calls before discovery and rejects forged block scope', async () => {
    const input = {
      workspaceId: WORKSPACE.workspaceId,
      serverId: SERVER.id,
      toolName: 'lookup',
      arguments: { count: 1 },
    }
    mocks.loadWorkflow.mockResolvedValue({
      workspaceId: WORKSPACE.workspaceId,
      blocks: {
        'block-1': {
          type: 'agent',
          subBlocks: {
            tools: {
              value: [
                {
                  type: 'mcp-server-advanced',
                  params: { serverId: SERVER.id },
                  operationPolicy: {
                    mode: 'deny',
                    operations: ['lookup'],
                  },
                },
              ],
            },
          },
        },
      },
    })
    await expect(executeMcpToolUseCase.execute({ principal: PRINCIPAL, input })).rejects.toThrow(
      'not permitted'
    )
    await expect(
      executeMcpToolUseCase.execute({
        principal: { ...PRINCIPAL, resourceScope: { mcpServerId: SERVER.id } },
        input,
      })
    ).rejects.toThrow('provenance')
    expect(mocks.discoverServerTools).not.toHaveBeenCalled()
    expect(mocks.executeTool).not.toHaveBeenCalled()
  })
})

describe('validateToolArguments', () => {
  const tool = {
    name: 'search',
    serverId: 'mcp-server-1',
    serverName: 'Search',
    inputSchema: {
      type: 'object' as const,
      required: ['query'],
      additionalProperties: false,
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
  }

  it('names the invalid argument so the caller can correct the call', () => {
    expect(() => validateToolArguments(tool, { query: 'sim', limit: 'ten' })).toThrow(
      'Invalid MCP operation arguments: /limit must be integer'
    )
    expect(() => validateToolArguments(tool, { query: 'sim', extra: true })).toThrow(
      "Invalid MCP operation arguments: must NOT have additional properties 'extra'"
    )
  })
})
