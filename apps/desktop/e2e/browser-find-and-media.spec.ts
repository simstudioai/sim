import type { ElectronApplication, Page } from '@playwright/test'
import { inPage, openShell, panelAction, titleAt, userInput } from './browser-page'
import { type DesktopBridge, expect, type FixtureServer, serve, test } from './harness'

const SCOPE = 'browser-find-media-e2e'
const SHELL = { heading: 'Find and media fixture', top: 80 }
const PRIMARY = process.platform === 'darwin' ? 'meta' : 'control'

/** Records what the shell is told: Sim's find bar opening, and media requests awaiting the user. */
const SHELL_PAGE = `<!doctype html><title>Sim fixture</title><h1>${SHELL.heading}</h1>
<script>
  const api = globalThis.simDesktop.browserAgent
  globalThis.findOpened = 0
  globalThis.mediaRequests = []
  api.onOpenFind(() => { globalThis.findOpened++ })
  api.onPageState((state) => {
    const request = state.mediaPermissionRequest
    if (request && !globalThis.mediaRequests.some((seen) => seen.requestId === request.requestId)) {
      globalThis.mediaRequests.push(request)
    }
  })
</script>`

const SITE_PAGES: Record<string, string> = {
  '/own-find': `<!doctype html><title>own-find:0</title><script>
    let count = 0
    addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        document.title = 'own-find:' + ++count
      }
    })
  </script>`,
  '/no-find': '<!doctype html><title>no-find</title><p>Nothing here handles find.</p>',
  '/camera': `<!doctype html><title>camera:0</title><button id="camera">Start camera</button><script>
    let count = 0
    async function startCamera() {
      const attempt = ++count
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true })
        stream.getTracks().forEach((track) => track.stop())
        document.title = 'camera:' + attempt + ':granted'
      } catch (error) {
        document.title = 'camera:' + attempt + ':' + error.name
      }
    }
    document.getElementById('camera').onclick = startCamera
  </script>`,
}

type ShellGlobals = DesktopBridge & {
  findOpened: number
  mediaRequests: { requestId: string; devices: string[] }[]
}

/** Presses Cmd+F (Ctrl+F elsewhere) in the page at `url`, as the user's own keyboard would. */
async function pressFind(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(
    ({ webContents }, { url, modifier }) => {
      const contents = webContents.getAllWebContents().find((entry) => entry.getURL() === url)
      if (!contents) throw new Error(`No page at ${url}`)
      contents.focus()
      const input = { keyCode: 'F', modifiers: [modifier] } as Electron.KeyboardInputEvent
      contents.sendInputEvent({ ...input, type: 'keyDown' })
      contents.sendInputEvent({ ...input, type: 'keyUp' })
    },
    { url, modifier: PRIMARY }
  )
}

const findOpened = (shell: Page) => shell.evaluate(() => (globalThis as ShellGlobals).findOpened)
const mediaRequests = (shell: Page) =>
  shell.evaluate(() => (globalThis as ShellGlobals).mediaRequests)

function tabs(shell: Page) {
  return shell.evaluate(
    (scope) => (globalThis as DesktopBridge).simDesktop.browserAgent.activateScope(scope),
    SCOPE
  )
}

test.describe('the built-in browser', () => {
  let server: FixtureServer

  test.beforeAll(async () => {
    server = await serve((request, response, url) => {
      // The app origin serves the shell; the same server on localhost is the web.
      if (request.headers.host?.startsWith('localhost')) {
        const page = SITE_PAGES[url.pathname]
        response.writeHead(page ? 200 : 404, { 'Content-Type': 'text/html' })
        response.end(page ?? 'not found')
        return
      }
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Set-Cookie': 'better-auth.session_token=fixture; HttpOnly; Path=/',
      })
      response.end(SHELL_PAGE)
    })
  })

  test.afterAll(async () => {
    await server.close()
  })

  test("the find key goes to the page first and opens Sim's find bar only when the page leaves it", async ({
    desktop,
  }) => {
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await openShell(app, SCOPE, SHELL)
    const ownFind = `${server.site}/own-find`
    const noFind = `${server.site}/no-find`

    await test.step('a page with its own find keeps the key', async () => {
      await panelAction(shell, SCOPE, { action: 'navigate', url: ownFind })
      await expect.poll(() => titleAt(app, ownFind)).toBe('own-find:0')
      await pressFind(app, ownFind)
      await expect.poll(() => titleAt(app, ownFind)).toBe('own-find:1')
      // Well past the time Sim gives the page to answer before opening its own bar.
      await shell.waitForTimeout(1_500)
      expect(await findOpened(shell)).toBe(0)
    })

    await test.step("a page without one gets Sim's find bar", async () => {
      await panelAction(shell, SCOPE, { action: 'navigate', url: noFind })
      await expect.poll(() => titleAt(app, noFind)).toBe('no-find')
      await pressFind(app, noFind)
      await expect.poll(() => findOpened(shell)).toBe(1)
    })
  })

  test('a camera the user allowed is given again silently only while its tab is in front', async ({
    desktop,
  }) => {
    const { app } = await desktop.launch({
      origin: server.origin,
      args: ['--use-fake-device-for-media-stream'],
    })
    // macOS privacy consent for the app itself is the operating system's, not Sim's; the runner
    // has none to give, so it answers as a user who allowed the camera there.
    await app.evaluate(({ systemPreferences }) => {
      systemPreferences.getMediaAccessStatus = () => 'granted'
      systemPreferences.askForMediaAccess = async () => true
    })
    const shell = await openShell(app, SCOPE, SHELL)
    const camera = `${server.site}/camera`
    const title = () => titleAt(app, camera)

    await test.step('the first request after a click asks, and Allow gives the camera', async () => {
      await panelAction(shell, SCOPE, { action: 'navigate', url: camera })
      await expect.poll(title).toBe('camera:0')
      await userInput(app, camera, '#camera')
      await expect.poll(() => mediaRequests(shell)).toHaveLength(1)
      const [request] = await mediaRequests(shell)
      expect(request.devices).toEqual(['camera'])
      await panelAction(shell, SCOPE, {
        action: 'respond-media-permission',
        requestId: request.requestId,
        allowed: true,
      })
      await expect.poll(title).toBe('camera:1:granted')
    })

    await test.step('asking again while the tab is in front is answered without a prompt', async () => {
      await inPage(app, camera, 'startCamera()')
      await expect.poll(title).toBe('camera:2:granted')
      expect(await mediaRequests(shell)).toHaveLength(1)
    })

    const cameraTab = (await tabs(shell)).activeTabId
    if (!cameraTab) throw new Error('The camera page has no tab')

    await test.step('the same request from a background tab is refused', async () => {
      const opened = await shell.evaluate(
        (scope) => (globalThis as DesktopBridge).simDesktop.browserAgent.openTab?.(scope),
        SCOPE
      )
      expect(opened?.activeTabId).not.toBe(cameraTab)
      await inPage(app, camera, 'startCamera()')
      await expect.poll(title).toBe('camera:3:NotAllowedError')
      expect(await mediaRequests(shell)).toHaveLength(1)
    })

    await test.step('back in front, the tab still has the camera the user allowed', async () => {
      await panelAction(shell, SCOPE, { action: 'switch-tab', tabId: cameraTab })
      await expect.poll(async () => (await tabs(shell)).activeTabId).toBe(cameraTab)
      await inPage(app, camera, 'startCamera()')
      await expect.poll(title).toBe('camera:4:granted')
      expect(await mediaRequests(shell)).toHaveLength(1)
    })
  })
})
