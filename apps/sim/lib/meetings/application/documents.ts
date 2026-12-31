import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { meeting } from '@sim/db/schema'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { and, eq, isNull } from 'drizzle-orm'
import * as Y from 'yjs'
import { yDocToFileMarkdown } from '@/lib/collab-doc/converter'
import { type PersistFileDocResult, preparePersistedState } from '@/lib/collab-doc/persist'
import { type FileDocSeed, prepareFileDocSeed } from '@/lib/collab-doc/seed'
import {
  assertCollabDocStateSize,
  CollabDocStateConflictError,
  hashMarkdown,
  loadCollabDocState,
  meetingDocHistory,
  readCollabDocId,
  saveCollabDocStateInTx,
} from '@/lib/collab-doc/state'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { holdMembership, type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { type MeetingInput, requireEnabled } from '@/lib/meetings/application/inputs'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { MEETING_DOC_MAX_BYTES } from '@/lib/meetings/constants'
import { editOf, markdownOf, uneditedMarkdown } from '@/lib/meetings/documents/conversion'
import {
  type MeetingDocEdit,
  readMeetingDoc,
  writeMeetingDoc,
} from '@/lib/meetings/documents/store'
import { MeetingNotFoundError } from '@/lib/meetings/errors'

interface MeetingDocInput extends MeetingInput {
  part: MeetingDocPart
}

const MAX_ATTEMPTS = 3

/** The relay's authority is for one document of one meeting, and reaches no other. */
function requireDocScope(principal: Principal, { meetingId, part }: MeetingDocInput): void {
  if (
    principal.kind !== 'organization_delegated' ||
    principal.serviceId !== 'realtime' ||
    principal.resourceScope.meetingId !== meetingId ||
    principal.resourceScope.part !== part
  )
    throw new MeetingNotFoundError()
}

async function authorizeDoc<I extends MeetingDocInput>(
  args: OrganizationUseCaseContext<I>
): Promise<void> {
  requireDocScope(args.principal, args.input)
  await requireEnabled(args)
}

/**
 * The meeting, if this person owns it now and it is not deleted, held until commit with their
 * membership. Everyone else is told the same as if there were no such meeting.
 */
async function holdOwnMeeting(
  tx: DbTransaction,
  actor: MeetingActor,
  meetingId: string,
  lock: 'share' | 'update'
): Promise<void> {
  await holdMembership(tx, actor)
  const [row] = await tx
    .select({ id: meeting.id })
    .from(meeting)
    .where(and(eq(meeting.id, meetingId), ownedMeetings(actor), isNull(meeting.deletedAt)))
    .for(lock)
  if (!row) throw new MeetingNotFoundError()
}

/**
 * Whether this person may have the document open, which lets them write in it: they own the meeting.
 * A summary that Sim is writing again stays open to them too. What they wrote offline while it was
 * ready may only now be arriving, and saving it is what stops the new summary from replacing it.
 */
export const getMeetingDocAccess = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.readDocument,
  authorizeResource: authorizeDoc,
  async execute({
    input: { meetingId, part },
    context,
  }: OrganizationUseCaseContext<MeetingDocInput>) {
    const [own] = await db
      .select({ id: meeting.id })
      .from(meeting)
      .where(and(eq(meeting.id, meetingId), ownedMeetings(context), isNull(meeting.deletedAt)))
    if (!own || (part === 'summary' && !(await readMeetingDoc(db, meetingId, part))))
      throw new MeetingNotFoundError()
    return {
      meetingId,
      part,
      docId: await readCollabDocId(db, meetingDocHistory(meetingId, part)),
    }
  },
})

/** Builds what the live editor opens with: the saved text, in the history it was last edited in. */
export const buildMeetingDocSeed = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.readDocument,
  authorizeResource: authorizeDoc,
  async execute({
    input: { meetingId, part },
    context,
  }: OrganizationUseCaseContext<MeetingDocInput>): Promise<FileDocSeed> {
    const history = meetingDocHistory(meetingId, part)
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const saved = await db.transaction(async (tx) => {
        await holdOwnMeeting(tx, context, meetingId, 'share')
        const doc = await readMeetingDoc(tx, meetingId, part)
        if (!doc) throw new MeetingNotFoundError()
        return { ...doc, cached: await loadCollabDocState(history, undefined, tx) }
      })
      const text = Buffer.from(saved.markdown, 'utf-8')
      const update = prepareFileDocSeed(history.documentId, text, saved.cached)
      const accepted = await db
        .transaction(async (tx) => {
          await holdOwnMeeting(tx, context, meetingId, 'share')
          const now = await readMeetingDoc(tx, meetingId, part)
          if (now?.version !== saved.version) return false
          await saveCollabDocStateInTx(tx, history, {
            docState: update,
            sourceHash: hashMarkdown(text),
            expectedState: saved.cached,
          })
          return true
        })
        .catch(retryOnConflict)
      if (accepted) return { update, version: saved.version }
    }
    throw new OrchestrationError('conflict', 'The document changed while it was being opened')
  },
})

/** Another writer got there first, which a fresh read settles. Anything else is a failure. */
function retryOnConflict(error: unknown): false {
  if (error instanceof CollabDocStateConflictError) return false
  throw error
}

/**
 * Saves what the owner has written. Text that says what is already saved leaves the row alone, so
 * opening a summary never counts as editing it. An edit made from an older version than the saved
 * one is refused, and the live editor is brought up to date instead.
 */
export const persistMeetingDoc = defineAuthorizedOrganizationUseCase({
  operation: meetingOperations.updateDocument,
  authorizeResource: authorizeDoc,
  async execute({
    input: { meetingId, part, docState, expectedVersion },
    context,
  }: OrganizationUseCaseContext<
    MeetingDocInput & { docState: Uint8Array; expectedVersion?: number }
  >): Promise<PersistFileDocResult> {
    assertCollabDocStateSize(docState)
    const doc = new Y.Doc()
    let edit: MeetingDocEdit
    let projection: Buffer
    try {
      Y.applyUpdate(doc, docState)
      edit = editOf(part, doc)
      projection = Buffer.from(yDocToFileMarkdown(doc), 'utf-8')
    } finally {
      doc.destroy()
    }
    const history = meetingDocHistory(meetingId, part)
    const markdown = markdownOf(edit)
    const unedited = new Map<string, string>()

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const saved = await db.transaction(async (tx) => {
        await holdOwnMeeting(tx, context, meetingId, 'share')
        const current = await readMeetingDoc(tx, meetingId, part)
        return current && { ...current, cached: await loadCollabDocState(history, undefined, tx) }
      })
      if (!saved) return { status: 'missing' }
      if (expectedVersion === undefined) return { status: 'deferred' }
      const { cached } = saved
      const before = unedited.get(saved.markdown) ?? uneditedMarkdown(part, saved.markdown)
      unedited.set(saved.markdown, before)
      const isEdit = markdown !== before
      const isStale = saved.version !== expectedVersion
      const state = preparePersistedState(docState, cached, projection, isStale && isEdit)
      if (!state) return { status: 'conflict' }
      if (isEdit) {
        // A stale version may go on only where the history accounts for what is saved.
        if (isStale && cached?.sourceHash !== hashMarkdown(Buffer.from(saved.markdown, 'utf-8')))
          return { status: 'conflict' }
        if (Buffer.byteLength(markdown) > MEETING_DOC_MAX_BYTES)
          throw new OrchestrationError('payload_too_large', 'This is too long to save')
      }
      const version = await db
        .transaction(async (tx) => {
          await holdOwnMeeting(tx, context, meetingId, 'update')
          const now = await readMeetingDoc(tx, meetingId, part)
          if (now?.version !== saved.version) return false
          await saveCollabDocStateInTx(tx, history, {
            ...state,
            sourceHash: hashMarkdown(Buffer.from(isEdit ? markdown : saved.markdown, 'utf-8')),
          })
          return isEdit ? writeMeetingDoc(tx, meetingId, edit) : saved.version
        })
        .catch(retryOnConflict)
      if (version !== false) return { status: 'persisted', version }
    }
    return { status: 'conflict' }
  },
})
