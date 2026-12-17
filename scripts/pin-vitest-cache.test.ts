import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./pin-vitest-cache.ts', import.meta.url))
let repo: string

function run(command: string, ...args: string[]) {
  const result = spawnSync(command, args, { cwd: repo, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`)
}

function write(file: string, content: string) {
  mkdirSync(dirname(join(repo, file)), { recursive: true })
  writeFileSync(join(repo, file), content)
}

/** The `patches` folder's time after the script ran on the repository as it now stands. */
function pinned(): number {
  run('git', 'add', '--all')
  run('bun', script, repo)
  return statSync(join(repo, 'patches')).mtimeMs
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'pin-vitest-cache-'))
  run('git', 'init', '--quiet')
  write('patches/dep.patch', 'one')
  write('package.json', '{}')
  write('apps/sim/tsconfig.json', '{}')
  write('apps/sim/lib/foo/index.ts', 'export const v = 1')
  write('apps/sim/lib/importer.ts', "import { v } from './foo'")
})

afterEach(() => rmSync(repo, { recursive: true, force: true }))

describe('the Vitest cache fingerprint', () => {
  it('survives a fresh checkout, edited sources, and added, moved and removed files', () => {
    const before = pinned()
    write('patches/dep.patch', 'one')
    write('apps/sim/lib/importer.ts', "import { v } from './foo'\nexport const w = v")
    write('apps/sim/lib/added.ts', 'export {}')
    renameSync(join(repo, 'apps/sim/lib/foo/index.ts'), join(repo, 'apps/sim/lib/foo.ts'))
    expect(pinned()).toBe(before)
  })

  it.each([
    ['a patch is edited', 'patches/dep.patch', 'two'],
    ['a patch is added', 'patches/other.patch', 'one'],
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
  ])('changes when %s', (_case, file, content) => {
    const before = pinned()
    write(file, content)
    expect(pinned()).not.toBe(before)
  })
})
