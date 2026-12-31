/**
 * Tests for POST/DELETE /api/v1/workflows/[id]/deploy — verifies auth,
 * workspace admin permission enforcement, optional body handling, and the
 * mapping of orchestration results to v1 API responses.
 */

import { db } from '@sim/db'
import { WorkflowLockedError } from '@sim/platform-authz/workflow'
import {
  createPersonalApiKeyPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { triggersMock, triggersMockFns } from '@sim/testing/mocks/triggers.mock'
import { v1LogsMetaMock, v1LogsMetaMockFns } from '@sim/testing/mocks/v1-logs-meta.mock'
import { v1MiddlewareMock, v1MiddlewareMockFns } from '@sim/testing/mocks/v1-middleware.mock'
import { workflowAuthzMockFns } from '@sim/testing/mocks/workflow-authz.mock'
import {
  workflowsOrchestrationMock,
  workflowsOrchestrationMockFns,
} from '@sim/testing/mocks/workflows-orchestration.mock'
import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/app/api/v1/middleware', () => v1MiddlewareMock)

vi.mock('@/lib/workflows/orchestration', () => workflowsOrchestrationMock)

vi.mock('@/app/api/v1/logs/meta', () => v1LogsMetaMock)

vi.mock('@/lib/posthog/server', () => posthogServerMock)

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

vi.mock('@/triggers', () => triggersMock)

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import type { GraphAdmission } from '@/lib/workflows/orchestration'
import { DELETE, POST } from '@/app/api/v1/workflows/[id]/deploy/route'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const { mockPerformFullDeploy, mockPerformFullUndeploy } = workflowsOrchestrationMockFns

const { mockCheckRateLimit, mockValidateWorkspaceAccess } = v1MiddlewareMockFns

const WORKFLOW_ID = 'wf-1'
const WORKFLOW_RECORD = {
  id: WORKFLOW_ID,
  name: 'My Workflow',
  workspaceId: 'ws-1',
  isDeployed: true,
}

function makeContext(id = WORKFLOW_ID) {
  return createRouteContext({ id })
}

function makeRequest(method: string, body?: unknown) {
  return createMockRequest(
    method,
    body,
    {},
    `http://localhost:3000/api/v1/workflows/${WORKFLOW_ID}/deploy`
  )
}

describe('POST /api/v1/workflows/[id]/deploy', () => {
  beforeEach(() => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, userId: 'user-1' })
    mockValidateWorkspaceAccess.mockResolvedValue(null)
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValue(WORKFLOW_RECORD)
    workflowAuthzMockFns.mockAssertWorkflowMutable.mockResolvedValue(undefined)
    mockPerformFullDeploy.mockResolvedValue({
      success: true,
      deployedAt: new Date('2026-06-12T00:00:00Z'),
      version: 4,
      warnings: undefined,
      activeDeployment: {
        deploymentVersionId: 'dv-4',
        version: 4,
        deployedAt: '2026-06-12T00:00:00.000Z',
      },
      latestDeploymentAttempt: {
        id: 'op-1',
        deploymentVersionId: 'dv-4',
        version: 4,
        action: 'deploy',
        status: 'active',
        readiness: { webhooks: 'ready', schedules: 'ready', mcp: 'ready' },
        requestedAt: '2026-06-12T00:00:00.000Z',
        activatedAt: '2026-06-12T00:00:00.000Z',
        error: null,
      },
    })
  })

  it.each([
    ['the person of a personal key', createPersonalApiKeyPrincipal({ userId: 'user-1' }), 'user-1'],
    ['no person for a workspace key', createWorkspaceApiKeyPrincipal(), null],
  ])('records %s as who deployed', async (_label, principal, actorId) => {
    mockCheckRateLimit.mockResolvedValue({ allowed: true, userId: 'user-1', principal })

    await POST(makeRequest('POST'), makeContext())

    expect(mockPerformFullDeploy).toHaveBeenCalledWith(
      expect.objectContaining({ auditActor: expect.objectContaining({ actorId }) })
    )
  })

  it('masks missing admin permission as 404', async () => {
    mockValidateWorkspaceAccess.mockResolvedValue(
      NextResponse.json({ error: 'Access denied' }, { status: 403 })
    )

    const response = await POST(makeRequest('POST'), makeContext())

    expect(response.status).toBe(404)
    expect(mockValidateWorkspaceAccess).toHaveBeenCalledWith(
      expect.objectContaining({ allowed: true }),
      'user-1',
      'ws-1',
      'deploy.api',
      'admin'
    )
    expect(mockPerformFullDeploy).not.toHaveBeenCalled()
  })

  it('returns 423 when the workflow is locked', async () => {
    workflowAuthzMockFns.mockAssertWorkflowMutable.mockRejectedValue(new WorkflowLockedError())

    const response = await POST(makeRequest('POST'), makeContext())

    expect(response.status).toBe(423)
    expect(mockPerformFullDeploy).not.toHaveBeenCalled()
  })

  const WEBHOOK_GRAPH = {
    blocks: {
      hook: {
        id: 'hook',
        type: 'generic_webhook',
        name: 'Webhook',
        position: { x: 0, y: 0 },
        enabled: true,
        triggerMode: true,
        outputs: {},
        subBlocks: {
          selectedTriggerId: {
            id: 'selectedTriggerId',
            type: 'dropdown',
            value: 'generic_webhook',
          },
        },
      },
    },
    edges: [],
    loops: {},
    parallels: {},
  } as WorkflowState

  /**
   * v1 deploys through the orchestration directly, so the route must hand it
   * the webhook-trigger gate itself; the orchestration mock honours the
   * admission contract (a refusal admits nothing).
   */
  it.each([
    ['personal key', createPersonalApiKeyPrincipal({ userId: 'user-1' }), 403],
    [
      'workspace key, held to the group and workspace grants',
      createWorkspaceApiKeyPrincipal(),
      403,
    ],
  ])(
    'applies a group that withholds webhook triggers to a %s',
    async (_label, principal, status) => {
      mockCheckRateLimit.mockResolvedValue({ allowed: true, userId: 'user-1', principal })
      permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableWebhookTriggers: true,
      })
      triggersMockFns.mockIsTriggerValid.mockImplementation((id) => id === 'generic_webhook')
      v1LogsMetaMockFns.mockCreateApiResponse.mockImplementation((_data, limits) => ({
        body: { limits },
        headers: {},
      }))
      mockPerformFullDeploy.mockImplementation(async (params: { admitDraft: GraphAdmission }) => {
        const verdict = await params.admitDraft(WEBHOOK_GRAPH, db)
        const refusal = typeof verdict === 'function' ? await verdict(db) : verdict
        return refusal
          ? { success: false, error: refusal.message, errorCode: refusal.code }
          : { success: true, version: 4, activeDeployment: null, latestDeploymentAttempt: null }
      })

      const response = await POST(makeRequest('POST'), makeContext())

      expect(response.status).toBe(status)
      if (status === 403) {
        expect((await response.json()).error).toBe(
          "Creating a generic webhook trigger is not available under your organization's permission group"
        )
      }
    }
  )
})

describe('DELETE /api/v1/workflows/[id]/deploy', () => {
  beforeEach(() => {
    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      userId: 'user-1',
      principal: createPersonalApiKeyPrincipal({ userId: 'user-1' }),
    })
    mockValidateWorkspaceAccess.mockResolvedValue(null)
    workflowAuthzMockFns.mockGetActiveWorkflowRecord.mockResolvedValue(WORKFLOW_RECORD)
    workflowAuthzMockFns.mockAssertWorkflowMutable.mockResolvedValue(undefined)
    mockPerformFullUndeploy.mockResolvedValue({ success: true })
  })

  it('masks missing admin permission as 404', async () => {
    mockValidateWorkspaceAccess.mockResolvedValue(
      NextResponse.json({ error: 'Access denied' }, { status: 403 })
    )

    const response = await DELETE(makeRequest('DELETE'), makeContext())

    expect(response.status).toBe(404)
    expect(mockPerformFullUndeploy).not.toHaveBeenCalled()
  })
})
