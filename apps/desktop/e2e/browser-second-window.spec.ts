import { fileURLToPath } from 'node:url'
import type { ElectronApplication, Page } from '@playwright/test'
import { bundleSimFixture, type DesktopBridge, expect, focusFirstWindow, test } from './harness'
import { serveSignedIn } from './session-fixture'

/**
 * The desktop app has one native browser page for all its windows. When a second window opens or
 * switches to another chat, the browser moves there, and the first window must say so rather than
 * leave its panel blank. Focusing the first window, as clicking it does, takes the browser back, and
 * so does no other window showing it any more.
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

/** Whether app window `windowId` has the native page at `/page` attached and visible. */
function nativePageVisibleIn(app: ElectronApplication, windowId: number): Promise<boolean> {
  return app.evaluate(({ BrowserWindow, WebContentsView }, windowId) => {
    const host = BrowserWindow.fromId(windowId)
    return Boolean(
      host?.contentView.children.some(
        (view) =>
          view instanceof WebContentsView &&
          view.getVisible() &&
          view.webContents.getURL().endsWith('/page')
      )
    )
  }, windowId)
}

/** Brings app window `windowId` to the front and waits until the OS reports it focused. */
async function focusWindow(app: ElectronApplication, windowId: number): Promise<void> {
  const focused = () =>
    app.evaluate(({ app, BrowserWindow }, windowId) => {
      const host = BrowserWindow.fromId(windowId)
      if (!host) return false
      if (!host.isFocused()) {
        app.focus({ steal: true })
        host.focus()
      }
      return host.isFocused()
    }, windowId)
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
    const firstId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id)
    await expect(first.locator('[data-ready]')).toBeAttached({ timeout: 30_000 })

    await test.step('the first window shows its chat page', async () => {
      // Opening a page needs a recent trusted input event in Sim, as a real click gives.
      await first.mouse.click(24, 24)
      await first.evaluate(
        ({ url, scope }) =>
          (globalThis as DesktopBridge).simDesktop.browserAgent.openUrl?.(url, scope),
        { url: `${server.site}/page`, scope: FIRST_CHAT }
      )
      await expect.poll(() => nativePageVisibleIn(app, firstId)).toBe(true)
      await expect(standIn(first)).toHaveCount(0)
    })

    const secondPromise = app.waitForEvent('window')
    await first.evaluate((route) => {
      window.open(`${route}second-window-chat-b`)
    }, CHAT_ROUTE)
    const second = await secondPromise
    second.on('pageerror', (error) => pageErrors.push(error.message))
    await expect(second.locator('[data-ready]')).toBeAttached({ timeout: 30_000 })
    const secondId = await app.evaluate(
      ({ BrowserWindow }, firstId) =>
        BrowserWindow.getAllWindows().find((window) => window.id !== firstId)?.id ?? -1,
      firstId
    )
    const openChatInSecond = async (scope: string) => {
      await second.goto(`${server.origin}${CHAT_ROUTE}${scope}`)
      await expect(second.locator('[data-ready]')).toBeAttached({ timeout: 30_000 })
    }

    await test.step('focusing a second window on another chat leaves the first one saying so', async () => {
      await focusWindow(app, secondId)
      await expect(standIn(first)).toBeVisible()
      expect(await nativePageVisibleIn(app, firstId)).toBe(false)
    })

    await test.step('focusing the first window brings its page back', async () => {
      await focusWindow(app, firstId)
      await expect.poll(() => nativePageVisibleIn(app, firstId)).toBe(true)
      await expect(standIn(first)).toHaveCount(0)
    })

    await test.step('switching the second window to the first chat moves the page there', async () => {
      await focusWindow(app, secondId)
      await openChatInSecond(FIRST_CHAT)
      await expect.poll(() => nativePageVisibleIn(app, secondId)).toBe(true)
      expect(await nativePageVisibleIn(app, firstId)).toBe(false)
      await expect(standIn(first)).toBeVisible()
      await expect(standIn(second)).toHaveCount(0)
    })

    await test.step('switching the second window to another chat keeps the first one saying so', async () => {
      await openChatInSecond('second-window-chat-c')
      await expect.poll(() => nativePageVisibleIn(app, secondId)).toBe(false)
      expect(await nativePageVisibleIn(app, firstId)).toBe(false)
      await expect(standIn(first)).toBeVisible()
    })

    await test.step('once no window shows the browser, the first window takes its page back', async () => {
      // A page without a browser panel: the second window's lease on the browser lapses.
      await second.goto(`${server.origin}/page`)
      await expect.poll(() => nativePageVisibleIn(app, firstId), { timeout: 15_000 }).toBe(true)
      await expect(standIn(first)).toHaveCount(0)
      expect(pageErrors).toEqual([])
    })
  } finally {
    await server.close()
  }
})
