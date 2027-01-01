import { runPush } from '@sim/db/scripts/push'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }))
vi.mock('@sim/logger', () => ({ createLogger: () => ({ info: vi.fn(), error: logError }) }))

interface SpawnOptions {
  env?: NodeJS.ProcessEnv
  stdin: string
  stdout: string
  stderr: string
}

const spawn = vi.fn<(command: string[], options: SpawnOptions) => { exited: Promise<number> }>()
const stdinTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
const stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

function setTerminal(enabled: boolean) {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: enabled })
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: enabled })
}

beforeEach(() => {
  logError.mockReset()
  spawn.mockReset().mockImplementation(() => ({ exited: Promise.resolve(0) }))
  vi.stubGlobal('Bun', { spawn })
  setTerminal(false)
})

afterEach(() => {
  if (stdinTty) Object.defineProperty(process.stdin, 'isTTY', stdinTty)
  else Reflect.deleteProperty(process.stdin, 'isTTY')
  if (stdoutTty) Object.defineProperty(process.stdout, 'isTTY', stdoutTty)
  else Reflect.deleteProperty(process.stdout, 'isTTY')
})

describe('db:push policy and process boundaries', () => {
  it('rejects interactive renames without a terminal before any database commands', async () => {
    expect(await runPush(['--interactive-renames', '--force'])).toBe(1)
    expect(spawn).not.toHaveBeenCalled()
  })

  /**
   * Push reconciles straight to schema.ts and `--force` drops what it no longer declares, so a
   * stray `.env` pointing at a shared database must stop before any command runs. The override
   * names one host, so an override left set for dev never reaches another database.
   */
  it.each([
    ['a remote host', 'postgresql://sim@db.example.invalid:5432/sim', undefined],
    [
      'a remote host another override names',
      'postgresql://sim@db.example.invalid/sim',
      'dev.example.invalid',
    ],
    [
      'a remote host in the host parameter',
      'postgresql://sim@localhost/sim?host=db.example.invalid',
      undefined,
    ],
    [
      'a second remote host the override does not name',
      'postgresql://sim@dev.example.invalid/sim?host=db.example.invalid',
      'dev.example.invalid',
    ],
    [
      'a remote host in a repeated host parameter',
      'postgresql://sim@localhost/sim?host=/tmp&host=db.example.invalid',
      undefined,
    ],
    [
      'a remote host with a socket host parameter',
      'postgresql://sim@db.example.invalid/sim?host=/tmp',
      undefined,
    ],
  ])('refuses %s before any database command', async (_case, url, allowHost) => {
    vi.stubEnv('DATABASE_URL', url)
    vi.stubEnv('SIM_DB_PUSH_ALLOW_HOST', allowHost)
    try {
      expect(await runPush(['--force'])).toBe(1)
      expect(logError).toHaveBeenCalledWith(
        'Refusing to push schema to a non-local database',
        expect.objectContaining({ host: 'db.example.invalid' })
      )
      expect(spawn).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  /** Project reconciliation and the script migrations connect to MIGRATION_DATABASE_URL when set. */
  it.each([
    ['a local DATABASE_URL', 'postgresql://sim@localhost:5432/sim', undefined],
    [
      'a DATABASE_URL host the override names',
      'postgresql://sim@dev.example.invalid/sim',
      'dev.example.invalid',
    ],
    [
      'an IPv6 DATABASE_URL host the override names with brackets, as URL.hostname gives it',
      'postgresql://sim@[2001:db8::1]:5432/sim',
      '[2001:db8::1]',
    ],
  ])('refuses a remote MIGRATION_DATABASE_URL beside %s', async (_case, databaseUrl, allowHost) => {
    vi.stubEnv('DATABASE_URL', databaseUrl)
    vi.stubEnv('MIGRATION_DATABASE_URL', 'postgresql://sim@db.example.invalid:5432/sim')
    vi.stubEnv('SIM_DB_PUSH_ALLOW_HOST', allowHost)
    try {
      expect(await runPush(['--force'])).toBe(1)
      expect(logError).toHaveBeenCalledWith(
        'Refusing to push schema to a non-local database',
        expect.objectContaining({ host: 'db.example.invalid' })
      )
      expect(spawn).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
