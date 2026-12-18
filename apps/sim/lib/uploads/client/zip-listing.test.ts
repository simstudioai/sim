import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import {
  MAX_CENTRAL_DIRECTORY_BYTES,
  type ReadRange,
  readZipListing,
  ZipListingError,
} from '@/lib/uploads/client/zip-listing'

async function zipOf(
  files: Record<string, string | Uint8Array>,
  options?: { comment?: string }
): Promise<Uint8Array> {
  const zip = new JSZip()
  for (const [path, content] of Object.entries(files)) zip.file(path, content)
  return zip.generateAsync({ type: 'uint8array', comment: options?.comment })
}

/** Serves byte ranges of `bytes`, recording each range read. */
function rangeReader(bytes: Uint8Array) {
  const reads: [number, number][] = []
  const read: ReadRange = async (start, end) => {
    reads.push([start, end])
    return bytes.slice(start, end + 1)
  }
  return { read, reads }
}

describe('readZipListing', () => {
  it('lists each file with its size, leaving folders implied by the paths', async () => {
    const bytes = await zipOf({ 'docs/readme.md': '# hi', 'docs/naïve résumé.txt': 'abc' })

    const listing = await readZipListing(rangeReader(bytes).read, bytes.byteLength)

    expect(listing.files).toEqual([
      { path: 'docs/readme.md', size: 4 },
      { path: 'docs/naïve résumé.txt', size: 3 },
    ])
    expect(listing.truncated).toBe(false)
  })

  it('reads only the end of the archive and its table of contents, never the file data', async () => {
    const big = new Uint8Array(512 * 1024).map((_, index) => index % 251)
    const bytes = await zipOf({ 'data.bin': big, 'notes.txt': 'x' })
    const { read, reads } = rangeReader(bytes)

    const listing = await readZipListing(read, bytes.byteLength)

    expect(listing.files.map((file) => file.path)).toEqual(['data.bin', 'notes.txt'])
    const bytesRead = reads.reduce((total, [start, end]) => total + end - start + 1, 0)
    expect(bytesRead).toBeLessThan(70 * 1024)
  })

  it('finds the end record behind an archive comment', async () => {
    const bytes = await zipOf({ 'a.txt': 'a' }, { comment: 'built by a tool'.repeat(100) })

    const listing = await readZipListing(rangeReader(bytes).read, bytes.byteLength)

    expect(listing.files).toEqual([{ path: 'a.txt', size: 1 }])
  })

  it('skips an end-record signature inside the archive comment', async () => {
    const bytes = await zipOf({ 'a.txt': 'a' }, { comment: `PK\u0005\u0006${'z'.repeat(40)}` })

    const listing = await readZipListing(rangeReader(bytes).read, bytes.byteLength)

    expect(listing.files).toEqual([{ path: 'a.txt', size: 1 }])
  })

  it('refuses a file that is not a zip archive', async () => {
    const bytes = new TextEncoder().encode('PK but not really an archive')

    await expect(readZipListing(rangeReader(bytes).read, bytes.byteLength)).rejects.toThrow(
      ZipListingError
    )
  })

  it('refuses a ZIP64 archive rather than misreading its counts', async () => {
    const bytes = await zipOf({ 'a.txt': 'a' })
    const view = new DataView(bytes.buffer)
    view.setUint16(bytes.byteLength - 22 + 10, 0xffff, true)

    await expect(readZipListing(rangeReader(bytes).read, bytes.byteLength)).rejects.toThrow(
      ZipListingError
    )
  })

  it.each([
    [
      'a table of contents running past the end of the archive',
      (view: DataView, endRecord: number) => view.setUint32(endRecord + 12, view.byteLength, true),
    ],
    [
      'a damaged table of contents entry',
      (view: DataView, endRecord: number) =>
        view.setUint32(view.getUint32(endRecord + 16, true), 0, true),
    ],
    [
      'more entries declared than its table of contents holds',
      (view: DataView, endRecord: number) => view.setUint16(endRecord + 10, 2, true),
    ],
  ])('refuses an archive with %s', async (_name, damage) => {
    const bytes = await zipOf({ 'a.txt': 'a' })
    damage(new DataView(bytes.buffer), bytes.byteLength - 22)

    await expect(readZipListing(rangeReader(bytes).read, bytes.byteLength)).rejects.toThrow(
      ZipListingError
    )
  })

  it('lists part of a table of contents larger than it reads, and says so', async () => {
    const name = (index: number) => `${'nested-folder/'.repeat(20)}file-${index}.txt`
    const perEntry = 46 + name(0).length
    const count = Math.ceil(MAX_CENTRAL_DIRECTORY_BYTES / perEntry) + 50
    const zip = new JSZip()
    for (let index = 0; index < count; index++) zip.file(name(index), '')
    const bytes = await zip.generateAsync({ type: 'uint8array' })

    const listing = await readZipListing(rangeReader(bytes).read, bytes.byteLength)

    expect(listing.truncated).toBe(true)
    expect(listing.files.length).toBeLessThan(count)
    expect(listing.files[0].path).toBe(name(0))
  })
})
