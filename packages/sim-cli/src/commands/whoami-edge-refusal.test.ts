import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeConfigProfile, writeCredentialsProfile } from '../config/profile'

/** The page an AWS load balancer's WAF serves when it blocks a request before it reaches Sim. */
function edgeRefusal(status: number): string {
  return `<html>
<head><title>${status}</title></head>
<body>
<center><h1>${status}</h1></center>
<hr><center>awselb/2.0</center>
</body>
</html>`
}

interface WhoamiRun {
  exitCode: number | null
  stdout: string
}

describe('whoami behind an edge that answers HTML', () => {
  let server: Server
  let endpoint: string
  let dir: string
  /** When set, Sim answers the credential metadata read and the edge blocks only the rest. */
  let metaPassesEdge = false
  let edgeStatus = 403

  beforeAll(async () => {
    server = createServer((request, response) => {
      if (metaPassesEdge && request.url === '/api/v2/meta') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: { keyType: 'personal', expiresAt: null } }))
        return
      }
      response.writeHead(edgeStatus, { 'content-type': 'text/html', server: 'awselb/2.0' })
      response.end(edgeRefusal(edgeStatus))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  beforeEach(() => {
    metaPassesEdge = false
    edgeStatus = 403
    dir = mkdtempSync(join(tmpdir(), 'sim-cli-whoami-edge-'))
    vi.stubEnv('SIM_CONFIG_DIR', dir)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** Runs `whoami --output json` against the edge; without `apiKey` it uses the stored login. */
  function whoami(apiKey?: string): Promise<WhoamiRun> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      SIM_CONFIG_DIR: dir,
      SIM_ENDPOINT: endpoint,
      SIM_WORKSPACE: 'ws_1',
      SIM_NO_UPDATE_CHECK: '1',
      SIM_CLI_TELEMETRY_DISABLED: '1',
      NO_PROXY: '127.0.0.1',
    }
    Reflect.deleteProperty(env, 'SIM_PROFILE')
    if (apiKey) env.SIM_API_KEY = apiKey
    else Reflect.deleteProperty(env, 'SIM_API_KEY')
    const entrypoint = join(import.meta.dirname, '..', 'index.ts')
    const child = spawn('bun', [entrypoint, '--output', 'json', 'whoami'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    return new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (exitCode) => resolve({ exitCode, stdout }))
    })
  }

  function expectUnreachable(run: WhoamiRun, authenticated: boolean | null = null): void {
    const result = JSON.parse(run.stdout)
    expect(result.authenticated).toBe(authenticated)
    expect(result.verification.status).toBe('unreachable')
    expect(result.verification.detail).toContain('blocked before reaching Sim')
    expect(run.exitCode).toBe(2)
  }

  it('reports an API key the edge blocked as unreachable, not rejected', async () => {
    expectUnreachable(await whoami('sk-test'))
  }, 60_000)

  it('reports an API key the edge answered HTML 401 as unreachable, not rejected', async () => {
    edgeStatus = 401
    expectUnreachable(await whoami('sk-test'))
  }, 60_000)

  it('keeps a credential Sim accepted when the edge blocks the workspace read', async () => {
    metaPassesEdge = true
    expectUnreachable(await whoami('sk-test'), true)
  }, 60_000)

  it('does not blame the network when the workspace read answers an HTML 5xx', async () => {
    metaPassesEdge = true
    edgeStatus = 502
    const run = await whoami('sk-test')
    const result = JSON.parse(run.stdout)
    expect(result.verification.status).toBe('unreachable')
    expect(result.verification.detail).not.toContain('blocked before reaching Sim')
    expect(run.exitCode).toBe(2)
  }, 60_000)

  it('reports an OAuth refresh the edge blocked as unreachable, not rejected', async () => {
    writeConfigProfile('default', { endpoint })
    writeCredentialsProfile('default', {
      kind: 'oauth',
      oauth: {
        accessToken: 'expired-access',
        refreshToken: 'stored-refresh',
        expiresAt: 1,
        issuer: `${endpoint}/api/auth`,
        loginId: 'edge-test',
        scope: 'offline_access api:read',
      },
    })
    expectUnreachable(await whoami())
  }, 60_000)
})
