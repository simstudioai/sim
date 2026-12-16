import { sanitizeRenderedHyperlinks, stripEmbeddedFrames } from '@/lib/core/security/url-safety'

/** The part of docx-preview's parsed document, which it types as `any`, that is used here. */
interface DocxBlobSource {
  blobToURL: (blob: Blob, path: string) => string | null
}

export interface RenderedDocx {
  /** The sanitized pages plus the `<style>` elements they need, ready to attach. */
  content: DocumentFragment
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

  const doc: DocxBlobSource = await parseAsync(data, options)
  const createBlobUrl = doc.blobToURL.bind(doc)
  const blobUrls = createBlobUrlScope()
  doc.blobToURL = (blob, path) => blobUrls.create(() => createBlobUrl(blob, path))

  try {
    const content = document.createDocumentFragment()
    content.append(...(await renderDocument(doc, options)))
    sanitizeRenderedHyperlinks(content)
    stripEmbeddedFrames(content)
    return { content, release: blobUrls.release }
  } catch (error) {
    blobUrls.release()
    throw error
  }
}
