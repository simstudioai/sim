import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  OUTPUT_LISTING_PYTHON,
  parseOutputListing,
} from '@/lib/execution/remote-sandbox/output-listing'
import { SANDBOX_OUTPUT_DIR_MAX_DEPTH } from '@/lib/execution/remote-sandbox/paths'

const exec = promisify(execFile)

/**
 * Runs the launcher's real listing code and returns what it would record on the Stop receipt.
 * `enter` is the Python that drops to the command's user; a test cannot change user, so the
 * default stays the current one.
 */
async function listOutputs(directory: string, enter = 'lambda: None'): Promise<unknown> {
  const { stdout } = await exec('python3', [
    '-c',
    `import json, os, signal, sys\n${OUTPUT_LISTING_PYTHON}\nprint(json.dumps(list_outputs(sys.argv[1], ${enter})))`,
    directory,
  ])
  return JSON.parse(stdout)
}

describe('launcher output listing', () => {
  let directory = ''
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'sim-output-listing-'))
  })
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('reports regular files and directories, skipping other special files', async () => {
    await mkdir(join(directory, 'nested'))
    await writeFile(join(directory, 'report.csv'), 'a,b\n')
    await writeFile(join(directory, 'nested', 'chart.png'), 'png')
    await exec('mkfifo', [join(directory, 'pipe')])

    const entries = parseOutputListing(directory, await listOutputs(directory))

    expect(
      entries
        ?.map(({ relativePath, kind, size }) => ({ relativePath, kind, size }))
        .sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1))
    ).toEqual([
      { relativePath: 'nested', kind: 'directory', size: expect.any(Number) },
      { relativePath: 'nested/chart.png', kind: 'file', size: 3 },
      { relativePath: 'report.csv', kind: 'file', size: 4 },
    ])
    expect(entries?.find((entry) => entry.relativePath === 'report.csv')?.path).toBe(
      join(directory, 'report.csv')
    )
  })

  it.each([
    ['a file', 'data.csv', 'nested/link.csv'],
    ['a directory', 'nested', 'linked-dir'],
  ])(
    'reports nothing for a tree holding a symlink to %s, which the provider listing follows',
    async (_kind, target, link) => {
      await mkdir(join(directory, 'nested'))
      await writeFile(join(directory, 'data.csv'), 'a,b\n')
      await symlink(join(directory, target), join(directory, link))
      expect(await listOutputs(directory)).toBeNull()
    }
  )

  it('stops at the harvest depth, leaving the deepest directory for its truncation check', async () => {
    const segments = Array.from({ length: SANDBOX_OUTPUT_DIR_MAX_DEPTH + 1 }, (_, i) => `d${i}`)
    await mkdir(join(directory, ...segments), { recursive: true })
    await writeFile(join(directory, ...segments, 'leaf.txt'), 'deep')

    const entries = parseOutputListing(directory, await listOutputs(directory))

    const depths = entries?.map((entry) => entry.relativePath.split('/').length) ?? []
    expect(Math.max(...depths)).toBe(SANDBOX_OUTPUT_DIR_MAX_DEPTH)
    expect(entries?.at(-1)).toMatchObject({
      kind: 'directory',
      relativePath: segments.slice(0, SANDBOX_OUTPUT_DIR_MAX_DEPTH).join('/'),
    })
  })

  it('reports nothing for a directory too large to list, so the provider listing decides', async () => {
    await Promise.all(
      Array.from({ length: 300 }, (_, i) => writeFile(join(directory, `f${i}.txt`), ''))
    )
    expect(await listOutputs(directory)).toBeNull()
  })

  it('reports nothing for a directory the command replaced with a symlink', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'sim-output-outside-'))
    try {
      await writeFile(join(outside, 'secret.txt'), 'secret')
      await rm(directory, { recursive: true })
      await symlink(outside, directory)
      expect(await listOutputs(directory)).toBeNull()
    } finally {
      await rm(directory, { force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('lists nothing unless the walk could first drop to the command user', async () => {
    await writeFile(join(directory, 'report.csv'), 'a,b\n')
    const refuse = '(lambda: (_ for _ in ()).throw(PermissionError("setuid refused")))'
    expect(await listOutputs(directory, refuse)).toBeNull()
  })

  // Root ignores mode bits, so the unreadable directory is readable when the suite runs as uid 0.
  it.skipIf(process.getuid?.() === 0)(
    'reports nothing when the command user cannot read a subdirectory, as the provider listing failed',
    async () => {
      await mkdir(join(directory, 'locked'))
      await writeFile(join(directory, 'locked', 'hidden.txt'), 'x')
      await chmod(join(directory, 'locked'), 0o000)
      try {
        expect(await listOutputs(directory)).toBeNull()
      } finally {
        await chmod(join(directory, 'locked'), 0o755)
      }
    }
  )

  it('reports nothing for a listing larger than the receipt allows', async () => {
    await Promise.all(
      Array.from({ length: 250 }, (_, i) =>
        writeFile(join(directory, `${String(i).padStart(3, '0')}${'x'.repeat(250)}`), '')
      )
    )
    expect(await listOutputs(directory)).toBeNull()
  })

  it('keeps the command exit status when saving the listing fails', async () => {
    await writeFile(join(directory, 'report.csv'), 'a,b\n')
    const script = [
      'import contextlib, json, os, signal, sys',
      OUTPUT_LISTING_PYTHON,
      '@contextlib.contextmanager',
      'def locked():',
      '    yield {}',
      'def save(state):',
      '    raise OSError(28, "No space left on device")',
      'record_outputs(sys.argv[1], lambda: None)',
      'sys.exit(7)',
    ].join('\n')
    const exited = await exec('python3', ['-c', script, directory]).then(
      () => 0,
      (error: { code?: number }) => error.code
    )
    expect(exited).toBe(7)
  })

  it.each([
    ['climbs out of the directory', [['../outside.txt', 'f', 1]]],
    ['is absolute', [['/etc/passwd', 'f', 1]]],
    ['is not in normal form', [['nested/./report.csv', 'f', 1]]],
    ['has a negative size', [['report.csv', 'f', -1]]],
    ['is not a file or directory', [['link', 'l', 1]]],
  ])('trusts no listing with an entry that %s', (_case, listed) => {
    expect(parseOutputListing('/tmp/sim/outputs/call-x', listed)).toBeUndefined()
  })
})
