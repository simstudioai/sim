/** The parts of docx-preview's parsed document used here. The library types it as `any`. */
export interface DocxDocument {
  parts: DocxPart[]
  documentPart: DocxPart & { body: DocxElement & { props: DocxSection } }
  stylesPart?: { styles: DocxStyle[] }
  numberingPart?: { domNumberings: DocxListLevel[] }
  themePart?: { theme?: { fontScheme?: { majorFont?: ThemeFont; minorFont?: ThemeFont } } }
  blobToURL: (blob: Blob, path: string) => string | null
  loadDocumentImage: (id: string, part: DocxPart | null) => Promise<string | null>
  loadNumberingImage: (id: string) => Promise<string | null>
  /** `key` deobfuscates the embedded font. */
  loadFont: (id: string, key: string) => Promise<string | null>
}

/** Elements that hold a paragraph's runs, nested in it or in one another. */
export const INLINE_WRAPPERS = new Set(['hyperlink', 'smartTag', 'inserted'])

/**
 * Visits every element of every part that holds text: the body, headers, footers and notes. An
 * element's children are read after `visit` returns, so it may replace them.
 */
export function forEachDocxElement(doc: DocxDocument, visit: (element: DocxElement) => void) {
  const walk = (element: DocxElement) => {
    visit(element)
    element.children?.forEach(walk)
  }
  for (const part of doc.parts) {
    if (part.body) walk(part.body)
    if (part.rootElement) walk(part.rootElement)
    part.notes?.forEach(walk)
  }
}

/** A file of the archive. Which of the element fields it has depends on its kind. */
interface DocxPart {
  path: string
  body?: DocxElement
  /** A header or footer. */
  rootElement?: DocxElement
  /** Footnotes or endnotes. */
  notes?: DocxElement[]
}

export interface DocxListLevel {
  /** The marker's text, with `%1` for the number of the first level and so on. */
  levelText?: string
  rStyle: CssProperties
}

export interface DocxElement {
  type: string
  children?: DocxElement[]
  cssStyle?: CssProperties
  className?: string
  styleName?: string
  /** On a break: `page`, `column`, `textWrapping` or `lastRenderedPageBreak`. */
  break?: string
  text?: string
  /** On a symbol: its font, and its character code in that font. */
  font?: string
  char?: number
  /** A run holding a field's code, which is not shown. */
  fieldRun?: boolean
  pageBreakBefore?: boolean
  /** On a paragraph that stays on the page of the block after it. */
  keepNext?: boolean
  /** On a simple field: its code, such as `PAGE`. */
  instruction?: string
  /** On a complex field's mark: `begin`, `separate` or `end`. */
  charType?: string
  /** Becomes the rendered run's `id`. */
  id?: string
  /** On the last paragraph of a section. The last section's are on the body, as `props`. */
  sectionProps?: DocxSection
  /** On a merged cell: `restart` in the top one, which holds the text, and `continue` below it. */
  verticalMerge?: string
  /** How many grid columns a cell covers. */
  span?: number
  /** On a row that every page a table runs onto repeats at its top. */
  isHeader?: boolean
  /** Grid columns a row skips before its first cell. */
  gridBefore?: number
  /** A table's grid. */
  columns?: unknown[]
}

export interface DocxSection {
  /** How this section starts. Absent means on a new page. */
  type?: string
  pageSize?: DocxPageSize
  /** How its pages are numbered: `start` restarts the count, `format` is a Word number format. */
  pageNumber?: { start?: number | null; format?: string | null }
}

/** CSS lengths. */
export interface DocxPageSize {
  width?: string
  height?: string
}

export interface DocxStyle {
  id: string | null
  basedOn: string | null
  /** `p`, `table` or `span` for paragraph, table and character styles. */
  target: string | null
  /** The style of its kind that applies where none is named. */
  isDefault?: boolean
  styles: { values: CssProperties }[]
  paragraphProps?: { pageBreakBefore?: boolean; keepNext?: boolean }
}

interface ThemeFont {
  latinTypeface?: string | null
}

/** Keyed by CSS property name, such as `font-family`. */
export type CssProperties = Record<string, string>
