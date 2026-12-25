import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { WorkflowLockedError } from '@sim/platform-authz/workflow'
import { queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createEmptyWorkflowLintReport } from '@sim/testing/factories/workflow-lint.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetPermissionGroupScopeMock,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { triggersMock, triggersMockFns } from '@sim/testing/mocks/triggers.mock'
import { workflowAuthzMockFns } from '@sim/testing/mocks/workflow-authz.mock'
import {
  workflowContextMock,
  workflowContextMockFns,
} from '@sim/testing/mocks/workflow-context.mock'
import { workflowDeploymentStatusMock } from '@sim/testing/mocks/workflow-deployment-status.mock'
import {
  workflowsOrchestrationMock,
  workflowsOrchestrationMockFns,
} from '@sim/testing/mocks/workflows-orchestration.mock'
import {
  workflowsPersistenceUtilsMock,
  workflowsPersistenceUtilsMockFns,
} from '@sim/testing/mocks/workflows-persistence-utils.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

const mocks = vi.hoisted(() => ({
  listMcpTools: vi.fn(),
  buildWorkflowLintReport: vi.fn(),
  draftSourceFingerprint: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/workflows/application/context', () => workflowContextMock)

vi.mock('@/lib/workflows/orchestration', () => workflowsOrchestrationMock)

vi.mock('@/lib/workflows/persistence/utils', () => workflowsPersistenceUtilsMock)

vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

vi.mock('@/lib/workflows/application/read-workflow-source', () => ({
  draftSourceFingerprint: mocks.draftSourceFingerprint,
}))

vi.mock('@/triggers', () => triggersMock)

vi.mock('@/lib/mcp/queries', () => ({
  listLiveWorkflowMcpToolsForWorkflow: mocks.listMcpTools,
}))

vi.mock('@/lib/workflows/deployment-status', () => workflowDeploymentStatusMock)

vi.mock('@/lib/workflows/editing/lint-report', () => ({
  buildWorkflowLintReport: mocks.buildWorkflowLintReport,
}))

import { PermissionGroupCapabilityError } from '@/lib/core/application'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import {
  activateWorkflowVersion,
  deployWorkflow,
  undeployWorkflow,
} from '@/lib/workflows/application/deployments'
import type { GraphAdmission } from '@/lib/workflows/orchestration'
import type { BlockState } from '@/stores/workflows/workflow/types'

const mockAssertMutable = workflowAuthzMockFns.mockAssertWorkflowMutable
const mockActivate = workflowsOrchestrationMockFns.mockPerformActivateVersion
const mockDeploy = workflowsOrchestrationMockFns.mockPerformFullDeploy
const mockUndeploy = workflowsOrchestrationMockFns.mockPerformFullUndeploy
const mockRevert = workflowsOrchestrationMockFns.mockPerformRevertToVersion

const mockAudit = auditMockFns.mockRecordAudit
const mockResolvePermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission
const mockResolveContext = workflowContextMockFns.mockResolveActiveWorkflowApplicationContext

const workflow = {
  id: 'workflow-1',
  name: 'Release workflow',
  userId: 'owner-1',
  workspaceId: 'workspace-1',
  isDeployed: true,
}
const context = {
  workflowId: 'workflow-1',
  workflow,
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner-1',
}

const cleanLint = createEmptyWorkflowLintReport()

const adminPrincipals: Array<{ principal: Principal; actorUserId: string }> = [
  {
    principal: createSessionPrincipal({ userId: 'session-user' }),
    actorUserId: 'session-user',
  },
  {
    principal: createPersonalApiKeyPrincipal({ userId: 'key-user', keyId: 'personal-key' }),
    actorUserId: 'key-user',
  },
  {
    principal: {
      kind: 'delegated',
      serviceId: 'copilot',
      userIsActing: true,
      subjectUserId: 'delegated-user',
      workspaceId: 'workspace-1',
      delegationId: 'delegation-1',
      audience: 'sim:workflows',
      issuedAt: new Date('2026-01-01T00:00:00Z'),
      expiresAt: new Date('2999-01-01T00:00:00Z'),
    },
    actorUserId: 'delegated-user',
  },
]

describe('workflow deployment application use cases', () => {
  beforeEach(() => {
    mockResolveContext.mockResolvedValue(context)
    mockResolvePermission.mockResolvedValue('admin')
    mockDeploy.mockResolvedValue({
      success: true,
      deployedAt: new Date('2026-08-08T00:00:00Z'),
      version: 4,
      deploymentVersionId: 'version-4',
      activeDeployment: null,
      latestDeploymentAttempt: null,
      warnings: [],
    })
    mockUndeploy.mockResolvedValue({ success: true, warnings: [] })
    mocks.listMcpTools.mockResolvedValue([])
    mockActivate.mockResolvedValue({
      success: true,
      deployedAt: new Date('2026-08-08T00:01:00Z'),
      activeDeployment: null,
      latestDeploymentAttempt: null,
      warnings: [],
    })
    workflowsPersistenceUtilsMockFns.mockFindPreviousDeploymentVersion.mockResolvedValue({
      ok: true,
      version: 3,
    })
    mockRevert.mockResolvedValue({ success: true, lastSaved: 12345 })
    workflowsPersistenceUtilsMockFns.mockLoadWorkflowDeploymentVersionState.mockResolvedValue({
      blocks: {},
      edges: [],
    })
    mocks.buildWorkflowLintReport.mockResolvedValue(cleanLint)
    resetPermissionGroupScopeMock()
  })

  it.each(adminPrincipals)(
    'admits $principal.kind deploys with canonical actor attribution',
    async ({ principal, actorUserId }) => {
      await deployWorkflow.execute({
        principal,
        input: {
          workflowId: 'workflow-1',
          name: 'Version 4',
          description: 'Production release',
          requestId: 'request-1',
          idempotencyKey: 'deploy-idempotency-1',
        },
      })

      expect(mockDeploy).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: 'workflow-1',
          userId: actorUserId,
          actorId: actorUserId,
          ...(principal.kind === 'delegated' ? { captureAnalytics: false } : {}),
          versionName: 'Version 4',
          versionDescription: 'Production release',
          requestId: 'request-1',
          idempotencyKey: 'deploy-idempotency-1',
        })
      )
      expect(mockAudit).not.toHaveBeenCalled()
    }
  )

  it('denies workspace API keys before canonical lookup for admin transitions', async () => {
    await expect(
      deployWorkflow.execute({
        principal: createWorkspaceApiKeyPrincipal({ keyId: 'workspace-key' }),
        input: { workflowId: 'workflow-1', requestId: 'request-1' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })

    expect(mockResolveContext).not.toHaveBeenCalled()
    expect(mockDeploy).not.toHaveBeenCalled()
  })

  it('admits executor deployment transitions through canonical workflow authorization', async () => {
    await deployWorkflow.execute({
      principal: {
        kind: 'delegated',
        serviceId: 'executor',
        subjectUserId: 'user-1',
        workspaceId: 'workspace-1',
        delegationId: 'executor-1',
        audience: 'sim:workflows',
        issuedAt: new Date('2026-08-08T00:00:00Z'),
        expiresAt: new Date('2999-08-08T00:00:00Z'),
        delegationContext: {
          kind: 'workflow_execution',
          workflowId: 'origin-workflow',
          executionId: 'execution-1',
        },
      },
      input: { workflowId: 'workflow-1', requestId: 'request-1' },
    })

    expect(mockResolveContext).toHaveBeenCalledWith({
      workflowId: 'workflow-1',
      assertedWorkspaceId: undefined,
    })
    expect(mockResolvePermission).toHaveBeenCalledWith('user-1', 'workspace-1', null, undefined, {
      forUpdate: undefined,
    })
    expect(mockAssertMutable).toHaveBeenCalledWith('workflow-1')
    expect(mockDeploy).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: 'workflow-1',
        userId: 'user-1',
        actorId: 'user-1',
        auditActor: {
          actorId: 'user-1',
          actor: {
            kind: 'delegated',
            serviceId: 'executor',
            subjectUserId: 'user-1',
            delegationId: 'executor-1',
            workflowId: 'origin-workflow',
            executionId: 'execution-1',
          },
        },
        captureAnalytics: false,
        requestId: 'request-1',
      })
    )
  })

  it('requires current admin permission before deployment', async () => {
    mockResolvePermission.mockResolvedValueOnce('write')

    await expect(
      deployWorkflow.execute({
        principal: createSessionPrincipal(),
        input: { workflowId: 'workflow-1', requestId: 'request-1' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(mockAssertMutable).not.toHaveBeenCalled()
    expect(mockDeploy).not.toHaveBeenCalled()
  })

  it('rejects undeploy and rollback when the canonical workflow is not deployed', async () => {
    mockResolveContext.mockResolvedValue({
      ...context,
      workflow: { ...workflow, isDeployed: false },
    })
    const principal = createSessionPrincipal()

    await expect(
      undeployWorkflow.execute({
        principal,
        input: { workflowId: 'workflow-1', requestId: 'request-5' },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    await expect(
      activateWorkflowVersion.execute({
        principal,
        input: {
          workflowId: 'workflow-1',
          version: 1,
          transition: 'rollback',
          requestId: 'request-6',
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(mockUndeploy).not.toHaveBeenCalled()
    expect(mockActivate).not.toHaveBeenCalled()
  })

  it('maps lock failures and propagates manager infrastructure failures', async () => {
    mockAssertMutable.mockRejectedValueOnce(new WorkflowLockedError('Workflow is locked'))

    await expect(
      deployWorkflow.execute({
        principal: createSessionPrincipal(),
        input: { workflowId: 'workflow-1', requestId: 'request-7' },
      })
    ).rejects.toMatchObject({ code: 'locked', message: 'Workflow is locked' })

    const infrastructureError = new Error('deployment manager unavailable')
    mockActivate.mockRejectedValueOnce(infrastructureError)
    await expect(
      activateWorkflowVersion.execute({
        principal: createSessionPrincipal(),
        input: {
          workflowId: 'workflow-1',
          version: 1,
          transition: 'activate',
          requestId: 'request-8',
        },
      })
    ).rejects.toBe(infrastructureError)
  })

  it('does not expose an internal deployment failure message', async () => {
    mockDeploy.mockResolvedValueOnce({
      success: false,
      errorCode: 'internal',
      error: 'driver connection string',
    })

    await expect(
      deployWorkflow.execute({
        principal: createSessionPrincipal(),
        input: { workflowId: 'workflow-1', requestId: 'request-9' },
      })
    ).rejects.toThrow('Failed to deploy workflow')
  })

  /**
   * A draft whose Table block could never parse its row JSON deployed with an
   * empty `warnings`, so the caller first learned of it from a failed live run.
   * Lint then rode in `warnings`, which the workspace UI toasts as failed side
   * effects, and every UI deploy paid for a lint nobody asked for.
   */
  describe('lint findings on the deployed graph', () => {
    const unquotedRowJson = {
      ...cleanLint,
      unresolvedReferences: [
        {
          blockId: 'insert',
          blockName: 'Insert Order',
          field: 'data',
          value: ['<start.order_id>'],
          kind: 'block-output' as const,
          reason: 'unquoted-json-string: quote it',
        },
      ],
    }
    const sideEffectWarning =
      'Deployment activation completed, and post-activation notifications are queued.'

    it('returns them as lint, linted as the acting user, never as a side-effect warning', async () => {
      mockDeploy.mockResolvedValueOnce({
        success: true,
        version: 4,
        deploymentVersionId: 'version-4',
        warnings: [sideEffectWarning],
      })
      mocks.buildWorkflowLintReport.mockImplementation(
        async (_graph: unknown, scope: { subjectUserId: string | null }) =>
          scope.subjectUserId === 'session-user' ? unquotedRowJson : cleanLint
      )

      const result = await deployWorkflow.execute({
        principal: createSessionPrincipal({ userId: 'session-user' }),
        input: { workflowId: 'workflow-1', requestId: 'request-10', lintDeployedVersion: true },
      })

      expect(result.warnings).toEqual([sideEffectWarning])
      expect(result.lint).toEqual(unquotedRowJson)
    })

    it('neither runs nor waits on a lint the surface does not ask for', async () => {
      vi.useFakeTimers()
      try {
        mocks.buildWorkflowLintReport.mockReturnValue(new Promise(() => {}))
        let settled: unknown
        void deployWorkflow
          .execute({
            principal: createSessionPrincipal(),
            input: { workflowId: 'workflow-1', requestId: 'request-11' },
          })
          .then((result) => {
            settled = result
          })

        await vi.advanceTimersByTimeAsync(0)

        expect(settled).toMatchObject({ success: true, warnings: [], lint: null })
      } finally {
        vi.useRealTimers()
      }
    })

    it('never fails or blocks a deploy when lint cannot run', async () => {
      workflowsPersistenceUtilsMockFns.mockLoadWorkflowDeploymentVersionState.mockRejectedValueOnce(
        new Error('version read failed')
      )

      const result = await deployWorkflow.execute({
        principal: createSessionPrincipal(),
        input: { workflowId: 'workflow-1', requestId: 'request-12', lintDeployedVersion: true },
      })

      expect(result).toMatchObject({ success: true, version: 4, warnings: [], lint: null })
    })

    it('stops waiting for a lint that outlasts its budget', async () => {
      vi.useFakeTimers()
      try {
        mocks.buildWorkflowLintReport.mockReturnValue(new Promise(() => {}))

        const deploying = deployWorkflow.execute({
          principal: createSessionPrincipal(),
          input: { workflowId: 'workflow-1', requestId: 'request-13', lintDeployedVersion: true },
        })
        await vi.runAllTimersAsync()

        await expect(deploying).resolves.toMatchObject({ success: true, version: 4, lint: null })
      } finally {
        vi.useRealTimers()
      }
    })
  })

  /**
   * A group that withholds webhook triggers was enforced only when a paused
   * webhook was resumed; deploying or activating a graph with one registered
   * it live. The orchestration mocks honour the admission contract: a refusal
   * from the gate admits nothing, so the deploy fails before a version exists.
   */
  describe('webhook triggers withheld by the permission group', () => {
    const WEBHOOK_TRIGGER = 'generic_webhook'
    const REFUSAL =
      "Creating a generic webhook trigger is not available under your organization's permission group"

    function triggerBlock(overrides: Partial<BlockState> = {}): BlockState {
      return {
        id: 'hook',
        type: 'generic_webhook',
        name: 'Webhook',
        position: { x: 0, y: 0 },
        enabled: true,
        triggerMode: true,
        outputs: {},
        subBlocks: {
          selectedTriggerId: { id: 'selectedTriggerId', type: 'dropdown', value: WEBHOOK_TRIGGER },
        },
        ...overrides,
      } as BlockState
    }
    const agentBlock = {
      id: 'agent',
      type: 'agent',
      name: 'Agent',
      position: { x: 0, y: 0 },
      enabled: true,
      outputs: {},
      subBlocks: {},
    } as BlockState

    let publishedBlocks: Record<string, BlockState>
    /** The enabled rows the live deployment runs, as the gate reads them. */
    let liveRows: { blockId: string; providerConfig: unknown }[]
    const liveHook = { blockId: 'hook', providerConfig: { triggerId: WEBHOOK_TRIGGER } }

    function withholdWebhookTriggers() {
      permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableWebhookTriggers: true,
      })
    }

    beforeEach(() => {
      triggersMockFns.mockIsTriggerValid.mockImplementation((id) => id === WEBHOOK_TRIGGER)
      triggersMockFns.mockGetTrigger.mockImplementation(() => ({ subBlocks: [] }))
      publishedBlocks = { hook: triggerBlock() }
      resetDbChainMock()
      liveRows = []
      const admit = async (gate: GraphAdmission) => {
        queueTableRows(schemaMock.webhook, liveRows)
        const verdict = await gate(
          { blocks: publishedBlocks, edges: [], loops: {}, parallels: {} },
          db
        )
        return typeof verdict === 'function' ? verdict(db) : verdict
      }
      mockDeploy.mockImplementation(async (params: { admitDraft: GraphAdmission }) => {
        const refusal = await admit(params.admitDraft)
        if (refusal) return { success: false, error: refusal.message, errorCode: refusal.code }
        return { success: true, version: 4, deploymentVersionId: 'version-4', warnings: [] }
      })
      mockActivate.mockImplementation(async (params: { admitVersion: GraphAdmission }) => {
        const refusal = await admit(params.admitVersion)
        if (refusal) return { success: false, error: refusal.message, errorCode: refusal.code }
        return { success: true, warnings: [] }
      })
    })

    it.each(adminPrincipals)(
      'refuses a $principal.kind deploy of a graph with a webhook trigger',
      async ({ principal, actorUserId }) => {
        withholdWebhookTriggers()

        const deploying = deployWorkflow.execute({
          principal,
          input: { workflowId: 'workflow-1', requestId: 'request-20' },
        })

        await expect(deploying).rejects.toBeInstanceOf(PermissionGroupCapabilityError)
        await expect(deploying).rejects.toMatchObject({
          code: 'forbidden',
          capability: 'triggers.webhook',
          detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
          message: REFUSAL,
        })
        expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledWith(
          authenticatedPerson(actorUserId),
          'workspace-1',
          null
        )
        expect(
          permissionGroupScopeMockFns.mockResolvePermissionGroupConfig
        ).not.toHaveBeenCalledWith(
          'billing-owner-1',
          expect.anything(),
          expect.anything(),
          expect.anything()
        )
      }
    )

    it.each(['activate', 'rollback'] as const)(
      'refuses to %s a version with a webhook trigger',
      async (transition) => {
        withholdWebhookTriggers()

        await expect(
          activateWorkflowVersion.execute({
            principal: createSessionPrincipal({ userId: 'session-user' }),
            input: {
              workflowId: 'workflow-1',
              ...(transition === 'activate' ? { version: 2 } : {}),
              transition,
              requestId: 'request-21',
            },
          })
        ).rejects.toMatchObject({ capability: 'triggers.webhook', message: REFUSAL })
      }
    )

    it('refuses even when the caller holds the draft fingerprint it reviewed', async () => {
      withholdWebhookTriggers()
      mocks.draftSourceFingerprint.mockResolvedValue('sf1:any')

      await expect(
        deployWorkflow.execute({
          principal: createSessionPrincipal({ userId: 'session-user' }),
          input: {
            workflowId: 'workflow-1',
            requestId: 'request-22',
            expectedDraftFingerprint: 'sf1:any',
          },
        })
      ).rejects.toMatchObject({ capability: 'triggers.webhook' })
    })

    it('deploys and activates when the group grants webhook triggers', async () => {
      permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
      })
      const principal = createSessionPrincipal({ userId: 'session-user' })

      await expect(
        deployWorkflow.execute({
          principal,
          input: { workflowId: 'workflow-1', requestId: 'request-23' },
        })
      ).resolves.toMatchObject({ success: true, version: 4 })
      await expect(
        activateWorkflowVersion.execute({
          principal,
          input: { workflowId: 'workflow-1', version: 2, transition: 'activate', requestId: 'r' },
        })
      ).resolves.toMatchObject({ success: true, version: 2 })
    })

    it.each([
      ['no trigger block', () => ({ agent: agentBlock })],
      [
        'a disabled trigger block',
        () => ({ hook: triggerBlock({ enabled: false }), agent: agentBlock }),
      ],
    ])('deploys and activates a graph with %s', async (_label, blocks) => {
      withholdWebhookTriggers()
      publishedBlocks = blocks()
      const principal = createSessionPrincipal({ userId: 'session-user' })

      await expect(
        deployWorkflow.execute({
          principal,
          input: { workflowId: 'workflow-1', requestId: 'request-24' },
        })
      ).resolves.toMatchObject({ success: true })
      await expect(
        activateWorkflowVersion.execute({
          principal,
          input: { workflowId: 'workflow-1', version: 2, transition: 'activate', requestId: 'r' },
        })
      ).resolves.toMatchObject({ success: true })
    })

    it('redeploys and re-activates a graph whose trigger the live deployment already runs', async () => {
      withholdWebhookTriggers()
      const principal = createSessionPrincipal({ userId: 'session-user' })

      liveRows = [liveHook]
      await expect(
        deployWorkflow.execute({
          principal,
          input: { workflowId: 'workflow-1', requestId: 'request-26' },
        })
      ).resolves.toMatchObject({ success: true })
      liveRows = [liveHook]
      await expect(
        activateWorkflowVersion.execute({
          principal,
          input: { workflowId: 'workflow-1', transition: 'rollback', requestId: 'r' },
        })
      ).resolves.toMatchObject({ success: true })
    })

    it.each([
      [
        'a trigger added beside the live one',
        () => ({ hook: triggerBlock(), second: triggerBlock({ id: 'second' }) }),
        () => [liveHook],
      ],
      [
        'a block that now deploys as a different trigger',
        () => ({ hook: triggerBlock() }),
        () => [{ blockId: 'hook', providerConfig: { triggerId: 'gmail_poller' } }],
      ],
      [
        'a live row that does not name its trigger',
        () => ({ hook: triggerBlock() }),
        () => [{ blockId: 'hook', providerConfig: {} }],
      ],
    ])('refuses to publish %s', async (_label, blocks, rows) => {
      withholdWebhookTriggers()
      publishedBlocks = blocks()
      const principal = createSessionPrincipal({ userId: 'session-user' })

      liveRows = rows()
      await expect(
        deployWorkflow.execute({
          principal,
          input: { workflowId: 'workflow-1', requestId: 'request-27' },
        })
      ).rejects.toMatchObject({ capability: 'triggers.webhook', message: REFUSAL })
      liveRows = rows()
      await expect(
        activateWorkflowVersion.execute({
          principal,
          input: { workflowId: 'workflow-1', version: 2, transition: 'activate', requestId: 'r' },
        })
      ).rejects.toMatchObject({ capability: 'triggers.webhook', message: REFUSAL })
    })

    it.each([
      ['provider', 'slack_webhook', 'slack'],
      ['polling', 'gmail_poller', 'gmail'],
      ['internal', 'table_new_row', 'table'],
    ])(
      'deploys and activates a new %s trigger, which the setting does not govern',
      async (_kind, triggerId, provider) => {
        withholdWebhookTriggers()
        triggersMockFns.mockIsTriggerValid.mockImplementation((id) => id === triggerId)
        triggersMockFns.mockGetTrigger.mockImplementation(() => ({ provider, subBlocks: [] }))
        publishedBlocks = {
          trigger: triggerBlock({
            id: 'trigger',
            subBlocks: {
              selectedTriggerId: { id: 'selectedTriggerId', type: 'dropdown', value: triggerId },
            },
          }),
        }
        const principal = createSessionPrincipal({ userId: 'session-user' })

        await expect(
          deployWorkflow.execute({
            principal,
            input: { workflowId: 'workflow-1', requestId: 'request-28' },
          })
        ).resolves.toMatchObject({ success: true })
        await expect(
          activateWorkflowVersion.execute({
            principal,
            input: { workflowId: 'workflow-1', version: 2, transition: 'activate', requestId: 'r' },
          })
        ).resolves.toMatchObject({ success: true })
      }
    )

    it('does not judge a workflow-execution run by the group of whoever triggered it', async () => {
      withholdWebhookTriggers()

      await expect(
        deployWorkflow.execute({
          principal: {
            kind: 'delegated',
            serviceId: 'executor',
            subjectUserId: 'user-1',
            workspaceId: 'workspace-1',
            delegationId: 'executor-1',
            audience: 'sim:workflows',
            issuedAt: new Date('2026-08-08T00:00:00Z'),
            expiresAt: new Date('2999-08-08T00:00:00Z'),
            delegationContext: {
              kind: 'workflow_execution',
              workflowId: 'origin-workflow',
              executionId: 'execution-1',
            },
          },
          input: { workflowId: 'workflow-1', requestId: 'request-25' },
        })
      ).resolves.toMatchObject({ success: true })
    })
  })
})
