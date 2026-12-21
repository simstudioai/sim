import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { databaseMock, drizzleOrmMock } from '@sim/testing/mocks/database.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import { loggerMock } from '@sim/testing/mocks/logger.mock'
import { schemaMock } from '@sim/testing/mocks/schema.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/db', () => databaseMock)
vi.mock('drizzle-orm', () => drizzleOrmMock)
vi.mock('@sim/logger', () => loggerMock)
vi.mock('@sim/utils/id', () => idMock)

import { sleep } from '@sim/utils/helpers'
import {
  AuditAction,
  AuditResourceType,
  recordAudit,
  recordAuditBatch,
  recordAuditOnce,
  servedRequest,
} from './index'

idMockFns.mockGenerateId.mockReturnValue('test-uuid-123')
idMockFns.mockGenerateShortId.mockReturnValue('test-id-123')

const flush = () => sleep(10)

describe('recordAudit', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('awaits an idempotent audit insert under the caller-owned ID', async () => {
    await recordAuditOnce('admin-refund:operation-1', {
      actorId: 'user-1',
      actorName: 'Test User',
      actorEmail: 'test@example.com',
      action: AuditAction.SUBSCRIPTION_REFUNDED,
      resourceType: AuditResourceType.SUBSCRIPTION,
      resourceId: 'subscription-1',
    })

    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'admin-refund:operation-1',
        action: 'subscription.refunded',
        resourceId: 'subscription-1',
      })
    )
    expect(dbChainMockFns.onConflictDoNothing).toHaveBeenCalledWith({
      target: schemaMock.auditLog.id,
    })
  })

  it('does not throw when the database insert fails', async () => {
    dbChainMockFns.values.mockImplementation(() => Promise.reject(new Error('DB connection lost')))

    expect(() => {
      recordAudit({
        workspaceId: 'ws-1',
        actorId: 'user-1',
        actorName: 'Test',
        actorEmail: 'test@test.com',
        action: AuditAction.WORKFLOW_DELETED,
        resourceType: AuditResourceType.WORKFLOW,
      })
    }).not.toThrow()

    await flush()
  })

  describe('lazy actor resolution', () => {
    it('nulls the actor FK when the lookup throws so the insert cannot FK-violate', async () => {
      dbChainMockFns.limit.mockRejectedValue(new Error('DB down'))

      recordAudit({
        workspaceId: 'ws-1',
        actorId: 'admin-api',
        action: AuditAction.KNOWLEDGE_BASE_CREATED,
        resourceType: AuditResourceType.KNOWLEDGE_BASE,
      })

      await flush()

      expect(dbChainMockFns.select).toHaveBeenCalledTimes(1)
      expect(dbChainMockFns.values).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: null,
          actorName: 'Admin API',
          actorEmail: undefined,
        })
      )
    })

    it('nulls the actor FK and labels it System when the user is not found', async () => {
      dbChainMockFns.limit.mockResolvedValue([])

      recordAudit({
        workspaceId: 'ws-1',
        actorId: 'deleted-user',
        action: AuditAction.WORKFLOW_DELETED,
        resourceType: AuditResourceType.WORKFLOW,
      })

      await flush()

      expect(dbChainMockFns.select).toHaveBeenCalledTimes(1)
      expect(dbChainMockFns.values).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: null,
          actorName: 'System',
          actorEmail: undefined,
        })
      )
    })
  })
})

describe('request context', () => {
  const headers = new Headers({ 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Mozilla/5.0' })
  const entry = {
    workspaceId: 'ws-1',
    actorId: 'user-1',
    actorName: 'Test',
    actorEmail: 'test@test.com',
    action: AuditAction.WORKFLOW_DELETED,
    resourceType: AuditResourceType.WORKFLOW,
  } as const

  beforeEach(() => {
    resetDbChainMock()
  })

  it('names the operator, session, and client behind an entry whose caller passed no request', async () => {
    loggerMock.getRequestContext.mockReturnValue({
      requestId: 'request-1',
      auth: { kind: 'session' },
      session: { id: 'session-1', impersonatedBy: 'operator-1' },
      headers,
    })

    await recordAuditOnce('entry-1', entry)

    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({
        ipAddress: '203.0.113.7',
        userAgent: 'Mozilla/5.0',
        metadata: {
          context: {
            requestId: 'request-1',
            sessionId: 'session-1',
            impersonatedBy: 'operator-1',
          },
        },
      })
    )
  })

  it.each([undefined, 'internal_jwt', 'delegated', 'system'])(
    'never passes off the address of a %s caller as the actor’s',
    async (kind) => {
      loggerMock.getRequestContext.mockReturnValue({
        requestId: 'request-1',
        ...(kind ? { auth: { kind } } : {}),
        headers,
      })

      await recordAuditOnce('entry-1', entry)

      expect(dbChainMockFns.values).toHaveBeenCalledWith(
        expect.objectContaining({ ipAddress: undefined, userAgent: undefined })
      )
    }
  )

  it('keeps the address and session of a signed-in visitor out of an entry that names no one', async () => {
    loggerMock.getRequestContext.mockReturnValue({
      requestId: 'request-1',
      auth: { kind: 'session' },
      session: { id: 'visitor-session', impersonatedBy: 'operator-1' },
      headers,
    })

    await recordAuditOnce('entry-1', { ...entry, actorId: null })

    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({
        ipAddress: undefined,
        userAgent: undefined,
        metadata: { context: { requestId: 'request-1' } },
      })
    )
  })

  it('keeps the address behind a shared key, which names no person', async () => {
    loggerMock.getRequestContext.mockReturnValue({
      requestId: 'request-1',
      auth: { kind: 'workspace_api_key' },
      headers,
    })

    await recordAuditOnce('entry-1', { ...entry, actorId: null })

    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({ ipAddress: '203.0.113.7' })
    )
  })

  it.each([
    [undefined, true],
    ['personal_api_key', true],
    ['internal_jwt', false],
  ])('serves the address behind a refused %s caller: %s', (kind, served) => {
    loggerMock.getRequestContext.mockReturnValue({
      requestId: 'request-1',
      ...(kind ? { auth: { kind } } : {}),
      headers,
    })
    expect(servedRequest()).toEqual(served ? { headers } : undefined)
  })

  it('stores nothing of the request with an entry its caller is not the subject of', async () => {
    loggerMock.getRequestContext.mockReturnValue({
      requestId: 'request-1',
      auth: { kind: 'session' },
      session: { id: 'session-1' },
      headers,
    })

    await recordAuditOnce('entry-1', { ...entry, detached: true })

    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({ ipAddress: undefined, userAgent: undefined, metadata: {} })
    )
  })

  it('drops only the oversized fields of an entry too large for a SIEM to accept', async () => {
    loggerMock.getRequestContext.mockReturnValue(undefined)

    await recordAuditOnce('entry-1', {
      ...entry,
      metadata: { organizationId: 'org-1', updatedKeys: Array(5_000).fill('A_LONG_SECRET_NAME') },
    })

    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { organizationId: 'org-1', truncatedFields: ['updatedKeys'] },
      })
    )
  })
})

describe('recordAuditBatch', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('does not throw when the batch insert fails', async () => {
    dbChainMockFns.values.mockImplementation(() => Promise.reject(new Error('DB connection lost')))

    expect(() => {
      recordAuditBatch([
        {
          workspaceId: 'ws-1',
          actorId: null,
          actorName: 'Billing System',
          action: AuditAction.WORKSPACE_UPDATED,
          resourceType: AuditResourceType.WORKSPACE,
        },
      ])
    }).not.toThrow()

    await flush()
  })
})
