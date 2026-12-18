import {
  type DocxDocument,
  type DocxElement,
  type DocxSection,
  forEachDocxElement,
  INLINE_WRAPPERS,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'
import type { DocxPage } from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-pagination'

/** Fields whose value is a page number, by the first word of their code. */
const PAGE_FIELDS = {
  PAGE: 'docx-page-field',
  NUMPAGES: 'docx-pages-field',
  PAGEREF: 'docx-page-ref-field',
} as const

/** A field's own number format, kept on its run as a class with this prefix. */
const FORMAT_CLASS = 'docx-page-format-'

/** Word number formats, by the `\*` switch that asks for one. Lowercase asks for lowercase. */
const FORMAT_SWITCHES: Record<string, { lower: string; upper: string }> = {
  arabic: { lower: 'decimal', upper: 'decimal' },
  roman: { lower: 'lowerRoman', upper: 'upperRoman' },
  alphabetic: { lower: 'lowerLetter', upper: 'upperLetter' },
}

/** Word's own limit. A higher number from a file is written in digits. */
const MAX_ROMAN = 3999
/** Word writes 27 as `aa`; past this many letters the number is written in digits. */
const MAX_LETTER_REPEATS = 26

const ROMAN_DIGITS: [number, string][] = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
]

/** Bookmark each page reference points at, by the `id` of the run standing in for it. */
type PageReferences = Map<string, string>

/** A run, and the list of elements it is in. */
interface PlacedRun {
  run: DocxElement
  siblings: DocxElement[]
}

interface OpenField {
  code: string
  /** Past `separate`, where the value Word last showed follows in runs of its own. */
  inResult: boolean
  /** Shown, as it is not inside the code of another field. */
  shown: boolean
  begin: DocxElement
  result: PlacedRun[]
}

interface FieldCode {
  className: string
  /** A page reference's bookmark. */
  target?: string
}

/** The number format a field's `\*` switch asks for, such as `upperRoman` for `\* ROMAN`. */
function formatSwitch(code: string): string | undefined {
  for (const [, name] of code.matchAll(/\\\*\s*(\S+)/g)) {
    const formats = FORMAT_SWITCHES[name.toLowerCase()]
    if (formats) return name === name.toLowerCase() ? formats.lower : formats.upper
  }
  return undefined
}

function parseCode(code: string | undefined): FieldCode | null {
  const [name = '', target] = code?.trim().split(/\s+/) ?? []
  const fieldClass = PAGE_FIELDS[name.toUpperCase() as keyof typeof PAGE_FIELDS]
  if (!fieldClass) return null
  const format = formatSwitch(code ?? '')
  const className = format ? `${fieldClass} ${FORMAT_CLASS}${format}` : fieldClass
  if (fieldClass === PAGE_FIELDS.PAGEREF) return target ? { className, target } : null
  return { className }
}

function textOf(element: DocxElement): string {
  if (element.type === 'text') return element.text ?? ''
  return (element.children ?? []).map(textOf).join('')
}

const FIELD_PARTS = new Set(['complexField', 'instruction'])

/**
 * docx-preview hides a run that holds any part of a field, so text that shares a run with one is
 * lost. Word allows that, and so do some generators, so such a run is split into runs of field parts
 * and runs of the rest, in order.
 */
function separateFieldParts(element: DocxElement) {
  const children = element.children ?? []
  if (!children.some((child) => child.fieldRun || INLINE_WRAPPERS.has(child.type))) return
  element.children = children.flatMap((child) => {
    if (INLINE_WRAPPERS.has(child.type)) separateFieldParts(child)
    const parts = child.children ?? []
    if (
      child.type !== 'run' ||
      !child.fieldRun ||
      parts.every((part) => FIELD_PARTS.has(part.type))
    ) {
      return [child]
    }
    const runs: DocxElement[] = []
    for (const part of parts) {
      const fieldRun = FIELD_PARTS.has(part.type)
      const last = runs.at(-1)
      if (last && Boolean(last.fieldRun) === fieldRun) last.children?.push(part)
      else runs.push({ ...child, fieldRun, children: [part] })
    }
    return runs
  })
}

/**
 * Replaces each page-number field with one run that holds its value, which `fillPageFields` sets for
 * the page it is drawn on. docx-preview shows a field's last value, which a header repeats on every
 * page and a document made by code leaves out. The run keeps that value, and the result's formatting.
 */
export function markPageFields(doc: DocxDocument): PageReferences {
  const references: PageReferences = new Map()
  const createRun = ({ className, target }: FieldCode, format: DocxElement, text: string) => {
    const run: DocxElement = {
      type: 'run',
      className,
      styleName: format.styleName,
      cssStyle: format.cssStyle,
      children: [{ type: 'text', text }],
    }
    if (target) {
      run.id = `docx-page-ref-${references.size}`
      references.set(run.id, target)
    }
    return run
  }

  const markParagraph = (paragraph: DocxElement) => {
    separateFieldParts(paragraph)
    const open: OpenField[] = []
    const removed: PlacedRun[] = []
    const added: (PlacedRun & { after: DocxElement })[] = []

    const visit = (siblings: DocxElement[]) => {
      siblings.forEach((element, index) => {
        if (element.type === 'simpleField') {
          const code = open.every((field) => field.inResult) && parseCode(element.instruction)
          if (code) {
            const [format = element] = element.children ?? []
            siblings[index] = createRun(code, format, textOf(element))
          } else {
            visit(element.children ?? [])
          }
          return
        }
        if (element.type !== 'run') {
          if (INLINE_WRAPPERS.has(element.type)) visit(element.children ?? [])
          return
        }
        if (!element.fieldRun) {
          const field = open.at(-1)
          if (field?.inResult) field.result.push({ run: element, siblings })
          return
        }
        for (const part of element.children ?? []) {
          const field = open.at(-1)
          if (part.type === 'instruction' && field && !field.inResult) {
            field.code += part.text ?? ''
          } else if (part.charType === 'begin') {
            const shown = open.every((outer) => outer.inResult)
            open.push({ code: '', inResult: false, shown, begin: element, result: [] })
          } else if (part.charType === 'separate' && field) {
            field.inResult = true
          } else if (part.charType === 'end' && field) {
            open.pop()
            const code = field.shown && parseCode(field.code)
            if (!code) continue
            const format = field.result[0]?.run ?? field.begin
            const text = field.result.map(({ run }) => textOf(run)).join('')
            removed.push(...field.result)
            added.push({ after: element, siblings, run: createRun(code, format, text) })
          }
        }
      })
    }

    visit(paragraph.children ?? [])
    for (const { run, siblings } of removed) {
      const index = siblings.indexOf(run)
      if (index >= 0) siblings.splice(index, 1)
    }
    /** Right after the same run, the later field goes in first so the earlier one ends up before it. */
    for (const { after, siblings, run } of added.reverse()) {
      siblings.splice(siblings.indexOf(after) + 1, 0, run)
    }
  }

  forEachDocxElement(doc, (element) => {
    if (element.type === 'paragraph') markParagraph(element)
  })
  return references
}

function toRoman(value: number): string {
  let rest = value
  let roman = ''
  for (const [digit, letters] of ROMAN_DIGITS) {
    for (; rest >= digit; rest -= digit) roman += letters
  }
  return roman
}

/** A page number in one of Word's number formats. Formats it cannot write come out in digits. */
function formatPageNumber(value: number, format: string | null | undefined): string {
  if (value >= 1 && value <= MAX_ROMAN) {
    if (format === 'lowerRoman') return toRoman(value).toLowerCase()
    if (format === 'upperRoman') return toRoman(value)
  }
  const repeats = Math.ceil(value / 26)
  if (repeats >= 1 && repeats <= MAX_LETTER_REPEATS) {
    const letter = String.fromCharCode(97 + ((value - 1) % 26)).repeat(repeats)
    if (format === 'lowerLetter') return letter
    if (format === 'upperLetter') return letter.toUpperCase()
  }
  return String(value)
}

interface PageNumber {
  value: number
  /** The section's number format. */
  format?: string | null
}

/**
 * The number of each section on each page, in order. A page counts one more than the page before,
 * and a section that starts on it shares its number, unless the section restarts the count. Without
 * `layout` the pages count from 1.
 */
function pageNumbersOf(pageCount: number, layout: DocxPage[] | null): PageNumber[][] {
  let value = 0
  let previous: DocxSection | undefined
  return Array.from({ length: pageCount }, (_, index) =>
    (layout?.[index]?.sections ?? [undefined]).map((section, position) => {
      const { start, format } = section?.pageNumber ?? {}
      if (section !== previous && typeof start === 'number') value = start
      else if (position === 0) value++
      previous = section
      return { value, format }
    })
  )
}

/** The format a field's own switch asks for, which wins over its section's. */
function fieldFormat(field: Element): string | undefined {
  for (const name of field.classList) {
    if (name.startsWith(FORMAT_CLASS)) return name.slice(FORMAT_CLASS.length)
  }
  return undefined
}

/**
 * Writes each page's number, and the page count, into the runs `markPageFields` left. `layout` is
 * what `paginateDocx` returned for these pages. docx-preview draws each section of a page as one
 * `article`, its header from the first and its footer from the last.
 */
export function fillPageFields(
  pages: HTMLElement[],
  layout: DocxPage[] | null,
  references: PageReferences
): void {
  const pageNumbers = pageNumbersOf(pages.length, layout)
  const bookmarkNumbers = new Map<string, PageNumber>()
  pages.forEach((page, index) => {
    const sectionNumbers = pageNumbers[index]
    const articles = Array.from(page.querySelectorAll(':scope > article'))
    const last = sectionNumbers.length - 1
    const numberAt = (element: Element) => {
      const article = element.closest('article')
      const position = article ? articles.indexOf(article) : element.closest('header') ? 0 : last
      return sectionNumbers[Math.min(Math.max(position, 0), last)]
    }
    for (const field of page.getElementsByClassName(PAGE_FIELDS.PAGE)) {
      const { value, format } = numberAt(field)
      field.textContent = formatPageNumber(value, fieldFormat(field) ?? format)
    }
    for (const field of page.getElementsByClassName(PAGE_FIELDS.NUMPAGES)) {
      field.textContent = formatPageNumber(pages.length, fieldFormat(field))
    }
    if (references.size === 0) return
    for (const bookmark of page.querySelectorAll('span[id]')) {
      if (!bookmarkNumbers.has(bookmark.id)) bookmarkNumbers.set(bookmark.id, numberAt(bookmark))
    }
  })
  if (references.size === 0) return

  for (const page of pages) {
    for (const field of page.getElementsByClassName(PAGE_FIELDS.PAGEREF)) {
      const target = references.get(field.id)
      const number = target === undefined ? undefined : bookmarkNumbers.get(target)
      if (number)
        field.textContent = formatPageNumber(number.value, fieldFormat(field) ?? number.format)
      field.removeAttribute('id')
    }
  }
}
