import type {
  DocxDocument,
  DocxElement,
  DocxPageSize,
  DocxSection,
  DocxStyle,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'

/** `explicit` is a break the author typed; `rendered` is where Word last started a page. */
type PageBreak = 'explicit' | 'rendered'

/** Each page repeats its header, and each part of a split table its columns. */
const MAX_RENDERED_BREAKS = 5000
/** Word's own limit. A wider table comes from elsewhere, and is not split. */
const MAX_TABLE_COLUMNS = 63
/** Enough for a run in a link in a tracked insertion. */
const MAX_INLINE_DEPTH = 4
/** Far past any real chain of based-on styles, which a damaged file can loop. */
const MAX_STYLE_DEPTH = 32

const INLINE_CONTAINERS = new Set(['run', 'hyperlink', 'smartTag', 'inserted'])
/** Types that leave nothing on the page, or only white space. */
const BLANK_TYPES = new Set([
  'break',
  'tab',
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'deleted',
  'deletedText',
])

/**
 * Makes the document's pages start where Word last started them, and returns each page's size. Only
 * Word records that, so a document without rendered breaks is left as it is, and returns `null`.
 *
 * docx-preview reads those breaks too, but splits a paragraph only once, never looks in tables, and
 * adds a page when a break, a paragraph and a section all start the same one. So every page start is
 * settled here and left as a paragraph of its own holding one page break, with the causes removed.
 * Section sizes are one of them: docx-preview also ends a page once it has seen the size change.
 */
export function paginateDocx({
  documentPart,
  stylesPart,
}: DocxDocument): (DocxPageSize | undefined)[] | null {
  const { body } = documentPart
  const renderedBreaks = countRenderedBreaks(body)
  if (renderedBreaks === 0 || renderedBreaks > MAX_RENDERED_BREAKS) return null

  const styles = new Map<string | null, DocxStyle>(
    stylesPart?.styles.map((style) => [style.id, style])
  )
  const source = body.children ?? []
  const sections = source.flatMap(({ sectionProps }) => sectionProps ?? [])
  sections.push(body.props)
  let sectionIndex = 0

  const blocks: DocxElement[] = []
  const pageSizes = [sections[0].pageSize]
  let pageIsEmpty = true
  let pageHasContent = false
  const startPage = () => {
    blocks.push(createPageBreak())
    pageSizes.push(sections[sectionIndex].pageSize)
    pageIsEmpty = true
    pageHasContent = false
  }

  for (const block of source) {
    const { sectionProps, pageBreakBefore = styleStartsPage(styles, block.styleName) } = block
    block.sectionProps = undefined
    block.pageBreakBefore = false
    if (pageBreakBefore && !pageIsEmpty) startPage()

    for (const part of splitBlock(block)) {
      if (typeof part !== 'string') {
        blocks.push(part)
        pageIsEmpty = false
        pageHasContent ||= isVisible(part)
      } else if (part === 'explicit' || pageHasContent) {
        startPage()
      }
    }

    if (!sectionProps) continue
    sectionIndex++
    const { pageSize } = sections[sectionIndex]
    if (pageIsEmpty) pageSizes[pageSizes.length - 1] = pageSize
    else if (startsOnNewPage(sections[sectionIndex], sectionProps)) startPage()
    /** The section ends with the page, or with this paragraph when the next one shares the page. */
    blocks[blocks.length - 1].sectionProps = sectionProps
  }

  for (const { paragraphProps } of styles.values()) {
    if (paragraphProps) paragraphProps.pageBreakBefore = false
  }
  for (const section of sections) section.pageSize = undefined
  body.children = blocks
  return pageSizes
}

function countRenderedBreaks(element: DocxElement): number {
  let count = isRenderedBreak(element) ? 1 : 0
  for (const child of element.children ?? []) count += countRenderedBreaks(child)
  return count
}

function isRenderedBreak(element: DocxElement): boolean {
  return element.break === 'lastRenderedPageBreak'
}

/** A style without the setting takes it from the style it is based on. */
function styleStartsPage(
  styles: Map<string | null, DocxStyle>,
  styleName: string | undefined
): boolean {
  let style = styleName === undefined ? undefined : styles.get(styleName)
  for (let depth = 0; style && depth < MAX_STYLE_DEPTH; depth++) {
    const startsPage = style.paragraphProps?.pageBreakBefore
    if (startsPage !== undefined) return startsPage
    style = style.basedOn === null ? undefined : styles.get(style.basedOn)
  }
  return false
}

/** A hidden paragraph that docx-preview ends the page at. */
function createPageBreak(): DocxElement {
  return {
    type: 'paragraph',
    cssStyle: { display: 'none' },
    children: [{ type: 'run', children: [{ type: 'break', break: 'page' }] }],
  }
}

/** A continuous section shares the page it starts on, unless it changes the page's size. */
function startsOnNewPage(section: DocxSection, previous: DocxSection): boolean {
  if (section.type !== 'continuous' && section.type !== 'nextColumn') return true
  return (
    section.pageSize?.width !== previous.pageSize?.width ||
    section.pageSize?.height !== previous.pageSize?.height
  )
}

function isVisible(element: DocxElement): boolean {
  if (element.type === 'text') return Boolean(element.text?.trim())
  if (BLANK_TYPES.has(element.type) || element.fieldRun) return false
  if (element.type === 'paragraph' || INLINE_CONTAINERS.has(element.type)) {
    return element.children?.some(isVisible) ?? false
  }
  return true
}

/** The parts of a block in reading order, with the page breaks between them. */
function splitBlock(block: DocxElement): (DocxElement | PageBreak)[] {
  if (block.type === 'paragraph') return splitParagraph(block, true)
  if (block.type === 'table') return splitTable(block)
  return [block]
}

/** A typed break keeps the line it was typed on, even an empty one. A rendered one leaves none. */
function splitParagraph(
  paragraph: DocxElement,
  splitExplicit: boolean
): (DocxElement | PageBreak)[] {
  const { pieces, breaks } = splitInline(paragraph, splitExplicit)
  if (breaks.length === 0) return [paragraph]

  const parts: (DocxElement | PageBreak)[] = []
  let last: DocxElement | null = null
  let children: DocxElement[] = []
  let hasContent = false
  for (const [index, piece] of pieces.entries()) {
    for (const child of piece.children ?? []) children.push(child)
    hasContent ||= isVisible(piece)
    const pageBreak = breaks[index]
    if (hasContent || (!last && pageBreak !== 'rendered')) {
      last = last ? continueParagraph(paragraph, children) : { ...paragraph, children }
      parts.push(last)
      children = []
      hasContent = false
    }
    if (pageBreak) parts.push(pageBreak)
  }
  /** Only blanks and bookmarks are left, which need no page of their own. */
  for (const child of children) last?.children?.push(child)
  return parts
}

/** The rest of a paragraph on its next page: no second list marker, and no first-line layout. */
function continueParagraph(paragraph: DocxElement, children: DocxElement[]): DocxElement {
  return {
    ...paragraph,
    children,
    className: `${paragraph.className ?? ''} before:hidden!`,
    cssStyle: {
      ...paragraph.cssStyle,
      display: 'block',
      'margin-top': '0',
      'text-indent': '0',
    },
  }
}

interface InlineSplit {
  /** One more than `breaks`. */
  pieces: DocxElement[]
  breaks: PageBreak[]
}

function splitInline(element: DocxElement, splitExplicit: boolean, depth = 0): InlineSplit {
  let children: DocxElement[] = []
  const pieces = [children]
  const breaks: PageBreak[] = []
  const split = (pageBreak: PageBreak, next: DocxElement[]) => {
    children = next
    pieces.push(children)
    breaks.push(pageBreak)
  }

  for (const child of element.children ?? []) {
    if (isRenderedBreak(child)) {
      split('rendered', [])
    } else if (splitExplicit && child.break === 'page') {
      split('explicit', [])
    } else if (depth < MAX_INLINE_DEPTH && INLINE_CONTAINERS.has(child.type)) {
      const inner = splitInline(child, splitExplicit, depth + 1)
      children.push(inner.pieces[0])
      inner.breaks.forEach((pageBreak, index) => split(pageBreak, [inner.pieces[index + 1]]))
    } else {
      children.push(child)
    }
  }

  if (breaks.length === 0) return { pieces: [element], breaks }
  return { pieces: pieces.map((piece) => ({ ...element, children: piece })), breaks }
}

/** A merged cell whose text runs on over later pages. */
interface MergedText {
  /** The cell holding its text on the latest page. */
  cell: DocxElement
  /** Its text on each page after that one. */
  rest: DocxElement[][]
}

function splitTable(table: DocxElement): (DocxElement | PageBreak)[] {
  if (table.columns && table.columns.length > MAX_TABLE_COLUMNS) return [table]
  const parts: (DocxElement | PageBreak)[] = []
  let rows: DocxElement[] = []
  const endPart = () => {
    if (rows.length > 0) parts.push({ ...table, children: rows })
    parts.push('rendered')
    rows = []
  }
  /** By grid column. All of a merged cell's text is in its first row, whichever rows it runs beside. */
  const mergedTexts = new Map<number, MergedText>()
  const endMerge = (column: number) => {
    const merged = mergedTexts.get(column)
    if (!merged) return
    merged.cell.children = [...(merged.cell.children ?? []), ...merged.rest.flat()]
    mergedTexts.delete(column)
  }

  for (const row of table.children ?? []) {
    const { startsPage, pieces, mergedRests } = splitRow(row)
    if (startsPage) endPart()
    pieces.forEach((piece, pieceIndex) => {
      if (pieceIndex > 0) endPart()
      const continuesTable = rows.length === 0 && parts.length > 0
      let column = row.gridBefore ?? 0
      piece.children?.forEach((cell, cellIndex) => {
        if (pieceIndex === 0 && cell.verticalMerge !== 'continue') {
          endMerge(column)
          const rest = mergedRests[cellIndex]
          if (rest?.length) mergedTexts.set(column, { cell, rest })
        } else if (continuesTable && cell.verticalMerge) {
          cell.verticalMerge = 'restart'
          const merged = mergedTexts.get(column)
          const children = merged?.rest.shift()
          if (merged && children) {
            cell.children = children
            merged.cell = cell
          }
        }
        column += cell.span ?? 1
      })
      rows.push(piece)
    })
  }
  for (const column of [...mergedTexts.keys()]) endMerge(column)
  return [...parts, { ...table, children: rows }]
}

interface RowSplit {
  startsPage: boolean
  pieces: DocxElement[]
  /** For each cell, the text a merged one has left for the pages the rows below it are on. */
  mergedRests: DocxElement[][][]
}

/**
 * A row that runs over a page has a break in each cell that does, so the cells' parts line up. Word
 * marks a row that starts a page in its first text, so a break there moves the whole row.
 */
function splitRow(row: DocxElement): RowSplit {
  const cells = row.children ?? []
  if (cells.length > MAX_TABLE_COLUMNS) return { startsPage: false, pieces: [row], mergedRests: [] }

  const mergedRests: DocxElement[][][] = []
  const splits = cells.map((cell, index) => {
    const split = splitCell(cell)
    mergedRests[index] = cell.verticalMerge ? split.parts.splice(1) : []
    return split
  })
  const firstBroken = splits.find(({ startsPage, parts }) => startsPage || parts.length > 1)
  const startsPage = firstBroken?.startsPage ?? false
  const cellParts = splits.map((split) =>
    split.startsPage && !startsPage ? [[], ...split.parts] : split.parts
  )
  const pieces = Array.from(
    { length: Math.max(1, ...cellParts.map((parts) => parts.length)) },
    (_, index) => ({
      ...row,
      children: cells.map((cell, column) => ({
        ...cell,
        children: cellParts[column][index] ?? [],
      })),
    })
  )
  return { startsPage, pieces, mergedRests }
}

/** Nested tables stay whole. */
function splitCell(cell: DocxElement): { startsPage: boolean; parts: DocxElement[][] } {
  const parts: DocxElement[][] = [[]]
  let startsPage = false
  let hasContent = false
  for (const block of cell.children ?? []) {
    for (const part of block.type === 'paragraph' ? splitParagraph(block, false) : [block]) {
      if (typeof part !== 'string') {
        parts[parts.length - 1].push(part)
        hasContent ||= isVisible(part)
      } else if (hasContent) {
        parts.push([])
        hasContent = false
      } else if (parts.length === 1) {
        startsPage = true
      }
    }
  }
  return { startsPage, parts }
}
