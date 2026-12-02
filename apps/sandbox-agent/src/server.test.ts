import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  healthzResponseSchema,
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_ROUTES,
} from '@sim/sandbox-agent-protocol'
import { generateId } from '@sim/utils/id'
import { describe, expect, it, vi } from 'vitest'
import { isAlive, startTestAgent } from '@/test-agent'

describe('authentication', () => {
  it('serves /healthz without a token and refuses every other route without the right one', async () => {
    const agent = await startTestAgent()
    try {
      const health = await fetch(`${agent.baseUrl}${SANDBOX_AGENT_ROUTES.healthz}`)
      expect(healthzResponseSchema.parse(await health.json())).toMatchObject({ protocol: 1 })

      const route = `${agent.baseUrl}${SANDBOX_AGENT_ROUTES.fileStat}?path=/tmp`
      const attempts: Record<string, string>[] = [
        {},
        { Authorization: `Bearer ${agent.token}x` },
        { Authorization: `Basic ${agent.token}` },
        { Authorization: `Bearer  ${agent.token}` },
      ]
      for (const headers of attempts) {
        const response = await fetch(route, { headers })
        expect(response.status).toBe(401)
        expect(response.headers.get('www-authenticate')).toBe('Bearer')
        expect(await response.json()).toMatchObject({ error: { code: 'unauthorized' } })
      }
      const authorized = await fetch(route, { headers: { Authorization: `Bearer ${agent.token}` } })
      expect(authorized.status).toBe(200)
    } finally {
      await agent.stop()
    }
  })
})

describe('lifetime', () => {
  it('never shortens the deadline', async () => {
    const agent = await startTestAgent()
    try {
      const extend = async (expiresAtMs: number) => {
        const response = await agent.request(SANDBOX_AGENT_ROUTES.lifetime, {
          method: 'POST',
          body: JSON.stringify({ expiresAtMs }),
        })
        return ((await response.json()) as { expiresAtMs: number }).expiresAtMs
      }
      const later = Date.now() + 3_600_000
      expect(await extend(later)).toBe(later)
      expect(await extend(later - 60_000)).toBe(later)
    } finally {
      await agent.stop()
    }
  })

  it('kills every process group and exits 0 when the deadline passes', async () => {
    const agent = await startTestAgent({
      env: { [SANDBOX_AGENT_EXPIRES_AT_ENV]: String(Date.now() + 3_000) },
    })
    try {
      const pidFile = path.join(agent.root, `survivor-${generateId()}`)
      void agent.startProcess({
        shell: `sleep 600 & echo $! > ${pidFile}; wait`,
        timeoutMs: 60_000,
      })
      await vi.waitFor(() => expect(readFileSync(pidFile, 'utf8')).toMatch(/^\d+\n$/), {
        timeout: 5_000,
      })
      const grandchild = Number(readFileSync(pidFile, 'utf8'))
      expect(await agent.exited).toBe(0)
      await vi.waitFor(() => expect(isAlive(grandchild)).toBe(false), { timeout: 5_000 })
    } finally {
      await agent.stop()
    }
  })
})
