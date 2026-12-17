/**
 * Keeps Vitest's module cache across CI runs, and drops it when a cached module could be wrong.
 *
 * Vitest clears the cache when the lockfile changes or the `patches` folder has a new modification
 * time. A fresh checkout gives the folder a new one, so every CI run used to clear the cache. This
 * sets the time from a hash of what can change a cached module whose own source did not change:
 * - the patches themselves
 * - `package.json` and `tsconfig*.json` files, which map imports to files
 * - paths that more than one file answers to, such as `foo.ts` beside `foo/index.ts`: a cached
 *   importer keeps the file it resolved first
 *
 * Usage: bun scripts/pin-vitest-cache.ts [repo root]
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { utimesSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'))

function gitLines(...args: string[]): string[] {
  const result = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.split('\0').filter(Boolean)
}

const importable = new Map<string, string[]>()
for (const file of gitLines('ls-files', '-z')) {
  const path = file.match(/^(.+?)(?:\/index)?\.(?:[cm]?[jt]sx?|json)$/)?.[1]
  if (path) importable.set(path, [...(importable.get(path) ?? []), file])
}
const ambiguous = [...importable.values()].filter((files) => files.length > 1)
const resolution = gitLines('ls-files', '-sz', '--', 'patches', '*package.json', '*tsconfig*.json')

const digest = createHash('sha256')
  .update(JSON.stringify([resolution, ambiguous]))
  .digest('hex')
const seconds = Number.parseInt(digest.slice(0, 7), 16)
utimesSync(join(root, 'patches'), seconds, seconds)
console.log(`Vitest cache fingerprint ${digest.slice(0, 7)}`)
