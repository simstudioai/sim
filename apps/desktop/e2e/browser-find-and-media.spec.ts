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
  globalThis.findResults = []
  globalThis.mediaRequests = []
  api.onOpenFind(() => { globalThis.findOpened++ })
  api.onFindResult((result) => { globalThis.findResults.push(result) })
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
  '/own-print': `<!doctype html><title>own-print:0</title><script>
    let count = 0
    addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') {
        event.preventDefault()
        document.title = 'own-print:' + ++count
      }
    })
  </script>`,
  '/matches': '<!doctype html><title>matches</title><p>apple</p><p>apple</p><p>apple</p>',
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
  findResults: { activeMatchOrdinal: number; matches: number; final: boolean }[]
  mediaRequests: { requestId: string; devices: string[] }[]
}

/** Presses `keyCode` in the page at `url`, as the user's own keyboard would; Cmd (Ctrl elsewhere) by default. */
async function pressKey(
  app: ElectronApplication,
  url: string,
  keyCode: string,
  modifiers: string[] = [PRIMARY]
): Promise<void> {
  await app.evaluate(
    ({ webContents }, { url, keyCode, modifiers }) => {
      const contents = webContents.getAllWebContents().find((entry) => entry.getURL() === url)
      if (!contents) throw new Error(`No page at ${url}`)
      contents.focus()
      const input = { keyCode, modifiers } as Electron.KeyboardInputEvent
      contents.sendInputEvent({ ...input, type: 'keyDown' })
      contents.sendInputEvent({ ...input, type: 'keyUp' })
    },
    { url, keyCode, modifiers }
  )
}

const pressFind = (app: ElectronApplication, url: string) => pressKey(app, url, 'F')

const findOpened = (shell: Page) => shell.evaluate(() => (globalThis as ShellGlobals).findOpened)
const lastFindMatch = (shell: Page) =>
  shell.evaluate(() => {
    const result = (globalThis as ShellGlobals).findResults.at(-1)
    return result ? `${result.activeMatchOrdinal}/${result.matches}` : null
  })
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

  test('the print key goes to the page first and prints only when the page leaves it', async ({
    desktop,
  }) => {
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await openShell(app, SCOPE, SHELL)
    const ownPrint = `${server.site}/own-print`
    const noFind = `${server.site}/no-find`
    await panelAction(shell, SCOPE, { action: 'navigate', url: ownPrint })
    await expect.poll(() => titleAt(app, ownPrint)).toBe('own-print:0')
    // The system print dialog would block the run; count the calls instead.
    await app.evaluate(({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find((entry) => entry.getURL() === url)
      if (!contents) throw new Error(`No page at ${url}`)
      const counted = globalThis as typeof globalThis & { prints: number }
      counted.prints = 0
      contents.print = () => {
        counted.prints++
      }
    }, ownPrint)
    const prints = () =>
      app.evaluate(() => (globalThis as typeof globalThis & { prints: number }).prints)

    await test.step('a page with its own print keeps the key', async () => {
      await pressKey(app, ownPrint, 'P')
      await expect.poll(() => titleAt(app, ownPrint)).toBe('own-print:1')
      // Well past the time Sim gives the page to answer before printing.
      await shell.waitForTimeout(1_500)
      expect(await prints()).toBe(0)
    })

    await test.step('a page without one prints', async () => {
      await panelAction(shell, SCOPE, { action: 'navigate', url: noFind })
      await expect.poll(() => titleAt(app, noFind)).toBe('no-find')
      await pressKey(app, noFind, 'P')
      await expect.poll(prints).toBe(1)
    })
  })

  test("find next and previous keys typed in the page step Sim's running find", async ({
    desktop,
  }) => {
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await openShell(app, SCOPE, SHELL)
    const matches = `${server.site}/matches`
    await panelAction(shell, SCOPE, { action: 'navigate', url: matches })
    await expect.poll(() => titleAt(app, matches)).toBe('matches')
    const [next, previous] =
      process.platform === 'darwin'
        ? [{ key: 'G' }, { key: 'G', modifiers: ['meta', 'shift'] }]
        : [
            { key: 'F3', modifiers: [] },
            { key: 'F3', modifiers: ['shift'] },
          ]

    await shell.evaluate(
      (scope) =>
        (globalThis as DesktopBridge).simDesktop.browserAgent.find(
          { query: 'apple', newSession: true, forward: true },
          scope
        ),
      SCOPE
    )
    await expect.poll(() => lastFindMatch(shell)).toBe('1/3')
    await pressKey(app, matches, next.key, next.modifiers)
    await expect.poll(() => lastFindMatch(shell)).toBe('2/3')
    await pressKey(app, matches, previous.key, previous.modifiers)
    await expect.poll(() => lastFindMatch(shell)).toBe('1/3')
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
