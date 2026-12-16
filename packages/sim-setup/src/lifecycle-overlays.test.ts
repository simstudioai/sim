import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const { stackDir, mockSpawnSync } = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { stackDir: mkdtempSync(join(tmpdir(), 'sim-setup-down-')), mockSpawnSync: vi.fn() }
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawnSync: mockSpawnSync }
})

vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>()
  return { ...actual, SETUP_CONTEXT: { kind: 'standalone', root: stackDir, existing: true } }
})

import { runLifecycle } from './lifecycle'

afterAll(() => rmSync(stackDir, { recursive: true, force: true }))

describe('a standalone stack started with an overlay', () => {
  it('keeps the overlay when started again after down removed the project', async () => {
    const base = path.join(stackDir, 'docker-compose.prod.yml')
    const overlay = path.join(stackDir, 'docker-compose.ollama.yml')
    writeFileSync(base, 'services:\n  simstudio:\n    image: ghcr.io/simstudioai/simstudio\n')
    writeFileSync(overlay, 'services:\n  ollama:\n    image: ollama/ollama\n')
    writeFileSync(path.join(stackDir, '.env'), 'COMPOSE_PROJECT_NAME=sim-overlay\n')
    let projects = [
      { Name: 'sim-overlay', Status: 'running(6)', ConfigFiles: `${base},${overlay}` },
    ]
    const upCalls: string[][] = []
    mockSpawnSync.mockImplementation((command: string, args: string[]) => {
      if (command !== 'docker' || args[0] !== 'compose')
        return { status: 1, stdout: '', stderr: '' }
      if (args[1] === 'ls') return { status: 0, stdout: JSON.stringify(projects), stderr: '' }
      if (args.includes('up')) upCalls.push(args)
      return { status: 0, stdout: '', stderr: '' }
    })

    await runLifecycle('start')
    projects = []
    await runLifecycle('start')

    expect(upCalls).toHaveLength(2)
    expect(upCalls[1]).toEqual([
      'compose',
      '-p',
      'sim-overlay',
      '-f',
      base,
      '-f',
      overlay,
      'up',
      '-d',
    ])
    expect(readFileSync(path.join(stackDir, '.env'), 'utf8')).toContain(
      `COMPOSE_FILE=docker-compose.prod.yml${path.delimiter}docker-compose.ollama.yml`
    )
  })
})
