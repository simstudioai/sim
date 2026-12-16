import { sanitizeRenderedHyperlinks, stripEmbeddedFrames } from '@/lib/core/security/url-safety'
import type { DocxDocument } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'
import { substituteDocxFonts } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-fonts'
import { paginateDocx } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-pagination'

export interface RenderedDocx {
  /** The sanitized pages plus the `<style>` elements they need, ready to attach. */
  content: DocumentFragment
  /** The pages in `content`, in order, each marked with its number as `data-page`. */
  pages: HTMLElement[]
  /** Revokes the blob URLs the content uses. Call once it is off the page, or will never be on it. */
  release: () => void
}

/**
 * Collects the blob URLs of one render. It never references the parsed document, so
 * holding `release` while the pages are shown does not keep the whole archive in memory.
 */
function createBlobUrlScope() {
  const urls = new Set<string>()
  let released = false
  return {
    /** A failed render leaves image loads running, so a released scope creates nothing. */
    create: (createUrl: () => string | null) => {
      if (released) return ''
      const url = createUrl()
      if (url) urls.add(url)
      return url
    },
    release: () => {
      released = true
      for (const url of urls) URL.revokeObjectURL(url)
      urls.clear()
    },
  }
}

/** Every page draws its header and footer again, so an image in them is read and held only once. */
function reuseImages(doc: DocxDocument) {
  const loadImage = doc.loadDocumentImage.bind(doc)
  const images = new Map<string, Promise<string | null>>()
  doc.loadDocumentImage = (id, part) => {
    const key = `${(part ?? doc.documentPart).path}#${id}`
    const image = images.get(key) ?? loadImage(id, part)
    images.set(key, image)
    return image
  }
}

/**
 * Renders a Word document into a detached fragment. Nothing reaches the page until the
 * caller attaches `content`, and by then its links are sanitized and its frames removed.
 *
 * Attach in the same task the promise settles in: docx-preview sizes VML shapes in an
 * animation frame after rendering, which needs them in the page.
 */
export async function renderDocx(data: ArrayBuffer): Promise<RenderedDocx> {
  const { parseAsync, renderDocument } = await import('docx-preview')
  const options = {
    inWrapper: true,
    ignoreWidth: false,
    ignoreHeight: false,
    renderAltChunks: false,
  }

  const doc: DocxDocument = await parseAsync(data, options)
  const createBlobUrl = doc.blobToURL.bind(doc)
  const blobUrls = createBlobUrlScope()
  doc.blobToURL = (blob, path) => blobUrls.create(() => createBlobUrl(blob, path))
  reuseImages(doc)

  try {
    substituteDocxFonts(doc)
    const pageSizes = paginateDocx(doc)
    const content = document.createDocumentFragment()
    content.append(
      ...(await renderDocument(doc, { ...options, ignoreLastRenderedPageBreak: !pageSizes }))
    )
    sanitizeRenderedHyperlinks(content)
    stripEmbeddedFrames(content)
    const pages = Array.from(content.querySelectorAll<HTMLElement>('section.docx'))
    pages.forEach((page, index) => {
      page.dataset.page = String(index + 1)
      const size = pageSizes?.[index]
      if (size) Object.assign(page.style, { width: size.width, minHeight: size.height })
    })
    return { content, pages, release: blobUrls.release }
  } catch (error) {
    blobUrls.release()
    throw error
  }
}
