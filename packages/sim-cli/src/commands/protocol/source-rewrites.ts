/**
 * What a stored source write changed in the files the agent sent: the server reprints every file
 * it stores, so an agent editing again needs only the lines that reprint changed, not the whole
 * file reread.
 */
import { compareStrings } from '@sim/utils/string'
import { structuredPatch } from 'diff'
import { printError } from '#sim-cli/output/io'
import { normalizeSourceText } from './source-dir'
import { colorLine } from './source-status'

/**
 * At most this many diff lines across every file of one command's writes; past it, a file's
 * remaining lines are counted (or, once none are left, not diffed at all) and the agent rereads
 * that file instead.
 */
const REWRITE_LINES = 60

/** How long one file's diff may take before it is given up for a reread, in milliseconds. */
const DIFF_TIMEOUT_MS = 200

/** Diff lines already listed in `rewrote`, which a later write's lines share the budget with. */
function listedLines(rewrote: Readonly<Record<string, string[]>>): number {
  return Object.values(rewrote).reduce((total, lines) => total + lines.length, 0)
}

/**
 * The lines a write's reprint changed, per file (path → unified-diff hunks without context, the
 * `@@` header naming the lines), added to `prior` (an earlier write's of the same command, whose
 * lines count toward {@link REWRITE_LINES}): a file reprinted as sent is left out, so `{}` means
 * every file is on disk as the agent wrote it. `sent` is what the directory sent (path → text),
 * `printed` what the server stored and the CLI wrote back; a file only `printed` holds is new.
 */
export function rewrites(
  sent: Readonly<Record<string, string>>,
  printed: Readonly<Record<string, string>>,
  prior: Readonly<Record<string, string[]>> = {}
): Record<string, string[]> {
  const result: Record<string, string[]> = { ...prior }
  let budget = REWRITE_LINES - listedLines(prior)
  for (const path of Object.keys(printed).sort(compareStrings)) {
    // A `.sim/` record (a workflow folder's lock and base) is the CLI's, never edited by hand.
    if (sent[path] === printed[path] || path.split('/').includes('.sim')) continue
    const before = normalizeSourceText(sent[path] ?? '')
    const after = normalizeSourceText(printed[path])
    if (before === after) continue
    const patch =
      budget > 0
        ? structuredPatch(path, path, before, after, undefined, undefined, {
            context: 0,
            timeout: DIFF_TIMEOUT_MS,
          })
        : undefined
    if (!patch) {
      result[path] = [`… changed: reread ${path}`]
      continue
    }
    const lines = patch.hunks.flatMap((hunk) => [
      `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
      ...hunk.lines,
    ])
    const shown = lines.slice(0, budget)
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
    printError(`Rewrote ${path}:\n${lines.map(colorLine).join('\n')}`)
  }
}
