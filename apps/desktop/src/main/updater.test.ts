import type { DesktopUpdateState } from '@sim/desktop-bridge'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('@/main/managed-preferences', () => ({ readManagedBoolean: vi.fn(() => null) }))

let updaterChannel = ''
const autoUpdaterMock = {
  get channel() {
    return updaterChannel
  },
  set channel(value: string) {
    updaterChannel = value
    this.allowDowngrade = true
  },
  allowDowngrade: false,
  autoDownload: true,
  autoInstallOnAppQuit: false,
  autoRunAppAfterInstall: true,
  disableWebInstaller: false,
  logger: null as unknown,
  on: vi.fn(),
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn<() => Promise<null>>(),
  downloadUpdate: vi.fn(() => Promise.resolve([])),
  quitAndInstall: vi.fn(),
}

/** Stands in for electron-updater's token: the updater only creates and cancels it. */
class CancellationTokenMock {
  cancelled = false
  cancel() {
    this.cancelled = true
  }
}

function downloadToken(call: number): CancellationTokenMock {
  return (autoUpdaterMock.downloadUpdate.mock.calls[call] as unknown[])[0] as CancellationTokenMock
}

import { app, autoUpdater as squirrelUpdater, dialog, shell, systemPreferences } from 'electron'
import { channelForOrigin, DEFAULT_ORIGIN } from '@/main/config'
import { readManagedBoolean } from '@/main/managed-preferences'
import {
  checkForUpdatesInteractive,
  feedUrlForOrigin,
  initUpdater,
  isDowngrade,
  isNewerVersion,
  readUpdateManifest,
  resolveUpdateChannel,
  type UpdaterHandle,
} from '@/main/updater'
import { CHANNEL_IDENTITIES } from '@/shared/channel-identity'

describe('resolveUpdateChannel', () => {
  it('maps stable versions to latest', () => {
    expect(resolveUpdateChannel('1.2.3')).toBe('latest')
    expect(resolveUpdateChannel('0.5.24')).toBe('latest')
  })

  it('maps prerelease versions to their channel', () => {
    expect(resolveUpdateChannel('1.2.3-dev.2')).toBe('dev')
    expect(resolveUpdateChannel('1.2.3-staging.1')).toBe('staging')
  })
})

describe('isDowngrade', () => {
  it('treats a prerelease of the current stable core as a downgrade', () => {
    expect(isDowngrade('1.2.3', '1.2.3-beta.1')).toBe(true)
    expect(isDowngrade('1.2.3-beta.1', '1.2.3')).toBe(false)
  })

  it('compares prerelease identifiers within the same core version', () => {
    expect(isDowngrade('1.4.0-beta.5', '1.4.0-beta.2')).toBe(true)
    expect(isDowngrade('1.4.0-beta.2', '1.4.0-beta.10')).toBe(false)
    expect(isDowngrade('1.4.0-beta.2', '1.4.0-beta.2')).toBe(false)
    expect(isDowngrade('1.4.0-rc.1', '1.4.0-beta.9')).toBe(true)
  })
})

describe('isNewerVersion', () => {
  it('never offers an unparseable feed version', () => {
    expect(isNewerVersion('latest', '1.2.3')).toBe(false)
    expect(isNewerVersion('', '1.2.3')).toBe(false)
  })
})

describe('feedUrlForOrigin', () => {
  it('rejects non-http origins and garbage', () => {
    expect(feedUrlForOrigin('file:///tmp/app')).toBeNull()
    expect(feedUrlForOrigin('not a url')).toBeNull()
  })
})

describe('initUpdater state machine', () => {
  const events = { record: vi.fn(), filePath: '/tmp/desktop-events.log' }

  function emit(event: string, ...args: unknown[]) {
    for (const [name, listener] of autoUpdaterMock.on.mock.calls) {
      if (name === event) {
        ;(listener as (...values: unknown[]) => void)(...args)
      }
    }
  }

  /** Replays a native Squirrel.Mac event, e.g. `update-downloaded` once a bundle is staged. */
  function emitSquirrel(event: string, ...args: unknown[]) {
    if (event === 'error') emit(event, ...args)
    for (const [name, listener] of vi.mocked(squirrelUpdater.on).mock.calls) {
      if (name === event) {
        ;(listener as (...values: unknown[]) => void)(...args)
      }
    }
  }

  /** Drives a fresh updater to a Squirrel-staged `ready` update for `version`. */
  async function stageUpdate(handle: UpdaterHandle, version: string) {
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version })
    emit('update-downloaded', { version })
    emitSquirrel('update-downloaded')
  }

  async function createUpdater(options?: {
    autoDownload?: boolean
    feedAvailable?: boolean | 'no-release'
    probeOriginFeed?: (feedUrl: string) => Promise<boolean | 'no-release'>
    beforeInstall?: () => Promise<void>
    setRelaunchPending?: (pending: boolean) => void
    /** Work the restart would interrupt, as the in-flight check names it. */
    withRunningWork?: string
    /** Overrides the in-flight check, e.g. to make it fail. */
    describeInFlightWork?: () => Promise<string[]>
    platform?: NodeJS.Platform
  }) {
    const states: DesktopUpdateState[] = []
    const handle = initUpdater({
      getWindow: () => null,
      events,
      appOrigin: () => 'https://www.dev.sim.ai',
      autoDownload: () => options?.autoDownload ?? true,
      onStateChange: (state) => states.push(state),
      loadElectronUpdater: () =>
        ({
          autoUpdater: autoUpdaterMock,
          CancellationToken: CancellationTokenMock,
        }) as unknown as typeof import('electron-updater'),
      probeOriginFeed: options?.probeOriginFeed ?? (async () => options?.feedAvailable ?? false),
      canSelfUpdate: async () => 'capable',
      platform: options?.platform ?? 'darwin',
      beforeInstall: options?.beforeInstall,
      setRelaunchPending: options?.setRelaunchPending,
      describeInFlightWork:
        options?.describeInFlightWork ??
        (async () => (options?.withRunningWork ? [options.withRunningWork] : [])),
    })
    // Engine selection (signature detection) resolves asynchronously.
    await vi.advanceTimersByTimeAsync(0)
    return { handle, states }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    autoUpdaterMock.on.mockClear()
    vi.mocked(squirrelUpdater.on).mockClear()
    autoUpdaterMock.setFeedURL.mockClear()
    autoUpdaterMock.checkForUpdates.mockClear()
    autoUpdaterMock.checkForUpdates.mockImplementation(() => new Promise(() => {}))
    autoUpdaterMock.downloadUpdate.mockClear()
    autoUpdaterMock.quitAndInstall.mockClear()
    autoUpdaterMock.autoRunAppAfterInstall = false
    autoUpdaterMock.autoInstallOnAppQuit = false
    autoUpdaterMock.disableWebInstaller = false
    updaterChannel = ''
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0, checkboxChecked: false })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('walks check -> validated download -> ready and installs on one click when nothing is running', async () => {
    const { handle, states } = await createUpdater()
    expect(handle.getState()).toEqual({ status: 'idle' })

    handle.install()
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('download-progress', { percent: 41.7 })
    emit('update-downloaded', { version: '2.0.0' })

    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.0.0', percent: 100 })
    handle.install()
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    emitSquirrel('update-downloaded')

    expect(states).toEqual([
      { status: 'checking' },
      { status: 'downloading', version: '2.0.0' },
      { status: 'downloading', version: '2.0.0', percent: 42 },
      { status: 'downloading', version: '2.0.0', percent: 100 },
      { status: 'ready', version: '2.0.0' },
    ])
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(autoUpdaterMock.autoDownload).toBe(false)
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(1)

    handle.install()
    await vi.advanceTimersByTimeAsync(0)
    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('asks once, naming the running work, and keeps the update ready on Not Now', async () => {
    const setRelaunchPending = vi.fn()
    const { handle } = await createUpdater({
      setRelaunchPending,
      withRunningWork: 'claude is still running in a terminal.',
    })
    await stageUpdate(handle, '2.0.0')
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 1, checkboxChecked: false })

    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('claude is still running in a terminal.'),
        buttons: ['Restart and Update', 'Not Now'],
        defaultId: 0,
        cancelId: 1,
      })
    )
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
    expect(setRelaunchPending).not.toHaveBeenCalled()
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.0.0' })
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)
  })

  it('asks before restarting when the check for running work fails', async () => {
    const { handle } = await createUpdater({
      describeInFlightWork: async () => {
        throw new Error('terminal probe failed')
      },
    })
    await stageUpdate(handle, '2.0.0')
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 1, checkboxChecked: false })

    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Sim couldn't check whether restarting would interrupt any work.",
      })
    )
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
  })

  it('installs a required update without offering to wait for running work', async () => {
    const { handle } = await createUpdater({
      withRunningWork: 'claude is still running in a terminal.',
    })
    await stageUpdate(handle, '2.0.0')

    handle.install({ mandatory: true })
    await vi.advanceTimersByTimeAsync(0)

    expect(dialog.showMessageBox).not.toHaveBeenCalled()
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('keeps one restart confirmation in flight across repeated install requests', async () => {
    let resolveConfirmation: (result: {
      response: number
      checkboxChecked: boolean
    }) => void = () => {
      throw new Error('Restart confirmation did not initialize')
    }
    vi.mocked(dialog.showMessageBox).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConfirmation = resolve
        })
    )
    const { handle } = await createUpdater({
      withRunningWork: 'An agent is still working on this computer.',
    })

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('update-downloaded')
    vi.mocked(dialog.showMessageBox).mockClear()
    handle.install()
    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    resolveConfirmation({ response: 0, checkboxChecked: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('applies the download preference without enabling unvalidated library downloads', async () => {
    const { handle } = await createUpdater()
    handle.setAutoDownload(false)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })

    expect(autoUpdaterMock.autoDownload).toBe(false)
    expect(handle.getState()).toEqual({ status: 'available', version: '2.0.0' })
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
  })

  it('awaits desktop teardown before Squirrel terminates the process', async () => {
    let finishTeardown: (() => void) | undefined
    const beforeInstall = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishTeardown = resolve
        })
    )
    const { handle } = await createUpdater({ autoDownload: false, beforeInstall })

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    handle.check()
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('update-downloaded')
    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    expect(beforeInstall).toHaveBeenCalledTimes(1)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    finishTeardown?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('does not install when native staging fails during teardown with a background check pending', async () => {
    let finishTeardown: (() => void) | undefined
    const setRelaunchPending = vi.fn()
    const { handle } = await createUpdater({
      beforeInstall: () =>
        new Promise<void>((resolve) => {
          finishTeardown = resolve
        }),
      setRelaunchPending,
    })

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('update-downloaded')
    await vi.advanceTimersByTimeAsync(10_000)
    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    emitSquirrel('error', new Error('native installer failed'))
    finishTeardown?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toEqual({ status: 'error', version: '2.0.0' })
    expect(setRelaunchPending).not.toHaveBeenCalledWith(true)
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
  })

  it('finishes a confirmed restart when an earlier background check fails during teardown', async () => {
    let finishTeardown: (() => void) | undefined
    let failRefresh: ((error: Error) => void) | undefined
    const { handle } = await createUpdater({
      beforeInstall: () =>
        new Promise<void>((resolve) => {
          finishTeardown = resolve
        }),
    })
    await stageUpdate(handle, '2.0.0')
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failRefresh = (error) => {
            emit('error', error)
            reject(error)
          }
        })
    )
    await vi.advanceTimersByTimeAsync(10_000)
    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    failRefresh?.(new Error('Background feed unavailable'))
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.0.0' })
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)
    finishTeardown?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('bypasses renderer unload guards only after teardown succeeds', async () => {
    const setRelaunchPending = vi.fn()
    const { handle } = await createUpdater({
      beforeInstall: async () => {},
      setRelaunchPending,
    })

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('update-downloaded')
    handle.install()

    expect(setRelaunchPending).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(setRelaunchPending).toHaveBeenCalledWith(true)
    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('replaces a staged update with a newer release instead of installing the stale build', async () => {
    const { handle, states } = await createUpdater()
    await stageUpdate(handle, '2.0.0')
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.0.0' })
    states.length = 0

    await vi.advanceTimersByTimeAsync(10_000)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
    emit('checking-for-update')
    emit('update-available', { version: '2.1.0' })
    emit('download-progress', { percent: 50 })
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(2)
    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.1.0', percent: 50 })
    handle.install()
    expect(dialog.showMessageBox).not.toHaveBeenCalled()

    for (let minute = 0; minute < 30; minute++) {
      await vi.advanceTimersByTimeAsync(60 * 1000)
      emit('download-progress', { percent: 50 + minute })
    }
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)

    emit('update-downloaded', { version: '2.1.0' })
    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.1.0', percent: 100 })
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)

    emitSquirrel('update-downloaded')
    expect(states.at(-1)).toEqual({ status: 'ready', version: '2.1.0' })
    expect(events.record).toHaveBeenCalledWith('update_downloaded', { version: '2.1.0' })
  })

  it('does not re-check a ready update until Squirrel has staged it', async () => {
    const { handle } = await createUpdater()
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })

    await vi.advanceTimersByTimeAsync(10_000)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)

    emitSquirrel('update-downloaded')
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 - 10_000)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('keeps a staged update after a failed check or download, but not a failed native handoff', async () => {
    const { handle, states } = await createUpdater()
    await stageUpdate(handle, '2.0.0')
    states.length = 0

    await vi.advanceTimersByTimeAsync(10_000)
    emit('update-available', { version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 - 10_000)
    emit('update-not-available')
    autoUpdaterMock.checkForUpdates.mockRejectedValueOnce(new Error('net::ERR_NETWORK_CHANGED'))
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    autoUpdaterMock.downloadUpdate.mockRejectedValueOnce(new Error('download interrupted'))
    emit('update-available', { version: '2.1.0' })
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.0.0' })
    // The failed replacement backs the next background check off by an hour.
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    emit('update-available', { version: '2.2.0' })
    emit('update-downloaded', { version: '2.2.0' })
    emitSquirrel('error', new Error('Squirrel could not verify the replacement'))

    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(6)
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(3)
    expect(states.at(-1)).toEqual({ status: 'error', version: '2.2.0' })
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(false)

    emitSquirrel('update-downloaded')
    expect(handle.getState()).toEqual({ status: 'error', version: '2.2.0' })

    await stageUpdate(handle, '2.2.0')
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.2.0' })
  })

  it('installs a replacement that finished staging while the restart prompt was open', async () => {
    let resolveConfirmation: (result: {
      response: number
      checkboxChecked: boolean
    }) => void = () => {
      throw new Error('Restart confirmation did not initialize')
    }
    const { handle } = await createUpdater({
      withRunningWork: 'A window has unsaved changes.',
    })
    await stageUpdate(handle, '2.0.0')
    await vi.advanceTimersByTimeAsync(10_000)

    vi.mocked(dialog.showMessageBox).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConfirmation = resolve
        })
    )
    handle.install()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.1.0' })
    emit('update-downloaded', { version: '2.1.0' })
    emitSquirrel('update-downloaded')
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.1.0' })
    resolveConfirmation({ response: 0, checkboxChecked: false })
    await vi.advanceTimersByTimeAsync(0)

    expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('does not restart into the old build when a newer check resolves during teardown', async () => {
    let finishTeardown: (() => void) | undefined
    const { handle } = await createUpdater({
      beforeInstall: () =>
        new Promise<void>((resolve) => {
          finishTeardown = resolve
        }),
    })
    await stageUpdate(handle, '2.0.0')
    await vi.advanceTimersByTimeAsync(10_000)
    handle.install()
    await vi.advanceTimersByTimeAsync(0)

    emit('update-available', { version: '2.1.0' })
    finishTeardown?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.1.0' })
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()

    emit('update-downloaded', { version: '2.1.0' })
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)
    emitSquirrel('update-downloaded')
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.1.0' })
  })

  it('withdraws an offered update once a re-check stores a blocked candidate', async () => {
    const { handle } = await createUpdater({ autoDownload: false })
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })

    await vi.advanceTimersByTimeAsync(10_000)
    emit('update-available', { version: '2.1.0-dev.1' })

    expect(handle.getState()).toEqual({ status: 'idle' })
    handle.check()
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
  })

  it('resets to idle when a downloaded update is a blocked downgrade', async () => {
    const { handle } = await createUpdater()
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '0.0.1' })
    expect(handle.getState()).toEqual({ status: 'idle' })
    handle.install()
    expect(autoUpdaterMock.quitAndInstall).not.toHaveBeenCalled()
  })

  it('never exposes an equal, older, malformed, or cross-stream candidate as an update', async () => {
    const { handle } = await createUpdater()

    for (const version of ['1.0.0', '0.9.9', 'nightly', '2.0.0-dev.1']) {
      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', { version })
      expect(handle.getState()).toEqual({ status: 'idle' })
    }

    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
  })

  it('accepts only exact repository, tag, and artifact URLs from an origin feed', async () => {
    const { handle } = await createUpdater({ feedAvailable: true })
    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    emit('update-available', {
      version: '2.0.0',
      files: [
        {
          url: 'https://github.com/simstudioai/sim/releases/download/v2.0.0/Sim-2.0.0-universal.zip',
          sha512: 'checksum',
        },
      ],
    })

    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.0.0' })
  })

  it('blocks an origin manifest that points at an unexpected release artifact', async () => {
    const { handle } = await createUpdater({ feedAvailable: true })
    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    emit('update-available', {
      version: '2.0.0',
      files: [
        {
          url: 'https://github.com/simstudioai/sim/releases/download/v1.9.9/unreviewed.dmg',
          sha512: 'checksum',
        },
      ],
    })

    expect(handle.getState()).toEqual({ status: 'idle' })
    expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
    expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(false)
    expect(events.record).toHaveBeenCalledWith('update_blocked_version', {
      version: '2.0.0',
      reason: 'unusable-url',
    })
  })

  it('ignores a feed probe that resolves after its timeout generation', async () => {
    let resolveProbe: ((available: boolean) => void) | undefined
    const probeOriginFeed = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveProbe = resolve
        })
    )
    const { handle } = await createUpdater({ probeOriginFeed })

    handle.check()
    await vi.advanceTimersByTimeAsync(10_000)
    resolveProbe?.(true)
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toEqual({ status: 'error' })
    expect(autoUpdaterMock.setFeedURL).not.toHaveBeenCalled()
    expect(autoUpdaterMock.checkForUpdates).not.toHaveBeenCalled()
  })

  it('fails a download that stops making progress, cancels it, and lets the user retry', async () => {
    const { handle } = await createUpdater()
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(90_000)
    emit('download-progress', { percent: 30 })
    await vi.advanceTimersByTimeAsync(90_000)
    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.0.0', percent: 30 })

    await vi.advanceTimersByTimeAsync(30_000)
    expect(downloadToken(0).cancelled).toBe(true)
    expect(handle.getState()).toEqual({ status: 'error', version: '2.0.0' })

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    expect(autoUpdaterMock.downloadUpdate).toHaveBeenCalledTimes(2)
    expect(handle.getState()).toEqual({ status: 'downloading', version: '2.0.0' })
  })

  it('leaves a slow native preparation to finish once the archive has downloaded', async () => {
    const { handle } = await createUpdater()
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    emitSquirrel('update-downloaded')
    expect(handle.getState()).toEqual({ status: 'ready', version: '2.0.0' })
  })

  it('backs off background checks after a native install failure but not a requested one', async () => {
    const { handle } = await createUpdater()
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('error', new Error('Squirrel could not replace the app'))
    expect(handle.getState()).toEqual({ status: 'error', version: '2.0.0' })

    await vi.advanceTimersByTimeAsync(50 * 60 * 1000)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('keeps backing off when an update stages but then fails to install', async () => {
    const { handle } = await createUpdater()
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('error', new Error('Squirrel could not replace the app'))

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    emit('update-available', { version: '2.0.0' })
    emit('update-downloaded', { version: '2.0.0' })
    emitSquirrel('update-downloaded')
    handle.install()
    await vi.advanceTimersByTimeAsync(0)
    emitSquirrel('error', new Error('Squirrel could not replace the app'))
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(90 * 60 * 1000)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('gives a requested check the outcome of the background check already running', async () => {
    const probes: Array<(result: boolean | 'no-release') => void> = []
    const { handle } = await createUpdater({
      probeOriginFeed: () => new Promise((resolve) => probes.push(resolve)),
    })
    handle.check()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(handle.getState()).toEqual({ status: 'error' })

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 - 10_000)
    expect(probes).toHaveLength(2)
    handle.check()
    expect(handle.getState()).toEqual({ status: 'checking' })

    probes[1]('no-release')
    await vi.advanceTimersByTimeAsync(0)
    expect(handle.getState()).toEqual({ status: 'idle' })
  })

  it('offers once, even to a launch that starts hidden, to move a shell outside Applications there', async () => {
    let offered = false
    const offer = { wasMade: () => offered, record: () => (offered = true) }
    const hiddenWindow = { isVisible: () => false, isMinimized: () => false }
    vi.mocked(dialog.showMessageBox).mockClear()
    for (let launch = 0; launch < 2; launch++) {
      initUpdater({
        getWindow: () => hiddenWindow as unknown as import('electron').BrowserWindow,
        events,
        appOrigin: () => 'https://www.sim.ai',
        canSelfUpdate: async () => 'outside-applications',
        fetchManifest: async () => null,
        moveToApplicationsOffer: offer,
        platform: 'darwin',
      })
      await vi.advanceTimersByTimeAsync(0)
    }

    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
    expect(vi.mocked(dialog.showMessageBox).mock.calls[0]).toEqual([
      expect.objectContaining({ buttons: ['Move to Applications', 'Not Now'] }),
    ])
    expect(app.moveToApplicationsFolder).toHaveBeenCalledTimes(1)
  })

  it('waits for a timed-out updater request to settle before retrying', async () => {
    let resolveRequest: ((result: null) => void) | undefined
    autoUpdaterMock.checkForUpdates.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          resolveRequest = resolve
        })
    )
    const { handle } = await createUpdater({ feedAvailable: true })
    handle.check()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(handle.getState()).toEqual({ status: 'error' })

    emit('update-available', { version: '2.0.0' })
    emit('update-not-available')
    expect(handle.getState()).toEqual({ status: 'error' })

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(1)

    resolveRequest?.(null)
    await vi.advanceTimersByTimeAsync(0)
    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    expect(autoUpdaterMock.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  describe('on Windows (NSIS)', () => {
    const windowsAsset = (version: string) =>
      `https://github.com/simstudioai/sim/releases/download/v${version}/Sim-${version}-x64.exe`

    it('offers a verified download for restart without waiting for a native stage', async () => {
      const { handle, states } = await createUpdater({ platform: 'win32' })

      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', { version: '2.0.0' })
      emit('update-downloaded', { version: '2.0.0' })

      expect(states.at(-1)).toEqual({ status: 'ready', version: '2.0.0' })
      expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(true)
      expect(autoUpdaterMock.disableWebInstaller).toBe(true)
      expect(events.record).toHaveBeenCalledWith('update_downloaded', { version: '2.0.0' })
      expect(squirrelUpdater.on).not.toHaveBeenCalled()
    })

    async function readyWindowsUpdater(withRunningWork?: string) {
      const { handle } = await createUpdater({ platform: 'win32', withRunningWork })
      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', { version: '2.0.0' })
      emit('update-downloaded', { version: '2.0.0' })
      return handle
    }

    it('installs silently and relaunches without a prompt when nothing is running', async () => {
      const handle = await readyWindowsUpdater()

      handle.install()
      await vi.advanceTimersByTimeAsync(0)

      expect(dialog.showMessageBox).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledWith(true, true)
    })

    it('installs silently and relaunches once restarting over running work is confirmed', async () => {
      const handle = await readyWindowsUpdater('claude is still running in a terminal.')

      handle.install()
      await vi.advanceTimersByTimeAsync(0)

      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledWith(true, true)
    })

    it('installs a required update silently without asking about running work', async () => {
      const handle = await readyWindowsUpdater('claude is still running in a terminal.')

      handle.install({ mandatory: true })
      await vi.advanceTimersByTimeAsync(0)

      expect(dialog.showMessageBox).not.toHaveBeenCalled()
      expect(autoUpdaterMock.quitAndInstall).toHaveBeenCalledWith(true, true)
    })

    it('replaces a ready update with a newer verified release', async () => {
      const { handle } = await createUpdater({ platform: 'win32' })
      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', { version: '2.0.0' })
      emit('update-downloaded', { version: '2.0.0' })

      await vi.advanceTimersByTimeAsync(10_000)
      emit('update-available', { version: '2.1.0' })
      expect(handle.getState()).toEqual({ status: 'downloading', version: '2.1.0' })
      emit('update-downloaded', { version: '2.1.0' })

      expect(handle.getState()).toEqual({ status: 'ready', version: '2.1.0' })
    })

    it('keeps a ready update when a later download fails, but not when the installer fails', async () => {
      const { handle } = await createUpdater({ platform: 'win32' })
      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', { version: '2.0.0' })
      emit('update-downloaded', { version: '2.0.0' })

      await vi.advanceTimersByTimeAsync(10_000)
      autoUpdaterMock.downloadUpdate.mockRejectedValueOnce(new Error('download interrupted'))
      emit('error', new Error('download interrupted'))
      emit('update-available', { version: '2.1.0' })
      await vi.advanceTimersByTimeAsync(0)
      expect(handle.getState()).toEqual({ status: 'ready', version: '2.0.0' })

      handle.install()
      await vi.advanceTimersByTimeAsync(0)
      emit('error', new Error('No update filepath provided'))

      expect(handle.getState()).toEqual({ status: 'error', version: '2.0.0' })
      expect(autoUpdaterMock.autoInstallOnAppQuit).toBe(false)
    })

    it('accepts the Windows installer from an origin feed', async () => {
      const probeOriginFeed = vi.fn(async () => true)
      const { handle } = await createUpdater({ platform: 'win32', probeOriginFeed })
      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', {
        version: '2.0.0',
        files: [{ url: windowsAsset('2.0.0'), sha512: 'checksum' }],
      })

      expect(handle.getState()).toEqual({ status: 'downloading', version: '2.0.0' })
    })

    it('blocks a macOS artifact offered to a Windows shell', async () => {
      const { handle } = await createUpdater({ platform: 'win32', feedAvailable: true })
      handle.check()
      await vi.advanceTimersByTimeAsync(0)
      emit('update-available', {
        version: '2.0.0',
        files: [
          {
            url: 'https://github.com/simstudioai/sim/releases/download/v2.0.0/Sim-2.0.0-universal.zip',
            sha512: 'checksum',
          },
        ],
      })

      expect(handle.getState()).toEqual({ status: 'idle' })
      expect(autoUpdaterMock.downloadUpdate).not.toHaveBeenCalled()
    })
  })
})

describe('readUpdateManifest', () => {
  it('rejects a manifest whose declared size exceeds the limit before reading', async () => {
    const response = new Response('small body', {
      status: 200,
      headers: { 'content-length': String(256 * 1024 + 1) },
    })

    await expect(readUpdateManifest(response)).rejects.toThrow('size limit')
  })

  it('stops a streamed manifest once its body exceeds the limit', async () => {
    const response = new Response(new Uint8Array(256 * 1024 + 1), { status: 200 })

    await expect(readUpdateManifest(response)).rejects.toThrow('size limit')
  })
})

function manifest(version: string, repository = 'simstudioai/sim'): string {
  return [
    `version: ${version}`,
    'files:',
    `  - url: https://github.com/${repository}/releases/download/v${version}/Sim-${version}-universal.zip`,
    '    sha512: abc',
    `  - url: https://github.com/${repository}/releases/download/v${version}/Sim-${version}-universal.dmg`,
    '    sha512: def',
    `path: https://github.com/${repository}/releases/download/v${version}/Sim-${version}-universal.zip`,
    "releaseDate: '2026-07-23T00:00:00.000Z'",
  ].join('\n')
}

describe('initUpdater manual mode (no Developer ID signature)', () => {
  const events = { record: vi.fn(), filePath: '/tmp/desktop-events.log' }

  async function createManualUpdater(fetchManifest: (url: string) => Promise<string | null>) {
    const states: DesktopUpdateState[] = []
    const handle = initUpdater({
      getWindow: () => null,
      events,
      appOrigin: () => 'https://www.dev.sim.ai',
      onStateChange: (state) => states.push(state),
      canSelfUpdate: async () => 'unsigned',
      fetchManifest,
      platform: 'darwin',
    })
    await vi.advanceTimersByTimeAsync(0)
    return { handle, states }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    events.record.mockClear()
    vi.mocked(shell.openExternal).mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers a newer feed version as a manual download of the dmg', async () => {
    const fetchManifest = vi.fn(async () => manifest('9.9.9'))
    const { handle } = await createManualUpdater(fetchManifest)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchManifest).toHaveBeenCalledWith(
      'https://www.dev.sim.ai/api/desktop/update/latest-mac.yml'
    )
    expect(handle.getState()).toEqual({ status: 'available', version: '9.9.9', manual: true })

    // The `available` advance opens the browser instead of downloading.
    handle.check()
    expect(shell.openExternal).toHaveBeenCalledWith(
      'https://github.com/simstudioai/sim/releases/download/v9.9.9/Sim-9.9.9-universal.dmg'
    )

    // install() from manual `available` opens the same download.
    handle.install()
    expect(shell.openExternal).toHaveBeenCalledTimes(2)
  })

  it('rejects a newer version from another update channel', async () => {
    const { handle } = await createManualUpdater(async () =>
      manifest('9.9.9-dev.1', 'simstudioai/sim-desktop-releases')
    )

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toEqual({ status: 'idle', manual: true })
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('rejects an allowed repository asset under a different release tag', async () => {
    const mismatchedTag = manifest('9.9.9').replaceAll('/v9.9.9/', '/v9.9.8/')
    const { handle } = await createManualUpdater(async () => mismatchedTag)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toMatchObject({ status: 'error', manual: true })
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('rejects unexpected asset names on the expected release', async () => {
    const unexpectedName = manifest('9.9.9').replaceAll('Sim-9.9.9-universal', 'unreviewed-payload')
    const { handle } = await createManualUpdater(async () => unexpectedName)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toMatchObject({ status: 'error', manual: true })
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('refuses a manifest whose download urls are not http(s)', async () => {
    const hostile = [
      'version: 9.9.9',
      'files:',
      '  - url: smb://attacker.example/share/Sim-9.9.9-universal.dmg',
      '    sha512: abc',
      '  - url: file:///Applications/Calculator.app',
      '    sha512: def',
      "releaseDate: '2026-07-23T00:00:00.000Z'",
    ].join('\n')
    const { handle } = await createManualUpdater(async () => hostile)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    // Never advertised, so the user is never offered a Download button for it.
    // 'error' rather than 'idle': a newer version exists but cannot be offered.
    expect(handle.getState()).toMatchObject({ status: 'error', manual: true })

    handle.check()
    handle.install()
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('refuses an attacker-hosted https asset', async () => {
    const offHost = [
      'version: 9.9.9',
      'files:',
      '  - url: https://attacker.example/Sim-9.9.9-universal.dmg',
      '    sha512: abc',
      // A lookalike host must not pass a prefix test either.
      '  - url: https://github.com.evil.example/simstudioai/sim/releases/download/v9.9.9/Sim.dmg',
      '    sha512: def',
      "releaseDate: '2026-07-23T00:00:00.000Z'",
    ].join('\n')
    const { handle } = await createManualUpdater(async () => offHost)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toMatchObject({ status: 'error', manual: true })
    handle.check()
    handle.install()
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('offers the Windows installer from the Windows manifest', async () => {
    const windowsManifest = [
      'version: 9.9.9',
      'files:',
      '  - url: https://github.com/simstudioai/sim/releases/download/v9.9.9/Sim-9.9.9-x64.exe',
      '    sha512: abc',
      "releaseDate: '2026-07-23T00:00:00.000Z'",
    ].join('\n')
    const fetchManifest = vi.fn(async () => windowsManifest)
    const handle = initUpdater({
      getWindow: () => null,
      events,
      appOrigin: () => 'https://www.dev.sim.ai',
      canSelfUpdate: async () => 'unsigned',
      fetchManifest,
      platform: 'win32',
    })
    await vi.advanceTimersByTimeAsync(0)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchManifest).toHaveBeenCalledWith(
      'https://www.dev.sim.ai/api/desktop/update/latest.yml'
    )
    handle.install()

    expect(shell.openExternal).toHaveBeenCalledWith(
      'https://github.com/simstudioai/sim/releases/download/v9.9.9/Sim-9.9.9-x64.exe'
    )
  })

  it('never offers a macOS download to a Windows shell', async () => {
    const handle = initUpdater({
      getWindow: () => null,
      events,
      appOrigin: () => 'https://www.dev.sim.ai',
      canSelfUpdate: async () => 'unsigned',
      fetchManifest: async () => manifest('9.9.9'),
      platform: 'win32',
    })
    await vi.advanceTimersByTimeAsync(0)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toMatchObject({ status: 'error', manual: true })
    handle.install()
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('refuses assets from other repositories on github.com', async () => {
    const offRepository = manifest('9.9.9', 'simstudioai/not-desktop-releases')
    const { handle } = await createManualUpdater(async () => offRepository)

    handle.check()
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.getState()).toMatchObject({ status: 'error', manual: true })
    handle.check()
    handle.install()
    expect(shell.openExternal).not.toHaveBeenCalled()
  })

  it('ignores a disableAutoUpdates the user wrote to their own defaults', async () => {
    vi.mocked(systemPreferences.getUserDefault).mockImplementation(
      (key: string) => key === 'disableAutoUpdates'
    )
    const fetchManifest = vi.fn(async () => manifest('9.9.9'))
    try {
      const { handle } = await createManualUpdater(fetchManifest)

      handle.check()
      await vi.advanceTimersByTimeAsync(0)

      expect(fetchManifest).toHaveBeenCalled()
      expect(handle.getState()).not.toMatchObject({ disabledByPolicy: true })
    } finally {
      vi.mocked(systemPreferences.getUserDefault).mockImplementation(() => false)
    }
  })

  describe('when IT sets the disableAutoUpdates managed preference', () => {
    beforeEach(() => {
      const bundleId = CHANNEL_IDENTITIES[channelForOrigin(DEFAULT_ORIGIN)].appId
      vi.mocked(readManagedBoolean).mockImplementation(
        (domain: string, key: string) => domain === bundleId && key === 'disableAutoUpdates'
      )
      vi.mocked(dialog.showMessageBox).mockClear()
    })

    afterEach(() => {
      vi.mocked(readManagedBoolean).mockImplementation(() => null)
      ;(app as unknown as { isPackaged: boolean }).isPackaged = false
    })

    it('never checks for or offers an update', async () => {
      const fetchManifest = vi.fn(async () => manifest('9.9.9'))
      const { handle } = await createManualUpdater(fetchManifest)

      handle.check()
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

      expect(fetchManifest).not.toHaveBeenCalled()
      expect(handle.getState()).toEqual({ status: 'idle', disabledByPolicy: true })
    })

    it('tells someone checking from the menu that their organization manages updates', async () => {
      ;(app as unknown as { isPackaged: boolean }).isPackaged = true
      const fetchManifest = vi.fn(async () => manifest('9.9.9'))
      const { handle } = await createManualUpdater(fetchManifest)

      checkForUpdatesInteractive({ getWindow: () => null, events, handle })
      await vi.advanceTimersByTimeAsync(12_000)

      expect(fetchManifest).not.toHaveBeenCalled()
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1)
      expect(dialog.showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Your organization manages Sim updates' })
      )
    })
  })
})

describe('checkForUpdatesInteractive', () => {
  const events = { record: vi.fn(), filePath: '/tmp/desktop-events.log' }

  async function _manualHandle(version: string) {
    const handle = initUpdater({
      getWindow: () => null,
      events,
      appOrigin: () => 'https://www.dev.sim.ai',
      canSelfUpdate: async () => 'unsigned',
      fetchManifest: async () => manifest(version),
      platform: 'darwin',
    })
    await vi.advanceTimersByTimeAsync(0)
    return handle
  }

  beforeEach(() => {
    vi.useFakeTimers()
    ;(app as unknown as { isPackaged: boolean }).isPackaged = true
    events.record.mockClear()
    vi.mocked(dialog.showMessageBox).mockClear()
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1, checkboxChecked: false })
    vi.mocked(shell.openExternal).mockClear()
  })

  afterEach(() => {
    ;(app as unknown as { isPackaged: boolean }).isPackaged = false
    vi.useRealTimers()
  })

  function readyHandle(): UpdaterHandle {
    return {
      setAutoDownload: () => {},
      getState: () => ({ status: 'ready', version: '9.9.9' }),
      check: vi.fn(),
      install: vi.fn(),
      onState: () => () => {},
      getCapability: () => 'capable',
    }
  }

  it('asks before restarting when the check finds an update already staged', async () => {
    const handle = readyHandle()

    checkForUpdatesInteractive({ getWindow: () => null, events, handle })
    await vi.advanceTimersByTimeAsync(0)

    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Sim 9.9.9 is ready to install',
        buttons: ['Restart to Update', 'Later'],
      })
    )
    expect(handle.install).not.toHaveBeenCalled()
  })

  it('installs a staged update only once the user chooses Restart to Update', async () => {
    const handle = readyHandle()
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false })

    checkForUpdatesInteractive({ getWindow: () => null, events, handle })
    await vi.advanceTimersByTimeAsync(0)

    expect(handle.install).toHaveBeenCalledTimes(1)
  })

  it('fails a hung interactive check after twelve seconds instead of waiting thirty', async () => {
    const handle: UpdaterHandle = {
      setAutoDownload: () => {},
      getState: () => ({ status: 'checking' }),
      check: vi.fn(),
      install: vi.fn(),
      onState: () => () => {},
      getCapability: () => 'capable',
    }

    checkForUpdatesInteractive({ getWindow: () => null, events, handle })
    await vi.advanceTimersByTimeAsync(12_000)

    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Could not check for updates' })
    )
  })
})
