import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const ENTRY = path.join(import.meta.dirname, 'index.ts')
const cwd = mkdtempSync(path.join(tmpdir(), 'sim-setup-entry-'))

/** Runs the real CLI entry with no terminal on stdin, outside any install. */
function runCli(args: string[]) {
  const result = spawnSync('bun', [ENTRY, ...args], {
    cwd,
    input: '',
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 30_000,
  })
  return { status: result.status, stderr: result.stderr }
}

afterAll(() => rmSync(cwd, { recursive: true, force: true }))

describe('sim-setup entry point', () => {
  it('prints usage and exits 1 for an unknown add feature', () => {
    const { status, stderr } = runCli(['add', 'emial'])

    expect(status).toBe(1)
    expect(stderr).toContain('Unknown feature "emial"')
    expect(stderr).toContain('Usage:')
  })

  it('does not tell a failed command other than the wizard that its progress is saved', () => {
    const { status, stderr } = runCli(['add', 'integration', 'not-a-provider'])

    expect(status).toBe(1)
    expect(stderr).toContain('Setup failed')
    expect(stderr).not.toContain('progress is saved')
  })

  it('does not tell a wizard that stopped for lack of a terminal that its progress is saved', () => {
    const { status, stderr } = runCli([])

    expect(status).toBe(1)
    expect(stderr).toContain('needs an interactive terminal')
    expect(stderr).not.toContain('progress is saved')
  })
})
