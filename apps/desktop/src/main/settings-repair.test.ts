import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('@/main/dialogs', () => ({ showShellDialog: vi.fn() }))

import { createConfigStore, DEFAULT_ORIGIN } from '@/main/config'
import { showShellDialog } from '@/main/dialogs'
import { offerSettingsRepair } from '@/main/settings-repair'
import { app } from '@/test/electron-mock'

const dialog = vi.mocked(showShellDialog)

function storeWith(contents: string) {
  const filePath = join(mkdtempSync(join(tmpdir(), 'sim-settings-repair-')), 'settings.json')
  writeFileSync(filePath, contents)
  return { filePath, config: createConfigStore(filePath, {}) }
}

/** The options of the nth dialog, whichever overload showed it. */
function optionsOf(call: number): MessageBoxOptions {
  const args = dialog.mock.calls[call] as unknown[]
  return args[args.length - 1] as MessageBoxOptions
}

function window(visible: boolean): BrowserWindow {
  return { isVisible: () => visible, isMinimized: () => false } as unknown as BrowserWindow
}

describe('offerSettingsRepair', () => {
  beforeEach(() => {
    dialog.mockReset()
  })

  // chmod cannot revoke read access on Windows.
  it.skipIf(process.platform === 'win32')(
    'only reports a file it could not read, and never resets it',
    async () => {
      const { filePath, config } = storeWith('{ "origin": "https://sim.example.com" }')
      chmodSync(filePath, 0o000)
      const reread = createConfigStore(filePath, {})
      dialog.mockResolvedValue({ response: 0, checkboxChecked: false })
      const setOrigin = vi.fn()

      await offerSettingsRepair({
        config: reread,
        getWindow: () => null,
        setOrigin,
        defaultOrigin: DEFAULT_ORIGIN,
      })

      expect(optionsOf(0).buttons).not.toContain('Reset Settings')
      expect(setOrigin).not.toHaveBeenCalled()
      expect(reread.setOrigin(DEFAULT_ORIGIN).ok).toBe(false)
      chmodSync(filePath, 0o600)
      expect(readFileSync(filePath, 'utf8')).toBe('{ "origin": "https://sim.example.com" }')
      expect(config.getLoadProblem()).toBeNull()
    }
  )

  it('defaults to keeping the file and warns that a reset leaves a self-hosted server', async () => {
    const { config } = storeWith('{ "origin": "https://sim.example.com", }')
    dialog.mockResolvedValue({ response: 0, checkboxChecked: false })
    const setOrigin = vi.fn()

    await offerSettingsRepair({
      config,
      getWindow: () => null,
      setOrigin,
      defaultOrigin: DEFAULT_ORIGIN,
    })

    const options = optionsOf(0)
    expect(options.buttons?.[options.defaultId ?? -1]).toBe('Not Now')
    expect(options.detail).toContain('a self-hosted server must be entered again')
    expect(setOrigin).not.toHaveBeenCalled()
  })

  it('shows the prompt on its own while the main window is hidden', async () => {
    const { config } = storeWith('[]')
    dialog.mockResolvedValue({ response: 0, checkboxChecked: false })
    const deps = { config, setOrigin: vi.fn(), defaultOrigin: DEFAULT_ORIGIN }

    await offerSettingsRepair({ ...deps, getWindow: () => window(false) })
    await offerSettingsRepair({ ...deps, getWindow: () => window(true) })

    expect(dialog.mock.calls[0]).toHaveLength(1)
    expect(dialog.mock.calls[1]).toHaveLength(2)
  })

  it('lets a quit answer the open prompt instead of waiting on it', async () => {
    const { config } = storeWith('[]')
    dialog.mockImplementation((...args: unknown[]) => {
      const options = args[args.length - 1] as MessageBoxOptions
      return new Promise((resolve) =>
        options.signal?.addEventListener('abort', () =>
          resolve({ response: options.cancelId ?? 0, checkboxChecked: false })
        )
      )
    })
    const setOrigin = vi.fn()
    const offered = offerSettingsRepair({
      config,
      getWindow: () => null,
      setOrigin,
      defaultOrigin: DEFAULT_ORIGIN,
    })

    const [event, onQuit] = vi.mocked(app.once).mock.calls.at(-1) as [string, () => void]
    expect(event).toBe('before-quit')
    onQuit()
    await offered
    expect(setOrigin).not.toHaveBeenCalled()
  })
})
