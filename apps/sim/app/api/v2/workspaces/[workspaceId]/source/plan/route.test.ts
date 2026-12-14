import {
  V2_PREAUTH_RATE_LIMIT_ALLOWED,
  v2ApiKeyAuthModuleMock,
  v2RateLimiterModuleMock,
  v2RouteMocks,
} from '@sim/testing'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ plan: vi.fn() }))

vi.mock('@/lib/api/server/routes/v2-api-key-auth', () => v2ApiKeyAuthModuleMock)
vi.mock('@/lib/core/rate-limiter', () => v2RateLimiterModuleMock)
vi.mock('@/lib/workspace-source/application/apply-workspace-source', () => ({
  planWorkspaceSource: { operation: { id: 'workspaces.source.plan' }, execute: mocks.plan },
}))

import { POST } from '@/app/api/v2/workspaces/[workspaceId]/source/plan/route'

const WORKSPACE_ID = '11111111-2222-4333-8444-555555555555'

const auth = {
  principal: {
    kind: 'workspace_api_key' as const,
    workspaceId: WORKSPACE_ID,
    keyId: 'key-1',
    access: 'read' as const,
  },
  rateLimitSubjectIds: ['api-key:key-1', `workspace:${WORKSPACE_ID}`] as const,
  rateLimitSubscription: null,
  keyType: 'workspace' as const,
}

/** The next request is sent with a personal key of its own user, a caller apart from `auth`'s. */
function asCaller(userId: string) {
  v2RouteMocks.authenticate.mockResolvedValueOnce({
    principal: { kind: 'personal_api_key', userId, keyId: `key-${userId}`, access: 'read' },
    rateLimitSubjectIds: [`api-key:key-${userId}`, `user:${userId}`],
    rateLimitSubscription: null,
    keyType: 'personal',
  })
}

/** A plan whose body declares no length, so it reserves a body at the cap, and never arrives. */
function stalledPlan(onRead: () => void) {
  return POST(
    new NextRequest(`http://localhost:3000/api/v2/workspaces/${WORKSPACE_ID}/source/plan`, {
      method: 'POST',
      headers: { 'x-api-key': 'key', 'content-type': 'application/json' },
      body: new ReadableStream(
        {
          pull() {
            onRead()
            return new Promise<void>(() => {})
          },
        },
        { highWaterMark: 0 }
      ),
      duplex: 'half',
    }),
    { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) }
  )
}

const WORKFLOW = "// @sim-sdk 1\nexport default workflow('W', () => {})\n"

/** Units each limiter key was charged. */
const charged = new Map<string, number>()

function plan(files: Record<string, string>) {
  return POST(
    new NextRequest(`http://localhost:3000/api/v2/workspaces/${WORKSPACE_ID}/source/plan`, {
      method: 'POST',
      headers: { 'x-api-key': 'key', 'content-type': 'application/json' },
      body: JSON.stringify({ files, kinds: ['workflow'] }),
    }),
    { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) }
  )
}

describe('POST /api/v2/workspaces/{workspaceId}/source/plan', () => {
  afterEach(() => {
    resetEnvMock()
    vi.useRealTimers()
  })

  beforeEach(() => {
    charged.clear()
    v2RouteMocks.authenticate.mockResolvedValue(auth)
    v2RouteMocks.preauthRate.mockResolvedValue(V2_PREAUTH_RATE_LIMIT_ALLOWED)
    v2RouteMocks.operationRate.mockImplementation(async (key: string, _config, cost = 1) => {
      charged.set(key, (charged.get(key) ?? 0) + cost)
      return {
        allowed: true,
        remaining: 1,
        resetAt: new Date('2026-01-01T01:00:00.000Z'),
        retryAfterMs: 0,
      }
    })
    mocks.plan.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      dryRun: true,
      plan: [],
      applied: [],
      needBlobs: [],
      files: {},
      base: { version: 1, workspaceId: WORKSPACE_ID, resources: {} },
      diagnostics: [],
    })
  })

  it('charges a plan one unit per workflow folder it evaluates, as an apply is charged', async () => {
    const response = await plan({
      'workflows/a/workflow.ts': WORKFLOW,
      'workflows/b/workflow.ts': WORKFLOW,
      'workflows/c/workflow.ts': WORKFLOW,
    })

    expect(response.status).toBe(200)
    expect(Math.max(...charged.values())).toBe(3)
  })

  it('answers a plan with at most 1000 findings, however many its workflows hold', async () => {
    mocks.plan.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      dryRun: true,
      plan: [],
      applied: [],
      needBlobs: [],
      files: {},
      base: { version: 1, workspaceId: WORKSPACE_ID, resources: {} },
      diagnostics: Array.from({ length: 1_200 }, (_, index) => ({
        code: 'W_CANON_UNRESOLVED_ID' as const,
        severity: 'warning' as const,
        message: `Table gone-${index} no longer exists.`,
        kind: 'workflow' as const,
        key: `w${index}`,
      })),
    })

    const response = await plan({ 'workflows/a/workflow.ts': WORKFLOW })
    const { data } = await response.json()

    expect(response.status).toBe(200)
    expect(data.diagnostics).toHaveLength(1_001)
    expect(data.diagnostics.at(-1)).toMatchObject({ code: 'I_FINDINGS_TRUNCATED' })
  })

  it('reads a body past the 10 MiB proxy ceiling whole, as a large table rows file sends', async () => {
    const rows = `${'{"code":"a","note":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"}\n'.repeat(160_000)}`

    const response = await plan({ 'tables/leads.rows.jsonl': rows })

    expect(response.status).toBe(200)
    expect(mocks.plan.mock.calls[0][0].input.files['tables/leads.rows.jsonl']).toBe(rows)
  })

  it('refuses a body unread with 429 once the plans in flight hold as many bodies as their slots, and frees the room of every answered request', async () => {
    const result = await mocks.plan()
    const finish: Array<() => void> = []
    mocks.plan.mockImplementation(
      () => new Promise((resolve) => finish.push(() => resolve(result)))
    )
    // No declared length, so each reserves a body at the cap: four callers fill the lane.
    const running = Array.from({ length: 4 }, (_, caller) => {
      asCaller(`filler-${caller}`)
      return plan({ 'workflows/a/workflow.ts': WORKFLOW })
    })
    await vi.waitFor(() => expect(finish).toHaveLength(4))

    let read = false
    const unread = await POST(
      new NextRequest(`http://localhost:3000/api/v2/workspaces/${WORKSPACE_ID}/source/plan`, {
        method: 'POST',
        headers: { 'x-api-key': 'key', 'content-type': 'application/json', 'content-length': '2' },
        body: new ReadableStream(
          {
            pull(controller) {
              read = true
              controller.enqueue(new TextEncoder().encode('{}'))
              controller.close()
            },
          },
          { highWaterMark: 0 }
        ),
        duplex: 'half',
      }),
      { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) }
    )
    expect(unread.status).toBe(429)
    expect(read).toBe(false)

    for (const done of finish) done()
    await Promise.all(running)
    mocks.plan.mockResolvedValue(result)
    // More malformed bodies one after another than the lane holds at once: each frees its room.
    for (let attempt = 0; attempt < 5; attempt++) {
      const malformed = await POST(
        new NextRequest(`http://localhost:3000/api/v2/workspaces/${WORKSPACE_ID}/source/plan`, {
          method: 'POST',
          headers: { 'x-api-key': 'key', 'content-type': 'application/json' },
          body: '{',
        }),
        { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) }
      )
      expect(malformed.status).toBe(400)
    }
    expect((await plan({ 'workflows/a/workflow.ts': WORKFLOW })).status).toBe(200)
  })

  it('answers 404 on the dedicated MCP host before admitting the caller or reading the body', async () => {
    const MCP_HOST = 'mcp.sim.test'
    setEnv({ SIM_MCP_URL: `https://${MCP_HOST}/mcp` })
    const request = new NextRequest(
      `http://${MCP_HOST}/api/v2/workspaces/${WORKSPACE_ID}/source/plan`,
      {
        method: 'POST',
        headers: { 'x-api-key': 'key', 'content-type': 'application/json', host: MCP_HOST },
        body: JSON.stringify({ files: {}, kinds: ['workflow'] }),
      }
    )

    const response = await POST(request, { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) })

    expect(response.status).toBe(404)
    expect(request.bodyUsed).toBe(false)
    expect(v2RouteMocks.authenticate).not.toHaveBeenCalled()
    expect(mocks.plan).not.toHaveBeenCalled()
  })

  it('holds one caller to a cap’s worth of bodies, so its burst leaves room for another caller', async () => {
    const result = await mocks.plan()
    const finish: Array<() => void> = []
    mocks.plan.mockImplementation(
      () => new Promise((resolve) => finish.push(() => resolve(result)))
    )
    // Each declares no length, so each would reserve a body at the cap.
    const burst = Array.from({ length: 4 }, () => plan({ 'workflows/a/workflow.ts': WORKFLOW }))
    await vi.waitFor(() => expect(finish).toHaveLength(1))

    asCaller('other')
    const other = plan({ 'workflows/a/workflow.ts': WORKFLOW })
    await vi.waitFor(() => expect(finish).toHaveLength(2))
    for (const done of finish) done()

    expect((await other).status).toBe(200)
    expect((await Promise.all(burst)).map((response) => response.status).sort()).toEqual([
      200, 429, 429, 429,
    ])
  })

  it('refuses a body that stalls past its read deadline with 408 and frees its room', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let reading: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      reading = resolve
    })
    const stalled = stalledPlan(reading)
    await started

    await vi.advanceTimersByTimeAsync(5 * 60_000)

    expect((await stalled).status).toBe(408)
    expect(mocks.plan).not.toHaveBeenCalled()
    // The same caller's next body at the cap is admitted: the stalled one no longer holds its room.
    expect((await plan({ 'workflows/a/workflow.ts': WORKFLOW })).status).toBe(200)
  })
})
