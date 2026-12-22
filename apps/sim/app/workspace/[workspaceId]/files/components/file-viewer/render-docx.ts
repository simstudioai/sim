import { sanitizeRenderedHyperlinks, stripEmbeddedFrames } from '@/lib/core/security/url-safety'
import {
  type DocxDocument,
  forEachDocxElement,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'
import {
  fillPageFields,
  markPageFields,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-fields'
import { substituteDocxFonts } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-fonts'
import {
  DRAFT_CLASS_NAME,
  measurePageStarts,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-layout'
import {
  describeBlockFlow,
  hasRecordedPages,
  paginateDocx,
  startPagesAt,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-pagination'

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

/**
 * Every page draws its header and footer again, and the layout pass draws the whole document once
 * more, so each image and font of the archive is read and held only once.
 */
function reuseLoadedFiles(doc: DocxDocument) {
  const loaded = new Map<string, Promise<string | null>>()
  const reuse = (key: string, load: () => Promise<string | null>) => {
    const file = loaded.get(key) ?? load()
    loaded.set(key, file)
    return file
  }
  const loadImage = doc.loadDocumentImage.bind(doc)
  const loadNumberingImage = doc.loadNumberingImage.bind(doc)
  const loadFont = doc.loadFont.bind(doc)
  doc.loadDocumentImage = (id, part) =>
    reuse(`image:${(part ?? doc.documentPart).path}#${id}`, () => loadImage(id, part))
  doc.loadNumberingImage = (id) => reuse(`numbering:${id}`, () => loadNumberingImage(id))
  doc.loadFont = (id, key) => reuse(`font:${id}#${key}`, () => loadFont(id, key))
}

/**
 * Word gives a paragraph or table that names no style the document's default one. docx-preview
 * applies the default paragraph style to every paragraph but not to its text, which then takes the
 * document's base font, and applies no table style at all.
 */
function applyDefaultStyles(doc: DocxDocument) {
  const defaults = new Map<string, string>()
  for (const style of doc.stylesPart?.styles ?? []) {
    if (style.isDefault && style.target && style.id) defaults.set(style.target, style.id)
  }
  const paragraphStyle = defaults.get('p')
  const tableStyle = defaults.get('table')
  if (!paragraphStyle && !tableStyle) return
  forEachDocxElement(doc, (element) => {
    if (element.type === 'paragraph') element.styleName ??= paragraphStyle
    else if (element.type === 'table') element.styleName ??= tableStyle
  })
}

/** Links that could run script go, frames go, and styles stay inside the document. */
function sanitize(content: DocumentFragment) {
  sanitizeRenderedHyperlinks(content)
  stripEmbeddedFrames(content)
  scopeStyles(content)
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
 * Only Word records where its pages start. For a document made any other way, a draft is first laid
 * out, out of sight, in `layoutHost`, which should be where `content` will be shown so the text
 * inherits the same styles, and each page ends where its body is full.
 *
 * Attach in the same task the promise settles in: docx-preview sizes VML shapes in an
 * animation frame after rendering, which needs them in the page.
 */
export async function renderDocx(
  data: ArrayBuffer,
  layoutHost: HTMLElement
): Promise<RenderedDocx> {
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
  reuseLoadedFiles(doc)

  const renderContent = async (overrides: Record<string, boolean | string>) => {
    const content = document.createDocumentFragment()
    content.append(...(await renderDocument(doc, { ...options, ...overrides })))
    sanitize(content)
    return content
  }

  try {
    substituteDocxFonts(doc)
    applyDefaultStyles(doc)
    const pageReferences = markPageFields(doc)
    if (!hasRecordedPages(doc)) {
      const flow = describeBlockFlow(doc)
      /** One page per section, and every block whole, so each block of the body is one element. */
      const draft = await renderContent({
        className: DRAFT_CLASS_NAME,
        breakPages: false,
        ignoreLastRenderedPageBreak: true,
        renderFootnotes: false,
        renderEndnotes: false,
      })
      startPagesAt(doc, await measurePageStarts(draft, layoutHost, flow))
    }
    const layout = paginateDocx(doc)
    const content = await renderContent({ ignoreLastRenderedPageBreak: !layout })
    const pages = Array.from(content.querySelectorAll<HTMLElement>('section.docx'))
    pages.forEach((page, index) => {
      page.dataset.page = String(index + 1)
      const size = layout?.[index]?.size
      if (size) Object.assign(page.style, { width: size.width, minHeight: size.height })
    })
    fillPageFields(pages, layout, pageReferences)
    return { content, pages, release: blobUrls.release }
  } catch (error) {
    blobUrls.release()
    throw error
  }
}
