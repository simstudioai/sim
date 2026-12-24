/** Meetings that change after they are listed: a summary regenerated over the notes, and parts whose transcript is gone. */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  asMeeting,
  glean,
  id,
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

useFakeGlean()

describe('meetings', () => {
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

    it('keeps the typed notes when Glean has long had no transcript for the recording', async () => {
      glean.artifacts = [notes({ text: SUMMARY_TEXT })]
      const { refs } = await openSession().discover('meeting', {})
      glean.transcripts[0].problem = 'NO_INDEXED_CONTENT'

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

    it('keeps other meetings when one summary cannot be classified', async () => {
      // Only the earlier notes could belong to the failed summary.
      const other = scribe(id('3'), '2026-03-02T11:00:00Z', 'typed')
      glean.artifacts = [notesPart(), generated(), other]
      glean.overrides.set('list_artifact_versions', ({ artifact_id }) =>
        artifact_id === SUMMARY ? toolFailure('Internal error') : undefined
      )
      const page = await openSession().discover('meeting', {})
      expect(page).toMatchObject({
        coverage: 'since',
        unopened: 1,
        refs: [{ externalId: other.id }],
      })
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
})
