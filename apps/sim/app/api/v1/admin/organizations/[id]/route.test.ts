import {
  createMockRequest,
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { rateLimiterMock } from '@sim/testing/mocks/rate-limiter.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const { mockDetachOrganizationWorkspacesTx, mockEnqueueResourceCleanup } = vi.hoisted(() => ({
  mockDetachOrganizationWorkspacesTx: vi.fn(),
  mockEnqueueResourceCleanup: vi.fn(),
}))

vi.mock('@/lib/workspaces/organization-workspaces', () => ({
  detachOrganizationWorkspacesTx: mockDetachOrganizationWorkspacesTx,
}))

vi.mock('@/lib/organizations/resource-cleanup', () => ({
  enqueueOrganizationResourceCleanup: mockEnqueueResourceCleanup,
}))

vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)
vi.mock('@sim/audit', () => auditMock)

import { DELETE } from '@/app/api/v1/admin/organizations/[id]/route'

const { mockRecordAudit: recordAudit, mockRecordAuditBatch: recordAuditBatch } = auditMockFns

const ADMIN_KEY = 'test-admin-key'
const ORG_ID = 'org-1'
const routeContext = createRouteContext({ id: ORG_ID })

function deleteRequest(confirmSlug?: string) {
  const query = confirmSlug === undefined ? '' : `?confirmSlug=${encodeURIComponent(confirmSlug)}`
  return createMockRequest(
    'DELETE',
    undefined,
    { 'x-admin-key': ADMIN_KEY },
    `http://localhost:3000/api/v1/admin/organizations/${ORG_ID}${query}`
  )
}

/** The tables the handler deleted from, in order. */
function deletedTables() {
  return dbChainMockFns.delete.mock.calls.map(([table]) => table)
}

/** Queues the organization lookup the handler runs before any guard. */
function queueOrganization(slug = 'acme-inc') {
  queueTableRows(schemaMock.organization, [{ id: ORG_ID, name: 'Acme', slug }])
}

describe('admin organization DELETE', () => {
  beforeEach(() => {
    resetDbChainMock()
    setEnv({ ADMIN_API_KEY: ADMIN_KEY })
    mockDetachOrganizationWorkspacesTx.mockResolvedValue({
      detachedWorkspaceIds: ['ws-1', 'ws-2'],
      billedAccountUserId: 'user-1',
      /** Returned rather than written, so the caller can emit them post-commit. */
      auditEntries: [],
    })
    mockEnqueueResourceCleanup.mockResolvedValue(undefined)
  })

  afterAll(() => {
    resetDbChainMock()
    resetEnvMock()
  })

  it('refuses when confirmSlug does not match the organization slug', async () => {
    queueOrganization('acme-inc')

    const response = await DELETE(deleteRequest('wrong-slug'), routeContext)

    expect(response.status).toBe(400)
    expect(mockDetachOrganizationWorkspacesTx).not.toHaveBeenCalled()
  })

  it('refuses with 409 while a subscription still references the organization', async () => {
    queueOrganization()
    queueTableRows(schemaMock.subscription, [{ id: 'sub-1', plan: 'enterprise' }])

    const response = await DELETE(deleteRequest('acme-inc'), routeContext)

    /**
     * `subscription.reference_id` has no foreign key, so deleting here would
     * strand the row and its Stripe billing against a dangling id.
     */
    expect(response.status).toBe(409)
    expect(mockDetachOrganizationWorkspacesTx).not.toHaveBeenCalled()
  })

  it('deletes webhook endpoints, detaches workspaces and enqueues resource cleanup before deleting in the same transaction', async () => {
    queueOrganization()
    queueTableRows(schemaMock.subscription, [])
    queueTableRows(schemaMock.member, [{ value: 3 }])

    const response = await DELETE(deleteRequest('acme-inc'), routeContext)

    expect(response.status).toBe(200)
    /**
     * The `ON DELETE SET NULL` foreign key alone would leave workspaces in
     * `organization` mode with a null org id and drop the organization's
     * storage ledger without crediting the new payer. The transaction is passed
     * through so the detach and the delete commit together.
     */
    expect(mockDetachOrganizationWorkspacesTx).toHaveBeenCalledWith(expect.anything(), ORG_ID)
    const tx = mockDetachOrganizationWorkspacesTx.mock.calls[0][0]
    expect(mockEnqueueResourceCleanup).toHaveBeenCalledExactlyOnceWith(tx, ORG_ID)
    /** With no endpoint left, nothing the detach does records a webhook event. */
    expect(deletedTables()).toEqual([
      schemaMock.organizationWebhookEndpoint,
      schemaMock.organization,
    ])
    const [endpointsDeleted, organizationDeleted] = dbChainMockFns.delete.mock.invocationCallOrder
    expect(endpointsDeleted).toBeLessThan(
      mockDetachOrganizationWorkspacesTx.mock.invocationCallOrder[0]
    )
    expect(mockDetachOrganizationWorkspacesTx.mock.invocationCallOrder[0]).toBeLessThan(
      mockEnqueueResourceCleanup.mock.invocationCallOrder[0]
    )
    expect(mockEnqueueResourceCleanup.mock.invocationCallOrder[0]).toBeLessThan(organizationDeleted)
    expect(dbChainMockFns.transaction).toHaveBeenCalledTimes(1)

    const body = await response.json()
    expect(body.data).toMatchObject({
      success: true,
      organizationId: ORG_ID,
      slug: 'acme-inc',
      membersRemoved: 3,
      workspacesDetached: 2,
    })
  })

  it('aborts the transaction before cascade and audit when durable cleanup cannot be queued', async () => {
    queueOrganization()
    queueTableRows(schemaMock.subscription, [])
    queueTableRows(schemaMock.member, [{ value: 3 }])
    mockEnqueueResourceCleanup.mockRejectedValueOnce(new Error('outbox unavailable'))

    const response = await DELETE(deleteRequest('acme-inc'), routeContext)

    expect(response.status).toBe(500)
    expect(mockDetachOrganizationWorkspacesTx).toHaveBeenCalledTimes(1)
    expect(mockEnqueueResourceCleanup).toHaveBeenCalledExactlyOnceWith(
      mockDetachOrganizationWorkspacesTx.mock.calls[0][0],
      ORG_ID
    )
    expect(deletedTables()).toEqual([schemaMock.organizationWebhookEndpoint])
    expect(recordAudit).not.toHaveBeenCalled()
    expect(recordAuditBatch).not.toHaveBeenCalled()
  })

  it('does not emit success audit after a cascade failure', async () => {
    queueOrganization()
    queueTableRows(schemaMock.subscription, [])
    queueTableRows(schemaMock.member, [{ value: 3 }])
    const deleteFrom = dbChainMockFns.delete.getMockImplementation()
    dbChainMockFns.delete.mockImplementation((table) => {
      if (table === schemaMock.organization) throw new Error('cascade unavailable')
      return deleteFrom?.(table)
    })

    const response = await DELETE(deleteRequest('acme-inc'), routeContext)

    expect(response.status).toBe(500)
    expect(mockEnqueueResourceCleanup).toHaveBeenCalledTimes(1)
    expect(recordAudit).not.toHaveBeenCalled()
    expect(recordAuditBatch).not.toHaveBeenCalled()
  })

  it('returns a retryable conflict if the workspace lock set changed', async () => {
    queueOrganization()
    queueTableRows(schemaMock.subscription, [])
    queueTableRows(schemaMock.member, [{ value: 3 }])
    const message = 'Organization workspaces changed during detachment; retry'
    mockDetachOrganizationWorkspacesTx.mockRejectedValueOnce(
      new OrchestrationError('conflict', message)
    )

    const response = await DELETE(deleteRequest('acme-inc'), routeContext)

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { message } })
    expect(mockEnqueueResourceCleanup).not.toHaveBeenCalled()
    expect(deletedTables()).toEqual([schemaMock.organizationWebhookEndpoint])
    expect(recordAudit).not.toHaveBeenCalled()
    expect(recordAuditBatch).not.toHaveBeenCalled()
  })
})
