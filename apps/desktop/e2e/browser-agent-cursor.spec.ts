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
/**
 * A flat green page, so any pixel of the cursor in a capture stands out, and tall enough to
 * scroll. Its title is the last click's point.
 */
const SITE_PAGE = `<!doctype html><title>ready</title><style>
  html{scrollbar-width:none} body{margin:0;height:3000px;background:#00b400}
  button,input,select{position:absolute;left:200px;width:160px;height:60px;border:0;font-size:0;background:#00b400;outline:0;color:#00b400;caret-color:#00b400;appearance:none}
  button{top:100px} input{top:260px} select{top:420px;left:20px}
</style><button aria-label="Add" onclick="document.title=event.clientX+','+event.clientY"></button><input aria-label="Name"><select aria-label="Size"><option>S</option><option>M</option></select>`

test('the agent cursor shows where the agent acts without touching the page', async ({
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
          const moving = document.getAnimations().some((entry) => entry.playState === 'running')
          return { x, y, opacity: Number(getComputedStyle(travel).opacity), moving }
        })()`)) as { x: number; y: number; opacity: number; moving: boolean }
        return {
          visible: window.isVisible(),
          focused: window.isFocused(),
          offset: viewBounds
            ? [bounds.x - content.x - viewBounds.x, bounds.y - content.y - viewBounds.y]
            : null,
          size: [bounds.width, bounds.height],
          x: Math.round(drawn.x),
          y: Math.round(drawn.y),
          opacity: drawn.opacity,
          moving: drawn.moving,
        }
      }, CURSOR_PAGE)
    const elementId = async (name: string) =>
      refFor(((await execute('browser_snapshot')) as { outline: string }).outline, name)

    await test.step('a hover alone brings the cursor in', async () => {
      await execute('browser_hover', { elementId: await elementId('Add') })
      await expect.poll(async () => (await cursor())?.visible ?? false).toBe(true)
    })

    await test.step('a click lands, and the cursor rests still on the button', async () => {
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
        size: expect.any(Array),
        x: expect.closeTo(x, -1),
        y: expect.closeTo(y, -1),
        opacity: 1,
        moving: false,
      })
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

    await test.step('choosing an option brings it back over the dropdown', async () => {
      await execute('browser_select_option', { elementId: await elementId('Size'), value: 'M' })
      await expect.poll(async () => (await cursor())?.visible ?? false).toBe(true)
    })

    await test.step('a scroll points it at the middle of what scrolled', async () => {
      await execute('browser_scroll', { direction: 'down', amount: 200 })
      await expect
        .poll(async () => {
          const shown = await cursor()
          return shown && [shown.x - shown.size[0] / 2, shown.y - shown.size[1] / 2]
        })
        .toEqual([expect.closeTo(0, -1), expect.closeTo(0, -1)])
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
