import { fileURLToPath } from 'node:url'
import type { Locator, Page } from '@playwright/test'
import { bundleSimFixture, expect, focusFirstWindow, test } from './harness'
import { serveSignedIn } from './session-fixture'
import { captureVisual, reviewStep, setVisualTheme, VISUAL_THEMES } from './visual-review'

/**
 * Captures the desktop-only settings pages, light and dark, for visual review: Settings › Desktop
 * (with Local files and its allowed folders) and Settings › Browser with its Passwords view, each
 * at the top and scrolled to the end, reading the real desktop bridge. The screenshots are uploaded
 * as `desktop-visual-review-*`; nothing is compared against a baseline.
 */

const FIXTURE = fileURLToPath(
  new URL('../../sim/scripts/fixtures/desktop-settings-visual.tsx', import.meta.url)
)
/** Matches Next's browser Buffer polyfill, which application code relies on. */
const BROWSER_BUFFER = fileURLToPath(new URL('./fixtures/browser-buffer.ts', import.meta.url))
/** Server modules client code reaches without calling them, as in the browser review. */
const EMPTY_MODULE = fileURLToPath(new URL('./fixtures/empty-module.cjs', import.meta.url))
/** No browser scope is on screen; the capture helper only reads it for a native page. */
const SCOPE = 'settings-visual-review'

const SHELL_PAGE =
  '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>'

interface SettingsPage {
  name: string
  /** The fixture's query: which section, and any of the page's own sub-view keys. */
  query: string
  ready(shell: Page): Locator
}

const PAGES: SettingsPage[] = [
  {
    name: 'settings-desktop',
    query: '',
    ready: (shell) => shell.getByText('Launch Sim at login', { exact: true }),
  },
  {
    name: 'settings-browser',
    query: '?section=browser',
    ready: (shell) => shell.getByText('Web browsing', { exact: true }),
  },
  {
    name: 'settings-browser-passwords',
    query: '?section=browser&browserView=passwords',
    ready: (shell) => shell.getByText('Passwords', { exact: true }).first(),
  },
]

test('desktop settings visual review captures', async ({ desktop }) => {
  test.setTimeout(180_000)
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
      if (url.pathname !== '/fixture.js' && url.pathname !== '/fixture.css') return false
      const script = url.pathname.endsWith('.js')
      response.writeHead(200, { 'Content-Type': script ? 'text/javascript' : 'text/css' })
      response.end(script ? js : css)
      return true
    },
  })

  try {
    const { app } = await desktop.launch({ origin: server.origin })
    const shell = await app.firstWindow()
    const pageErrors: string[] = []
    shell.on('pageerror', (error) => pageErrors.push(error.message))
    await focusFirstWindow(app)
    const size = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      // Keep the physical window inside the small displays used by macOS CI.
      window.setMinimumSize(0, 0)
      window.setContentSize(1100, 900)
      return window.getContentSize()
    })
    await expect.poll(() => shell.evaluate(() => innerWidth)).toBe(size[0])

    for (const page of PAGES) {
      await reviewStep(page.name, async () => {
        await shell.goto(`${server.origin}/${page.query}`)
        await expect(page.ready(shell), pageErrors.join('\n')).toBeVisible({ timeout: 30_000 })
        for (const theme of VISUAL_THEMES) {
          await setVisualTheme(shell, theme)
          await captureVisual(shell, SCOPE, `${theme}-${page.name}`, { page: false })
          const scrolled = await shell.evaluate(() => {
            let moved = false
            for (const element of document.querySelectorAll<HTMLElement>('*')) {
              if (element.scrollHeight <= element.clientHeight + 1) continue
              if (!/auto|scroll/.test(getComputedStyle(element).overflowY)) continue
              element.scrollTop = element.scrollHeight
              moved = true
            }
            return moved
          })
          if (scrolled) {
            await captureVisual(shell, SCOPE, `${theme}-${page.name}-end`, { page: false })
          }
          await shell.evaluate(() => {
            for (const element of document.querySelectorAll<HTMLElement>('*')) element.scrollTop = 0
          })
        }
      })
    }
    expect.soft(pageErrors).toEqual([])
  } finally {
    await server.close()
  }
})
