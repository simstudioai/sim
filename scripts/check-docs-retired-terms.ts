#!/usr/bin/env bun
/**
 * Keeps authored docs from naming controls the app renamed or removed, where the old name is a
 * fixed phrase a reader would look for and not find:
 *
 * - the builder's run output panel is **Logs**, not a console or terminal;
 * - a block's hidden fields sit under **Additional fields** (or behind **Switch to manual ID**),
 *   not an "advanced mode";
 * - every row menu is `⋯`, never `⋮`;
 * - the builder's canvas modes are **Mover** and **Pointer**, not Hand or Select mode.
 *
 * Generated pages are not read: `integrations/**` and `models/**` come from the block and model
 * registries, and `cli/**` documents a real terminal. Fix the page to the name the app shows.
 *
 * Usage: bun run check:docs-retired-terms
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = 'apps/docs/content/docs/'
const EXCLUDED_DOCS = [/\/integrations\//, /\/models\//, /\/cli\//]

const RETIRED: { pattern: RegExp; use: string }[] = [
  {
    pattern:
      /\b(?:workflow builder|builder|editor)(?:'s)? (?:terminal|console)\b|\bterminal output panel\b/i,
    use: 'the **Logs** panel',
  },
  { pattern: /\badvanced mode\b/i, use: '**Additional fields** or **Switch to manual ID**' },
  { pattern: /\*\*⋮\*\*/, use: '**⋯**' },
  { pattern: /\b(?:hand|select) mode\b/i, use: '**Mover** or **Pointer** mode' },
]

export interface RetiredTermFinding {
  line: number
  text: string
  use: string
}

/** The retired phrases one docs page uses, with what to write instead. */
export function findRetiredTerms(mdx: string): RetiredTermFinding[] {
  const findings: RetiredTermFinding[] = []
  mdx.split('\n').forEach((line, index) => {
    for (const { pattern, use } of RETIRED) {
      const match = line.match(pattern)
      if (match) findings.push({ line: index + 1, text: match[0], use })
    }
  })
  return findings
}

function main(): void {
  const docs = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
    .split('\n')
    .filter(
      (file) =>
        file.startsWith(DOCS) &&
        file.endsWith('.mdx') &&
        !EXCLUDED_DOCS.some((pattern) => pattern.test(file))
    )
  const findings = docs.flatMap((doc) =>
    findRetiredTerms(readFileSync(path.join(ROOT, doc), 'utf8')).map((finding) => ({
      doc,
      ...finding,
    }))
  )
  if (findings.length === 0) {
    console.log(`✓ check-docs-retired-terms: ${docs.length} docs pages name current controls`)
    return
  }
  console.error('✗ check-docs-retired-terms: docs name controls the app no longer has\n')
  for (const finding of findings) {
    console.error(`    ${finding.doc}:${finding.line}  "${finding.text}" → ${finding.use}`)
  }
  process.exit(1)
}

if (import.meta.main) main()
