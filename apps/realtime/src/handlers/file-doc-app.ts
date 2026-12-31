import { isPermissionType } from '@sim/platform-authz/predicates'
import type { RoomAuthorizationResult } from '@sim/platform-authz/rooms'
import { FILE_DOC_INTERNAL_HEADERS, FILE_DOC_TIMEOUTS } from '@sim/realtime-protocol/file-doc'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { toRecord } from '@sim/utils/object'
import { env, getBaseUrl } from '@/env'

/**
 * The relay's client for the app's internal file-doc endpoints. The app owns the markdown↔Yjs
 * conversion engine (TipTap + jsdom) and blob/DB access; the relay owns the live document. So for any
 * operation that needs conversion, the relay delegates here over the shared `x-api-key` channel. The
 * timeouts (and their ordering vs. the app-side bounds) live in the shared `FILE_DOC_TIMEOUTS`.
 */

function postToApp(
  path: string,
  payload: unknown,
  timeoutMs: number,
  actor?: { userId: string; connectionId: string }
): Promise<Response> {
  return fetch(`${getBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.INTERNAL_API_SECRET,
      ...(actor
        ? {
            [FILE_DOC_INTERNAL_HEADERS.userId]: actor.userId,
            [FILE_DOC_INTERNAL_HEADERS.connectionId]: actor.connectionId,
          }
        : {}),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
}

/**
 * Resolve a user's access to a workspace file's document room through the app. Only a decision in
 * the body denies; any other answer throws, so an outage is never read as a revocation.
 */
export async function fetchFileDocAccess(
  fileId: string,
  userId: string
): Promise<RoomAuthorizationResult> {
  const response = await postToApp(
    '/api/internal/file-doc/access',
    { fileId, userId },
    FILE_DOC_TIMEOUTS.seedRequestMs
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Document authorization failed: ${response.status}`)
  }
  const body = toRecord(await response.json())
  if (body.allowed === false && (body.status === 403 || body.status === 404))
    return { allowed: false, status: body.status, workspaceId: null, workspacePermission: null }
  if (
    body.allowed !== true ||
    typeof body.workspaceId !== 'string' ||
    !body.workspaceId ||
    !isPermissionType(body.workspacePermission)
  )
    throw new Error('Malformed document authorization')
  return {
    allowed: true,
    status: 200,
    workspaceId: body.workspaceId,
    workspacePermission: body.workspacePermission,
  }
}

/**
 * Existing empty files have named, versioned seeds; only missing files return null.
 * Transport and malformed-response failures throw so callers retry instead of creating empty rooms.
 */
export async function fetchFileDocSeed(
  workspaceId: string,
  fileId: string
): Promise<{ update: Uint8Array; version: number } | null> {
  const response = await postToApp(
    '/api/internal/file-doc/seed',
    { workspaceId, fileId },
    FILE_DOC_TIMEOUTS.seedRequestMs
  )
  if (!response.ok) {
    throw new Error(`Seed fetch failed for file ${fileId}: ${response.status}`)
  }
  const body = (await response.json()) as { update?: unknown; version?: unknown }
  const update = body?.update
  // A well-formed response is `{ update: base64-string | null, version: number | null }`. Anything
  // else is a contract violation, not a "genuinely empty file" — throw so the caller retries rather
  // than silently treating a malformed body as empty and stranding the room unseeded.
  if (update === null) return null
  if (typeof update !== 'string' || typeof body?.version !== 'number') {
    throw new Error(`Seed fetch for file ${fileId} returned a malformed body`)
  }
  return { update: new Uint8Array(Buffer.from(update, 'base64')), version: body.version }
}

/**
 * Ask the app to merge new markdown into the live document as a minimal Yjs diff — Stage C, so a
 * copilot edit streams into open editors instead of the file changing underneath them. The relay
 * ships the document's current state and applies the returned diff (which Yjs reconciles with any
 * concurrent user edits). THROWS on a transport failure or malformed body.
 */
export async function fetchFileDocMerge(
  fileId: string,
  docState: Uint8Array,
  markdown: string
): Promise<Uint8Array> {
  const response = await postToApp(
    '/api/internal/file-doc/merge',
    { fileId, docState: Buffer.from(docState).toString('base64'), markdown },
    FILE_DOC_TIMEOUTS.mergeRequestMs
  )
  if (!response.ok) {
    throw new Error(`Merge fetch failed for file ${fileId}: ${response.status}`)
  }
  const body = (await response.json()) as { update?: unknown }
  if (typeof body?.update !== 'string') {
    throw new Error(`Merge fetch for file ${fileId} returned a malformed body`)
  }
  return new Uint8Array(Buffer.from(body.update, 'base64'))
}

/**
 * Result of a persist attempt (mirrors the app's `persistFileDoc` contract):
 * - `persisted` — written; `version` is the new durable version the relay records as synced.
 * - `missing` — the file is gone.
 * - `conflict` — the file changed out-of-band since `expectedVersion`; NOT written. The relay leaves the
 *   durable content authoritative and reads nothing off this result beyond the status.
 */
export type PersistResult =
  | { status: 'persisted'; version: number }
  | { status: 'missing' }
  | { status: 'conflict' }
  | { status: 'deferred' }

/**
 * Ask the app to project a live collaborative document back to durable markdown and write it to the
 * file (Yjs → markdown, through the exact editor engine) — the server-authoritative durable path that
 * replaces the editor's client autosave. `expectedVersion` (the durable version the live doc synced
 * from) is the optimistic-concurrency guard: on a mismatch the app returns `conflict` (rather than
 * clobbering) so the caller reconciles and retries. THROWS only on a transport/contract failure.
 */
export async function fetchFileDocPersist(
  workspaceId: string,
  fileId: string,
  userId: string,
  docState: Uint8Array,
  expectedVersion?: number
): Promise<PersistResult> {
  const response = await postToApp(
    '/api/internal/file-doc/persist',
    {
      workspaceId,
      fileId,
      userId,
      docState: Buffer.from(docState).toString('base64'),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    },
    FILE_DOC_TIMEOUTS.persistRequestMs
  )
  if (!response.ok) {
    throw new Error(`Persist failed for file ${fileId}: ${response.status}`)
  }
  const body = (await response.json()) as PersistResult
  if (
    body?.status !== 'persisted' &&
    body?.status !== 'missing' &&
    body?.status !== 'conflict' &&
    body?.status !== 'deferred'
  ) {
    throw new Error(`Persist for file ${fileId} returned a malformed body`)
  }
  return body
}

interface ProjectDocumentRequest {
  projectId: string
  fileId: string
  userId: string
  connectionId: string
}

function projectDocumentPath(
  target: ProjectDocumentRequest,
  action: 'access' | 'seed' | 'persist'
) {
  return `/api/internal/project-file-doc/${encodeURIComponent(target.projectId)}/${encodeURIComponent(target.fileId)}/${action}`
}

/** Resolve current Project membership without manufacturing a workspace permission or identity. */
export async function fetchProjectFileDocAccess(
  target: ProjectDocumentRequest
): Promise<RoomAuthorizationResult & { docId?: string | null }> {
  const response = await postToApp(
    projectDocumentPath(target, 'access'),
    {},
    FILE_DOC_TIMEOUTS.seedRequestMs,
    target
  )
  if (response.status === 403 || response.status === 404) {
    return { allowed: false, status: response.status, workspaceId: null, workspacePermission: null }
  }
  if (!response.ok) throw new Error(`Project document authorization failed: ${response.status}`)
  const body = (await response.json()) as {
    projectId?: unknown
    fileId?: unknown
    canRead?: unknown
    canWrite?: unknown
    docId?: unknown
  }
  if (
    body.projectId !== target.projectId ||
    body.fileId !== target.fileId ||
    body.canRead !== true ||
    typeof body.canWrite !== 'boolean' ||
    (body.docId !== null &&
      (typeof body.docId !== 'string' || !body.docId || body.docId.length > 128))
  )
    throw new Error('Malformed Project document authorization')
  return {
    allowed: true,
    status: 200,
    workspaceId: null,
    workspacePermission: body.canWrite ? 'write' : 'read',
    docId: body.docId,
  }
}

interface DocumentActor {
  userId: string
  connectionId: string
}

/** A seed the app builds under one socket's own current access; null when there is no document. */
async function fetchOwnedDocSeed(
  path: string,
  label: string,
  actor: DocumentActor
): Promise<{ update: Uint8Array; version: number } | null> {
  const response = await postToApp(path, {}, FILE_DOC_TIMEOUTS.seedRequestMs, actor)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${label} document seed failed: ${response.status}`)
  const body = (await response.json()) as { update?: unknown; version?: unknown }
  if (typeof body.update !== 'string' || typeof body.version !== 'number')
    throw new Error(`Malformed ${label} document seed`)
  return { update: new Uint8Array(Buffer.from(body.update, 'base64')), version: body.version }
}

/** Persist as the authenticated author captured with the accepted stream snapshot. */
async function fetchOwnedDocPersist(
  path: string,
  label: string,
  actor: DocumentActor,
  docState: Uint8Array,
  expectedVersion?: number
): Promise<PersistResult> {
  const response = await postToApp(
    path,
    { docState: Buffer.from(docState).toString('base64'), expectedVersion },
    FILE_DOC_TIMEOUTS.persistRequestMs,
    actor
  )
  if (!response.ok) throw new Error(`${label} document persist failed: ${response.status}`)
  const body = (await response.json()) as PersistResult
  if (!['persisted', 'missing', 'conflict', 'deferred'].includes(body?.status))
    throw new Error(`Malformed ${label} document persist`)
  return body
}

export const fetchProjectFileDocSeed = (target: ProjectDocumentRequest) =>
  fetchOwnedDocSeed(projectDocumentPath(target, 'seed'), 'Project', target)

export const fetchProjectFileDocPersist = (
  target: ProjectDocumentRequest,
  docState: Uint8Array,
  expectedVersion?: number
) =>
  fetchOwnedDocPersist(
    projectDocumentPath(target, 'persist'),
    'Project',
    target,
    docState,
    expectedVersion
  )

interface MeetingDocumentRequest extends DocumentActor {
  meetingId: string
  part: MeetingDocPart
}

function meetingDocumentPath(
  target: MeetingDocumentRequest,
  action: 'access' | 'seed' | 'persist'
) {
  return `/api/internal/meeting-doc/${encodeURIComponent(target.meetingId)}/${target.part}/${action}`
}

/**
 * Resolve whether this socket's person owns the meeting now. Every refusal reads the same, so none
 * of them tells anyone else that the meeting exists.
 */
export async function fetchMeetingDocAccess(
  target: MeetingDocumentRequest
): Promise<RoomAuthorizationResult & { docId?: string | null }> {
  const response = await postToApp(
    meetingDocumentPath(target, 'access'),
    {},
    FILE_DOC_TIMEOUTS.seedRequestMs,
    target
  )
  if (response.status === 403 || response.status === 404) {
    await response.body?.cancel()
    return { allowed: false, status: 404, workspaceId: null, workspacePermission: null }
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Meeting document authorization failed: ${response.status}`)
  }
  const body = toRecord(await response.json())
  const { docId } = body
  if (
    body.meetingId !== target.meetingId ||
    body.part !== target.part ||
    (docId !== null && (typeof docId !== 'string' || !docId || docId.length > 128))
  )
    throw new Error('Malformed meeting document authorization')
  return { allowed: true, status: 200, workspaceId: null, workspacePermission: 'write', docId }
}

export const fetchMeetingDocSeed = (target: MeetingDocumentRequest) =>
  fetchOwnedDocSeed(meetingDocumentPath(target, 'seed'), 'meeting', target)

export const fetchMeetingDocPersist = (
  target: MeetingDocumentRequest,
  docState: Uint8Array,
  expectedVersion?: number
) =>
  fetchOwnedDocPersist(
    meetingDocumentPath(target, 'persist'),
    'meeting',
    target,
    docState,
    expectedVersion
  )
