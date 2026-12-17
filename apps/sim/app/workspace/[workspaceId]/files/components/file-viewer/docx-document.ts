/** The parts of docx-preview's parsed document used here. The library types it as `any`. */
export interface DocxDocument {
  parts: DocxPart[]
  documentPart: DocxPart & { body: DocxElement & { props: DocxSection } }
  stylesPart?: { styles: DocxStyle[] }
  numberingPart?: { domNumberings: DocxListLevel[] }
  themePart?: { theme?: { fontScheme?: { majorFont?: ThemeFont; minorFont?: ThemeFont } } }
  blobToURL: (blob: Blob, path: string) => string | null
  loadDocumentImage: (id: string, part: DocxPart | null) => Promise<string | null>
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
  /** On the last paragraph of a section. The last section's are on the body, as `props`. */
  sectionProps?: DocxSection
  /** On a merged cell: `restart` in the top one, which holds the text, and `continue` below it. */
  verticalMerge?: string
  /** How many grid columns a cell covers. */
  span?: number
  /** Grid columns a row skips before its first cell. */
  gridBefore?: number
  /** A table's grid. */
  columns?: unknown[]
}

export interface DocxSection {
  /** How this section starts. Absent means on a new page. */
  type?: string
  pageSize?: DocxPageSize
}

/** CSS lengths. */
export interface DocxPageSize {
  width?: string
  height?: string
}

export interface DocxStyle {
  id: string | null
  basedOn: string | null
  styles: { values: CssProperties }[]
  paragraphProps?: { pageBreakBefore?: boolean }
}

interface ThemeFont {
  latinTypeface?: string | null
}

/** Keyed by CSS property name, such as `font-family`. */
export type CssProperties = Record<string, string>
