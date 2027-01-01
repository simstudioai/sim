import { fileURLToPath } from 'node:url'
import type { ElectronApplication, Page } from '@playwright/test'
import type { BrowserPanelAction, BrowserTabsState } from '@sim/browser-protocol'
import {
  bundleSimFixture,
  type DesktopBridge,
  expect,
  focusFirstWindow,
  serve,
  test,
  ToolAuthorizer,
} from './harness'
import { serveSignedIn } from './session-fixture'
import {
  captureVisual,
  reached,
  reviewStep,
  setVisualTheme,
  VISUAL_THEMES,
  type VisualCaptureOptions,
  type VisualTheme,
} from './visual-review'

/**
 * Captures Sim's browser chrome in light and dark for visual review: the address field idle and
 * with suggestions, a load with Stop, a page issue, the find bar, the downloads menu, the toolbar
 * menu, a new tab, a site's sign-in prompt, the tab strip (loading, audible, unloaded and agent
 * tabs, and more tabs than fit), Ask about this page, the agent's wait card, a wide panel, and the
 * narrowest panel, whose toolbar and divider geometry are also measured. The screenshots are
 * uploaded as `desktop-visual-review-*`; nothing is compared against a baseline.
 */

const FIXTURE = fileURLToPath(
  new URL('../../sim/scripts/fixtures/browser-visual.tsx', import.meta.url)
)
/** Matches Next's browser Buffer polyfill, which application code relies on. */
const BROWSER_BUFFER = fileURLToPath(new URL('./fixtures/browser-buffer.ts', import.meta.url))
/**
 * Server modules client code reaches without calling them: the composer's resource menu imports
 * `hooks/queries/logs`, whose `lib/logs/filters` imports the database schema, and the tab icon's
 * `components/ui` barrel reaches `node:crypto` through the password generator. Next tree-shakes
 * them out of the client bundle; esbuild has to be told.
 */
const EMPTY_MODULE = fileURLToPath(new URL('./fixtures/empty-module.cjs', import.meta.url))
const SCOPE = 'browser-visual-review'
const IS_MAC = process.platform === 'darwin'
/** Roughly 11 characters of the 14px address text: a whole typical host name. */
const MIN_NARROW_ADDRESS_WIDTH = 80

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

/** Pages for the tabs that overflow the strip, each under its own title. */
const EXTRA_TAB_TITLES = [
  'Roadmap',
  'Hiring plan',
  'Budget review',
  'Release checklist',
  'Design critique',
  'Incident review',
  'Onboarding guide',
  'Launch announcement',
]

const DOWNLOAD_DONE_BYTES = 240 * 1024
const DOWNLOAD_SLOW_BYTES = 48 * 1024 * 1024

interface VisualBrowser {
  app: ElectronApplication
  shell: Page
  site: string
  tabs(): Promise<BrowserTabsState>
  tabId(url: string): Promise<string>
  act(action: BrowserPanelAction): Promise<void>
  openTab(url: string): Promise<void>
  /** Runs `open` and returns the id of the one tab it added. */
  opened(open: () => Promise<void>): Promise<string>
  /** Opens a blank tab, as the strip's new-tab control does. */
  openBlankTab(): Promise<void>
  /** Saves the window as `visual-<name>.png` with the native page laid in; see {@link captureVisual}. */
  capture(name: string, options?: VisualCaptureOptions): Promise<void>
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
          response.write(Buffer.alloc(1024 * 1024))
          held.add(response)
        } else {
          response.end(Buffer.alloc(DOWNLOAD_DONE_BYTES))
        }
        return true
      }
      if (url.pathname === '/basic') {
        response.writeHead(401, {
          'Content-Type': 'text/html',
          'WWW-Authenticate': 'Basic realm="Team wiki"',
        })
        response.end('<!doctype html><title>Sign in required</title>')
        return true
      }
      const topic = url.pathname.startsWith('/topic/')
        ? decodeURIComponent(url.pathname.slice('/topic/'.length))
        : null
      const page =
        SITE_PAGES[url.pathname] ??
        (topic ? sitePage(topic, `<h1>${topic}</h1><p>Notes on ${topic.toLowerCase()}.</p>`) : null)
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

    const browser = visualBrowser(app, shell, server.site)
    await setUpTabs(browser, authorizer)

    for (const theme of VISUAL_THEMES) {
      await test.step(`${theme} captures`, () => captureTheme(browser, authorizer, theme))
    }
    await test.step('many tabs and a wide panel', () => captureManyTabsAndWidePanel(browser))
    await test.step('the narrowest panel', () => checkNarrowPanel(browser))
  } finally {
    for (const response of held) response.end()
    await server.close()
  }
})

function visualBrowser(app: ElectronApplication, shell: Page, site: string): VisualBrowser {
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
    async opened(open) {
      const before = new Set((await tabs()).tabs.map((tab) => tab.tabId))
      await open()
      let id: string | undefined
      await expect
        .poll(async () => {
          id = (await tabs()).tabs.find((tab) => !before.has(tab.tabId))?.tabId
          return id
        })
        .toBeTruthy()
      if (!id) throw new Error('No tab opened')
      return id
    },
    async openBlankTab() {
      await gesture()
      await shell.evaluate(
        (scope) => (globalThis as DesktopBridge).simDesktop.browserAgent.openTab?.(scope),
        SCOPE
      )
    },
    capture: (name, options) => captureVisual(shell, SCOPE, name, options),
  }
}

/** A loopback site nothing listens on, so a page there is refused the way a down site is. */
async function closedSite(): Promise<string> {
  const server = await serve(() => undefined)
  await server.close()
  return `${server.site}/`
}

/**
 * The tab set every capture shares: the page in front, one the agent is working in, one playing
 * sound, two left idle until they unloaded, one still loading, and one that failed to load. Two
 * downloads, one finished and one still running, belong to the same browser.
 */
async function setUpTabs(browser: VisualBrowser, authorizer: ToolAuthorizer): Promise<void> {
  const { app, shell, site } = browser
  const notes = `${site}/notes`
  await browser.openTab(notes)
  await authorizer.execute(shell, SCOPE, 'browser_open_tab', { url: `${site}/agent` })
  await browser.openTab(`${site}/audio`)
  await browser.openTab(`${site}/git`)
  await browser.openTab(`${site}/archive`)
  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
  // A tab playing sound is never unloaded, so it has to be audible before the idle sweep.
  await reached(
    expect
      .poll(async () => (await browser.tabs()).tabs.some((tab) => tab.audible), { timeout: 10_000 })
      .toBe(true),
    () => 'No tab became audible on this runner; the strip shows no speaker.'
  )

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
    await reached(
      expect
        .poll(async () => (await pageUrls()).includes(`${site}/archive`), { timeout: 15_000 })
        .toBe(false),
      async () => `The idle archive tab stayed loaded; live pages: ${(await pageUrls()).join(', ')}`
    )
  } finally {
    await app.evaluate(() => {
      const { simE2eRealNow } = globalThis as typeof globalThis & { simE2eRealNow?: () => number }
      if (simE2eRealNow) Date.now = simE2eRealNow
    })
  }

  await browser.openTab(`${site}/slow`)
  await browser.openTab(await closedSite())
  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
  await reviewStep('a finished and a running download', async () => {
    await browser.act({ action: 'navigate', url: `${site}/files/report.pdf` })
    // A second navigation in the same tab could cancel the first download before it lands.
    await expect(shell.getByRole('button', { name: 'Downloads', exact: true })).toBeVisible()
    await browser.act({ action: 'navigate', url: `${site}/files/dataset.zip` })
    await expect(shell.getByRole('button', { name: /^Downloads/ })).toBeVisible()
  })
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

async function captureTheme(
  browser: VisualBrowser,
  authorizer: ToolAuthorizer,
  theme: VisualTheme
): Promise<void> {
  const { shell, site } = browser
  const notes = `${site}/notes`
  const panel = shell.locator('[data-mothership-panel]')
  await setVisualTheme(shell, theme)
  const address = shell.getByRole('combobox', { name: 'Search or enter a URL' })

  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
  await expect(shell.getByLabel('Reload page', { exact: true })).toBeVisible()
  if (theme === 'dark') {
    await reviewStep('theme notice', async () => {
      await expect(shell.getByRole('status').filter({ hasText: 'theme' })).toBeVisible()
      await browser.capture(`${theme}-theme-notice`, { crop: { locator: panel, height: 140 } })
      await shell.getByRole('button', { name: 'Dismiss theme notice' }).click()
    })
  }
  await reviewStep('agent working in its tab', () => keepAgentWorking(browser, authorizer))
  await browser.capture(`${theme}-chrome-idle`)
  await browser.capture(`${theme}-tab-strip`, { crop: { locator: panel, height: 96 } })

  await reviewStep('address field with inline completion, an open tab and a search', async () => {
    await address.click()
    await shell.keyboard.type('git')
    await expect(shell.getByRole('option', { name: /Switch to tab/ })).toBeVisible()
    await browser.capture(`${theme}-omnibox-suggestions`)
    // Escape backs out one step at a time: the highlight, the edited text, then the field.
    const pressEscape = async (step: number) => {
      await shell.keyboard.press('Escape')
      await browser.capture(`${theme}-omnibox-escape-${step}`, {
        crop: { locator: panel, height: 260 },
      })
    }
    try {
      await pressEscape(1)
      await expect(address).toBeFocused()
      await expect(address).toHaveValue('git')
      await pressEscape(2)
      await expect(address).toBeFocused()
      await expect(address).toHaveValue(notes)
      await pressEscape(3)
      await expect(address).not.toBeFocused()
    } finally {
      await address.blur()
    }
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
      { url: notes, modifier: IS_MAC ? 'meta' : 'control' }
    )
    const find = shell.getByRole('textbox', { name: 'Find in page' })
    await expect(find).toBeFocused()
    await shell.keyboard.type('planning')
    await expect(shell.getByText(/^\d+ of \d+$/)).toBeVisible()
    await browser.capture(`${theme}-find-bar`)
    await shell.keyboard.press('Escape')
  })

  await reviewStep('downloads menu', async () => {
    await shell.getByRole('button', { name: /^Downloads/ }).click()
    try {
      await expect(shell.getByRole('menuitem', { name: /dataset\.zip/ })).toBeVisible()
      await browser.capture(`${theme}-downloads-menu`)
    } finally {
      await shell.keyboard.press('Escape')
    }
  })

  await reviewStep('ask about this page', async () => {
    await shell.getByRole('button', { name: 'Ask about this page' }).click()
    const composer = shell.locator('#composer')
    try {
      await expect(composer).toContainText('Quarterly planning notes')
      await browser.capture(`${theme}-ask-about-page`)
      await browser.capture(`${theme}-composer-chip`, {
        crop: { locator: composer },
        page: false,
      })
    } finally {
      await composer.locator('textarea').focus()
      await shell.keyboard.press(IS_MAC ? 'Meta+A' : 'Control+A')
      await shell.keyboard.press('Backspace')
    }
  })

  await browser.capture(`${theme}-wait-card`, {
    crop: { locator: shell.getByRole('region', { name: 'Chat' }) },
    page: false,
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
    await expect(shell.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
    await browser.capture(`${theme}-page-issue`, { page: false })
    // No native page is showing to stand a captured frame in for, so the menu is Sim's own, not the shell's.
    await shell.getByRole('button', { name: 'Browser menu' }).click()
    try {
      await expect(shell.getByRole('menuitem', { name: 'Browser settings' })).toBeVisible()
    } finally {
      await shell.keyboard.press('Escape')
    }
  })

  await reviewStep('toolbar menu', async () => {
    // On a tab whose page Sim draws itself (the issue above, a new tab) there is no native frame to
    // stand in for, so the menu falls back to the native one; open it over a loaded page.
    await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
    await expect(shell.getByRole('button', { name: 'Reload page' })).toBeVisible()
    // Right after the switch the page's frame can still be settling, and a capture that misses it
    // opens the native fallback menu, which the shell cannot see; ask again until Sim's own opens.
    await expect(async () => {
      await shell.getByRole('button', { name: 'Browser menu' }).click()
      await expect(shell.getByRole('menuitem', { name: /Import passwords/ })).toBeVisible({
        timeout: 3_000,
      })
    }).toPass({ timeout: 20_000 })
    try {
      await expect(shell.getByRole('menuitem', { name: /Zoom in/ })).toBeVisible()
      await browser.capture(`${theme}-toolbar-menu`)
    } finally {
      await shell.keyboard.press('Escape')
    }
  })

  await reviewStep('new tab', async () => {
    const tabId = await browser.opened(() => browser.openBlankTab())
    try {
      await expect(shell.getByRole('region', { name: 'New tab' })).toBeVisible()
      await browser.capture(`${theme}-new-tab`, { page: false })
    } finally {
      await browser.act({ action: 'close-tab', tabId })
    }
  })

  await reviewStep("a site's sign-in prompt", async () => {
    const tabId = await browser.opened(() => browser.openTab(`${site}/basic`))
    const dialog = shell.getByRole('dialog', { name: 'Sign in' })
    try {
      await expect(dialog).toBeVisible()
      // The modal draws the page's frame itself, under its backdrop.
      await browser.capture(`${theme}-sign-in-prompt`, { page: false })
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(dialog).toBeHidden()
    } finally {
      await browser.act({ action: 'close-tab', tabId })
    }
  })
}

/**
 * More tabs than the strip holds, in both themes, then the panel at the width of a large window.
 * The extra tabs close again, so the narrowest panel is measured with the usual set.
 */
async function captureManyTabsAndWidePanel(browser: VisualBrowser): Promise<void> {
  const { app, shell, site } = browser
  const panel = shell.locator('[data-mothership-panel]')
  const extra: string[] = []
  try {
    for (const title of EXTRA_TAB_TITLES) {
      extra.push(
        await browser.opened(() => browser.openTab(`${site}/topic/${encodeURIComponent(title)}`))
      )
    }
    for (const theme of VISUAL_THEMES) {
      await setVisualTheme(shell, theme)
      await browser.capture(`${theme}-many-tabs`)
      await browser.capture(`${theme}-many-tabs-strip`, { crop: { locator: panel, height: 96 } })
    }
    await reviewStep('wide panel', async () => {
      const contentWidth = () =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize()[0])
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(1600, 900)
      )
      // macOS keeps a window on its screen, so a small runner display may leave it narrower.
      await expect
        .poll(async () => (await shell.evaluate(() => innerWidth)) === (await contentWidth()))
        .toBe(true)
      for (const theme of VISUAL_THEMES) {
        await setVisualTheme(shell, theme)
        await browser.capture(`${theme}-wide-panel`)
      }
    })
  } finally {
    for (const tabId of extra) await browser.act({ action: 'close-tab', tabId })
  }
}

/**
 * A narrow panel (280px: half of what the window's minimum width leaves beside an open sidebar),
 * with the widest toolbar (downloads beside the address): the address keeps a readable width, the
 * controls stay inside the toolbar without overlapping, and the native page fills the panel body
 * inside its border. Measured, not only captured.
 */
async function checkNarrowPanel(browser: VisualBrowser): Promise<void> {
  const { app, shell, site } = browser
  const notes = `${site}/notes`
  await browser.act({ action: 'switch-tab', tabId: await browser.tabId(notes) })
  await expect(shell.getByRole('button', { name: /^Downloads/ })).toBeVisible()
  const panel = shell.locator('[data-mothership-panel]')
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setMinimumSize(0, 0)
    window.setContentSize(800, window.getContentSize()[1])
  })
  // Stands in for the workspace sidebar, leaving the 560px chat area the panel takes half of.
  await shell
    .locator('[data-ready]')
    .evaluate((root: HTMLElement) => root.style.setProperty('margin-left', '240px'))
  await expect
    .poll(() => panel.evaluate((element) => element.getBoundingClientRect().width))
    .toBeCloseTo(280, 0)
  await browser.capture('narrow-panel')

  const address = await shell.getByRole('combobox', { name: 'Search or enter a URL' }).boundingBox()
  expect(address?.width ?? 0).toBeGreaterThanOrEqual(MIN_NARROW_ADDRESS_WIDTH)

  const toolbar = await shell
    .getByRole('button', { name: 'Back', exact: true })
    .locator('..')
    .evaluate((row) => {
      const bounds = row.getBoundingClientRect()
      const controls = [...row.children]
        .map((child) => child.getBoundingClientRect())
        .filter((rect) => rect.width > 0)
        .map(({ left, right }) => ({ left, right }))
      return { left: bounds.left, right: bounds.right, controls }
    })
  expect(toolbar.controls.length).toBeGreaterThanOrEqual(6)
  for (const [index, control] of toolbar.controls.entries()) {
    expect(control.left).toBeGreaterThanOrEqual(toolbar.left)
    expect(control.right).toBeLessThanOrEqual(toolbar.right)
    const next = toolbar.controls[index + 1]
    if (next) expect(next.left).toBeGreaterThanOrEqual(control.right)
  }

  await expect(shell.getByRole('button', { name: 'Ask about this page' })).toBeHidden()
  await shell.getByRole('button', { name: 'Browser menu' }).click()
  await expect(shell.getByRole('menuitem', { name: /Ask about this page/ })).toBeVisible()
  await shell.keyboard.press('Escape')
  await expect(shell.getByRole('menuitem', { name: /Ask about this page/ })).toBeHidden()

  const panelBox = await panel.boundingBox()
  if (!panelBox) throw new Error('Missing panel bounds')
  const nativeBounds = () =>
    app.evaluate(({ BrowserWindow, WebContentsView }, url) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
        (child) => child instanceof WebContentsView && child.webContents.getURL() === url
      )
      return view?.getVisible() ? view.getBounds() : null
    }, notes)
  // The page starts just inside the panel's left border.
  await expect
    .poll(async () => (await nativeBounds())?.x ?? Number.NaN)
    .toBeCloseTo(panelBox.x + 1, 0)
  // The page ends at the panel's right edge.
  const page = await nativeBounds()
  expect(
    Math.abs((page?.x ?? 0) + (page?.width ?? 0) - (panelBox.x + panelBox.width))
  ).toBeLessThanOrEqual(1)
}
