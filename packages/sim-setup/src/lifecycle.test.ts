import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const { fakeRoot, mockSpawnSync, mockConfirm, mockHttpHealth } = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return {
    fakeRoot: mkdtempSync(join(tmpdir(), 'sim-setup-reset-')),
    mockSpawnSync: vi.fn(),
    mockConfirm: vi.fn(),
    mockHttpHealth: vi.fn(async (_url: string) => false),
  }
})

vi.mock('./probes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./probes')>()
  return { ...actual, httpHealth: mockHttpHealth }
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawnSync: mockSpawnSync }
})

vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>()
  return { ...actual, SETUP_CONTEXT: { kind: 'source', root: fakeRoot } }
})

vi.mock('./prompter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompter')>()
  return { ...actual, confirm: mockConfirm }
})

import { ensureProductionComposeFile } from './compose-asset'
import { SetupError } from './errors'
import {
  composeInstallFromDirectory,
  composeServiceState,
  type Install,
  refreshComposeFileForUpdate,
  runLifecycle,
  serviceStatusRows,
  uploadsLostOnRecreate,
} from './lifecycle'

afterAll(() => {
  rmSync(fakeRoot, { recursive: true, force: true })
})

describe('reset with Docker installed but not running', () => {
  it('refuses before archiving the env files the surviving volumes still need', async () => {
    // The docker CLI resolves, but every daemon query fails, as with Docker Desktop stopped.
    mockSpawnSync.mockReturnValue({ status: 1, stdout: '', stderr: 'daemon not running' })
    mockConfirm.mockResolvedValue(true)
    const envFile = path.join(fakeRoot, 'apps/sim/.env')
    mkdirSync(path.dirname(envFile), { recursive: true })
    writeFileSync(envFile, 'DATABASE_URL=postgresql://localhost/sim\n')

    await expect(runLifecycle('reset')).rejects.toBeInstanceOf(SetupError)

    expect(existsSync(envFile)).toBe(true)
    expect(readdirSync(path.dirname(envFile))).toEqual(['.env'])
    expect(mockConfirm).not.toHaveBeenCalled()
  })
})

describe('lifecycle exit codes and confirmation', () => {
  const stdinIsTTY = process.stdin.isTTY
  const envFile = path.join(fakeRoot, 'apps/sim/.env')

  /** A dev install known only by its env file, with Docker down. */
  function devInstallOnly() {
    mockSpawnSync.mockReturnValue({ status: 1, stdout: '', stderr: 'daemon not running' })
    mkdirSync(path.dirname(envFile), { recursive: true })
    writeFileSync(envFile, 'DATABASE_URL=postgresql://localhost/sim\n')
  }

  afterEach(() => {
    process.stdin.isTTY = stdinIsTTY
    mockConfirm.mockReset()
    mockHttpHealth.mockReset()
    rmSync(path.join(fakeRoot, 'apps'), { recursive: true, force: true })
  })

  it.each(['status', 'start', 'stop', 'update'] as const)(
    'exits 1 from %s when no install is found',
    async (command) => {
      mockSpawnSync.mockReturnValue({ status: 1, stdout: '', stderr: '' })

      await expect(runLifecycle(command)).resolves.toBe(1)
    }
  )

  it('exits 1 from status when the app or realtime is unhealthy, 0 when both answer', async () => {
    devInstallOnly()
    mockHttpHealth.mockImplementation(async (url) => url.includes(':3000'))
    await expect(runLifecycle('status')).resolves.toBe(1)

    mockHttpHealth.mockImplementation(async () => true)
    await expect(runLifecycle('status')).resolves.toBe(0)
  })

  it('does not fail status for a Kubernetes release whose port-forwards are stopped', async () => {
    mockSpawnSync.mockImplementation((command: string, args: string[]) => {
      if (command === 'kubectl' && args[0] === 'config')
        return { status: 0, stdout: 'kind-sim\n', stderr: '' }
      if (command === 'helm' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' }
      return { status: 1, stdout: '', stderr: '' }
    })
    mockHttpHealth.mockImplementation(async () => false)

    await expect(runLifecycle('status')).resolves.toBe(0)
  })

  it('refuses down without a terminal or --yes instead of waiting for an answer', async () => {
    devInstallOnly()
    process.stdin.isTTY = false

    await expect(runLifecycle('down')).rejects.toMatchObject({
      message: 'Confirming down needs an interactive terminal.',
      hints: [expect.stringContaining('down --yes')],
    })
    expect(mockConfirm).not.toHaveBeenCalled()
  })

  it('takes down --yes as the confirmation', async () => {
    devInstallOnly()
    process.stdin.isTTY = false

    await expect(runLifecycle('down', { yes: true })).resolves.toBe(0)
    expect(mockConfirm).not.toHaveBeenCalled()
  })
})

describe('setup lifecycle', () => {
  it('does not duplicate a running install restored from its directory', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sim-setup-lifecycle-'))
    try {
      const file = ensureProductionComposeFile({ kind: 'standalone', root, existing: false })
      const active = [{ kind: 'compose', file, dir: root, project: 'sim-live' }] as const

      expect(composeInstallFromDirectory(root, active)).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads a Compose service as running when any replica is running', () => {
    expect(composeServiceState('running')).toEqual({ state: 'running' })
    expect(composeServiceState('exited\nrunning\n')).toEqual({ state: 'running' })
  })

  it('reads a Compose service with only stopped containers as stopped', () => {
    expect(composeServiceState('exited')).toEqual({ state: 'stopped' })
    expect(composeServiceState('created\nexited')).toEqual({ state: 'stopped' })
  })

  it('reads an empty Compose query as absent and a failed one as unknown', () => {
    expect(composeServiceState('')).toBeNull()
    expect(composeServiceState('\n  \n')).toBeNull()
    expect(composeServiceState(null)).toBe('unknown')
  })
})

describe('status service rows', () => {
  const compose = (project: string): Install => ({
    kind: 'compose',
    file: `/srv/${project}/docker-compose.prod.yml`,
    dir: `/srv/${project}`,
    project,
  })
  const dev: Install = { kind: 'dev', postgres: true, redis: true }
  const standalone = { db: { state: 'running' as const }, redis: null }

  /** Answers `docker ps` by the project/service labels in the query, like Docker would. */
  const fakeDocker =
    (states: Record<string, string | null>) =>
    (args: string[]): string | null => {
      const project = args.find((a) => a.startsWith('label=com.docker.compose.project='))
      const service = args.find((a) => a.startsWith('label=com.docker.compose.service='))
      const key = `${project?.split('=').pop()}/${service?.split('=').pop()}`
      return key in states ? states[key]! : ''
    }

  it('shows only Compose rows for a Compose install', () => {
    const rows = serviceStatusRows(
      [compose('sim-abc')],
      standalone,
      fakeDocker({ 'sim-abc/db': 'running', 'sim-abc/redis': 'exited' })
    )
    expect(rows).toEqual([
      { label: 'postgres (compose db)', state: { state: 'running' } },
      { label: 'redis (compose redis)', state: { state: 'stopped' } },
    ])
  })

  it('reports a failed Compose query as unknown, not absent', () => {
    const rows = serviceStatusRows([compose('sim-abc')], standalone, () => null)
    expect(rows.map((row) => row.state)).toEqual(['unknown', 'unknown'])
  })

  it('keeps standalone rows when a dev install is present', () => {
    const rows = serviceStatusRows(
      [dev, compose('sim-abc')],
      standalone,
      fakeDocker({ 'sim-abc/db': 'running', 'sim-abc/redis': 'running' })
    )
    expect(rows.map((row) => row.label)).toEqual([
      'postgres (sim-postgres)',
      'redis (sim-redis)',
      'postgres (compose db)',
      'redis (compose redis)',
    ])
    expect(rows[0]!.state).toEqual({ state: 'running' })
    expect(rows[1]!.state).toBeNull()
  })

  it('never queries Compose labels without a Compose install', () => {
    let queried = false
    const rows = serviceStatusRows([dev], standalone, () => {
      queried = true
      return ''
    })
    expect(queried).toBe(false)
    expect(rows.map((row) => row.label)).toEqual(['postgres (sim-postgres)', 'redis (sim-redis)'])
  })

  it('prefixes rows with the project when several Compose stacks run', () => {
    const rows = serviceStatusRows(
      [compose('sim-a'), compose('sim-b')],
      standalone,
      fakeDocker({ 'sim-a/db': 'running', 'sim-b/db': '' })
    )
    expect(rows.map((row) => [row.label, row.state])).toEqual([
      ['sim-a postgres (compose db)', { state: 'running' }],
      ['sim-a redis (compose redis)', null],
      ['sim-b postgres (compose db)', null],
      ['sim-b redis (compose redis)', null],
    ])
  })
})

describe('Compose operations on a stack started with overlays', () => {
  it('passes every recorded Compose file so the overlay services survive', async () => {
    rmSync(path.join(fakeRoot, 'apps'), { recursive: true, force: true })
    const stackDir = mkdtempSync(path.join(tmpdir(), 'sim-setup-overlay-'))
    const base = path.join(stackDir, 'docker-compose.prod.yml')
    const overlay = path.join(stackDir, 'docker-compose.ollama.yml')
    writeFileSync(base, 'services:\n  simstudio:\n    image: ghcr.io/simstudioai/simstudio\n')
    writeFileSync(overlay, 'services:\n  ollama:\n    image: ollama/ollama\n')
    const composeCalls: string[][] = []
    mockSpawnSync.mockImplementation((command: string, args: string[]) => {
      if (command !== 'docker' || args[0] !== 'compose')
        return { status: 1, stdout: '', stderr: '' }
      if (args[1] === 'ls') {
        const stack = {
          Name: 'sim-overlay',
          Status: 'running(6)',
          ConfigFiles: `${base},${overlay}`,
        }
        return { status: 0, stdout: JSON.stringify([stack]), stderr: '' }
      }
      composeCalls.push(args)
      return { status: 0, stdout: '', stderr: '' }
    })

    try {
      await runLifecycle('stop')
    } finally {
      rmSync(stackDir, { recursive: true, force: true })
    }

    expect(composeCalls).toEqual([
      ['compose', '-p', 'sim-overlay', '-f', base, '-f', overlay, 'stop'],
    ])
  })
})

describe('uploads an update would discard', () => {
  const uploadsMount = JSON.stringify([
    { Type: 'volume', Name: 'sim_sim_uploads', Destination: '/app/apps/sim/uploads' },
  ])

  const legacyFiles = [
    'C /app',
    'C /app/apps/sim',
    'A /app/apps/sim/uploads',
    'A /app/apps/sim/uploads/workspace/report.pdf',
  ].join('\n')

  it.each([
    ['files with no volume at the uploads path, running or stopped', '[]', legacyFiles, true],
    ['files on the sim_uploads volume', uploadsMount, '', false],
    ['only the empty uploads directory itself', '[]', 'A /app/apps/sim/uploads', false],
    ['changes elsewhere in the container', '[]', 'A /tmp/scratch', false],
    ['a container whose changes could not be read, with no volume', '[]', null, true],
    ['a container whose changes could not be read, with the volume', uploadsMount, null, false],
    ['mounts that could not be read', null, legacyFiles, false],
  ])('%s', (_, mounts, changes, atRisk) => {
    expect(uploadsLostOnRecreate(mounts, changes)).toBe(atRisk)
  })
})

describe('update of a manually installed Compose file', () => {
  const roots: string[] = []
  const stdinIsTTY = process.stdin.isTTY

  afterEach(() => {
    process.stdin.isTTY = stdinIsTTY
    mockConfirm.mockReset()
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  /** A directory holding an older Compose file fetched by hand, with no sim-setup state. */
  function manualInstall(): { root: string; file: string; manual: string; packaged: string } {
    const root = mkdtempSync(path.join(tmpdir(), 'sim-setup-manual-'))
    roots.push(root)
    const file = ensureProductionComposeFile({ kind: 'standalone', root, existing: false })
    const packaged = readFileSync(file, 'utf8')
    rmSync(path.join(root, '.sim-setup.json'))
    const manual = packaged.replace(/\n {2}uploads-init:[\s\S]*$/, '\n')
    writeFileSync(file, manual)
    return { root, file, manual, packaged }
  }

  it('backs up and replaces the file with --yes, then treats it as managed', async () => {
    const { root, file, manual, packaged } = manualInstall()

    await expect(refreshComposeFileForUpdate(file, root, true)).resolves.toBe(file)

    expect(readFileSync(file, 'utf8')).toBe(packaged)
    const backups = readdirSync(root).filter((name) =>
      name.startsWith('docker-compose.prod.yml.bak-')
    )
    expect(backups).toHaveLength(1)
    expect(readFileSync(path.join(root, backups[0]), 'utf8')).toBe(manual)
    expect(mockConfirm).not.toHaveBeenCalled()
    await expect(refreshComposeFileForUpdate(file, root, false)).resolves.toBe(file)
  })

  it('refuses without --yes when no one can confirm, leaving the file alone', async () => {
    const { root, file, manual } = manualInstall()
    process.stdin.isTTY = false

    await expect(refreshComposeFileForUpdate(file, root, false)).rejects.toThrow(
      'was not installed by sim-setup'
    )

    expect(readFileSync(file, 'utf8')).toBe(manual)
    expect(readdirSync(root).some((name) => name.includes('.bak-'))).toBe(false)
  })

  it('leaves the file alone when the operator declines', async () => {
    const { root, file, manual } = manualInstall()
    process.stdin.isTTY = true
    mockConfirm.mockResolvedValue(false)

    await expect(refreshComposeFileForUpdate(file, root, false)).resolves.toBeNull()

    expect(readFileSync(file, 'utf8')).toBe(manual)
    expect(readdirSync(root).some((name) => name.includes('.bak-'))).toBe(false)
  })

  it('updates a file identical to the packaged copy without a backup or prompt', async () => {
    const { root, file, packaged } = manualInstall()
    writeFileSync(file, packaged)
    process.stdin.isTTY = false

    await expect(refreshComposeFileForUpdate(file, root, false)).resolves.toBe(file)

    expect(readFileSync(file, 'utf8')).toBe(packaged)
    expect(readdirSync(root).some((name) => name.includes('.bak-'))).toBe(false)
    expect(mockConfirm).not.toHaveBeenCalled()
  })
})

describe('logs on a Compose stack', () => {
  it('exits with the status of docker compose logs, so automation sees a failure', async () => {
    rmSync(path.join(fakeRoot, 'apps'), { recursive: true, force: true })
    const stackDir = mkdtempSync(path.join(tmpdir(), 'sim-setup-logs-'))
    const base = path.join(stackDir, 'docker-compose.prod.yml')
    writeFileSync(base, 'services:\n  simstudio:\n    image: ghcr.io/simstudioai/simstudio\n')
    mockSpawnSync.mockImplementation((command: string, args: string[]) => {
      if (command !== 'docker' || args[0] !== 'compose')
        return { status: 1, stdout: '', stderr: '' }
      if (args[1] === 'ls') {
        const stack = { Name: 'sim-logs', Status: 'running(6)', ConfigFiles: base }
        return { status: 0, stdout: JSON.stringify([stack]), stderr: '' }
      }
      return { status: 18, stdout: '', stderr: '' }
    })

    try {
      await expect(runLifecycle('logs')).resolves.toBe(18)
    } finally {
      rmSync(stackDir, { recursive: true, force: true })
    }
  })
})
