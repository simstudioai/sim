#!/usr/bin/env bun
/**
 * Fails when a text token in `apps/sim/app/_styles/globals.css` drops below WCAG AA on a surface it
 * is drawn on, in any of the four palette blocks: the app's light and dark, and the workflow
 * canvas's light and dark. The syntax palette in emcn's `code.css` is measured the same way, on
 * the code surfaces of each theme: code in a reply or a file is text people read.
 *
 * `.claude/rules/sim-styling.md` ("Color Tokens") sets the floor: text meets 4.5:1, and a mark a
 * person must see (an icon, a switch's off track, the focus ring) meets 3:1. A token edit is one
 * hex in one block, so a value that reads fine on white can quietly fail on the tinted surface
 * beside it, or in the other theme; nothing in review measures it.
 *
 * Only the pairs in {@link PAIRS} are measured: each names a text token and the surfaces it is
 * actually drawn on, so a token that never sits on a surface is never held to it. Add a pair
 * when a new ink or surface lands. A value that is `var(--x)` resolves inside its block, then in
 * the app block of the same theme (the canvas blocks inherit the rest). A translucent surface
 * (`#0a0a0a0f`, `rgba(…)`) is composited over the block's `--bg`, where it is drawn, and a
 * translucent ink over the surface it is measured on.
 *
 * Fix a finding by changing the token's value in that block, never by dropping the pair. The
 * pairs that already failed when this check landed are listed in {@link KNOWN_FAILURES}; the list
 * only shrinks: a listed pair that passes fails the check until its entry is deleted.
 *
 * Run: `bun run check:token-contrast`
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const GLOBALS = 'apps/sim/app/_styles/globals.css'
const CODE_CSS = 'packages/emcn/src/components/code/code.css'

/** A palette block, found by the selector list that opens it. */
interface PaletteBlock {
  name: string
  selector: string
  /** The block whose declarations fill in what this one leaves out. */
  inherits?: string
  /** The stylesheet that declares it, when it is not globals.css. */
  file?: typeof CODE_CSS
}

export const BLOCKS: PaletteBlock[] = [
  { name: 'app light', selector: ':root, .light, ::backdrop' },
  { name: 'app dark', selector: '.dark, .dark ::backdrop' },
  {
    name: 'canvas light',
    selector:
      '.workflow-container, .preview-mode, .workflow-palette, .dark .light :is(.workflow-container, .preview-mode, .workflow-palette)',
    inherits: 'app light',
  },
  {
    name: 'canvas dark',
    selector: '.dark :is(.workflow-container, .preview-mode, .workflow-palette)',
    inherits: 'app dark',
  },
  { name: 'code light', selector: ':root, .light', inherits: 'app light', file: CODE_CSS },
  { name: 'code dark', selector: '.dark', inherits: 'app dark', file: CODE_CSS },
]

/** Text at 4.5:1; an icon, a control's edge or a focus ring at 3:1 (WCAG 1.4.3 and 1.4.11). */
const TEXT = 4.5
const MARK = 3

interface Pair {
  blocks: string[]
  text: string
  on: string[]
  min: number
}

const APP = ['app light', 'app dark']
const CANVAS = ['canvas light', 'canvas dark']
const CODE = ['code light', 'code dark']

/** The syntax palette's inks (`code.css`), each drawn on a code block's surfaces. */
const CODE_TOKENS = [
  'code-token-comment',
  'code-token-punctuation',
  'code-token-variable',
  'code-token-constant',
  'code-token-string',
  'code-token-keyword',
  'code-token-function',
  'code-token-regex',
  'code-token-deleted',
  'code-reference',
]
const ALL = [...APP, ...CANVAS]

/**
 * The page, its cards and rows, the row states drawn over them, and the resting tint of a
 * segmented track, a source chip or a notice.
 */
const APP_SURFACES = [
  'bg',
  'surface-2',
  'surface-3',
  'surface-hover',
  'surface-active',
  'surface-tint',
]

/** Where canvas text sits: the canvas, blocks, the editor panel, its fields and rows. */
const CANVAS_SURFACES = [
  'bg',
  'surface-1',
  'surface-2',
  'surface-3',
  'surface-4',
  'surface-hover',
  'surface-active',
]

const BADGES = ['success', 'error', 'gray', 'blue', 'purple', 'orange', 'amber']

/** Each text token and the surfaces it is drawn on. */
export const PAIRS: Pair[] = [
  { blocks: APP, text: 'text-primary', on: [...APP_SURFACES, 'surface-popup'], min: TEXT },
  { blocks: APP, text: 'text-muted', on: [...APP_SURFACES, 'surface-popup'], min: TEXT },
  { blocks: APP, text: 'text-icon', on: [...APP_SURFACES, 'surface-popup'], min: MARK },
  { blocks: APP, text: 'text-error', on: ['bg', 'surface-2', 'surface-popup'], min: TEXT },
  { blocks: APP, text: 'warning', on: ['bg', 'surface-2', 'surface-popup'], min: TEXT },
  { blocks: APP, text: 'brand-blue', on: ['bg', 'surface-2', 'surface-popup'], min: TEXT },
  {
    blocks: APP,
    text: 'text-inverse',
    on: ['surface-primary', 'surface-primary-hover', 'destructive-fill'],
    min: TEXT,
  },
  { blocks: APP, text: 'text-muted-inverse', on: ['surface-inverted'], min: TEXT },
  { blocks: APP, text: 'tooltip-text', on: ['tooltip-bg'], min: TEXT },
  { blocks: APP, text: 'tooltip-kbd', on: ['tooltip-bg'], min: TEXT },
  { blocks: APP, text: 'switch-unchecked', on: ['bg', 'surface-2'], min: MARK },
  { blocks: APP, text: 'focus-ring', on: ['bg', 'surface-2'], min: MARK },
  ...BADGES.map((tone) => ({
    blocks: ALL,
    text: `badge-${tone}-text`,
    on: [`badge-${tone}-bg`],
    min: TEXT,
  })),
  ...[
    'text-primary',
    'text-secondary',
    'text-tertiary',
    'text-body',
    'text-muted',
    'text-subtle',
  ].map((text) => ({ blocks: CANVAS, text, on: CANVAS_SURFACES, min: TEXT })),
  { blocks: CANVAS, text: 'text-icon', on: ['bg', 'surface-2'], min: MARK },
  { blocks: CANVAS, text: 'text-inverse', on: ['surface-primary'], min: TEXT },
  ...CODE_TOKENS.map((text) => ({
    blocks: CODE,
    text,
    on: ['code-bg', 'surface-code'],
    min: TEXT,
  })),
]

/**
 * Pairs that failed when this check landed, as `block: --text on --surface`: the canvas light
 * badges (Tailwind's 200 tints under their 600/700 inks), which predate the reskin. Fix one by
 * darkening its text token, then delete its entry.
 */
export const KNOWN_FAILURES = new Set([
  'canvas light: --badge-success-text on --badge-success-bg',
  'canvas light: --badge-error-text on --badge-error-bg',
  'canvas light: --badge-purple-text on --badge-purple-bg',
  'canvas light: --badge-orange-text on --badge-orange-bg',
])

/** The declarations of the block that opens with `selector`, comments dropped and spaces folded. */
export function blockDeclarations(
  css: string,
  selector: string,
  file: string = GLOBALS
): Map<string, string> {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const fold = (text: string) => text.replace(/\s+/g, ' ').trim()
  let cursor = 0
  while (cursor < source.length) {
    const open = source.indexOf('{', cursor)
    if (open === -1) break
    const head = source.slice(cursor, open)
    const start = Math.max(head.lastIndexOf('}'), head.lastIndexOf('{'), head.lastIndexOf(';'))
    const close = source.indexOf('}', open)
    if (fold(head.slice(start + 1)) === selector) {
      const declarations = new Map<string, string>()
      for (const match of source.slice(open + 1, close).matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
        declarations.set(match[1], fold(match[2]))
      }
      return declarations
    }
    cursor = open + 1
  }
  throw new Error(`${file}: no block opens with \`${selector} {\``)
}

type Rgba = [number, number, number, number]

/** `#rgb`, `#rrggbb`, `#rrggbbaa` or `rgb(a)(r, g, b[, a])`; anything else is undefined. */
export function parseColour(value: string): Rgba | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value)
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1]
    const channel = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16)
    return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) / 255 : 1]
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(
    value
  )
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] ? Number(rgb[4]) : 1]
  return undefined
}

function luminance([r, g, b]: Rgba): number {
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** `top` painted over an opaque `bottom`. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3]
  return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1) as Rgba
}

export function contrast(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/** The text of every stylesheet a palette block lives in. */
export interface PaletteSheets {
  globals: string
  code: string
}

export interface Measurement {
  /** `block: --text on --surface`, the form {@link KNOWN_FAILURES} lists. */
  key: string
  ratio: number
  min: number
}

/**
 * Every measured pair with its ratio and floor. Throws when a token is undeclared or its value
 * isn't a readable colour, so a pair can never pass by not being measured.
 */
export function measurePairs(sheets: PaletteSheets, pairs: Pair[] = PAIRS): Measurement[] {
  const declarations = new Map(
    BLOCKS.map((block) => [
      block.name,
      block.file === CODE_CSS
        ? blockDeclarations(sheets.code, block.selector, CODE_CSS)
        : blockDeclarations(sheets.globals, block.selector),
    ])
  )
  const resolve = (blockName: string, token: string, seen = new Set<string>()): string => {
    const block = BLOCKS.find(({ name }) => name === blockName)
    const own = declarations.get(blockName)?.get(token)
    if (own === undefined) {
      if (block?.inherits) return resolve(block.inherits, token, seen)
      throw new Error(`${GLOBALS} ${blockName}: --${token} is not declared`)
    }
    const alias = /^var\(\s*--([\w-]+)\s*\)$/.exec(own)
    if (!alias) return own
    if (seen.has(alias[1])) throw new Error(`${GLOBALS} ${blockName}: --${token} is circular`)
    seen.add(alias[1])
    return resolve(blockName, alias[1], seen)
  }
  const colour = (blockName: string, token: string): Rgba => {
    const value = resolve(blockName, token)
    const parsed = parseColour(value)
    if (!parsed)
      throw new Error(`${GLOBALS} ${blockName}: --${token} is \`${value}\`, not a colour`)
    return parsed
  }
  /** A surface as drawn: a translucent one over the block's page. */
  const surfaceColour = (blockName: string, token: string): Rgba => {
    const parsed = colour(blockName, token)
    if (parsed[3] === 1) return parsed
    const page = colour(blockName, 'bg')
    if (page[3] !== 1) throw new Error(`${GLOBALS} ${blockName}: --bg must be opaque`)
    return over(parsed, page)
  }
  const measurements: Measurement[] = []
  for (const pair of pairs) {
    for (const block of pair.blocks) {
      for (const on of pair.on) {
        const surface = surfaceColour(block, on)
        measurements.push({
          key: `${block}: --${pair.text} on --${on}`,
          ratio: contrast(over(colour(block, pair.text), surface), surface),
          min: pair.min,
        })
      }
    }
  }
  return measurements
}

/** New pairs below their floor, and listed known failures that now pass. */
export function auditContrast(
  measurements: Measurement[],
  known: ReadonlySet<string> = KNOWN_FAILURES
): { failing: Measurement[]; fixed: string[] } {
  const below = measurements.filter(({ ratio, min }) => ratio + 1e-9 < min)
  const belowKeys = new Set(below.map(({ key }) => key))
  return {
    failing: below.filter(({ key }) => !known.has(key)),
    fixed: [...known].filter((key) => !belowKeys.has(key)),
  }
}

function main(): void {
  const { failing, fixed } = auditContrast(
    measurePairs({
      globals: readFileSync(path.join(ROOT, GLOBALS), 'utf8'),
      code: readFileSync(path.join(ROOT, CODE_CSS), 'utf8'),
    })
  )
  for (const { key, ratio, min } of failing) {
    console.error(`  ${key} is ${ratio.toFixed(2)}:1 (needs ${min}:1)`)
  }
  if (failing.length > 0) {
    console.error(
      `✗ ${failing.length} token pair(s) in ${GLOBALS} below WCAG AA: change the token in that block until the pair passes; never drop the pair or list it as known (.claude/rules/sim-styling.md "Color Tokens").`
    )
  }
  for (const key of fixed) console.error(`  ${key}`)
  if (fixed.length > 0) {
    console.error(
      `✗ ${fixed.length} known failure(s) now pass (or are no longer measured): delete them from KNOWN_FAILURES in scripts/check-token-contrast.ts.`
    )
  }
  if (failing.length > 0 || fixed.length > 0) process.exit(1)
  console.log(
    `✓ every measured token pair in ${GLOBALS} meets WCAG AA (${KNOWN_FAILURES.size} known)`
  )
}

if (import.meta.main) main()
