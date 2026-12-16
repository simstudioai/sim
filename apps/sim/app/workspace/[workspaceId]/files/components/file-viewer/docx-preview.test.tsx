/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import JSZip from 'jszip'
// Loaded up front: the component imports it lazily, and a cold import outlasts `settle`.
import 'docx-preview'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

const { binary } = vi.hoisted(() => ({ binary: { data: undefined as ArrayBuffer | undefined } }))

vi.mock('@/hooks/queries/workspace-files', () => ({
  useWorkspaceFileBinary: () => ({
    data: binary.data,
    isPlaceholderData: false,
    error: null,
    dataUpdatedAt: 0,
  }),
}))

import { DocxPreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-preview'

const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006'
const SCRIPT_URL = 'javascript:void(0)'

const IMAGE = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><a:graphic><a:graphicData><pic:pic>
  <pic:blipFill><a:blip r:embed="image"/></pic:blipFill>
  <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`

/** An n-ary operator with no operand, which docx-preview cannot render. */
const UNRENDERABLE = '<w:p><m:oMath><m:nary/></m:oMath></w:p>'

/** A document with one image, then `text` linked to `linkTarget`. */
async function createDocx(
  text: string,
  { linkTarget = SCRIPT_URL, extraBody = '' } = {}
): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="${PACKAGE}/content-types"><Default Extension="png" ContentType="image/png"/></Types>`
  )
  zip.file(
    '_rels/.rels',
    `<Relationships xmlns="${PACKAGE}/relationships">
      <Relationship Id="doc" Type="${OFFICE}/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`
  )
  zip.file(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE}/relationships">
      <Relationship Id="link" Type="${OFFICE}/relationships/hyperlink" Target="${linkTarget}" TargetMode="External"/>
      <Relationship Id="image" Type="${OFFICE}/relationships/image" Target="media/image.png"/>
    </Relationships>`
  )
  zip.file('word/media/image.png', new Uint8Array([137, 80, 78, 71]))
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="${OFFICE}/relationships" xmlns:m="${OFFICE}/math"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
      ${IMAGE}
      <w:p><w:hyperlink r:id="link"><w:r><w:t>${text}</w:t></w:r></w:hyperlink></w:p>
      ${extraBody}
      <w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>
    </w:body></w:document>`
  )
  return zip.generateAsync({ type: 'arraybuffer' })
}

let container: HTMLDivElement
let root: Root
let liveBlobUrls: Set<string>
let createdBlobUrls: number

async function show(data: ArrayBuffer) {
  binary.data = data
  const file = { id: 'file-1', key: 'key-1', size: 1, updatedAt: new Date(0) }
  await act(async () => {
    root.render(<DocxPreview file={file as WorkspaceFileRecord} workspaceId='ws-1' />)
  })
  await settle()
}

/** Reading the archive and rendering it cross an unknown number of tasks. */
async function settle() {
  for (let task = 0; task < 40; task++) await act(flushMacrotask)
}

/** Holds every read of `data` past the size check, so its render finishes when the test says. */
function holdRender(data: ArrayBuffer) {
  const gate = createDeferred<void>()
  const loadAsync = JSZip.loadAsync.bind(JSZip)
  let reads = 0
  vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (content, options) => {
    if (content === data && ++reads > 1) await gate.promise
    return loadAsync(content, options)
  })
  return async () => {
    gate.resolve()
    await settle()
  }
}

const pageText = () => container.querySelector('section.docx')?.textContent?.trim()
const linkTargets = () =>
  Array.from(container.querySelectorAll('a'), (link) => link.getAttribute('href'))

beforeEach(() => {
  liveBlobUrls = new Set()
  createdBlobUrls = 0
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        const url = `blob:test/${++createdBlobUrls}`
        liveBlobUrls.add(url)
        return url
      }
      static revokeObjectURL(url: string) {
        liveBlobUrls.delete(url)
      }
    }
  )
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('IntersectionObserver', Observer)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('DocxPreview', () => {
  it('keeps the current document when an older render finishes last', async () => {
    const older = await createDocx('older')
    const newer = await createDocx('newer')
    const finishOlder = holdRender(older)

    await show(older)
    await show(newer)
    await finishOlder()

    expect(createdBlobUrls).toBe(2)
    expect(pageText()).toBe('newer')
    expect(linkTargets()).toEqual([null])
  })

  it('puts a document on the page only after checking its links', async () => {
    const seen: (string | null)[] = []
    const observer = new MutationObserver(() => seen.push(...linkTargets()))
    observer.observe(container, { childList: true, subtree: true })

    await show(await createDocx('first'))
    await show(await createDocx('second', { linkTarget: ' java&#9;script:void(0)' }))
    observer.disconnect()

    expect(pageText()).toBe('second')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter((href) => href !== null)).toEqual([])
  })

  it('keeps the shown document on the page until the next one is ready', async () => {
    const next = await createDocx('next')
    const finishNext = holdRender(next)

    await show(await createDocx('shown'))
    await show(next)
    expect(pageText()).toBe('shown')

    await finishNext()
    expect(pageText()).toBe('next')
  })

  it('holds blob URLs only for the document on the page', async () => {
    const abandoned = await createDocx('abandoned')
    const finishAbandoned = holdRender(abandoned)

    await show(await createDocx('shown'))
    await show(abandoned)
    await show(await createDocx('newest'))
    await finishAbandoned()

    const image = container.querySelector('img')?.getAttribute('src')
    expect(createdBlobUrls).toBe(3)
    expect([...liveBlobUrls]).toEqual([image])

    act(() => root.render(null))
    expect([...liveBlobUrls]).toEqual([])
  })

  it('leaves no blob URLs behind when a render fails', async () => {
    await show(await createDocx('shown'))
    await show(await createDocx('broken', { extraBody: UNRENDERABLE }))

    expect(container.textContent).toContain('document')
    expect(container.querySelector('section.docx')).toBeNull()
    expect([...liveBlobUrls]).toEqual([])
  })
})
