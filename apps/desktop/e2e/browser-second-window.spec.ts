import { fileURLToPath } from 'node:url'
import type { ElectronApplication, Page } from '@playwright/test'
import { bundleSimFixture, type DesktopBridge, expect, focusFirstWindow, test } from './harness'
import { serveSignedIn } from './session-fixture'

/**
 * The desktop app has one native browser page for all its windows. When a second window opens or
 * switches to another chat, the browser moves there, and the first window must say so rather than
 * leave its panel blank. Focusing the first window, as clicking it does, takes the browser back.
 */

const FIXTURE = fileURLToPath(
  new URL('../../sim/scripts/fixtures/browser-visual.tsx', import.meta.url)
)
const BROWSER_BUFFER = fileURLToPath(new URL('./fixtures/browser-buffer.ts', import.meta.url))
const EMPTY_MODULE = fileURLToPath(new URL('./fixtures/empty-module.cjs', import.meta.url))
const SHELL_PAGE =
  '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>'
/** Each window's chat is its fixture page's `scope` query. */
const CHAT_ROUTE = '/workspace/fixture/home?scope='
const FIRST_CHAT = 'second-window-chat-a'

/** Whether the app window showing `scope` has the native page at `/page` attached and visible. */
function nativePageVisibleIn(app: ElectronApplication, scope: string): Promise<boolean> {
  return app.evaluate(({ BrowserWindow, WebContentsView }, scope) => {
    const host = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().includes(`scope=${scope}`)
    )
    return Boolean(
      host?.contentView.children.some(
        (view) =>
          view instanceof WebContentsView &&
          view.getVisible() &&
          view.webContents.getURL().endsWith('/page')
      )
    )
  }, scope)
}

/** Brings the app window showing `scope` to the front and waits until the OS reports it focused. */
async function focusWindowOf(app: ElectronApplication, scope: string): Promise<void> {
  const focused = () =>
    app.evaluate(({ app, BrowserWindow }, scope) => {
      const host = BrowserWindow.getAllWindows().find((window) =>
        window.webContents.getURL().includes(`scope=${scope}`)
      )
      if (!host) return false
      if (!host.isFocused()) {
        app.focus({ steal: true })
        host.focus()
      }
      return host.isFocused()
    }, scope)
  await expect.poll(focused).toBe(true)
}

function standIn(page: Page) {
  return page.getByRole('region', { name: 'Browser in another window' })
}

test('a window whose browser moved to another window says so and takes it back on focus', async ({
  desktop,
}) => {
  test.setTimeout(120_000)
  const { js, css } = await bundleSimFixture(
    { file: FIXTURE },
    {
      inject: [BROWSER_BUFFER],
      alias: { 'node:crypto': EMPTY_MODULE, '@sim/db/schema': EMPTY_MODULE },
    }
  )
  const server = await serveSignedIn({
    page: SHELL_PAGE,
    handle: (_request, response, url) => {
      if (url.pathname === '/fixture.js' || url.pathname === '/fixture.css') {
        const script = url.pathname.endsWith('.js')
        response.writeHead(200, { 'Content-Type': script ? 'text/javascript' : 'text/css' })
        response.end(script ? js : css)
        return true
      }
      if (url.pathname === '/page') {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.end('<!doctype html><title>First chat page</title><h1>First chat page</h1>')
        return true
      }
      return false
    },
  })

  try {
    const { app } = await desktop.launch({ origin: server.origin })
    const first = await app.firstWindow()
    const pageErrors: string[] = []
    first.on('pageerror', (error) => pageErrors.push(error.message))
    await first.goto(`${server.origin}${CHAT_ROUTE}${FIRST_CHAT}`)
    await focusFirstWindow(app)
    await expect(first.locator('[data-ready]'), pageErrors.join('\n')).toBeAttached({
      timeout: 30_000,
    })

    await test.step('the first window shows its chat page', async () => {
      // Opening a page needs a recent trusted input event in Sim, as a real click gives.
      await first.mouse.click(24, 24)
      await first.evaluate(
        ({ url, scope }) =>
          (globalThis as DesktopBridge).simDesktop.browserAgent.openUrl?.(url, scope),
        { url: `${server.site}/page`, scope: FIRST_CHAT }
      )
      await expect.poll(() => nativePageVisibleIn(app, FIRST_CHAT)).toBe(true)
      await expect(standIn(first)).toHaveCount(0)
    })

    const secondPromise = app.waitForEvent('window')
    await first.evaluate((route) => {
      window.open(`${route}second-window-chat-b`)
    }, CHAT_ROUTE)
    const second = await secondPromise
    second.on('pageerror', (error) => pageErrors.push(error.message))

    await test.step('opening another chat in a second window leaves the first one saying so', async () => {
      await expect(second.locator('[data-ready]'), pageErrors.join('\n')).toBeAttached({
        timeout: 30_000,
      })
      await focusWindowOf(app, 'second-window-chat-b')
      await expect(standIn(first)).toBeVisible()
      await expect(standIn(first).getByText('Showing in another window')).toBeVisible()
      expect(await nativePageVisibleIn(app, FIRST_CHAT)).toBe(false)
    })

    await test.step('focusing the first window brings its page back', async () => {
      await focusWindowOf(app, FIRST_CHAT)
      await expect.poll(() => nativePageVisibleIn(app, FIRST_CHAT)).toBe(true)
      await expect(standIn(first)).toHaveCount(0)
    })

    await test.step('switching chats in the second window leaves the first one saying so', async () => {
      await focusWindowOf(app, 'second-window-chat-b')
      await second.evaluate(() => {
        location.search = '?scope=second-window-chat-c'
      })
      await expect(second.locator('[data-ready]'), pageErrors.join('\n')).toBeAttached({
        timeout: 30_000,
      })
      await focusWindowOf(app, 'second-window-chat-c')
      await expect(standIn(first)).toBeVisible()
      expect(await nativePageVisibleIn(app, FIRST_CHAT)).toBe(false)
    })

    await test.step('focusing the first window brings its page back again', async () => {
      await focusWindowOf(app, FIRST_CHAT)
      await expect.poll(() => nativePageVisibleIn(app, FIRST_CHAT)).toBe(true)
      await expect(standIn(first)).toHaveCount(0)
      expect(pageErrors).toEqual([])
    })
  } finally {
    await server.close()
  }
})
