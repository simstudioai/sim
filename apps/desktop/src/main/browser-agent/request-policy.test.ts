import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UrlGuardResult } from '@/main/browser-agent/url-guard'

vi.mock('electron', () => import('@/test/electron-mock'))
const guards = vi.hoisted(() => ({
  checkAgentUrl: vi.fn(async (): Promise<UrlGuardResult> => ({ ok: true })),
  isBlockedSubresourceUrl: vi.fn(async () => false),
}))
vi.mock('@/main/browser-agent/url-guard', () => guards)

import { net, type WebContents, WebContentsView } from 'electron'
import { registerAgentNavigation, registerAgentWebContents } from '@/main/browser-agent/registry'
import {
  allowBrowserRequest as allowRequest,
  explainRefusedNavigation,
  handleBrowserRequest,
} from '@/main/browser-agent/request-policy'
import { agentSecrets } from '@/main/browser-credentials/agent-secrets'

/** A session that reaches every host directly, as most networks do. */
const DIRECT_SESSION = { resolveProxy: async () => 'DIRECT' }
const allowBrowserRequest = (details: Parameters<typeof allowRequest>[0]) =>
  allowRequest(details, DIRECT_SESSION)

describe('authenticated browser request policy', () => {
  beforeEach(() => {
    guards.checkAgentUrl.mockResolvedValue({ ok: true })
    guards.isBlockedSubresourceUrl.mockResolvedValue(false)
  })

  it.each(['script', 'font', 'image', 'xhr'] as const)(
    'rejects unsupported schemes before the %s host guard',
    async (resourceType) => {
      for (const url of [
        'file:///etc/passwd',
        'chrome://settings/',
        'chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/x.js',
        'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai.evil.test/x.js',
        'chrome://resources.evil.test/x.js',
        'javascript:alert(1)',
        'ftp://example.com/file',
        'not a url',
      ]) {
        expect(await allowBrowserRequest({ url, method: 'GET', resourceType }), url).toBe(false)
      }
      expect(guards.isBlockedSubresourceUrl).not.toHaveBeenCalled()
    }
  )

  it('admits only the built-in PDF viewer and its packaged resources outside http(s)', async () => {
    const contents = new WebContentsView().webContents
    guards.checkAgentUrl.mockResolvedValue({ ok: false })
    guards.isBlockedSubresourceUrl.mockResolvedValue(true)
    const request = (url: string, resourceType: 'subFrame' | 'script') =>
      allowBrowserRequest({ webContents: contents, url, method: 'GET', resourceType })

    expect(
      await request('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', 'subFrame')
    ).toBe(true)
    expect(await request('chrome://resources/js/assert.js', 'script')).toBe(true)
    expect(
      await request('chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/x.js', 'script')
    ).toBe(false)
    expect(await request('chrome://settings/', 'subFrame')).toBe(false)
  })

  it('confines the shared session to the exact configured origin', async () => {
    const contents = new WebContentsView().webContents
    registerAgentWebContents(contents, 'https://www.dev.sim.ai')
    for (const url of [
      'https://www.sim.ai/home',
      'https://www.dev.sim.ai.evil.test/',
      'https://www.dev.sim.ai:444/home',
    ]) {
      expect(
        await allowBrowserRequest({
          webContents: contents,
          url,
          method: 'GET',
          resourceType: 'mainFrame',
        })
      ).toBe(false)
    }
    expect(guards.checkAgentUrl).not.toHaveBeenCalled()
    expect(
      await allowBrowserRequest({
        webContents: contents,
        url: 'https://www.dev.sim.ai/home',
        method: 'GET',
        resourceType: 'mainFrame',
      })
    ).toBe(true)
    expect(guards.checkAgentUrl).toHaveBeenCalledOnce()
  })

  it('routes session changes before allowing their network request', async () => {
    const contents = new WebContentsView().webContents
    registerAgentWebContents(contents)
    const route = vi.fn(() => true)
    registerAgentNavigation(contents, route)
    expect(
      await allowBrowserRequest({
        webContents: contents,
        url: 'https://www.dev.sim.ai/home',
        method: 'GET',
        resourceType: 'mainFrame',
      })
    ).toBe(false)
    expect(route).toHaveBeenCalledWith('https://www.dev.sim.ai/home', 'GET')
    expect(guards.checkAgentUrl).not.toHaveBeenCalled()
  })

  it('keeps frame and subresource network checks on authenticated pages', async () => {
    const contents = new WebContentsView().webContents
    registerAgentWebContents(contents, 'https://www.dev.sim.ai')
    guards.checkAgentUrl.mockResolvedValue({ ok: false })
    guards.isBlockedSubresourceUrl.mockResolvedValue(true)
    const url = 'http://169.254.169.254/'
    expect(
      await allowBrowserRequest({
        webContents: contents,
        url,
        method: 'GET',
        resourceType: 'subFrame',
      })
    ).toBe(false)
    expect(
      await allowBrowserRequest({ webContents: contents, url, method: 'GET', resourceType: 'xhr' })
    ).toBe(false)
    expect(guards.isBlockedSubresourceUrl).toHaveBeenCalledTimes(2)
  })

  it('fails closed on guard errors and tolerates a loader disappearing during DNS', async () => {
    guards.checkAgentUrl.mockRejectedValue(new Error('DNS failed'))
    const callback = vi.fn(() => {
      throw new Error('Loader gone')
    })
    handleBrowserRequest(
      { url: 'https://example.com', method: 'GET', resourceType: 'mainFrame' },
      DIRECT_SESSION,
      callback
    )
    await vi.waitFor(() => expect(callback).toHaveBeenCalledExactlyOnceWith({ cancel: true }))
  })

  describe('explaining a refused page load', () => {
    const refused = (url: string) => ({
      kind: 'load-error' as const,
      code: -20,
      description: 'ERR_BLOCKED_BY_CLIENT',
      url,
    })
    const loadPage = (contents: WebContents, url: string) =>
      allowBrowserRequest({ webContents: contents, url, method: 'GET', resourceType: 'mainFrame' })

    it('reports a host that cannot be looked up while offline as offline', async () => {
      const contents = new WebContentsView().webContents
      const url = 'https://gone.example/'
      guards.checkAgentUrl.mockResolvedValue({ ok: false, refusal: 'unresolved' })
      vi.mocked(net.isOnline).mockReturnValueOnce(false)

      expect(await loadPage(contents, url)).toBe(false)
      expect(explainRefusedNavigation(contents, refused(url))).toMatchObject({
        code: -106,
        description: 'ERR_INTERNET_DISCONNECTED',
      })
    })

    it('reports an address carrying a filled password as refused for that, matched by its redacted form', async () => {
      const contents = new WebContentsView().webContents
      agentSecrets.rememberAgentFill('hunter22', contents, 'https://example.com')
      try {
        const url = 'https://example.com/next?pw=hunter22'
        expect(await loadPage(contents, url)).toBe(false)
        const issue = explainRefusedNavigation(
          contents,
          refused(agentSecrets.redact(url, contents))
        )
        expect(issue).toMatchObject({ code: -20, refusal: 'password-in-address' })
      } finally {
        agentSecrets.clear()
      }
    })

    it('says a form sent between Sim and another site was refused, and a moved GET was not', async () => {
      const contents = new WebContentsView().webContents
      registerAgentWebContents(contents)
      registerAgentNavigation(contents, () => true)
      const url = 'https://www.dev.sim.ai/sso/callback'
      const submit = (method: string) =>
        allowBrowserRequest({ webContents: contents, url, method, resourceType: 'mainFrame' })

      expect(await submit('POST')).toBe(false)
      expect(explainRefusedNavigation(contents, refused(url))).toMatchObject({
        code: -20,
        refusal: 'cross-session-form',
      })

      expect(await submit('GET')).toBe(false)
      expect(explainRefusedNavigation(contents, refused(url))).not.toHaveProperty('refusal')
    })
  })
})
