import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import {
  closingPage,
  DESKTOP_DIR,
  type DesktopApp,
  expect,
  type FixtureServer,
  ignorePageClosed,
  serve,
  shellDialog,
  test,
} from './harness'

/**
 * What the app does with an existing profile as it starts: a settings file it cannot use is
 * reported and left alone unless the user resets it, and download staging files an earlier run
 * abandoned are cleared while newer ones stay.
 */

/** A hand-edit's trailing comma: read fine, but not JSON. */
const CORRUPT_SETTINGS = '{\n  "origin": "https://example.com",\n}\n'
const UNUSABLE = 'Sim could not use its settings'
const UNREADABLE = 'Sim could not read its settings'
const DAY_MS = 24 * 60 * 60 * 1000

const settingsPath = (userData: string) => join(userData, 'settings.json')
const backups = (userData: string) =>
  readdirSync(userData).filter((name) => name.startsWith('settings.json.bak-'))

const answerWithDefault = (prompt: Page) =>
  closingPage(prompt, (page) => page.keyboard.press('Enter'))

test.describe('settings file problems at launch', () => {
  let fixture: FixtureServer

  test.beforeAll(async () => {
    fixture = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<!doctype html><title>Sim fixture</title><h1>Startup fixture</h1>')
    })
  })

  test.afterAll(async () => {
    await fixture.close()
  })

  async function expectUsable(desktop: DesktopApp): Promise<void> {
    const window = await desktop.app.firstWindow()
    await expect(window.getByRole('heading')).toHaveText('Startup fixture')
  }

  test('Not Now, the default, leaves a corrupt settings file byte for byte', async ({
    desktop,
  }) => {
    const launched = await desktop.launch({ origin: fixture.origin, settings: CORRUPT_SETTINGS })
    const prompt = await shellDialog(launched.app, UNUSABLE)
    await expect(prompt.getByRole('button', { name: 'Reset Settings', exact: true })).toBeVisible()
    await expect(prompt.getByRole('button', { name: 'Not Now', exact: true })).toBeFocused()
    await answerWithDefault(prompt)

    await expectUsable(launched)
    expect(readFileSync(settingsPath(launched.userData), 'utf8')).toBe(CORRUPT_SETTINGS)
    // Quitting flushes settings; a file Sim could not use must survive that too.
    await desktop.close(launched)
    expect(readFileSync(settingsPath(launched.userData), 'utf8')).toBe(CORRUPT_SETTINGS)
    expect(backups(launched.userData)).toEqual([])
  })

  test('Reset Settings keeps a copy of the corrupt file, rewrites it, and restarts', async ({
    desktop,
  }) => {
    const launched = await desktop.launch({ origin: fixture.origin, settings: CORRUPT_SETTINGS })
    const { app, child, userData } = launched
    const prompt = await shellDialog(app, UNUSABLE)
    // A real relaunch would start a second app outside the test's control; record it instead.
    const marker = join(desktop.tempDir('sim-relaunch-'), 'relaunched')
    await app.evaluate(({ app }, marker) => {
      app.relaunch = () => {
        process.getBuiltinModule('node:fs').writeFileSync(marker, 'relaunch')
      }
    }, marker)
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))

    await prompt
      .getByRole('button', { name: 'Reset Settings', exact: true })
      .click()
      .catch(ignorePageClosed)
    await exited

    expect(existsSync(marker)).toBe(true)
    const [backup, ...others] = backups(userData)
    expect(others).toEqual([])
    expect(readFileSync(join(userData, backup), 'utf8')).toBe(CORRUPT_SETTINGS)
    const rewritten: unknown = JSON.parse(readFileSync(settingsPath(userData), 'utf8'))
    expect(rewritten).toMatchObject({ origin: expect.stringMatching(/^https:\/\//) })
  })

  test('an unreadable settings file is reported, never reset, and left untouched', async ({
    desktop,
  }) => {
    const userData = desktop.tempDir('sim-desktop-e2e-profile-')
    const contents = JSON.stringify({ origin: 'https://example.com' })
    writeFileSync(settingsPath(userData), contents)
    chmodSync(settingsPath(userData), 0o000)
    const launched = await desktop.launch({ origin: fixture.origin, userData })

    const prompt = await shellDialog(launched.app, UNREADABLE)
    await expect(prompt.getByRole('button', { name: 'OK', exact: true })).toBeFocused()
    await expect(prompt.getByRole('button', { name: 'Reset Settings', exact: true })).toHaveCount(0)
    await answerWithDefault(prompt)
    await expectUsable(launched)

    await desktop.close(launched)
    expect(statSync(settingsPath(userData)).mode & 0o777).toBe(0)
    chmodSync(settingsPath(userData), 0o600)
    expect(readFileSync(settingsPath(userData), 'utf8')).toBe(contents)
    expect(backups(userData)).toEqual([])
  })
})

test('download staging files abandoned over a day ago are removed at launch', async ({
  desktop,
}) => {
  const downloads = desktop.tempDir('sim-download-dir-')
  const stale = `.sim-download-${'a'.repeat(21)}`
  const stalePartial = `.sim-download-${'b'.repeat(21)}.crdownload`
  const recent = `.sim-download-${'c'.repeat(21)}`
  const usersOwn = 'report.pdf'
  const now = Date.now()
  for (const [name, age] of [
    [stale, 2 * DAY_MS],
    [stalePartial, 2 * DAY_MS],
    [recent, DAY_MS / 24],
    [usersOwn, 2 * DAY_MS],
  ] as const) {
    const path = join(downloads, name)
    writeFileSync(path, name)
    const modified = new Date(now - age)
    utimesSync(path, modified, modified)
  }

  const launched = await desktop.launch({
    origin: 'http://127.0.0.1:1',
    settings: { browserDownloadDirectory: downloads },
  })
  await launched.app.firstWindow()

  await expect.poll(() => readdirSync(downloads).sort()).toEqual([recent, usersOwn].sort())
})

test.describe('a second launch', () => {
  let fixture: FixtureServer

  test.beforeAll(async () => {
    fixture = await serve((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<!doctype html><title>Sim fixture</title><h1>Second launch fixture</h1>')
    })
  })

  test.afterAll(async () => {
    await fixture.close()
  })

  /** The app's windows a user can see, read from the running app. */
  const visibleWindows = (desktop: DesktopApp) =>
    desktop.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter((win) => win.isVisible() && !win.isMinimized())
        .map((win) => win.id)
    )

  // Windows forwards every Start menu or taskbar launch to the running app, so it must bring the
  // window back rather than stack a new one; macOS only forwards an explicit `open -n`.
  test('brings back the running window, or opens another on macOS', async ({ desktop }) => {
    const first = await desktop.launch({ origin: fixture.origin })
    const window = await first.app.firstWindow()
    await expect(window.getByRole('heading')).toHaveText('Second launch fixture')
    const [mainWindow] = await visibleWindows(first)
    await first.app.evaluate(
      ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.minimize(),
      mainWindow
    )
    await expect.poll(() => visibleWindows(first)).toEqual([])

    const electronBinary: string = createRequire(import.meta.url)('electron')
    const second = spawn(electronBinary, ['.'], {
      cwd: DESKTOP_DIR,
      env: {
        ...process.env,
        SIM_DESKTOP_ORIGIN: fixture.origin,
        SIM_DESKTOP_USER_DATA: first.userData,
      },
      stdio: 'ignore',
    })
    const [exitCode] = await once(second, 'exit')
    expect(exitCode).toBe(0)

    if (process.platform === 'darwin') {
      await expect.poll(async () => (await visibleWindows(first)).length).toBe(1)
      expect(await visibleWindows(first)).not.toContain(mainWindow)
    } else {
      await expect.poll(() => visibleWindows(first)).toEqual([mainWindow])
    }
  })
})
