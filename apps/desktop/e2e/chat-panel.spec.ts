import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron, expect, test } from '@playwright/test'
import type { SimDesktopApi } from '@sim/desktop-bridge'
import { getErrorMessage } from '@sim/utils/errors'
import { build } from 'esbuild'
import postcss from 'postcss'
import loadPostcssConfig from 'postcss-load-config'

const DESKTOP_DIR = fileURLToPath(new URL('..', import.meta.url))
const SIM_DIR = fileURLToPath(new URL('../../sim/', import.meta.url))
/**
 * One chat as the product renders it: the product's resource panel over the real resize hook, with
 * a browser tab hosting the desktop app's native page. Bundled from source against the Sim app, as
 * the local-files suite bundles its product section.
 */
const FIXTURE_SOURCE = `import { StrictMode, useEffect, useState } from 'react'
import { PlatformSurface } from '@sim/emcn-platform/surface/platform-surface'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { createRoot } from 'react-dom/client'
import {
  activateBrowserScope,
  initBrowserAgentTransport,
  migrateBrowserScope,
  openUrlInNewBrowserTab,
} from '@/lib/browser-agent/transport'
import { ChatPanelTrigger } from '@/app/(product)/_components/chat/panel/chat-panel-trigger'
import { ResourcePanels } from '@/app/(product)/_components/chat/panel/resource-panels'
import { FeatureFlagsProvider } from '@/lib/core/config/feature-flags-context'
import { useMothershipResize } from '@/hooks/mothership-chat/use-mothership-resize'
import { SurfaceScopeProvider } from '@/app/(product)/_lib/surface-scope'
import { useChatPanelStore } from '@/stores/chat-panel/store'

const queryClient = new QueryClient()

/** The server-resolved flags the product's providers hand every chat surface. */
const FEATURE_FLAGS = {
  dashboards: false,
  'workflow-tests': false,
  'mothership-model-selector': false,
  'mothership-plan-mode': false,
}

const router: AppRouterInstance = {
  bfcacheId: 'fixture',
  back: () => history.back(),
  forward: () => history.forward(),
  refresh: () => location.reload(),
  push: (url: string) => location.assign(url),
  replace: (url: string) => location.replace(url),
  prefetch: () => {},
}

interface ChatFixtureProps {
  scopeId: string
  userId: string
}

/**
 * One chat as the product renders it: the product's resource panel over the real resize hook, with
 * one browser tab hosting the desktop app's native page.
 */
function ChatFixture({ scopeId, userId }: ChatFixtureProps) {
  const [collapsed, setCollapsed] = useState(false)
  const resize = useMothershipResize(scopeId, { userId, collapsed })
  const startBrowser = async () => {
    await activateBrowserScope(scopeId)
    await openUrlInNewBrowserTab(location.origin.replace('127.0.0.1', 'localhost') + '/page', scopeId)
  }
  return (
    <ResourcePanels
      alwaysOpenable={false}
      panel={{
        resources: [{ id: 'fixture-browser', type: 'browser', title: 'Browser', active: true }],
        collapsed,
        onSelect: () => {},
        onRemove: () => setCollapsed(true),
        onReorder: () => {},
        onExpand: () => setCollapsed(false),
        onCollapse: () => setCollapsed(true),
        resize: {
          panelRef: resize.mothershipRef,
          onPointerDown: resize.handleResizePointerDown,
          onKeyDown: resize.handleResizeKeyDown,
          onFocus: resize.handleResizeFocus,
        },
        onInteraction: () => {},
        desktopScopeId: scopeId,
        picker: {
          items: [],
          onOpen: () => {},
          onSearchChange: () => {},
          onSelect: () => {},
        },
      }}
    >
      <div>
        Chat
        <ChatPanelTrigger />
        <button type='button' onClick={() => void startBrowser()}>
          Start browser
        </button>
      </div>
    </ResourcePanels>
  )
}

function ChatPanelFixture() {
  const [chat, setChat] = useState({ key: 'workspace-chat-a', scopeId: 'workspace-chat-a' })
  const [userId, setUserId] = useState('user-a')
  const [settings, setSettings] = useState(false)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => initBrowserAgentTransport(), [])
  return (
    <QueryClientProvider client={queryClient}>
    <FeatureFlagsProvider flags={FEATURE_FLAGS}>
    <AppRouterContext.Provider value={router}>
      <SurfaceScopeProvider routePrefix='/o/fixture-organization'>
        <PlatformSurface theme='dark' canvas>
          <nav>
            {[
              'workspace-chat-a',
              'workspace-chat-b',
              'organization-chat-a',
              'pending:chat',
              'pending:native',
              'assigned-chat',
            ].map((id) => (
              <button key={id} type='button' onClick={() => setChat({ key: id, scopeId: id })}>
                {id}
              </button>
            ))}
            <button
              type='button'
              disabled={chat.scopeId === 'assigned-chat'}
              onClick={async () => {
                useChatPanelStore.getState().migrate(chat.scopeId, 'assigned-chat')
                await migrateBrowserScope(chat.scopeId, 'assigned-chat')
                // A chat that adopts its permanent id keeps its mounted surface, as the product's does.
                setChat({ key: chat.key, scopeId: 'assigned-chat' })
              }}
            >
              Assign chat ID
            </button>
            <button type='button' onClick={() => setSettings(!settings)}>
              {settings ? 'Back' : 'Settings'}
            </button>
            <button type='button' onClick={() => setNarrow(!narrow)}>
              Resize container
            </button>
            <button
              type='button'
              onClick={() => setUserId(userId === 'user-a' ? 'user-b' : 'user-a')}
            >
              Switch account
            </button>
          </nav>
          <main data-narrow={narrow || undefined}>
            {!settings && (
              <ChatFixture key={userId + ':' + chat.key} scopeId={chat.scopeId} userId={userId} />
            )}
          </main>
        </PlatformSurface>
      </SurfaceScopeProvider>
    </AppRouterContext.Provider>
    </FeatureFlagsProvider>
    </QueryClientProvider>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing fixture root')
createRoot(root).render(
  <StrictMode>
    <ChatPanelFixture />
  </StrictMode>
)
`

/**
 * Drives the product chat panel (`app/(product)/_components/chat/panel/resource-panels.tsx`) over
 * the real resize hook in Electron: per-chat widths, persistence, clamps, drag interruptions, and the
 * desktop browser view it hosts, whose bounds the product browser tab reports to the shell.
 */
test('chat panel sizes survive navigation, chat switches, collapse, and layout constraints', async () => {
  const reportPath = process.env.CHAT_PANEL_REPORT_PATH ?? test.info().outputPath('chat-panel.json')
  const checks: {
    name: string
    status: 'passed' | 'failed'
    durationMs: number
    error?: string
  }[] = []
  const check = async (name: string, run: () => Promise<void>) => {
    const started = Date.now()
    try {
      await test.step(name, run)
      checks.push({ name, status: 'passed', durationMs: Date.now() - started })
    } catch (error) {
      checks.push({
        name,
        status: 'failed',
        durationMs: Date.now() - started,
        error: getErrorMessage(error),
      })
      throw error
    }
  }
  const userData = mkdtempSync(join(tmpdir(), 'sim-chat-panel-e2e-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  const errors: string[] = []
  let desktopExit: { code: number | null; signal: string | null } | null = null
  let rendererCrashed = false
  let passed = false
  let javascript = ''
  let stylesheet = ''
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    if (path === '/page') {
      response.setHeader('Content-Type', 'text/html')
      response.end('<!doctype html><html><body>Native browser resize fixture</body></html>')
    } else if (path === '/fixture.js' || path === '/fixture.css') {
      response.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/css')
      response.end(path.endsWith('.js') ? javascript : stylesheet)
    } else if (path.startsWith('/api/')) {
      response.setHeader('Content-Type', 'application/json')
      response.end(
        path === '/api/auth/get-session'
          ? JSON.stringify({ user: { id: 'fixture-user' }, session: { id: 'fixture-session' } })
          : '{}'
      )
    } else {
      response.setHeader('Content-Type', 'text/html')
      response.setHeader(
        'Set-Cookie',
        'better-auth.session_token=fixture; HttpOnly; SameSite=Lax; Path=/'
      )
      response.end(
        '<!doctype html><html class="dark"><head><link rel="stylesheet" href="/fixture.css"><style>nav{display:flex;gap:16px;height:40px}main{height:600px}main[data-narrow]{width:1000px}</style></head><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>'
      )
    }
  })

  try {
    await check('load the product chat panel in Electron', async () => {
      const config = await loadPostcssConfig({}, SIM_DIR)
      const css = await postcss(config.plugins).process(
        '@import "./bootstrap.css";\n@import "@sim/emcn-platform/styles/platform.css";',
        { from: join(SIM_DIR, 'app/(product)/_styles/bootstrap.css') }
      )
      const bundle = await build({
        stdin: { contents: FIXTURE_SOURCE, resolveDir: SIM_DIR, loader: 'tsx' },
        bundle: true,
        jsx: 'automatic',
        write: false,
        outfile: test.info().outputPath('fixture.js'),
        external: ['node:async_hooks', 'postgres'],
        banner: { js: 'var process={env:{NODE_ENV:"development"},browser:true};' },
        format: 'iife',
        platform: 'browser',
        tsconfig: join(SIM_DIR, 'tsconfig.json'),
        define: { 'process.env.NODE_ENV': '"development"' },
        // One bundle inlines the file viewer's lazy Monaco editor, whose stylesheet loads its icon font.
        loader: { '.ttf': 'dataurl' },
      })
      javascript = bundle.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? ''
      stylesheet = `${css.css}\n${bundle.outputFiles.find((file) => file.path.endsWith('.css'))?.text ?? ''}`
      await new Promise<void>((resolve) => server.listen(0, resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing fixture address')
      app = await electron.launch({
        args: [process.env.SIM_DESKTOP_E2E_MAIN ?? '.'],
        cwd: DESKTOP_DIR,
        env: {
          ...process.env,
          SIM_DESKTOP_ORIGIN: `http://127.0.0.1:${address.port}`,
          SIM_DESKTOP_USER_DATA: userData,
        },
      })
    })
    if (!app) throw new Error('Electron did not launch')
    app.process().once('exit', (code, signal) => {
      desktopExit = { code, signal }
    })
    const shell = app
    const page = await shell.firstWindow()
    const inputSession = await page.context().newCDPSession(page)
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('crash', () => {
      rendererCrashed = true
    })
    await shell.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      // Keep the physical window inside the small displays used by macOS CI.
      window.setMinimumSize(0, 0)
      window.setContentSize(720, 400)
      window.webContents.setBackgroundThrottling(false)
      app.focus({ steal: true })
      window.focus()
    })
    await page.reload()
    await shell.evaluate(({ app, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      window.webContents.setZoomFactor(0.5)
      app.focus({ steal: true })
      window.focus()
    })
    expect(errors).toEqual([])
    await expect
      .poll(() =>
        shell.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())
      )
      .toBe(true)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1440)
    const panel = page.locator('[data-mothership-panel]')
    const divider = page.getByRole('separator', { name: 'Resize resource view' })
    const width = () => panel.evaluate((element) => element.getBoundingClientRect().width)
    const expectWidth = async (expected: number) => {
      await expect.poll(width).toBeCloseTo(expected, 0)
    }
    const beginDrag = async () => {
      await shell.evaluate(({ app, BrowserWindow }) => {
        app.focus({ steal: true })
        BrowserWindow.getAllWindows()[0].focus()
      })
      await expect
        .poll(() =>
          shell.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())
        )
        .toBe(true)
      await divider.hover({ position: { x: 4, y: 100 } })
      const rect = await panel.boundingBox()
      if (!rect) throw new Error('Missing panel bounds')
      await page.mouse.down()
      await expect
        .poll(() => divider.evaluate((element) => element.hasPointerCapture(1)))
        .toBe(true)
      return rect
    }
    const dragTo = async (target: number) => {
      const rect = await beginDrag()
      await page.mouse.move(rect.x + rect.width - target, rect.y + 100, { steps: 12 })
      await page.mouse.up()
      await expectWidth(target)
    }

    await check('a chosen width survives a settings round trip and reload', async () => {
      await expectWidth(720)
      await dragTo(620)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await expect(panel).toHaveCount(0)
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await expectWidth(620)
      await page.reload()
      await expectWidth(620)
    })

    await check('workspace and organization chats restore independent widths', async () => {
      await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
      await expectWidth(720)
      await dragTo(830)
      await page.getByRole('button', { name: 'organization-chat-a', exact: true }).click()
      await expectWidth(720)
      await dragTo(560)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await expectWidth(560)
      await page.getByRole('button', { name: 'workspace-chat-a', exact: true }).click()
      await expectWidth(620)
      await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
      await expectWidth(830)
    })

    await check(
      'collapse preserves the expanded preference, including keyboard changes',
      async () => {
        await page.getByRole('button', { name: 'Close chat panel' }).click()
        await expectWidth(0)
        await page.getByRole('button', { name: 'Open chat panel' }).click()
        await expectWidth(830)
        await divider.focus()
        await page.keyboard.press('ArrowRight')
        await expectWidth(798)
        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        await page.getByRole('button', { name: 'Back', exact: true }).click()
        await expectWidth(798)
      }
    )

    await check('container and window clamps do not overwrite the preferred width', async () => {
      await page.getByRole('button', { name: 'Resize container' }).click()
      await expectWidth(520)
      await page.getByRole('button', { name: 'Resize container' }).click()
      await expectWidth(798)
      await shell.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(525, 400)
      )
      await expectWidth(570)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await expectWidth(570)
      await shell.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(720, 400)
      )
      await expectWidth(798)
    })

    await check('resizing writes storage only when the gesture ends', async () => {
      const before = await page.evaluate(() => JSON.stringify(localStorage))
      const rect = await beginDrag()
      await page.mouse.move(rect.x + 100, rect.y + 100, { steps: 12 })
      await expectWidth(698)
      expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before)
      await page.mouse.up()
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toBe(before)
    })

    for (const interruption of [
      'pointercancel',
      'capture loss',
      'blur',
      'detach',
      'chat switch',
    ] as const) {
      const keepsDraggedWidth = interruption === 'capture loss' || interruption === 'blur'
      await check(
        `${interruption} keeps the ${keepsDraggedWidth ? 'dragged' : 'previous saved'} width`,
        async () => {
          const before = await page.evaluate(() => JSON.stringify(localStorage))
          const rect = await beginDrag()
          await page.mouse.move(rect.x + 100, rect.y + 100, { steps: 12 })
          await expectWidth(598)
          if (interruption === 'pointercancel') {
            await divider.dispatchEvent('pointercancel', { pointerId: 1 })
          } else if (interruption === 'capture loss') {
            await divider.evaluate((element) => element.releasePointerCapture(1))
            await page.mouse.move(rect.x + 100, rect.y + 100)
          } else if (interruption === 'blur') {
            // Reloads restore Playwright's focus emulation; native blur must reach the document.
            await inputSession.send('Emulation.setFocusEmulationEnabled', { enabled: false })
            await shell.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur())
            await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(false)
          } else if (interruption === 'chat switch') {
            await page
              .getByRole('button', { name: 'organization-chat-a', exact: true })
              .evaluate((element: HTMLButtonElement) => element.click())
            await expectWidth(560)
          } else {
            await page
              .getByRole('button', { name: 'Settings', exact: true })
              .evaluate((element: HTMLButtonElement) => element.click())
            await expect(panel).toHaveCount(0)
          }
          if (keepsDraggedWidth) {
            await expectWidth(598)
            expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toBe(before)
            if (interruption === 'blur') {
              await shell.evaluate(({ app, BrowserWindow }) => {
                app.focus({ steal: true })
                BrowserWindow.getAllWindows()[0].focus()
              })
            }
            await page.mouse.move(rect.x + 150, rect.y + 100)
            await expectWidth(598)
          }
          await page.mouse.up()
          if (interruption === 'chat switch') {
            await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
          }
          if (interruption === 'detach') {
            await page.getByRole('button', { name: 'Back', exact: true }).click()
          }
          await expectWidth(keepsDraggedWidth ? 598 : 698)
          if (keepsDraggedWidth) {
            await page.reload()
            await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
            await expectWidth(598)
            await dragTo(698)
          } else {
            expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before)
          }
        }
      )
    }

    for (const button of ['middle', 'right'] as const) {
      await check(`${button}-button drags leave the panel width unchanged`, async () => {
        const before = await page.evaluate(() => JSON.stringify(localStorage))
        await divider.hover({ position: { x: 4, y: 100 } })
        const rect = await panel.boundingBox()
        if (!rect) throw new Error('Missing panel bounds')
        await page.mouse.down({ button })
        await page.mouse.move(rect.x + 100, rect.y + 100, { steps: 12 })
        await page.mouse.up({ button })
        await expectWidth(698)
        expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before)
      })
    }

    await check('a touch drag resizes the panel without becoming a scroll gesture', async () => {
      const rect = await panel.boundingBox()
      if (!rect) throw new Error('Missing panel bounds')
      await inputSession.send('Emulation.setTouchEmulationEnabled', { enabled: true })
      await inputSession.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: rect.x, y: rect.y + 100 }],
      })
      for (let offset = 10; offset <= 100; offset += 10) {
        await inputSession.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: rect.x + offset, y: rect.y + 100 }],
        })
      }
      await inputSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await inputSession.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await expectWidth(598)
      await page.reload()
      await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
      await expectWidth(598)
      await dragTo(698)
    })

    await check('a viewport change during a drag clamps the committed display width', async () => {
      await expectWidth(698)
      const rect = await beginDrag()
      await page.mouse.move(rect.x + 20, rect.y + 100, { steps: 12 })
      await expectWidth(678)
      await shell.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(500, 400)
      )
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1000)
      await page.mouse.up()
      await expectWidth(520)
      await shell.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(720, 400)
      )
      await expectWidth(678)
      await dragTo(698)
    })

    await check('another account cannot inherit the current chat width', async () => {
      await page.getByRole('button', { name: 'Switch account' }).click()
      await expectWidth(720)
      await dragTo(580)
      await page.getByRole('button', { name: 'Switch account' }).click()
      await expectWidth(698)
    })
    await check('assigning a permanent chat ID lets an active drag finish', async () => {
      await page.getByRole('button', { name: 'pending:chat', exact: true }).click()
      await dragTo(620)
      const rect = await beginDrag()
      await page.mouse.move(rect.x + 100, rect.y + 100, { steps: 12 })
      await expectWidth(520)
      await page
        .getByRole('button', { name: 'Assign chat ID', exact: true })
        .evaluate((element: HTMLButtonElement) => element.click())
      await expect(page.getByRole('button', { name: 'Assign chat ID', exact: true })).toBeDisabled()
      expect(await divider.evaluate((element) => element.hasPointerCapture(1))).toBe(true)
      await page.mouse.up()
      await expectWidth(520)
      await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
      await expectWidth(698)
      await page.getByRole('button', { name: 'assigned-chat', exact: true }).click()
      await expectWidth(520)
      await page.getByRole('button', { name: 'workspace-chat-b', exact: true }).click()
      await expectWidth(698)
    })

    await check(
      'cancelling before the first animation frame restores native browser bounds',
      async () => {
        await page.getByRole('button', { name: 'pending:native', exact: true }).click()
        await dragTo(698)
        await shell.evaluate(({ app, BrowserWindow }) => {
          app.focus({ steal: true })
          BrowserWindow.getAllWindows()[0].focus()
        })
        await expect
          .poll(() =>
            shell.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())
          )
          .toBe(true)
        await page.getByRole('button', { name: 'Start browser', exact: true }).click()
        const nativeBounds = () =>
          shell.evaluate(({ BrowserWindow, WebContentsView }) => {
            const view = BrowserWindow.getAllWindows()[0].contentView.children.find(
              (child) =>
                child instanceof WebContentsView && child.webContents.getURL().endsWith('/page')
            )
            return view?.getVisible() ? view.getBounds() : null
          })
        await expect.poll(nativeBounds).not.toBeNull()
        const before = await nativeBounds()
        await beginDrag()
        await divider.evaluate((element) => {
          const rect = element.getBoundingClientRect()
          element.dispatchEvent(
            new PointerEvent('pointermove', { pointerId: 1, clientX: rect.x + 104, bubbles: true })
          )
          element.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }))
        })
        // The bridge round trip observes main-process geometry after the queued bounds messages.
        await page.evaluate(() =>
          (
            globalThis as typeof globalThis & { simDesktop: SimDesktopApi }
          ).simDesktop.browserAgent.capturePanelSnapshot('pending:native')
        )
        await page.mouse.up()
        await expectWidth(698)
        expect(await nativeBounds()).toEqual(before)

        await check('native predictions follow a chat ID assigned during a drag', async () => {
          if (!before) throw new Error('Missing native browser bounds')
          await beginDrag()
          await page
            .getByRole('button', { name: 'Assign chat ID', exact: true })
            .evaluate((element: HTMLButtonElement) => element.click())
          await expect(
            page.getByRole('button', { name: 'Assign chat ID', exact: true })
          ).toBeDisabled()
          expect(await divider.evaluate((element) => element.hasPointerCapture(1))).toBe(true)
          await divider.evaluate((element) => {
            const rect = element.getBoundingClientRect()
            element.dispatchEvent(
              new PointerEvent('pointermove', {
                pointerId: 1,
                clientX: rect.x + 104,
                bubbles: true,
              })
            )
          })
          await page.evaluate(() =>
            (
              globalThis as typeof globalThis & { simDesktop: SimDesktopApi }
            ).simDesktop.browserAgent.capturePanelSnapshot('assigned-chat')
          )
          expect(await nativeBounds()).toEqual({
            ...before,
            x: before.x + 50,
            width: before.width - 50,
          })
          await page.mouse.up()
          await expectWidth(598)
        })
      }
    )
    expect(errors).toEqual([])
    passed = true
  } finally {
    mkdirSync(dirname(reportPath), { recursive: true })
    writeFileSync(
      reportPath,
      JSON.stringify({ passed, checks, errors, desktopExit, rendererCrashed }, null, 2)
    )
    await app?.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(userData, { recursive: true, force: true })
  }
})
