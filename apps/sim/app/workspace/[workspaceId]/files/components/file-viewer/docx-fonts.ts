import { cssFontStack } from '@/lib/pptx-renderer/utils/font-stack'
import { unicodeSymbolText } from '@/lib/pptx-renderer/utils/symbol-font'
import type {
  CssProperties,
  DocxDocument,
  DocxElement,
  DocxListLevel,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'

/** Their characters are pictures, which a text font would show as unrelated letters. */
const SYMBOL_FONT = /symbol|dings|mt extra/i
/** One entry of a font-family list, whose quoted names can hold commas. */
const FONT_LIST_ENTRY = /"[^"]*"|'[^']*'|[^,"']+/g

/** A later name in the list can be the one with the text's script, so the generic family goes last. */
function withSubstitutes(fontFamily: string): string {
  const families: string[] = []
  let generic: string | undefined
  for (const match of fontFamily.match(FONT_LIST_ENTRY) ?? []) {
    const entry = match.trim()
    if (!entry) continue
    const name = entry.replace(/^["']|["']$/g, '')
    if (entry.startsWith('var(') || name.includes(',') || SYMBOL_FONT.test(name)) {
      families.push(entry)
      continue
    }
    const stack = cssFontStack(name).split(', ')
    const stackGeneric = stack.pop()
    generic ??= stackGeneric
    families.push(...stack)
  }
  if (generic) families.push(generic)
  return families.join(', ')
}

/** Replaces an inserted symbol that has a Unicode counterpart, which then takes the text's font. */
function replaceSymbol(symbol: DocxElement) {
  const text =
    symbol.font && symbol.char !== undefined
      ? unicodeSymbolText(symbol.font, String.fromCharCode(symbol.char))
      : null
  if (text === null) return
  symbol.char = text.charCodeAt(0)
  symbol.font = ''
}

/** The same for a list's bullet. Lists of one definition share its style, so it is not changed. */
function replaceBullet(level: DocxListLevel) {
  const { 'font-family': fonts, ...rStyle } = level.rStyle
  /** The fonts of other scripts follow the one the bullet is drawn in. */
  const [font] = fonts?.match(FONT_LIST_ENTRY) ?? []
  const text = font && level.levelText ? unicodeSymbolText(font, level.levelText) : null
  if (text === null) return
  level.levelText = text
  level.rStyle = rStyle
}

/**
 * Follows every font the document's text names with substitutes and a generic family, for machines
 * without Office's fonts. The document's own font comes first, so one embedded in the file is still
 * used. Bullets and symbols become Unicode characters where those exist. The font table, which names
 * the embedded fonts, and other symbol characters are left alone.
 */
export function substituteDocxFonts(doc: DocxDocument): void {
  const substitute = (style: CssProperties | undefined) => {
    if (style?.['font-family']) style['font-family'] = withSubstitutes(style['font-family'])
  }
  const substituteIn = (element: DocxElement) => {
    if (element.type === 'symbol') replaceSymbol(element)
    substitute(element.cssStyle)
    element.children?.forEach(substituteIn)
  }

  for (const part of doc.parts) {
    if (part.body) substituteIn(part.body)
    if (part.rootElement) substituteIn(part.rootElement)
    part.notes?.forEach(substituteIn)
  }
  for (const style of doc.stylesPart?.styles ?? []) {
    for (const { values } of style.styles) substitute(values)
  }
  for (const level of doc.numberingPart?.domNumberings ?? []) {
    replaceBullet(level)
    substitute(level.rStyle)
  }

  const fonts = doc.themePart?.theme?.fontScheme
  for (const font of [fonts?.majorFont, fonts?.minorFont]) {
    if (font?.latinTypeface) font.latinTypeface = withSubstitutes(font.latinTypeface)
  }
}
