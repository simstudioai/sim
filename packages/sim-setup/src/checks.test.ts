import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PgProbeResult } from './probes'

const {
  fakeRoot,
  mockSpawnSync,
  mockHttpHealth,
  mockPortOpen,
  mockSelfCheckReport,
  mockPgProbe,
  mockRedisPing,
} = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return {
    fakeRoot: mkdtempSync(join(tmpdir(), 'sim-setup-checks-')),
    mockSpawnSync: vi.fn(() => ({ status: 1, stdout: '', stderr: '' })),
    mockHttpHealth: vi.fn(async (_url: string) => false),
    mockPortOpen: vi.fn(async (_port: number) => false),
    mockSelfCheckReport: vi.fn(
      async (_secret: string): Promise<{ status: number; body: unknown } | null> => null
    ),
    mockPgProbe: vi.fn(async (_dsn: string): Promise<PgProbeResult> => ({
      ok: false,
      error: 'refused',
    })),
    mockRedisPing: vi.fn(async (_url: string) => ({ ok: false, error: 'refused' })),
  }
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawnSync: mockSpawnSync }
})

vi.mock('./probes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./probes')>()
  return {
    ...actual,
    httpHealth: mockHttpHealth,
    selfCheckReport: mockSelfCheckReport,
    pgProbe: mockPgProbe,
    redisPing: mockRedisPing,
  }
})

vi.mock('./detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./detect')>()
  return { ...actual, portOpen: mockPortOpen }
})

vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>()
  return { ...actual, SETUP_CONTEXT: { kind: 'source', root: fakeRoot } }
})

import { type CheckContext, loadCheckContext, runChecks } from './checks'
import { runDoctor } from './doctor'
import { type EnvFile, type EnvTarget, parseEnv } from './env-files'

function envFile(target: EnvTarget, values: Record<string, string> = {}): EnvFile {
  return {
    target,
    path: `${target}.env`,
    exists: target === 'root',
    content: '',
    vars: new Map(Object.entries(values)),
    verbatim: new Map(Object.entries(values)),
  }
}

function rootContext(values: Record<string, string>): CheckContext {
  const root = envFile('root', values)
  return {
    layout: 'root',
    primary: root,
    live: false,
    env: {
      root,
      sim: envFile('sim'),
      realtime: envFile('realtime'),
      db: envFile('db'),
    },
  }
}

describe('setup coherence checks', () => {
  it('fails when realtime admits anonymous sockets to an app that requires sign-in', async () => {
    const sim = { ...envFile('sim'), exists: true }
    const realtime = { ...envFile('realtime', { DISABLE_AUTH: 'true' }), exists: true }
    const findings = await runChecks(
      {
        layout: 'split',
        primary: sim,
        live: false,
        env: { root: envFile('root'), sim, realtime, db: envFile('db') },
      },
      ['coherence']
    )
    expect(findings).toContainEqual(
      expect.objectContaining({
        status: 'fail',
        message: expect.stringContaining('DISABLE_AUTH is on in apps/realtime/.env'),
      })
    )
  })

  it('fails when a mistyped Microsoft cloud switches off a configured Microsoft app', async () => {
    const microsoft = { MICROSOFT_CLIENT_ID: 'client-id', MICROSOFT_CLIENT_SECRET: 'secret' }
    const mistyped = await runChecks(rootContext({ ...microsoft, MICROSOFT_CLOUD: 'gcc-high' }), [
      'coherence',
    ])
    expect(mistyped).toContainEqual(
      expect.objectContaining({
        status: 'fail',
        message: expect.stringContaining('MICROSOFT_CLOUD must be one of'),
        fix: 'npx sim-setup add integration microsoft',
      })
    )

    const unconfigured = await runChecks(rootContext({ MICROSOFT_CLOUD: 'gcc-high' }), [
      'coherence',
    ])
    expect(unconfigured.some((finding) => finding.message.includes('MICROSOFT_CLOUD'))).toBe(false)
  })

  it('accepts an enterprise feature set on the server alone', async () => {
    const findings = await runChecks(
      rootContext({ ENTERPRISE_ENABLED: 'true', CUSTOM_BLOCKS_ENABLED: 'false' }),
      ['coherence']
    )

    expect(findings.filter((finding) => /ENTERPRISE|CUSTOM_BLOCKS/.test(finding.message))).toEqual(
      []
    )
  })

  it('points a leftover enterprise browser twin at the server variable it never set', async () => {
    const findings = await runChecks(rootContext({ NEXT_PUBLIC_SSO_ENABLED: 'true' }), [
      'coherence',
    ])

    expect(findings).toContainEqual({
      group: 'coherence',
      status: 'warn',
      message:
        'NEXT_PUBLIC_SSO_ENABLED is set but no longer does anything — the browser reads this from the server',
      fix: 'set SSO_ENABLED=true and remove NEXT_PUBLIC_SSO_ENABLED',
    })
  })

  it('asks only for removal when the server variable is already set', async () => {
    const findings = await runChecks(
      rootContext({ ENTERPRISE_ENABLED: 'true', NEXT_PUBLIC_ENTERPRISE_ENABLED: 'true' }),
      ['coherence']
    )

    expect(findings).toContainEqual(
      expect.objectContaining({
        status: 'warn',
        fix: 'remove NEXT_PUBLIC_ENTERPRISE_ENABLED',
      })
    )
  })
})

describe('sign-in configuration checks', () => {
  it('accepts SSO_ENABLED alone, since SSO providers are registered in the app', async () => {
    const findings = await runChecks(rootContext({ SSO_ENABLED: 'true' }), ['coherence'])

    expect(findings.filter((finding) => finding.status === 'fail')).toEqual([])
  })

  it.each([
    ['Google', { GOOGLE_CLIENT_ID: 'id' }],
    ['Microsoft', { MICROSOFT_CLIENT_SECRET: 'secret' }],
    ['GitHub', { GITHUB_CLIENT_ID: 'id' }],
  ])('reports a half-configured %s login exactly once', async (_, values) => {
    const findings = await runChecks(rootContext(values), ['coherence'])

    expect(findings.filter((finding) => finding.status === 'fail')).toHaveLength(1)
  })
})

describe('S3 execution files bucket', () => {
  const s3 = { AWS_REGION: 'us-east-1', S3_BUCKET_NAME: 'acme-sim-files' }
  const executionBucketWarning = expect.objectContaining({
    status: 'warn',
    message: expect.stringContaining('S3_EXECUTION_FILES_BUCKET_NAME'),
  })

  it('warns when execution files would go to the default bucket name', async () => {
    const findings = await runChecks(rootContext(s3), ['coherence'])

    expect(findings).toContainEqual(executionBucketWarning)
  })

  it('accepts S3 with its own execution files bucket', async () => {
    const findings = await runChecks(
      rootContext({ ...s3, S3_EXECUTION_FILES_BUCKET_NAME: 'acme-sim-execution-files' }),
      ['coherence']
    )

    expect(findings).not.toContainEqual(executionBucketWarning)
  })
})

describe('realtime reachability from the browser', () => {
  async function socketFindings(appUrl: string) {
    const findings = await runChecks(rootContext({ NEXT_PUBLIC_APP_URL: appUrl }), ['coherence'])
    return findings.filter((finding) => finding.message.includes('NEXT_PUBLIC_SOCKET_URL'))
  }

  it.each(['https://sim.example.com', 'http://sim.internal:8080', 'http://[::1]:3000'])(
    'does not warn when %s is proxied or loopback',
    async (appUrl) => {
      expect(await socketFindings(appUrl)).toEqual([])
    }
  )

  it('treats a blank NEXT_PUBLIC_SOCKET_URL as unset, as the browser does', async () => {
    const findings = await runChecks(
      rootContext({
        NEXT_PUBLIC_APP_URL: 'http://192.168.1.10:3000',
        NEXT_PUBLIC_SOCKET_URL: '  ',
      }),
      ['coherence']
    )

    expect(
      findings.filter((finding) => finding.message.includes('NEXT_PUBLIC_SOCKET_URL'))
    ).toEqual([expect.objectContaining({ status: 'warn' })])
  })

  it('points an app served directly on :3000 at realtime on :3002', async () => {
    expect(await socketFindings('http://192.168.1.10:3000')).toEqual([
      expect.objectContaining({
        status: 'warn',
        fix: expect.stringContaining('NEXT_PUBLIC_SOCKET_URL=http://192.168.1.10:3002'),
      }),
    ])
  })
})

describe("doctor probing a Compose install's host Ollama", () => {
  async function ollamaFinding() {
    const ctx = { ...rootContext({ OLLAMA_URL: 'http://host.docker.internal:11434' }), live: true }
    const findings = await runChecks(ctx, ['live'])
    return findings.find((finding) => finding.message.toLowerCase().includes('ollama'))
  }

  it('passes when Ollama answers only on the Docker bridge address', async () => {
    mockHttpHealth.mockImplementation(async (url: string) => !url.includes('localhost'))

    expect(await ollamaFinding()).toMatchObject({ status: 'pass' })
  })

  it('does not probe a Compose-internal Ollama service from the host', async () => {
    mockHttpHealth.mockImplementation(async () => false)
    const ctx = { ...rootContext({ OLLAMA_URL: 'http://ollama:11434' }), live: true }

    const findings = await runChecks(ctx, ['live'])

    expect(findings.find((finding) => finding.message.includes('ollama'))).toMatchObject({
      status: 'skip',
    })
    expect(mockHttpHealth).not.toHaveBeenCalledWith('http://ollama:11434/api/tags')
  })

  it('warns when Ollama answers on neither loopback nor the bridge', async () => {
    mockHttpHealth.mockImplementation(async () => false)

    expect(await ollamaFinding()).toMatchObject({ status: 'warn' })
  })
})

describe('Compose root .env required keys', () => {
  const secrets = [
    `BETTER_AUTH_SECRET=${'a'.repeat(32)}`,
    `ENCRYPTION_KEY=${'b'.repeat(64)}`,
    `INTERNAL_API_SECRET=${'c'.repeat(32)}`,
  ].join('\n')
  const prodFile = path.join(fakeRoot, 'docker-compose.prod.yml')
  const localFile = path.join(fakeRoot, 'docker-compose.local.yml')

  /** A source checkout whose root .env holds `env` while Docker reports `runningFile` for it. */
  async function schemaFindings(env: string, runningFile: string) {
    rmSync(fakeRoot, { recursive: true, force: true })
    mkdirSync(fakeRoot, { recursive: true })
    writeFileSync(path.join(fakeRoot, '.env'), `${env}\n`)
    writeFileSync(
      prodFile,
      `services:\n  cron:\n    image: cron\n  db:\n    environment:\n      - POSTGRES_PASSWORD=\${POSTGRES_PASSWORD:?is required}\n`
    )
    writeFileSync(localFile, 'services:\n  db:\n    image: pgvector\n')
    mockSpawnSync.mockReturnValue({
      status: 0,
      stdout: JSON.stringify([{ Name: 'sim', Status: 'running(5)', ConfigFiles: runningFile }]),
      stderr: '',
    })
    return runChecks(loadCheckContext(false), ['schema'])
  }

  const about = (key: string, findings: Awaited<ReturnType<typeof runChecks>>) =>
    findings.filter((finding) => finding.message.includes(key))

  beforeEach(() => vi.stubEnv('POSTGRES_PASSWORD', undefined))

  it('generates a missing CRON_SECRET, without which the cron service never runs', async () => {
    const findings = await schemaFindings(secrets, prodFile)

    expect(about('CRON_SECRET', findings)).toEqual([
      expect.objectContaining({
        status: 'fail',
        fix: expect.stringContaining('the app and cron containers'),
        autofix: expect.any(Function),
      }),
    ])
  })

  it('reports a missing POSTGRES_PASSWORD the Compose file requires without inventing one', async () => {
    const findings = await schemaFindings(`${secrets}\nCRON_SECRET=${'d'.repeat(32)}`, prodFile)

    const postgres = about('POSTGRES_PASSWORD', findings)
    expect(postgres).toEqual([
      expect.objectContaining({ status: 'fail', fix: expect.stringContaining('sim-setup start') }),
    ])
    expect(postgres[0]?.autofix).toBeUndefined()
  })

  it('accepts a POSTGRES_PASSWORD exported in the shell, which Compose reads over .env', async () => {
    vi.stubEnv('POSTGRES_PASSWORD', 'from-shell')

    const findings = await schemaFindings(`${secrets}\nCRON_SECRET=${'d'.repeat(32)}`, prodFile)

    expect(about('POSTGRES_PASSWORD', findings)).toEqual([])
  })

  it('warns about a short CRON_SECRET instead of failing it, since the app accepts any length', async () => {
    const findings = await schemaFindings(`${secrets}\nCRON_SECRET=abc`, prodFile)

    expect(about('CRON_SECRET', findings)).toEqual([expect.objectContaining({ status: 'warn' })])
  })

  it('holds a checkout running docker-compose.local.yml to neither production-only key', async () => {
    const findings = await schemaFindings(secrets, localFile)

    expect(about('POSTGRES_PASSWORD', findings)).toEqual([])
    expect(about('CRON_SECRET', findings)).toEqual([])
  })
})

describe('required keys written as a reference', () => {
  const reference = `\${MY_KEY}`
  const valid = {
    BETTER_AUTH_SECRET: 'a'.repeat(32),
    ENCRYPTION_KEY: 'b'.repeat(64),
    INTERNAL_API_SECRET: 'c'.repeat(32),
  }

  it.each(['ENCRYPTION_KEY', 'BETTER_AUTH_SECRET'])(
    'does not judge the reference text of %s as its value',
    async (key) => {
      const findings = await runChecks(rootContext({ ...valid, [key]: reference }), ['schema'])

      expect(findings.filter((finding) => finding.status === 'fail')).toEqual([])
      expect(findings).toContainEqual({
        group: 'schema',
        status: 'skip',
        message: `.env: ${key} is written as a reference; not checked`,
      })
    }
  )
})

describe('registration mode checks', () => {
  function registrationFindings(findings: Awaited<ReturnType<typeof runChecks>>) {
    return findings.filter((finding) =>
      /REGISTRATION|EMAIL_SIGNUP|EMAIL_PASSWORD_SIGNUP/.test(finding.message)
    )
  }

  it('accepts a valid REGISTRATION_MODE alone', async () => {
    const findings = await runChecks(rootContext({ REGISTRATION_MODE: 'closed' }), ['coherence'])

    expect(registrationFindings(findings)).toEqual([])
  })

  it('fails an unknown REGISTRATION_MODE', async () => {
    const findings = await runChecks(rootContext({ REGISTRATION_MODE: 'disabled' }), ['coherence'])

    expect(registrationFindings(findings)).toEqual([
      expect.objectContaining({
        status: 'fail',
        message: expect.stringContaining('REGISTRATION_MODE="disabled"'),
      }),
    ])
  })

  it('points deprecated variables at the equivalent mode', async () => {
    const findings = await runChecks(
      rootContext({ DISABLE_REGISTRATION: 'true', EMAIL_PASSWORD_SIGNUP_ENABLED: 'false' }),
      ['coherence']
    )

    expect(registrationFindings(findings)).toEqual([
      expect.objectContaining({
        status: 'warn',
        fix: 'set REGISTRATION_MODE=closed-no-email and remove DISABLE_REGISTRATION, EMAIL_PASSWORD_SIGNUP_ENABLED',
      }),
    ])
  })

  it('never advises a mode less restrictive than the one in effect', async () => {
    const findings = await runChecks(
      rootContext({ REGISTRATION_MODE: 'closed', DISABLE_EMAIL_SIGNUP: 'false' }),
      ['coherence']
    )

    expect(registrationFindings(findings)).toEqual([
      expect.objectContaining({
        status: 'warn',
        fix: 'set REGISTRATION_MODE=closed and remove DISABLE_EMAIL_SIGNUP',
      }),
    ])
  })

  it('no longer requires the retired browser twin of EMAIL_PASSWORD_SIGNUP_ENABLED', async () => {
    const findings = await runChecks(rootContext({ EMAIL_PASSWORD_SIGNUP_ENABLED: 'true' }), [
      'coherence',
    ])

    expect(findings.filter((finding) => finding.status === 'fail')).toEqual([])
  })

  it('maps a leftover browser twin like the server variable', async () => {
    const findings = await runChecks(
      rootContext({ NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED: 'false' }),
      ['coherence']
    )

    expect(registrationFindings(findings)).toEqual([
      expect.objectContaining({
        status: 'warn',
        fix: 'set REGISTRATION_MODE=no-email and remove NEXT_PUBLIC_EMAIL_PASSWORD_SIGNUP_ENABLED',
      }),
    ])
  })

  it('reports when deprecated variables tighten REGISTRATION_MODE', async () => {
    const findings = await runChecks(
      rootContext({ REGISTRATION_MODE: 'open', DISABLE_REGISTRATION: 'true' }),
      ['coherence']
    )

    expect(registrationFindings(findings)).toContainEqual(
      expect.objectContaining({
        status: 'warn',
        message: expect.stringContaining('REGISTRATION_MODE=open resolves to closed'),
      })
    )
  })
})

describe('doctor live checks', () => {
  beforeEach(() => rmSync(fakeRoot, { recursive: true, force: true }))

  it('leaves the missing env file as the only report instead of failing Redis', async () => {
    const findings = await runChecks(loadCheckContext(true), ['live'])

    const redis = findings.filter((finding) => finding.message.startsWith('redis'))
    expect(redis).toEqual([{ group: 'live', status: 'skip', message: 'redis: no env file yet' }])
  })
})

describe('doctor when Sim is stopped', () => {
  const stopped = (findings: Awaited<ReturnType<typeof runChecks>>) =>
    findings.filter((finding) => /^(app|realtime): not running/.test(finding.message))

  beforeEach(() => mockPortOpen.mockImplementation(async () => false))

  it('fails a Compose install and names the command that starts it', async () => {
    const findings = await runChecks({ ...rootContext({}), live: true }, ['live'])

    expect(stopped(findings)).toEqual(
      ['app: not running on :3000', 'realtime: not running on :3002'].map((message) => ({
        group: 'live',
        status: 'fail',
        message,
        fix: 'npx sim-setup start',
      }))
    )
  })

  it('only skips ports published on an address it cannot probe', async () => {
    const context = rootContext({
      SIM_APP_PUBLISH: '10.0.0.5:3000',
      SIM_REALTIME_PUBLISH: '127.0.0.1:3002',
    })
    const findings = await runChecks({ ...context, live: true }, ['live'])

    expect(stopped(findings).map(({ status }) => status)).toEqual(['skip', 'fail'])
  })

  it('only skips a source checkout, where the dev server is often off', async () => {
    const context = { ...rootContext({}), layout: 'split' as const, live: true }
    const findings = await runChecks(context, ['live'])

    expect(stopped(findings).map(({ status }) => status)).toEqual(['skip', 'skip'])
  })
})

describe('doctor probing the database of a Compose install', () => {
  it('leaves a DATABASE_URL that Compose sets to Compose instead of calling it unusable', async () => {
    mockPgProbe.mockClear()

    const findings = await runChecks({ ...rootContext({}), live: true }, ['live'])

    expect(findings.filter((finding) => finding.message.startsWith('database'))).toEqual([
      { group: 'live', status: 'skip', message: 'database: DATABASE_URL is set by Compose' },
    ])
    expect(mockPgProbe).not.toHaveBeenCalled()
  })
})

describe('doctor running the app self-check', () => {
  const SECRET = 'c'.repeat(64)

  async function selfCheckFindings(values: Record<string, string> = { CRON_SECRET: SECRET }) {
    const findings = await runChecks({ ...rootContext(values), live: true }, ['live'])
    return findings.filter((finding) => finding.message.startsWith('self-check'))
  }

  beforeEach(() => {
    mockPortOpen.mockImplementation(async (port) => port === 3000)
    mockSelfCheckReport.mockReset()
  })

  it('skips without a CRON_SECRET to authenticate with', async () => {
    expect(await selfCheckFindings({})).toEqual([
      { group: 'live', status: 'skip', message: 'self-check: CRON_SECRET is not set' },
    ])
    expect(mockSelfCheckReport).not.toHaveBeenCalled()
  })

  it('does not send a CRON_SECRET written as a reference as the bearer token', async () => {
    expect(await selfCheckFindings({ CRON_SECRET: `\${MY_CRON_SECRET}` })).toEqual([
      {
        group: 'live',
        status: 'skip',
        message: 'self-check: CRON_SECRET is written as a reference, so doctor cannot send it',
      },
    ])
    expect(mockSelfCheckReport).not.toHaveBeenCalled()
  })

  it('skips when the app is not running', async () => {
    mockPortOpen.mockImplementation(async () => false)
    expect(await selfCheckFindings()).toEqual([
      { group: 'live', status: 'skip', message: 'self-check: the app is not running' },
    ])
  })

  it('reports each failing or warning check with its detail', async () => {
    mockSelfCheckReport.mockResolvedValue({
      status: 503,
      body: {
        ok: false,
        checks: [
          { name: 'database', status: 'pass', durationMs: 3, detail: 'connected' },
          {
            name: 'migrations',
            status: 'fail',
            durationMs: 4,
            detail: 'database is behind this build',
          },
          { name: 'realtime', status: 'warn', durationMs: 9, detail: 'health answered slowly' },
          { name: 'mothership', status: 'skip', durationMs: 0, detail: 'not requested' },
        ],
      },
    })
    expect(await selfCheckFindings()).toEqual([
      {
        group: 'live',
        status: 'fail',
        message: 'self-check migrations: database is behind this build',
      },
      { group: 'live', status: 'warn', message: 'self-check realtime: health answered slowly' },
    ])
    expect(mockSelfCheckReport).toHaveBeenCalledWith(SECRET)
  })

  it('summarizes a passing report in one line', async () => {
    mockSelfCheckReport.mockResolvedValue({
      status: 200,
      body: {
        ok: true,
        checks: [
          { name: 'database', status: 'pass', durationMs: 3, detail: 'connected' },
          { name: 'redis', status: 'pass', durationMs: 2, detail: 'connected' },
          { name: 'mothership', status: 'skip', durationMs: 0, detail: 'not requested' },
        ],
      },
    })
    expect(await selfCheckFindings()).toEqual([
      { group: 'live', status: 'pass', message: 'self-check passed (database, redis)' },
    ])
  })

  it('warns when the running app has a different CRON_SECRET', async () => {
    mockSelfCheckReport.mockResolvedValue({ status: 401, body: null })
    expect(await selfCheckFindings()).toMatchObject([
      { status: 'warn', message: 'self-check: the app rejected CRON_SECRET' },
    ])
  })

  it('skips an app that predates the self-check', async () => {
    mockSelfCheckReport.mockResolvedValue({ status: 404, body: null })
    expect(await selfCheckFindings()).toEqual([
      { group: 'live', status: 'skip', message: 'self-check: the running app predates it' },
    ])
  })
})

describe('doctor live probes alongside the app self-check', () => {
  const SECRET = 'c'.repeat(64)
  const values = {
    CRON_SECRET: SECRET,
    DATABASE_URL: 'postgresql://postgres:hunter2@localhost:5432/sim',
    REDIS_URL: 'redis://localhost:6379',
  }
  const passing = (name: string) => ({ name, status: 'pass', durationMs: 1, detail: 'ok' })

  beforeEach(() => {
    mockPortOpen.mockImplementation(async (port) => port === 3000 || port === 3002)
    mockHttpHealth.mockImplementation(async () => true)
    mockPgProbe.mockClear()
    mockRedisPing.mockClear()
    mockSelfCheckReport.mockReset()
  })

  it('takes migrations and Redis from a passing self-check, and still probes pgvector and realtime from the host', async () => {
    mockSelfCheckReport.mockResolvedValue({
      status: 200,
      body: { ok: true, checks: ['database', 'migrations', 'redis', 'realtime'].map(passing) },
    })
    mockPgProbe.mockResolvedValueOnce({
      ok: true,
      pgvectorAvailable: true,
      migrations: { applied: 1, journal: 2 },
    })

    const findings = await runChecks({ ...rootContext(values), live: true }, ['live'])

    expect(mockRedisPing).not.toHaveBeenCalled()
    expect(findings.map((finding) => finding.message)).toEqual([
      'database reachable',
      'app healthy on :3000',
      'realtime healthy on :3002',
      'self-check passed (database, migrations, redis, realtime)',
    ])
  })

  it('reports a database without pgvector even when the self-check passes', async () => {
    mockSelfCheckReport.mockResolvedValue({
      status: 200,
      body: { ok: true, checks: ['database', 'migrations', 'redis', 'realtime'].map(passing) },
    })
    mockPgProbe.mockResolvedValueOnce({
      ok: true,
      pgvectorAvailable: false,
      migrations: { applied: 2, journal: 2 },
    })

    const findings = await runChecks({ ...rootContext(values), live: true }, ['live'])

    expect(findings).toContainEqual(
      expect.objectContaining({
        status: 'fail',
        message: 'pgvector extension is not available on this Postgres',
      })
    )
  })

  it('keeps the host probe, and its fix, for a check the self-check failed', async () => {
    mockSelfCheckReport.mockResolvedValue({
      status: 200,
      body: {
        ok: false,
        checks: [
          ...['database', 'migrations', 'realtime'].map(passing),
          { name: 'redis', status: 'fail', durationMs: 1, detail: 'ping failed' },
        ],
      },
    })

    await runChecks({ ...rootContext(values), live: true }, ['live'])

    expect(mockRedisPing).toHaveBeenCalledWith(values.REDIS_URL)
  })

  it('probes from the host what the self-check skipped', async () => {
    mockSelfCheckReport.mockResolvedValue({
      status: 200,
      body: {
        ok: true,
        checks: [
          ...['database', 'migrations', 'realtime'].map(passing),
          { name: 'redis', status: 'skip', durationMs: 0, detail: 'not requested' },
        ],
      },
    })

    await runChecks({ ...rootContext(values), live: true }, ['live'])

    expect(mockRedisPing).toHaveBeenCalledWith(values.REDIS_URL)
  })

  it('falls back to host probes when the app cannot run its self-check', async () => {
    const { CRON_SECRET: _, ...withoutSecret } = values

    await runChecks({ ...rootContext(withoutSecret), live: true }, ['live'])

    expect(mockPgProbe).toHaveBeenCalledWith(values.DATABASE_URL)
    expect(mockRedisPing).toHaveBeenCalledWith(values.REDIS_URL)
  })

  it('gives a Compose install Compose commands, not source-checkout ones', async () => {
    mockPortOpen.mockImplementation(async (port) => port === 3002)
    mockHttpHealth.mockImplementation(async () => false)
    mockPgProbe.mockResolvedValueOnce({
      ok: true,
      pgvectorAvailable: true,
      migrations: { applied: null, journal: null },
    })

    const findings = await runChecks({ ...rootContext(values), live: true }, ['live'])
    const fixes = findings.flatMap((finding) => (finding.fix ? [finding.fix] : []))

    expect(fixes).toEqual(
      expect.arrayContaining([
        expect.stringContaining('npx sim-setup start'),
        expect.stringContaining('npx sim-setup logs'),
      ])
    )
    expect(fixes.join('\n')).not.toMatch(/bun run|dev server/)
  })
})

describe('doctor --fix on env files', () => {
  const files = {
    sim: path.join(fakeRoot, 'apps/sim/.env'),
    realtime: path.join(fakeRoot, 'apps/realtime/.env'),
    db: path.join(fakeRoot, 'packages/db/.env'),
  }
  const referencingDsn = `postgresql://\${DB_USER}@localhost/sim`

  function writeFiles(contents: Record<keyof typeof files, string>) {
    for (const [target, content] of Object.entries(contents)) {
      const file = files[target as keyof typeof files]
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
  }

  async function fixConsistency() {
    const findings = await runChecks(loadCheckContext(false), ['consistency'])
    for (const finding of findings) finding.autofix?.()
    return findings.find((finding) => finding.message.startsWith('DATABASE_URL differs'))
  }

  beforeEach(() => rmSync(fakeRoot, { recursive: true, force: true }))
  afterAll(() => rmSync(fakeRoot, { recursive: true, force: true }))

  it.each([
    ['a different URL', 'DATABASE_URL=postgresql://other@localhost/sim\n'],
    [
      'the reference escaped into a literal',
      `DATABASE_URL="postgresql://\\\${DB_USER}@localhost/sim"\n`,
    ],
  ])('reports a $VAR DATABASE_URL against %s and leaves it for a hand copy', async (_, dbFile) => {
    writeFiles({
      sim: `DB_USER=alice\nDATABASE_URL=${referencingDsn}\n`,
      realtime: '',
      db: dbFile,
    })

    const finding = await fixConsistency()

    expect(finding).toMatchObject({ status: 'fail', autofix: undefined })
    expect(readFileSync(files.db, 'utf8')).toBe(dbFile)
  })

  it.each([
    ['missing', 'DATABASE_URL=postgresql://localhost/sim\n'],
    ['a placeholder', 'BETTER_AUTH_SECRET=your_auth_secret_here\n'],
  ])(
    'never generates a shared secret it cannot copy when realtime has it %s',
    async (_, realtime) => {
      const secret = `BETTER_AUTH_SECRET=\${AUTH_SECRET_BASE}0123456789abcdef0123456789abcdef`
      writeFiles({ sim: `${secret}\n`, realtime, db: '' })

      for (const finding of await runChecks(loadCheckContext(false), ['schema']))
        finding.autofix?.()

      const after = parseEnv(readFileSync(files.realtime, 'utf8')).get('BETTER_AUTH_SECRET')
      expect(after).toBe(parseEnv(realtime).get('BETTER_AUTH_SECRET'))
    }
  )

  it('reports a value it cannot write instead of aborting the other fixes', async () => {
    const unwritable = 'DATABASE_URL="postgresql://u:p\\$x\\y@localhost/sim"\n'
    const dbFile = 'DATABASE_URL=postgresql://other@localhost/sim\n'
    writeFiles({ sim: unwritable, realtime: '', db: dbFile })

    const finding = await fixConsistency()

    expect(finding).toMatchObject({ status: 'fail', autofix: undefined })
    expect(readFileSync(files.db, 'utf8')).toBe(dbFile)
  })

  it('accepts a $VAR DATABASE_URL written the same way in both files', async () => {
    const line = `DATABASE_URL=${referencingDsn}\n`
    writeFiles({ sim: `DB_USER=alice\n${line}`, realtime: '', db: line })

    expect(await fixConsistency()).toBeUndefined()
  })

  it('names the packages/db example a missing db env file is seeded from', async () => {
    writeFiles({ sim: 'DATABASE_URL=postgresql://localhost/sim\n', realtime: '', db: '' })
    rmSync(files.db)

    const findings = await runChecks(loadCheckContext(false), ['files'])

    expect(findings.find((finding) => finding.message.includes('packages/db/.env'))?.fix).toBe(
      'run doctor --fix to seed it from packages/db/.env.example + apps/sim/.env'
    )
  })
})

describe('doctor live probes of values written as references', () => {
  it('skips Redis and the database instead of probing the reference text', async () => {
    mockPgProbe.mockClear()
    mockRedisPing.mockClear()

    const findings = await runChecks(
      {
        ...rootContext({
          REDIS_URL: `redis://\${REDIS_HOST}:6379`,
          DATABASE_URL: `postgresql://sim:\${DB_PASSWORD}@db/sim`,
        }),
        live: true,
      },
      ['live']
    )

    const probed = findings.filter(
      (finding) => finding.message.startsWith('redis') || finding.message.startsWith('database')
    )
    expect(probed.every((finding) => finding.status === 'skip')).toBe(true)
    expect(mockRedisPing).not.toHaveBeenCalled()
    expect(mockPgProbe).not.toHaveBeenCalled()
  })
})

describe('doctor checking an optional encryption key', () => {
  it('fails a set API_ENCRYPTION_KEY that is not 64 hex characters', async () => {
    const findings = await runChecks(rootContext({ API_ENCRYPTION_KEY: 'abc123' }), ['schema'])

    const finding = findings.find((item) => item.message.includes('API_ENCRYPTION_KEY'))
    expect(finding?.status).toBe('fail')
    expect(finding?.autofix).toBeUndefined()
  })

  it('replaces the .env.example placeholder for API_ENCRYPTION_KEY', async () => {
    const findings = await runChecks(
      rootContext({ API_ENCRYPTION_KEY: 'your_api_encryption_key' }),
      ['schema']
    )

    const finding = findings.find((item) => item.message.includes('API_ENCRYPTION_KEY'))
    expect(finding?.message).toContain('placeholder')
    expect(finding?.autofix).toBeDefined()
  })

  it('leaves an unset API_ENCRYPTION_KEY alone', async () => {
    const findings = await runChecks(rootContext({}), ['schema'])

    expect(findings.some((finding) => finding.message.includes('API_ENCRYPTION_KEY'))).toBe(false)
  })
})

describe('doctor --fix on copied .env.example files', () => {
  const simFile = path.join(fakeRoot, 'apps/sim/.env')
  const realtimeFile = path.join(fakeRoot, 'apps/realtime/.env')

  beforeEach(() => rmSync(fakeRoot, { recursive: true, force: true }))

  it('gives realtime the same new shared secrets as the app, never a placeholder', async () => {
    for (const [file, content] of [
      [
        simFile,
        'BETTER_AUTH_SECRET=your_secret_key\nINTERNAL_API_SECRET=your_internal_api_secret\n',
      ],
      [
        realtimeFile,
        'BETTER_AUTH_SECRET=your_better_auth_secret_min_32_chars\nINTERNAL_API_SECRET=your_internal_api_secret_min_32_chars\n',
      ],
    ] as const) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runDoctor({ fix: true, json: true })

    const sim = parseEnv(readFileSync(simFile, 'utf8'))
    const realtime = parseEnv(readFileSync(realtimeFile, 'utf8'))
    for (const key of ['BETTER_AUTH_SECRET', 'INTERNAL_API_SECRET']) {
      expect(sim.get(key)).toMatch(/^[0-9a-f]{64}$/)
      expect(realtime.get(key)).toBe(sim.get(key))
    }
  })
})

describe('doctor --fix with a placeholder database URL', () => {
  const simFile = path.join(fakeRoot, 'apps/sim/.env')
  const dbFile = path.join(fakeRoot, 'packages/db/.env')

  beforeEach(() => rmSync(fakeRoot, { recursive: true, force: true }))

  it('reports the mismatch but does not copy a URL whose password is still the placeholder', async () => {
    const realDsn = 'postgresql://postgres:real-password@localhost:5432/simstudio'
    for (const [file, content] of [
      [simFile, 'DATABASE_URL=postgresql://postgres:your_password@localhost:5432/simstudio\n'],
      [dbFile, `DATABASE_URL=${realDsn}\n`],
    ] as const) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, content)
    }

    const findings = await runChecks(loadCheckContext(false), ['consistency'])
    for (const finding of findings) finding.autofix?.()

    expect(parseEnv(readFileSync(dbFile, 'utf8')).get('DATABASE_URL')).toBe(realDsn)
    expect(
      findings.find((finding) => finding.message.startsWith('DATABASE_URL differs'))?.status
    ).toBe('fail')
  })
})

describe('doctor mirroring a shared setting into realtime', () => {
  const simFile = path.join(fakeRoot, 'apps/sim/.env')
  const realtimeFile = path.join(fakeRoot, 'apps/realtime/.env')

  beforeEach(() => rmSync(fakeRoot, { recursive: true, force: true }))

  it('replaces a realtime placeholder with the app value', async () => {
    const secret = 'a'.repeat(64)
    for (const [file, content] of [
      [simFile, `BETTER_AUTH_SECRET=${secret}\n`],
      [realtimeFile, 'BETTER_AUTH_SECRET=your_better_auth_secret_min_32_chars\n'],
    ] as const) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, content)
    }

    const findings = await runChecks(loadCheckContext(false), ['consistency'])
    for (const finding of findings) finding.autofix?.()

    expect(parseEnv(readFileSync(realtimeFile, 'utf8')).get('BETTER_AUTH_SECRET')).toBe(secret)
  })
})
