import { execFileSync } from 'node:child_process'
import type { ElectronApplication, Page } from '@playwright/test'
import { randomInt } from '@sim/utils/random'
import { processRunning } from './executor-sim'
import {
  closingPage,
  type DesktopBridge,
  expect,
  type FixtureServer,
  ignorePageClosed,
  serve,
  test,
} from './harness'

/**
 * Quitting while a terminal command runs, in the real shell with a real zsh: the app asks first,
 * Cancel keeps the app, its window and the command, and Quit Anyway quits and stops the command.
 */

const SCOPE = 'quit-guard-e2e'
/** Unique to this run, so a leftover from another run on the machine is never mistaken for it. */
const COMMAND = `sleep 4242.${String(randomInt(0, 1_000_000)).padStart(6, '0')}`

/** The user opens a terminal tab in a chat and starts `command` in it. */
async function userRuns(window: Page, command: string): Promise<void> {
  const terminalId = await window.evaluate(async (scope) => {
    const terminal = (globalThis as DesktopBridge).simDesktop.terminal
    await terminal.activateScope(scope)
    terminal.setVisible?.(true, scope)
    terminal.setFocused(true, scope)
    return (await terminal.openTerminal(undefined, scope)).activeTerminalId
  }, SCOPE)
  if (!terminalId) throw new Error('No terminal tab opened')
  // Typing is gated on a real keypress in the window, as it is for the panel's own input.
  await window.keyboard.press('Shift')
  await window.evaluate(
    ([id, text, scope]) => (globalThis as DesktopBridge).simDesktop.terminal.write(id, text, scope),
    [terminalId, `${command}\r`, SCOPE] as const
  )
}

/** Starts a quit the way Cmd+Q does and returns the quit prompt it opens. */
async function quitAndAwaitPrompt(app: ElectronApplication): Promise<Page> {
  const opened = app.waitForEvent('window')
  await app.evaluate(({ app }) => app.quit())
  const prompt = await opened
  await expect(prompt.getByRole('dialog', { name: 'Quit Sim?', exact: true })).toBeVisible()
  return prompt
}

function visibleAppWindows(app: ElectronApplication, origin: string): Promise<number> {
  return app.evaluate(
    ({ BrowserWindow }, origin) =>
      BrowserWindow.getAllWindows().filter(
        (win) =>
          !win.isDestroyed() && win.isVisible() && win.webContents.getURL().startsWith(origin)
      ).length,
    origin
  )
}

test.describe('quitting over a running terminal command', () => {
  let fixture: FixtureServer

  test.beforeAll(async () => {
    fixture = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<!doctype html><title>Sim fixture</title><h1>Quit fixture</h1>')
    })
  })

  test.afterAll(async () => {
    try {
      execFileSync('pkill', ['-9', '-f', COMMAND])
    } catch {}
    await fixture.close()
  })

  test('asks first: Cancel keeps everything, Quit Anyway quits and stops the command', async ({
    desktop,
  }) => {
    const launched = await desktop.launch({
      origin: fixture.origin,
      leaveDialogsToDesktop: true,
      env: { SHELL: '/bin/zsh', ZDOTDIR: desktop.tempDir('sim-quit-zdotdir-') },
    })
    const { app, child } = launched
    const window = await app.firstWindow()
    await expect(window.getByRole('heading')).toHaveText('Quit fixture')
    await userRuns(window, COMMAND)
    await expect.poll(() => processRunning(COMMAND), { timeout: 30_000 }).toBe(true)

    await test.step('the prompt names the running command and defaults to Cancel', async () => {
      const prompt = await quitAndAwaitPrompt(app)
      await expect(prompt.locator('#dialog-message')).toContainText(/still running in a terminal\./)
      const cancel = prompt.getByRole('button', { name: 'Cancel', exact: true })
      await expect(cancel).toBeFocused()
      await closingPage(prompt, (page) => page.keyboard.press('Enter'))
    })

    await test.step('Cancel leaves the app, its window and the command running', async () => {
      expect(child.exitCode).toBeNull()
      expect(await visibleAppWindows(app, fixture.origin)).toBe(1)
      await expect(window.getByRole('heading')).toHaveText('Quit fixture')
      expect(processRunning(COMMAND)).toBe(true)
    })

    await test.step('a second quit asks again, and Quit Anyway quits and stops the command', async () => {
      const prompt = await quitAndAwaitPrompt(app)
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      await prompt
        .getByRole('button', { name: 'Quit Anyway', exact: true })
        .click()
        .catch(ignorePageClosed)
      await exited
      await expect.poll(() => processRunning(COMMAND), { timeout: 15_000 }).toBe(false)
    })
  })
})
