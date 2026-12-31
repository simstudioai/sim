import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { databaseMock, drizzleOrmMock } from '@sim/testing/mocks/database.mock'
import { loggerMock } from '@sim/testing/mocks/logger.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/db', () => databaseMock)
vi.mock('drizzle-orm', () => drizzleOrmMock)
vi.mock('@sim/logger', () => loggerMock)

import { getRequestContext } from '@sim/logger'
import { AuditAction, AuditResourceType, recordAccessDenied } from './index'

type AccessDeniedEntry = Parameters<typeof recordAccessDenied>[0]

const WINDOW_MS = 5 * 60_000

function denial(
  overrides: Partial<AccessDeniedEntry['params']> &
    Pick<Partial<AccessDeniedEntry>, 'key' | 'occurrenceMetadata'> & { ip?: string } = {}
): AccessDeniedEntry {
  const { key = 'files.delete', ip = '203.0.113.1', occurrenceMetadata, ...params } = overrides
  return {
    key,
    occurrenceMetadata,
    params: {
      workspaceId: 'ws-1',
      actorId: null,
      action: AuditAction.ACCESS_DENIED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: 'ws-1',
      description: 'Refused files.delete',
      request: { headers: new Headers({ 'x-forwarded-for': ip }) },
      ...params,
    },
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0)
const rows = () => dbChainMockFns.values.mock.calls.map(([row]) => row as Record<string, unknown>)

describe('recordAccessDenied', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetDbChainMock()
    dbChainMockFns.values.mockClear()
  })

  /** Two quiet windows close every refusal a test left open, so none reaches the next test. */
  afterEach(async () => {
    vi.mocked(getRequestContext).mockReturnValue(undefined)
    await vi.advanceTimersByTimeAsync(2 * WINDOW_MS)
    vi.useRealTimers()
  })

  it('writes the first refusal at once and its repeats as one counted row', async () => {
    recordAccessDenied(denial())
    await settle()
    expect(rows()).toEqual([
      expect.objectContaining({ description: 'Refused files.delete', ipAddress: '203.0.113.1' }),
    ])

    for (let index = 0; index < 500; index += 1) recordAccessDenied(denial())
    await settle()
    expect(rows()).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(WINDOW_MS)
    expect(rows()).toHaveLength(2)
    expect(rows()[1]).toMatchObject({
      description: 'Refused files.delete (500 more times)',
      resourceId: 'ws-1',
      ipAddress: '203.0.113.1',
      metadata: { rollup: { entries: 500 } },
    })
  })

  it('names the run of the first refusal only on its own row', async () => {
    for (const executionId of ['run-1', 'run-2', 'run-3']) {
      recordAccessDenied(
        denial({ metadata: { toolId: 'gmail_send' }, occurrenceMetadata: { executionId } })
      )
    }
    await vi.advanceTimersByTimeAsync(WINDOW_MS)

    expect(rows()[0].metadata).toMatchObject({ toolId: 'gmail_send', executionId: 'run-1' })
    expect(rows()[1].metadata).toMatchObject({ toolId: 'gmail_send', rollup: { entries: 2 } })
    expect(rows()[1].metadata).not.toHaveProperty('executionId')
  })

  it('writes nothing more for a refusal that did not repeat, then reports a later one at once', async () => {
    recordAccessDenied(denial())
    await vi.advanceTimersByTimeAsync(WINDOW_MS)
    expect(rows()).toHaveLength(1)

    recordAccessDenied(denial())
    await settle()
    expect(rows()).toHaveLength(2)
  })

  it('samples resource ids instead of writing a row for each', async () => {
    for (let index = 0; index < 1_000; index += 1) {
      recordAccessDenied(denial({ resourceId: `file-${index}`, resourceName: `File ${index}` }))
    }
    await vi.advanceTimersByTimeAsync(WINDOW_MS)

    expect(rows()).toHaveLength(2)
    expect(rows()[1].resourceId).toBeUndefined()
    expect(rows()[1].resourceName).toBeUndefined()
    expect((rows()[1].metadata as { resourceIds: string[] }).resourceIds).toHaveLength(10)
  })

  it('caps the rows one caller causes by varying addresses and keys', async () => {
    for (let index = 0; index < 5_000; index += 1) {
      recordAccessDenied(denial({ key: `key-${index}`, ip: `198.51.${index >> 8}.${index & 255}` }))
    }
    await settle()
    expect(rows()).toHaveLength(21)

    await vi.advanceTimersByTimeAsync(WINDOW_MS)
    expect(rows()).toHaveLength(22)
    expect(rows()[21]).toMatchObject({
      ipAddress: undefined,
      metadata: { rollup: { entries: 4_979 } },
    })
  })

  it('keeps refusals of different resource types apart once a caller has too many to list', async () => {
    for (let index = 0; index < 100; index += 1) {
      recordAccessDenied(denial({ key: `workspace-${index}` }))
      recordAccessDenied(
        denial({
          key: `tool-${index}`,
          resourceType: AuditResourceType.TOOL,
          resourceId: `tool-${index}`,
        })
      )
    }
    await vi.advanceTimersByTimeAsync(WINDOW_MS)

    const merged = rows().filter(({ metadata }) => (metadata as { rollup?: object }).rollup)
    expect(merged.map(({ resourceType }) => resourceType).sort()).toEqual(['tool', 'workspace'])
  })

  it('still lists a member by name while anonymous callers exhaust their share', async () => {
    for (let index = 0; index < 100; index += 1) {
      recordAccessDenied(denial({ ip: `198.51.100.${index}` }))
    }
    await settle()
    dbChainMockFns.values.mockClear()

    recordAccessDenied(denial({ actorId: 'user-1', actorName: 'Member' }))
    await settle()
    expect(rows()).toEqual([
      expect.objectContaining({ actorId: 'user-1', description: 'Refused files.delete' }),
    ])
  })

  it('caps what the process holds across tenants, and recovers once the windows close', async () => {
    for (let index = 0; index < 3_000; index += 1) {
      recordAccessDenied(denial({ workspaceId: `ws-${index}` }))
    }
    await settle()
    expect(rows()).toHaveLength(1_000)

    await vi.advanceTimersByTimeAsync(WINDOW_MS)
    recordAccessDenied(denial({ workspaceId: 'ws-late' }))
    await settle()
    expect(rows()).toHaveLength(1_001)
  })

  it('leaves out the session of a caller it does not name', async () => {
    vi.mocked(getRequestContext).mockReturnValue({
      requestId: 'request-1',
      session: { id: 'session-1', impersonatedBy: 'operator-1' },
    })
    recordAccessDenied(denial())
    recordAccessDenied(denial({ actorId: 'user-1', actorName: 'Member' }))
    await settle()

    expect(rows().map((row) => (row.metadata as { context: unknown }).context)).toEqual([
      { requestId: 'request-1' },
      { requestId: 'request-1', sessionId: 'session-1', impersonatedBy: 'operator-1' },
    ])
  })

  it('never throws, whether the insert or reading the request fails', async () => {
    dbChainMockFns.values.mockImplementation(() => Promise.reject(new Error('DB down')))
    expect(() => recordAccessDenied(denial())).not.toThrow()
    const unreadable = {
      headers: {
        get: () => {
          throw new Error('unreadable')
        },
      },
    }
    expect(() => recordAccessDenied(denial({ request: unreadable }))).not.toThrow()
    await settle()
  })
})
