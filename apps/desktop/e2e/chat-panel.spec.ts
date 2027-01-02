import { fileURLToPath } from 'node:url'
import { bundleSimFixture, expect, focusFirstWindow, test } from './harness'
import { serveSignedIn } from './session-fixture'

const FIXTURE = fileURLToPath(new URL('../../sim/scripts/fixtures/chat-panel.tsx', import.meta.url))

test('the resource panel opens at half, expands to the whole chat area, and the native page follows', async ({
  desktop,
}) => {
  const { js, css } = await bundleSimFixture({ file: FIXTURE })
  const fixture = await serveSignedIn({
    page: '<!doctype html><html class="dark"><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0;background:var(--bg);color:var(--text-primary)"><div id="root"></div><script src="/fixture.js"></script></body></html>',
    handle: (_request, response, url) => {
      if (url.pathname === '/page') {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.end('<!doctype html><html><body>Native browser panel fixture</body></html>')
        return true
      }
      if (url.pathname === '/fixture.js' || url.pathname === '/fixture.css') {
        const script = url.pathname.endsWith('.js')
        response.writeHead(200, { 'Content-Type': script ? 'text/javascript' : 'text/css' })
        response.end(script ? js : css)
        return true
      }
      return false
    },
  })
  try {
    const { app } = await desktop.launch({ origin: fixture.origin })
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      // Keep the physical window inside the small displays used by macOS CI.
      window.setMinimumSize(0, 0)
      window.setContentSize(1000, 600)
      window.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    await focusFirstWindow(app)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1000)

    const panel = page.locator('[data-mothership-panel]')
    const chat = page.getByRole('region', { name: 'Chat' })
    const width = () => panel.evaluate((element) => element.getBoundingClientRect().width)
    const nativeBounds = () =>
      app.evaluate(({ BrowserWindow, WebContentsView }) => {
        const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
          (child) =>
            child instanceof WebContentsView && child.webContents.getURL().endsWith('/page')
        )
        return view?.getVisible() ? view.getBounds() : null
      })
    const expectPageOnPanelBody = async () => {
      await expect
        .poll(async () => {
          const bounds = await nativeBounds()
          const box = await panel.boundingBox()
          if (!bounds || !box) return Number.NaN
          return Math.abs(bounds.x + bounds.width - (box.x + box.width))
        })
        .toBeLessThanOrEqual(1)
    }

    await test.step('the panel opens beside the chat at half the chat area', async () => {
      await expect.poll(width).toBeCloseTo(500, 0)
      await expect(chat).toBeVisible()
      await expect(page.getByRole('separator', { name: 'Resize panel' })).toBeVisible()
    })

    await test.step('the native page sits on the panel body', async () => {
      await chat.getByRole('button', { name: 'Start browser', exact: true }).click()
      await expect.poll(nativeBounds).not.toBeNull()
      await expectPageOnPanelBody()
    })

    await test.step('expand takes the whole chat area and hides the chat; restore halves it', async () => {
      await page.getByRole('button', { name: 'Expand panel', exact: true }).click()
      await expect.poll(width).toBeCloseTo(1000, 0)
      await expect(chat).toBeHidden()
      await expect(page.getByRole('separator', { name: 'Resize panel' })).toHaveCount(0)
      await expect.poll(async () => (await nativeBounds())?.width ?? 0).toBeGreaterThan(900)
      await page.getByRole('button', { name: 'Restore split panel', exact: true }).click()
      await expect.poll(width).toBeCloseTo(500, 0)
      await expect(chat).toBeVisible()
      await expect
        .poll(async () => (await nativeBounds())?.width ?? Number.POSITIVE_INFINITY)
        .toBeLessThan(500)
      await expectPageOnPanelBody()
    })

    await test.step('close hides the panel and its native page; reopening starts at half', async () => {
      await page.getByRole('button', { name: 'Expand panel', exact: true }).click()
      await page.getByRole('button', { name: 'Close panel', exact: true }).click()
      await expect.poll(width).toBe(0)
      await expect.poll(nativeBounds).toBeNull()
      await page.getByRole('button', { name: 'Open panel', exact: true }).click()
      await expect.poll(width).toBeCloseTo(500, 0)
      await expect.poll(nativeBounds).not.toBeNull()
      await expectPageOnPanelBody()
    })

    expect(errors).toEqual([])
  } finally {
    await fixture.close()
  }
})
