import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

const { mockOpenAppLinkWithConsent } = vi.hoisted(() => ({
  mockOpenAppLinkWithConsent: vi.fn(async () => true),
}))
vi.mock('@/main/app-links', () => ({ openAppLinkWithConsent: mockOpenAppLinkWithConsent }))

import type { WebContents } from 'electron'
import { shell } from 'electron'
import { attachWindowOpenPolicy } from '@/main/windows'

const APP = 'https://sim.ai'

interface FakeContents {
  setWindowOpenHandler: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
  downloadURL: ReturnType<typeof vi.fn>
  handler?: (details: { url: string; frameName: string }) => { action: string }
}

function makeContents(): FakeContents {
  const contents: FakeContents = {
    setWindowOpenHandler: vi.fn((handler) => {
      contents.handler = handler
    }),
    on: vi.fn(),
    downloadURL: vi.fn(),
  }
  return contents
}

describe('attachWindowOpenPolicy', () => {
  beforeEach(() => {
    vi.mocked(shell.openExternal).mockClear()
  })

  function setup({
    allowHttpLocalhost = false,
    platform = 'darwin',
  }: {
    allowHttpLocalhost?: boolean
    platform?: NodeJS.Platform
  } = {}) {
    const contents = makeContents()
    const openAppWindow = vi.fn()
    attachWindowOpenPolicy(contents as unknown as WebContents, {
      appOrigin: () => APP,
      openAppWindow,
      allowHttpLocalhost,
      isExitCommitted: () => false,
      platform,
    })
    return { contents, openAppWindow }
  }

  it.each(['darwin', 'win32'] as const)('allows the MCP OAuth popup isolated on %s', (platform) => {
    const { contents } = setup({ platform })
    const result = contents.handler?.({
      url: 'https://mcp.example/authorize',
      frameName: 'mcp-oauth-s1',
    })
    expect(result).toEqual({
      action: 'allow',
      overrideBrowserWindowOptions: expect.objectContaining({
        webPreferences: expect.objectContaining({
          preload: undefined,
          additionalArguments: [],
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
        }),
      }),
    })
  })

  it('denies non-web schemes without opening anything', () => {
    const { contents, openAppWindow } = setup()
    const result = contents.handler?.({ url: 'javascript:alert(1)', frameName: '' })
    expect(result).toEqual({ action: 'deny' })
    expect(shell.openExternal).not.toHaveBeenCalled()
    expect(openAppWindow).not.toHaveBeenCalled()
  })

  it('opens a plain http link the user clicked in the system browser', () => {
    const { contents } = setup()
    const result = contents.handler?.({ url: 'http://intranet.example/report', frameName: '' })
    expect(result).toEqual({ action: 'deny' })
    expect(shell.openExternal).toHaveBeenCalledWith('http://intranet.example/report')
  })

  it('asks before handing a link to another app to the OS', () => {
    mockOpenAppLinkWithConsent.mockClear()
    const { contents } = setup()
    const result = contents.handler?.({ url: 'zoommtg://zoom.us/join?confno=1', frameName: '' })
    expect(result).toEqual({ action: 'deny' })
    expect(mockOpenAppLinkWithConsent).toHaveBeenCalledWith(
      'zoommtg://zoom.us/join?confno=1',
      contents
    )
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  describe('window.open from inside a popup', () => {
    /**
     * Mirrors real popup creation: the app window allows the MCP OAuth popup,
     * Electron fires did-create-window, and the policy re-attaches itself to the
     * child, so a third-party page in the popup hits the child's handler. Runs
     * with the dev/self-host loopback allowance on, the most permissive config.
     */
    function openPopupChild() {
      const ctx = setup({ allowHttpLocalhost: true })
      expect(
        ctx.contents.handler?.({ url: 'https://mcp.example/authorize', frameName: 'mcp-oauth-s1' })
      ).toMatchObject({ action: 'allow' })
      const childContents = makeContents()
      const didCreateWindow = ctx.contents.on.mock.calls.find(
        ([event]) => event === 'did-create-window'
      )?.[1] as (child: unknown, details: { url: string; frameName: string }) => void
      didCreateWindow(
        { webContents: childContents },
        { url: 'https://mcp.example/authorize', frameName: 'mcp-oauth-s1' }
      )
      return { ...ctx, childContents }
    }

    it('refuses a link to another app without prompting', () => {
      mockOpenAppLinkWithConsent.mockClear()
      const { childContents } = openPopupChild()
      const result = childContents.handler?.({
        url: 'zoommtg://zoom.us/join?confno=1',
        frameName: '',
      })
      expect(result).toEqual({ action: 'deny' })
      expect(mockOpenAppLinkWithConsent).not.toHaveBeenCalled()
      expect(shell.openExternal).not.toHaveBeenCalled()
    })

    it('keeps plain http out of the system browser but still opens https', () => {
      const { childContents } = openPopupChild()
      for (const url of ['http://evil.example/x', 'http://127.0.0.1:8080/x']) {
        expect(childContents.handler?.({ url, frameName: '' })).toEqual({ action: 'deny' })
      }
      expect(shell.openExternal).not.toHaveBeenCalled()
      childContents.handler?.({ url: 'https://mcp.example/help', frameName: '' })
      expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith('https://mcp.example/help')
    })

    it('keeps plain http out of the system browser from a blank child it opens', () => {
      const { childContents } = openPopupChild()
      expect(childContents.handler?.({ url: 'about:blank', frameName: '' })).toMatchObject({
        action: 'allow',
      })
      const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>()
      const grandchild = {
        isDestroyed: vi.fn(() => false),
        close: vi.fn(),
        webContents: {
          on: vi.fn((event: string, listener: never) => listeners.set(event, listener)),
          off: vi.fn(),
          setWindowOpenHandler: vi.fn(),
        },
      }
      const didCreateWindow = childContents.on.mock.calls.find(
        ([event]) => event === 'did-create-window'
      )?.[1] as (child: unknown, details: { url: string; frameName: string }) => void
      didCreateWindow(grandchild, { url: 'about:blank', frameName: '' })
      listeners.get('will-navigate')?.({ preventDefault: vi.fn() }, 'http://127.0.0.1:8080/x')
      expect(shell.openExternal).not.toHaveBeenCalled()
      expect(grandchild.close).toHaveBeenCalled()
    })
  })

  describe('blank-then-assign children', () => {
    /**
     * Mirrors what the renderer really does: `window.open('about:blank', name)`
     * inside the click, then assigns the real URL once an await settles.
     */
    function openBlankChild(frameName: string) {
      const ctx = setup()
      const opened = ctx.contents.handler?.({ url: 'about:blank', frameName })
      expect(opened).toMatchObject({ action: 'allow' })
      const listeners = new Map<string, (event: { preventDefault(): void }, url: string) => void>()
      const child = {
        isDestroyed: vi.fn(() => false),
        close: vi.fn(),
        webContents: {
          on: vi.fn((event: string, listener: never) => listeners.set(event, listener)),
          off: vi.fn((event: string) => listeners.delete(event)),
          setWindowOpenHandler: vi.fn(),
        },
      }
      const didCreateWindow = ctx.contents.on.mock.calls.find(
        ([event]) => event === 'did-create-window'
      )?.[1] as (child: unknown, details: { url: string; frameName: string }) => void
      didCreateWindow(child, { url: 'about:blank', frameName })
      const navigate = (url: string) => {
        const preventDefault = vi.fn()
        listeners.get('will-navigate')?.({ preventDefault }, url)
        return preventDefault
      }
      return { ...ctx, child, navigate }
    }

    it('keeps the MCP authorization page in the isolated popup', () => {
      const { child, navigate } = openBlankChild('mcp-oauth-s1')
      const preventDefault = navigate('https://mcp.example/authorize?state=x')
      expect(preventDefault).not.toHaveBeenCalled()
      expect(child.close).not.toHaveBeenCalled()
      expect(shell.openExternal).not.toHaveBeenCalled()
      // Later hops (provider login, the app-origin callback) follow the popup policy.
      expect(navigate('https://mcp.example/login')).not.toHaveBeenCalled()
      expect(navigate('https://sim.ai/api/mcp/oauth/callback?code=c')).not.toHaveBeenCalled()
      expect(child.close).not.toHaveBeenCalled()
    })

    it('does not let an http page ride the MCP popup name in-app', () => {
      const { child, navigate } = openBlankChild('mcp-oauth-s1')
      expect(navigate('http://mcp.example/authorize')).toHaveBeenCalled()
      expect(child.close).toHaveBeenCalled()
    })

    it('downloads an API URL assigned to a blank child from the window that opened it', () => {
      const { child, contents, navigate, openAppWindow } = openBlankChild('')
      const file = `${APP}/api/files/serve/key`
      expect(navigate(file)).toHaveBeenCalled()
      expect(contents.downloadURL).toHaveBeenCalledExactlyOnceWith(file)
      expect(openAppWindow).not.toHaveBeenCalled()
      expect(child.close).toHaveBeenCalled()
    })

    it('still hands other blank children off to the system browser', () => {
      const { child, navigate } = openBlankChild('')
      expect(navigate('https://billing.stripe.com/session/x')).toHaveBeenCalled()
      expect(shell.openExternal).toHaveBeenCalledWith('https://billing.stripe.com/session/x')
      expect(child.close).toHaveBeenCalled()
    })
  })
})
