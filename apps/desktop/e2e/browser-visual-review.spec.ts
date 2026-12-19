import { fileURLToPath } from 'node:url'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import type { BrowserPanelAction, BrowserTabsState } from '@sim/browser-protocol'
import {
  bundleSimFixture,
  type DesktopBridge,
  expect,
  focusFirstWindow,
  ToolAuthorizer,
  test,
} from './harness'
import { serveSignedIn } from './session-fixture'

/**
 * Captures Sim's browser chrome in light and dark for visual review: the address field idle and
 * with suggestions, a load with Stop, a page issue, the find bar, the downloads menu, the tab strip
 * (loading, audible, unloaded and agent tabs), Ask about this page, and the agent's wait card. The
 * screenshots are uploaded as `desktop-visual-review-*`; nothing is compared against a baseline.
 */

const FIXTURE = fileURLToPath(
  new URL('../../sim/scripts/fixtures/browser-visual.tsx', import.meta.url)
)
/** Matches Next's browser Buffer polyfill, which application code relies on. */
const BROWSER_BUFFER = fileURLToPath(new URL('./fixtures/browser-buffer.ts', import.meta.url))
/**
 * Server modules the composer's resource menus reach through shared query helpers but never call
 * in the browser; Next leaves them out of the client bundle, esbuild has to be told.
 */
const EMPTY_MODULE = fileURLToPath(new URL('./fixtures/empty-module.cjs', import.meta.url))
const SCOPE = 'browser-visual-review'
const PRIMARY = process.platform === 'darwin' ? 'Meta' : 'Control'

const SHELL_PAGE =
  '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>'

const sitePage = (
  title: string,
  body: string
) => `<!doctype html><html><head><title>${title}</title>
<meta name="color-scheme" content="light dark">
<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:680px;margin:48px auto;padding:0 24px}h1{font-size:28px;margin:0 0 12px}</style>
</head><body>${body}</body></html>`

const NOTES = sitePage(
  'Quarterly planning notes',
  `<h1>Quarterly planning notes</h1>
<p>Planning for the next quarter starts with the goals each team set last month. This page collects the planning decisions, open questions, and owners.</p>
<h2>Decisions</h2><ul><li>Ship the new onboarding flow before the planning review.</li><li>Move weekly syncs to Thursdays.</li><li>Retire the legacy export by the end of the quarter.</li></ul>
<h2>Open questions</h2><p>Who owns capacity planning for the support team? Do we need a second planning session for hiring?</p>`
)

const SITE_PAGES: Record<string, string> = {
  '/notes': NOTES,
  '/git': sitePage(
    'Git branching guide',
    '<h1>Git branching guide</h1><p>Create a branch per change and rebase before merging.</p>'
  ),
  '/archive': sitePage(
    'Team archive 2025',
    '<h1>Team archive 2025</h1><p>Last year\u2019s notes.</p>'
  ),
  '/agent': sitePage('Order status', '<h1>Order status</h1><p>Order 1042 is being prepared.</p>'),
  '/audio': sitePage(
    'Focus sounds',
    `<h1>Focus sounds</h1><button id="play">Play</button><script>
  const context = new AudioContext()
  const tone = context.createOscillator()
  const gain = context.createGain()
  gain.gain.value = 0.02
  tone.connect(gain).connect(context.destination)
  tone.start()
  document.getElementById('play').onclick = () => context.resume()
</script>`
  ),
}

const DOWNLOAD_DONE_BYTES = 240 * 1024
const DOWNLOAD_SLOW_BYTES = 48 * 1024 * 1024

type FixtureGlobals = DesktopBridge & { setFixtureTheme?: (theme: 'light' | 'dark') => void }

interface NativeFrame {
  bounds: { x: number; y: number; width: number; height: number }
  dataUrl: string
}

/**
 * The visible native page views of the window showing `origin`, as captured frames. The shell's
 * own screenshot shows only its web contents, so a capture lays these over it where they sit.
 */
function nativeFrames(app: ElectronApplication, origin: string): Promise<NativeFrame[]> {
  return app.evaluate(async ({ BrowserWindow, WebContentsView }, origin) => {
    const shell = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().startsWith(origin)
    )
    if (!shell) return []
    const frames: NativeFrame[] = []
    for (const view of shell.contentView.children) {
      if (!(view instanceof WebContentsView) || view.webContents === shell.webContents) continue
      const bounds = view.getBounds()
      if (!view.getVisible() || bounds.width <= 0 || bounds.height <= 0) continue
      const image = await view.webContents.capturePage()
      if (!image.isEmpty()) frames.push({ bounds, dataUrl: image.toDataURL() })
    }
    return frames
  }, origin)
}

interface VisualBrowser {
  app: ElectronApplication
  shell: Page
  site: string
  tabs(): Promise<BrowserTabsState>
  tabId(url: string): Promise<string>
  act(action: BrowserPanelAction): Promise<void>
  openTab(url: string): Promise<void>
  /** Saves the window, with the native page where it shows, as `visual-<name>.png`. */
  /** `crop` limits the capture to an element, or to its top `height` pixels. */
  capture(name: string, crop?: { locator: Locator; height?: number }): Promise<void>
}

test('browser chrome visual review captures', async ({ desktop }) => {
  test.setTimeout(300_000)
  const authorizer = new ToolAuthorizer('visual-review')
  const held = new Set<{ end(): void }>()
  const { js, css } = await bundleSimFixture(
    { file: FIXTURE },
    {
      inject: [BROWSER_BUFFER],
      alias: { 'node:crypto': EMPTY_MODULE, '@sim/db/schema': EMPTY_MODULE },
    }
  )
  const server = await serveSignedIn({
    page: SHELL_PAGE,
    handle: async (request, response, url) => {
      if (url.pathname === '/fixture.js' || url.pathname === '/fixture.css') {
        const script = url.pathname.endsWith('.js')
        response.writeHead(200, { 'Content-Type': script ? 'text/javascript' : 'text/css' })
        response.end(script ? js : css)
        return true
      }
      if (await authorizer.handle(request, response, url)) return true
      if (!request.headers.host?.startsWith('localhost')) return false
      if (url.pathname === '/slow') {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        response.write('<!doctype html><title>Loading report</title><p>Loading the report')
        held.add(response)
        return true
      }
      if (url.pathname.startsWith('/files/')) {
        const slow = url.pathname.endsWith('.zip')
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${url.pathname.slice('/files/'.length)}"`,
          'Content-Length': String(slow ? DOWNLOAD_SLOW_BYTES : DOWNLOAD_DONE_BYTES),
        })
        if (slow) {
          response.write(Buffer.alloc(DOWNLOAD_SLOW_BYTES / 3))
          held.add(response)
        } else {
          response.end(Buffer.alloc(DOWNLOAD_DONE_BYTES))
        }
        return true
      }
      const page = SITE_PAGES[url.pathname]
      response.writeHead(page ? 200 : 404, { 'Content-Type': 'text/html' })
      response.end(page ?? 'not found')
      return true
    },
  })

  try {
    const now = new Date().toISOString()
    const { app } = await desktop.launch({
      origin: server.origin,
      settings: {
        browserDownloadDirectory: desktop.tempDir('visual-downloads'),
        // Sites a signed-in user has visited, so the address field has something to complete.
        browserKnownSites: [
          { hostname: 'github.com', lastVisitedAt: now, signInCompletedAt: now },
          { hostname: 'gitlab.com', lastVisitedAt: now, signInCompletedAt: now },
        ],
      },
    })
    const shell = await app.firstWindow()
    const pageErrors: string[] = []
    shell.on('pageerror', (error) => pageErrors.push(error.message))
    await focusFirstWindow(app)
    await expect(shell.locator('[data-ready]'), pageErrors.join('\n')).toBeAttached({
      timeout: 30_000,
    })

    const browser = visualBrowser(app, shell, server.origin, server.site)
    await setUpTabs(browser, authorizer)

    for (const theme of ['light', 'dark'] as const) {
      await test.step(`${theme} captures`, () => captureTheme(browser, authorizer, theme))
    }
  } finally {
    for (const response of held) response.end()
    await server.close()
  }
})

function visualBrowser(
  app: ElectronApplication,
  shell: Page,
  origin: string,
  site: string
): VisualBrowser {
  // Browser chrome commands need a recent trusted input event in Sim, as a real click gives.
  const gesture = () => shell.mouse.click(24, 24)
  const tabs = () =>
    shell.evaluate(
      (scope) => (globalThis as DesktopBridge).simDesktop.browserAgent.activateScope(scope),
      SCOPE
    )
  return {
    app,
    shell,
    site,
    tabs,
    async tabId(url) {
      let id: string | undefined
      await expect
        .poll(async () => {
          id = (await tabs()).tabs.find((tab) => tab.url === url)?.tabId
          return id
        })
        .toBeTruthy()
      if (!id) throw new Error(`No tab at ${url}`)
      return id
    },
    async act(action) {
      await gesture()
      await shell.evaluate(
        async ({ action, scope }) => {
          const api = (globalThis as DesktopBridge).simDesktop.browserAgent
          api.panelAction(action, scope)
          await api.activateScope(scope)
        },
        { action, scope: SCOPE }
      )
    },
    async openTab(url) {
      await gesture()
      await shell.evaluate(
        ({ url, scope }) =>
          (globalThis as DesktopBridge).simDesktop.browserAgent.openUrl?.(url, scope),
        { url, scope: SCOPE }
      )
    },
    async capture(name, crop) {
      await shell.evaluate(async () => {
        await document.fonts.ready
        await new Promise(requestAnimationFrame)
      })
      const frames = await nativeFrames(app, origin)
      await shell.evaluate((frames) => {
        for (const { bounds, dataUrl } of frames) {
          const image = document.createElement('img')
          image.dataset.visualReviewFrame = ''
          image.src = dataUrl
          Object.assign(image.style, {
            position: 'fixed',
            left: `${bounds.x}px`,
            top: `${bounds.y}px`,
            width: `${bounds.width}px`,
            height: `${bounds.height}px`,
            pointerEvents: 'none',
          })
          document.body.append(image)
        }
        return Promise.all(
          Array.from(document.querySelectorAll('img[data-visual-review-frame]'), (image) =>
            (image as HTMLImageElement).decode()
          )
        )
      }, frames)
      try {
        const path = test.info().outputPath(`visual-${name}.png`)
        const box = crop ? await crop.locator.boundingBox() : null
        await shell.screenshot(
          box
            ? { path, clip: { ...box, height: Math.min(box.height, crop?.height ?? box.height) } }
            : { path }
        )
      } finally {
        await shell.evaluate(() => {
          for (const image of document.querySelectorAll('img[data-visual-review-frame]')) {
            image.remove()
          }
        })
      }
    },
  }
}

/**
 * The tab set every capture shares: the page in front, a background tab left idle until it
 * unloaded, a tab still loading, one playing sound, one that failed to load, and one the agent is
 * working in. Two downloads, one finished and one still running, belong to the same browser.
 */
async function setUpTabs(browser: VisualBrowser, authorizer: ToolAuthorizer): Promise<void> {
  const { app, shell, site } = browser
  const notes = `${site}/notes`
  await browser.openTab(notes)
  await browser.openTab(`${site}/git`)
  await browser.openTab(`${site}/archive`)
  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })

  // Leaving the chat and coming back sweeps for tabs idle past the limit; the clock says 31
  // minutes passed, so every tab but the one in front gives its page back.
  await app.evaluate(() => {
    const realNow = Date.now.bind(Date)
    Object.assign(globalThis, { simE2eRealNow: realNow })
    Date.now = () => realNow() + 31 * 60_000
  })
  try {
    await shell.evaluate(async (scope) => {
      const api = (globalThis as DesktopBridge).simDesktop.browserAgent
      await api.activateScope(`${scope}-away`)
      await api.activateScope(scope)
    }, SCOPE)
    const pageUrls = () =>
      app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().map((contents) => contents.getURL())
      )
    const unloaded = await expect
      .poll(async () => (await pageUrls()).includes(`${site}/archive`), { timeout: 15_000 })
      .toBe(false)
      .then(
        () => true,
        () => false
      )
    if (!unloaded) {
      test.info().annotations.push({
        type: 'visual-review',
        description: `The idle archive tab stayed loaded; live pages: ${(await pageUrls()).join(', ')}`,
      })
    }
  } finally {
    await app.evaluate(() => {
      const { simE2eRealNow } = globalThis as typeof globalThis & { simE2eRealNow?: () => number }
      if (simE2eRealNow) Date.now = simE2eRealNow
    })
  }

  await browser.openTab(`${site}/audio`)
  await browser.openTab(`${site}/slow`)
  await browser.openTab('http://localhost:1/')
  const agentUrl = `${site}/agent`
  await authorizer.execute(shell, SCOPE, 'browser_open_tab', { url: agentUrl })
  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
  await reviewStep('a finished and a running download', async () => {
    await browser.act({ action: 'navigate', url: `${site}/files/report.pdf` })
    await browser.act({ action: 'navigate', url: `${site}/files/dataset.zip` })
    await expect(shell.getByRole('button', { name: /^Downloads/ })).toBeVisible()
  })
  const audible = await expect
    .poll(async () => (await browser.tabs()).tabs.some((tab) => tab.audible), { timeout: 10_000 })
    .toBe(true)
    .then(
      () => true,
      () => false
    )
  if (!audible) {
    test.info().annotations.push({
      type: 'visual-review',
      description: 'No tab became audible on this runner; the strip shows no speaker.',
    })
  }
}

/**
 * Keeps a browser tool running in the agent's tab, so the strip shows the agent working there. A
 * wait is capped at two minutes, so each theme starts its own when the last one has ended.
 */
async function keepAgentWorking(browser: VisualBrowser, authorizer: ToolAuthorizer): Promise<void> {
  if ((await browser.tabs()).automationActive) return
  const args = { text: 'never appears', timeoutMs: 120_000 }
  const callId = authorizer.issue(SCOPE, 'browser_wait_for', args)
  void browser.shell
    .evaluate(
      ({ callId, args, scope }) =>
        (globalThis as DesktopBridge).simDesktop.browserAgent.executeTool(
          callId,
          'browser_wait_for',
          args,
          scope
        ),
      { callId, args, scope: SCOPE }
    )
    .catch(() => undefined)
  await expect.poll(async () => (await browser.tabs()).automationActive).toBe(true)
}

/**
 * One capture's setup and screenshot. A state that cannot be reached fails the test but leaves the
 * remaining captures to run, so one broken state does not hide every other screen from review.
 */
async function reviewStep(name: string, body: () => Promise<void>): Promise<void> {
  const error = await test.step(name, body).then(
    () => undefined,
    (cause: unknown) => cause
  )
  expect.soft(error, `${name} could not be captured`).toBeUndefined()
}

async function captureTheme(
  browser: VisualBrowser,
  authorizer: ToolAuthorizer,
  theme: 'light' | 'dark'
): Promise<void> {
  const { shell, site } = browser
  const notes = `${site}/notes`
  const panel = shell.locator('[data-mothership-panel]')
  await shell.evaluate((theme) => (globalThis as FixtureGlobals).setFixtureTheme?.(theme), theme)
  if (theme === 'dark') await expect(shell.locator('html')).toHaveClass(/\bdark\b/)
  else await expect(shell.locator('html')).not.toHaveClass(/\bdark\b/)
  const address = shell.getByRole('combobox', { name: /Search Google or enter a URL/ })

  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
  await expect(shell.getByRole('button', { name: 'Reload page' })).toBeVisible()
  await reviewStep('agent working in its tab', () => keepAgentWorking(browser, authorizer))
  await browser.capture(`${theme}-chrome-idle`)
  await browser.capture(`${theme}-tab-strip`, { locator: panel, height: 96 })

  await reviewStep('address field with inline completion, an open tab and a search', async () => {
    await address.click()
    await shell.keyboard.type('git')
    await expect(shell.getByRole('option', { name: /Switch to tab/ })).toBeVisible()
    await browser.capture(`${theme}-omnibox-suggestions`)
    await shell.keyboard.press('Escape')
    await shell.keyboard.press('Escape')
    await shell.keyboard.press('Escape')
  })

  await reviewStep('find bar', async () => {
    await browser.app.evaluate(
      ({ webContents }, { url, modifier }) => {
        const contents = webContents.getAllWebContents().find((entry) => entry.getURL() === url)
        if (!contents) throw new Error(`No page at ${url}`)
        contents.focus()
        const input = { keyCode: 'F', modifiers: [modifier] } as Electron.KeyboardInputEvent
        contents.sendInputEvent({ ...input, type: 'keyDown' })
        contents.sendInputEvent({ ...input, type: 'keyUp' })
      },
      { url: notes, modifier: PRIMARY === 'Meta' ? 'meta' : 'control' }
    )
    const find = shell.getByRole('textbox', { name: 'Find in page' })
    await expect(find).toBeFocused()
    await shell.keyboard.type('planning')
    await shell.waitForTimeout(500)
    await browser.capture(`${theme}-find-bar`)
    await shell.keyboard.press('Escape')
  })

  await reviewStep('downloads menu', async () => {
    await shell.getByRole('button', { name: /^Downloads/ }).click()
    await expect(shell.getByRole('menuitem', { name: /dataset\.zip/ })).toBeVisible()
    await browser.capture(`${theme}-downloads-menu`)
    await shell.keyboard.press('Escape')
  })

  await reviewStep('ask about this page', async () => {
    await shell.getByRole('button', { name: 'Ask about this page' }).click()
    const composer = shell.locator('#composer')
    await expect(composer).toContainText('Quarterly planning notes')
    await browser.capture(`${theme}-ask-about-page`)
    await browser.capture(`${theme}-composer-chip`, { locator: composer })
    await composer.locator('textarea').focus()
    await shell.keyboard.press(`${PRIMARY}+A`)
    await shell.keyboard.press('Backspace')
  })

  await browser.capture(`${theme}-wait-card`, {
    locator: shell.getByRole('region', { name: 'Chat' }),
  })

  await reviewStep('loading with Stop', async () => {
    await browser.act({ action: 'switch-tab', tabId: await browser.tabId(`${site}/slow`) })
    await expect(shell.getByRole('button', { name: 'Stop loading' })).toBeVisible()
    await browser.capture(`${theme}-loading-stop`)
  })

  await reviewStep('page issue', async () => {
    const tabs = await browser.tabs()
    const failed = tabs.tabs.find((tab) => tab.issue)
    if (!failed) throw new Error('The unreachable page reported no issue')
    await browser.act({ action: 'switch-tab', tabId: failed.tabId })
    await expect(shell.getByRole('button', { name: 'Reload', exact: true })).toBeVisible()
    await browser.capture(`${theme}-page-issue`)
  })
}
