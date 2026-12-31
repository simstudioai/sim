/** Documents end to end: own and shared listings, text with comments, files, and documents that are gone. */
import { createDeferred } from '@sim/testing/helpers/deferred'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import {
  glean,
  id,
  listAll,
  notesPart,
  openSession,
  paper,
  scribe,
  SUMMARY,
  summaryPart,
  transcript,
  useFakeGlean,
} from '@/lib/glean/__integration__/connector.test-helpers'
import { toolFailure, toolText } from '@/lib/glean/__integration__/fake-glean.test-helpers'

useFakeGlean()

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

  describe('of several files', () => {
    const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    const fileOf = (fileId: string, name: string, mimeType: string, size?: number) => ({
      id: fileId,
      name,
      mimeType,
      bytes: Buffer.from(`bytes of ${fileId}`),
      size,
    })
    const [deck, print, one, two] = [
      fileOf('deck', 'export.pptx', PPTX),
      fileOf('print', 'print.pdf', 'application/pdf'),
      fileOf('one', 'slide.png', 'image/png'),
      fileOf('two', 'slide.png', 'image/png'),
    ]

    async function readFiles(title: string, files: ReturnType<typeof fileOf>[]) {
      glean.artifacts = [{ ...paper('1'), title, type: 'slide', text: undefined, files }]
      const session = openSession()
      const [ref] = (await session.discover('artifact', {})).refs
      return session.read(ref)
    }
    async function filesOf(...args: Parameters<typeof readFiles>) {
      const result = await readFiles(...args)
      if (result.status !== 'ok' || result.item.kind !== 'artifact') {
        throw new Error(`The artifact was ${result.status}`)
      }
      return result.item
    }
    async function entriesOf(bytes: Uint8Array | undefined) {
      const { files } = await JSZip.loadAsync(bytes ?? new Uint8Array())
      const entries = Object.values(files).map(async (entry) => [
        entry.name,
        await entry.async('string'),
      ])
      return Object.fromEntries(await Promise.all(entries))
    }

    it.each([
      ['the one its title names', 'Kickoff.pptx', [one, print, two, deck]],
      ['the only document, where its title names none', 'Kickoff v1.2', [one, deck, two]],
    ])('has %s as the document, and the rest in an archive', async (_, title, files) => {
      const { file, otherFiles } = await filesOf(title, files)
      expect(file).toMatchObject({ fileName: 'export.pptx', mimeType: PPTX })
      expect(Buffer.from(file?.bytes ?? []).toString()).toBe('bytes of deck')
      expect(await entriesOf(otherFiles?.bytes)).toEqual({
        ...(files.includes(print) && { 'print.pdf': 'bytes of print' }),
        'slide.png': 'bytes of one',
        'slide (1).png': 'bytes of two',
      })
    })

    it.each([
      ['no file is a document', 'Pictures', [one, two]],
      ['two could be it', 'Kickoff', [deck, print]],
      ['one has no known kind', 'Pictures', [fileOf('odd', 'a', 'x/y'), one]],
    ])('has all of them in one archive where %s', async (_, title, files) => {
      const { file, otherFiles } = await filesOf(title, files)
      expect(file?.mimeType).toBe('application/zip')
      expect(otherFiles).toBeUndefined()
      expect(Object.values(await entriesOf(file?.bytes)).sort()).toEqual(
        files.map(({ bytes }) => bytes.toString()).sort()
      )
    })

    it('gives the same archive each time, so that it does not count as changed', async () => {
      const first = await filesOf('Pictures', [one, two, deck, print])
      const again = await filesOf('Pictures', [print, deck, two, one])
      expect(Buffer.from(again.file?.bytes ?? [])).toEqual(Buffer.from(first.file?.bytes ?? []))
      const { files } = await JSZip.loadAsync(first.file?.bytes ?? new Uint8Array())
      const dates = Object.values(files).map(({ date }) => date.toISOString())
      expect(new Set(dates), 'no time of the import').toEqual(new Set(['1980-01-01T00:00:00.000Z']))
    })

    it('comes over though some of them are empty, and not when all are', async () => {
      const empty = { ...fileOf('empty', 'notes.txt', 'text/plain'), bytes: Buffer.alloc(0) }
      const { file, otherFiles } = await filesOf('Kickoff.pptx', [empty, deck])
      expect(Buffer.from(file?.bytes ?? []).toString()).toBe('bytes of deck')
      expect(await entriesOf(otherFiles?.bytes)).toEqual({ 'notes.txt': '' })
      expect(await readFiles('Kickoff.pptx', [empty, { ...empty, id: 'other' }])).toMatchObject({
        status: 'unreadable',
        detail: 'resources/read: contents',
      })
    })

    it('gives a file without an ending the one its type has', async () => {
      const { file } = await filesOf('Kickoff', [fileOf('deck', 'export', PPTX), one])
      expect(file?.fileName).toBe('export.pptx')
    })

    it('is refused when it has more files than one document would', async () => {
      const files = Array.from({ length: 101 }, (_, index) =>
        fileOf(`f${index}`, `${index}.png`, 'image/png')
      )
      expect(await readFiles('Pictures', files)).toMatchObject({
        status: 'unreadable',
        reason: 'unexpected_shape',
        detail: expect.stringContaining('101 files'),
      })
    })

    it('is refused before any is read when they are too large together', async () => {
      const large = 30 * 1024 * 1024
      const asked: string[] = []
      glean.beforeFile = async (uri) => void asked.push(uri)
      expect(
        await readFiles('Kickoff.pptx', [
          fileOf('a', 'a.pptx', PPTX, large),
          fileOf('b', 'b.png', 'image/png', large),
        ])
      ).toMatchObject({ status: 'unreadable', reason: 'too_large' })
      expect(asked).toEqual([])
    })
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
