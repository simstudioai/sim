/** Meetings end to end: a summary and its notes joined through their transcript, and a long history listed page by page. */
import { Logger } from '@sim/logger'
import { describe, expect, it, vi } from 'vitest'
import {
  asMeeting,
  glean,
  id,
  listAll,
  NOTES,
  notesPart,
  openSession,
  placeholder,
  scribe,
  SUMMARY,
  SUMMARY_TEXT,
  summaryPart,
  transcript,
  useFakeGlean,
} from '@/lib/glean/__integration__/connector.test-helpers'
import {
  type FakeArtifact,
  toolFailure,
  toolText,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import type { GleanDiscoverResult } from '@/lib/glean/types'
import { ago, HOUR_MS } from '@/lib/meetings/fixtures.test-helpers'

useFakeGlean()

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
      ['g', '21', 'NO_INDEXED_CONTENT', 2],
    ] as const) {
      glean.transcripts = [...glean.transcripts, recording(digit, hour, [])]
      problems[id(digit)] = problem
      expect([problem, await unopened()]).toEqual([problem, expected])
    }

    // Glean may still be indexing one that ended this morning.
    const endedAt = ago(HOUR_MS).toISOString()
    glean.transcripts = [
      ...glean.transcripts,
      { ...recording('h', '23', []), created: endedAt, updated: endedAt },
    ]
    problems[id('h')] = 'NO_INDEXED_CONTENT'
    expect(await unopened()).toBe(3)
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

  it('joins the summary and notes of a recording Glean never indexed, as of one that is gone', async () => {
    glean.artifacts = [{ ...summaryPart(), untouched: true }, notesPart()]
    glean.transcripts = [{ ...transcript([SUMMARY, NOTES]), problem: 'NO_INDEXED_CONTENT' }]
    const page = await openSession().discover('meeting', {})

    expect(page).toMatchObject({ coverage: 'since', unopened: 0 })
    expect(page.refs.map((ref) => asMeeting(ref).parts)).toEqual([
      {
        summary: expect.objectContaining({ externalId: SUMMARY }),
        notes: expect.objectContaining({ externalId: NOTES }),
      },
    ])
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

  it('reports a failed attached part as unopened instead of empty', async () => {
    glean.transcripts = [transcript([NOTES])]
    glean.overrides.set('list_artifact_versions', () => toolFailure('Internal error'))

    const warnings = vi.spyOn(Logger.prototype, 'warn')
    try {
      expect(await openSession().discover('meeting', {})).toMatchObject({
        refs: [],
        coverage: 'since',
        unopened: 1,
        notImportable: 0,
      })
      expect(warnings).toHaveBeenCalledWith(
        'Glean meeting lookup failed',
        expect.objectContaining({
          operation: 'findUnlisted',
          tool: 'list_artifact_versions',
          category: 'provider_unavailable',
          affected: 1,
        })
      )
    } finally {
      warnings.mockRestore()
    }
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

    it('keeps other meetings across pages and rediscovers a failed pair together', async () => {
      fill(101)
      glean.artifacts[1].unlisted = true
      glean.overrides.set('list_artifact_versions', ({ artifact_id }) =>
        artifact_id === idOf('b', 0) ? toolFailure('Internal error') : undefined
      )
      const first = await openSession().discover('meeting', {})
      expect(first).toMatchObject({
        coverage: 'since',
        unopened: 1,
        notImportable: 0,
        hasMore: true,
      })
      const second = await openSession().discover('meeting', { cursor: first.nextCursor })
      expect(pairsOf(first, second)).toEqual(Array.from({ length: 100 }, (_, i) => pair(i + 1)))
      glean.overrides.clear()
      expect(pairsOf(await openSession().discover('meeting', {}))).toContainEqual(pair(0))
    })

    it('does not ask for a hidden attachment of a recording without indexed content', async () => {
      fill(2)
      glean.transcripts[0].problem = 'NO_INDEXED_CONTENT'
      glean.artifacts[1].unlisted = true
      const page = await openSession().discover('meeting', {})
      expect(page).toMatchObject({ coverage: 'since', unopened: 0 })
      expect(pairsOf(page)).toContainEqual(pair(1))
      expect(
        glean.callsTo('list_artifact_versions').map(({ args }) => args.artifact_id)
      ).not.toContain(idOf('b', 0))
    })

    it('keeps a returned transcript when another URL is missing from the reply', async () => {
      fill(2)
      glean.overrides.set('read_document', ({ urls }) =>
        toolText(
          `documents[1]:\n  - attachments[2]{fileId}:\n    ARTIFACTS_scribe_${idOf('a', 1)}\n    ARTIFACTS_scribe_${idOf('b', 1)}\n    url: ${JSON.stringify((urls as string[])[1])}`
        )
      )
      const page = await openSession().discover('meeting', {})
      expect(page).toMatchObject({ coverage: 'since', unopened: 1 })
      expect(pairsOf(page)).toEqual([pair(1)])
    })

    it.each([
      ['fails', toolFailure('Internal error')],
      ['returns no documents', toolText('documents[0]:')],
    ] as const)('keeps the next batch when a transcript tool call %s', async (_, reply) => {
      fill(11)
      glean.overrides.set('read_document', ({ urls }) =>
        (urls as string[]).length === 10 ? reply : undefined
      )
      const page = await openSession().discover('meeting', {})
      expect(page).toMatchObject({ coverage: 'since', unopened: 10 })
      expect(pairsOf(page)).toEqual([pair(10)])
    })

    it('still propagates throttling while finding an attachment', async () => {
      fill(1)
      glean.artifacts[1].unlisted = true
      glean.overrides.set('list_artifact_versions', () => toolFailure('Rate limited'))
      await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
        category: 'rate_limit',
      })
    })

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

    it('counts transcript problems by code, new ones too, and never logs text or links', async () => {
      fill(4)
      glean.transcripts[0].problem = 'UNKNOWN_ERROR_LINK'
      glean.transcripts[1].problem = 'UNKNOWN_ERROR_LINK'
      glean.transcripts[2].problem = 'private meeting details'
      glean.transcripts[3].problem = 'NEW_GLEAN_PROBLEM'
      const warnings = vi.spyOn(Logger.prototype, 'warn')
      try {
        await openSession().discover('meeting', {})
        expect(warnings.mock.calls).toContainEqual([
          'Glean could not open meeting transcripts',
          {
            recordings: 4,
            problemCounts: { UNKNOWN_ERROR_LINK: 2, NEW_GLEAN_PROBLEM: 1, not_a_code: 1 },
          },
        ])
        expect(JSON.stringify(warnings.mock.calls)).not.toMatch(/private meeting details|https?:/)
      } finally {
        warnings.mockRestore()
      }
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
