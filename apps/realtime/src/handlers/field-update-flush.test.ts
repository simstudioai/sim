/**
 * Collaborators edit the same field while an earlier edit is still being stored. Drives the real
 * `subblock-update` and `variable-update` handlers against in-memory sockets: each edit may be
 * reported only once its own write has finished, because a client drops an operation it is told is
 * confirmed and never retries it.
 */
import { createDeferred } from '@sim/testing/helpers/deferred'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  databaseMock,
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing/mocks/database.mock'
import { schemaMock } from '@sim/testing/mocks/schema.mock'
import { workflowAuthzMock, workflowAuthzMockFns } from '@sim/testing/mocks/workflow-authz.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/db', () => databaseMock)
vi.mock('@sim/db/schema', () => schemaMock)
vi.mock('@sim/platform-authz/workflow', () => workflowAuthzMock)

import { setupSubblocksHandlers } from '@/handlers/subblocks'
import { setupVariablesHandlers } from '@/handlers/variables'
import type { IRoomManager } from '@/rooms'

const WORKFLOW_ID = 'workflow-1'
const TARGET_ID = 'target-1'
const DEBOUNCE_MS = 25

type Handler = (payload: unknown) => Promise<void>

/** A workflow room of in-memory clients, recording what each one is sent. */
function openRoom(socketIds: string[]) {
  const outcomes: Record<string, string[]> = {}
  const values: Record<string, unknown[]> = {}
  for (const id of socketIds) {
    outcomes[id] = []
    values[id] = []
  }
  const deliver = (recipients: string[]) => ({
    emit: (event: string, payload: { operationId?: string; value?: unknown }) => {
      for (const id of recipients) {
        if (payload.operationId) outcomes[id].push(`${event}:${payload.operationId}`)
        else values[id].push(payload.value)
      }
    },
  })
  const roomManager = {
    isReady: () => true,
    getRoomForSocket: async () => ({ type: 'workflow', id: WORKFLOW_ID }),
    getUserSession: async (id: string) => ({ userId: `user-${id}`, userName: id }),
    hasRoom: async () => true,
    getRoomUsers: async () =>
      socketIds.map((id) => ({ socketId: id, userId: `user-${id}`, role: 'write' })),
    updateUserActivity: async () => {},
    io: {
      to: (room: string) => ({
        ...deliver(room === WORKFLOW_ID ? socketIds : [room]),
        except: (excluded: string[]) => deliver(socketIds.filter((id) => !excluded.includes(id))),
      }),
    },
  } as unknown as IRoomManager

  const handlers: Record<string, Record<string, Handler>> = {}
  for (const id of socketIds) {
    handlers[id] = {}
    const socket = {
      id,
      on: (event: string, handler: Handler) => {
        handlers[id][event] = handler
      },
      emit: () => {},
    } as unknown as Parameters<typeof setupSubblocksHandlers>[0]
    setupSubblocksHandlers(socket, roomManager)
    setupVariablesHandlers(socket, roomManager)
  }
  return { handlers, outcomes, values }
}

describe.each([
  {
    event: 'subblock-update',
    field: { blockId: TARGET_ID, subblockId: 'code' },
    auditedUsers: [],
  },
  {
    event: 'variable-update',
    field: { variableId: TARGET_ID, field: 'value' },
    auditedUsers: ['user-alice', 'user-bob'],
  },
])('$event while an earlier one is being stored', ({ event, field, auditedUsers }) => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetDbChainMock()
    workflowAuthzMockFns.mockAuthorizeWorkflowByWorkspacePermission.mockResolvedValue({
      allowed: true,
      workspacePermission: 'write',
    })
    for (let read = 0; read < 6; read++) {
      queueTableRows(schemaMock.workflow, [
        { id: WORKFLOW_ID, variables: { [TARGET_ID]: { id: TARGET_ID, value: '' } } },
      ])
    }
    for (let read = 0; read < 3; read++) {
      queueTableRows(schemaMock.workflowBlocks, [
        { id: TARGET_ID, subBlocks: {}, locked: false, data: {} },
      ])
    }
    dbChainMockFns.returning.mockResolvedValue([{ id: TARGET_ID }])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** Alice's edit is mid-write when Bob's arrives; `release` lets her write finish. */
  async function overlappingEdits() {
    const room = openRoom(['alice', 'bob', 'carol'])
    const write = createDeferred<void>()
    dbChainMockFns.transaction.mockImplementationOnce(async (run) => {
      await write.promise
      return run(databaseMock.db)
    })
    const send = (socketId: string, value: string, operationId = `op-${socketId}`) =>
      room.handlers[socketId][event]({
        workflowId: WORKFLOW_ID,
        ...field,
        value,
        timestamp: Date.now(),
        operationId,
      })

    await send('alice', 'from alice')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    await send('bob', 'from bob')
    return {
      ...room,
      send,
      release: async () => {
        write.resolve()
        await vi.advanceTimersByTimeAsync(0)
      },
    }
  }

  it('reports the second edit as failed, never confirmed, when its own write fails', async () => {
    const { outcomes, release } = await overlappingEdits()
    await release()
    expect(outcomes).toEqual({ alice: ['operation-confirmed:op-alice'], bob: [], carol: [] })

    dbChainMockFns.transaction.mockRejectedValueOnce(new Error('connection lost'))
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(outcomes).toEqual({
      alice: ['operation-confirmed:op-alice'],
      bob: ['operation-failed:op-bob'],
      carol: [],
    })
  })

  it('sends the stored value to the first client and no superseded value to the second', async () => {
    const { values, release } = await overlappingEdits()
    await release()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    expect(values).toEqual({ alice: ['from bob'], bob: [], carol: ['from alice', 'from bob'] })
  })

  it('audits each edit as the user who made it', async () => {
    const { release } = await overlappingEdits()
    await release()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    const actors = auditMockFns.mockRecordAudit.mock.calls.map(([entry]) => entry.actorId)
    expect(actors).toEqual(auditedUsers)
  })

  it('stores and sends the edits in order when the second is due before the first is stored', async () => {
    const { outcomes, values, release } = await overlappingEdits()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(outcomes).toEqual({ alice: [], bob: [], carol: [] })
    await release()

    expect(values).toEqual({ alice: ['from bob'], bob: [], carol: ['from alice', 'from bob'] })
  })

  it('does not echo an edit to its sender when it joined one already waiting its turn', async () => {
    const { outcomes, values, send, release } = await overlappingEdits()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    await send('carol', 'from carol')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    await release()

    expect(outcomes.carol).toEqual(['operation-confirmed:op-carol'])
    expect(values.carol).toEqual([])
  })

  it('keeps an edit made after the first is stored behind the second still being stored', async () => {
    const { outcomes, send, release } = await overlappingEdits()
    await release()
    const write = createDeferred<void>()
    dbChainMockFns.transaction.mockImplementationOnce(async (run) => {
      await write.promise
      return run(databaseMock.db)
    })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    await send('carol', 'from carol')
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(outcomes).toEqual({ alice: ['operation-confirmed:op-alice'], bob: [], carol: [] })

    write.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(outcomes).toEqual({
      alice: ['operation-confirmed:op-alice'],
      bob: ['operation-confirmed:op-bob'],
      carol: ['operation-confirmed:op-carol'],
    })
  })

  it('answers a third edit that arrives while the second is being stored', async () => {
    const { outcomes, send, release } = await overlappingEdits()
    await release()
    const write = createDeferred<void>()
    dbChainMockFns.transaction.mockImplementationOnce(async (run) => {
      await write.promise
      return run(databaseMock.db)
    })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    await send('alice', 'from alice again', 'op-alice-2')
    write.resolve()
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)

    expect(outcomes).toEqual({
      alice: ['operation-confirmed:op-alice', 'operation-confirmed:op-alice-2'],
      bob: ['operation-confirmed:op-bob'],
      carol: [],
    })
  })
})
