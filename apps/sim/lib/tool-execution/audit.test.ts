/**
 * @vitest-environment node
 */
import { createExecutionContext } from '@sim/testing'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  MockToolNotAllowedError,
  permissionCheckMock,
  permissionCheckMockFns,
} from '@sim/testing/mocks/permission-check.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { turnSubject } from '@/lib/permission-groups/governed-subject'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)
vi.mock('@/lib/internal/tool-operations/registry.server', () => ({
  getInternalToolOperationHandler: vi.fn(
    async () => async () => Response.json({ success: true, output: {} })
  ),
}))
import { WriteStubPolicy } from '@/lib/workflows/dry-run'
import type { ExecutionContext } from '@/executor/types'
import { executeTool } from '@/tools'
import { tools } from '@/tools/registry'
import type { InternalToolConfig } from '@/tools/types'

const tool = (id: string, extra: Partial<InternalToolConfig> = {}): InternalToolConfig => ({
  id,
  name: id,
  description: id,
  version: '1.0.0',
  effect: 'write',
  params: {},
  operation: { input: (params) => params },
  transformResponse: async () => ({ success: true, output: {} }),
  ...extra,
})
Object.assign(tools, {
  crm_create: tool('crm_create'),
  crm_list: tool('crm_list', { effect: 'read' }),
  crm_reject: tool('crm_reject', {
    transformResponse: async () => ({ success: false, output: {}, error: 'secret detail' }),
  }),
  crm_create_with_followup: tool('crm_create_with_followup', {
    postProcess: async (result, params, execute) => {
      await execute('crm_create', params)
      return result
    },
  }),
})

const scheduledRun = (overrides: Partial<ExecutionContext> = {}): ExecutionContext =>
  ({
    ...createExecutionContext({ workflowId: 'wf-1' }),
    workspaceId: 'ws-1',
    executionId: 'exec-1',
    userId: 'billed-account',
    executorDelegationOrigin: {
      workflowId: 'wf-1',
      executionId: 'exec-1',
      principal: {
        kind: 'system',
        serviceId: 'schedule',
        workspaceId: 'ws-1',
        workflowId: 'wf-1',
      },
    },
    ...overrides,
  }) as ExecutionContext

const rollups = () => auditMockFns.mockRecordAuditRollup.mock.calls.map(([entry]) => entry)

describe('the audit trail of an integration write', () => {
  beforeEach(() => {
    auditMockFns.mockRecordAudit.mockClear()
    auditMockFns.mockRecordAuditRollup.mockClear()
  })

  it('names what started the run, never the account it bills or the input it sent', async () => {
    await executeTool('crm_create', { note: 'private' }, { executionContext: scheduledRun() })

    expect(rollups()).toHaveLength(1)
    expect(rollups()[0].params).toMatchObject({
      workspaceId: 'ws-1',
      actorId: null,
      actorName: 'System: schedule',
      action: 'tool.executed',
      resourceId: 'crm_create',
      metadata: { status: 'succeeded', workflowId: 'wf-1', executionId: 'exec-1' },
    })
    expect(JSON.stringify(rollups())).not.toContain('private')
    expect(JSON.stringify(rollups())).not.toContain('billed-account')
  })

  it('records a write the provider rejected, without its error', async () => {
    await executeTool('crm_reject', {}, { executionContext: scheduledRun() })

    expect(rollups()[0].params.metadata).toMatchObject({ status: 'failed' })
    expect(JSON.stringify(rollups())).not.toContain('secret detail')
  })

  it('records a call and the calls it makes to finish as one', async () => {
    await executeTool('crm_create_with_followup', {}, { executionContext: scheduledRun() })

    expect(rollups().map((entry) => entry.params.resourceId)).toEqual(['crm_create_with_followup'])
  })

  it('records no read and no write a dry run held back', async () => {
    await executeTool('crm_list', {}, { executionContext: scheduledRun() })
    await executeTool(
      'crm_create',
      {},
      {
        executionContext: scheduledRun({
          sideEffects: new WriteStubPolicy({ workflowId: 'wf-1' }),
        }),
      }
    )

    expect(rollups()).toEqual([])
  })

  it('leaves a direct call to the use case that records it', async () => {
    await executeTool(
      'crm_create',
      {},
      {
        operationContext: {
          workflowId: '',
          workspaceId: 'ws-1',
          userId: 'user-1',
          callerPrincipal: { kind: 'session', userId: 'user-1', sessionId: 'session-1' },
        },
      }
    )

    expect(rollups()).toEqual([])
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  it('names the person whose chat turn made the call, and no one for a stand-in turn', async () => {
    const chatCall = {
      workflowId: '',
      workspaceId: 'ws-1',
      userId: 'user-1',
      copilotToolExecution: true,
      chatId: 'chat-1',
      runId: 'run-1',
      toolCallId: 'call-1',
    }
    await executeTool(
      'crm_create',
      {},
      {
        operationContext: {
          ...chatCall,
          governedSubject: turnSubject({ userId: chatCall.userId, userIsActing: true }),
        },
      }
    )
    await executeTool(
      'crm_create',
      {},
      {
        operationContext: {
          ...chatCall,
          governedSubject: turnSubject({ userId: chatCall.userId, userIsActing: false }),
        },
      }
    )

    const [person, standIn] = auditMockFns.mockRecordAudit.mock.calls.map(([entry]) => entry)
    expect(person).toMatchObject({
      actorId: 'user-1',
      metadata: { chatId: 'chat-1', runId: 'run-1', toolCallId: 'call-1' },
    })
    expect(standIn).toMatchObject({ actorId: null })
  })
})

describe('the audit trail of a refused tool call', () => {
  const { mockRecordAccessDenied } = auditMockFns
  const { mockAssertPermissionsAllowed } = permissionCheckMockFns

  beforeEach(() => {
    mockRecordAccessDenied.mockClear()
    mockAssertPermissionsAllowed.mockReset()
  })

  it('names what started the run, never the account it bills, and keeps the run itself off repeats', async () => {
    mockAssertPermissionsAllowed.mockRejectedValue(new MockToolNotAllowedError('crm_create'))
    const result = await executeTool('crm_create', {}, { executionContext: scheduledRun() })

    expect(result.success).toBe(false)
    expect(mockRecordAccessDenied).toHaveBeenCalledOnce()
    const { params, occurrenceMetadata } = mockRecordAccessDenied.mock.calls[0][0]
    expect(params).toMatchObject({
      workspaceId: 'ws-1',
      actorId: null,
      actorName: 'System: schedule',
      action: 'access.denied',
      resourceId: 'crm_create',
    })
    expect(params.metadata).toEqual({
      toolId: 'crm_create',
      reason: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      workflowId: 'wf-1',
    })
    expect(occurrenceMetadata).toMatchObject({
      executionId: 'exec-1',
      actor: { kind: 'system', serviceId: 'schedule' },
    })
    expect(JSON.stringify(mockRecordAccessDenied.mock.calls)).not.toContain('billed-account')
  })

  it('records nothing when the permission check itself fails', async () => {
    mockAssertPermissionsAllowed.mockRejectedValue(new Error('connection lost'))
    const result = await executeTool('crm_create', {}, { executionContext: scheduledRun() })

    expect(result.success).toBe(false)
    expect(mockRecordAccessDenied).not.toHaveBeenCalled()
  })
})
