/**
 * Class strings and inline styles against the design tokens (`.claude/rules/sim-styling.md`).
 * Unless a rule says otherwise, it reads the app's UI modules (`UI_MODULE` in `core.ts`: `app/`
 * outside `app/api/`, `components/`, `ee/` outside a feature's server folders), the browser
 * extension (`apps/extension/src`) and the desktop app's own windows (`apps/desktop/src/renderer`),
 * which import the app's stylesheet and draw on the same tokens, outside tests.
 *
 * - `text-size-literal` (`.claude/rules/sim-styling.md` "Tailwind" 3): an `apps/sim` string or
 *   template literal sets type size with `text-[Npx]` where the documented text scale has a token
 *   for that size (`text-[13px]` → `text-control`). The literal also drops the token's line-height.
 *   Sizes the scale does not cover (display headings such as `text-[32px]`) are a design-system
 *   gap, not a rename, so they are not counted. Comments are not code and are not counted.
 * - `static-inline-style` (`sim-styling.md` "Tailwind" 1): a JSX `style={{ … }}` whose every
 *   property is a literal that is not a CSS variable, so the whole object could be classes. A
 *   style with any dynamic value, spread, computed key or custom property is left alone, and so is
 *   a file that renders without the Tailwind stylesheet (react-email templates, `next/og` images).
 * - `raw-colour` (`sim-styling.md` "Never", "Color Tokens"): a class token whose arbitrary value
 *   holds a raw colour (`bg-[#fff]`, `shadow-[0_1px_rgba(…)]`, `[color:#000]`) or that names
 *   Tailwind's stock palette (`text-gray-500`, `ring-blue-500/50`). Colours are tokens; a
 *   genuinely dynamic one (a brand fill) is an inline `style`, which this rule does not read.
 *   Also read in emcn's own source.
 * - `size-shorthand` (`sim-styling.md` "Type, spacing, radii, shadows"): one class string sets
 *   `h-X` and `w-X` to the same value under the same variants; that is `size-X`. `screen` and the
 *   viewport units differ per axis and are not counted. Read in every `apps/*` and `packages/*`
 *   module, tests included.
 * - `overlay-z-index`: a class string with `fixed` stacks with a raw `z-N`; a fixed layer competes
 *   with menus, dialogs and toasts, so it takes a `--z-*` layer token. In-flow `z-10` stacking
 *   inside a component is left alone.
 * - `hover-reveal` (`sim-styling.md` "States"): `hover-hover:group-hover…:` asks for the
 *   element itself to be hovered too, so a control hidden until its row is hovered never shows.
 *   The reveal is plain `group-hover/x:`.
 * - `hover-scale` (`sim-styling.md` "Tailwind" 4): a hover variant (`hover:`, `hover-hover:`,
 *   `group-hover…:`) that scales, translates or blurs. Hover feedback is a tint, not motion; `active:scale-`
 *   press feedback is not counted.
 * - `transition-all` (`sim-styling.md` "Tailwind" 4): the `transition-all` class, or the bare
 *   `transition` class (colours, opacity, shadow, transform and filter at once), under any
 *   variant. It animates whatever else changes on the element (a border width, a layout size, a
 *   colour set by another state), so a transition names its properties. A string that is just
 *   `'transition'` is a value (a prop or a CSS property name), not a class list. Read in UI modules, the
 *   shells, emcn's own source and the canvas renderer.
 * - `press-scale` (`sim-styling.md` "Tailwind" 4): a scale behind an `active:` variant outside
 *   emcn. Press feedback is emcn's `pressScaleClass` (97%, never while disabled, none under reduced
 *   motion), so every pressable control sinks the same way. Read in UI modules, the shells and the
 *   canvas renderer.
 * - `press-scale-bare` (`sim-styling.md` "Tailwind" 4): `pressScaleClass` on a bare control: in a
 *   class list (the arguments of one call such as `cn(…)`, one array, or one template) that also
 *   says `bg-transparent`, or on an emcn `Button` whose literal `variant` (or any branch of a
 *   conditional one) is `ghost` or `quiet` and whose class gives it no fill at rest. Only a filled
 *   control sinks when pressed; a bare one answers with its tint, as emcn's own `ghost` and `quiet`
 *   do. Read where `press-scale` reads.
 * - `raw-easing` (`sim-styling.md` "Tailwind" 5): the `ease-in` class, a class token whose
 *   arbitrary value holds a `cubic-bezier(` (`ease-[…]`, `[transition-timing-function:…]`), or a
 *   framer-motion `ease:` written as an array, a named curve, or a curve array the file declares
 *   itself (`const E = [0.4, 0, 0.2, 1]`; `ease: E`). Motion takes one of two curves,
 *   `--ease-out`/`EASE_OUT` and `--ease-in-out`/`EASE_IN_OUT`, so every surface moves alike;
 *   `ease-in` starts slow and makes a response feel late. A constant-speed `ease: 'linear'` (a
 *   loop) and plain CSS text in a string are not counted. Read in UI modules, the shells, emcn's
 *   own source and the canvas renderer.
 * - `arbitrary-radius-shadow` (`sim-styling.md` "Never"): a `rounded-[…]`
 *   or `shadow-[…]` whose value is a literal, not one `var(--…)` or `inherit`. Radii and shadows
 *   are tokens (`rounded-lg`, `rounded-card`, `shadow-kbd`). It owns the retired
 *   `shadow-[inset_0_-1px_0…]` line here; `check:source-text` reports that form everywhere else.
 * - `selection-colour` (`sim-styling.md` "Color Tokens"): a `selection:bg-[var(--x)]` naming any
 *   token but `--selection-muted`, or any `selection:text-…` ink override. Text selection is the one global `::selection` in globals.css
 *   (translucent, no ink override), so a second selection colour is deleted, not re-tokened. Read
 *   in UI modules, the shells and emcn's own source.
 * - `arbitrary-spacing` (`sim-styling.md` "Never"; ratcheted): a spacing or size utility with an
 *   arbitrary whole-pixel value (`gap-[8px]`, `w-[354px]`, `-mt-[2px]`, `max-h-[320px]`), or a rem
 *   value that is a whole number of pixels at 16px (`min-w-[4.5rem]`). Tailwind v4's spacing scale
 *   has a step for every multiple of 0.25 (4px per unit), so each whole-pixel value is a scale
 *   class (`w-[354px]` → `w-88.5`, `min-w-[4.5rem]` → `min-w-18`, `1px` → `px`); a fractional
 *   pixel (`px-[0.2rem]`) has no step and is left alone. Read in UI modules, the shells and
 *   emcn's own source.
 * - `negative-spacing` (`sim-styling.md` "Never"; ratcheted): the same whole-pixel value with its
 *   sign inside the brackets (`inset-[-15px]`, `mt-[-0.5rem]`). The sign goes before the utility
 *   and the value onto the scale (`-inset-3.75`, `-mt-2`), as `arbitrary-spacing` would have it.
 * - `inline-link` (`sim-styling.md` "Color Tokens"): a class token `underline`, at rest or behind
 *   a hover variant. An inline link is emcn's `textLinkClass` (a row's title link
 *   `titleLinkClass`), so every link in text looks and hovers the same. A descendant variant
 *   (`[&_a]:underline` in a markdown renderer, `[&::highlight(…)]:underline` on a find mark) and
 *   a `focus-visible:underline` focus mark are not counted. UI modules and the shells only.
 * - `stock-leading` (`sim-styling.md` "Type, spacing, radii, shadows"): Tailwind's stock
 *   `leading-tight|snug|normal|relaxed|loose`, a unitless `leading-[1.5]`, or a pixel value the
 *   scale names, in px or rem (`leading-[20px]`, `leading-[1.25rem]`: 20, 21, 22, 24 and 28px;
 *   `check:source-text` owns 18px). Line height is on the
 *   scale (`leading-4.5`, `leading-5`, `leading-5.25`, `leading-6`, `leading-7`, `leading-body`);
 *   `leading-none` (a glyph's box) is allowed. A mention chip that must scale with the heading it
 *   sits in keeps its unitless leading (`STOCK_LEADING_EXEMPT`). Read in UI modules, the shells
 *   and emcn's own source.
 * - `disclosure-chevron` (`.claude/rules/emcn-components.md` → `DisclosureChevron`): a JSX `Chevron*` icon
 *   with a `rotate-*` class, or a conditional choosing between two `Chevron*` icons (as components
 *   or as elements). Show/hide is emcn's `DisclosureChevron` (right while collapsed, down while
 *   open, one curve) or `DisclosureToggle`, so every expand gesture moves the same way. A menu
 *   trigger turning with its menu's open state (`group-data-[state=open]:rotate-180`, as emcn's
 *   `Combobox`) is not a disclosure and is allowed; so are the chevrons in
 *   `CHEVRON_NOT_DISCLOSURE`. UI modules and the shells only; emcn's own source is not read.
 * - `touch-size` (`.claude/rules/emcn-components.md` → touch targets): a `pointer-coarse:size-11`
 *   class, under any other variants in any order (an `after:`/`before:` one sizes an invisible hit
 *   area, not the box, and is allowed). emcn sizes its controls for touch itself: a labelled chip
 *   grows to 44px and an icon-only chip or button keeps its box and takes an invisible 44px hit
 *   area, so the `edge` offsets drawn for that box still line its glyph up. A call site growing
 *   the box again moves the glyph off the line and crowds its neighbours. Read in UI modules and
 *   the shells; emcn's own source is not read.
 * - `composer-frame` (`sim-styling.md` "The sanctioned forms" → Chat composer): the
 *   `rounded-composer` radius outside the shared composer shell (`apps/sim/components/chat/composer/`).
 *   A chat composer or the Search field renders `ComposerFrame`, so every one has the same surface,
 *   drop overlay and click-to-focus; a second hand-rolled frame drifts from it.
 * - `scrim-colour` (`sim-styling.md` "Type, spacing, radii, shadows"): `bg-black` or
 *   `bg-black/N`. A dimmed backdrop is `bg-[var(--scrim)]` (`--scrim-media` behind a photo). The
 *   workflow canvas (`/w/[workflowId]/`) keeps its own palette and is not read. Read in UI
 *   modules, the shells and emcn's own source.
 */
import {
  attributeExpression,
  attributeNamed,
  type Check,
  classTokens,
  jsxAttributeName,
  jsxElementName,
  lineOf,
  type Node,
  propertyKeyName,
  type RuleSet,
  stringChunks,
  stringValue,
  unwrap,
  utilityOf,
  variantPrefixOf,
  type Violation as SourceViolation,
  walk,
} from './core'

const FIXES = {
  'text-size-literal':
    'Replace the literal with the token named on each line; type size is always a named token (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'static-inline-style':
    'Every value in this style object is static: replace it with Tailwind classes (on an SVG element, its presentation attribute, e.g. `stopColor=`). Inline `style` is only for a genuinely dynamic value or a CSS variable (.claude/rules/sim-styling.md "Tailwind" 1).',
  'raw-colour':
    'Use a colour token (`text-[var(--text-muted)]`, `bg-[var(--surface-tint)]`, `border-[var(--border)]`, …) from apps/sim/app/_styles/globals.css; a genuinely dynamic colour (a brand fill) goes in `style` (.claude/rules/sim-styling.md "Color Tokens").',
  'size-shorthand':
    'Equal height and width is one `size-*` class: `h-4 w-4` → `size-4`, `h-full w-full` → `size-full` (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'overlay-z-index':
    'A fixed layer stacks against menus, dialogs and toasts, so it takes a layer token: `z-[var(--z-dropdown)]`, `z-[var(--z-modal)]`, `z-[var(--z-popover)]`, `z-[var(--z-toast)]`, … (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'hover-reveal':
    'Reveal on the row\'s hover with plain `group-hover/x:` (and `group-focus-within/x:`); `hover-hover:group-hover…` also needs the hidden element itself hovered, so it never shows (.claude/rules/sim-styling.md "States").',
  'hover-scale':
    'Hover feedback is the `--surface-hover` tint with `transition-colors`; drop the hover scale, translate or blur (.claude/rules/sim-styling.md "Tailwind" 4).',
  'transition-all':
    'Name the properties that change (never `transition-all` or a bare `transition`): `transition-colors`, `transition-opacity`, `transition-[opacity,scale]` (Tailwind v4 `scale-*`/`translate-*` write `scale`/`translate`, not `transform`). `transition-all` also animates a border width or a layout size that should jump (.claude/rules/sim-styling.md "Tailwind" 4).',
  'raw-easing':
    'Use `ease-out` / `EASE_OUT` for a surface entering or leaving, `ease-in-out` / `EASE_IN_OUT` for something moving on screen; never a literal curve or `ease-in` (.claude/rules/sim-styling.md "Tailwind" 5).',
  'press-scale':
    'Use `pressScaleClass` from `@sim/emcn` (with `scale` in the transition list), or a `Chip`/`Button` variant that already takes it; a bare or full-width control answers a press with its tint (.claude/rules/sim-styling.md "Tailwind" 4).',
  'press-scale-bare':
    'Drop `pressScaleClass` (and `scale` from the transition list): a bare control (`bg-transparent`, a `ghost` or `quiet` Button) answers a press with its tint; only a filled control sinks (.claude/rules/sim-styling.md "Tailwind" 4).',
  'selection-colour':
    'Delete the selection override: text selection is the global `::selection` (`--selection-muted`, no ink override) in apps/sim/app/_styles/globals.css, the same on every surface (.claude/rules/sim-styling.md "Color Tokens").',
  'arbitrary-spacing':
    'Use the spacing scale: a step is 4px, so `N` px is `N / 4` (`gap-[8px]` → `gap-2`, `w-[354px]` → `w-88.5`, `h-[1px]` → `h-px`). An arbitrary value is for a token or a calc (`w-[var(--sidebar-width)]`), never a pixel literal (.claude/rules/sim-styling.md "Never").',
  'negative-spacing':
    'Put the sign before the utility and use the spacing scale: `inset-[-15px]` → `-inset-3.75`, `left-[-1px]` → `-left-px`, `mt-[-0.5rem]` → `-mt-2` (.claude/rules/sim-styling.md "Never").',
  'inline-link':
    'Use `textLinkClass` from `@sim/emcn` for a link in text (blue, underlined on hover, the outset focus ring), or `titleLinkClass` for a row\'s title that opens its page (.claude/rules/sim-styling.md "Color Tokens").',
  'stock-leading':
    'Use the line-height scale: `leading-4.5` (12px captions, 18px), `leading-5` (20px), `leading-5.25` (21px), `leading-6` (24px), `leading-7` (28px), `leading-body` (14px prose, 22px); `leading-none` for a glyph box (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'touch-size':
    'Delete the class: emcn Chip and the icon Button sizes already reach 44px on a touch phone (an icon-only one through an invisible hit area, so its visible box and `edge` alignment stay). A control that needs room kept clear around it takes a margin (.claude/rules/emcn-components.md → touch targets).',
  'composer-frame':
    'Render `ComposerFrame` from `@/components/chat/composer` (with `ComposerTextarea` or `PromptEditor`, and `ComposerToolbar`) instead of a hand-rolled `rounded-composer` frame (.claude/rules/sim-styling.md "The sanctioned forms" → Chat composer).',
  'scrim-colour':
    'A backdrop dims with `bg-[var(--scrim)]` (`bg-[var(--scrim-media)]` behind a photo or video), never a raw `bg-black/…` (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
  'disclosure-chevron':
    'Render `<DisclosureChevron expanded={open} />` from `@sim/emcn` (a muted show/hide label is `DisclosureToggle`; a chip takes it as `rightAdornment`): it points right while collapsed and turns down on the shared curve. Never rotate or swap chevrons by hand (.claude/rules/emcn-components.md → `DisclosureChevron`).',
  'arbitrary-radius-shadow':
    'Use a radius or shadow token (`rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-card`, `rounded-2xl`; `shadow-subtle`, `shadow-medium`, `shadow-overlay`, `shadow-kbd`, …), or `rounded-[inherit]` / one `var(--…)` (.claude/rules/sim-styling.md "Type, spacing, radii, shadows").',
}

type StylingRule = keyof typeof FIXES
type Violation = SourceViolation<StylingRule>

/** A type-size arbitrary value, alone or behind variants (`md:`, `!`). Colors and vars don't match. */
const TEXT_SIZE_LITERAL = /(?:^|[\s'"`:!{(])text-\[(\d+(?:\.\d+)?)px\]/g

/**
 * The documented scale (`sim-styling.md` "Type, spacing, radii, shadows"), from the `@theme` block
 * in globals.css.
 */
const TEXT_SIZE_TOKENS: Record<string, string> = {
  '10': 'text-micro',
  '11': 'text-xs',
  '12': 'text-caption',
  '13': 'text-control',
  '14': 'text-sm',
  '16': 'text-md',
  '18': 'text-lg',
  '24': 'text-2xl',
}

/** Imports that mean the file renders without the app stylesheet, so inline style is the only option. */
const NO_TAILWIND_RENDERERS = /^(?:@react-email\/|next\/og$)/

function findTextSizeLiterals(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const match of text.matchAll(TEXT_SIZE_LITERAL)) {
      const size = String(Number(match[1]))
      const token = TEXT_SIZE_TOKENS[size]
      if (!token) continue
      const linesBefore = text.slice(0, match.index).split('\n').length - 1
      violations.push({
        rule: 'text-size-literal',
        file,
        line: line + linesBefore,
        detail: `text-[${match[1]}px] → ${token}`,
      })
    }
  }
  return violations
}

/** A value that is the same on every render and is not a CSS variable reference. */
function isStaticNonVariableValue(node: Node): boolean {
  if (node.type === 'NumericLiteral' || node.type === 'BooleanLiteral') return true
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    (node.argument as Node).type === 'NumericLiteral'
  ) {
    return true
  }
  const text = stringValue(node)
  return text !== undefined && !text.includes('var(')
}

function isFullyStaticStyle(object: Node): boolean {
  const properties = object.properties as Node[]
  if (properties.length === 0) return false
  return properties.every((property) => {
    if (property.type !== 'ObjectProperty') return false
    const name = propertyKeyName(property)
    if (name === undefined || name.startsWith('--')) return false
    const value = unwrap(property.value as Node)
    return value !== undefined && isStaticNonVariableValue(value)
  })
}

function findStaticInlineStyles(file: string, program: Node): Violation[] {
  const rendersWithoutTailwind = (program.body as Node[]).some(
    (statement) =>
      statement.type === 'ImportDeclaration' &&
      NO_TAILWIND_RENDERERS.test(stringValue(statement.source) ?? '')
  )
  if (rendersWithoutTailwind) return []
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'JSXAttribute') return
    const name = node.name as Node
    if (name.type !== 'JSXIdentifier' || name.name !== 'style') return
    const value = node.value as Node | null
    if (value?.type !== 'JSXExpressionContainer') return
    const expression = unwrap(value.expression as Node)
    if (expression?.type === 'ObjectExpression' && isFullyStaticStyle(expression)) {
      violations.push({ rule: 'static-inline-style', file, line: lineOf(node), detail: 'style' })
    }
  })
  return violations
}

/** A raw colour inside an arbitrary value: `bg-[#fff]`, `shadow-[0_1px_rgba(0,0,0,.1)]`, `[color:#fff]`. */
const ARBITRARY_COLOUR =
  /^(?:[a-z-]+-)?\[[^\]]*(?:#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])|\b(?:rgba?|hsla?|oklch|oklab)\()/

/** A colour utility on Tailwind's stock palette: `text-gray-500`, `ring-blue-500/50`. */
const PALETTE_COLOUR =
  /^(?:bg|text|border(?:-[trblxyse])?|fill|stroke|ring|ring-offset|outline|divide|decoration|placeholder|caret|accent|from|via|to|shadow)-(?:gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}(?:\/\S+)?$/

/**
 * Values whose `h-*` and `w-*` are the same length, so `size-*` says it once. `screen` and the
 * viewport units differ per axis (`h-screen` is 100vh, `w-screen` 100vw) and are left alone.
 */
const SIZE_VALUE = /^(?:\d+(?:\.\d+)?|\d+\/\d+|full|auto|px|fit|min|max|\[[^\]]+\])$/

const RAW_Z_INDEX = /^-?z-(?:\d+|\[\d+\])$/

function findRawColours(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      const utility = utilityOf(token)
      if (ARBITRARY_COLOUR.test(utility) || PALETTE_COLOUR.test(utility)) {
        violations.push({ rule: 'raw-colour', file, line: tokenLine, detail: token })
      }
    }
  }
  return violations
}

function findSizePairs(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    const heights = new Map<string, { token: string; line: number; size: string }>()
    const widths = new Map<string, string>()
    for (const entry of classTokens(text, line)) {
      const match = /^([hw])-(.+)$/.exec(utilityOf(entry.token))
      if (!match || !SIZE_VALUE.test(match[2])) continue
      const prefix = variantPrefixOf(entry.token)
      const important = /^!|!$/.test(entry.token.slice(prefix.length)) ? '!' : ''
      const size = `${prefix}size-${match[2]}${important}`
      if (match[1] === 'h') heights.set(size, { ...entry, size })
      else widths.set(size, entry.token)
    }
    for (const [size, height] of heights) {
      const width = widths.get(size)
      if (width === undefined) continue
      violations.push({
        rule: 'size-shorthand',
        file,
        line: height.line,
        detail: `${height.token} ${width} → ${height.size}`,
      })
    }
  }
  return violations
}

/**
 * A raw `z-N` in a class list that also says `fixed`: one string, or every string of one
 * `className` attribute, so `cn('fixed inset-0', 'z-50')` counts as one list.
 */
function findOverlayZIndexes(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  const seen = new Set<string>()
  const check = (chunks: Array<{ text: string; line: number }>) => {
    const tokens = chunks.flatMap(({ text, line }) => classTokens(text, line))
    if (!tokens.some(({ token }) => utilityOf(token) === 'fixed')) return
    for (const { token, line } of tokens) {
      const key = `${line}:${token}`
      if (!RAW_Z_INDEX.test(utilityOf(token)) || seen.has(key)) continue
      seen.add(key)
      violations.push({ rule: 'overlay-z-index', file, line, detail: token })
    }
  }
  walk(program, (node) => {
    if (node.type === 'JSXAttribute' && jsxAttributeName(node) === 'className') {
      check(stringChunks(node))
    }
  })
  for (const chunk of stringChunks(program)) check([chunk])
  return violations.sort((a, b) => a.line - b.line)
}

const HOVER_VARIANT = /(?:^|:)(?:hover|hover-hover|group-hover(?:\/[\w-]+)?):/

const HOVER_MOTION = /^-?(?:scale(?:-[xy])?|translate-[xy]|blur)-/

const ARBITRARY_RADIUS_SHADOW =
  /^(?:rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee))?|shadow)-\[(.+)\]$/

/** Spacing and size utilities: padding, margin, gap, space, inset and the box dimensions. */
const ARBITRARY_SPACING =
  /^-?(?:[pm][trblxyse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|start|end|size|(?:min-|max-)?[wh]|basis|scroll-[pm][trblxyse]?)-\[(-?)(\d*\.?\d+)(px|rem)\]$/

/** The scale class for an arbitrary pixel value: `w-[354px]` → `w-88.5`, `h-[1px]` → `h-px`. */
function spacingStep(utility: string, pixels: string): string {
  const step = Number(pixels) / 4
  return utility.replace(/\[[^\]]+\]$/, step === 0.25 ? 'px' : String(step))
}

/**
 * Spacing and size utilities set to a whole-pixel literal (`Npx`, or `Nrem` at 16px), each with
 * its scale class. A sign inside the brackets (`inset-[-15px]`) is `negative-spacing`, whose
 * class carries the sign in front (`-inset-3.75`).
 */
function findArbitrarySpacing(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      const utility = utilityOf(token)
      const match = ARBITRARY_SPACING.exec(utility)
      if (!match) continue
      const [, innerSign, value, unit] = match
      const pixels = String(Number(value) * (unit === 'rem' ? 16 : 1))
      // A fractional pixel (`px-[0.2rem]` is 3.2px) has no step on the scale.
      if (!Number.isInteger(Number(pixels))) continue
      const negative = utility.startsWith('-') !== (innerSign === '-')
      const unsigned = utility.replace(/^-/, '')
      const sign = negative && Number(pixels) !== 0 ? '-' : ''
      violations.push({
        rule: innerSign ? 'negative-spacing' : 'arbitrary-spacing',
        file,
        line: tokenLine,
        detail: `${token} → ${variantPrefixOf(token)}${sign}${spacingStep(unsigned, pixels)}${token.endsWith('!') ? '!' : ''}`,
      })
    }
  }
  return violations
}

const SELECTION_VARIANT = /(?:^|:)selection:/

const SELECTION_FILL = /^bg-\[var\(--([\w-]+)\)\]$/

/**
 * A `selection:` fill naming a token other than the shared `--selection-muted`, or any
 * `selection:text-…` (the global selection keeps the text's own ink).
 */
function findSelectionColours(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      if (!SELECTION_VARIANT.test(variantPrefixOf(token))) continue
      const utility = utilityOf(token)
      const name = SELECTION_FILL.exec(utility)?.[1]
      if ((name && name !== 'selection-muted') || utility.startsWith('text-')) {
        violations.push({ rule: 'selection-colour', file, line: tokenLine, detail: token })
      }
    }
  }
  return violations
}

/** Class-string tokens of a UI module: `hover-reveal`, `hover-scale`, `arbitrary-radius-shadow`. */
function findClassTokenRules(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      if (token.includes('hover-hover:group-hover')) {
        violations.push({ rule: 'hover-reveal', file, line: tokenLine, detail: token })
      }
      const utility = utilityOf(token)
      if (HOVER_VARIANT.test(variantPrefixOf(token)) && HOVER_MOTION.test(utility)) {
        violations.push({ rule: 'hover-scale', file, line: tokenLine, detail: token })
      }
      const value = ARBITRARY_RADIUS_SHADOW.exec(utility)?.[1]
      if (value && value !== 'inherit' && !/^var\(--[\w-]+\)$/.test(value)) {
        violations.push({ rule: 'arbitrary-radius-shadow', file, line: tokenLine, detail: token })
      }
    }
  }
  return violations
}

/** Variants that leave a token on the element itself at rest or on hover: none, or only hovers. */
const AT_REST_OR_HOVER = /^(?:(?:hover|hover-hover|group-hover(?:\/[\w-]+)?):)*$/

const STOCK_LEADING = /^leading-(?:tight|snug|normal|relaxed|loose|\[\d*\.?\d+\])$/

/**
 * Pixel line heights the scale names: `leading-[20px]` and `leading-[1.25rem]` are `leading-5`. `leading-[18px]` is
 * `check:source-text`'s, everywhere, so a line fails one audit, not two.
 */
const SCALE_LEADING_PIXELS = new Set(['20', '21', '22', '24', '28'])

const isOffScaleLeading = (token: string) => {
  const utility = utilityOf(token)
  const [, value, unit] = /^leading-\[(\d*\.?\d+)(px|rem)\]$/.exec(utility) ?? []
  const pixels = value === undefined ? undefined : String(Number(value) * (unit === 'rem' ? 16 : 1))
  return STOCK_LEADING.test(utility) || (pixels !== undefined && SCALE_LEADING_PIXELS.has(pixels))
}

/** An inline mention chip in the rich markdown editor sizes with the heading or paragraph it sits in. */
const STOCK_LEADING_EXEMPT = new Set([
  'apps/sim/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/mention/mention-chip.tsx',
])

const RAW_SCRIM = /^bg-black(?:\/\S+)?$/

/** The shared composer shell, the one home of the composer's frame. */
const COMPOSER_SHELL = /^apps\/sim\/components\/chat\/composer\//

/** A coarse-pointer variant, alone or among others: `pointer-coarse:`, `max-md:pointer-coarse:`. */
const COARSE_POINTER_VARIANT = /(?:^|:)pointer-coarse:/
/** An invisible `::before`/`::after` hit area, which is how a control reaches 44px without growing. */
const PSEUDO_ELEMENT_VARIANT = /(?:^|:)(?:after|before):/

const CHEVRON = /^Chevron(?:Down|Right|Up|Left)$/

/** A rotation behind a Radix open-state variant: a menu trigger following its menu, not a disclosure. */
const MENU_STATE_VARIANT = /data-\[state=open\]:/

/** Chevrons that point somewhere other than at content they show. */
const CHEVRON_NOT_DISCLOSURE = new Set([
  // The canvas-mode menu opens above its trigger; the chevron turns toward it while open.
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/workflow-controls/workflow-controls.tsx',
  // The terminal's show/hide button points the way the panel will move.
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/terminal/components/toggle-button/toggle-button.tsx',
])

/** The chevron a JSX element or a bare component reference names, if it names one. */
function chevronName(node: Node | undefined): string | undefined {
  const current = unwrap(node)
  if (!current) return undefined
  const name =
    current.type === 'JSXElement'
      ? jsxElementName(current)
      : current.type === 'Identifier'
        ? (current.name as string)
        : undefined
  return name && CHEVRON.test(name) ? name : undefined
}

/** A `Chevron*` turned by a `rotate-*` class, or an open state swapping one chevron for another. */
function findDisclosureChevrons(file: string, program: Node): Violation[] {
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type === 'JSXElement') {
      const name = chevronName(node)
      const attribute = name ? attributeNamed(node, 'className') : undefined
      if (!name || !attribute) return
      for (const { text, line } of stringChunks(attribute)) {
        for (const { token, line: tokenLine } of classTokens(text, line)) {
          if (!/^-?rotate-/.test(utilityOf(token))) continue
          if (MENU_STATE_VARIANT.test(variantPrefixOf(token))) continue
          violations.push({
            rule: 'disclosure-chevron',
            file,
            line: tokenLine,
            detail: `${name} ${token}`,
          })
        }
      }
      return
    }
    if (node.type !== 'ConditionalExpression') return
    const consequent = chevronName(node.consequent as Node)
    const alternate = chevronName(node.alternate as Node)
    if (consequent && alternate && consequent !== alternate) {
      violations.push({
        rule: 'disclosure-chevron',
        file,
        line: lineOf(node),
        detail: `${consequent} / ${alternate}`,
      })
    }
  })
  return violations
}

/** Every class token of a file that `matches`, reported under one rule. */
function findTokens(
  file: string,
  program: Node,
  rule: StylingRule,
  matches: (token: string, text: string) => boolean
): Violation[] {
  const violations: Violation[] = []
  for (const { text, line } of stringChunks(program)) {
    for (const { token, line: tokenLine } of classTokens(text, line)) {
      if (matches(token, text)) violations.push({ rule, file, line: tokenLine, detail: token })
    }
  }
  return violations
}

/** A lone `'underline'` string is a value (a `variant`, an email's `textDecoration`), not a class list. */
const isLinkUnderline = (token: string, text: string) =>
  text.trim() !== 'underline' &&
  utilityOf(token) === 'underline' &&
  AT_REST_OR_HOVER.test(variantPrefixOf(token))

/** The canvas renderer: app UI drawn from a package, held to the motion rules. */
const RENDERER_MODULE = /^packages\/workflow-renderer\/src\//

/** A scale utility, negative or per axis: `scale-97`, `-scale-x-100`, `scale-[0.96]`. */
const SCALE_UTILITY = /^-?scale-/

/** A variant chain that applies while pressed: `active:`, `motion-safe:active:not-disabled:`. */
const PRESS_VARIANT = /(?:^|:)active:/

/** An arbitrary value holding a literal curve: `ease-[cubic-bezier(…)]`, `[transition-timing-function:cubic-bezier(…)]`. */
const ARBITRARY_CURVE = /\[[^\]]*cubic-bezier\(/

const isRawEasingClass = (token: string) => {
  const utility = utilityOf(token)
  return utility === 'ease-in' || ARBITRARY_CURVE.test(utility)
}

/**
 * A framer-motion `ease:` written as a curve array or a named curve instead of a shared constant,
 * or bound to a curve array the file declares itself (`const E = [0.4, 0, 0.2, 1]`; `ease: E`).
 */
function findRawFramerEases(file: string, program: Node): Violation[] {
  const localCurves = new Set<string>()
  walk(program, (node) => {
    const id = node.id as Node | undefined
    if (
      node.type === 'VariableDeclarator' &&
      id?.type === 'Identifier' &&
      unwrap(node.init as Node)?.type === 'ArrayExpression'
    ) {
      localCurves.add(id.name as string)
    }
  })
  const violations: Violation[] = []
  walk(program, (node) => {
    if (node.type !== 'ObjectProperty' || propertyKeyName(node) !== 'ease') return
    const value = unwrap(node.value as Node)
    if (value?.type === 'Identifier' && localCurves.has(value.name as string)) {
      violations.push({
        rule: 'raw-easing',
        file,
        line: lineOf(node),
        detail: `ease: ${value.name}`,
      })
      return
    }
    const name = stringValue(value)
    if (value?.type !== 'ArrayExpression' && (name === undefined || name === 'linear')) return
    const detail = name === undefined ? 'ease: […]' : `ease: '${name}'`
    violations.push({ rule: 'raw-easing', file, line: lineOf(node), detail })
  })
  return violations
}

const PRESS_SCALE_CLASS = 'pressScaleClass'

/** The emcn `Button` variants that draw no fill of their own. */
const BARE_BUTTON_VARIANTS = new Set(['ghost', 'quiet'])

/** `pressScaleClass` as the value itself or one outcome of `a && b` / `a ? b : c`. */
function yieldsPressScale(node: Node | undefined): boolean {
  const current = unwrap(node)
  if (!current) return false
  if (current.type === 'Identifier') return current.name === PRESS_SCALE_CLASS
  if (current.type === 'LogicalExpression') return yieldsPressScale(current.right as Node)
  if (current.type === 'ConditionalExpression') {
    return (
      yieldsPressScale(current.consequent as Node) || yieldsPressScale(current.alternate as Node)
    )
  }
  return false
}

/** The class tokens of a class list that apply at rest, with no variant. */
function restingUtilities(container: Node): string[] {
  return stringChunks(container)
    .flatMap(({ text, line }) => classTokens(text, line))
    .filter(({ token }) => variantPrefixOf(token) === '')
    .map(({ token }) => utilityOf(token))
}

/** The literal values a `variant` can take: a string, or each literal branch of a conditional. */
function variantOutcomes(node: Node | undefined): string[] {
  const current = unwrap(node)
  if (!current) return []
  if (current.type === 'ConditionalExpression') {
    return [
      ...variantOutcomes(current.consequent as Node),
      ...variantOutcomes(current.alternate as Node),
    ]
  }
  if (current.type === 'LogicalExpression') {
    return [...variantOutcomes(current.left as Node), ...variantOutcomes(current.right as Node)]
  }
  const text = stringValue(current)
  return text === undefined ? [] : [text]
}

/**
 * `pressScaleClass` on a bare control: beside `bg-transparent` in one class list, or on a `ghost`
 * or `quiet` Button whose class sets no fill at rest (a tinted close button keeps its press).
 */
function findBarePressScales(file: string, program: Node): Violation[] {
  const violations = new Map<number, Violation>()
  const flag = (line: number, detail: string) => {
    if (!violations.has(line)) {
      violations.set(line, { rule: 'press-scale-bare', file, line, detail })
    }
  }
  walk(program, (node) => {
    const members =
      node.type === 'CallExpression'
        ? (node.arguments as Node[])
        : node.type === 'ArrayExpression'
          ? (node.elements as Node[])
          : node.type === 'TemplateLiteral'
            ? (node.expressions as Node[])
            : undefined
    const press = members?.find(yieldsPressScale)
    if (press && restingUtilities(node).includes('bg-transparent')) {
      flag(lineOf(press), 'pressScaleClass with bg-transparent')
      return
    }
    if (node.type !== 'JSXElement' || jsxElementName(node) !== 'Button') return
    const className = attributeNamed(node, 'className')
    let pressLine: number | undefined
    walk(className, (part) => {
      if (
        pressLine === undefined &&
        part.type === 'Identifier' &&
        part.name === PRESS_SCALE_CLASS
      ) {
        pressLine = lineOf(part)
      }
    })
    if (pressLine === undefined || !className) return
    const variant = attributeExpression(attributeNamed(node, 'variant'))
    const bare = variantOutcomes(variant).find((outcome) => BARE_BUTTON_VARIANTS.has(outcome))
    if (!bare) return
    const filled = restingUtilities(className).some(
      (utility) =>
        utility.startsWith('bg-') && utility !== 'bg-transparent' && utility !== 'bg-none'
    )
    if (!filled) flag(pressLine, `Button variant '${bare}' with pressScaleClass`)
  })
  return [...violations.values()].sort((a, b) => a.line - b.line)
}

const CHECKS: Array<Check<StylingRule>> = [
  {
    wants: (f) => (f.inSim || f.shell) && !f.test && /text-\[\d/.test(f.source),
    find: (f, program) => findTextSizeLiterals(f.path, program),
  },
  {
    wants: (f) => (f.inSim || f.shell) && !f.test && f.tsx && /\bstyle\s*=\s*\{/.test(f.source),
    find: (f, program) => findStaticInlineStyles(f.path, program),
  },
  {
    wants: (f) =>
      (f.styled || f.chrome) &&
      /\[[^\]]*(?:#|rgb|hsl|okl)|-(?:gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d/.test(
        f.source
      ),
    find: (f, program) => findRawColours(f.path, program),
  },
  {
    wants: (f) => /\bh-/.test(f.source) && /\bw-/.test(f.source),
    find: (f, program) => findSizePairs(f.path, program),
  },
  {
    wants: (f) => f.styled && /\bfixed\b/.test(f.source) && /\bz-/.test(f.source),
    find: (f, program) => findOverlayZIndexes(f.path, program),
  },
  {
    wants: (f) => f.styled && /hover[:/]|rounded-(?:[a-z]+-)?\[|shadow-\[/.test(f.source),
    find: (f, program) => findClassTokenRules(f.path, program),
  },
  {
    wants: (f) => (f.styled || f.chrome) && f.source.includes('selection:'),
    find: (f, program) => findSelectionColours(f.path, program),
  },
  {
    wants: (f) => (f.styled || f.chrome) && /-\[-?\d*\.?\d+(?:px|rem)\]/.test(f.source),
    find: (f, program) => findArbitrarySpacing(f.path, program),
  },
  {
    wants: (f) => f.styled && /\bunderline\b/.test(f.source),
    find: (f, program) => findTokens(f.path, program, 'inline-link', isLinkUnderline),
  },
  {
    wants: (f) =>
      (f.styled || f.chrome) &&
      !STOCK_LEADING_EXEMPT.has(f.path) &&
      /leading-(?:tight|snug|normal|relaxed|loose|\[\d*\.?\d)/.test(f.source),
    find: (f, program) => findTokens(f.path, program, 'stock-leading', isOffScaleLeading),
  },
  {
    wants: (f) =>
      f.styled &&
      f.tsx &&
      !CHEVRON_NOT_DISCLOSURE.has(f.path) &&
      /\bChevron(?:Down|Right|Up|Left)\b/.test(f.source),
    find: (f, program) => findDisclosureChevrons(f.path, program),
  },
  {
    wants: (f) => f.styled && !COMPOSER_SHELL.test(f.path) && f.source.includes('rounded-composer'),
    find: (f, program) =>
      findTokens(
        f.path,
        program,
        'composer-frame',
        (token) => utilityOf(token) === 'rounded-composer'
      ),
  },
  {
    wants: (f) => f.styled && f.source.includes('pointer-coarse:') && /\bsize-11\b/.test(f.source),
    find: (f, program) =>
      findTokens(
        f.path,
        program,
        'touch-size',
        (token) =>
          utilityOf(token) === 'size-11' &&
          COARSE_POINTER_VARIANT.test(variantPrefixOf(token)) &&
          !PSEUDO_ELEMENT_VARIANT.test(variantPrefixOf(token))
      ),
  },
  {
    wants: (f) =>
      (f.styled || f.chrome) &&
      !f.path.includes('/w/[workflowId]/') &&
      /\bbg-black\b/.test(f.source),
    find: (f, program) =>
      findTokens(f.path, program, 'scrim-colour', (token) => RAW_SCRIM.test(utilityOf(token))),
  },
  {
    wants: (f) =>
      (f.styled || f.chrome || (RENDERER_MODULE.test(f.path) && !f.test)) &&
      /\btransition(?:-all)?\b(?!-)/.test(f.source),
    find: (f, program) =>
      findTokens(
        f.path,
        program,
        'transition-all',
        (token, text) =>
          utilityOf(token) === 'transition-all' ||
          (utilityOf(token) === 'transition' && text.trim() !== 'transition')
      ),
  },
  {
    wants: (f) =>
      (f.styled || f.chrome || (RENDERER_MODULE.test(f.path) && !f.test)) &&
      /\bease-in\b|cubic-bezier\(|\bease\s*:/.test(f.source),
    find: (f, program) => [
      ...findTokens(f.path, program, 'raw-easing', isRawEasingClass),
      ...findRawFramerEases(f.path, program),
    ],
  },
  {
    wants: (f) =>
      (f.styled || (RENDERER_MODULE.test(f.path) && !f.test)) && f.source.includes('active:'),
    find: (f, program) =>
      findTokens(
        f.path,
        program,
        'press-scale',
        (token) =>
          PRESS_VARIANT.test(variantPrefixOf(token)) && SCALE_UTILITY.test(utilityOf(token))
      ),
  },
  {
    wants: (f) =>
      (f.styled || (RENDERER_MODULE.test(f.path) && !f.test)) &&
      f.source.includes(PRESS_SCALE_CLASS),
    find: (f, program) => findBarePressScales(f.path, program),
  },
]

export const STYLING: RuleSet<StylingRule> = { fixes: FIXES, checks: CHECKS }
