import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import path from 'node:path'
import {
  exchangeOnce,
  healthzResponseSchema,
  networkGateProof,
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_ROUTES,
  SANDBOX_NETWORK_GATE_PORT_ENV,
  sandboxAgentTokenDigest,
} from '@sim/sandbox-agent-protocol'
import { isAlive, readEvents, startTestAgent } from '@sim/sandbox-agent-protocol/testing'
import { generateId } from '@sim/utils/id'
import { randomInt } from '@sim/utils/random'
import { describe, expect, it, vi } from 'vitest'

const AGENT_ENTRY = path.resolve(__dirname, 'main.ts')

describe('authentication', () => {
  it('serves /healthz without a token and refuses every other route without the right one', async () => {
    const agent = await startTestAgent(AGENT_ENTRY)
    try {
      const health = await fetch(`${agent.baseUrl}${SANDBOX_AGENT_ROUTES.healthz}`)
      expect(healthzResponseSchema.parse(await health.json())).toMatchObject({ protocol: 1 })

      const route = `${agent.baseUrl}${SANDBOX_AGENT_ROUTES.fileStat}?path=/tmp`
      const attempts: Record<string, string>[] = [
        {},
        { Authorization: `Bearer ${agent.token}x` },
        { Authorization: `Basic ${agent.token}` },
        { Authorization: `Bearer${agent.token}` },
      ]
      for (const headers of attempts) {
        const response = await fetch(route, { headers })
        expect(response.status).toBe(401)
        expect(response.headers.get('www-authenticate')).toBe('Bearer')
        expect(await response.json()).toMatchObject({ error: { code: 'unauthorized' } })
      }
      const authorized = await fetch(route, { headers: { Authorization: `Bearer ${agent.token}` } })
      expect(authorized.status).toBe(200)
      const lowercase = await fetch(route, { headers: { Authorization: `bearer ${agent.token}` } })
      expect(lowercase.status).toBe(200)
      // RFC 6750 allows one or more spaces between the scheme and the token.
      const spaced = await fetch(route, { headers: { Authorization: `Bearer   ${agent.token}` } })
      expect(spaced.status).toBe(200)
    } finally {
      await agent.stop()
    }
  })
})

describe('helper processes', () => {
  it('starts its file worker with no SIM_SANDBOX_ variable a sandbox user could read', async () => {
    const agent = await startTestAgent(AGENT_ENTRY)
    try {
      const stat = await agent.request(`${SANDBOX_AGENT_ROUTES.fileStat}?path=/tmp`)
      expect(stat.status).toBe(200)
      const [workerPid] = execFileSync('pgrep', ['-P', String(agent.child.pid)], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
      // `ps e` appends the environment to the command line, as /proc/<pid>/environ holds it.
      const worker = execFileSync('ps', ['eww', '-o', 'command=', '-p', workerPid], {
        encoding: 'utf8',
      })
      expect(worker).toContain('file-worker')
      expect(worker).toContain(`HOME=${agent.root}`)
      expect(worker).not.toContain('SIM_SANDBOX_')
    } finally {
      await agent.stop()
    }
  })
})

describe('request limits', () => {
  it('refuses an oversized chunked JSON body that declares no length', async () => {
    const agent = await startTestAgent(AGENT_ENTRY)
    try {
      // Bounded (64 MiB, 64x the cap) so the client never uploads forever after the refusal.
      const chunk = new TextEncoder().encode(' '.repeat(64 * 1024))
      const totalChunks = 1024
      let pulled = 0
      const upload = new AbortController()
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulled === totalChunks) {
            controller.close()
            return
          }
          pulled++
          controller.enqueue(chunk)
        },
      })
      const init: RequestInit & { duplex: 'half' } = {
        method: 'POST',
        body,
        duplex: 'half',
        signal: AbortSignal.any([upload.signal, AbortSignal.timeout(10_000)]),
      }
      const response = await agent.request(SANDBOX_AGENT_ROUTES.processes, init)
      expect(response.status).toBe(413)
      expect(await response.json()).toMatchObject({ error: { code: 'too_large' } })
      upload.abort()
    } finally {
      await agent.stop()
    }
  })

  it('refuses requests beyond the in-flight cap before authenticating them', async () => {
    const agent = await startTestAgent(AGENT_ENTRY)
    const sockets: Socket[] = []
    try {
      // Raw sockets, so no client connection pool limits how many requests reach the agent: each
      // sends an authorized request whose body never arrives, holding its handler in flight.
      const port = Number(new URL(agent.baseUrl).port)
      for (let index = 0; index < 260; index++) {
        const socket = connect(port, '127.0.0.1')
        socket.on('error', () => {})
        socket.write(
          `POST ${SANDBOX_AGENT_ROUTES.lifetime} HTTP/1.1\r\nHost: agent\r\nAuthorization: Bearer ${agent.token}\r\nContent-Length: 64\r\n\r\n`
        )
        sockets.push(socket)
      }
      await vi.waitFor(
        async () => {
          const refused = await fetch(`${agent.baseUrl}${SANDBOX_AGENT_ROUTES.fileStat}?path=/tmp`)
          expect(refused.status).toBe(503)
          expect(await refused.json()).toMatchObject({ error: { code: 'overloaded' } })
        },
        { timeout: 10_000, interval: 100 }
      )
    } finally {
      for (const socket of sockets) socket.destroy()
      await agent.stop()
    }
  })
})

describe('lifetime', () => {
  it('extends by a relative duration and never shortens the deadline', async () => {
    const agent = await startTestAgent(AGENT_ENTRY)
    try {
      const extend = async (ttlMs: number) => {
        const response = await agent.request(SANDBOX_AGENT_ROUTES.lifetime, {
          method: 'POST',
          body: JSON.stringify({ ttlMs }),
        })
        return ((await response.json()) as { remainingMs: number }).remainingMs
      }
      const first = await extend(3_600_000)
      expect(first).toBeGreaterThan(3_590_000)
      expect(first).toBeLessThanOrEqual(3_600_000)
      expect(await extend(60_000)).toBeGreaterThan(3_500_000)
    } finally {
      await agent.stop()
    }
  })

  it('refuses a renewal past the 24-hour ceiling instead of granting it', async () => {
    const agent = await startTestAgent(AGENT_ENTRY)
    try {
      const response = await agent.request(SANDBOX_AGENT_ROUTES.lifetime, {
        method: 'POST',
        body: JSON.stringify({ ttlMs: SANDBOX_AGENT_MAX_TIMEOUT_MS + 1 }),
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } })
    } finally {
      await agent.stop()
    }
  })

  it('reports lifetime expiry to attached clients, kills every group, and exits 0', async () => {
    const agent = await startTestAgent(AGENT_ENTRY, {
      env: { [SANDBOX_AGENT_EXPIRES_AT_ENV]: String(Date.now() + 3_000) },
    })
    try {
      const pidFile = path.join(agent.root, `survivor-${generateId()}`)
      const stream = agent
        .startProcess({ shell: `sleep 600 & echo $! > ${pidFile}; wait`, timeoutMs: 60_000 })
        .then(readEvents)
      await vi.waitFor(() => expect(readFileSync(pidFile, 'utf8')).toMatch(/^\d+\n$/), {
        timeout: 5_000,
      })
      const grandchild = Number(readFileSync(pidFile, 'utf8'))
      expect((await stream).at(-1)).toMatchObject({
        type: 'exit',
        exitCode: 137,
        lifetimeExpired: true,
      })
      expect(await agent.exited).toBe(0)
      await vi.waitFor(() => expect(isAlive(grandchild)).toBe(false), { timeout: 5_000 })
    } finally {
      await agent.stop()
    }
  })

  it('refuses starts and renewals once the lifetime has ended, during the exit flush', async () => {
    const agent = await startTestAgent(AGENT_ENTRY, {
      env: { [SANDBOX_AGENT_EXPIRES_AT_ENV]: String(Date.now() + 2_000) },
    })
    try {
      const expiring = await readEvents(
        await agent.startProcess({ shell: 'sleep 600', timeoutMs: 60_000 })
      )
      expect(expiring.at(-1)).toMatchObject({ lifetimeExpired: true })

      const pidFile = path.join(agent.root, `late-${generateId()}`)
      const late = await readEvents(
        await agent.startProcess({ shell: `echo $$ > ${pidFile}; sleep 600`, timeoutMs: 60_000 })
      )
      expect(late).toEqual([expect.objectContaining({ type: 'rejected', reason: 'cancelled' })])
      expect(existsSync(pidFile)).toBe(false)

      const renewal = await agent.request(SANDBOX_AGENT_ROUTES.lifetime, {
        method: 'POST',
        body: JSON.stringify({ ttlMs: 3_600_000 }),
      })
      expect(await renewal.json()).toEqual({ remainingMs: 0 })
      expect(await agent.exited).toBe(0)
    } finally {
      await agent.stop()
    }
  })
})

describe('network gate', () => {
  it('serves nothing but the gate until opened, then stops answering probes', async () => {
    const nonce = 'ab'.repeat(16)
    const gatePort = randomInt(20_000, 30_000)
    const agent = await startTestAgent(AGENT_ENTRY, {
      env: { [SANDBOX_NETWORK_GATE_PORT_ENV]: String(gatePort) },
    })
    const probe = (line: string) =>
      exchangeOnce({ host: '127.0.0.1', port: gatePort }, line, { timeoutMs: 2_000 })
    try {
      const refused = await agent.startProcess({ argv: ['true'] })
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ error: { code: 'network_gate_closed' } })
      expect((await agent.request(`${SANDBOX_AGENT_ROUTES.fileStat}?path=/tmp`)).status).toBe(409)
      const unauthorized = await fetch(`${agent.baseUrl}${SANDBOX_AGENT_ROUTES.networkGate}`, {
        method: 'POST',
        body: JSON.stringify({ open: true }),
      })
      expect(unauthorized.status).toBe(401)

      const proof = networkGateProof(sandboxAgentTokenDigest(agent.token), nonce)
      expect((await probe(`${nonce}\n`)).reply).toBe(proof)
      expect((await probe(`${'x'.repeat(5_000)}\n`)).reply).toBe('')
      // Idle connections past the cap must not hide the gate from a real probe.
      const idle = Array.from({ length: 140 }, () => connect(gatePort, '127.0.0.1'))
      for (const socket of idle) socket.on('error', () => {})
      await Promise.all(idle.map((socket) => new Promise((done) => socket.once('connect', done))))
      expect((await probe(`${nonce}\n`)).reply).toBe(proof)
      for (const socket of idle) socket.destroy()

      const opened = await agent.request(SANDBOX_AGENT_ROUTES.networkGate, {
        method: 'POST',
        body: JSON.stringify({ open: true }),
      })
      expect(await opened.json()).toEqual({ open: true })
      expect((await agent.startProcess({ argv: ['true'] })).status).toBe(200)
      expect((await probe(`${nonce}\n`)).reply).toBe('')
    } finally {
      await agent.stop()
    }
  })
})
