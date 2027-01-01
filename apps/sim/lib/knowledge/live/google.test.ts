import { describe, expect, it } from 'vitest'
import { previewDrive, readDrive, searchDrive } from '@/lib/knowledge/live/google'
import type { NativeClient } from '@/lib/knowledge/live/types'

const DOC = {
  id: 'doc',
  name: 'Launch plan',
  mimeType: 'application/vnd.google-apps.document',
  webViewLink: 'https://docs.google.com/document/d/doc/edit',
}
/** What Drive's own `cannotExportFile` refusal of the same export becomes (`http.test.ts`). */
const OWNER_DISABLED_DOWNLOADS = {
  status: 'unavailable',
  message: 'The file owner has disabled downloading for viewers. Open the source.',
  diagnosticCode: 'provider_policy',
}

/** A Drive API whose files are `file`, recording each content request it serves. */
function driveApi(file: Record<string, unknown>) {
  const contentRequests: string[] = []
  const api: NativeClient = {
    async json(path) {
      if (path.endsWith('/comments')) return { comments: [] }
      if (path === '/drive/v3/files') return { files: [file] }
      return file
    },
    async text(path) {
      contentRequests.push(path)
      return 'Exported text'
    },
    async bytes(path) {
      contentRequests.push(path)
      return Buffer.from('')
    },
  }
  return { api, contentRequests }
}

async function previewOf(file: Record<string, unknown>) {
  const { api, contentRequests } = driveApi(file)
  const [document] = (await searchDrive(api, { query: 'launch', limit: 5, scopes: [] })).documents
  return { preview: await previewDrive(api, document), contentRequests }
}

describe('Drive files whose download Drive blocks for this account', () => {
  it.each([
    ['a Doc export', DOC],
    ['a text file download', { ...DOC, name: 'notes.txt', mimeType: 'text/plain' }],
    ['a PDF download', { ...DOC, name: 'plan.pdf', mimeType: 'application/pdf' }],
  ])('refuses %s the way Drive would, without requesting it', async (_, file) => {
    const { api, contentRequests } = driveApi({ ...file, capabilities: { canDownload: false } })
    await expect(readDrive(api, 'doc')).rejects.toMatchObject(OWNER_DISABLED_DOWNLOADS)
    expect(contentRequests).toEqual([])
  })

  it('reads a file whose metadata omits the capability, as before', async () => {
    const { api, contentRequests } = driveApi(DOC)
    expect((await readDrive(api, 'doc')).content).toContain('Exported text')
    expect(contentRequests).toEqual(['/drive/v3/files/doc/export'])
  })

  it('leaves the search preview empty without exporting', async () => {
    const { preview, contentRequests } = await previewOf({
      ...DOC,
      capabilities: { canDownload: false },
    })
    expect(preview).toBeUndefined()
    expect(contentRequests).toEqual([])
  })

  it.each([
    ['omits the capability', DOC],
    ['allows the download', { ...DOC, capabilities: { canDownload: true } }],
  ])('previews a result whose metadata %s, as before', async (_, file) => {
    const { preview, contentRequests } = await previewOf(file)
    expect(preview).toBe('Exported text')
    expect(contentRequests).toEqual(['/drive/v3/files/doc/export'])
  })
})

describe('Drive date order', () => {
  /** A Drive API whose search returns files modified at `modified`, in that order. */
  const listing = (modified: string[]): NativeClient => ({
    json: async () => ({
      files: modified.map((modifiedTime, index) => ({ ...DOC, id: `doc-${index}`, modifiedTime })),
      nextPageToken: 'next',
    }),
    text: async () => '',
    bytes: async () => Buffer.from(''),
  })
  const newest = { query: '', limit: 5, scopes: [], filters: { sortBy: 'newest' as const } }
  const inOrder = ['2026-09-03T00:00:00.000Z', '2026-09-02T00:00:00.000Z']

  it('marks a listing Drive returned newest first as date-ordered', async () => {
    expect((await searchDrive(listing(inOrder), newest)).dateOrdered).toBe(true)
  })

  it('trusts the order of a native query that only names fullText inside a value', async () => {
    const page = await searchDrive(listing(inOrder), {
      ...newest,
      native: { provider: 'google_drive', query: "name contains 'fullText notes'" },
    })
    expect(page.dateOrdered).toBe(true)
  })

  it('does not trust the order of a text search, which Drive ranks by relevance', async () => {
    const page = await searchDrive(listing(inOrder), { ...newest, query: 'launch' })
    expect(page.dateOrdered).toBeUndefined()
  })

  it('does not mark a page whose dates are out of the order asked for', async () => {
    const page = await searchDrive(listing([...inOrder].reverse()), newest)
    expect(page.dateOrdered).toBeUndefined()
  })
})

describe('Drive spreadsheet reads', () => {
  /** A spreadsheet whose sheets are `sheets`, recording the value ranges each read asks for. */
  function spreadsheet(sheets: Record<string, unknown>[]) {
    const ranges: unknown[] = []
    const api: NativeClient = {
      async json(path, options) {
        if (path.endsWith('/comments')) return { comments: [] }
        if (path === '/v4/spreadsheets/doc')
          return { sheets: sheets.map((properties) => ({ properties })) }
        if (path === '/v4/spreadsheets/doc/values:batchGet') {
          ranges.push(options?.query?.ranges)
          return { valueRanges: [] }
        }
        return { ...DOC, mimeType: 'application/vnd.google-apps.spreadsheet' }
      },
      text: async () => '',
      bytes: async () => Buffer.from(''),
    }
    return { api, ranges }
  }

  it('reads only grid sheets, each within its own rows and columns', async () => {
    const { api, ranges } = spreadsheet([
      { title: 'Chart', sheetType: 'OBJECT' },
      { title: "Q3's plan", sheetType: 'GRID', gridProperties: { rowCount: 40, columnCount: 8 } },
      { title: 'Log', gridProperties: { rowCount: 5000, columnCount: 200 } },
    ])
    await readDrive(api, 'doc')
    expect(ranges).toEqual([["'Q3''s plan'!A1:H40", "'Log'!A1:AZ1000"]])
  })

  it('says a spreadsheet of only charts has no cell values, without asking for any', async () => {
    const { api, ranges } = spreadsheet([{ title: 'Chart', sheetType: 'OBJECT' }])
    expect((await readDrive(api, 'doc')).content).toContain('no sheets with cell values')
    expect(ranges).toEqual([])
  })
})
