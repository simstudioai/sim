import { runWithRequestContext } from '@sim/logger'
import { INVALIDATION_ROOM_TYPES } from '@sim/realtime-protocol/rooms'
import { setupConnectionHandlers } from '@/handlers/connection'
import { setupWorkspaceFileDocHandlers } from '@/handlers/file-doc'
import { setupOperationsHandlers } from '@/handlers/operations'
import { setupPresenceHandlers } from '@/handlers/presence'
import { setupSubblocksHandlers } from '@/handlers/subblocks'
import { setupTablesHandlers } from '@/handlers/tables'
import { setupVariablesHandlers } from '@/handlers/variables'
import { setupWorkflowHandlers } from '@/handlers/workflow'
import { setupWorkspaceInvalidationRoom } from '@/handlers/workspace-invalidation-room'
import type { AuthenticatedSocket } from '@/middleware/auth'
import type { IRoomManager } from '@/rooms'

export function setupAllHandlers(socket: AuthenticatedSocket, roomManager: IRoomManager) {
  /** Every event runs as its session, so an audit entry it leads to names an impersonating admin. */
  socket.use((_event, next) => {
    if (!socket.sessionId) return next()
    const { id: requestId, sessionId, impersonatedBy } = socket
    runWithRequestContext(
      { requestId, session: { id: sessionId, ...(impersonatedBy ? { impersonatedBy } : {}) } },
      next
    )
  })
  setupWorkflowHandlers(socket, roomManager)
  setupOperationsHandlers(socket, roomManager)
  setupSubblocksHandlers(socket, roomManager)
  setupVariablesHandlers(socket, roomManager)
  setupPresenceHandlers(socket, roomManager)
  for (const roomType of INVALIDATION_ROOM_TYPES) {
    setupWorkspaceInvalidationRoom(socket, roomManager, roomType)
  }
  setupWorkspaceFileDocHandlers(socket, roomManager)
  setupTablesHandlers(socket, roomManager)
  setupConnectionHandlers(socket, roomManager)
}
