/**
 * Text renderer — converts OOXML text body into HTML DOM elements
 * with full 7-level style inheritance.
 */

import { hexToRgb, toCssColor } from '@/lib/colors'
import { isAllowedExternalUrl } from '@/lib/core/security/url-safety'
import {
  findLayoutPlaceholder,
  findMasterPlaceholder,
  getPlaceholderCategory,
} from '@/lib/pptx-renderer/model/placeholder'
import { unicodeSymbolText } from '@/lib/pptx-renderer/utils/symbol-font'
import type { PlaceholderInfo } from '../model/nodes/base-node'
import type { TextBody, TextRun } from '../model/nodes/shape-node'
import { angleToDeg, emuToPx, pctToDecimal } from '../parser/units'
import { SafeXmlNode } from '../parser/xml-parser'
import { cssFontStack } from '../utils/font-stack'
import type { RenderContext } from './render-context'
import { resolveColor, resolveColorToCss } from './style-resolver'

/**
 * Find paragraph properties at a specific indent level from a list style node.
 * Tries lvl{n}pPr (where n = level + 1), then falls back to defPPr.
 */
function findStyleAtLevel(styleNode: SafeXmlNode | undefined, level: number): SafeXmlNode {
  if (!styleNode || !styleNode.exists()) {
    return new SafeXmlNode(null)
  }
  // Try level-specific style (lvl1pPr, lvl2pPr, etc.)
  const lvlNode = styleNode.child(`lvl${level + 1}pPr`)
  if (lvlNode.exists()) return lvlNode
  return styleNode.child('defPPr')
}

/**
 * Extract lstStyle from a placeholder shape node.
 */
function getPlaceholderLstStyle(phNode: SafeXmlNode): SafeXmlNode | undefined {
  const txBody = phNode.child('txBody')
  if (!txBody.exists()) return undefined
  const lstStyle = txBody.child('lstStyle')
  return lstStyle.exists() ? lstStyle : undefined
}

/**
 * Merge a source paragraph property node onto a target style object.
 * Later calls override earlier values (higher priority wins).
 */
interface ListNumbering {
  type: string
  /** The first number, where the paragraph names one that PowerPoint allows. */
  startAt?: number
}

const MAX_LIST_START = 32767

interface MergedParagraphStyle {
  align?: string
  marginLeft?: number
  textIndent?: number
  lineHeight?: string
  /** True when lineHeight comes from spcPts (absolute pt value). For CJK fonts, CSS line-height
   *  with absolute values may not produce exact spacing because the font's content area can exceed
   *  the line-height. When true, we use block-level line wrappers instead of <br> for line breaks. */
  lineHeightAbsolute?: boolean
  spaceBefore?: number
  spaceBeforePct?: number // percentage of font size (0-1 range)
  spaceAfter?: number
  spaceAfterPct?: number // percentage of font size (0-1 range)
  bulletChar?: string
  bulletFont?: string
  bulletAutoNum?: ListNumbering
  bulletNone?: boolean
  /** Bullet size as a ratio of the text's, or in points. */
  bulletSize?: { ratio: number } | { points: number }
  /** When set, bullet color is taken from this OOXML buClr node (a:buClr with srgbClr/schemeClr child). */
  bulletColorNode?: SafeXmlNode
  /** Default run properties of every level that sets some, from the most general to the closest. */
  defaultRunProps: SafeXmlNode[]
}

function mergeParagraphProps(target: MergedParagraphStyle, pPr: SafeXmlNode): void {
  if (!pPr.exists()) return

  const algn = pPr.attr('algn')
  if (algn) target.align = algn

  const marL = pPr.numAttr('marL')
  if (marL !== undefined) target.marginLeft = emuToPx(marL)

  const indent = pPr.numAttr('indent')
  if (indent !== undefined) target.textIndent = emuToPx(indent)

  // OOXML spcPct: 100000 = "single spacing" = 1.0× the font's line height.
  // IMPORTANT: We must use UNITLESS CSS line-height values (e.g., 1.0, 1.2)
  // instead of percentages (e.g., 100%, 120%). CSS percentage line-height is
  // computed once against the element's own font-size and inherited as a FIXED
  // pixel value — so a parent div with line-height:120% and font-size:16px
  // inherits 19.2px to ALL children, even those with font-size:80pt.
  // Unitless values are inherited as-is and each child recomputes against its
  // own font-size.
  const lnSpc = pPr.child('lnSpc')
  if (lnSpc.exists()) {
    const spcPct = lnSpc.child('spcPct')
    if (spcPct.exists()) {
      const val = spcPct.numAttr('val')
      if (val !== undefined) {
        // OOXML 100000 → CSS unitless 1.0; OOXML 120000 → CSS 1.2
        target.lineHeight = `${(val / 100000).toFixed(3)}`
        target.lineHeightAbsolute = false
      }
    }
    const spcPts = lnSpc.child('spcPts')
    if (spcPts.exists()) {
      const val = spcPts.numAttr('val')
      if (val !== undefined) {
        target.lineHeight = `${val / 100}pt`
        target.lineHeightAbsolute = true
      }
    }
  }

  const spcBef = pPr.child('spcBef')
  if (spcBef.exists()) {
    const spcPts = spcBef.child('spcPts')
    if (spcPts.exists()) {
      const val = spcPts.numAttr('val')
      if (val !== undefined) {
        target.spaceBefore = val / 100
        target.spaceBeforePct = undefined
      }
    }
    const spcPct = spcBef.child('spcPct')
    if (spcPct.exists()) {
      const val = spcPct.numAttr('val')
      if (val !== undefined) {
        target.spaceBeforePct = val / 100000 // store as ratio
        target.spaceBefore = undefined
      }
    }
  }

  const spcAft = pPr.child('spcAft')
  if (spcAft.exists()) {
    const spcPts = spcAft.child('spcPts')
    if (spcPts.exists()) {
      const val = spcPts.numAttr('val')
      if (val !== undefined) {
        target.spaceAfter = val / 100
        target.spaceAfterPct = undefined
      }
    }
    const spcPct = spcAft.child('spcPct')
    if (spcPct.exists()) {
      const val = spcPct.numAttr('val')
      if (val !== undefined) {
        target.spaceAfterPct = val / 100000 // store as ratio
        target.spaceAfter = undefined
      }
    }
  }

  const buChar = pPr.child('buChar')
  if (buChar.exists()) {
    target.bulletChar = buChar.attr('char') || ''
    target.bulletAutoNum = undefined
    target.bulletNone = false
  }
  const buAutoNum = pPr.child('buAutoNum')
  if (buAutoNum.exists()) {
    const startAt = buAutoNum.numAttr('startAt')
    target.bulletAutoNum = {
      type: buAutoNum.attr('type') || 'arabicPeriod',
      startAt:
        startAt !== undefined &&
        Number.isInteger(startAt) &&
        startAt >= 1 &&
        startAt <= MAX_LIST_START
          ? startAt
          : undefined,
    }
    target.bulletChar = undefined
    target.bulletNone = false
  }
  const buNone = pPr.child('buNone')
  if (buNone.exists()) {
    target.bulletNone = true
    target.bulletChar = undefined
    target.bulletAutoNum = undefined
  }
  const buFont = pPr.child('buFont')
  if (buFont.exists()) {
    target.bulletFont = buFont.attr('typeface')
  }
  if (pPr.child('buFontTx').exists()) target.bulletFont = undefined
  const bulletSizeRatio = pPr.child('buSzPct').numAttr('val')
  if (bulletSizeRatio !== undefined) target.bulletSize = { ratio: bulletSizeRatio / 100000 }
  const bulletSizePoints = pPr.child('buSzPts').numAttr('val')
  if (bulletSizePoints !== undefined) target.bulletSize = { points: bulletSizePoints / 100 }
  if (pPr.child('buSzTx').exists()) target.bulletSize = undefined
  // Explicit bullet color (a:buClr); when present overrides defRPr for bullet color
  const buClr = pPr.child('buClr')
  if (buClr.exists()) {
    target.bulletColorNode = buClr
  }
  if (pPr.child('buClrTx').exists()) target.bulletColorNode = undefined

  const defRPr = pPr.child('defRPr')
  if (defRPr.exists()) target.defaultRunProps.push(defRPr)
}

interface MergedRunStyle {
  fontSize?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strikethrough?: boolean
  color?: string
  /** The fonts of the text's Latin, East Asian and complex scripts. */
  latinFont?: string
  eastAsianFont?: string
  complexScriptFont?: string
  hlinkClick?: string
  /** Character spacing (tracking) in points — from a:spc @val (hundredths of pt). */
  letterSpacingPt?: number
  /** Kerning: minimum font size (pt) for kerning; 0 = always kern. */
  kern?: number
  /** Text capitalization: "all" = ALL CAPS, "small" = SMALL CAPS, "none" = normal. */
  cap?: string
  /** Baseline shift in percentage (positive = superscript, negative = subscript). */
  baseline?: number
  /** CSS gradient string for text fill (from rPr > gradFill). */
  textGradientCss?: string
  /** When true, text fill is transparent (a:noFill on rPr). */
  textNoFill?: boolean
  /** Text outline width in px (from a:ln on rPr). */
  textOutlineWidth?: number
  /** Text outline CSS color (solid fill on ln). */
  textOutlineColor?: string
  /** Text outline CSS gradient (gradient fill on ln) — used as mask-image for fade effect. */
  textOutlineGradientCss?: string
}

function mergeRunProps(target: MergedRunStyle, rPr: SafeXmlNode, ctx: RenderContext): void {
  if (!rPr.exists()) return

  const sz = rPr.numAttr('sz')
  if (sz !== undefined) target.fontSize = sz / 100 // hundredths of point -> pt

  const b = rPr.attr('b')
  if (b !== undefined) target.bold = b === '1' || b === 'true'

  const i = rPr.attr('i')
  if (i !== undefined) target.italic = i === '1' || i === 'true'

  const u = rPr.attr('u')
  if (u !== undefined && u !== 'none') target.underline = true
  if (u === 'none') target.underline = false

  const strike = rPr.attr('strike')
  if (strike !== undefined && strike !== 'noStrike') target.strikethrough = true
  if (strike === 'noStrike') target.strikethrough = false

  const solidFill = rPr.child('solidFill')
  if (solidFill.exists()) {
    target.textGradientCss = undefined
    target.textNoFill = false
    const { color, alpha } = resolveColor(solidFill, ctx)
    const hex = color.startsWith('#') ? color : `#${color}`
    if (alpha < 1) {
      const { r, g, b: bl } = hexToRgb(hex)
      target.color = `rgba(${r},${g},${bl},${alpha.toFixed(3)})`
    } else {
      target.color = hex
    }
  }
  const gradFill = rPr.child('gradFill')
  if (gradFill.exists()) {
    const css = resolveGradientForText(gradFill, ctx)
    if (css) {
      target.textGradientCss = css
      target.textNoFill = false
    }
  }

  const latin = rPr.child('latin').attr('typeface')
  if (latin) target.latinFont = resolveThemeFont(latin, ctx)
  const eastAsian = rPr.child('ea').attr('typeface')
  if (eastAsian) target.eastAsianFont = resolveThemeFont(eastAsian, ctx)
  const complexScript = rPr.child('cs').attr('typeface')
  if (complexScript) target.complexScriptFont = resolveThemeFont(complexScript, ctx)

  const hlinkClick = rPr.child('hlinkClick')
  if (hlinkClick.exists()) {
    // The actual URL is in the slide rels, referenced by r:id
    const rId = hlinkClick.attr('id') ?? hlinkClick.attr('r:id')
    if (rId) {
      const rel = ctx.slide.rels.get(rId)
      if (rel && rel.targetMode === 'External' && isAllowedExternalUrl(rel.target)) {
        target.hlinkClick = rel.target
      }
    }
  }

  // Character spacing (compact/tracking): rPr@spc in hundredths of a point
  const spc = rPr.numAttr('spc')
  if (spc !== undefined) target.letterSpacingPt = spc / 100

  // Kerning: rPr@kern = minimum font size (hundredths of pt) to apply kerning; 0 = always
  const kern = rPr.numAttr('kern')
  if (kern !== undefined) target.kern = kern / 100

  // Text capitalization: cap="all" (ALL CAPS) or cap="small" (SMALL CAPS)
  const cap = rPr.attr('cap')
  if (cap !== undefined) target.cap = cap

  // Baseline shift: positive = superscript, negative = subscript (in 1000ths of percent)
  const baseline = rPr.numAttr('baseline')
  if (baseline !== undefined) target.baseline = baseline

  // Text noFill: a:noFill on rPr makes text interior transparent
  if (rPr.child('noFill').exists()) {
    target.textGradientCss = undefined
    target.textNoFill = true
  }

  // Text outline: a:ln on rPr defines text stroke/outline
  const ln = rPr.child('ln')
  if (ln.child('noFill').exists()) {
    target.textOutlineWidth = undefined
    target.textOutlineColor = undefined
    target.textOutlineGradientCss = undefined
  } else if (ln.exists()) {
    const lnW = ln.numAttr('w')
    target.textOutlineWidth = lnW ? emuToPx(lnW) : 0.75 // default ~0.75px
    // Solid fill on outline
    const lnSolid = ln.child('solidFill')
    if (lnSolid.exists()) {
      const { color: c, alpha: a } = resolveColor(lnSolid, ctx)
      target.textOutlineColor = toCssColor(c, a)
    }
    // Gradient fill on outline — build CSS gradient for mask effect
    const lnGrad = ln.child('gradFill')
    if (lnGrad.exists()) {
      target.textOutlineGradientCss = resolveGradientForText(lnGrad, ctx)
    }
  }
}

/** The style of a run: each level's defaults in turn, then the run's own properties. */
function resolveRunStyle(
  paragraph: MergedParagraphStyle,
  run: TextRun | undefined,
  ctx: RenderContext
): MergedRunStyle {
  const style: MergedRunStyle = {}
  for (const defRPr of paragraph.defaultRunProps) mergeRunProps(style, defRPr, ctx)
  if (run?.properties) mergeRunProps(style, run.properties, ctx)
  return style
}

function hasOwnColor(run: TextRun | undefined): boolean {
  const properties = run?.properties
  if (!properties) return false
  return properties.child('solidFill').exists() || properties.child('gradFill').exists()
}

/**
 * The color of a run. One set on the run itself wins, then the shape style's, then the table
 * style's, then the inherited one.
 */
function resolveTextColor(
  style: MergedRunStyle,
  run: TextRun | undefined,
  options: RenderTextBodyOptions | undefined
): string | undefined {
  if (hasOwnColor(run)) return style.color
  return options?.fontRefColor ?? options?.cellTextColor ?? style.color
}

/** The first code above ASCII: PowerPoint's typed arrows and symbols are all above it. */
const FIRST_NON_ASCII = 0x80

/**
 * The Unicode text of a run of symbols, or `null` for ordinary text. A run is one when its Latin
 * font is a symbol font, or when it names a separate font for symbols (`a:sym`) and holds nothing a
 * text font would draw as a plain letter: a typed arrow is `à` with Wingdings as its symbol font.
 */
function symbolRunText(run: TextRun, { latinFont }: MergedRunStyle): string | null {
  const symbolFont = run.properties?.child('sym').attr('typeface')
  const isSymbols = Array.from(run.text).every(
    (character) => character.charCodeAt(0) >= FIRST_NON_ASCII
  )
  return (
    (latinFont ? unicodeSymbolText(latinFont, run.text) : null) ??
    (symbolFont && isSymbols ? unicodeSymbolText(symbolFont, run.text) : null)
  )
}

/** Points used when no level sets a size. */
const DEFAULT_FONT_SIZE = 12

/**
 * The fonts of a run in CSS: the browser takes each character from the first that has it, so the
 * East Asian font draws what the Latin one cannot. The generic family stays last.
 */
function fontFamilyOf({ latinFont, eastAsianFont, complexScriptFont }: MergedRunStyle): string {
  const [first, ...others] = [latinFont, eastAsianFont, complexScriptFont].filter(
    (font) => font !== undefined
  )
  if (!first) return ''
  const stack = cssFontStack(first).split(', ')
  const generic = stack.splice(-1)
  return [...new Set([...stack, ...others.map((font) => `"${font}"`), ...generic])].join(', ')
}

const THEME_FONT = /^\+(mj|mn)-(lt|ea|cs)$/

/**
 * Resolve theme font placeholder references like "+mj-lt" or "+mn-ea". A theme names no East Asian
 * or complex script font unless it has one of its own.
 */
function resolveThemeFont(typeface: string, ctx: RenderContext): string | undefined {
  const [, role, script] = THEME_FONT.exec(typeface) ?? []
  if (!role) return typeface
  const fonts = role === 'mj' ? ctx.theme.majorFont : ctx.theme.minorFont
  return (script === 'lt' ? fonts.latin : script === 'ea' ? fonts.ea : fonts.cs) || undefined
}

/**
 * Resolve a gradient fill node into a CSS linear-gradient string.
 * Used for text outline gradient effects.
 */
function resolveGradientForText(gradFill: SafeXmlNode, ctx: RenderContext): string {
  const gsLst = gradFill.child('gsLst')
  const stops: { position: number; color: string }[] = []
  for (const gs of gsLst.children('gs')) {
    const pos = gs.numAttr('pos') ?? 0
    const posPercent = pctToDecimal(pos) * 100
    const { color, alpha } = resolveColor(gs, ctx)
    stops.push({ position: posPercent, color: toCssColor(color, alpha) })
  }
  if (stops.length === 0) return ''
  stops.sort((a, b) => a.position - b.position)
  const stopsStr = stops.map((s) => `${s.color} ${s.position.toFixed(1)}%`).join(', ')
  const lin = gradFill.child('lin')
  if (lin.exists()) {
    const angle = angleToDeg(lin.numAttr('ang') ?? 0)
    const cssAngle = (angle + 90) % 360
    return `linear-gradient(${cssAngle.toFixed(1)}deg, ${stopsStr})`
  }
  return `linear-gradient(180deg, ${stopsStr})`
}

function generateAutoNumber(type: string, index: number): string {
  const num = index + 1
  switch (type) {
    case 'arabicPeriod':
      return `${num}.`
    case 'arabicParenR':
      return `${num})`
    case 'arabicParenBoth':
      return `(${num})`
    case 'arabicPlain':
      return `${num}`
    case 'romanUcPeriod':
      return `${toRoman(num)}.`
    case 'romanLcPeriod':
      return `${toRoman(num).toLowerCase()}.`
    case 'alphaUcPeriod':
      return `${toLetters(num)}.`
    case 'alphaLcPeriod':
      return `${toLetters(num).toLowerCase()}.`
    case 'alphaUcParenR':
      return `${toLetters(num)})`
    case 'alphaLcParenR':
      return `${toLetters(num).toLowerCase()})`
    default:
      return `${num}.`
  }
}

/** 1 is `A`, 26 is `Z` and 27 is `AA`. */
function toLetters(num: number): string {
  let result = ''
  for (let n = num; n > 0; n = Math.floor((n - 1) / 26)) {
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result
  }
  return result
}

function toRoman(num: number): string {
  const vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1]
  const syms = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I']
  let result = ''
  let remaining = num
  for (let i = 0; i < vals.length; i++) {
    while (remaining >= vals[i]) {
      result += syms[i]
      remaining -= vals[i]
    }
  }
  return result
}

/**
 * Render a text body into the provided container element.
 *
 * Implements 7-level style inheritance:
 * 1. master.defaultTextStyle
 * 2. master.textStyles[category] (titleStyle / bodyStyle / otherStyle)
 * 3. master placeholder lstStyle
 * 4. layout placeholder lstStyle
 * 5. shape lstStyle
 * 6. paragraph pPr
 * 7. run rPr
 */
/** Optional overrides when rendering text (e.g. table cell style text properties from tcTxStyle). */
interface RenderTextBodyOptions {
  /** When set, used as text color when the run has no explicit color (e.g. table style tcTxStyle). */
  cellTextColor?: string
  /** When set, applies bold from table style tcTxStyle (overrides inherited, yields to explicit run rPr). */
  cellTextBold?: boolean
  /** When set, applies italic from table style tcTxStyle (overrides inherited, yields to explicit run rPr). */
  cellTextItalic?: boolean
  /** When set, applies font family from table style tcTxStyle (overrides inherited, yields to explicit run rPr). */
  cellTextFontFamily?: string
  /** fontRef color from shape style (e.g. SmartArt). Overrides inherited styles but yields to explicit run rPr color. */
  fontRefColor?: string
}

export function renderTextBody(
  textBody: TextBody,
  placeholder: PlaceholderInfo | undefined,
  ctx: RenderContext,
  container: HTMLElement,
  options?: RenderTextBodyOptions
): void {
  const category = getPlaceholderCategory(placeholder)
  const masterPlaceholder =
    placeholder && findMasterPlaceholder(ctx.master.placeholders, placeholder)
  const masterListStyle = masterPlaceholder && getPlaceholderLstStyle(masterPlaceholder)
  const layoutPlaceholder =
    placeholder && findLayoutPlaceholder(ctx.layout.placeholders, placeholder)
  const layoutListStyle = layoutPlaceholder && getPlaceholderLstStyle(layoutPlaceholder.node)
  /** How far each level's numbered list has come; a shallower paragraph ends the deeper ones. */
  const lists: ((ListNumbering & { number: number }) | undefined)[] = []

  // Parse normAutofit from bodyPr (font scaling + line spacing reduction)
  let fontScale = 1
  let lnSpcReduction = 0
  if (textBody.bodyProperties) {
    const normAutofit = textBody.bodyProperties.child('normAutofit')
    if (normAutofit.exists()) {
      const fs = normAutofit.numAttr('fontScale')
      if (fs !== undefined) fontScale = fs / 100000 // 100000 = 100%
      const lsr = normAutofit.numAttr('lnSpcReduction')
      if (lsr !== undefined) lnSpcReduction = lsr / 100000 // e.g., 20000 = 20%
    }
  }

  for (const paragraph of textBody.paragraphs) {
    const paraDiv = document.createElement('div')
    const level = paragraph.level

    // Build merged paragraph style (7-level inheritance)
    const merged: MergedParagraphStyle = { defaultRunProps: [] }

    // Level 1: master defaultTextStyle
    mergeParagraphProps(merged, findStyleAtLevel(ctx.master.defaultTextStyle, level))

    // Level 2: master text styles by category
    const masterTextStyle =
      category === 'title'
        ? ctx.master.textStyles.titleStyle
        : category === 'body'
          ? ctx.master.textStyles.bodyStyle
          : ctx.master.textStyles.otherStyle
    mergeParagraphProps(merged, findStyleAtLevel(masterTextStyle, level))

    // Level 3: master placeholder lstStyle
    mergeParagraphProps(merged, findStyleAtLevel(masterListStyle, level))

    // Level 4: layout placeholder lstStyle
    mergeParagraphProps(merged, findStyleAtLevel(layoutListStyle, level))

    // Level 5: shape lstStyle
    mergeParagraphProps(merged, findStyleAtLevel(textBody.listStyle, level))

    // Level 6: paragraph pPr
    if (paragraph.properties) {
      mergeParagraphProps(merged, paragraph.properties)
    }

    if (merged.align) {
      const alignMap: Record<string, string> = {
        l: 'left',
        ctr: 'center',
        r: 'right',
        just: 'justify',
        dist: 'justify',
      }
      paraDiv.style.textAlign = alignMap[merged.align] || 'left'
    }
    if (merged.marginLeft !== undefined) {
      paraDiv.style.marginLeft = `${merged.marginLeft}px`
    }
    if (merged.textIndent !== undefined) {
      paraDiv.style.textIndent = `${merged.textIndent}px`
    }
    // Compute effective line-height (with optional lnSpcReduction from normAutofit)
    let effectiveLineHeight = merged.lineHeight
    if (merged.lineHeight) {
      if (lnSpcReduction > 0) {
        const parsed = Number.parseFloat(merged.lineHeight)
        if (!Number.isNaN(parsed)) {
          if (merged.lineHeight.includes('pt')) {
            effectiveLineHeight = `${(parsed * (1 - lnSpcReduction)).toFixed(2)}pt`
          } else {
            effectiveLineHeight = `${(parsed * (1 - lnSpcReduction)).toFixed(3)}`
          }
        }
      }
      paraDiv.style.lineHeight = effectiveLineHeight!
    }
    /** The bullet and percentage-based spacing follow the first visible run. */
    const firstRun = paragraph.runs.find((run) => run.text && run.text !== '\n')
    const firstRunStyle = resolveRunStyle(merged, firstRun ?? paragraph.runs[0], ctx)
    const firstFontSize = firstRunStyle.fontSize ?? DEFAULT_FONT_SIZE

    if (merged.spaceBefore !== undefined) {
      paraDiv.style.marginTop = `${merged.spaceBefore}pt`
    } else if (merged.spaceBeforePct !== undefined) {
      paraDiv.style.marginTop = `${merged.spaceBeforePct * firstFontSize}pt`
    }
    if (merged.spaceAfter !== undefined) {
      paraDiv.style.marginBottom = `${merged.spaceAfter}pt`
    } else if (merged.spaceAfterPct !== undefined) {
      paraDiv.style.marginBottom = `${merged.spaceAfterPct * firstFontSize}pt`
    }

    // Suppress bullets for metadata placeholders (slide number, date, footer)
    // Also suppress for empty paragraphs (no visible runs) — PowerPoint never shows bullets for them
    const suppressBullet =
      !firstRun ||
      placeholder?.type === 'sldNum' ||
      placeholder?.type === 'dt' ||
      placeholder?.type === 'ftr' ||
      placeholder?.type === 'title' ||
      placeholder?.type === 'ctrTitle' ||
      placeholder?.type === 'subTitle'
    if (firstRun) {
      lists.length = Math.min(lists.length, level + 1)
      if (!merged.bulletAutoNum) lists[level] = undefined
    }
    let bulletPrefix = ''
    if (!suppressBullet && merged.bulletNone !== true) {
      if (merged.bulletChar) {
        bulletPrefix = merged.bulletChar
      } else if (merged.bulletAutoNum) {
        const { type, startAt } = merged.bulletAutoNum
        const list = lists[level]
        const continues = list?.type === type && (startAt === undefined || list.startAt === startAt)
        const number = continues ? list.number + 1 : (startAt ?? 1)
        lists[level] = { type, startAt: continues ? list.startAt : startAt, number }
        bulletPrefix = generateAutoNumber(type, number - 1)
      }
    }

    let bullet: HTMLElement | null = null
    if (bulletPrefix) {
      const bulletSpan = document.createElement('span')
      const bulletFont = merged.bulletFont && resolveThemeFont(merged.bulletFont, ctx)
      const symbol = bulletFont ? unicodeSymbolText(bulletFont, bulletPrefix) : null
      bulletSpan.textContent = `${symbol ?? bulletPrefix} `
      if (bulletFont && symbol === null) bulletSpan.style.fontFamily = cssFontStack(bulletFont)
      const bulletFontSize =
        merged.bulletSize && 'points' in merged.bulletSize
          ? merged.bulletSize.points
          : firstFontSize * (merged.bulletSize?.ratio ?? 1)
      bulletSpan.style.fontSize = `${bulletFontSize * fontScale}pt`
      bulletSpan.style.color =
        (merged.bulletColorNode && resolveColorToCss(merged.bulletColorNode, ctx)) ??
        resolveTextColor(firstRunStyle, firstRun, options) ??
        '#000000'
      /** A hanging indent is the bullet's column, so the first line starts where the others do. */
      if (merged.textIndent !== undefined && merged.textIndent < 0) {
        bulletSpan.style.display = 'inline-block'
        bulletSpan.style.minWidth = `${-merged.textIndent}px`
        bulletSpan.style.textIndent = '0'
        bulletSpan.style.whiteSpace = 'pre'
      }
      bullet = bulletSpan
    }

    if (paragraph.runs.length === 0) {
      // Empty paragraph — still need to maintain spacing
      paraDiv.appendChild(document.createElement('br'))
    }

    // When line spacing is absolute (spcPts) and paragraph has line breaks,
    // wrap each line in a block-level div with explicit height. This ensures
    // exact spacing regardless of font metrics (CJK fonts e.g. Microsoft YaHei have
    // content areas taller than font-size, causing CSS line-height to be
    // overridden by the font's natural spacing).
    const hasLineBreaks = paragraph.runs.some((r) => r.text === '\n')
    // Set tab-size when paragraph contains tab characters (default OOXML tab spacing = 914400 EMU = 96px)
    if (paragraph.runs.some((r) => r.text?.includes('\t'))) {
      const defaultTabPx = 96 // 914400 EMU at 96 dpi
      paraDiv.style.tabSize = `${defaultTabPx}px`
    }
    const useLineWrappers = merged.lineHeightAbsolute && hasLineBreaks && effectiveLineHeight
    let currentLineDiv: HTMLElement | null = null
    if (useLineWrappers) {
      currentLineDiv = document.createElement('div')
      currentLineDiv.style.height = effectiveLineHeight!
      currentLineDiv.style.overflow = 'visible'
      paraDiv.appendChild(currentLineDiv)
    }
    if (bullet) (currentLineDiv ?? paraDiv).appendChild(bullet)

    for (const run of paragraph.runs) {
      if (run.text === '\n') {
        if (useLineWrappers) {
          currentLineDiv = document.createElement('div')
          currentLineDiv.style.height = effectiveLineHeight!
          currentLineDiv.style.overflow = 'visible'
          currentLineDiv.style.textIndent = '0'
          paraDiv.appendChild(currentLineDiv)
        } else {
          paraDiv.appendChild(document.createElement('br'))
        }
        continue
      }

      const runStyle = resolveRunStyle(merged, run, ctx)

      let element: HTMLElement
      if (runStyle.hlinkClick) {
        const a = document.createElement('a')
        a.href = runStyle.hlinkClick
        a.target = '_blank'
        a.rel = 'noopener noreferrer'
        element = a
      } else {
        element = document.createElement('span')
      }

      const symbols = symbolRunText(run, runStyle)

      // Preserve consecutive spaces by alternating with &nbsp; so they survive
      // HTML whitespace collapse without being stretched by text-align:justify.
      // Tabs still need white-space:pre for tab-stop rendering.
      if (run.text?.includes('\t')) {
        element.textContent = run.text
        element.style.whiteSpace = 'pre'
      } else if (run.text && / {2}/.test(run.text)) {
        // Replace pairs of spaces with " &nbsp;" so browsers cannot collapse them,
        // while normal spaces between words remain stretchable for justify.
        const escaped = run.text
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/ {2}/g, ' \u00a0')
        element.innerHTML = escaped
      } else {
        element.textContent = symbols ?? run.text
      }

      // Apply run styles (with normAutofit fontScale)
      const fontSize = runStyle.fontSize || DEFAULT_FONT_SIZE
      element.style.fontSize = `${fontSize * fontScale}pt`
      // Bold: explicit run rPr > cellTextBold (table style tcTxStyle) > inherited styles
      const hasExplicitRunBold = run.properties?.attr('b') !== undefined
      if (hasExplicitRunBold ? runStyle.bold : (options?.cellTextBold ?? runStyle.bold)) {
        element.style.fontWeight = 'bold'
      }
      // Italic: explicit run rPr > cellTextItalic (table style tcTxStyle) > inherited styles
      const hasExplicitRunItalic = run.properties?.attr('i') !== undefined
      if (hasExplicitRunItalic ? runStyle.italic : (options?.cellTextItalic ?? runStyle.italic)) {
        element.style.fontStyle = 'italic'
      }

      const decorations: string[] = []
      if (runStyle.underline) decorations.push('underline')
      if (runStyle.strikethrough) decorations.push('line-through')
      if (decorations.length > 0) {
        element.style.textDecoration = decorations.join(' ')
      }

      let effectiveColor = resolveTextColor(runStyle, run, options)

      // Hyperlink default color: when the run is a hyperlink and has no explicit
      // solidFill on its own rPr, use the theme's hlink color.  This matches
      // PowerPoint behaviour where hyperlink text defaults to the hlink scheme color.
      if (runStyle.hlinkClick && !hasOwnColor(run)) {
        const hlinkHex = ctx.theme.colorScheme.get('hlink')
        if (hlinkHex) {
          effectiveColor = hlinkHex.startsWith('#') ? hlinkHex : `#${hlinkHex}`
        }
      }

      if (effectiveColor) {
        element.style.color = effectiveColor
      } else {
        // No explicit color from run/paragraph/style: use black so text does not inherit page CSS (e.g. body { color: #e0e0e0 })
        element.style.color = '#000000'
      }

      // Gradient text fill: use background-clip to paint text with gradient
      if (runStyle.textGradientCss) {
        element.style.background = runStyle.textGradientCss
        ;(element.style as any).webkitBackgroundClip = 'text'
        ;(element.style as any).backgroundClip = 'text'
        element.style.color = 'transparent'
      }

      // Text outline (a:ln on rPr) and noFill handling
      if (runStyle.textNoFill || runStyle.textOutlineWidth) {
        const strokeW = runStyle.textOutlineWidth ?? 0.75
        if (runStyle.textNoFill && runStyle.textOutlineGradientCss) {
          // Ghost text: no fill + gradient outline → show outline fading via mask
          const outlineColor = '#ffffff' // base stroke color (gradient applied via mask)
          element.style.color = 'transparent'
          ;(element.style as any).webkitTextStrokeWidth = `${strokeW}px`
          ;(element.style as any).webkitTextStrokeColor = outlineColor
          ;(element.style as any).paintOrder = 'stroke fill'
          // Use mask-image to apply the gradient fade to the entire text element
          const maskGrad = runStyle.textOutlineGradientCss
          element.style.maskImage = maskGrad
          ;(element.style as any).webkitMaskImage = maskGrad
        } else if (runStyle.textNoFill && runStyle.textOutlineColor) {
          // Ghost text with solid outline
          element.style.color = 'transparent'
          ;(element.style as any).webkitTextStrokeWidth = `${strokeW}px`
          ;(element.style as any).webkitTextStrokeColor = runStyle.textOutlineColor
          ;(element.style as any).paintOrder = 'stroke fill'
        } else if (runStyle.textNoFill) {
          // noFill with no outline — invisible text (but keep space)
          element.style.color = 'transparent'
        } else if (runStyle.textOutlineColor) {
          // Outline with normal fill
          ;(element.style as any).webkitTextStrokeWidth = `${strokeW}px`
          ;(element.style as any).webkitTextStrokeColor = runStyle.textOutlineColor
          ;(element.style as any).paintOrder = 'stroke fill'
        }
      }

      // Font family: explicit run rPr > cellTextFontFamily (table style) > inherited > theme fallback
      const hasExplicitRunFont =
        run.properties?.child('latin').exists() ||
        run.properties?.child('ea').exists() ||
        run.properties?.child('cs').exists()
      const effectiveFont = hasExplicitRunFont
        ? fontFamilyOf(runStyle)
        : options?.cellTextFontFamily
          ? cssFontStack(options.cellTextFontFamily)
          : fontFamilyOf(runStyle)
      if (effectiveFont && symbols === null) {
        element.style.fontFamily = effectiveFont
      } else {
        const fallback = ctx.theme.minorFont.latin || ctx.theme.minorFont.ea
        if (fallback) {
          element.style.fontFamily = cssFontStack(fallback)
        }
      }

      // Character spacing (a:spc) — compact/tracking in points
      if (runStyle.letterSpacingPt !== undefined) {
        element.style.letterSpacing = `${runStyle.letterSpacingPt}pt`
      }
      // Kerning (a:kern): val = min font size (pt) to kern; 0 = always kern
      if (runStyle.kern !== undefined) {
        const effectivePt = (runStyle.fontSize || 12) * fontScale
        element.style.fontKerning = effectivePt >= runStyle.kern ? 'normal' : 'none'
      }

      // Text capitalization (a:rPr@cap)
      if (runStyle.cap === 'all') {
        element.style.textTransform = 'uppercase'
      } else if (runStyle.cap === 'small') {
        element.style.fontVariant = 'small-caps'
      }

      if (runStyle.baseline !== undefined && runStyle.baseline !== 0) {
        // OOXML baseline is in 1000ths of percent; positive = superscript, negative = subscript
        const shiftPct = runStyle.baseline / 1000
        element.style.verticalAlign = `${shiftPct}%`
        if (Math.abs(shiftPct) >= 20) {
          element.style.fontSize = `${fontSize * fontScale * 0.65}pt`
        }
      }

      // Append to the current line wrapper (when using absolute line spacing)
      // or directly to the paragraph div
      const appendTarget = currentLineDiv ?? paraDiv
      appendTarget.appendChild(element)
    }

    // endParaRPr: when the paragraph ends with a line break (trailing \n),
    // the end-of-paragraph mark (endParaRPr) defines the font size for the
    // trailing blank line. Without this, bottom-anchored text boxes render
    // content too low because the trailing space is too small.
    if (paragraph.endParaRPr) {
      const lastRun = paragraph.runs[paragraph.runs.length - 1]
      if (lastRun?.text === '\n') {
        const epSz = paragraph.endParaRPr.numAttr('sz')
        if (epSz !== undefined) {
          const spacer = document.createElement('span')
          spacer.textContent = '\u200B' // zero-width space to maintain line height
          spacer.style.fontSize = `${(epSz / 100) * fontScale}pt`
          const target = currentLineDiv ?? paraDiv
          target.appendChild(spacer)
        }
      }
    }

    container.appendChild(paraDiv)
  }
}
