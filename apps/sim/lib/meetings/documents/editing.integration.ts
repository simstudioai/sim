/**
 * The live editor's saves of a meeting's notes and summary on real PostgreSQL: who may open and
 * write them, that no save overwrites another, and that only an actual edit counts as one.
 */
import { db } from '@sim/db'
import { meeting, meetingNote, meetingShare, meetingSummary, member } from '@sim/db/schema'
import { fileDocRoom, parseFileDocTarget } from '@sim/realtime-protocol/file-doc-target'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { getMeetingDocAccess } from '@/lib/meetings/application/documents'
import { deleteMeeting, getMeeting, restoreMeeting } from '@/lib/meetings/application/use-cases'
import { MEETING_DOC_MAX_BYTES } from '@/lib/meetings/constants'
import { editorOf, relayFor } from '@/lib/meetings/documents/editing.test-helpers'
import {
  MEETING_DOC_RECONCILE_EVENT,
  MEETING_DOC_RETIRE_EVENT,
} from '@/lib/meetings/documents/events'
import { reconcileMeetingDoc } from '@/lib/meetings/documents/live'
import {
  addMeeting,
  addMember,
  addOrganization,
  as,
  deliver,
  meetingRow,
  outboxEvents,
  removeFixtures,
  waitForBlockedQuery,
} from '@/lib/meetings/fixtures.test-helpers'
import { searchMeetings } from '@/lib/meetings/search'
import { summaryMarkdown } from '@/lib/meetings/summary/page'
import { renderSummary } from '@/lib/meetings/summary/render'
import { isRoundTripSafe } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/round-trip-safety'

const state = vi.hoisted(() => ({ meetings: true }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  const isFeatureEnabled: typeof original.isFeatureEnabled = async (flag, context) =>
    flag === 'meetings' ? state.meetings : original.isFeatureEnabled(flag, context)
  return { ...original, isFeatureEnabled, isFeatureKnownEnabled: isFeatureEnabled }
})

let organizationId: string
let owner: string
let meetingId: string

const notesOf = async (id: string) =>
  (await db.select().from(meetingNote).where(eq(meetingNote.meetingId, id)))[0]
const summaryOf = async (id: string) =>
  (await db.select().from(meetingSummary).where(eq(meetingSummary.meetingId, id)))[0]
const addSummary = (id: string, gist: string, body: string) =>
  db.insert(meetingSummary).values({ meetingId: id, gist, body, generatedAt: new Date() })
const open = (part: MeetingDocPart, userId = owner, id = meetingId) =>
  editorOf({ userId, organizationId }, id, part)

beforeEach(async () => {
  state.meetings = true
  organizationId = await addOrganization()
  owner = await addMember(organizationId)
  meetingId = await addMeeting({ userId: owner, organizationId })
})
afterEach(() => void vi.unstubAllGlobals())
afterAll(removeFixtures)

describe('who reaches a meeting’s documents', () => {
  const refusals: Record<string, () => Promise<string>> = {
    'someone it is shared with': async () => {
      const userId = await addMember(organizationId)
      await db.insert(meetingShare).values({ meetingId, userId })
      return userId
    },
    'another member': () => addMember(organizationId),
    'an administrator': () => addMember(organizationId, 'owner'),
    'a member of another organization': async () => addMember(await addOrganization()),
    'its owner after leaving': async () => {
      await db.delete(member).where(eq(member.userId, owner))
      return owner
    },
    'its owner once meetings are off': async () => {
      state.meetings = false
      return owner
    },
    'its owner once it is deleted': async () => {
      await db.update(meeting).set({ deletedAt: new Date() }).where(eq(meeting.id, meetingId))
      return owner
    },
  }
  it.each(Object.keys(refusals))('opens, seeds and saves neither for %s', async (who) => {
    await addSummary(meetingId, 'A gist', 'A body')
    await open('notes').save('private')
    const { state, version } = await open('notes').rewrite('changed')
    const summary = await open('summary').rewrite('changed')
    const userId = await refusals[who]()
    for (const [part, held] of [
      ['notes', { state, version }],
      ['summary', summary],
    ] as const) {
      const editor = open(part, userId)
      await expect(editor.access()).rejects.toMatchObject({ code: 'not_found' })
      await expect(editor.seed()).rejects.toMatchObject({ code: 'not_found' })
      await expect(editor.persist(held.state, held.version)).rejects.toMatchObject({
        code: 'not_found',
      })
    }
    expect((await notesOf(meetingId)).content).toBe('private')
    expect(await summaryOf(meetingId)).toMatchObject({ body: 'A body', editedByOwnerAt: null })
  })

  it('holds the relay to the one document and meeting it was given', async () => {
    await addSummary(meetingId, 'A gist', 'A body')
    const other = await addMeeting({ userId: owner, organizationId })
    const principal = relayFor(owner, organizationId, meetingId, 'notes')
    for (const input of [
      { organizationId, meetingId, part: 'summary' as const },
      { organizationId, meetingId: other, part: 'notes' as const },
    ])
      await expect(getMeetingDocAccess.execute({ principal, input })).rejects.toMatchObject({
        code: 'not_found',
      })
  })

  it('refuses the owner’s own session, which no other surface may borrow', async () => {
    await expect(
      getMeetingDocAccess.execute({
        principal: as(owner),
        input: { organizationId, meetingId, part: 'notes' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('takes what its owner wrote in a summary before Sim began to write it again', async () => {
    await addSummary(meetingId, 'A gist', 'A body')
    const { state, version } = await open('summary').rewrite('Mine')
    await db.update(meeting).set({ status: 'processing' }).where(eq(meeting.id, meetingId))
    await expect(open('summary').access()).resolves.toMatchObject({ meetingId, part: 'summary' })
    expect(await open('summary').persist(state, version)).toMatchObject({ status: 'persisted' })
    expect((await summaryOf(meetingId)).editedByOwnerAt).toBeInstanceOf(Date)
  })

  it('has notes to open in every meeting, and a summary only where there is one', async () => {
    await expect(open('notes').access()).resolves.toMatchObject({ part: 'notes' })
    await expect(open('summary').access()).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('writing notes', () => {
  it('leaves a meeting without notes until something is written', async () => {
    const { update, version } = await open('notes').seed()
    expect(version).toBeGreaterThan(0)
    expect(await open('notes').persist(update, version)).toEqual({ status: 'persisted', version })
    expect(await notesOf(meetingId)).toBeUndefined()
  })

  it('moves to a newer version with every save that changes them', async () => {
    const first = await open('notes').save('one')
    const second = await open('notes').save('one two')
    expect(first).toMatchObject({ status: 'persisted' })
    expect(await notesOf(meetingId)).toMatchObject({ content: 'one two', version: 2 })
    expect(second).toEqual({
      status: 'persisted',
      version: (await open('notes').seed()).version,
    })
  })

  it('keeps one of two first saves and refuses the other', async () => {
    const { update, version } = await open('notes').seed()
    const write = (text: string) => {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, update)
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText(text)])
      doc.getXmlFragment('default').insert(0, [paragraph])
      return open('notes').persist(Y.encodeStateAsUpdate(doc), version)
    }
    const outcomes = await Promise.all([write('from one window'), write('from the other')])
    expect(outcomes.map(({ status }) => status).sort()).toEqual(['conflict', 'persisted'])
    expect((await notesOf(meetingId)).version).toBe(1)
  })

  it('refuses a save made from notes that something else has since replaced', async () => {
    await open('notes').save('one')
    const { state, version } = await open('notes').rewrite('mine')
    await db
      .update(meetingNote)
      .set({ content: 'theirs', version: 2 })
      .where(eq(meetingNote.meetingId, meetingId))
    expect(await open('notes').persist(state, version)).toEqual({ status: 'conflict' })
    expect((await notesOf(meetingId)).content).toBe('theirs')
  })

  it('refuses a save that something else overtakes after the notes were compared', async () => {
    await open('notes').save('one')
    const { state: mine, version } = await open('notes').rewrite('mine')
    const overtaken = createDeferred<void>()
    const held = createDeferred<void>()
    const overtaking = db.transaction(async (tx) => {
      await tx.select().from(meeting).where(eq(meeting.id, meetingId)).for('share')
      held.resolve()
      await overtaken.promise
      await tx
        .update(meetingNote)
        .set({ content: 'theirs', version: 2 })
        .where(eq(meetingNote.meetingId, meetingId))
    })
    await held.promise
    const saving = open('notes').persist(mine, version)
    try {
      await waitForBlockedQuery()
    } finally {
      overtaken.resolve()
      await overtaking
    }
    expect(await saving).toEqual({ status: 'conflict' })
    expect((await notesOf(meetingId)).content).toBe('theirs')
  })

  it('refuses a first save once an import has added notes', async () => {
    const { state, version } = await open('notes').rewrite('mine')
    await db.insert(meetingNote).values({ meetingId, content: 'imported' })
    expect(await open('notes').persist(state, version)).toEqual({ status: 'conflict' })
    expect((await notesOf(meetingId)).content).toBe('imported')
  })

  it('refuses what is too long to index and keeps what was saved', async () => {
    await open('notes').save('short')
    const words = (bytes: number) => {
      let text = ''
      for (let word = 0; text.length < bytes - 20; word++) text += `w${word}-x${word} `
      return text.trimEnd()
    }
    await expect(open('notes').save(words(MEETING_DOC_MAX_BYTES * 1.1))).rejects.toMatchObject({
      code: 'payload_too_large',
    })
    expect((await notesOf(meetingId)).content).toBe('short')
    expect(await open('notes').save(words(MEETING_DOC_MAX_BYTES))).toMatchObject({
      status: 'persisted',
    })
  })

  it('keeps that they changed to themselves', async () => {
    const before = await meetingRow(meetingId)
    await open('notes').save('private')
    expect((await meetingRow(meetingId)).updatedAt).toEqual(before.updatedAt)
  })
})

describe('editing the summary', () => {
  /** A summary exactly as Sim writes one, with everything in it that Markdown could disturb. */
  const written = () =>
    renderSummary(
      {
        title: 'Release',
        gist: 'R&D picks *option_a* for <50 people, says ada@example.test',
        topics: [
          {
            heading: 'Launch & plans',
            points: [{ text: '# of seats is 5 * 3', details: ['x_y_z, see www.example.test'] }],
          },
        ],
        nextSteps: [
          { owner: 'Ann', task: 'Send the draft', line: 3 },
          { owner: '', task: 'Book a room', line: null },
        ],
        nextStepsHeading: 'Next steps',
        fromNotesLabel: 'from notes',
      },
      {
        title: 'Weekly',
        startedAt: new Date(),
        timeZone: 'UTC',
        ownerName: 'Ann',
        description: null,
        attendees: [],
        ownAddress: null,
        notes: 'Book a room',
        lines: [
          {
            seq: 3,
            kind: 'speech',
            track: 'me',
            speakerLabel: null,
            speakerName: null,
            text: '',
            startMs: 0,
            endMs: 1,
          },
        ],
        givenNames: [],
        transcriptFullAtMs: null,
        url: `https://sim.example/o/${organizationId}/meetings/${meetingId}`,
      }
    )

  it('does not count opening it as an edit', async () => {
    const { gist, body } = written()
    await addSummary(meetingId, gist, body)
    const before = await summaryOf(meetingId)
    const { update, version } = await open('summary').seed()
    expect(await open('summary').persist(update, version)).toEqual({ status: 'persisted', version })
    expect(await summaryOf(meetingId)).toEqual(before)
  })

  it('keeps the gist, the transcript links and what came from notes through an edit', async () => {
    const { gist, body } = written()
    await addSummary(meetingId, gist, body)
    const doc = new Y.Doc()
    const { update, version } = await open('summary').seed()
    Y.applyUpdate(doc, update)
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('One more thing')])
    const page = doc.getXmlFragment('default')
    page.insert(page.length - 1, [paragraph])
    const saved = await open('summary').persist(Y.encodeStateAsUpdate(doc), version)
    expect(saved).toEqual({ status: 'persisted', version: version + 1 })
    const after = await summaryOf(meetingId)
    expect(after).toMatchObject({ gist, version: 2 })
    expect(after.editedByOwnerAt).toBeInstanceOf(Date)
    expect(after.body).toContain(
      `- Ann: Send the draft [0:00](https://sim.example/o/${organizationId}/meetings/${meetingId}?line=3)`
    )
    expect(after.body).toContain('- Book a room (from notes)')
    expect(after.body).toContain('One more thing')
  })

  it.each([
    ['a plain first paragraph', 'The launch moves\n\n### Risks\n\n- Budget', 'The launch moves'],
    ['nothing lost from a formatted one', 'The **launch** moves\n\n- Budget', ''],
    ['no gist for a page that opens with a list', '- Budget\n- Dates', ''],
  ])('keeps %s', async (_name, page, gist) => {
    await addSummary(meetingId, 'Old', 'Old')
    await open('summary').save(page)
    const after = await summaryOf(meetingId)
    expect(after.gist).toBe(gist)
    expect([after.gist, after.body].filter(Boolean).join('\n\n')).toBe(page)
  })

  it.each([
    'See https://x.example/a_b_c?q=1&r=2',
    'It is at www.foo.example/a_b, ask Ann',
    'Compare (https://x.example/~ann/*) with a_b & c',
    '<https://x.example/a=b> or https://x.example/a%20b.',
  ])('keeps the first paragraph as it is and open to edits: %s', async (gist) => {
    await addSummary(meetingId, gist, 'Body')
    expect(isRoundTripSafe(summaryMarkdown({ gist, body: 'Body' }))).toBe(true)
    const { update, version } = await open('summary').seed()
    expect(await open('summary').persist(update, version)).toEqual({ status: 'persisted', version })
    const { state } = await open('summary').rewrite(summaryMarkdown({ gist, body: 'New body' }))
    await open('summary').persist(state, version)
    expect(await summaryOf(meetingId)).toMatchObject({ gist, body: 'New body' })
  })

  it('is seen by the people it is shared with, and notes are not', async () => {
    const colleague = await addMember(organizationId)
    await db.insert(meetingShare).values({ meetingId, userId: colleague })
    await addSummary(meetingId, 'Old', 'Old')
    await open('summary').save('New gist\n\nNew body')
    await open('notes').save('private')
    const read = (userId: string) =>
      getMeeting.execute({ principal: as(userId), input: { organizationId, meetingId } })
    expect(await read(colleague)).toMatchObject({ gist: 'New gist', body: 'New body', notes: null })
    expect(await read(owner)).toMatchObject({ notes: 'private' })
  })
})

describe('finding notes', () => {
  const search = (userId: string, query: string) =>
    searchMeetings({ userId, organizationId }, { query, limit: 10, timeoutMs: 5_000 })

  it('finds a meeting with only notes for its owner, showing them, and for nobody else', async () => {
    const colleague = await addMember(organizationId)
    await db.insert(meetingShare).values({ meetingId, userId: colleague })
    await open('notes').save('Ask about the halyard budget')
    expect(await search(owner, 'halyard')).toEqual([
      expect.objectContaining({
        id: meetingId,
        kind: 'note',
        text: 'Ask about the halyard budget',
      }),
    ])
    expect(await search(owner, 'standup')).toEqual([
      expect.objectContaining({ kind: 'note', text: 'Ask about the halyard budget' }),
    ])
    expect(await search(colleague, 'halyard')).toEqual([])
    expect(JSON.stringify(await search(colleague, 'standup'))).not.toContain('halyard')
  })

  it('shows no notes once they are cleared', async () => {
    await open('notes').save('Ask about the halyard budget')
    await open('notes').save('')
    expect(await search(owner, 'halyard')).toEqual([])
    expect(await search(owner, 'standup')).toEqual([expect.objectContaining({ kind: 'summary' })])
  })
})

describe('the open editor', () => {
  /** The relay, answering every request and keeping what it was asked. */
  function relay() {
    const requests: { path: string; body: Record<string, unknown> }[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) })
      return Response.json({ applied: true, status: 'applied' })
    })
    return requests
  }

  it('is brought up to date when something else writes the document it shows', async () => {
    await open('notes').save('one')
    const version = await db.transaction(async (tx) => {
      await tx
        .update(meetingNote)
        .set({ content: 'imported', version: 2 })
        .where(eq(meetingNote.meetingId, meetingId))
      await reconcileMeetingDoc(tx, meetingId, 'notes')
      return 3
    })
    const requests = relay()
    const [event] = await outboxEvents(MEETING_DOC_RECONCILE_EVENT, 'meetingId', meetingId)
    await deliver(event.id, MEETING_DOC_RECONCILE_EVENT)
    expect(requests).toEqual([
      {
        path: '/api/file-doc/apply-edit',
        body: expect.objectContaining({ markdown: 'imported', version }),
      },
    ])
    const target = parseFileDocTarget(requests[0].body)
    expect(target && fileDocRoom(target)).toEqual({ type: 'meeting-doc', id: `${meetingId}/notes` })
    expect((await open('notes').seed()).version).toBe(version)
  })

  it('asks nothing of the relay for a document nobody has opened', async () => {
    await db.insert(meetingNote).values({ meetingId, content: 'imported' })
    await db.transaction((tx) => reconcileMeetingDoc(tx, meetingId, 'notes'))
    expect(await outboxEvents(MEETING_DOC_RECONCILE_EVENT, 'meetingId', meetingId)).toEqual([])
  })

  it('is closed by deleting the meeting, and finds the notes in a new history once restored', async () => {
    const requests = relay()
    await open('notes').save('private')
    const { docId } = await open('notes').access()
    const held = await open('notes').rewrite('held open')
    await deleteMeeting.execute({ principal: as(owner), input: { organizationId, meetingId } })
    const [event] = await outboxEvents(MEETING_DOC_RETIRE_EVENT, 'meetingId', meetingId)
    await deliver(event.id, MEETING_DOC_RETIRE_EVENT)
    await vi.waitFor(() =>
      expect(requests).toContainEqual({
        path: '/api/file-doc/retire',
        body: expect.objectContaining({ fileId: 'notes', retiredDocId: docId }),
      })
    )
    await restoreMeeting.execute({ principal: as(owner), input: { organizationId, meetingId } })
    expect(await open('notes').persist(held.state, held.version)).toEqual({ status: 'conflict' })
    const doc = new Y.Doc()
    Y.applyUpdate(doc, (await open('notes').seed()).update)
    expect(doc.getXmlFragment('default').toString()).toContain('private')
    expect((await open('notes').access()).docId).not.toBe(docId)
  })
})
