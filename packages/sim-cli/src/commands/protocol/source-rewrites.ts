/**
 * What a stored source write changed in the files the agent sent: the server reprints every file
 * it stores, so an agent editing again needs only the lines that reprint changed, not the whole
 * file reread.
 */
import { compareStrings } from '@sim/utils/string'
import { structuredPatch } from 'diff'
import { printError } from '#sim-cli/output/io'
import { normalizeSourceText } from './source-dir'

/**
 * At most this many diff lines across every file of one write; past it, each file's remaining
 * lines are counted and the agent rereads that file instead.
 */
const REWRITE_LINES = 60

/**
 * The lines a write's reprint changed, per file (path → unified-diff hunks without context, the
 * `@@` header naming the lines): a file reprinted as sent is left out, so `{}` means every file
 * is on disk as the agent wrote it. `sent` is what the directory sent (path → text), `printed`
 * what the server stored and the CLI wrote back; a file only `printed` holds is new, all added.
 */
export function rewrites(
  sent: Readonly<Record<string, string>>,
  printed: Readonly<Record<string, string>>
): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  let budget = REWRITE_LINES
  for (const path of Object.keys(printed).sort(compareStrings)) {
    const before = sent[path] === undefined ? '' : normalizeSourceText(sent[path])
    const after = normalizeSourceText(printed[path])
    if (before === after) continue
    const lines = structuredPatch(path, path, before, after, undefined, undefined, {
      context: 0,
    }).hunks.flatMap((hunk) => [
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      ...hunk.lines,
    ])
    const shown = lines.slice(0, Math.max(0, budget))
    budget -= shown.length
    const rest = lines.length - shown.length
    result[path] =
      rest > 0
        ? [...shown, `… ${rest} more diff line${rest === 1 ? '' : 's'}: reread ${path}`]
        : shown
  }
  return result
}

/** The rewrites as one display field: `none`, or each file with its diff line count. */
export function rewritesText(rewrote: Readonly<Record<string, string[]>>): string {
  const files = Object.entries(rewrote)
  if (files.length === 0) return 'none: every file is as you wrote it'
  return files.map(([path, lines]) => `${path} (${lines.length} diff lines)`).join(', ')
}

/** Prints each rewritten file's diff on stderr for a person, under the file it is in. */
export function printRewrites(rewrote: Readonly<Record<string, string[]>>): void {
  for (const [path, lines] of Object.entries(rewrote)) {
    printError(`Rewrote ${path}:\n${lines.join('\n')}`)
  }
}
