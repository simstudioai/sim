import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./vitest-cache-folder.ts', import.meta.url))
let temp: string
let repo: string
let cache: string

function run(command: string, ...args: string[]): string {
  const result = spawnSync(command, args, { cwd: repo, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

function write(file: string, content: string) {
  mkdirSync(dirname(join(repo, file)), { recursive: true })
  writeFileSync(join(repo, file), content)
}

/** The folder the script picks for the repository as it now stands. */
function cacheFolder(): string {
  run('git', 'add', '--all')
  return run('bun', script, cache, repo)
}

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'vitest-cache-folder-'))
  repo = join(temp, 'repo')
  cache = join(temp, 'cache')
  mkdirSync(repo)
  run('git', 'init', '--quiet')
  write('bun.lock', '{}')
  write('patches/dep.patch', 'one')
  write('package.json', '{}')
  write('apps/sim/tsconfig.json', '{}')
  write('apps/sim/lib/foo/index.ts', 'export const v = 1')
  write('apps/sim/lib/importer.ts', "import { v } from './foo'")
})

afterEach(() => rmSync(temp, { recursive: true, force: true }))

describe('the Vitest cache folder', () => {
  it('stays the same for a new checkout, edited sources, and added, moved and removed files', () => {
    const before = cacheFolder()
    const patchesTime = statSync(join(repo, 'patches')).mtimeMs
    utimesSync(join(repo, 'patches'), new Date(), new Date())
    write('apps/sim/lib/importer.ts', "import { v } from './foo'\nexport const w = v")
    write('apps/sim/lib/added.ts', 'export {}')
    renameSync(join(repo, 'apps/sim/lib/foo/index.ts'), join(repo, 'apps/sim/lib/foo.ts'))
    expect(cacheFolder()).toBe(before)
    expect(statSync(join(repo, 'patches')).mtimeMs).toBe(patchesTime)
  })

  it.each([
    ['the lockfile changes', 'bun.lock', '{"lockfileVersion":1}'],
    ['a patch is edited', 'patches/dep.patch', 'two'],
    [
      'a package changes its exports',
      'packages/utils/package.json',
      '{"exports":{"./a":"./b.ts"}}',
    ],
    ['a tsconfig changes its paths', 'apps/sim/tsconfig.json', '{"compilerOptions":{"paths":{}}}'],
    [
      'a file appears beside a folder of the same name',
      'apps/sim/lib/foo.ts',
      'export const v = 2',
    ],
    [
      'an index file gains an index folder',
      'apps/sim/lib/foo/index/index.ts',
      'export const v = 2',
    ],
  ])('changes when %s', (_case, file, content) => {
    const before = cacheFolder()
    write(file, content)
    expect(cacheFolder()).not.toBe(before)
  })

  it('keeps the folders used most recently and drops the rest', () => {
    const folders = ['one', 'two', 'three'].map((lockfile, index) => {
      write('bun.lock', lockfile)
      const folder = cacheFolder()
      utimesSync(folder, 1_000 + index, 1_000 + index)
      return folder
    })
    write('bun.lock', 'one')
    expect(cacheFolder()).toBe(folders[0])
    write('bun.lock', 'four')
    const newest = cacheFolder()
    expect(readdirSync(cache)).toHaveLength(3)
    expect([folders[0], folders[2], newest].every((folder) => existsSync(folder))).toBe(true)
  })
})
