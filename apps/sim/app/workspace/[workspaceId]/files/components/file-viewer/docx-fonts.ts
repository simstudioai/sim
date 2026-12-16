import { cssFontStack } from '@/lib/pptx-renderer/utils/font-stack'
import type {
  CssProperties,
  DocxDocument,
  DocxElement,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/docx-document'

/** Their characters are pictures, which a text font would show as unrelated letters. */
const SYMBOL_FONT = /symbol|dings|mt extra/i
/** One entry of a font-family list, whose quoted names can hold commas. */
const FONT_LIST_ENTRY = /"[^"]*"|'[^']*'|[^,"']+/g

function withSubstitutes(fontFamily: string): string {
  const entries = fontFamily.match(FONT_LIST_ENTRY) ?? []
  return entries
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const name = entry.replace(/^["']|["']$/g, '')
      const isName = !entry.startsWith('var(') && !name.includes(',')
      return isName && !SYMBOL_FONT.test(name) ? cssFontStack(name) : entry
    })
    .join(', ')
}

/**
 * Follows every font the document's text names with substitutes and a generic family, for machines
 * without Office's fonts. The document's own font comes first, so one embedded in the file is still
 * used. The font table, which names the embedded fonts, and symbol characters are left alone.
 */
export function substituteDocxFonts(doc: DocxDocument): void {
  const substitute = (style: CssProperties | undefined) => {
    if (style?.['font-family']) style['font-family'] = withSubstitutes(style['font-family'])
  }
  const substituteIn = (element: DocxElement) => {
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
  for (const level of doc.numberingPart?.domNumberings ?? []) substitute(level.rStyle)

  const fonts = doc.themePart?.theme?.fontScheme
  for (const font of [fonts?.majorFont, fonts?.minorFont]) {
    if (font?.latinTypeface) font.latinTypeface = withSubstitutes(font.latinTypeface)
  }
}
