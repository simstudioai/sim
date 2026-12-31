import { dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { databaseMock, drizzleOrmMock } from '@sim/testing/mocks/database.mock'
import { loggerMock } from '@sim/testing/mocks/logger.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/db', () => databaseMock)
vi.mock('drizzle-orm', () => drizzleOrmMock)
vi.mock('@sim/logger', () => loggerMock)

import { AuditAction, AuditResourceType, flushAuditRollups, recordAuditRollup } from './index'

function recordEdit(actorId: string) {
  recordAuditRollup({
    key: 'edit',
    params: {
      workspaceId: 'workspace-1',
      actorId,
      actorName: actorId,
      action: AuditAction.WORKFLOW_UPDATED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: 'workflow-1',
      metadata: { edits: 1 },
    },
    rollupMetadata: {},
    counters: { edits: 1 },
    identifiers: {},
    windowMs: 60_000,
    describe: ({ entries }) => `${entries} edits`,
  })
}

describe('a rollup with a long window', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('stays one row per person however many edits they make, and a flush writes it', async () => {
    for (let edit = 0; edit < 250; edit += 1) recordEdit('user-1')
    recordEdit('user-2')
    expect(dbChainMockFns.values).not.toHaveBeenCalled()

    await flushAuditRollups()

    expect(dbChainMockFns.values).toHaveBeenCalledTimes(2)
    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'user-1',
        description: '250 edits',
        metadata: expect.objectContaining({ edits: 250 }),
      })
    )
  })

  it('waits for a write already in flight before a flush returns', async () => {
    let finishWrite: () => void = () => {}
    dbChainMockFns.values.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishWrite = resolve))
    )
    recordEdit('user-1')
    const first = flushAuditRollups()
    await vi.waitFor(() => expect(dbChainMockFns.values).toHaveBeenCalledTimes(1))

    let secondReturned = false
    const second = flushAuditRollups().then(() => {
      secondReturned = true
    })
    await Promise.resolve()
    expect(secondReturned).toBe(false)

    finishWrite()
    await Promise.all([first, second])
    expect(secondReturned).toBe(true)
  })
})
