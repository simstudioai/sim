import type { BrowserToolName } from '@sim/browser-protocol'
import { refFor } from './executor-sim'
import {
  attachBrowserPanel,
  expect,
  focusFirstWindow,
  hideBrowserPanel,
  serve,
  test,
  ToolAuthorizer,
} from './harness'

const SCOPE = 'browser-agent-cursor-e2e'
const PANEL_TOP = 120
const CURSOR_PAGE = 'agent-cursor.html'
/** A flat green page, so any pixel of the cursor in a capture stands out. Its title is the last click's point. */
const SITE_PAGE = `<!doctype html><title>ready</title><style>
  body{margin:0;background:#00b400}
  button,input{position:absolute;left:200px;width:160px;height:60px;border:0;font-size:0;background:#00b400;outline:0;color:#00b400;caret-color:#00b400}
  button{top:100px} input{top:260px}
</style><button aria-label="Add" onclick="document.title=event.clientX+','+event.clientY"></button><input aria-label="Name">`

test('windows overlay probe: the agent cursor shows where the agent acts without touching the page', async ({
  desktop,
}) => {
  const authorizer = new ToolAuthorizer('browser-agent-cursor')
  const server = await serve(async (request, response, url) => {
    if (await authorizer.handle(request, response, url)) return
    const isSite = request.headers.host?.startsWith('localhost') === true
    response.writeHead(200, {
      'Content-Type': 'text/html',
      ...(isSite ? {} : { 'Set-Cookie': 'better-auth.session_token=fixture; HttpOnly; Path=/' }),
    })
    response.end(
      isSite
        ? SITE_PAGE
        : '<!doctype html><h1>Agent cursor fixture</h1><textarea id="composer"></textarea>'
    )
  })
  try {
    const pageUrl = `${server.site}/clicks`
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await app.firstWindow()
    await focusFirstWindow(app)
    await expect(shell.getByRole('heading')).toHaveText('Agent cursor fixture')
    await attachBrowserPanel(shell, SCOPE, PANEL_TOP)
    const title = () =>
      app.evaluate(
        ({ webContents }, url) =>
          webContents
            .getAllWebContents()
            .find((contents) => contents.getURL() === url)
            ?.getTitle(),
        pageUrl
      )
    const execute = (tool: BrowserToolName, args: Record<string, unknown> = {}) =>
      authorizer.execute(shell, SCOPE, tool, args)
    await execute('browser_open_url', { url: pageUrl })
    await expect.poll(title).toBe('ready')
    await shell.locator('#composer').click()

    /** The cursor's window and drawing, with its tip in the page's own coordinates. */
    const cursor = () =>
      app.evaluate(async ({ BaseWindow, WebContentsView }, page) => {
        const pageView = (window: Electron.BaseWindow, matches: (url: string) => boolean) =>
          window.contentView.children.find(
            (child): child is Electron.WebContentsView =>
              child instanceof WebContentsView &&
              child.getVisible() &&
              matches(child.webContents.getURL())
          )
        const window = BaseWindow.getAllWindows().find((entry) =>
          pageView(entry, (url) => url.endsWith(page))
        )
        const drawing = window && pageView(window, (url) => url.endsWith(page))
        const parent = window?.getParentWindow()
        if (!window || !drawing || !parent) return null
        const view = pageView(parent, (url) => url.startsWith('http'))
        const content = parent.getContentBounds()
        const [bounds, viewBounds] = [window.getBounds(), view?.getBounds()]
        const drawn = (await drawing.webContents.executeJavaScript(`(() => {
          const travel = document.getElementById('travel')
          const [x = 0, y = 0] = getComputedStyle(travel).translate.split(' ').map(parseFloat)
          return { x, y, opacity: Number(getComputedStyle(travel).opacity) }
        })()`)) as { x: number; y: number; opacity: number }
        return {
          visible: window.isVisible(),
          focused: window.isFocused(),
          offset: viewBounds
            ? [bounds.x - content.x - viewBounds.x, bounds.y - content.y - viewBounds.y]
            : null,
          x: Math.round(drawn.x),
          y: Math.round(drawn.y),
          opacity: drawn.opacity,
        }
      }, CURSOR_PAGE)
    const elementId = async (name: string) =>
      refFor(((await execute('browser_snapshot')) as { outline: string }).outline, name)

    await test.step('a hover alone brings the cursor in', async () => {
      await execute('browser_hover', { elementId: await elementId('Add') })
      await expect.poll(async () => (await cursor())?.visible ?? false).toBe(true)
    })

    await test.step('a click lands, and the cursor settles on the button', async () => {
      await execute('browser_click', { elementId: await elementId('Add') })
      await expect.poll(title).toMatch(/^\d+,\d+$/)
      // The page reports CSS pixels, which its zoom scales on screen.
      const zoom = await app.evaluate(
        ({ webContents }, url) =>
          webContents
            .getAllWebContents()
            .find((contents) => contents.getURL() === url)
            ?.getZoomFactor(),
        pageUrl
      )
      const [x, y] = String(await title())
        .split(',')
        .map((value) => Number(value) * Number(zoom))
      await expect.poll(cursor).toEqual({
        visible: true,
        focused: false,
        offset: [0, 0],
        x: expect.closeTo(x, -1),
        y: expect.closeTo(y, -1),
        opacity: 1,
      })
    })

    await test.step('the page shows through the cursor window around the cursor', async () => {
      const seen = await app.evaluate(
        async ({ BaseWindow, WebContentsView, desktopCapturer, screen }, page) => {
          const window = BaseWindow.getAllWindows().find((entry) =>
            entry.contentView.children.some(
              (child) =>
                child instanceof WebContentsView && child.webContents.getURL().endsWith(page)
            )
          )
          if (!window) return null
          const bounds = window.getBounds()
          const display = screen.getDisplayMatching(bounds)
          const [source] = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width: display.bounds.width, height: display.bounds.height },
          })
          const image = source.thumbnail
          const size = image.getSize()
          const bitmap = image.toBitmap()
          let green = 0
          let other = 0
          const samples: number[][] = []
          for (let fx = 0.05; fx < 1; fx += 0.1)
            for (let fy = 0.05; fy < 1; fy += 0.1) {
              const x = Math.round(bounds.x - display.bounds.x + bounds.width * fx)
              const y = Math.round(bounds.y - display.bounds.y + bounds.height * fy)
              const index = (y * size.width + x) * 4
              const [b, g, r] = [bitmap[index], bitmap[index + 1], bitmap[index + 2]]
              if (g > 140 && r < 60 && b < 60) green++
              else {
                other++
                if (samples.length < 8) samples.push([x, y, r, g, b])
              }
            }
          return { green, other, samples, platform: process.platform, size, bounds }
        },
        CURSOR_PAGE
      )
      console.log('CURSOR WINDOW CHECK', JSON.stringify(seen))
      expect(seen?.green).toBeGreaterThan(85)
    })

    await test.step('focus stays in the composer', async () => {
      expect(
        await shell.evaluate(() => document.hasFocus() && document.activeElement?.id === 'composer')
      ).toBe(true)
    })

    await test.step("the agent's screenshot does not include the cursor", async () => {
      const shot = (await execute('browser_screenshot')) as { dataUrl: string }
      expect((await cursor())?.visible).toBe(true)
      const colors = await app.evaluate(({ nativeImage }, dataUrl) => {
        const bitmap = nativeImage.createFromDataURL(dataUrl).toBitmap()
        // BGRA: the page is pure green, and the cursor is white with a dark edge.
        let blue = 0
        let green = 255
        for (let index = 0; index < bitmap.length; index += 4) {
          blue = Math.max(blue, bitmap[index])
          green = Math.min(green, bitmap[index + 1])
        }
        return { blue, green, pixels: bitmap.length / 4 }
      }, shot.dataUrl)
      expect(colors.pixels).toBeGreaterThan(10_000)
      expect(colors.blue).toBeLessThan(90)
      expect(colors.green).toBeGreaterThan(130)
    })

    await test.step('it steps aside while the agent types', async () => {
      await execute('browser_type', { elementId: await elementId('Name'), text: 'Dana' })
      await expect.poll(async () => (await cursor())?.visible ?? false).toBe(false)
    })

    await test.step('it leaves with the page', async () => {
      await execute('browser_click', { elementId: await elementId('Add') })
      await expect.poll(async () => (await cursor())?.visible).toBe(true)
      await hideBrowserPanel(shell, SCOPE)
      await expect.poll(async () => (await cursor())?.visible ?? false).toBe(false)
    })
  } finally {
    await server.close()
  }
})
