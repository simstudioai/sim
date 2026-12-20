import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { assertWorkflowMutable, WorkflowLockedError } from '@sim/platform-authz/workflow'
import { VARIABLE_OPERATIONS } from '@sim/realtime-protocol/constants'
import { ROOM_TYPES } from '@sim/realtime-protocol/rooms'
import { getErrorMessage } from '@sim/utils/errors'
import { eq } from 'drizzle-orm'
import type { AuthenticatedSocket } from '@/middleware/auth'
import { checkWorkflowOperationPermission } from '@/middleware/permissions'
import { type IRoomManager, workflowRoom as wf } from '@/rooms'

const logger = createLogger('VariablesHandlers')

/** Debounce interval for coalescing rapid variable updates before persisting */
const DEBOUNCE_INTERVAL_MS = 25

type PendingVariable = {
  /** Newest value, until a flush takes it. */
  latest?: { variableId: string; field: string; value: any; timestamp: number }
  timeout?: NodeJS.Timeout
  /** Settles with the last flush due, so one field's flushes run one at a time, in order. */
  lastFlush: Promise<void>
  /** Operations no flush has taken yet, by the socket to answer. */
  opToSocket: Map<string, string>
  /** Most recent writer, used as the audit actor when the coalesced update is persisted. */
  actorId: string
  actorName?: string
}

// Keyed by `${workflowId}:${variableId}:${field}`
const pendingVariableUpdates = new Map<string, PendingVariable>()

/**
 * Cleans up pending updates for a disconnected socket.
 * Removes the socket's operationIds from pending updates to prevent memory leaks.
 */
export function cleanupPendingVariablesForSocket(socketId: string): void {
  for (const [, pending] of pendingVariableUpdates.entries()) {
    for (const [opId, sid] of pending.opToSocket.entries()) {
      if (sid === socketId) {
        pending.opToSocket.delete(opId)
      }
    }
  }
}

export function setupVariablesHandlers(socket: AuthenticatedSocket, roomManager: IRoomManager) {
  socket.on('variable-update', async (data) => {
    const { workflowId: payloadWorkflowId, variableId, field, value, timestamp, operationId } = data

    if (!roomManager.isReady()) {
      socket.emit('operation-forbidden', {
        type: 'ROOM_MANAGER_UNAVAILABLE',
        message: 'Realtime unavailable',
      })
      if (operationId) {
        socket.emit('operation-failed', {
          operationId,
          error: 'Realtime unavailable',
          retryable: true,
        })
      }
      return
    }

    try {
      const sessionWorkflowId =
        (await roomManager.getRoomForSocket(socket.id, ROOM_TYPES.WORKFLOW))?.id ?? null
      const session = await roomManager.getUserSession(socket.id)

      if (!sessionWorkflowId || !session) {
        logger.debug(`Ignoring variable update: socket not connected to any workflow room`, {
          socketId: socket.id,
          hasWorkflowId: !!sessionWorkflowId,
          hasSession: !!session,
        })
        socket.emit('operation-forbidden', {
          type: 'SESSION_ERROR',
          message: 'Session expired, please rejoin workflow',
        })
        if (operationId) {
          socket.emit('operation-failed', { operationId, error: 'Session expired' })
        }
        return
      }

      const workflowId = payloadWorkflowId || sessionWorkflowId

      if (payloadWorkflowId && payloadWorkflowId !== sessionWorkflowId) {
        logger.warn('Workflow ID mismatch in variable update', {
          payloadWorkflowId,
          sessionWorkflowId,
          socketId: socket.id,
        })
        if (operationId) {
          socket.emit('operation-failed', {
            operationId,
            error: 'Workflow ID mismatch',
            retryable: true,
          })
        }
        return
      }

      const hasRoom = await roomManager.hasRoom(wf(workflowId))
      if (!hasRoom) {
        logger.debug(`Ignoring variable update: workflow room not found`, {
          socketId: socket.id,
          workflowId,
          variableId,
          field,
        })
        return
      }

      const users = await roomManager.getRoomUsers(wf(workflowId))
      const userPresence = users.find((user) => user.socketId === socket.id)
      if (!userPresence) {
        socket.emit('operation-forbidden', {
          type: 'SESSION_ERROR',
          message: 'User session not found',
          operation: VARIABLE_OPERATIONS.UPDATE,
          target: 'variable',
        })
        if (operationId) {
          socket.emit('operation-failed', {
            operationId,
            error: 'User session not found',
            retryable: true,
          })
        }
        return
      }

      const permissionCheck = await checkWorkflowOperationPermission(
        session.userId,
        workflowId,
        VARIABLE_OPERATIONS.UPDATE,
        userPresence.role
      )
      if (!permissionCheck.allowed) {
        socket.emit('operation-forbidden', {
          type: 'INSUFFICIENT_PERMISSIONS',
          message: permissionCheck.reason || 'Insufficient permissions',
          operation: VARIABLE_OPERATIONS.UPDATE,
          target: 'variable',
        })
        if (operationId) {
          socket.emit('operation-failed', {
            operationId,
            error: permissionCheck.reason || 'Insufficient permissions',
            retryable: false,
          })
        }
        return
      }

      try {
        await assertWorkflowMutable(workflowId)
      } catch (error) {
        if (error instanceof WorkflowLockedError) {
          socket.emit('operation-forbidden', {
            type: 'WORKFLOW_LOCKED',
            message: error.message,
            operation: VARIABLE_OPERATIONS.UPDATE,
            target: 'variable',
          })
          if (operationId) {
            socket.emit('operation-failed', {
              operationId,
              error: error.message,
              retryable: false,
            })
          }
          return
        }
        throw error
      }

      // Update user activity
      await roomManager.updateUserActivity(wf(workflowId), socket.id, { lastActivity: Date.now() })

      const debouncedKey = `${workflowId}:${variableId}:${field}`
      const pending: PendingVariable = pendingVariableUpdates.get(debouncedKey) ?? {
        opToSocket: new Map(),
        lastFlush: Promise.resolve(),
        actorId: session.userId,
      }
      pendingVariableUpdates.set(debouncedKey, pending)
      pending.latest = { variableId, field, value, timestamp }
      pending.actorId = session.userId
      pending.actorName = session.userName
      if (operationId) pending.opToSocket.set(operationId, socket.id)
      clearTimeout(pending.timeout)
      const timeout = setTimeout(async () => {
        pending.lastFlush = pending.lastFlush.then(() =>
          flushVariableUpdate(workflowId, pending, roomManager)
        )
        await pending.lastFlush
        // A newer update has its own timer and still needs this entry.
        if (pending.timeout === timeout) pendingVariableUpdates.delete(debouncedKey)
      }, DEBOUNCE_INTERVAL_MS)
      pending.timeout = timeout
    } catch (error) {
      logger.error('Error handling variable update:', error)

      const errorMessage = getErrorMessage(error, 'Unknown error')

      if (operationId) {
        socket.emit('operation-failed', {
          operationId,
          error: errorMessage,
          retryable: true,
        })
      }

      socket.emit('operation-error', {
        type: 'VARIABLE_UPDATE_FAILED',
        message: `Failed to update variable ${variableId}.${field}: ${errorMessage}`,
        operation: 'variable-update',
        target: 'variable',
      })
    }
  })
}

async function flushVariableUpdate(
  workflowId: string,
  pending: PendingVariable,
  roomManager: IRoomManager
) {
  // Take the value with its own operations: one that arrives while this is being stored belongs to
  // the next flush, and must not be answered before its value is persisted.
  const { latest, opToSocket: operations, actorId, actorName } = pending
  if (!latest) return
  pending.latest = undefined
  pending.opToSocket = new Map()

  const { variableId, field, value, timestamp } = latest
  const io = roomManager.io

  try {
    const workflowExists = await db
      .select({
        id: workflow.id,
        name: workflow.name,
        workspaceId: workflow.workspaceId,
      })
      .from(workflow)
      .where(eq(workflow.id, workflowId))
      .limit(1)

    if (workflowExists.length === 0) {
      operations.forEach((socketId, opId) => {
        io.to(socketId).emit('operation-failed', {
          operationId: opId,
          error: 'Workflow not found',
          retryable: true,
        })
      })
      return
    }

    try {
      await assertWorkflowMutable(workflowId)
    } catch (error) {
      if (error instanceof WorkflowLockedError) {
        operations.forEach((socketId, opId) => {
          io.to(socketId).emit('operation-failed', {
            operationId: opId,
            error: error.message,
            retryable: false,
          })
        })
        return
      }
      throw error
    }

    let updateSuccessful = false
    await db.transaction(async (tx) => {
      // Locked for the read-modify-write, as the subblock flush is: otherwise a writer that
      // rewrites the variables under the row lock (a source apply) commits between this read and
      // the update below, which then writes the stale variables back over its change.
      const [workflowRecord] = await tx
        .select({ variables: workflow.variables })
        .from(workflow)
        .where(eq(workflow.id, workflowId))
        .limit(1)
        .for('no key update')

      if (!workflowRecord) {
        return
      }

      const variables = (workflowRecord.variables as any) || {}
      if (!variables[variableId]) {
        return
      }

      variables[variableId] = {
        ...variables[variableId],
        [field]: value,
      }

      await tx
        .update(workflow)
        .set({ variables, updatedAt: new Date() })
        .where(eq(workflow.id, workflowId))

      updateSuccessful = true
    })

    if (updateSuccessful) {
      const workflowRow = workflowExists[0]
      recordAudit({
        workspaceId: workflowRow.workspaceId ?? null,
        actorId,
        actorName,
        action: AuditAction.WORKFLOW_VARIABLES_UPDATED,
        resourceType: AuditResourceType.WORKFLOW,
        resourceId: workflowId,
        resourceName: workflowRow.name ?? undefined,
        description: `Updated workflow variables`,
        metadata: { variableId, field },
      })

      // Broadcast to room excluding all senders (works cross-pod via Redis adapter), and those whose
      // newer value is waiting for the next flush, which would not send it back to them
      const senderSocketIds = [...operations.values(), ...pending.opToSocket.values()]
      const broadcastPayload = {
        workflowId,
        variableId,
        field,
        value,
        timestamp,
      }
      if (senderSocketIds.length > 0) {
        io.to(workflowId).except(senderSocketIds).emit('variable-update', broadcastPayload)
      } else {
        io.to(workflowId).emit('variable-update', broadcastPayload)
      }

      // Confirm all coalesced operationIds (io.to(socketId) works cross-pod)
      operations.forEach((socketId, opId) => {
        io.to(socketId).emit('operation-confirmed', {
          operationId: opId,
          serverTimestamp: Date.now(),
        })
      })

      logger.debug(`Flushed variable update ${workflowId}: ${variableId}.${field}`)
    } else {
      operations.forEach((socketId, opId) => {
        io.to(socketId).emit('operation-failed', {
          operationId: opId,
          error: 'Variable no longer exists',
          retryable: true,
        })
      })
    }
  } catch (error) {
    logger.error('Error flushing variable update:', error)
    operations.forEach((socketId, opId) => {
      io.to(socketId).emit('operation-failed', {
        operationId: opId,
        error: getErrorMessage(error, 'Unknown error'),
        retryable: true,
      })
    })
  }
}
