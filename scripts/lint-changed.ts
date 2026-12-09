#!/usr/bin/env bun
/**
 * Runs `biome check` (lint, format, and import order) over only the files changed since a base ref.
 *
 * A whole-tree check parses ~24k files, about 20 s on a CI runner, though a pull request touches a
 * handful. Every rule `biome.json` enables reads one file plus the config, so a file the branch did
 * not change gets the same result it got on the base. Whatever can change the result for an
 * unchanged file sends the run to the whole tree instead:
 *
 * - `biome.json`, which holds every rule and the formatter settings.
 * - Any `.editorconfig`: the formatter reads it (`useEditorconfig`).
 * - Any `package.json`: Biome turns on its React, Next, and test rules from the nearest manifest's
 *   dependencies, and the root one pins the Biome version.
 * - `bun.lock`, which can move the installed Biome on its own, and this script.
 *
 * The base is diffed against the working tree (`git diff <base>`), two tips rather than a merge
 * base: CI fetches the base at depth 1, so a merge base is not there to find. Biome's own
 * `--changed` diffs `<base>...HEAD` and ignores git's exit status, so that lookup failing would
 * check nothing and pass; here a failed git call fails the run. Files staging gained since the
 * branch point are in the diff too, which only checks more. Untracked files count as changed.
 * Given a head, only the committed range `<base>..<head>` counts and untracked files do not.
 *
 * CI runs this for pull requests into staging. Pushes, merge groups, and pull requests into main
 * check the whole tree (`bun run lint:check`); the pre-push hook passes `HEAD`.
 *
 * Usage: `bun run lint:changed [base] [head]` (base defaults to `origin/staging`; without a head the
 * working tree and its untracked files are compared).
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { localBin } from './local-bin'

const ROOT = path.resolve(import.meta.dir, '..')
const SELF = path.relative(ROOT, import.meta.path)

/** Above this many files one whole-tree run is cheaper than passing every path. */
const WHOLE_TREE_THRESHOLD = 5000

function isWholeTreeInput(file: string): boolean {
  const name = path.basename(file)
  return (
    file === 'biome.json' ||
    file === 'bun.lock' ||
    file === SELF ||
    name === '.editorconfig' ||
    name === 'package.json'
  )
}

/**
 * `biome.json` ignores that name a folder without a trailing `/**`. Biome applies those only
 * while walking folders, so a path passed explicitly inside one is still checked; skipping such
 * paths here keeps this run to the files a whole-tree run checks.
 */
const IGNORED_FOLDERS = (
  JSON.parse(readFileSync(path.join(ROOT, 'biome.json'), 'utf8')) as {
    files: { includes: string[] }
  }
).files.includes
  .filter((pattern) => pattern.startsWith('!') && !pattern.endsWith('/**'))
  .map((pattern) => new Bun.Glob(pattern.slice(1)))

function inIgnoredFolder(file: string): boolean {
  for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) {
    if (IGNORED_FOLDERS.some((glob) => glob.match(dir))) return true
  }
  return false
}

function git(args: string[]): string[] {
  const result = Bun.spawnSync(['git', ...args], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) {
    console.error(`git ${args.join(' ')} failed:\n${result.stderr.toString()}`)
    process.exit(1)
  }
  return result.stdout.toString().split('\0').filter(Boolean)
}

function biomeCheck(paths: string[]): number {
  const result = Bun.spawnSync(
    [
      localBin('biome'),
      'check',
      '--no-errors-on-unmatched',
      '--files-ignore-unknown=true',
      ...paths,
    ],
    { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' }
  )
  return result.exitCode
}

const base = process.argv[2] ?? 'origin/staging'
const head = process.argv[3]
// Deletions count toward the fallback (removing an `.editorconfig` changes every file under it);
// only files that still exist are passed to Biome.
const touched = head
  ? git(['diff', '--name-only', '-z', '--no-renames', base, head, '--'])
  : [
      ...git(['diff', '--name-only', '-z', '--no-renames', base, '--']),
      ...git(['ls-files', '--others', '--exclude-standard', '-z']),
    ]
const changed = touched.filter(
  (file) => existsSync(path.join(ROOT, file)) && !inIgnoredFolder(file)
)

const wholeTreeReason = touched.find(isWholeTreeInput)
if (wholeTreeReason || changed.length > WHOLE_TREE_THRESHOLD) {
  console.log(
    wholeTreeReason
      ? `${wholeTreeReason} changed, so every file is checked`
      : `${changed.length} files changed, so every file is checked`
  )
  process.exit(biomeCheck(['.']))
}

if (changed.length === 0) {
  console.log(`No files changed since ${base}`)
  process.exit(0)
}

console.log(`Checking ${changed.length} file(s) changed since ${base}`)
process.exit(biomeCheck(changed))
