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
  }),
}))

import { DocxPreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-preview'
import {
  createDocx,
  IMAGE,
  PageStyleSheet,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx.test-helpers'

const SCRIPT_URL = 'javascript:void(0)'

/** An n-ary operator with no operand, which docx-preview cannot render. */
const UNRENDERABLE = '<w:p><m:oMath><m:nary/></m:oMath></w:p>'

/** A document with one image, then `text` linked to `linkTarget`. */
function createLinkedDocx(text: string, { linkTarget = SCRIPT_URL, extraBody = '' } = {}) {
  return createDocx({
    body: `${IMAGE}<w:p><w:hyperlink r:id="link"><w:r><w:t>${text}</w:t></w:r></w:hyperlink></w:p>${extraBody}`,
    linkTarget,
  })
}

let container: HTMLDivElement
let root: Root
let liveBlobUrls: Set<string>
let createdBlobUrls: number

async function show(data: ArrayBuffer) {
  binary.data = data
  const file = { id: 'file-1', key: 'key-1', size: 1, updatedAt: new Date(0) }
  await act(async () => {
    root.render(
      <DocxPreview file={file as WorkspaceFileRecord} workspaceId='ws-1' enableFind={false} />
    )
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
  vi.stubGlobal('CSSStyleSheet', PageStyleSheet)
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
    const older = await createLinkedDocx('older')
    const newer = await createLinkedDocx('newer')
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

    await show(await createLinkedDocx('first'))
    await show(await createLinkedDocx('second', { linkTarget: ' java&#9;script:void(0)' }))
    observer.disconnect()

    expect(pageText()).toBe('second')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter((href) => href !== null)).toEqual([])
  })

  it('keeps the shown document on the page until the next one is ready', async () => {
    const next = await createLinkedDocx('next')
    const finishNext = holdRender(next)

    await show(await createLinkedDocx('shown'))
    await show(next)
    expect(pageText()).toBe('shown')

    await finishNext()
    expect(pageText()).toBe('next')
  })

  it('holds blob URLs only for the document on the page', async () => {
    const abandoned = await createLinkedDocx('abandoned')
    const finishAbandoned = holdRender(abandoned)

    await show(await createLinkedDocx('shown'))
    await show(abandoned)
    await show(await createLinkedDocx('newest'))
    await finishAbandoned()

    const image = container.querySelector('img')?.getAttribute('src')
    expect(createdBlobUrls).toBe(3)
    expect([...liveBlobUrls]).toEqual([image])

    act(() => root.render(null))
    expect([...liveBlobUrls]).toEqual([])
  })

  it('leaves no blob URLs behind when a render fails', async () => {
    await show(await createLinkedDocx('shown'))
    await show(await createLinkedDocx('broken', { extraBody: UNRENDERABLE }))

    expect(container.textContent).toContain('document')
    expect(container.querySelector('section.docx')).toBeNull()
    expect([...liveBlobUrls]).toEqual([])
  })

  it('shows a newer version after one that failed to render', async () => {
    await show(await createLinkedDocx('broken', { extraBody: UNRENDERABLE }))
    expect(container.textContent).toContain("Couldn't preview")
    expect(pageText()).toBeUndefined()

    await show(await createLinkedDocx('repaired'))
    expect(pageText()).toBe('repaired')
    expect(container.textContent).not.toContain("Couldn't preview")
  })

  it('fits the widest page, whichever comes first', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return (Number.parseFloat(this.style.width) * 4) / 3 || 0
    })
    const portrait =
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr></w:p>'
    await show(
      await createDocx({
        body: portrait,
        sectPr: '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>',
      })
    )

    const pages = container.querySelector<HTMLElement>('.docx-wrapper')?.parentElement
    expect(pages?.style.width).toBe('1056px')
  })
})
