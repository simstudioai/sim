import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let directory: string

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'sim-sandbox-agent-install-'))
})

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

describe('install', () => {
  it('copies the compiled binary to an executable destination that runs as the agent', () => {
    const binary = path.join(directory, 'carrier')
    const build = spawnSync(
      'bun',
      ['build', '--compile', path.resolve(__dirname, 'main.ts'), '--outfile', binary],
      // Bun inlines NODE_ENV at build time; the release build sets production, as here.
      { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } }
    )
    expect(build.status, build.stderr).toBe(0)

    const destination = path.join(directory, 'shared', 'sim-sandbox-agent')
    spawnSync('mkdir', ['-p', path.dirname(destination)])
    const install = spawnSync(binary, ['install', destination], { encoding: 'utf8' })
    expect(install.status, install.stderr).toBe(0)
    expect(statSync(destination).mode & 0o777).toBe(0o755)

    const run = spawnSync(destination, [], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    expect(run.status).toBe(1)
    expect(run.stdout + run.stderr).toContain('SIM_SANDBOX_AGENT_TOKEN_SHA256')
  })
})
