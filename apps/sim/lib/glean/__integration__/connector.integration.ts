import { createDeferred } from '@sim/testing/helpers/deferred'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createStorageAdapter } from '@/lib/core/rate-limiter/storage/factory'
import {
  type FakeArtifact,
  FakeGlean,
  type FakeReply,
  toolFailure,
  toolText,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { waitForGleanCapacity } from '@/lib/glean/pacing'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanTokens } from '@/lib/glean/token'
import type {
  GleanDiscoverResult,
  GleanItemKind,
  GleanItemRef,
  GleanMeetingRef,
} from '@/lib/glean/types'
import { getRetryAfterMs } from '@/lib/knowledge/documents/utils'

/**
 * The connector end to end: the real session, the real MCP client and real Redis, against a local
 * server that answers in Glean's formats.
 */

let glean: FakeGlean
const open: { close(): Promise<void> }[] = []

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
})
afterEach(async () => {
  await Promise.all(open.splice(0).map((session) => session.close()))
  await glean.stop()
})

/** Answers one tool call this way, then goes back to normal. */
const once = (reply: FakeReply) => (label: string) =>
  label === 'POST tools/call' ? reply : undefined

function tokensFrom(overrides: Partial<GleanTokens> = {}): GleanTokens {
  const token = (accessToken: string) => ({
    accessToken,
    grantedScopes: ['mcp'],
    backendOrigin: glean.origin,
    mcpServerUrl: `${glean.origin}/mcp/default`,
  })
  return {
    getToken: async () => token('token-1'),
    refreshToken: async () => token('token-2'),
    ...overrides,
  }
}

function openSession(tokens = tokensFrom(), userId = generateId()) {
  const session = createGleanSession({
    tokens,
    userId,
    signal: new AbortController().signal,
    scope: 'person',
  })
  open.push(session)
  return session
}

type Session = ReturnType<typeof openSession>

async function listAll(session: Session, kind: GleanItemKind, since?: Date) {
  const pages: GleanDiscoverResult[] = []
  let cursor: string | undefined
  do {
    const page = await session.discover(kind, { cursor, since })
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  return pages
}

const id = (digit: string) => digit.repeat(32)
const SUMMARY = id('a')
const NOTES = id('b')
const TRANSCRIPT = id('c')
const SPOKEN = 'self:\nThe secret launch word is marmalade.'
const SUMMARY_TEXT = 'We chose the blue boat.\n\n### Meeting Flow\n\n* Boats were compared.'

function scribe(artifactId: string, created: string, text: string, title = 'Harbour review') {
  return {
    id: artifactId,
    title,
    type: 'scribe',
    owner: 'Robin Vale',
    created,
    updated: created,
    text,
  }
}

const summaryPart = () => scribe(SUMMARY, '2026-03-02T10:30:10Z', SUMMARY_TEXT)
const notesPart = () => scribe(NOTES, '2026-03-02T10:00:00Z', 'Ask Kim about paint')

function transcript(attachments: string[]) {
  return {
    id: TRANSCRIPT,
    title: 'Harbour review',
    created: '2026-03-02T10:00:00Z',
    updated: '2026-03-02T10:30:09Z',
    text: SPOKEN,
    attachments: [...attachments.map((part) => `ARTIFACTS_scribe_${part}`), 'ASSISTANT_chat_ff'],
  }
}

function paper(digit: string, owner = 'Robin Vale', updated = '2026-03-02T10:00:00Z') {
  return {
    id: id(digit),
    title: `Paper ${digit}`,
    type: 'paper',
    owner,
    created: '2026-03-01T09:00:00Z',
    updated,
    text: `# Paper ${digit}`,
  }
}

const asMeeting = (ref: GleanItemRef | undefined) => ref as GleanMeetingRef

describe('probe', () => {
  it('names the caller and says which kinds can be read, and why the rest cannot', async () => {
    const capabilities = await openSession().probe()

    expect(capabilities.person).toEqual({
      gleanPersonId: 'robin@acme.example',
      email: 'Robin@acme.example',
      name: 'Robin Vale',
    })
    expect(capabilities.readable.meeting).toEqual({ ok: true })
    expect(capabilities.readable.artifact).toEqual({ ok: true })
    expect(capabilities.readable.chat).toEqual({ ok: true })

    glean.tools = ['search', 'memory_schema']
    const limited = await openSession().probe()
    expect(limited.readable.meeting).toEqual({
      ok: false,
      reason: 'toolset_disabled',
      detail: expect.stringContaining('read_document'),
    })
  })

  it.each([['mcp'], ['MCP']])(
    'reads meetings and documents on the %s permission alone, and names what the rest lack',
    async (scope) => {
      const granted = (grantedScopes: string[]) => ({
        ...tokensFrom(),
        getToken: async () => ({ ...(await tokensFrom().getToken()), grantedScopes }),
      })
      const { readable } = await openSession(granted([scope])).probe()

      expect([readable.meeting, readable.artifact]).toEqual([{ ok: true }, { ok: true }])
      for (const [kind, permission] of [
        ['go_link', 'shortcuts'],
        ['project', 'collections'],
        ['agent', 'agents'],
      ] as const) {
        expect(readable[kind]).toEqual({
          ok: false,
          reason: 'missing_scope',
          detail: expect.stringContaining(permission),
        })
      }

      const full = await openSession(granted([scope, 'Shortcuts'])).probe()
      expect(full.readable.go_link).toEqual({ ok: true })
    }
  )

  it('names the missing scope before asking Glean for anything', async () => {
    const tokens = tokensFrom()
    const session = openSession({
      ...tokens,
      getToken: async () => ({ ...(await tokens.getToken()), grantedScopes: ['search'] }),
    })

    await expect(session.probe()).rejects.toMatchObject({ reason: 'missing_scope' })
    expect(glean.requests).toEqual([])
  })
})

describe('meetings', () => {
  it('joins a summary and its notes through their transcript and returns none of its text', async () => {
    glean.artifacts = [summaryPart(), notesPart()]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.events = [
      'events[2]:',
      '  - attendeeDetails[2]{email,name,responseStatus}:',
      '    kim@acme.example,Kim Dahl,accepted',
      '    lee@acme.example,lee@acme.example,needsAction',
      '    endTime: "2026-03-02T11:30:00+01:00"',
      '    startTime: "2026-03-02T11:00:00+01:00"',
      '    title: Harbour review',
      '  - endTime: "2026-03-03T11:30:00+01:00"',
      '    startTime: "2026-03-03T11:00:00+01:00"',
      '    title: Harbour review',
      'has_more_results: false',
    ].join('\n')
    const session = openSession()

    const listing = await session.discover('meeting', {})
    expect(listing).toMatchObject({ hasMore: false, coverage: 'full', notImportable: 0 })
    expect(listing.refs).toHaveLength(1)
    expect(listing.refs[0]).toMatchObject({
      externalId: SUMMARY,
      title: 'Harbour review',
      ownedByCaller: true,
      parts: { summary: { externalId: SUMMARY }, notes: { externalId: NOTES } },
    })

    const result = await session.read(listing.refs[0])
    expect(result).toMatchObject({
      status: 'ok',
      item: {
        versionKey: listing.refs[0].versionKey,
        parts: {
          summary: { markdown: SUMMARY_TEXT },
          notes: { markdown: 'Ask Kim about paint' },
        },
        createdAt: new Date('2026-03-02T10:00:00Z'),
        startedAt: new Date('2026-03-02T10:00:00Z'),
        endedAt: new Date('2026-03-02T10:30:00Z'),
        owner: { email: 'Robin@acme.example' },
        attendees: [
          { email: 'kim@acme.example', name: 'Kim Dahl' },
          { email: 'lee@acme.example', name: undefined },
        ],
      },
    })
    expect(JSON.stringify([listing, result])).not.toContain('marmalade')
  })

  it('lists the same parts at the same versions once their transcript is gone, with none proven the summary', async () => {
    glean.artifacts = [summaryPart(), notesPart()]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const before = await openSession().discover('meeting', {})
    glean.transcripts = []
    const after = await openSession().discover('meeting', {})

    const { summary, notes } = asMeeting(before.refs[0]).parts
    expect(after.refs.map((ref) => asMeeting(ref).parts)).toEqual(
      expect.arrayContaining([{ notes: summary }, { notes }])
    )
    expect(after.refs).toHaveLength(2)
  })

  it('changes the version when only the notes change', async () => {
    glean.artifacts = [summaryPart(), notesPart()]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const before = await openSession().discover('meeting', {})
    glean.artifacts = [summaryPart(), { ...notesPart(), updated: '2026-03-05T08:00:00Z' }]
    const after = await openSession().discover('meeting', {})

    expect(after.refs).toHaveLength(1)
    expect(after.refs[0].versionKey).not.toBe(before.refs[0].versionKey)
  })

  it('keeps notes private that have Glean’s heading and a summary that has none', async () => {
    glean.artifacts = [
      scribe(NOTES, '2026-03-02T10:00:00Z', '# Meeting Flow\nPrivate thought'),
      scribe(SUMMARY, '2026-03-02T10:30:08Z', 'Decisions: blue'),
    ]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const { refs } = await openSession().discover('meeting', {})

    expect(refs.map((ref) => asMeeting(ref).parts.summary?.externalId)).not.toContain(NOTES)
  })

  it('joins a summary written to a layout of its own by when it was written', async () => {
    glean.artifacts = [notesPart(), scribe(SUMMARY, '2026-03-02T10:30:10Z', 'Decisions: blue')]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const { refs } = await openSession().discover('meeting', {})

    expect(refs.map((ref) => asMeeting(ref).parts.summary?.externalId)).toEqual([SUMMARY])
  })

  it('takes no attendees from a calendar answer that was cut short', async () => {
    glean.artifacts = [notesPart()]
    glean.events = [
      'events[1]:',
      '  - endTime: "2026-03-02T10:30:00Z"',
      '    startTime: "2026-03-02T10:00:00Z"',
      '    title: Harbour review',
      'has_more_results: true',
    ].join('\n')
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { startedAt: undefined, attendees: [] },
    })
  })

  it('takes no times from an event that ends before it starts', async () => {
    glean.artifacts = [notesPart()]
    glean.events = [
      'events[1]:',
      '  - endTime: "2026-03-02T09:55:00Z"',
      '    startTime: "2026-03-02T10:05:00Z"',
      '    title: Harbour review',
    ].join('\n')
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { startedAt: undefined, endedAt: undefined },
    })
  })

  it('takes no times from an all-day event', async () => {
    glean.artifacts = [notesPart()]
    glean.events =
      'events[1]:\n  - endTime: 2026-03-03\n    startTime: 2026-03-02\n    title: Harbour review'
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { startedAt: undefined, createdAt: new Date('2026-03-02T10:00:00Z') },
    })
  })

  it('counts a transcript with neither part and does not list it', async () => {
    glean.transcripts = [transcript([])]

    expect(await openSession().discover('meeting', {})).toMatchObject({
      refs: [],
      notImportable: 1,
    })
  })

  it('pairs each of a day’s meetings with one title with its own notes', async () => {
    glean.artifacts = [
      scribe(id('1'), '2026-03-02T09:00:00Z', 'morning'),
      scribe(id('2'), '2026-03-02T09:30:00Z', SUMMARY_TEXT),
      scribe(id('3'), '2026-03-02T15:00:00Z', 'afternoon'),
      scribe(id('4'), '2026-03-02T15:30:00Z', SUMMARY_TEXT),
    ]
    glean.transcripts = [
      ['09', '1', '2'],
      ['15', '3', '4'],
    ].map(([hour, notes, summary]) => ({
      ...transcript([id(notes), id(summary)]),
      id: id(hour[1]),
      created: `2026-03-02T${hour}:00:00Z`,
      updated: `2026-03-02T${hour}:30:00Z`,
    }))
    const { refs } = await openSession().discover('meeting', {})

    const pairs = refs.map((ref) => {
      const { summary, notes } = asMeeting(ref).parts
      return [summary?.externalId, notes?.externalId]
    })
    expect(pairs.sort()).toEqual([
      [id('2'), id('1')],
      [id('4'), id('3')],
    ])
  })

  it.each([
    ['both written during the meeting', '2026-03-02T10:05:00Z'],
    ['the first opened with it', '2026-03-02T10:00:00Z'],
  ])('never calls notes a summary on their order alone: %s', async (_name, opened) => {
    glean.artifacts = [
      scribe(id('1'), opened, 'one thought'),
      scribe(id('2'), '2026-03-02T10:20:00Z', 'another'),
    ]
    glean.transcripts = [transcript([id('1'), id('2')])]
    const { refs } = await openSession().discover('meeting', {})

    expect(refs).toHaveLength(2)
    expect(refs.every((ref) => asMeeting(ref).parts.summary === undefined)).toBe(true)
  })

  it('calls a part the notes, whatever headings it has, when its transcript is gone for good', async () => {
    glean.artifacts = [summaryPart()]
    for (const problem of ['DOC_ID_NOT_FOUND', 'DOC_FETCH_BY_ID_FAILED', 'PERMISSION_DENIED']) {
      glean.transcripts = [transcript([SUMMARY])]
      glean.overrides.set('read_document', ({ urls }) =>
        toolText(
          `documents[1]{problemType,url}:\n  ${problem},${JSON.stringify((urls as string[])[0])}`
        )
      )
      const session = openSession()
      const { refs, coverage } = await session.discover('meeting', {})
      expect(coverage).toBe('since')
      expect(refs.map((ref) => asMeeting(ref).parts)).toEqual([
        { notes: expect.objectContaining({ externalId: SUMMARY }) },
      ])
      const result = await session.read(refs[0])
      if (result.status !== 'ok' || result.item.kind !== 'meeting') throw new Error(result.status)
      expect(result.item.parts).toEqual({
        notes: expect.objectContaining({ markdown: SUMMARY_TEXT }),
      })
    }
  })

  it('lists a part that only its transcript names, and the same one once search finds it', async () => {
    glean.artifacts = [{ ...notesPart(), title: 'Harbour review', unlisted: true }]
    glean.transcripts = [transcript([NOTES])]
    const session = openSession()
    const listing = await session.discover('meeting', {})

    expect(listing.notImportable).toBe(0)
    expect(listing.refs).toHaveLength(1)
    const result = await session.read(listing.refs[0])
    expect(result).toMatchObject({
      status: 'ok',
      item: { title: 'Harbour review', parts: { notes: { markdown: 'Ask Kim about paint' } } },
    })
    expect(JSON.stringify([listing, result])).not.toContain('marmalade')

    glean.artifacts = [notesPart()]
    expect((await openSession().discover('meeting', {})).refs).toEqual(listing.refs)
  })

  it('joins a part search leaves out to the one it finds', async () => {
    glean.artifacts = [summaryPart(), { ...notesPart(), unlisted: true }]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const { refs } = await openSession().discover('meeting', {})

    expect(refs).toHaveLength(1)
    expect(asMeeting(refs[0]).parts).toMatchObject({
      summary: { externalId: SUMMARY },
      notes: { externalId: NOTES },
    })
  })

  it('leaves out attached parts that are deleted or empty', async () => {
    glean.artifacts = [
      { ...summaryPart(), deleted: true },
      { ...notesPart(), text: '', unlisted: true },
    ]
    glean.transcripts = [transcript([SUMMARY, NOTES])]

    expect(await openSession().discover('meeting', {})).toMatchObject({
      refs: [],
      notImportable: 1,
    })
  })

  it('takes an attached part as absent only when its history says so', async () => {
    glean.artifacts = [summaryPart(), { ...notesPart(), unlisted: true, pageless: true }]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: {
        parts: {
          summary: { markdown: SUMMARY_TEXT },
          notes: { externalId: NOTES, markdown: 'Ask Kim about paint' },
        },
      },
    })

    glean.overrides.set('list_artifact_versions', ({ artifact_id }) =>
      artifact_id === NOTES ? toolFailure('DOC_ID_NOT_FOUND') : undefined
    )
    const [alone] = (await openSession().discover('meeting', {})).refs
    expect(asMeeting(alone).parts).toEqual({
      summary: expect.objectContaining({ externalId: SUMMARY }),
    })
  })

  it('does not report a part gone, or drop it, when only its page is', async () => {
    glean.artifacts = [summaryPart(), { ...notesPart(), unlisted: true, pageless: true }]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs
    glean.overrides.set('get_artifact_version', ({ artifact_id }) =>
      artifact_id === NOTES ? toolText('something: else') : undefined
    )

    expect(await session.read(ref)).toMatchObject({
      status: 'unreadable',
      reason: 'unexpected_shape',
    })
  })

  it('leaves out a notes page that nobody wrote on', async () => {
    glean.artifacts = [
      summaryPart(),
      { ...notesPart(), text: ' \n', unlisted: true, pageless: true },
    ]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs
    const result = await session.read(ref)

    expect(asMeeting(ref).parts.notes?.externalId).toBe(NOTES)
    expect(result).toMatchObject({ status: 'ok', item: { parts: { summary: {} } } })
    expect(result).not.toHaveProperty('item.parts.notes.markdown')
  })

  /** What stands in for a summary Glean had nothing to write from, in words of this test's own. */
  const placeholder = (text = 'This one was too short to sum up.\n\n* Talk more\n* Try again') => ({
    ...summaryPart(),
    text,
    unlisted: true,
  })

  it('imports the notes alone while the summary is a placeholder, and the summary once it is real', async () => {
    const notes = { ...notesPart(), unlisted: true, pageless: true }
    glean.artifacts = [placeholder(), notes]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const session = openSession()
    const [before] = (await session.discover('meeting', {})).refs

    for (const reader of [session, openSession()]) {
      const result = await reader.read(before)
      expect(result).toMatchObject({
        status: 'ok',
        item: { parts: { notes: { markdown: 'Ask Kim about paint' } } },
      })
      expect(result).not.toHaveProperty('item.parts.summary.markdown')
    }

    glean.artifacts = [{ ...placeholder(SUMMARY_TEXT), updated: '2026-03-03T09:00:00Z' }, notes]
    const [after] = (await openSession().discover('meeting', {})).refs
    expect(after.externalId).toBe(before.externalId)
    expect(after.versionKey).not.toBe(before.versionKey)
    expect(await openSession().read(after)).toMatchObject({
      status: 'ok',
      item: { parts: { summary: { markdown: SUMMARY_TEXT }, notes: {} } },
    })
  })

  it('counts a meeting with nothing but a placeholder and a blank page as not importable', async () => {
    glean.artifacts = [
      placeholder('Reworded: there was not enough here.'),
      { ...notesPart(), text: '\n', unlisted: true, pageless: true },
    ]
    glean.transcripts = [transcript([SUMMARY, NOTES])]

    expect(await openSession().discover('meeting', {})).toMatchObject({
      refs: [],
      notImportable: 1,
      coverage: 'full',
    })
  })

  it('takes a short plain summary for a placeholder only until search lists it', async () => {
    const notes = { ...notesPart(), unlisted: true }
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.artifacts = [placeholder('Blue it is.'), notes]
    const [before] = (await openSession().discover('meeting', {})).refs
    glean.artifacts = [{ ...placeholder('Blue it is.'), unlisted: false }, notes]
    const [after] = (await openSession().discover('meeting', {})).refs

    expect(after.versionKey).not.toBe(before.versionKey)
    expect(await openSession().read(after)).toMatchObject({
      item: { parts: { summary: { markdown: 'Blue it is.' } } },
    })
  })

  it('sees a new version of notes that search does not list, and reads that one', async () => {
    const first = { ...notesPart(), unlisted: true, pageless: true }
    glean.artifacts = [first]
    glean.transcripts = [transcript([NOTES])]
    const [before] = (await openSession().discover('meeting', {})).refs
    expect(await openSession().read(before)).toMatchObject({
      item: { parts: { notes: { markdown: 'Ask Kim about paint' } } },
    })

    const updated = '2026-03-02T10:31:00Z'
    const text = '# Paint\n\n---\n\nAsk Kim  about paint\nShe said yes'
    glean.artifacts = [
      {
        ...first,
        updated,
        text,
        earlier: [{ updated: first.updated, text: 'Ask Kim about paint' }],
      },
    ]
    const [after] = (await openSession().discover('meeting', {})).refs
    expect(after.externalId).toBe(before.externalId)
    expect(after.versionKey).not.toBe(before.versionKey)
    const result = await openSession().read(after)
    expect(result).toMatchObject({
      status: 'ok',
      item: {
        parts: { notes: { externalId: NOTES, markdown: text } },
        createdAt: new Date('2026-03-02T10:00:00Z'),
      },
    })
  })

  it('reads a summary beside an empty page of notes that Glean has no document for', async () => {
    const title = 'Harbour review '.repeat(20).trim()
    const empty = { ...notesPart(), title, text: '', unlisted: true, pageless: true }
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.artifacts = [summaryPart(), empty]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs
    const result = await session.read(ref)
    if (result.status !== 'ok' || result.item.kind !== 'meeting') throw new Error(result.status)
    expect(result.item.parts).toEqual({
      summary: expect.objectContaining({ markdown: SUMMARY_TEXT }),
    })

    glean.artifacts = [{ ...placeholder(), pageless: true }, empty]
    expect(await openSession().discover('meeting', {})).toMatchObject({
      refs: [],
      notImportable: 1,
    })
  })

  it('does not take a page for empty when Glean leaves out the text it has', async () => {
    glean.artifacts = [{ ...notesPart(), text: '?', pageless: true }]
    glean.transcripts = [transcript([NOTES])]
    glean.overrides.set('get_artifact_version', () =>
      toolText(`artifactId: ${NOTES}\nname: Harbour review\ntype: scribe\nversion: 1`)
    )
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs
    expect(await session.read(ref)).toMatchObject({ status: 'unreadable' })
  })

  describe('a summary regenerated over the notes', () => {
    const TYPED = 'Ask Kim about paint'
    const REGENERATED = '# The blue boat\n\nIt was chosen for its paint.'
    const regeneratedAt = '2026-03-02T10:31:00Z'
    const notes = (changes: Partial<FakeArtifact> = {}) => ({
      ...notesPart(),
      unlisted: true,
      pageless: true,
      updated: regeneratedAt,
      text: REGENERATED,
      untouched: true,
      earlier: [{ updated: '2026-03-02T10:30:40Z', text: TYPED }],
      ...changes,
    })
    const readMeeting = async () => {
      const session = openSession()
      const { refs } = await session.discover('meeting', {})
      expect(refs).toHaveLength(1)
      const results = [await session.read(refs[0]), await openSession().read(refs[0])]
      expect(results[1]).toEqual(results[0])
      const [result] = results
      if (result.status !== 'ok' || result.item.kind !== 'meeting') throw new Error(result.status)
      const { summary, notes } = result.item.parts
      return { ref: asMeeting(refs[0]), summary, notes }
    }
    beforeEach(() => {
      glean.transcripts = [transcript([SUMMARY, NOTES])]
      glean.chats = [{ id: 'ff', updated: regeneratedAt }]
    })

    it('keeps the typed notes the notes and takes the new text for the summary', async () => {
      glean.artifacts = [placeholder(), { ...notesPart(), unlisted: true, pageless: true }]
      const before = await readMeeting()
      expect([before.summary?.markdown, before.notes?.markdown]).toEqual([undefined, TYPED])

      glean.artifacts = [placeholder(), notes()]
      const after = await readMeeting()
      expect(after.notes).toMatchObject({ externalId: NOTES, markdown: TYPED })
      expect(after.summary).toMatchObject({
        externalId: SUMMARY,
        markdown: REGENERATED,
        // The notes' version, whose text it is.
        versionKey: after.ref.parts.notes?.versionKey,
      })
      expect(after.ref.externalId).toBe(before.ref.externalId)
      expect(after.ref.parts.notes?.versionKey).not.toBe(before.ref.parts.notes?.versionKey)
    })

    it('takes the newest of several', async () => {
      glean.chats = [{ id: 'ff', updated: '2026-03-02T10:40:00Z' }]
      glean.artifacts = [
        placeholder(),
        notes({
          updated: '2026-03-02T10:40:00Z',
          text: '# Second try',
          earlier: [
            { updated: '2026-03-02T10:30:40Z', text: TYPED },
            { updated: regeneratedAt, text: REGENERATED, untouched: true },
          ],
        }),
      ]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual(['# Second try', TYPED])
    })

    it('keeps both what was typed before it and what was typed after it', async () => {
      glean.artifacts = [
        placeholder(),
        notes({
          updated: '2026-03-02T10:50:00Z',
          text: '# The blue boat\n\nNo, green.',
          untouched: false,
          earlier: [
            { updated: '2026-03-02T10:30:40Z', text: TYPED },
            { updated: regeneratedAt, text: REGENERATED, untouched: true },
          ],
        }),
      ]

      const { summary, notes: kept } = await readMeeting()
      expect(summary?.markdown).toBe(REGENERATED)
      expect(kept?.markdown).toBe(`${TYPED}\n\n# The blue boat\n\nNo, green.`)
    })

    it('puts it before a real summary', async () => {
      glean.artifacts = [summaryPart(), notes()]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([REGENERATED, TYPED])
    })

    it('leaves the notes out when nobody had typed any', async () => {
      glean.artifacts = [
        placeholder(),
        notes({ earlier: [{ updated: '2026-03-02T10:30:09Z', text: '' }] }),
      ]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([REGENERATED, undefined])
    })

    it('needs no summary part of its own', async () => {
      glean.artifacts = [notes()]

      const { ref, summary, notes: kept } = await readMeeting()
      expect(ref.parts.summary).toBeUndefined()
      expect([summary?.markdown, kept?.markdown]).toEqual([REGENERATED, TYPED])
    })

    it.each([
      [
        'the chat was last used before it',
        { chats: [{ id: 'ff', updated: '2026-03-02T10:30:10Z' }] },
      ],
      ['the chat is not found', { chats: [] }],
      ['it was changed in place', { version: { untouched: false } }],
      ['its transcript is gone', { transcripts: [] }],
      ['the recording is of another meeting', { transcripts: [transcript([SUMMARY])] }],
      [
        'it was made while the meeting was still on',
        { transcripts: [{ ...transcript([NOTES]), updated: '2026-03-02T10:45:00Z' }] },
      ],
    ])('calls it the notes, beside what was typed, when %s', async (_name, unclear) => {
      const { version, ...rest } = { version: {}, ...unclear }
      Object.assign(glean, rest)
      glean.artifacts = [notes({ ...version, unlisted: false, pageless: false })]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([undefined, `${TYPED}\n\n${REGENERATED}`])
    })

    it('keeps the first and last text typed before it, and nothing twice', async () => {
      const typed = (...texts: string[]) =>
        texts.map((text) => ({ updated: '2026-03-02T10:30:40Z', text }))
      glean.artifacts = [notes({ earlier: typed(TYPED, 'Green, not blue') })]
      expect((await readMeeting()).notes?.markdown).toBe(`${TYPED}\n\nGreen, not blue`)

      glean.artifacts = [notes({ earlier: typed(TYPED, 'Ask Kim') })]
      expect((await readMeeting()).notes?.markdown).toBe(TYPED)

      glean.artifacts = [notes({ earlier: typed('Call Ann', 'Call Anna') })]
      expect((await readMeeting()).notes?.markdown).toBe('Call Ann\n\nCall Anna')
    })

    it('keeps the typed notes when the transcript goes before they are read', async () => {
      glean.artifacts = [notes({ text: SUMMARY_TEXT })]
      const { refs } = await openSession().discover('meeting', {})
      glean.transcripts = []

      const result = await openSession().read(refs[0])
      expect(result).toMatchObject({
        status: 'ok',
        item: { parts: { notes: { markdown: `${TYPED}\n\n${SUMMARY_TEXT}` } } },
      })
    })

    it('keeps what was typed before and between each of them', async () => {
      glean.chats = [{ id: 'ff', updated: '2026-03-02T10:50:00Z' }]
      const at = (minute: number) => `2026-03-02T10:${minute}:00Z`
      const regenerated = (minute: number, text: string) => ({
        updated: at(minute),
        text,
        untouched: true,
      })
      glean.artifacts = [
        placeholder(),
        notes({
          updated: at(50),
          text: '# Third try',
          earlier: [
            { updated: '2026-03-02T10:30:40Z', text: TYPED },
            { updated: '2026-03-02T10:30:45Z', text: 'Ask Lee' },
            regenerated(31, REGENERATED),
            { updated: at(35), text: 'Green, not blue' },
            regenerated(40, '# Second try'),
            { updated: at(45), text: 'Or red' },
          ],
        }),
      ]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([
        '# Third try',
        [TYPED, 'Ask Lee', 'Green, not blue', 'Or red'].join('\n\n'),
      ])
    })

    it('reads again when the person types while it is being read', async () => {
      glean.artifacts = [placeholder(), notes()]
      const session = openSession()
      const [ref] = (await session.discover('meeting', {})).refs
      glean.overrides.set('get_artifact_version', ({ artifact_id }) => {
        if (artifact_id === NOTES) glean.artifacts = [placeholder(), notes({ untouched: false })]
        return undefined
      })
      await expect(session.read(ref)).rejects.toThrow('Glean is not answering')

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([undefined, `${TYPED}\n\n${REGENERATED}`])
    })

    it('does not lose a short note typed while it is being read', async () => {
      glean.artifacts = [placeholder(), notes()]
      const session = openSession()
      const [ref] = (await session.discover('meeting', {})).refs
      glean.overrides.set('get_artifact_version', ({ artifact_id }) => {
        if (artifact_id === NOTES)
          glean.artifacts = [placeholder(), notes({ text: 'Call Lee', untouched: false })]
        return undefined
      })
      await expect(session.read(ref)).rejects.toThrow('Glean is not answering')
      glean.overrides.clear()
      expect(await session.read(ref)).toMatchObject({
        status: 'ok',
        item: { parts: { notes: { markdown: expect.stringContaining('Call Lee') } } },
      })
    })

    it('reads again when the notes are deleted while they are being read', async () => {
      glean.artifacts = [summaryPart(), notes()]
      const session = openSession()
      const [ref] = (await session.discover('meeting', {})).refs
      glean.overrides.set('get_artifact_version', ({ artifact_id }) => {
        if (artifact_id !== NOTES) return undefined
        glean.artifacts = [summaryPart()]
        return toolText(
          `${REGENERATED}\n\n---\nartifactId: ${NOTES}\ntype: scribe\nversion: 2\nrevision: 1`
        )
      })
      await expect(session.read(ref)).rejects.toThrow('Glean is not answering')
      glean.overrides.clear()
      expect(await session.read(ref)).toMatchObject({
        status: 'ok',
        item: { parts: { summary: { markdown: SUMMARY_TEXT } } },
      })
    })

    it('takes a short one that search finds', async () => {
      glean.artifacts = [
        placeholder(),
        notes({ text: 'Blue it is', unlisted: false, pageless: false }),
      ]
      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual(['Blue it is', TYPED])
    })

    it('keeps the first text typed on a page that was saved blank', async () => {
      const earlier = ['', TYPED, 'Ask Lee'].map((text) => ({
        updated: '2026-03-02T10:30:40Z',
        text,
      }))
      glean.artifacts = [placeholder(), notes({ earlier })]
      expect((await readMeeting()).notes?.markdown).toBe(`${TYPED}\n\nAsk Lee`)
    })

    it('goes by whichever of its chats was updated last', async () => {
      const { attachments, ...rest } = transcript([SUMMARY, NOTES])
      glean.transcripts = [{ ...rest, attachments: [...attachments, 'ASSISTANT_chat_ee'] }]
      glean.chats = [
        { id: 'ff', updated: '2026-03-02T10:30:10Z' },
        { id: 'ee', updated: regeneratedAt },
      ]
      glean.artifacts = [placeholder(), notes()]
      expect((await readMeeting()).summary?.markdown).toBe(REGENERATED)
    })

    it('waits for a transcript that Glean could not open', async () => {
      glean.artifacts = [placeholder(), notes()]
      const session = openSession()
      const [ref] = (await session.discover('meeting', {})).refs
      glean.overrides.set('read_document', ({ urls }) =>
        (urls as string[])[0].includes('/transcript/')
          ? toolText(
              `documents[1]{problemType,url}:\n  UNKNOWN_ERROR_LINK,${JSON.stringify((urls as string[])[0])}`
            )
          : undefined
      )
      await expect(session.read(ref)).rejects.toThrow('read_document')
    })

    it('keeps typed notes whose latest version is blank', async () => {
      glean.artifacts = [notes({ text: '' })]
      expect((await readMeeting()).notes?.markdown).toBe(TYPED)
    })

    it('reads the list of chats once for all meetings, as far as it needs to', async () => {
      glean.pageSize = 2
      glean.chats = [
        { id: 'a1', updated: '2026-03-09T10:00:00Z' },
        { id: 'a2', updated: '2026-03-08T10:00:00Z' },
        { id: 'ff', updated: regeneratedAt },
        { id: 'a3', updated: '2026-02-20T10:00:00Z' },
        { id: 'a4', updated: '2026-02-19T10:00:00Z' },
        { id: 'a5', updated: '2026-02-18T10:00:00Z' },
        { id: 'a6', updated: '2026-02-17T10:00:00Z' },
      ]
      const chatPages = () =>
        glean.callsTo('search').filter(({ args }) => args.app === 'assistant').length
      glean.artifacts = [placeholder(), notes()]
      const session = openSession()
      const [ref] = (await session.discover('meeting', {})).refs
      await Promise.all([session.read(ref), session.read(ref)])
      expect(chatPages()).toBe(2)

      glean.chats = glean.chats.filter(({ id: chat }) => chat !== 'ff')
      const other = openSession()
      await other.read(ref)
      expect(chatPages()).toBe(4)
    })

    it.each([
      ['leaves out a placeholder saved over the notes', regeneratedAt, TYPED],
      [
        'keeps a short note saved before a later chat',
        '2026-03-02T11:00:00Z',
        `${TYPED}\n\nCall Lee`,
      ],
    ])('%s', async (_name, chatUpdated, expected) => {
      glean.chats = [{ id: 'ff', updated: chatUpdated }]
      glean.artifacts = [placeholder(), notes({ text: 'Call Lee' })]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([undefined, expected])
    })

    it('keeps the typed notes when the transcript is gone and the new text is listed as a summary', async () => {
      // Another meeting of the same name, an hour before.
      glean.transcripts = [
        {
          ...transcript([]),
          id: id('9'),
          created: '2026-03-02T09:00:00Z',
          updated: '2026-03-02T09:30:00Z',
        },
      ]
      glean.artifacts = [notes({ text: SUMMARY_TEXT, unlisted: false, pageless: false })]

      const { summary, notes: kept } = await readMeeting()
      expect([summary?.markdown, kept?.markdown]).toEqual([
        undefined,
        `${TYPED}\n\n${SUMMARY_TEXT}`,
      ])
    })

    it('takes a summary the person edited for the summary alone', async () => {
      const edited = `${SUMMARY_TEXT}\n\nAnd green`
      const listed = { unlisted: false, pageless: false, text: edited }
      glean.transcripts = [transcript([SUMMARY])]
      for (const first of [SUMMARY_TEXT, 'This one was too short']) {
        glean.artifacts = [
          {
            ...summaryPart(),
            ...listed,
            updated: regeneratedAt,
            earlier: [{ updated: '2026-03-02T10:30:10Z', text: first }],
          },
        ]
        const { summary, notes: kept } = await readMeeting()
        expect([summary?.markdown, kept?.markdown]).toEqual([edited, undefined])
      }
    })
  })

  it('joins a summary written a moment before its transcript was last touched', async () => {
    glean.artifacts = [notesPart(), scribe(SUMMARY, '2026-03-02T10:30:08Z', 'Blue it is')]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const { refs } = await openSession().discover('meeting', {})

    expect(refs.map((ref) => asMeeting(ref).parts)).toEqual([
      {
        summary: expect.objectContaining({ externalId: SUMMARY }),
        notes: expect.objectContaining({ externalId: NOTES }),
      },
    ])
  })

  it('knows a summary without any heading by when it was made', async () => {
    const plain = { ...summaryPart(), created: '2026-03-02T10:30:09Z', text: 'Blue it is' }
    glean.artifacts = [plain]
    glean.transcripts = [transcript([SUMMARY])]
    const [alone] = (await openSession().discover('meeting', {})).refs
    expect(asMeeting(alone).parts).toEqual({
      summary: expect.objectContaining({ externalId: SUMMARY }),
    })

    glean.artifacts = [{ ...plain, created: '2026-03-02T10:20:00Z' }]
    const [midway] = (await openSession().discover('meeting', {})).refs
    expect(asMeeting(midway).parts.summary).toBeUndefined()
  })

  it('still lists an attached part that Glean cannot describe, and not as the summary', async () => {
    glean.artifacts = [summaryPart(), { ...notesPart(), unlisted: true }]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.overrides.set('list_artifact_versions', () => toolText('something: else'))
    const both = await openSession().discover('meeting', {})
    expect(both).toMatchObject({ coverage: 'full', notImportable: 0 })
    expect(both.refs.map((ref) => asMeeting(ref).parts.notes?.externalId)).toEqual([NOTES])

    glean.artifacts = [
      notesPart(),
      { ...scribe(SUMMARY, '2026-03-02T10:30:10Z', 'x'), unlisted: true },
    ]
    const { refs } = await openSession().discover('meeting', {})
    expect(refs).toHaveLength(2)
    expect(refs.every((ref) => asMeeting(ref).parts.summary === undefined)).toBe(true)
  })

  describe('meetings whose transcript is gone', () => {
    const generated = (changes: Partial<FakeArtifact> = {}): FakeArtifact => ({
      ...summaryPart(),
      untouched: true,
      ...changes,
    })
    const listParts = async () => {
      const { refs } = await openSession().discover('meeting', {})
      return refs.map((ref) => {
        const { summary, notes } = asMeeting(ref).parts
        return [summary?.externalId, notes?.externalId]
      })
    }
    const APART = [
      [undefined, SUMMARY],
      [undefined, NOTES],
    ]

    it('joins the summary Glean wrote and the notes typed before it', async () => {
      glean.artifacts = [generated(), notesPart()]
      const session = openSession()
      const { refs } = await session.discover('meeting', {})
      expect(refs).toHaveLength(1)
      expect(await session.read(refs[0])).toMatchObject({
        status: 'ok',
        item: {
          parts: {
            summary: { externalId: SUMMARY, markdown: SUMMARY_TEXT },
            notes: { externalId: NOTES, markdown: 'Ask Kim about paint' },
          },
        },
      })
    })

    it('changes nothing about a meeting it listed while the transcript was there', async () => {
      glean.artifacts = [generated(), notesPart()]
      glean.transcripts = [transcript([SUMMARY, NOTES])]
      const before = await openSession().discover('meeting', {})
      glean.transcripts = []
      expect((await openSession().discover('meeting', {})).refs).toEqual(before.refs)
    })

    it.each([
      ['was pasted or edited', { untouched: false }],
      [
        'was saved again later',
        { earlier: [{ updated: '2026-03-02T10:30:10Z', text: SUMMARY_TEXT, untouched: true }] },
      ],
      ['shows its heading in the search result alone', { text: 'Mine', snippet: SUMMARY_TEXT }],
    ])('calls a part the notes when it %s', async (_name, changes) => {
      glean.artifacts = [generated(changes), notesPart()]
      expect((await listParts()).sort()).toEqual(APART)
    })

    it.each([
      ['does not say whether it was edited', 'versions[1]{version}:\n  1'],
      ['lacks the first version', 'versions[1]{hasInPlaceUpdates,version}:\n  false,2'],
      ['is in a form Sim does not know', 'something: else'],
    ])('calls a part the notes when its history %s', async (_name, history) => {
      glean.artifacts = [generated()]
      glean.overrides.set('list_artifact_versions', () => toolText(history))
      expect(await listParts()).toEqual([[undefined, SUMMARY]])
    })

    it('calls a part the notes when it is typed on while it is being told', async () => {
      glean.artifacts = [generated()]
      glean.overrides.set('get_artifact_version', () => {
        glean.artifacts = [generated({ untouched: false, text: `${SUMMARY_TEXT}\n\nMine` })]
        return undefined
      })
      expect(await listParts()).toEqual([[undefined, SUMMARY]])
    })

    it('waits when the history cannot be read for now', async () => {
      glean.artifacts = [generated()]
      glean.overrides.set('list_artifact_versions', () => toolFailure('Internal error'))
      await expect(listParts()).rejects.toMatchObject({ category: 'provider_unavailable' })
    })

    it('leaves apart what it cannot pair for certain', async () => {
      const at = (digit: string, time: string, changes: Partial<FakeArtifact> = {}) => ({
        ...scribe(id(digit), `2026-03-02T${time}:00Z`, 'typed'),
        ...changes,
      })
      const made = { untouched: true, text: SUMMARY_TEXT }
      for (const parts of [
        // Two notes that could each be the summary's, and two summaries that could each be theirs.
        [at('1', '09:00'), at('2', '09:20'), at('3', '09:50', made)],
        [at('1', '09:00'), at('2', '09:30', made), at('3', '10:30', made)],
        // Written before the notes, longer after them than a meeting lasts, or under another title.
        [at('1', '09:00', made), at('2', '09:30')],
        [at('1', '09:00'), at('2', '15:00', made)],
        [at('1', '09:00'), at('2', '09:30', { ...made, title: 'Paint review' })],
      ]) {
        glean.artifacts = parts
        expect(await listParts()).toHaveLength(parts.length)
      }
    })

    it('pairs two meetings of one title on one day each with its own notes', async () => {
      const made = { untouched: true, text: SUMMARY_TEXT }
      glean.artifacts = [
        scribe(id('1'), '2026-03-02T09:00:00Z', 'morning'),
        { ...scribe(id('2'), '2026-03-02T09:30:00Z', ''), ...made },
        scribe(id('3'), '2026-03-02T15:00:00Z', 'afternoon'),
        { ...scribe(id('4'), '2026-03-02T15:30:00Z', ''), ...made },
      ]
      expect((await listParts()).sort()).toEqual([
        [id('2'), id('1')],
        [id('4'), id('3')],
      ])
    })

    it.each([
      ['DOC_ID_NOT_FOUND', [SUMMARY, undefined]],
      ['PERMISSION_DENIED', [undefined, SUMMARY]],
    ])(
      'goes by the text once a listed transcript is gone, not when refused: %s',
      async (problem, parts) => {
        glean.artifacts = [generated()]
        glean.transcripts = [transcript([SUMMARY])]
        glean.overrides.set('read_document', ({ urls }) =>
          toolText(
            `documents[1]{problemType,url}:\n  ${problem},${JSON.stringify((urls as string[])[0])}`
          )
        )
        expect(await listParts()).toEqual([parts])
      }
    )

    it('does not ask the text while a transcript that may have the part is there', async () => {
      glean.artifacts = [generated()]
      glean.transcripts = [transcript([])]
      expect(await listParts()).toEqual([[undefined, SUMMARY]])
      expect(glean.callsTo('list_artifact_versions')).toHaveLength(0)
    })
  })

  it('holds back what may be of a transcript it could not open, until it can', async () => {
    const other = scribe(id('1'), '2026-03-02T14:00:00Z', 'other', 'Another meeting')
    glean.artifacts = [summaryPart(), notesPart(), other]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.overrides.set('read_document', ({ urls }) =>
      toolText(
        `documents[1]{problemType,url}:\n  UNKNOWN_ERROR_LINK,${JSON.stringify((urls as string[])[0])}`
      )
    )
    const unread = await openSession().discover('meeting', {})
    expect(unread.refs.map(({ externalId }) => externalId)).toEqual([id('1')])
    expect(unread.coverage).toBe('since')

    glean.overrides.clear()
    const read = await openSession().discover('meeting', {})
    expect(read.coverage).toBe('full')
    expect(read.refs.map((ref) => asMeeting(ref).parts)).toContainEqual({
      summary: expect.objectContaining({ externalId: SUMMARY }),
      notes: expect.objectContaining({ externalId: NOTES }),
    })
  })

  it('counts the recordings that did not open and may leave a meeting out', async () => {
    const recording = (digit: string, hour: string, attachments: string[]) => ({
      ...transcript(attachments),
      id: id(digit),
      created: `2026-03-02T${hour}:00:00Z`,
      updated: `2026-03-02T${hour}:30:00Z`,
    })
    glean.artifacts = [
      // One that opens, and the notes of the one that is refused.
      scribe(id('1'), '2026-03-02T09:00:00Z', 'opened'),
      scribe(id('2'), '2026-03-02T11:00:00Z', 'refused'),
    ]
    glean.transcripts = [recording('a', '09', [id('1')])]
    const unopened = async () => (await openSession().discover('meeting', {})).unopened
    expect(await unopened()).toBe(0)

    const problems: Record<string, string> = {}
    glean.overrides.set('read_document', ({ urls }) => {
      const rows = (urls as string[]).map((url) => {
        const problem = problems[url.split('/').at(-1) ?? '']
        return problem
          ? `  - problemType: ${problem}\n    url: ${JSON.stringify(url)}`
          : `  - attachments[1]{fileId}:\n    ARTIFACTS_scribe_${id('1')}\n    url: ${JSON.stringify(url)}`
      })
      return toolText(`documents[${rows.length}]:\n${rows.join('\n')}`)
    })
    for (const [digit, hour, problem, expected] of [
      ['b', '11', 'PERMISSION_DENIED', 0],
      ['c', '13', 'PERMISSION_DENIED', 1],
      ['d', '15', 'DOC_ID_NOT_FOUND', 1],
      ['e', '17', 'UNKNOWN_ERROR_LINK', 2],
      ['f', '19', 'DOC_FETCH_BY_ID_FAILED', 2],
    ] as const) {
      glean.transcripts = [...glean.transcripts, recording(digit, hour, [])]
      problems[id(digit)] = problem
      expect([problem, await unopened()]).toEqual([problem, expected])
    }
  })

  it('keeps notes that read as a summary private under a title of their own', async () => {
    const own = scribe(NOTES, '2026-03-02T10:00:01Z', '# Meeting Flow\nPrivate thought')
    glean.artifacts = [{ ...own, title: 'Renamed' }]
    glean.transcripts = [transcript([NOTES])]
    glean.tools = glean.tools.filter((tool) => tool !== 'list_artifact_versions')
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs
    const result = await session.read(ref)
    if (result.status !== 'ok' || result.item.kind !== 'meeting') throw new Error(result.status)
    expect(Object.keys(result.item.parts)).toEqual(['notes'])
  })

  it('keeps lone notes private when they were opened with a recording, also in a new session', async () => {
    glean.artifacts = [scribe(NOTES, '2026-03-02T10:00:01Z', '# Meeting Flow\nPrivate thought')]
    glean.transcripts = [transcript([NOTES])]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    const withoutDates = glean.tools.filter((tool) => tool !== 'list_artifact_versions')
    for (const [reader, tools] of [
      [session, glean.tools],
      [openSession(), glean.tools],
      [openSession(), withoutDates],
    ] as const) {
      glean.tools = [...tools]
      const result = await reader.read(ref)
      expect(result).toMatchObject({
        status: 'ok',
        item: { parts: { notes: { externalId: NOTES } } },
      })
      expect(result).not.toHaveProperty('item.parts.summary')
    }
  })

  it('knows a summary written just as the next meeting starts', async () => {
    glean.artifacts = [{ ...summaryPart(), snippet: 'We chose the blue boat.…' }]
    glean.transcripts = [
      transcript([SUMMARY]),
      { ...transcript([]), id: id('9'), title: 'Paint review', created: summaryPart().created },
    ]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { parts: { summary: { externalId: SUMMARY } } },
    })
  })

  it.each([
    ['opened with a recording that ended at once', '2026-03-02T10:00:00Z', '2026-03-02T10:00:02Z'],
    ['made some time after the recording', '2026-03-02T10:40:00Z', '2026-03-02T10:30:09Z'],
  ])('keeps a lone part the notes when it was %s', async (_name, created, ended) => {
    glean.artifacts = [scribe(NOTES, created, SUMMARY_TEXT)]
    glean.transcripts = [{ ...transcript([NOTES]), updated: ended }]
    const [ref] = (await openSession().discover('meeting', {})).refs
    expect(Object.keys(asMeeting(ref).parts)).toEqual(['notes'])
  })

  it('takes a summary that was slow to come, beside the notes, and not a page made much later', async () => {
    for (const [created, parts] of [
      ['2026-03-02T10:32:00Z', [['summary', 'notes']]],
      ['2026-03-02T12:00:00Z', [['notes'], ['notes']]],
    ] as const) {
      glean.artifacts = [notesPart(), scribe(SUMMARY, created, SUMMARY_TEXT)]
      glean.transcripts = [transcript([SUMMARY, NOTES])]
      const { refs } = await openSession().discover('meeting', {})
      expect(refs.map((ref) => Object.keys(asMeeting(ref).parts))).toEqual(parts)
    }
  })

  it('keeps the parts a transcript told apart, whatever heading the notes have', async () => {
    glean.artifacts = [
      scribe(NOTES, '2026-03-02T10:00:00Z', '# Meeting Flow\nPrivate thought'),
      scribe(SUMMARY, '2026-03-02T10:30:10Z', 'Decisions: blue'),
    ]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { parts: { summary: { externalId: SUMMARY }, notes: { externalId: NOTES } } },
    })
  })

  it('refuses the listing when it cannot look an attached part up', async () => {
    glean.transcripts = [transcript([NOTES])]
    glean.overrides.set('list_artifact_versions', () => toolFailure('Internal error'))

    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('joins parts that are on different pages', async () => {
    glean.pageSize = 1
    glean.artifacts = [
      summaryPart(),
      scribe(id('1'), '2026-03-02T10:20:00Z', 'other', 'Another meeting'),
      notesPart(),
    ]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const { refs } = await openSession().discover('meeting', {})

    expect(refs.map(({ externalId }) => externalId).sort()).toEqual([id('1'), SUMMARY])
  })

  it('reads the part that is left, and reports the meeting gone when neither is', async () => {
    glean.artifacts = [summaryPart(), notesPart()]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    const session = openSession()
    const [ref] = (await session.discover('meeting', {})).refs

    glean.artifacts = [{ ...summaryPart(), deleted: true }, notesPart()]
    const partial = await session.read(ref)
    expect(partial).toMatchObject({
      status: 'ok',
      item: { parts: { notes: { externalId: NOTES } } },
    })

    glean.artifacts = []
    expect(await session.read(ref)).toEqual({ status: 'gone' })
  })

  describe('a long history', () => {
    const HOUR_MS = 60 * 60 * 1000
    const start = Date.parse('2026-01-01T09:00:00Z')
    const at = (ms: number) => new Date(ms).toISOString()
    const idOf = (sort: 'a' | 'b' | 'c', index: number) => sort + String(index).padStart(31, '0')

    /** The recording of one meeting in a row of them, twelve hours apart, and its two parts. */
    function meeting(index: number, startedAt = start + index * 12 * HOUR_MS) {
      const title = `Meeting ${index}`
      const [summary, notes] = [idOf('a', index), idOf('b', index)]
      const endedAt = startedAt + HOUR_MS / 2
      return {
        recording: {
          ...transcript([summary, notes]),
          id: idOf('c', index),
          title,
          created: at(startedAt),
          updated: at(endedAt),
        },
        parts: [
          scribe(summary, at(endedAt + 1_000), SUMMARY_TEXT, title),
          scribe(notes, at(startedAt), 'typed', title),
        ],
      }
    }

    function fill(count: number) {
      const meetings = Array.from({ length: count }, (_, index) => meeting(index))
      glean.transcripts = meetings.map(({ recording }) => recording)
      glean.artifacts = meetings.flatMap(({ parts }) => parts)
    }

    const pairsOf = (...pages: GleanDiscoverResult[]) =>
      pages.flatMap(({ refs }) =>
        refs.map((ref) => {
          const { summary, notes } = asMeeting(ref).parts
          return [summary?.externalId, notes?.externalId]
        })
      )
    const pair = (index: number) => [idOf('a', index), idOf('b', index)]

    it('comes in pages that another session can go on from, with no part on two of them', async () => {
      fill(130)
      glean.transcripts[120].attachments = []
      glean.artifacts = glean.artifacts.filter(({ title }) => title !== 'Meeting 120')
      glean.artifacts.push(scribe(id('1'), '2025-01-01T09:00:00Z', 'typed', 'No recording'))

      const whole = await listAll(openSession(), 'meeting')
      const first = await openSession().discover('meeting', {})
      const second = await openSession().discover('meeting', { cursor: first.nextCursor })

      for (const pages of [whole, [first, second]]) {
        expect(
          pages.map(({ refs, notImportable, coverage }) => [refs.length, notImportable, coverage])
        ).toEqual([
          [100, 0, 'full'],
          [30, 1, 'full'],
        ])
        expect(pairsOf(...pages)).toEqual([
          ...glean.transcripts.flatMap((_, index) => (index === 120 ? [] : [pair(index)])),
          [undefined, id('1')],
        ])
      }
    })

    it('goes on with a meeting held meanwhile, and leaves a new part of one already listed', async () => {
      fill(101)
      const notes = glean.artifacts[1]
      notes.unlisted = true
      const first = await openSession().discover('meeting', {})
      expect(pairsOf(first)).toContainEqual(pair(0))

      notes.unlisted = false
      const now = Date.now() + 1_000
      const held = meeting(500, now)
      const late = scribe(id('1'), at(now), SUMMARY_TEXT, 'Meeting 3')
      glean.transcripts[3].attachments.push(`ARTIFACTS_scribe_${late.id}`)
      glean.transcripts.push(held.recording)
      glean.artifacts.push(...held.parts, late)
      const second = await openSession().discover('meeting', { cursor: first.nextCursor })

      expect(second.hasMore).toBe(false)
      expect(pairsOf(second)).toEqual([pair(100), pair(500)])
      const again = await listAll(openSession(), 'meeting')
      expect(pairsOf(...again).flat()).toContain(late.id)
    })

    it('starts over when a recording turns up among those already read', async () => {
      fill(101)
      const { nextCursor } = await openSession().discover('meeting', {})
      const old = meeting(500, start - HOUR_MS)
      glean.transcripts.push(old.recording)
      glean.artifacts.push(...old.parts)

      await expect(openSession().discover('meeting', { cursor: nextCursor })).rejects.toMatchObject(
        { category: 'request_rejected' }
      )
    })

    it('remembers on the last page what did not open on the first', async () => {
      fill(101)
      glean.transcripts[1].problem = 'UNKNOWN_ERROR_LINK'
      glean.transcripts[2].problem = 'PERMISSION_DENIED'
      glean.transcripts[3].problem = 'PERMISSION_DENIED'
      glean.artifacts = glean.artifacts.filter(({ title }) => title !== 'Meeting 3')
      const first = await openSession().discover('meeting', {})
      const second = await openSession().discover('meeting', { cursor: first.nextCursor })

      expect([first.coverage, first.unopened, second.unopened]).toEqual(['since', 1, 1])
      expect(pairsOf(first)).toHaveLength(97)
      expect(pairsOf(second), 'nothing of the first, and only notes of the second').toEqual([
        pair(100),
        [undefined, idOf('b', 2)],
        [undefined, idOf('a', 2)],
      ])
    })

    it('never parts a meeting without a recording over two pages', async () => {
      const days = Array.from({ length: 101 }, (_, index) => start + index * 24 * HOUR_MS)
      const daily: FakeArtifact[] = days.map((day, index) =>
        scribe(idOf('b', index), at(day), 'typed', 'Daily')
      )
      const summary = scribe(idOf('a', 99), at(days[99] + HOUR_MS), SUMMARY_TEXT, 'Daily')
      glean.artifacts = [...daily, { ...summary, untouched: true }]
      const first = await openSession().discover('meeting', {})
      const second = await openSession().discover('meeting', { cursor: first.nextCursor })

      expect(pairsOf(first)).toHaveLength(100)
      expect(pairsOf(first)).toContainEqual(pair(99))
      expect(pairsOf(second)).toEqual([[undefined, idOf('b', 100)]])
      expect([first.hasMore, second.hasMore]).toEqual([true, false])
    })
  })
})

describe('documents', () => {
  it('lists the person’s own first, then everyone else’s, without overlap or other kinds', async () => {
    glean.pageSize = 2
    glean.artifacts = [
      paper('1'),
      paper('2'),
      paper('3'),
      paper('4', 'Kim Dahl'),
      { ...paper('5'), mine: false },
      summaryPart(),
      { ...paper('6'), type: 'skill' },
    ]
    const refs = (await listAll(openSession(), 'artifact')).flatMap((page) => page.refs)

    expect(refs.map((ref) => ref.ownedByCaller)).toEqual([true, true, true, false, false])
    expect(
      refs
        .slice(0, 3)
        .map((ref) => ref.externalId)
        .sort()
    ).toEqual([1, 2, 3].map((digit) => id(String(digit))))
    // The last one's owner only has the same name as the caller.
    expect(
      refs
        .slice(3)
        .map((ref) => ref.externalId)
        .sort()
    ).toEqual([4, 5].map((digit) => id(String(digit))))
    expect(refs.find((ref) => ref.externalId === id('4'))?.previewNotes).toEqual([
      'Owned by Kim Dahl',
    ])
  })

  it('leaves a meeting’s parts out of the documents however Glean writes their type', async () => {
    glean.artifacts = [
      { ...notesPart(), type: 'SCRIBE' },
      { ...paper('1'), type: 'Paper' },
    ]
    const refs = (await listAll(openSession(), 'artifact')).flatMap((page) => page.refs)

    expect(refs.map((ref) => ref.externalId)).toEqual([id('1')])
  })

  it('tells own from shared in a session that resumes in the middle', async () => {
    glean.pageSize = 1
    glean.artifacts = [
      paper('1'),
      paper('2', 'Kim Dahl', '2026-03-04T10:00:00Z'),
      paper('3', 'Robin Vale', '2026-03-03T10:00:00Z'),
    ]
    const pages = await listAll(openSession(), 'artifact')
    const [shared, own] = await Promise.all(
      [pages[1].nextCursor, pages[2].nextCursor].map((cursor) =>
        openSession().discover('artifact', { cursor })
      )
    )

    expect(shared.refs.map((ref) => [ref.externalId, ref.ownedByCaller])).toEqual([
      [id('2'), false],
    ])
    expect(own.refs).toEqual([])
  })

  it.each(['artifact', 'meeting'] as const)(
    'still lists a %s that was edited while its listing was being read',
    async (kind) => {
      glean.pageSize = 2
      const digits = ['1', '2', '3', '4']
      const item = (digit: string, updated: string) =>
        kind === 'artifact'
          ? paper(digit, 'Robin Vale', updated)
          : { ...scribe(id(digit), updated, 'note', `Meeting ${digit}`), updated }
      const items = digits.map((digit) => item(digit, `2026-03-0${9 - Number(digit)}T10:00:00Z`))
      glean.artifacts = items
      let searches = 0
      glean.overrides.set('search', (args) => {
        if (!args.dynamic_search_result_filters || args.app) searches++
        if (searches === 2)
          glean.artifacts = [...items.slice(0, 3), item('4', new Date().toISOString())]
        return undefined
      })

      const refs = (await listAll(openSession(), kind)).flatMap((page) => page.refs)
      expect([...new Set(refs.map((ref) => ref.externalId))].sort()).toEqual(
        digits.map((digit) => id(digit))
      )
      expect(refs.every((ref) => ref.ownedByCaller)).toBe(true)
    }
  )

  it('is not stopped by an item of another kind that lives elsewhere in Glean', async () => {
    glean.artifacts = [
      { ...paper('1'), type: 'skill', path: '/skills/one' },
      paper('2', 'Kim Dahl'),
    ]
    const refs = (await listAll(openSession(), 'artifact')).flatMap((page) => page.refs)

    expect(refs.map((ref) => ref.externalId)).toEqual([id('2')])
  })

  it('lists a document the person makes while the listing runs, and as theirs', async () => {
    glean.pageSize = 1
    glean.artifacts = [paper('1', 'Kim Dahl'), paper('2', 'Kim Dahl')]
    const session = openSession()
    const first = await session.discover('artifact', {})
    await session.discover('artifact', { cursor: first.nextCursor })
    glean.artifacts.push(paper('3', 'Robin Vale', new Date(Date.now() + 1000).toISOString()))
    const again = await session.discover('artifact', { cursor: first.nextCursor })

    expect(again.refs.map((ref) => [ref.externalId, ref.ownedByCaller])).toEqual([[id('3'), true]])
  })

  it('lists no meeting of a recording someone else made', async () => {
    glean.artifacts = [{ ...summaryPart(), unlisted: true }]
    glean.transcripts = [{ ...transcript([SUMMARY]), mine: false }]

    expect(await openSession().discover('meeting', {})).toMatchObject({
      refs: [],
      notImportable: 0,
    })
  })

  it('keeps the first page’s date filter on every page, and says the listing is filtered', async () => {
    glean.pageSize = 1
    glean.artifacts = [
      paper('1', 'Robin Vale', '2026-03-10T10:00:00Z'),
      paper('2', 'Robin Vale', '2026-03-09T10:00:00Z'),
      paper('3', 'Robin Vale', '2026-01-01T10:00:00Z'),
    ]
    const session = openSession()
    const first = await session.discover('artifact', { since: new Date('2026-03-09T23:00:00Z') })
    const second = await session.discover('artifact', {
      cursor: first.nextCursor,
      since: new Date('2026-03-11T00:00:00Z'),
    })

    expect(second.refs.map((ref) => ref.externalId)).toEqual([id('2')])
    const others = await session.discover('artifact', { cursor: second.nextCursor })
    expect([first, second, others].map(({ coverage }) => coverage)).toEqual(Array(3).fill('since'))
    expect(new Set(glean.callsTo('search').map((call) => call.args.after))).toEqual(
      new Set(['2026-03-07'])
    )
  })

  it('reads text with its comments in thread order', async () => {
    glean.artifacts = [
      {
        ...paper('1', 'Kim Dahl'),
        threads: [
          'revision: 00ff',
          'threads[1]:',
          '  - comments[2]:',
          '    - author:',
          '        name: Kim Dahl',
          '      content: "Too long, no?"',
          '      createdAt: "2026-03-02T09:00:00Z"',
          '    - author: Robin Vale',
          '      content: Shortened',
          '    id: t1',
        ].join('\n'),
      },
    ]
    const session = openSession()
    const refs = (await listAll(session, 'artifact')).flatMap((page) => page.refs)

    expect(await session.read(refs[0])).toMatchObject({
      status: 'ok',
      item: {
        body: '# Paper 1',
        artifactType: 'paper',
        owner: { email: 'kim@acme.example', name: 'Kim Dahl' },
        comments: [
          {
            author: 'Kim Dahl',
            text: 'Too long, no?',
            threadId: 't1',
            createdAt: new Date('2026-03-02T09:00:00Z'),
          },
          { author: 'Robin Vale', text: 'Shortened', threadId: 't1' },
        ],
      },
    })
  })

  it('still reads a document whose comments Glean withholds, but not one it is throttling', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs

    glean.overrides.set('read_artifact_comments', () =>
      toolText('revision: 00ff\nthreads[1]:\n  - id: t1')
    )
    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { body: '# Paper 1', comments: undefined },
    })

    glean.overrides.set('read_artifact_comments', () => toolFailure('Rate limit exceeded'))
    await expect(session.read(ref)).rejects.toMatchObject({ category: 'rate_limit' })
  })

  it('tries a failed comments tool again, and gives up on the comments only', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    const failing = toolFailure('Comments not found: error')

    const throttled = toolFailure('Too many requests')
    const failures = [throttled, failing]
    glean.overrides.set('read_artifact_comments', () => failures.shift())
    expect(await session.read(ref)).toMatchObject({ status: 'ok', item: { comments: [] } })

    glean.overrides.set('read_artifact_comments', () => failing)
    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { body: '# Paper 1', comments: undefined },
    })
  })

  it('waits for a failed history tool rather than losing the document’s dates', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    glean.overrides.set('list_artifact_versions', () => toolFailure('Internal error'))

    await expect(session.read(ref)).rejects.toMatchObject({ category: 'provider_unavailable' })

    // Not the document: the tool is what was not found.
    glean.overrides.set('list_artifact_versions', () =>
      toolFailure('Tool list_artifact_versions not found')
    )
    await expect(session.read(ref)).rejects.toMatchObject({ category: 'provider_unavailable' })
  })

  it('returns a file as its bytes', async () => {
    const bytes = Buffer.from([0, 255, 17, 10, 13])
    glean.artifacts = [
      {
        ...paper('1'),
        type: 'spreadsheet',
        text: undefined,
        files: [{ id: 'f1', name: 'Costs.xlsx', mimeType: 'application/x-sheet', bytes }],
      },
    ]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    const result = await session.read(ref)

    expect(result).toMatchObject({
      status: 'ok',
      item: {
        artifactType: 'spreadsheet',
        file: { fileName: 'Costs.xlsx', mimeType: 'application/x-sheet' },
      },
    })
    const item = result.status === 'ok' && result.item.kind === 'artifact' ? result.item : undefined
    expect(Buffer.from(item?.file?.bytes ?? []).equals(bytes)).toBe(true)
  })

  it('reads one large file at a time, and small ones meanwhile', async () => {
    const file = (digit: string, size: number) => ({
      ...paper(digit),
      type: 'image',
      text: undefined,
      files: [{ id: digit, name: 'a.png', mimeType: 'image/png', bytes: Buffer.from(digit), size }],
    })
    glean.artifacts = [file('1', 20_000_000), file('2', 20_000_000), file('3', 10)]
    const [session, other] = [openSession(), openSession()]
    const { refs } = await session.discover('artifact', {})
    const refTo = (digit: string) => {
      const ref = refs.find(({ externalId }) => externalId === id(digit))
      if (!ref) throw new Error(`Artifact ${digit} was not listed`)
      return ref
    }
    const given = createDeferred<void>()
    const asked: string[] = []
    glean.beforeFile = (uri) => {
      asked.push(uri.slice(-1))
      return uri.endsWith('/1') ? given.promise : Promise.resolve()
    }

    const first = session.read(refTo('1'))
    await expect.poll(() => asked).toEqual(['1'])
    const second = other.read(refTo('2'))
    await expect
      .poll(() => glean.callsTo('get_artifact_version').map(({ args }) => args.artifact_id))
      .toContain(id('2'))
    expect(await other.read(refTo('3'))).toMatchObject({ status: 'ok' })
    expect(asked).toEqual(['1', '3'])

    given.resolve()
    expect(await Promise.all([first, second])).toMatchObject([{ status: 'ok' }, { status: 'ok' }])
    expect(asked).toEqual(['1', '3', '2'])
  })

  it('refuses a file that came without its bytes', async () => {
    glean.artifacts = [
      {
        ...paper('1'),
        type: 'image',
        text: undefined,
        files: [{ id: 'f1', name: 'a.png', mimeType: 'image/png', bytes: Buffer.alloc(0) }],
      },
    ]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'unreadable',
      detail: 'resources/read: contents',
    })
  })

  it('never passes off a file’s extracted words as the document', async () => {
    const file = { name: 'a', mimeType: 'x/y', bytes: Buffer.from('a') }
    const sheet = { ...paper('1'), type: 'spreadsheet', text: undefined }
    glean.artifacts = [{ ...sheet, files: [] }]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'unreadable',
      reason: 'toolset_disabled',
      detail: expect.stringContaining('spreadsheet'),
    })

    glean.artifacts = [
      {
        ...sheet,
        files: [
          { ...file, id: 'f1' },
          { ...file, id: 'f2' },
        ],
      },
    ]
    expect(await session.read(ref)).toMatchObject({
      status: 'unreadable',
      reason: 'unexpected_shape',
      detail: expect.stringContaining('2 files'),
    })

    glean.overrides.set('get_artifact_version', () => ({
      content: [
        { type: 'text', text: `\n\n---\nartifactId: ${id('1')}\ntype: SPREADSHEET` },
        { type: 'resource_link', uri: `glean://artifact/${id('1')}/file/f1`, name: 'a' },
      ],
    }))
    glean.artifacts = [{ ...sheet, files: [{ ...file, id: 'f1' }] }]
    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { file: { fileName: 'a' } },
    })
    glean.overrides.clear()

    glean.artifacts = [{ ...sheet, text: 'Extracted words', files: [{ ...file, id: 'f1' }] }]
    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { file: { fileName: 'a' } },
    })

    glean.artifacts = [{ ...sheet, type: 'paper', text: '', files: [] }]
    expect(await session.read(ref)).toMatchObject({ status: 'ok', item: { body: '' } })
    glean.artifacts = [{ ...sheet, type: 'html_code', text: '', files: [{ ...file, id: 'f1' }] }]
    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { file: { fileName: 'a' } },
    })

    for (const pageType of ['spreadsheet', 'paper']) {
      glean.artifacts = [{ ...sheet, pageType, text: 'Extracted words', files: [] }]
      expect(await session.read(ref)).toMatchObject({
        status: 'unreadable',
        reason: 'toolset_disabled',
        detail: expect.stringContaining('spreadsheet'),
      })
    }

    glean.artifacts = [{ ...sheet, files: [{ ...file, id: 'f1', size: 60 * 1024 * 1024 }] }]
    expect(await session.read(ref)).toMatchObject({ status: 'unreadable', reason: 'too_large' })
  })

  it('keeps Glean’s reason for leaving a file out', async () => {
    glean.artifacts = [{ ...paper('1'), type: 'spreadsheet', text: undefined, files: [] }]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    glean.overrides.set('get_artifact_version', () => ({
      content: [
        {
          type: 'text',
          text: `artifactId: ${id('1')}\nfilesNote: MCP resources are disabled\ntype: SPREADSHEET`,
        },
      ],
    }))

    expect(await session.read(ref)).toMatchObject({
      status: 'unreadable',
      reason: 'toolset_disabled',
      detail: expect.stringMatching(/spreadsheet: MCP resources are disabled$/),
    })
  })

  it('waits for the full text rather than take the reader’s, when its tool fails', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    glean.overrides.set('get_artifact_version', () => toolFailure('Internal error'))

    await expect(session.read(ref)).rejects.toMatchObject({ category: 'provider_unavailable' })
  })

  it('reads text from a server without the artifact tools', async () => {
    glean.artifacts = [paper('1')]
    glean.tools = ['search', 'read_document', 'memory_schema']
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'ok',
      item: { body: '# Paper 1', comments: undefined, createdAt: undefined },
    })
  })

  it('reports a deleted document gone, but not one whose page fails to load', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    glean.artifacts = []
    expect(await session.read(ref)).toEqual({ status: 'gone' })

    glean.tools = ['search', 'read_document', 'memory_schema']
    await expect(openSession().read(ref)).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('reports a document unreadable when Glean refuses it, and not when its page fails to load', async () => {
    glean.artifacts = [paper('1')]
    glean.tools = ['search', 'read_document', 'memory_schema']
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs
    const answer = (problem: string) =>
      glean.overrides.set('read_document', ({ urls }) =>
        toolText(
          `documents[1]{problemType,url}:\n  ${problem},${JSON.stringify((urls as string[])[0])}`
        )
      )

    answer('PERMISSION_DENIED')
    expect(await session.read(ref)).toMatchObject({ status: 'unreadable', reason: 'missing_scope' })

    answer('UNKNOWN_ERROR_LINK')
    await expect(session.read(ref)).rejects.toMatchObject({ category: 'provider_unavailable' })
  })

  it('does not report a document gone for a missing page when its history cannot be asked', async () => {
    glean.artifacts = [{ ...paper('1'), pageless: true }]
    glean.tools = glean.tools.filter((tool) => tool !== 'list_artifact_versions')
    const session = openSession()
    const [ref] = (await session.discover('artifact', {})).refs

    expect(await session.read(ref)).toMatchObject({
      status: 'unreadable',
      reason: 'toolset_disabled',
    })
  })
})

describe('a listing that is not whole', () => {
  const search = (answer: string) => glean.overrides.set('search', () => toolText(answer))

  it('is refused when a source failed', async () => {
    search(
      '## Search Notices\n\nNo results found.\n\n---\nfederatedSearchErrors[1]{datasource,statusCode}:\n  artifacts,500'
    )

    await expect(openSession().discover('artifact', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('is refused when the source of the transcripts failed, and not for any other', async () => {
    const failing = (source: string) =>
      glean.overrides.set('search', (args) =>
        args.dynamic_search_result_filters === 'app:meetingnotes'
          ? {
              content: [
                {
                  type: 'text',
                  text: `No results found.\n\n---\nfederatedSearchErrors[1]{datasource,statusCode}:\n  ${source},500`,
                },
              ],
            }
          : undefined
      )
    glean.artifacts = [notesPart()]

    failing('gdrive')
    expect((await openSession().discover('meeting', {})).refs).toHaveLength(1)
    failing('scribe')
    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('is refused when a transcript is missing from the answer that should have it', async () => {
    glean.artifacts = [summaryPart(), notesPart()]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.overrides.set('read_document', () => toolText('documents[0]:'))

    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      detail: 'read_document: url',
    })
  })

  it('is refused when the page Glean promised comes back empty', async () => {
    glean.pageSize = 1
    glean.artifacts = [paper('1'), paper('2')]
    const session = openSession()
    const first = await session.discover('artifact', {})
    glean.artifacts = []

    await expect(session.discover('artifact', { cursor: first.nextCursor })).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('is refused when Glean keeps handing back the same cursor', async () => {
    glean.artifacts = [paper('1'), paper('2')]
    glean.pageSize = 1
    const session = openSession()
    const first = await session.discover('artifact', {})
    glean.overrides.set('search', () => ({
      content: [
        {
          type: 'text',
          text: `# Search Results (1 found, more available)\n\n_More results available. Call again with cursor="c1" to fetch the next page._\n\n---\n\n## 1. Paper\n**Source:** artifacts • **Updated:** 2026-03-02T10:00:00Z\n**Link:** ${glean.link(id('1'))}`,
        },
      ],
    }))

    await expect(session.discover('artifact', { cursor: first.nextCursor })).rejects.toMatchObject({
      reason: 'unexpected_shape',
      detail: 'search: cursor',
    })
  })
})

describe('failures on the way to Glean', () => {
  it('waits as long as a 429 says, and holds back the person’s other sessions too', async () => {
    glean.artifacts = [paper('1')]
    const userId = generateId()
    const [session, other] = [openSession(undefined, userId), openSession(undefined, userId)]
    await Promise.all([session.probe(), other.probe()])
    glean.requests = []
    glean.scripted = [once({ status: 429, headers: { 'retry-after': '2' } })]

    const listing = session.discover('artifact', {})
    const pauseKey = `glean:person:${new URL(glean.origin).host}:${userId}:pause`
    await expect.poll(() => createStorageAdapter().getCooldownUntil(pauseKey)).not.toBeNull()
    const refusedAt = glean.requests[0].at
    const [{ refs }] = await Promise.all([listing, other.discover('artifact', {})])

    expect(refs).toHaveLength(1)
    const later = glean.requests.slice(1)
    expect(later.length).toBeGreaterThanOrEqual(2)
    expect(Math.min(...later.map(({ at }) => at)) - refusedAt).toBeGreaterThan(1_900)
  })

  it('gives up on a 429 that asks for longer than a request may take, and says for how long', async () => {
    const session = openSession()
    await session.probe()
    glean.scripted = [once({ status: 429, headers: { 'retry-after': '600' } })]

    const error = await session.discover('artifact', {}).catch((thrown: unknown) => thrown)
    expect(error).toMatchObject({ category: 'rate_limit', status: 429 })
    expect(getRetryAfterMs(error)).toBe(600_000)
  })

  it('tries again after a 500 and after a reply that breaks off', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    await session.probe()
    glean.scripted = [
      once({ status: 500 }),
      once('drop'),
      once({ status: 200, headers: { 'content-type': 'text/event-stream' } }),
    ]

    expect((await session.discover('artifact', {})).refs).toHaveLength(1)
  })

  it('reads a reply whose event is split over several lines', async () => {
    glean.artifacts = [paper('1')]
    glean.splitReplies = true

    expect((await openSession().discover('artifact', {})).refs).toHaveLength(1)
  })

  it('refreshes once when the token is refused', async () => {
    glean.token = 'token-2'
    // A spent allowance on the same answer does not make it throttling.
    glean.scripted = [() => ({ status: 401, headers: { 'retry-after': '60' } })]
    let refreshed = 0
    const tokens = tokensFrom()
    const session = openSession({
      getToken: async () => (refreshed ? tokens.refreshToken('') : tokens.getToken()),
      refreshToken: async (rejected) => {
        refreshed++
        expect(rejected).toBe('token-1')
        return tokens.refreshToken(rejected)
      },
    })

    await session.probe()
    expect(refreshed).toBe(1)
  })

  it('reports a refused new token as a sign-in problem, without trying on', async () => {
    glean.token = 'another'

    await expect(openSession().probe()).rejects.toMatchObject({
      category: 'authorization',
      status: 401,
    })
    expect(glean.requests.map(({ token }) => token)).toEqual(['token-1', 'token-2'])
  })

  it('passes on what the token source throws, unchanged', async () => {
    class SignInLost extends Error {}
    const outage = Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
    const failing = (error: Error) => async () => {
      throw error
    }

    const lost = new SignInLost()
    await expect(openSession(tokensFrom({ getToken: failing(lost) })).probe()).rejects.toBe(lost)

    glean.token = 'another'
    const garbled = new SyntaxError('Unexpected token <')
    for (const error of [lost, outage, garbled]) {
      const session = openSession(tokensFrom({ refreshToken: failing(error) }))
      await expect(session.probe()).rejects.toBe(error)
    }
  })

  it('names a tool whose reply is not a tool’s reply', async () => {
    glean.overrides.set('search', () => ({ content: 'nothing like it' }))

    await expect(openSession().discover('artifact', {})).rejects.toMatchObject({
      reason: 'unexpected_shape',
      detail: expect.stringContaining('search'),
    })
  })

  it('calls a 403 a missing scope', async () => {
    const session = openSession()
    await session.probe()
    glean.scripted = [once({ status: 403 })]

    await expect(session.discover('artifact', {})).rejects.toMatchObject({
      reason: 'missing_scope',
    })
  })

  it('sends the token to no other origin', async () => {
    const tokens = tokensFrom()
    const session = openSession({
      ...tokens,
      getToken: async () => ({
        ...(await tokens.getToken()),
        backendOrigin: 'https://acme-be.glean.com',
      }),
    })

    await expect(session.probe()).rejects.toMatchObject({ category: 'source_unavailable' })
    expect(glean.requests).toEqual([])
  })

  it('opens another MCP session when Glean ends the first', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    await session.probe()
    glean.endSessions()

    expect((await session.discover('artifact', {})).refs).toHaveLength(1)
  })

  it('reads a plain JSON reply as well as a stream', async () => {
    glean.eventStream = false
    glean.artifacts = [paper('1')]

    expect((await openSession().discover('artifact', {})).refs).toHaveLength(1)
  })
})

describe('pacing', () => {
  const person = () => [generateId()]
  const crowd = () => Array.from({ length: 40 }, () => generateId())

  /**
   * How long it takes to admit one request more than a second allows. A slow machine can only make
   * it longer. It starts between two refills of a full bucket, when the next one comes early and
   * more requests fit in a second than from a new bucket.
   */
  async function timeToAdmit(count: number, search: boolean, userIds: string[], refillMs: number) {
    const tenant = generateId()
    const admit = (index: number) =>
      waitForGleanCapacity(
        { tenant, userId: userIds[index % userIds.length] },
        { search, signal: new AbortController().signal, deadlineAt: Date.now() + 20_000 }
      )
    await admit(0)
    await sleep(refillMs * 1.4)
    const startedAt = Date.now()
    await Promise.all(Array.from({ length: count }, (_, index) => admit(index)))
    return Date.now() - startedAt
  }

  it.each([
    ['25 requests a second to one person', 26, false, person, 50],
    ['4 searches a second to one person', 5, true, person, 334],
    ['100 requests a second to a tenant', 101, false, crowd, 100],
  ])('allows no more than %s', async (_name, count, search, people, refillMs) => {
    expect(await timeToAdmit(count, search, people(), refillMs)).toBeGreaterThanOrEqual(1_000)
  })

  it('paces the searches a session sends', async () => {
    const userId = generateId()
    const sessions = [openSession(undefined, userId), openSession(undefined, userId)]
    const startedAt = Date.now()
    await Promise.all(
      sessions.flatMap((session) => [1, 2, 3].map(() => session.discover('artifact', {})))
    )

    expect(glean.callsTo('search')).toHaveLength(6)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_000)
  })

  it('stops what it is waiting for when its signal ends', async () => {
    const controller = new AbortController()
    const session = createGleanSession({
      scope: 'person',
      tokens: tokensFrom(),
      userId: generateId(),
      signal: controller.signal,
    })
    open.push(session)
    await session.probe()
    glean.scripted = [once({ status: 429, headers: { 'retry-after': '60' } })]

    const sentBefore = glean.requests.length
    const listing = session.discover('artifact', {})
    await expect.poll(() => glean.requests.length).toBeGreaterThan(sentBefore)
    controller.abort(new Error('Run paused'))
    await expect(listing).rejects.toThrow('Run paused')
  })

  it('fails as throttled when the wait is longer than the request may take', async () => {
    const requester = { tenant: generateId(), userId: generateId() }
    const signal = new AbortController().signal
    const search = (budgetMs: number) =>
      waitForGleanCapacity(requester, { search: true, signal, deadlineAt: Date.now() + budgetMs })

    await search(20_000)
    await expect(search(100)).rejects.toMatchObject({ category: 'rate_limit' })
  })
})
