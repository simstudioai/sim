import { get as httpGet } from 'node:http'
import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import {
  createAuthFlow,
  createHandoffManager,
  type HandoffCallback,
  type HandoffCallbacks,
  type HandoffManagerDeps,
} from '@/main/handoff'
import type { EventRecorder } from '@/main/observability'

const _VALID_STATE = 'a'.repeat(32)
const VALID_TOKEN = 'tok_1234567890abcdef'

function makeEvents(): EventRecorder {
  return { filePath: '/tmp/none', record: vi.fn() }
}

function makeDeps(overrides: Partial<HandoffManagerDeps> = {}): HandoffManagerDeps {
  return {
    origin: () => 'https://sim.ai',
    openExternal: vi.fn(async () => true),
    events: makeEvents(),
    currentUserId: vi.fn(async () => 'user-1'),
    ...overrides,
  }
}

function makeCallbacks(overrides: Partial<HandoffCallbacks> = {}): HandoffCallbacks {
  return { onLogin: () => {}, onConnect: () => {}, ...overrides }
}

describe('createHandoffManager', () => {
  it('consume is single-use, state-bound, and TTL-bound', async () => {
    let nowValue = 1_000_000
    const deps = makeDeps({ now: () => nowValue })
    const manager = createHandoffManager(deps, makeCallbacks())
    await manager.begin()
    const state = new URL(vi.mocked(deps.openExternal).mock.calls[0][0]).searchParams.get(
      'state'
    ) as string

    expect(manager.consumeLogin('z'.repeat(32))).toBeNull()
    expect(manager.consumeLogin(state)).toEqual({})
    expect(manager.consumeLogin(state)).toBeNull()

    await manager.begin()
    const secondState = new URL(vi.mocked(deps.openExternal).mock.calls[1][0]).searchParams.get(
      'state'
    ) as string
    nowValue += 31 * 60 * 1000
    expect(manager.consumeLogin(secondState)).toBeNull()
    manager.clear()
  })

  it('loopback accepts one valid callback, rejects bad input, then closes', async () => {
    const received: HandoffCallback[] = []
    const deps = makeDeps()
    const manager = createHandoffManager(
      deps,
      makeCallbacks({ onLogin: (callback) => received.push(callback) })
    )
    await manager.begin()
    const landing = new URL(vi.mocked(deps.openExternal).mock.calls[0][0])
    const port = landing.searchParams.get('port') as string
    const state = landing.searchParams.get('state') as string
    const base = `http://127.0.0.1:${port}`

    expect((await fetch(`${base}/other`)).status).toBe(404)

    const badToken = await fetch(`${base}/auth/callback?token=bad token&state=${state}`)
    expect(badToken.status).toBe(400)
    expect(received).toHaveLength(0)

    const ok = await fetch(`${base}/auth/callback?token=${VALID_TOKEN}&state=${state}`, {
      redirect: 'manual',
    })
    // Hands the browser back to a real app page rather than serving HTML from
    // the main process, so the closing screen matches the rest of Sim.
    expect(ok.status).toBe(302)
    expect(ok.headers.get('location')).toBe('https://sim.ai/desktop/done?kind=auth')
    expect(received).toEqual([{ token: VALID_TOKEN, state }])

    await expect(
      fetch(`${base}/auth/callback?token=${VALID_TOKEN}&state=${state}`, { redirect: 'manual' })
    ).rejects.toThrow()
  })

  it('rejects a wrong-state callback without killing the sign-in', async () => {
    const received: HandoffCallback[] = []
    const deps = makeDeps()
    const manager = createHandoffManager(
      deps,
      makeCallbacks({ onLogin: (callback) => received.push(callback) })
    )
    await manager.begin()
    const landing = new URL(vi.mocked(deps.openExternal).mock.calls[0][0])
    const base = `http://127.0.0.1:${landing.searchParams.get('port')}`
    const state = landing.searchParams.get('state') as string

    // This port is reachable by any local process, and by any page the user
    // has open via a no-CORS GET. Tearing the one-shot server down before
    // checking the state let any of them cancel the sign-in.
    const wrongState = await fetch(
      `${base}/auth/callback?token=${VALID_TOKEN}&state=${'z'.repeat(32)}`,
      { redirect: 'manual' }
    )
    // A superseded or expired browser tab lands on a page that says to start
    // again from the app, not a bare error.
    expect(wrongState.status).toBe(302)
    expect(wrongState.headers.get('location')).toBe('https://sim.ai/desktop/done?kind=stale')
    expect(received).toHaveLength(0)

    const ok = await fetch(`${base}/auth/callback?token=${VALID_TOKEN}&state=${state}`, {
      redirect: 'manual',
    })
    expect(ok.status).toBe(302)
    expect(received).toEqual([{ token: VALID_TOKEN, state }])
  })

  it('refuses a request that does not address the loopback by name', async () => {
    const received: HandoffCallback[] = []
    const deps = makeDeps()
    const manager = createHandoffManager(
      deps,
      makeCallbacks({ onLogin: (callback) => received.push(callback) })
    )
    await manager.begin()
    const landing = new URL(vi.mocked(deps.openExternal).mock.calls[0][0])
    const state = landing.searchParams.get('state') as string

    // The DNS-rebinding shape: an attacker hostname resolving to 127.0.0.1.
    const status = await new Promise<number>((resolvePromise, rejectPromise) => {
      const request = httpGet(
        {
          host: '127.0.0.1',
          port: Number(landing.searchParams.get('port')),
          path: `/auth/callback?token=${VALID_TOKEN}&state=${state}`,
          headers: { Host: 'attacker.example' },
        },
        (response) => {
          response.resume()
          resolvePromise(response.statusCode ?? 0)
        }
      )
      request.on('error', rejectPromise)
    })

    expect(status).toBe(403)
    expect(received).toHaveLength(0)
    manager.clear()
  })

  it('consume enforces the handoff kind', async () => {
    const deps = makeDeps()
    const manager = createHandoffManager(deps, makeCallbacks())
    await manager.beginConnect('google-email')
    const state = new URL(vi.mocked(deps.openExternal).mock.calls[0][0]).searchParams.get(
      'state'
    ) as string
    expect(manager.consumeLogin(state)).toBeNull()
    expect(manager.consumeConnect(state)).toEqual({})
  })
})

describe('login handoff intent', () => {
  it('asks the browser for the chosen provider and returns to the requested page', async () => {
    const deps = makeDeps()
    const manager = createHandoffManager(deps, makeCallbacks())
    await manager.begin({ provider: 'google', returnPath: '/invite/abc' })
    const landing = new URL(vi.mocked(deps.openExternal).mock.calls[0][0])
    expect(landing.pathname).toBe('/desktop/auth')
    expect(landing.searchParams.get('provider')).toBe('google')
    // The return path never rides the browser URL; the app keeps it.
    expect(landing.searchParams.has('returnPath')).toBe(false)
    expect(manager.consumeLogin(landing.searchParams.get('state') as string)).toEqual({
      returnPath: '/invite/abc',
    })
  })
})

describe('login handoff landing', () => {
  it('lands on the app entry after redeeming the login token', async () => {
    const win = {
      isDestroyed: () => false,
      loadURL: vi.fn(async () => {}),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: {
        getURL: () => 'https://sim.ai/login',
        executeJavaScript: vi.fn(async () => 200),
      },
    }
    const flow = createAuthFlow({
      handoff: { consumeLogin: () => ({}) } as unknown as ReturnType<typeof createHandoffManager>,
      origin: () => 'https://sim.ai',
      events: makeEvents(),
      ensureMainWindow: async () => win as unknown as BrowserWindow,
    })

    await flow.handleCallback({ token: VALID_TOKEN, state: _VALID_STATE })

    expect(win.loadURL).toHaveBeenCalledExactlyOnceWith('https://sim.ai/home')
  })

  it('lands on the page the sign-in started from', async () => {
    const win = {
      isDestroyed: () => false,
      loadURL: vi.fn(async () => {}),
      show: vi.fn(),
      focus: vi.fn(),
      webContents: {
        getURL: () => 'https://sim.ai/login',
        executeJavaScript: vi.fn(async () => 200),
      },
    }
    const flow = createAuthFlow({
      handoff: {
        consumeLogin: () => ({ returnPath: '/invite/abc' }),
      } as unknown as ReturnType<typeof createHandoffManager>,
      origin: () => 'https://sim.ai',
      events: makeEvents(),
      ensureMainWindow: async () => win as unknown as BrowserWindow,
    })

    await flow.handleCallback({ token: VALID_TOKEN, state: _VALID_STATE })

    expect(win.loadURL).toHaveBeenCalledExactlyOnceWith('https://sim.ai/invite/abc')
  })
})

describe('connect handoff account pinning', () => {
  it('keeps a source request correlated across the browser and native completion', async () => {
    const deps = makeDeps()
    const manager = createHandoffManager(deps, makeCallbacks())
    try {
      const requestId = manager.prepareSourceConnect()
      expect(await manager.beginConnect('source', { sourceRequestId: requestId })).toBe(true)
      const landing = new URL(vi.mocked(deps.openExternal).mock.calls[0][0])
      expect(landing.searchParams.get('sourceRequestId')).toBe(requestId)
      expect(landing.searchParams.get('user')).toBe('user-1')
      expect(manager.consumeConnect(landing.searchParams.get('state')!)).toEqual({
        sourceRequestId: requestId,
      })
      expect(manager.consumeConnect(landing.searchParams.get('state')!)).toBeNull()
    } finally {
      manager.clear()
    }
  })

  it('pins the connect flow to the account the app is signed in as', async () => {
    // The OAuth flow runs in the browser under the BROWSER's session, which is
    // a different row from the app's — without this the credential would attach
    // to whichever account the browser happens to be signed into.
    const deps = makeDeps({ currentUserId: vi.fn(async () => 'desktop-user') })
    const manager = createHandoffManager(deps, makeCallbacks())

    expect(await manager.beginConnect('google-email')).toBe(true)

    const landing = new URL(vi.mocked(deps.openExternal).mock.calls[0][0])
    expect(landing.pathname).toBe('/desktop/connect')
    expect(landing.searchParams.get('user')).toBe('desktop-user')
    manager.clear()
  })
})
