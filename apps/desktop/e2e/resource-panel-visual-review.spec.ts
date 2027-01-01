import { fileURLToPath } from 'node:url'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  TERMINAL_TOOL_NAME,
  type TerminalOperation,
  type TerminalToolArgs,
  type TerminalToolResponse,
} from '@sim/terminal-protocol'
import {
  bundleSimFixture,
  type DesktopBridge,
  expect,
  focusFirstWindow,
  test,
  ToolAuthorizer,
} from './harness'
import { serveSignedIn } from './session-fixture'
import {
  captureVisual,
  reviewStep,
  setVisualTheme,
  VISUAL_THEMES,
  type VisualCaptureOptions,
} from './visual-review'

/**
 * Captures the chat's resource panel in the desktop app, light and dark, for visual review: the
 * real panel (`MothershipView`) with its strip of browser tabs and terminals, add control, expand
 * and close, beside a chat. Terminals are real shells: a new one, an agent command running,
 * cancelled, finished, failing, long output at its end and scrolled back, several at once, the
 * context menu at actual size and at its zoom limit, and a narrow panel. Then a browser tab next
 * to the terminals, the panel expanded, closed, its add menu, and a chat too narrow to split, where
 * the panel covers the chat. The screenshots are uploaded as `desktop-visual-review-*`; nothing is
 * compared against a baseline.
 */

const FIXTURE = fileURLToPath(
  new URL('../../sim/scripts/fixtures/desktop-resources-visual.tsx', import.meta.url)
)
/** Matches Next's browser Buffer polyfill, which application code relies on. */
const BROWSER_BUFFER = fileURLToPath(new URL('./fixtures/browser-buffer.ts', import.meta.url))
/**
 * Server modules client code reaches without calling them, which Next tree-shakes out of the client
 * bundle and esbuild has to be told about: the database schema and `node:crypto` (as in the
 * browser review), and `micromatch`, which the desktop bridge's local-filesystem tools import for
 * glob matching the panel never does.
 */
const EMPTY_MODULE = fileURLToPath(new URL('./fixtures/empty-module.cjs', import.meta.url))
const SCOPE = 'desktop-resources-visual'

const SHELL_PAGE =
  '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>'

const DOCS_PAGE = `<!doctype html><html><head><title>Project docs</title>
<meta name="color-scheme" content="light dark">
<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:680px;margin:48px auto;padding:0 24px}h1{font-size:28px;margin:0 0 12px}</style>
</head><body><h1>Project docs</h1><p>Install the dependencies, run the build, then start the dev server.</p>
<h2>Commands</h2><ul><li><code>build</code> compiles the app.</li><li><code>test</code> runs the suite.</li></ul></body></html>`

/**
 * The agent's commands. Each one's output is waited on by text its command line does not contain
 * (the shell computes it), so a match is the output and never the echoed command. The first is a
 * build: a few steps of output, then a watcher that runs until it is stopped.
 */
const WATCH_COMMAND =
  'for step in install compile bundle test; do echo "> $step"; sleep 0.2; done; echo "Watching $((2 + 2)) packages for changes"; sleep 600'
const WATCH_OUTPUT = 'Watching 4 packages'
const FINISHED_COMMAND =
  'printf \'dist/app.js     182 KB\\ndist/app.css     24 KB\\n\'; echo "Build finished in $((4)).2s"'
const FINISHED_OUTPUT = 'Build finished in 4.2s'
const FAILING_COMMAND = 'cat config/missing-settings.yaml'
const FAILING_OUTPUT = 'No such file or directory'
const LONG_COMMAND = "seq -f 'line %g of 400' 1 400"
const LONG_OUTPUT = 'line 400 of 400'

/** The narrowest window that still splits the chat area (below `md` the panel covers the chat). */
const SPLIT_WIDTH = 800
/** Below `md`, where the open panel covers the conversation. */
const NARROW_WIDTH = 700

type FixtureGlobals = DesktopBridge & { showFixtureResource?: (resourceId: string) => void }

interface ResourcePanel {
  app: ElectronApplication
  shell: Page
  /** The visible terminal's host, which takes the pointer and the context menu. */
  terminalHost(): Locator
  /** A trusted keypress, which browser and terminal commands require shortly before them. */
  gesture(): Promise<void>
  /** Opens a terminal as the strip's add control does and shows it; returns its id. */
  openTerminal(): Promise<string>
  /** Selects a resource in the strip by its id (a browser tab id, or `terminal:<id>`). */
  show(resourceId: string): Promise<void>
  /** Runs an agent terminal call, authorized as the server would, retrying while the shell is busy. */
  agent(operation: TerminalOperation, args: TerminalToolArgs): Promise<TerminalToolResponse>
  /** Waits until a terminal's screen holds `text` and has stopped changing. */
  settled(terminalId: string, text?: string): Promise<void>
  resizeWindow(width: number): Promise<void>
  /** Captures `<theme>-<name>` in light and dark. */
  captureThemes(name: string, options?: VisualCaptureOptions): Promise<void>
}

test('resource panel visual review captures: terminals, a browser tab and the panel header', async ({
  desktop,
}) => {
  test.setTimeout(360_000)
  const authorizer = new ToolAuthorizer('resources-visual')
  const { js, css } = await bundleSimFixture(
    { file: FIXTURE },
    {
      inject: [BROWSER_BUFFER],
      alias: {
        'node:crypto': EMPTY_MODULE,
        '@sim/db/schema': EMPTY_MODULE,
        micromatch: EMPTY_MODULE,
      },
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
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end(DOCS_PAGE)
      return true
    },
  })

  try {
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await app.firstWindow()
    const pageErrors: string[] = []
    shell.on('pageerror', (error) => pageErrors.push(error.message))
    await focusFirstWindow(app)
    await expect(shell.locator('[data-ready]'), pageErrors.join('\n')).toBeAttached({
      timeout: 60_000,
    })
    const panel = resourcePanel(app, shell, authorizer)
    await panel.resizeWindow(1280)

    const build = await test.step('terminals', () => captureTerminals(panel))
    await test.step('a browser tab beside the terminals, and the panel header', () =>
      capturePanel(panel, server.site, build))
  } finally {
    await server.close()
  }
})

function resourcePanel(
  app: ElectronApplication,
  shell: Page,
  authorizer: ToolAuthorizer
): ResourcePanel {
  const screen = (terminalId: string) =>
    shell.evaluate(
      ({ terminalId, scope }) =>
        (globalThis as DesktopBridge).simDesktop.terminal.getScrollback(terminalId, scope),
      { terminalId, scope: SCOPE }
    )
  // Browser and terminal commands need a recent trusted input event in Sim, as a real one gives.
  const gesture = () => shell.keyboard.press('Shift')
  const show = async (resourceId: string) => {
    await gesture()
    await shell.evaluate(
      (resourceId) => (globalThis as FixtureGlobals).showFixtureResource?.(resourceId),
      resourceId
    )
  }
  // The panel's terminal host; the chat's prompt editor carries the same paste attribute.
  const terminalHost = () =>
    shell.locator('[data-mothership-panel] [data-paste-max-bytes]').filter({ visible: true })
  return {
    app,
    shell,
    terminalHost,
    gesture,
    async openTerminal() {
      await gesture()
      const terminalId = await shell.evaluate(async (scope) => {
        const state = await (globalThis as DesktopBridge).simDesktop.terminal.openTerminal(
          undefined,
          scope
        )
        return state.activeTerminalId
      }, SCOPE)
      if (!terminalId) throw new Error('No terminal opened')
      await show(`terminal:${terminalId}`)
      await expect(terminalHost()).toHaveCount(1)
      return terminalId
    },
    show,
    async agent(operation, args) {
      let response: TerminalToolResponse | undefined
      await expect
        .poll(
          async () => {
            const callId = authorizer.issue(SCOPE, TERMINAL_TOOL_NAME, { operation, args })
            response = await shell.evaluate(
              ({ callId, operation, args, scope }) =>
                (globalThis as DesktopBridge).simDesktop.terminal.executeTool(
                  callId,
                  operation,
                  args,
                  scope
                ),
              { callId, operation, args, scope: SCOPE }
            )
            return response.code
          },
          { timeout: 60_000 }
        )
        .not.toBe('BUSY')
      if (!response?.ok) throw new Error(`terminal ${operation} failed: ${response?.error}`)
      return response
    },
    async settled(terminalId, text = '') {
      let last = ''
      await expect
        .poll(
          async () => {
            const next = await screen(terminalId)
            const steady = next === last && next.trim().length > 0 && next.includes(text)
            last = next
            return steady
          },
          { timeout: 30_000, intervals: [250] }
        )
        .toBe(true)
    },
    async resizeWindow(width) {
      const size = await app.evaluate(({ BrowserWindow }, width) => {
        const window = BrowserWindow.getAllWindows()[0]
        // Keep the physical window inside the small displays used by macOS CI. A 0×0 minimum
        // leaves the window's own 800px minimum in place on macOS, so lift it to 1×1.
        window.setMinimumSize(1, 1)
        window.setContentSize(width, 800)
        return window.getContentSize()
      }, width)
      expect(size[0]).toBe(width)
      await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(width)
    },
    async captureThemes(name, options) {
      for (const theme of VISUAL_THEMES) {
        await setVisualTheme(shell, theme)
        await captureVisual(shell, SCOPE, `${theme}-${name}`, options)
      }
    },
  }
}

/** Terminal captures. Returns the agent's terminal, which later captures show again. */
async function captureTerminals(panel: ResourcePanel): Promise<string> {
  const { shell } = panel
  const terminalOnly = { page: false }
  const build = await panel.openTerminal()
  // The strip keeps a terminal's activity spinner up for a second after the agent's command ends,
  // so a capture of the ended command waits for the tab's plain glyph to return.
  const activitySettled = () => expect(shell.locator('[role="tab"] .animate-spin')).toHaveCount(0)

  await reviewStep('a new terminal', async () => {
    await panel.settled(build)
    await panel.captureThemes('terminal-new', terminalOnly)
  })

  await reviewStep('an agent command running', async () => {
    await panel.agent('run', { terminalId: build, command: WATCH_COMMAND, waitSeconds: 2 })
    await panel.settled(build, WATCH_OUTPUT)
    await panel.captureThemes('terminal-running', terminalOnly)
  })

  await reviewStep('the command cancelled', async () => {
    await panel.agent('kill', { terminalId: build, signal: 'SIGTERM' })
    await panel.settled(build)
    await activitySettled()
    await panel.captureThemes('terminal-cancelled', terminalOnly)
  })

  await reviewStep('a command finished', async () => {
    await panel.agent('run', { terminalId: build, command: FINISHED_COMMAND, waitSeconds: 30 })
    await panel.settled(build, FINISHED_OUTPUT)
    await activitySettled()
    await panel.captureThemes('terminal-finished', terminalOnly)
  })

  await reviewStep('a command failing', async () => {
    await panel.agent('run', { terminalId: build, command: FAILING_COMMAND, waitSeconds: 30 })
    await panel.settled(build, FAILING_OUTPUT)
    await activitySettled()
    await panel.captureThemes('terminal-error', terminalOnly)
  })

  await reviewStep('long output, at its end and scrolled back', async () => {
    await panel.agent('run', { terminalId: build, command: LONG_COMMAND, waitSeconds: 30 })
    await panel.settled(build, LONG_OUTPUT)
    await panel.captureThemes('terminal-long-output', terminalOnly)
    await panel.terminalHost().hover()
    await shell.mouse.wheel(0, -1200)
    // xterm 6 scrolls with its own scrollbar, not a native one: the slider leaves the track's foot.
    await expect
      .poll(() =>
        panel
          .terminalHost()
          .locator('.xterm-scrollable-element > .scrollbar.vertical > .slider')
          .evaluate((slider) => {
            const track = slider.parentElement
            if (!(slider instanceof HTMLElement) || !track) return 0
            return track.clientHeight - slider.offsetTop - slider.offsetHeight
          })
      )
      .toBeGreaterThan(0)
    await panel.captureThemes('terminal-scrolled-back', terminalOnly)
  })

  await reviewStep('the context menu at actual size and at its zoom limit', async () => {
    await panel.show(`terminal:${build}`)
    const menu = shell.getByRole('menu')
    const zoomOut = shell.getByRole('menuitem', { name: /Zoom out/ })
    await panel.terminalHost().click({ button: 'right' })
    try {
      await expect(shell.getByRole('menuitem', { name: /Actual size/ })).toBeDisabled()
      await panel.captureThemes('terminal-context-menu', terminalOnly)
      // Each step closes the menu; reopen it until zooming out further would change nothing.
      for (let step = 0; step < 12 && (await zoomOut.isEnabled()); step++) {
        await zoomOut.click()
        await expect(menu).toBeHidden()
        await panel.terminalHost().click({ button: 'right' })
      }
      await expect(zoomOut).toBeDisabled()
      await panel.captureThemes('terminal-context-menu-zoom-limit', terminalOnly)
      await shell.getByRole('menuitem', { name: /Actual size/ }).click()
    } finally {
      if (await menu.isVisible()) await shell.keyboard.press('Escape')
    }
  })

  await reviewStep('several terminals', async () => {
    await panel.openTerminal()
    const latest = await panel.openTerminal()
    await panel.settled(latest)
    await panel.captureThemes('terminals-several', terminalOnly)
  })

  await reviewStep('a narrow panel', async () => {
    await panel.show(`terminal:${build}`)
    await panel.resizeWindow(SPLIT_WIDTH)
    await expect
      .poll(() =>
        shell
          .locator('[data-mothership-panel]')
          .evaluate((element) => element.getBoundingClientRect().width)
      )
      .toBeCloseTo(SPLIT_WIDTH / 2, 0)
    await panel.settled(build)
    await panel.captureThemes('terminal-narrow-panel', terminalOnly)
    await panel.resizeWindow(1280)
  })

  return build
}

async function capturePanel(panel: ResourcePanel, site: string, build: string): Promise<void> {
  const { shell } = panel
  const chat = shell.getByRole('region', { name: 'Chat' })

  const docsTab = await test.step('open a browser tab', async () => {
    await panel.gesture()
    const tabId = await shell.evaluate(
      async ({ url, scope }) => {
        const api = (globalThis as DesktopBridge).simDesktop.browserAgent
        const state = await api.openUrl?.(url, scope)
        return state?.activeTabId ?? null
      },
      { url: `${site}/docs`, scope: SCOPE }
    )
    if (!tabId) throw new Error('No browser tab opened')
    await panel.show(tabId)
    await expect(shell.getByLabel('Reload page', { exact: true })).toBeVisible()
    return tabId
  })

  await reviewStep('a browser tab beside the terminals', async () => {
    await panel.captureThemes('panel-browser-and-terminals')
  })

  await reviewStep('the panel expanded, over the whole chat area', async () => {
    await shell.getByRole('button', { name: 'Expand panel', exact: true }).click()
    await expect(chat).toBeHidden()
    await panel.captureThemes('panel-expanded-browser')
    await panel.show(`terminal:${build}`)
    await expect(panel.terminalHost()).toHaveCount(1)
    await panel.captureThemes('panel-expanded-terminal', { page: false })
    await shell.getByRole('button', { name: 'Restore split panel', exact: true }).click()
    await expect(chat).toBeVisible()
    await panel.show(docsTab)
    await expect(shell.getByLabel('Reload page', { exact: true })).toBeVisible()
  })

  await reviewStep('the panel closed', async () => {
    await shell.getByRole('button', { name: 'Close panel', exact: true }).click()
    const open = shell.getByRole('button', { name: /^Open panel/ })
    await expect(open).toBeVisible()
    await panel.captureThemes('panel-closed', { page: false })
    await open.click()
    await expect(shell.getByLabel('Reload page', { exact: true })).toBeVisible()
  })

  await reviewStep('a chat too narrow to split', async () => {
    await panel.resizeWindow(NARROW_WIDTH)
    await expect(chat).toBeHidden()
    await panel.captureThemes('narrow-chat-panel-browser')
    await panel.show(`terminal:${build}`)
    await expect(panel.terminalHost()).toHaveCount(1)
    await panel.captureThemes('narrow-chat-panel-terminal', { page: false })
    await shell.getByRole('button', { name: 'Back to chat', exact: true }).click()
    await expect(chat).toBeVisible()
    await panel.captureThemes('narrow-chat-panel-closed', { page: false })
  })

  // Last: the menu lists the workspace's resources, which this fixture origin does not serve.
  await reviewStep('the add menu', async () => {
    await panel.resizeWindow(1280)
    await panel.show(docsTab)
    await expect(shell.getByLabel('Reload page', { exact: true })).toBeVisible()
    await shell.getByRole('button', { name: 'Add resource' }).click()
    try {
      await expect(shell.getByRole('menu')).toBeVisible()
      await panel.captureThemes('panel-add-menu')
    } finally {
      await shell.keyboard.press('Escape')
    }
  })
}
