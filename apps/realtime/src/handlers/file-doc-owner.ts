import type { FileDocOwner, FileDocTarget } from '@sim/realtime-protocol/file-doc-target'
import { isMeetingDocPart } from '@sim/realtime-protocol/rooms'
import {
  fetchFileDocPersist,
  fetchFileDocSeed,
  fetchMeetingDocPersist,
  fetchMeetingDocSeed,
  fetchProjectFileDocPersist,
  fetchProjectFileDocSeed,
  type PersistResult,
} from '@/handlers/file-doc-app'
import type { FileDocEditor } from '@/handlers/file-doc-store'

interface PersistenceActor {
  userId: string
  connectionId: string | null
}

interface FileDocOwnerAdapter {
  allowLocalSnapshotFallback: boolean
  tracksLifecycle: boolean
  seed(
    target: FileDocTarget,
    actor?: FileDocEditor
  ): Promise<{ update: Uint8Array; version: number } | null>
  persist(
    target: FileDocTarget,
    actor: PersistenceActor,
    state: Uint8Array,
    version?: number
  ): Promise<PersistResult>
}

function requireOwner(target: FileDocTarget, entityType: FileDocOwner['entityType']): string {
  if (!target.owner || target.owner.entityType !== entityType || !target.owner.entityId)
    throw new Error('Document has no canonical owner context')
  return target.owner.entityId
}

function requireSocketActor(actor?: PersistenceActor) {
  if (!actor?.userId || !actor.connectionId)
    throw new Error('Document callback requires an authenticated editor')
  return { userId: actor.userId, connectionId: actor.connectionId }
}

function projectRequest(target: FileDocTarget, actor?: PersistenceActor) {
  return {
    ...requireSocketActor(actor),
    projectId: requireOwner(target, 'project'),
    fileId: target.fileId,
  }
}

function meetingRequest(target: FileDocTarget, actor?: PersistenceActor) {
  if (!isMeetingDocPart(target.fileId)) throw new Error('Invalid meeting document')
  return {
    ...requireSocketActor(actor),
    meetingId: requireOwner(target, 'meeting'),
    part: target.fileId,
  }
}

const OWNER_ADAPTERS: Record<FileDocOwner['entityType'], FileDocOwnerAdapter> = {
  workspace: {
    allowLocalSnapshotFallback: true,
    tracksLifecycle: false,
    seed: (target) => fetchFileDocSeed(requireOwner(target, 'workspace'), target.fileId),
    persist: (target, actor, state, version) =>
      fetchFileDocPersist(
        requireOwner(target, 'workspace'),
        target.fileId,
        actor.userId,
        state,
        version
      ),
  },
  project: {
    allowLocalSnapshotFallback: false,
    tracksLifecycle: true,
    seed: (target, actor) => fetchProjectFileDocSeed(projectRequest(target, actor)),
    persist: (target, actor, state, version) =>
      fetchProjectFileDocPersist(projectRequest(target, actor), state, version),
  },
  meeting: {
    allowLocalSnapshotFallback: false,
    tracksLifecycle: true,
    seed: (target, actor) => fetchMeetingDocSeed(meetingRequest(target, actor)),
    persist: (target, actor, state, version) =>
      fetchMeetingDocPersist(meetingRequest(target, actor), state, version),
  },
}

/** Select callbacks only after the document's canonical owner has been resolved. */
export function fileDocOwnerAdapter(owner: FileDocOwner): FileDocOwnerAdapter {
  const type = owner.entityType
  if (!Object.hasOwn(OWNER_ADAPTERS, type)) throw new Error('Unsupported document owner')
  return OWNER_ADAPTERS[type]
}
