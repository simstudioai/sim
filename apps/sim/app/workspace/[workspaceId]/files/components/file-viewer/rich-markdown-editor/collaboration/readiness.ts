import { FILE_DOC_SEED } from '@sim/realtime-protocol/file-doc'
import type * as Y from 'yjs'

export type CollaborationStatus = 'connecting' | 'ready' | 'reconnecting' | 'fatal'

/** Inputs that determine whether the collaborative editor can currently accept writes. */
export interface CollabReadinessInputs {
  /** The provider's current-session synchronization state. */
  synced: boolean
  /** Whether the shared doc carries the seed flag. */
  seeded: boolean
  /** A terminal rejection or access revocation prevents further synchronization and editing. */
  fatal: boolean
}

/** A document is writable only while this connection has synced the server-seeded Yjs document. */
export function isCollabReady(input: CollabReadinessInputs): boolean {
  return input.synced && input.seeded && !input.fatal
}

/** Whether the shared document has nothing to show yet, so the saved copy stands in for it. */
export function awaitsSharedContent(status: CollaborationStatus, doc: Y.Doc | undefined): boolean {
  return (
    status === 'connecting' ||
    (status !== 'ready' && doc?.getMap(FILE_DOC_SEED.configMap).get(FILE_DOC_SEED.flag) !== true)
  )
}
