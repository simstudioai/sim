import { sanitizeRenderedHyperlinks, stripEmbeddedFrames } from '@/lib/core/security/url-safety'
import type { DocxDocument } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'
import { substituteDocxFonts } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-fonts'
import { paginateDocx } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-pagination'

/** Every class docx-preview gives an element starts with `docx`. */
const DOCUMENT_SELECTOR = /^[a-z]*\.docx/

/** The only source of a font embedded in the file. */
const EMBEDDED_FONT = /^url\("?blob:[^,]*\)$/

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

/** Nested rules are refused because their selectors can lead out of the document again. */
function isDocumentRule(rule: CSSRule): boolean {
  if (rule.cssText.startsWith('@font-face')) {
    return EMBEDDED_FONT.test((rule as CSSFontFaceRule).style.getPropertyValue('src'))
  }
  if (!(rule instanceof CSSStyleRule) || rule.cssRules?.length) return false
  return rule.selectorText.split(',').every((part) => DOCUMENT_SELECTOR.test(part.trim()))
}

/**
 * docx-preview writes the file's colors, sizes, fonts and names into its stylesheets unescaped, so
 * a file can add rules of its own. Drops those that would style anything but the document. A parsed
 * sheet does not list imports, so each one starts with an empty rule, after which none is valid.
 */
function scopeStyles(content: DocumentFragment) {
  for (const style of content.querySelectorAll('style')) {
    style.prepend('.docx{}\n')
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(style.textContent)
    const rules = Array.from(sheet.cssRules)
    const documentRules = rules.filter(isDocumentRule)
    if (documentRules.length === rules.length) continue
    style.textContent = documentRules.map((rule) => rule.cssText).join('\n')
  }
}

/**
 * Renders a Word document into a detached fragment. Nothing reaches the page until the
 * caller attaches `content`, and by then its links are sanitized, its frames removed and its
 * styles limited to the document.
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
    scopeStyles(content)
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
