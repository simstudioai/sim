#!/usr/bin/env bun
/**
 * Keeps the keyboard shortcuts page in step with the app's global command registry.
 *
 * Global shortcuts (`Mod` + `K`, `Mod` + `Shift` + `P`, …) are declared once, in
 * `COMMAND_DEFINITIONS` in {@link COMMANDS_SOURCE}. A shortcut added there and not documented is
 * invisible to readers, and a documented one that was removed or rebound sends them to a key that
 * does nothing. So:
 *
 * - every registry shortcut is a row in one of the page's {@link GLOBAL_SECTIONS};
 * - every row in those sections is a registry shortcut;
 * - every other section with a table is listed in {@link LOCAL_SECTIONS}: its keys belong to one
 *   page or control (the table grid, the chat composer, a list), not to the registry.
 *
 * Sections are named by their heading path, `Workflow builder > Keyboard actions`. Fix the page
 * (or the registry, when a shortcut regressed); a new section goes in one of the two lists.
 *
 * Usage: bun run check:docs-shortcuts
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const COMMANDS_SOURCE = 'apps/sim/app/workspace/[workspaceId]/utils/commands.ts'
const PAGE = 'apps/docs/content/docs/keyboard-shortcuts/index.mdx'

/** Sections whose rows are exactly the registry's shortcuts. */
const GLOBAL_SECTIONS = ['Workspace navigation', 'Workflow builder > Keyboard actions']

/** Sections (and everything under them) documenting keys a page or control handles itself. */
const LOCAL_SECTIONS = [
  'Workflow builder > Canvas',
  'Workflow builder > Pointer controls',
  'Workflow builder > Test chat',
  'Chat',
  'Lists',
  'Logs',
  'Files',
  'Knowledge',
  'Settings',
  'Tables',
]

/**
 * The shortcuts `COMMAND_DEFINITIONS` declares, as written there (`Mod+Shift+P`). A missing
 * registry throws, so a rename cannot silently empty the set.
 */
export function registryShortcuts(source: string): string[] {
  const start = source.search(/^const COMMAND_DEFINITIONS\b/m)
  if (start === -1) throw new Error(`${COMMANDS_SOURCE} no longer declares COMMAND_DEFINITIONS`)
  const body = source.slice(start)
  const block = body.slice(0, body.search(/^}/m))
  return [...block.matchAll(/\bshortcut: '([^']+)'/g)].map((match) => match[1])
}

/** A registry shortcut as the page writes it: `Mod+Shift+P` → `` `Mod` + `Shift` + `P` ``. */
function docsShortcut(shortcut: string): string {
  return shortcut
    .split('+')
    .map((key) => `\`${key}\``)
    .join(' + ')
}

/** Each table row's first cell, keyed by the heading path of the section it sits in. */
function shortcutRows(mdx: string): Map<string, string[]> {
  const rows = new Map<string, string[]>()
  const headings: string[] = []
  for (const line of mdx.split('\n')) {
    const heading = line.match(/^(#{2,6}) (.+)$/)
    if (heading) {
      headings.length = heading[1].length - 2
      headings.push(heading[2].trim())
      continue
    }
    const cell = line.match(/^\|([^|]*)\|/)?.[1].trim()
    if (!cell || /^-+$/.test(cell) || cell === 'Shortcut' || cell === 'Task') continue
    const section = headings.join(' > ')
    rows.set(section, [...(rows.get(section) ?? []), cell])
  }
  return rows
}

/** What the page and the registry disagree on, one line per problem. */
export function findShortcutDrift(mdx: string, shortcuts: string[]): string[] {
  const rows = shortcutRows(mdx)
  const documented = GLOBAL_SECTIONS.flatMap((section) => rows.get(section) ?? [])
  const registry = new Set(shortcuts.map(docsShortcut))
  const problems: string[] = []
  for (const shortcut of registry) {
    if (!documented.includes(shortcut)) {
      problems.push(
        `${shortcut} is a global command with no row in ${GLOBAL_SECTIONS.join(' or ')}`
      )
    }
  }
  for (const section of GLOBAL_SECTIONS) {
    for (const cell of rows.get(section) ?? []) {
      if (!registry.has(cell)) problems.push(`${section}: ${cell} is not a global command`)
    }
  }
  for (const section of rows.keys()) {
    const classified =
      GLOBAL_SECTIONS.includes(section) ||
      LOCAL_SECTIONS.some((local) => section === local || section.startsWith(`${local} > `))
    if (!classified) problems.push(`${section || '(no heading)'} is in neither section list`)
  }
  return problems
}

function main(): void {
  const shortcuts = registryShortcuts(readFileSync(path.join(ROOT, COMMANDS_SOURCE), 'utf8'))
  const problems = findShortcutDrift(readFileSync(path.join(ROOT, PAGE), 'utf8'), shortcuts)
  if (problems.length === 0) {
    console.log(`✓ check-docs-shortcuts: all ${shortcuts.length} global shortcuts documented`)
    return
  }
  console.error(`✗ check-docs-shortcuts: ${PAGE} and COMMAND_DEFINITIONS disagree\n`)
  for (const problem of problems) console.error(`    ${problem}`)
  console.error(
    '\nDocument the registry shortcut, or drop the row. A new section goes in GLOBAL_SECTIONS or LOCAL_SECTIONS in scripts/check-docs-shortcuts.ts.'
  )
  process.exit(1)
}

if (import.meta.main) main()
