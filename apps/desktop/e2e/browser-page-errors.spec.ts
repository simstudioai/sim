import { join } from 'node:path'
import type { BrowserPageState } from '@sim/browser-protocol'
import { openShell, panelAction, serveShellAndSite } from './browser-page'
import {
  bundleSimFixture,
  type DesktopBridge,
  expect,
  SIM_DIR,
  test,
  ToolAuthorizer,
} from './harness'

const SCOPE = 'browser-page-errors-e2e'
const SHELL = { heading: 'Browser errors fixture', top: 80 }

type FixtureGlobals = DesktopBridge & { pageState?: BrowserPageState | null }

/**
 * What a failed page load leaves behind: the issue the shell is told to show,
 * and the history Back and Forward move through.
 */
test('failed page loads report their cause and sit in history like Chrome', async ({ desktop }) => {
  const bundle = await bundleSimFixture({
    source: `import { useBrowserSessionStore as store } from ${JSON.stringify(join(SIM_DIR, 'stores/browser-session/store.ts'))};
const scope = ${JSON.stringify(SCOPE)};
globalThis.simDesktop.browserAgent.onPageState(state => store.getState().setPageState(state));
store.subscribe(state => { globalThis.pageState = state.sessions[scope]?.pageState ?? null });`,
  })
  const authorizer = new ToolAuthorizer('browser-errors')
  const server = await serveShellAndSite({
    ...SHELL,
    bundle,
    authorizer,
    site: (request, response, url) => {
      if (url.pathname === '/broken') {
        response.destroy()
        return
      }
      if (url.pathname === '/to-private') {
        response.writeHead(302, { Location: 'http://10.0.0.1/' })
        response.end()
        return
      }
      if (url.pathname === '/truncated') {
        // The page commits and renders, then its body is cut short.
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.write(`<!doctype html><title>truncated</title><p>${'partial '.repeat(800)}`)
        setTimeout(() => request.socket.destroy(), 200)
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end(`<!doctype html><title>${url.pathname.slice(1)}</title>`)
    },
  })
  try {
    const { site } = server
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await openShell(app, SCOPE, SHELL)
    const pageState = () => shell.evaluate(() => (globalThis as FixtureGlobals).pageState ?? null)
    const issue = async () => (await pageState())?.issue ?? null
    const navigate = (url: string) => panelAction(shell, SCOPE, { action: 'navigate', url })
    const agent = (
      tool: 'browser_go_back' | 'browser_go_forward' | 'browser_navigate',
      args: Record<string, unknown> = {}
    ) =>
      shell.evaluate(
        ({ callId, tool, args, scope }) =>
          (globalThis as DesktopBridge).simDesktop.browserAgent.executeTool(
            callId,
            tool,
            args,
            scope
          ),
        { callId: authorizer.issue(SCOPE, tool, args), tool, args, scope: SCOPE }
      )

    await test.step('the agent navigates to a cut-short page and steps Back past a failed load', async () => {
      expect(await agent('browser_navigate', { url: `${site}/truncated` })).toMatchObject({
        ok: true,
        result: { url: `${site}/truncated` },
      })
      // Again at the URL already shown: the page commits without the address changing.
      expect(await agent('browser_navigate', { url: `${site}/truncated` })).toMatchObject({
        ok: true,
        result: { url: `${site}/truncated` },
      })
      expect(await agent('browser_navigate', { url: `${site}/first` })).toMatchObject({ ok: true })
      expect(await agent('browser_navigate', { url: `${site}/broken` })).toMatchObject({
        ok: false,
      })
      expect(await agent('browser_go_back')).toMatchObject({
        ok: true,
        result: { url: `${site}/first` },
      })
    })

    await test.step('the agent hears why Sim refused a page, directly and through history', async () => {
      const privateNetwork = { ok: false, error: expect.stringContaining('private or internal') }
      expect(await agent('browser_navigate', { url: `${site}/to-private` })).toMatchObject(
        privateNetwork
      )
      expect(await agent('browser_go_back')).toMatchObject({ ok: true })
      expect(await agent('browser_go_forward')).toMatchObject(privateNetwork)
    })

    await test.step('a host that does not resolve reads as not found, not as a blocked network', async () => {
      await navigate('http://sim-e2e-missing.invalid/')
      // Offline, the same lookup failure reads as ERR_INTERNET_DISCONNECTED; this runner is online.
      await expect.poll(issue).toMatchObject({
        kind: 'load-error',
        code: -105,
        description: 'ERR_NAME_NOT_RESOLVED',
      })
    })

    await test.step('a private network address says Sim blocked it', async () => {
      await navigate('http://10.0.0.1/')
      await expect.poll(issue).toMatchObject({ kind: 'load-error', refusal: 'private-network' })
    })

    await test.step('Back from a failed load returns to the page before it in one step', async () => {
      await navigate(`${site}/first`)
      await expect.poll(async () => (await pageState())?.title).toBe('first')
      await navigate(`${site}/broken`)
      await expect.poll(issue).toMatchObject({ kind: 'load-error', url: `${site}/broken` })

      await panelAction(shell, SCOPE, { action: 'back' })
      await expect
        .poll(pageState)
        .toMatchObject({ url: `${site}/first`, title: 'first', canGoForward: true })
      expect(await issue()).toBeNull()

      // Forward retries the failed entry, as Chrome does.
      await panelAction(shell, SCOPE, { action: 'forward' })
      await expect.poll(issue).toMatchObject({ kind: 'load-error', url: `${site}/broken` })
    })

    await test.step('a page whose body is cut short stays shown', async () => {
      await navigate(`${site}/truncated`)
      await expect
        .poll(pageState)
        .toMatchObject({ url: `${site}/truncated`, title: 'truncated', loading: false })
      expect(await issue()).toBeNull()
    })

    await test.step('a navigation started while the error page is still loading replaces it', async () => {
      // The next load starts in the same task that reports the failure, before the error page stops loading.
      await app.evaluate(
        ({ webContents }, { from, to }) => {
          const tab = webContents
            .getAllWebContents()
            .find((contents) => !contents.isDestroyed() && contents.getURL() === from)
          if (!tab) throw new Error(`No tab shows ${from}`)
          tab.once('did-fail-provisional-load', () =>
            queueMicrotask(() => void tab.loadURL(to).catch(() => undefined))
          )
        },
        { from: `${site}/truncated`, to: `${site}/second` }
      )
      await navigate(`${site}/broken`)
      await expect
        .poll(pageState)
        .toMatchObject({ url: `${site}/second`, title: 'second', loading: false })
      expect(await issue()).toBeNull()
    })
  } finally {
    await server.close()
  }
})
