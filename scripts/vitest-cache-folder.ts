/**
 * Picks the folder of Vitest's module cache a CI run may reuse, and prints its path.
 *
 * A cached module is keyed by its own source, so it can be wrong when something else changes what
 * its imports mean. Each state of those things gets its own folder, named by a hash of:
 * - the lockfile and the patches
 * - `package.json` and `tsconfig*.json` files, which map imports to files
 * - paths that more than one file answers to, such as `foo.ts` beside `foo/index.ts`: a cached
 *   importer keeps the file it resolved first
 * - the Vitest configs, which re-key every module and would leave the old entries behind
 *
 * Vitest itself clears a folder when the `patches` folder's modification time changes, which a
 * checkout always does. The hash covers the patches, so that time is held constant.
 *
 * Usage: bun scripts/vitest-cache-folder.ts <cache root> [repository root]
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Pull requests with different dependencies take turns on one disk; older folders are dropped. */
const KEPT_FOLDERS = 3

const [cacheArgument, rootArgument] = process.argv.slice(2)
if (!cacheArgument) throw new Error('Usage: vitest-cache-folder.ts <cache root> [repository root]')
const cacheRoot = resolve(cacheArgument)
const root = resolve(rootArgument ?? join(import.meta.dirname, '..'))

function trackedFiles(...args: string[]): string[] {
  const result = spawnSync('git', ['ls-files', '-z', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status !== 0) throw new Error(`git ls-files: ${result.stderr}`)
  return result.stdout.split('\0').filter(Boolean)
}

const filesByImportPath = new Map<string, string[]>()
for (const file of trackedFiles()) {
  const path = file.match(/^(.+)\.(?:[cm]?[jt]sx?|json)$/)?.[1]
  if (!path) continue
  const importPaths = path.endsWith('/index') ? [path, path.slice(0, -'/index'.length)] : [path]
  for (const importPath of importPaths) {
    filesByImportPath.set(importPath, [...(filesByImportPath.get(importPath) ?? []), file])
  }
}
const ambiguous = [...filesByImportPath.values()].filter((files) => files.length > 1)
const contents = trackedFiles(
  '--stage',
  '--',
  'bun.lock',
  'patches',
  '*package.json',
  '*tsconfig*.json',
  '*vitest*.ts'
)

const name = createHash('sha256')
  .update(JSON.stringify([contents, ambiguous]))
  .digest('hex')
  .slice(0, 16)
const folder = join(cacheRoot, name)
mkdirSync(folder, { recursive: true })
const now = new Date()
utimesSync(folder, now, now)
utimesSync(join(root, 'patches'), 1, 1)

const lastUsed = (entry: string) => statSync(join(cacheRoot, entry)).mtimeMs
const others = readdirSync(cacheRoot)
  .filter((entry) => entry !== name && entry !== 'lost+found')
  .sort((a, b) => lastUsed(b) - lastUsed(a))
for (const entry of others.slice(KEPT_FOLDERS - 1)) {
  rmSync(join(cacheRoot, entry), { recursive: true, force: true })
}
console.log(folder)
