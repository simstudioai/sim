#!/usr/bin/env bun
/**
 * Fails when code uses a class or CSS custom property that the platform styles do not define.
 *
 * The type scale has no `text-small` (13px) or `text-base` (15px) and stops at `text-2xl` (Tailwind's
 * stock `text-xl` and `text-3xl` … `text-9xl` still emit CSS, off the scale), there is no card
 * shadow, and
 * `globals.css` declares none of the shadcn-style colour tokens (`--background`,
 * `--muted-foreground`, …), the cyan/pink/teal badge families or the other names listed here.
 * None of them fails a build when it is used: a Tailwind class whose theme key does not exist
 * emits no CSS, and a `var(--undefined)` resolves to nothing, so the element silently loses its
 * size, colour or shadow. Code written against an older branch or copied from one ships that way.
 *
 * Five rules, over every `apps/*` and `packages/*` source and stylesheet, tracked or new, except
 * the docs site (`apps/docs`, which keeps its own scale):
 * - `deleted-class`: a class from {@link DELETED_CLASSES}, with or without variants (`md:text-base`),
 *   comments included, or a colour utility built from a deleted `--color-*` theme token
 *   (`bg-muted/50`, `text-muted-foreground`) outside a comment line (prose reads like one), which
 *   Tailwind only generates while the token exists.
 * - `deleted-token`: a read (`var(--x)`, `bg-(--x)`) of a custom property from
 *   {@link DELETED_TOKENS}, comments included. A file that declares the property itself
 *   (`--text-small: 13px`) scopes its own copy and is not counted.
 * - `canvas-token`: a read of a canvas-palette name ({@link CANVAS_TOKEN_HINTS}: `--text-secondary`,
 *   `--text-body`, `--brand-accent`, …) outside the workflow canvas and the packages that draw it
 *   ({@link CANVAS_PATHS}). App code uses the replacement each one names
 *   (`.claude/rules/sim-styling.md` → "Color Tokens").
 * - `unread-token`: a custom property a stylesheet declares (`--x: …` outside an `@theme` block)
 *   that nothing reads: no `var(--x)`, `bg-(--x)` or `getPropertyValue('--x')` in any source or
 *   stylesheet. A dead token reads as part of the palette, so the next change copies or restyles it
 *   for nothing, and a token renamed in only one place leaves this half behind. `@theme` tokens
 *   generate Tailwind utilities and are not read by `var()`, so they are not counted. Delete the
 *   declaration in every theme (light and dark) it appears in.
 * - `undeclared-token`: the reverse, a read (`var(--x)`, `bg-(--x)`) of a custom property that no
 *   source or stylesheet declares: no `--x:` (a stylesheet, an `@theme` block, a Tailwind
 *   `[--x:…]` class), no `'--x'` string (a style key, `setProperty('--x', …)`), and no template
 *   that builds the name (`` `--lane-${i}` `` covers `--lane-…`). A deny-list only catches the
 *   names it lists; this catches a typo (`var(--text-mutd)`) or half a rename. A read with a
 *   fallback (`var(--x, 0px)`) is meant to work unset, and none of these is counted either:
 *   Radix's `--radix-*` and Tailwind's internal `--tw-*` properties (set at runtime), React Flow's
 *   `--xy-*` properties (its stylesheet declares them), and the exact names the installed
 *   Tailwind's default theme declares (`--spacing`, `--color-red-500`, `--font-mono`; read from
 *   `tailwindcss/theme.css`, so `--text-mutd` is still caught).
 *
 * A comment that names a deleted class or token points the next reader at it, so `deleted-class`
 * (its class list), `deleted-token` and `canvas-token` read comments; say what changed in the commit
 * instead.
 *
 * Fix a finding by moving to the replacement it names, never by adding the name back to
 * `globals.css` or widening the lists here. The current tokens are in
 * `apps/sim/app/_styles/globals.css` and `.claude/rules/sim-styling.md`.
 *
 * Run: `bun run check:deleted-styles`
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|css)$/
const EXCLUDED_PREFIXES = ['apps/docs/']

/** Deleted classes and what replaces each. */
const DELETED_CLASSES: Record<string, string> = {
  'text-small': '`text-control` (13/18) for control type, `text-sm` for body',
  'text-base': '`text-sm` (14px), or `text-md` (16px) for the iOS input floor',
  'shadow-card': 'no shadow: a card is a `--border` edge',
  'text-quaternary': '`text-[var(--text-muted)]`',
  // Tailwind's stock sizes off the five-size scale still generate CSS, so nothing fails without this.
  'text-xl': '`text-lg` (18px) or `text-2xl` (24px)',
  'text-3xl': '`text-2xl` (24px), the largest step on the scale',
  'text-4xl': '`text-2xl` (24px), the largest step on the scale',
  'text-5xl': '`text-2xl` (24px), the largest step on the scale',
  'text-6xl': '`text-2xl` (24px), the largest step on the scale',
  'text-7xl': '`text-2xl` (24px), the largest step on the scale',
  'text-8xl': '`text-2xl` (24px), the largest step on the scale',
  'text-9xl': '`text-2xl` (24px), the largest step on the scale',
}

/**
 * Custom properties that nothing declares. Tailwind's stock palette colours (`--color-gray-500`,
 * …) are not listed: Tailwind defines those.
 */
const DELETED_TOKENS = [
  'accent',
  'accent-foreground',
  'background',
  'badge-blue-secondary-bg',
  'badge-blue-secondary-text',
  'badge-cyan-bg',
  'badge-cyan-text',
  'badge-pink-bg',
  'badge-pink-text',
  'badge-teal-bg',
  'badge-teal-text',
  'base-muted-foreground',
  'border-1',
  'border-muted',
  'brand-accent-hover',
  'brand-knowledge',
  'card',
  'card-background',
  'card-border',
  'card-foreground',
  'card-hover',
  'card-text',
  'color-accent',
  'color-accent-foreground',
  'color-background',
  'color-border',
  'color-card',
  'color-card-foreground',
  'color-chart-1',
  'color-chart-2',
  'color-chart-3',
  'color-chart-4',
  'color-chart-5',
  'color-cool-gray-500',
  'color-destructive',
  'color-destructive-foreground',
  'color-foreground',
  'color-input',
  'color-muted',
  'color-muted-foreground',
  'color-popover',
  'color-popover-foreground',
  'color-primary',
  'color-primary-foreground',
  'color-ring',
  'color-secondary',
  'color-secondary-foreground',
  'destructive',
  'destructive-foreground',
  'divider',
  'error',
  'error-emphasis',
  'error-muted',
  'font-body',
  'font-season',
  'foreground',
  'highlight-match-bg',
  'highlight-match-text',
  'indicator-online',
  'input',
  'input-background',
  'muted',
  'muted-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'radius',
  'ring',
  'scrollbar-thumb',
  'scrollbar-thumb-hover',
  'scrollbar-track',
  'secondary',
  'secondary-foreground',
  'selection-dark',
  'shadow-card',
  'success',
  'terminal-status-info-bg',
  'terminal-status-info-border',
  'terminal-status-info-color',
  'terminal-status-warning-bg',
  'terminal-status-warning-border',
  'terminal-status-warning-color',
  'text-base',
  'text-quaternary',
  'text-small',
  'text-success',
  'thinking-ink-current',
  'thinking-ink-glow',
  'thinking-ink-inner',
  'thinking-ink-outer',
  'workflow-background',
  'workspace-content-gap',
]

/** Replacements for the deleted tokens most likely to come back; the rest map by name in sim-styling.md. */
const TOKEN_HINTS: Record<string, string> = {
  'selection-dark': 'nothing (text selection is the global `::selection`)',
  'text-small': '`text-control`',
  'text-base': '`text-sm`',
  'shadow-card': 'nothing (a card has no shadow)',
  'text-quaternary': '`--text-muted`',
  'base-muted-foreground': '`--text-muted`',
  'muted-foreground': '`--text-muted`',
  foreground: '`--text-primary`',
  background: '`--bg`',
  'border-1': '`--border`',
  'border-muted': '`--border`',
  divider: '`--border`',
  error: '`--text-error`',
  success: '`--brand-blue`',
  'text-success': '`--brand-blue`',
}

/** Canvas-palette names app code never writes, each with the app token to use instead. */
const CANVAS_TOKEN_HINTS: Record<string, string> = {
  'text-secondary': '`--text-muted`',
  'text-tertiary': '`--text-muted`',
  'text-subtle': '`--text-muted`',
  'text-body': '`--text-primary`',
  'brand-secondary': '`--brand-blue`',
  'brand-accent': '`--brand-blue`',
}
const CANVAS_TOKENS = Object.keys(CANVAS_TOKEN_HINTS)

/**
 * Where the canvas palette is read: the canvas and the controls drawn on it, its preview's
 * canvas and diff, and the packages drawing it. The preview's editor and chrome are app UI and
 * read app tokens.
 */
const CANVAS_PATHS = [
  'apps/sim/app/_styles/globals.css',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/workflow.tsx',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/workflow-constants.ts',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/utils/block-ring.ts',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/action-bar/',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/command-list/',
  'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/connection-block-selector/',
  'apps/sim/app/workspace/[workspaceId]/w/components/preview/components/preview-workflow/',
  'apps/sim/app/workspace/[workspaceId]/w/components/workflow-diff/',
  'packages/workflow-renderer/',
  'packages/emcn/',
  // The collaborator palette, shared with the canvas's live cursors.
  'apps/sim/lib/workspaces/colors.ts',
]

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const CLASS_PATTERN = new RegExp(
  `(?<![\\w-])(?:[\\w-]+:)*!?(${Object.keys(DELETED_CLASSES).map(escape).join('|')})(?![\\w-])`,
  'g'
)
/** Theme colour names whose `--color-*` token is deleted (`muted` for `--color-muted`). */
const DELETED_COLOR_NAMES = DELETED_TOKENS.filter((token) => token.startsWith('color-')).map(
  (token) => token.slice('color-'.length)
)
/** A colour utility over a deleted colour name, with an optional opacity (`bg-muted/50`). */
const COLOR_CLASS_PATTERN = new RegExp(
  `(?<![\\w-])(?:[\\w-]+:)*!?((?:text|bg|border(?:-[trblxyse])?|ring(?:-offset)?|fill|stroke|outline|divide|placeholder|from|via|to|accent|caret|decoration|shadow)-(${DELETED_COLOR_NAMES.map(escape).join('|')})(?:/(?:\\d+|\\[[^\\]]+\\]))?)!?(?![\\w-])`,
  'g'
)
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/
/** A read of the property: `var(--x)`, or Tailwind's `bg-(--x)` shorthand. CLI flags (`--input`) are not reads. */
const tokenPattern = (names: string[]) =>
  new RegExp(`(?:\\bvar\\(\\s*|-\\()--(${names.map(escape).join('|')})(?![\\w-])`, 'g')
const TOKEN_PATTERN = tokenPattern(DELETED_TOKENS)
const CANVAS_TOKEN_PATTERN = tokenPattern(CANVAS_TOKENS)

interface Finding {
  file: string
  line: number
  message: string
}

/** Tracked and untracked-but-not-ignored sources, so a new file is checked before it is staged. */
function sourceFiles(): string[] {
  const output = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'apps', 'packages'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  return [...new Set(output.split('\0'))].filter(
    (file) =>
      SOURCE_FILE.test(file) &&
      !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
      existsSync(path.join(ROOT, file))
  )
}

/** A read of any property, by name: `var(--x)`, `bg-(--x)`, `getPropertyValue('--x')`. */
const READ_ANY = /(?:\bvar\(\s*|-\(|getPropertyValue\(\s*['"`])--([\w-]+)/g

/** `source` with its comments and `@theme` blocks blanked out, keeping every newline in place. */
function withoutThemeBlocks(source: string): string {
  const blank = (text: string) => text.replace(/[^\n]/g, ' ')
  let result = source.replace(/\/\*[\s\S]*?\*\//g, blank)
  const theme = /@theme\b[^{]*\{/g
  let match = theme.exec(result)
  while (match) {
    let depth = 1
    let end = match.index + match[0].length
    while (depth > 0 && end < result.length) {
      if (result[end] === '{') depth++
      else if (result[end] === '}') depth--
      end++
    }
    result =
      result.slice(0, match.index) + blank(result.slice(match.index, end)) + result.slice(end)
    theme.lastIndex = end
    match = theme.exec(result)
  }
  return result
}

/**
 * Custom properties the `stylesheets` declare outside `@theme` that no file in `sources` (the
 * stylesheets included) reads.
 */
export function findUnreadTokens(
  stylesheets: ReadonlyArray<{ file: string; source: string }>,
  sources: ReadonlyArray<{ source: string }>
): Finding[] {
  const read = new Set<string>()
  for (const { source } of sources) {
    for (const match of source.matchAll(READ_ANY)) read.add(match[1])
  }
  const findings: Finding[] = []
  for (const { file, source } of stylesheets) {
    const declarations = withoutThemeBlocks(source)
    for (const match of declarations.matchAll(/(?<![\w-])--([\w-]+)\s*:/g)) {
      if (read.has(match[1])) continue
      findings.push({
        file,
        line: declarations.slice(0, match.index).split('\n').length,
        message: `unread-token \`--${match[1]}\`: nothing reads it; delete it in every theme`,
      })
    }
  }
  return findings
}

/** A read with no fallback: `var(--x)` or `bg-(--x)`; `var(--x, 0px)` is meant to work unset. */
const READ_WITHOUT_FALLBACK = /(?:\bvar\(\s*|-\()--([a-zA-Z][\w-]*)(?![\w-])(?!\s*,)/g

/**
 * Properties a library declares: Radix's measured sizes and Tailwind's internals (set at runtime),
 * and React Flow's `--xy-*` (declared in its stylesheet).
 */
const LIBRARY_TOKEN = /^(?:radix|tw|xy)-/

/**
 * The names Tailwind's default theme declares (`spacing`, `color-red-500`, `font-mono`, …), read
 * from the `tailwindcss` that `apps/sim` resolves, so the list follows the installed version.
 */
function tailwindThemeTokens(): Set<string> {
  const resolve = createRequire(path.join(ROOT, 'apps/sim/package.json')).resolve
  let themePath: string
  try {
    themePath = resolve('tailwindcss/theme.css')
  } catch {
    throw new Error(
      'check-deleted-styles reads tailwindcss/theme.css to exempt its theme variables; run `bun install` first'
    )
  }
  return declaredTokens(readFileSync(themePath, 'utf8'))
}

/**
 * Reads, in any of the `sources`, of a custom property none of them declares: as `--x:`, as a
 * `'--x'` string (a style key, `setProperty`), or through a template building the name
 * (`` `--lane-${i}` `` declares every `--lane-…`). `libraryTokens` are exact names a dependency's
 * stylesheet declares (Tailwind's default theme).
 */
export function findUndeclaredTokens(
  sources: ReadonlyArray<{ file: string; source: string }>,
  libraryTokens: ReadonlySet<string> = new Set()
): Finding[] {
  const declared = new Set<string>()
  const builtPrefixes: string[] = []
  for (const { source } of sources) {
    for (const match of source.matchAll(/(?<![\w-])--([a-zA-Z][\w-]*)\s*:/g)) declared.add(match[1])
    for (const match of source.matchAll(/['"`]--([a-zA-Z][\w-]*)['"`]/g)) declared.add(match[1])
    for (const match of source.matchAll(/--([a-zA-Z][\w-]*)\$\{/g)) builtPrefixes.push(match[1])
  }
  const findings: Finding[] = []
  for (const { file, source } of sources) {
    source.split('\n').forEach((text, index) => {
      for (const match of text.matchAll(READ_WITHOUT_FALLBACK)) {
        const name = match[1]
        if (declared.has(name) || libraryTokens.has(name) || LIBRARY_TOKEN.test(name)) continue
        if (builtPrefixes.some((prefix) => name.startsWith(prefix))) continue
        findings.push({
          file,
          line: index + 1,
          message: `undeclared-token \`--${name}\`: nothing declares it, so it resolves to nothing; use the token globals.css declares`,
        })
      }
    })
  }
  return findings
}

/** Properties the file declares itself (`--name:`), which then scope its own copy. */
function declaredTokens(source: string): Set<string> {
  return new Set(Array.from(source.matchAll(/(?<![\w-])--([\w-]+)\s*:/g), (match) => match[1]))
}

export function auditFile(file: string, source: string): Finding[] {
  const findings: Finding[] = []
  const declared = declaredTokens(source)
  const inCanvas = CANVAS_PATHS.some((prefix) => file.startsWith(prefix))
  source.split('\n').forEach((text, index) => {
    const at = (message: string) => findings.push({ file, line: index + 1, message })
    for (const match of text.matchAll(CLASS_PATTERN)) {
      at(`deleted-class \`${match[1]}\`: use ${DELETED_CLASSES[match[1]]}`)
    }
    // Prose reads like a colour utility ("text-input rules"), so comment lines are skipped.
    if (!COMMENT_LINE.test(text)) {
      for (const match of text.matchAll(COLOR_CLASS_PATTERN)) {
        if (match[1] in DELETED_CLASSES) continue
        const hint = TOKEN_HINTS[match[2]] ?? 'the current token in sim-styling.md'
        at(`deleted-class \`${match[1]}\`: \`--color-${match[2]}\` is not defined; use ${hint}`)
      }
    }
    for (const match of text.matchAll(TOKEN_PATTERN)) {
      if (declared.has(match[1])) continue
      const hint = TOKEN_HINTS[match[1]] ?? 'the current token in sim-styling.md'
      at(`deleted-token \`--${match[1]}\`: use ${hint}`)
    }
    if (inCanvas) return
    for (const match of text.matchAll(CANVAS_TOKEN_PATTERN)) {
      if (declared.has(match[1])) continue
      at(`canvas-token \`--${match[1]}\` outside the canvas: use ${CANVAS_TOKEN_HINTS[match[1]]}`)
    }
  })
  return findings
}

function main(): void {
  const sources = sourceFiles().map((file) => ({
    file,
    source: readFileSync(path.join(ROOT, file), 'utf8'),
  }))
  const findings = [
    ...sources.flatMap(({ file, source }) => auditFile(file, source)),
    ...findUnreadTokens(
      sources.filter(({ file }) => file.endsWith('.css')),
      sources
    ),
    ...findUndeclaredTokens(sources, tailwindThemeTokens()),
  ]
  if (findings.length > 0) {
    console.error(
      `✗ ${findings.length} use(s) of deleted styles (see scripts/check-deleted-styles.ts):`
    )
    for (const { file, line, message } of findings) console.error(`  ${file}:${line} ${message}`)
    process.exit(1)
  }
  console.log(
    '✓ no deleted classes or tokens in use, every declared token is read, and every read token is declared'
  )
}

if (import.meta.main) main()
