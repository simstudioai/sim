import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { BrowserWindow, type Session } from 'electron'
import {
  completeAccountDataTeardown,
  initializeAccountDataRecovery,
} from '@/main/account-data-generation'
import {
  createSessionLifecycleCoordinator,
  decideStartRoute,
  onSessionTokenChanged,
  probeSession,
  resolveStartRoute,
  tearDownSession,
} from '@/main/session-lifecycle'

const APP = 'https://sim.ai'
let recoveryDirectory: string

beforeEach(() => {
  recoveryDirectory = mkdtempSync(join(tmpdir(), 'sim-session-lifecycle-'))
  initializeAccountDataRecovery(join(recoveryDirectory, 'teardown-required.json'))
})

afterEach(async () => {
  completeAccountDataTeardown()
  initializeAccountDataRecovery(null)
  await rm(recoveryDirectory, { recursive: true, force: true })
})

function sessionWithResponse(status: number, body: unknown): Session {
  return {
    fetch: vi.fn(async () => new Response(JSON.stringify(body), { status })),
  } as unknown as Session
}

describe('onSessionTokenChanged', () => {
  type CookieListener = (
    event: unknown,
    cookie: { name: string; value: string; domain?: string },
    cause: string,
    removed: boolean
  ) => void

  const token = { name: '__Secure-better-auth.session_token', domain: 'sim.ai' }

  function watch(stored: string[] = []) {
    let listener: CookieListener = () => {}
    const session = {
      cookies: {
        on: (_name: string, fn: CookieListener) => (listener = fn),
        get: async () => [
          { name: 'theme', value: 'dark' },
          ...stored.map((value) => ({ ...token, value })),
        ],
      },
    } as unknown as Session
    const onChange = vi.fn()
    onSessionTokenChanged(session, onChange)
    return {
      onChange,
      // Electron reports a set as an overwrite removal, then the set.
      set: (value: string) => {
        listener({}, { ...token, value }, 'overwrite', true)
        listener({}, { ...token, value }, 'explicit', false)
      },
      remove: (value: string) => listener({}, { ...token, value }, 'explicit', true),
    }
  }

  it('ignores the same token re-sent with a later expiry', () => {
    const cookies = watch()
    cookies.set('token-a')
    cookies.set('token-a')
    cookies.set('token-a')
    expect(cookies.onChange).toHaveBeenCalledOnce()
  })

  it('ignores the stored token re-sent after launch, and reports a different one', async () => {
    const cookies = watch(['token-a'])
    await Promise.resolve()
    cookies.set('token-a')
    expect(cookies.onChange).not.toHaveBeenCalled()
    cookies.set('token-b')
    expect(cookies.onChange).toHaveBeenCalledOnce()
  })

  it('reports a token set before the stored one was read', async () => {
    const cookies = watch(['token-a'])
    cookies.set('token-b')
    await Promise.resolve()
    cookies.set('token-a')
    expect(cookies.onChange).toHaveBeenCalledTimes(2)
  })

  it('reports a rotated token, and a token set again after it was removed', () => {
    const cookies = watch()
    cookies.set('token-a')
    cookies.set('token-b')
    cookies.remove('token-b')
    cookies.set('token-b')
    expect(cookies.onChange).toHaveBeenCalledTimes(3)
  })
})

describe('decideStartRoute', () => {
  it('falls back to /workspace for missing, unsafe, or auth-surface last routes', () => {
    expect(decideStartRoute(undefined)).toBe('/home')
    expect(decideStartRoute('//evil.example')).toBe('/home')
    expect(decideStartRoute('/login')).toBe('/home')
  })
})

describe('resolveStartRoute', () => {
  it('falls back to the app entry after confirmed access denial', async () => {
    const session = sessionWithResponse(403, { error: 'Workspace access denied' })

    await expect(resolveStartRoute(session, APP, '/workspace/revoked/chat/c1')).resolves.toBe(
      '/home'
    )
  })

  it('preserves the saved route on auth, server, and network failures', async () => {
    await expect(
      resolveStartRoute(sessionWithResponse(401, {}), APP, '/workspace/ws1/home')
    ).resolves.toBe('/workspace/ws1/home')
    await expect(
      resolveStartRoute(sessionWithResponse(500, {}), APP, '/workspace/ws1/home')
    ).resolves.toBe('/workspace/ws1/home')

    const failing = {
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }),
    } as unknown as Session
    await expect(resolveStartRoute(failing, APP, '/workspace/ws1/home')).resolves.toBe(
      '/workspace/ws1/home'
    )
  })
})

describe('probeSession', () => {
  it('reports unknown for server errors and network failures', async () => {
    await expect(probeSession(sessionWithResponse(500, {}), APP)).resolves.toBe('unknown')
    const failing = {
      fetch: vi.fn(async () => {
        throw new Error('offline')
      }),
    } as unknown as Session
    await expect(probeSession(failing, APP)).resolves.toBe('unknown')
  })
})

describe('tearDownSession', () => {
  it('revokes server-side first, then local secrets and the browser profile, then the web session, then writes it to disk', async () => {
    // Order is load-bearing: the server-side revoke needs the partition's
    // session cookie, which clearStorageData destroys; and a crash before the
    // flush would bring the erased session back once the recovery marker is gone.
    const order: string[] = []
    const session = {
      clearStorageData: vi.fn(async () => {
        order.push('session')
      }),
      clearCache: vi.fn(async () => {
        order.push('cache')
      }),
      flushStorageData: vi.fn(() => {
        order.push('flush storage')
      }),
      cookies: {
        flushStore: vi.fn(async () => {
          order.push('flush cookies')
        }),
      },
    } as unknown as Session

    await tearDownSession(
      session,
      APP,
      async () => {
        await Promise.resolve()
        order.push('local')
      },
      { filePath: '/tmp/events.log', record: vi.fn() },
      async () => {
        await Promise.resolve()
        order.push('browser')
      },
      async () => {
        await Promise.resolve()
        order.push('revoke')
      }
    )

    expect(order).toEqual([
      'revoke',
      'local',
      'browser',
      'session',
      'cache',
      'flush storage',
      'flush cookies',
    ])
  })

  it('stops runtime work without erasing local data when the recovery marker cannot be written', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'sim-account-recovery-'))
    const blockedParent = join(directory, 'blocked')
    initializeAccountDataRecovery(join(blockedParent, 'teardown-required.json'))
    writeFileSync(blockedParent, 'not a directory')
    const stopLocalActions = vi.fn()
    const clearHandoffState = vi.fn(async () => {})
    const clearBrowserProfile = vi.fn(async () => {})
    const clearStorageData = vi.fn(async () => {})
    const clearCache = vi.fn(async () => {})

    try {
      await expect(
        tearDownSession(
          { clearStorageData, clearCache } as unknown as Session,
          APP,
          clearHandoffState,
          { filePath: '/tmp/events.log', record: vi.fn() },
          clearBrowserProfile,
          async () => {},
          stopLocalActions
        )
      ).rejects.toThrow('recovery marker')

      expect(stopLocalActions).toHaveBeenCalledOnce()
      expect(clearHandoffState).not.toHaveBeenCalled()
      expect(clearBrowserProfile).not.toHaveBeenCalled()
      expect(clearStorageData).not.toHaveBeenCalled()
      expect(clearCache).not.toHaveBeenCalled()
    } finally {
      initializeAccountDataRecovery(null)
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('still clears local state when the server-side revoke fails', async () => {
    // Offline sign-out must not strand the user signed in locally.
    const clearStorageData = vi.fn(async () => {})
    const clearCache = vi.fn(async () => {})
    const session = {
      clearStorageData,
      clearCache,
      flushStorageData: vi.fn(),
      cookies: { flushStore: vi.fn(async () => {}) },
    } as unknown as Session

    await expect(
      tearDownSession(
        session,
        APP,
        async () => {},
        { filePath: '/tmp/events.log', record: vi.fn() },
        async () => {},
        async () => {
          throw new Error('offline')
        }
      )
    ).resolves.toBeUndefined()

    expect(clearStorageData).toHaveBeenCalled()
  })
})

describe('createSessionLifecycleCoordinator', () => {
  it('shares session observers and signs every app window out with one teardown', async () => {
    const cookiesOn = vi.fn()
    const webRequestOnCompleted = vi.fn()
    const clearStorageData = vi.fn(async () => {})
    const clearCache = vi.fn(async () => {})
    const session = {
      cookies: { on: cookiesOn, flushStore: vi.fn(async () => {}) },
      flushStorageData: vi.fn(),
      webRequest: { onCompleted: webRequestOnCompleted },
      clearStorageData,
      clearCache,
      fetch: vi.fn(async () => Response.json(null)),
    } as unknown as Session
    const first = new BrowserWindow()
    const second = new BrowserWindow()
    const clearHandoffState = vi.fn(async () => {})
    const coordinator = createSessionLifecycleCoordinator({
      appSession: session,
      origin: () => APP,
      events: { filePath: '/tmp/events.log', record: vi.fn() },
      stopLocalActions: vi.fn(),
      clearHandoffState,
      deleteUnsent: vi.fn(async () => {}),
      clearBrowserProfile: vi.fn(async () => {}),
      keepBrowserProfile: () => true,
      disownBrowserProfile: vi.fn(),
      getWindows: () => [first, second],
    })

    coordinator.attachWindow(first)
    coordinator.attachWindow(second)

    expect(cookiesOn).toHaveBeenCalledOnce()
    // The shell no longer watches API responses: session expiry is the web
    // app's to detect, so nothing here should subscribe to /api/* statuses.
    expect(webRequestOnCompleted).not.toHaveBeenCalled()

    const windowEventCalls = vi.mocked(first.webContents.on).mock.calls as unknown as Array<
      [string, (...args: unknown[]) => unknown]
    >
    const navigation = windowEventCalls.find(([event]) => event === 'did-navigate-in-page')?.[1] as
      ((event: unknown, url: string) => void) | undefined
    navigation?.({}, `${APP}/login?fromLogout=true`)

    await vi.waitFor(() => {
      expect(clearStorageData).toHaveBeenCalledOnce()
      expect(first.loadURL).toHaveBeenCalledWith(`${APP}/login`)
      expect(second.loadURL).toHaveBeenCalledWith(`${APP}/login`)
    })
    expect(clearHandoffState).toHaveBeenCalledOnce()
  })

  it.each(['menu', 'navigation'] as const)(
    'stops local actions synchronously before a delayed %s sign-out request',
    async (trigger) => {
      let finishRevoke: () => void = () => {}
      const revoke = new Promise<void>((resolve) => {
        finishRevoke = resolve
      })
      const win = new BrowserWindow()
      vi.mocked(win.webContents.getURL).mockReturnValue(`${APP}/home`)
      vi.mocked(win.webContents.executeJavaScript).mockImplementationOnce(() => revoke)
      const stopLocalActions = vi.fn()
      const clearHandoffState = vi.fn(async () => {})
      const coordinator = createSessionLifecycleCoordinator({
        appSession: {
          cookies: { on: vi.fn(), flushStore: vi.fn(async () => {}) },
          flushStorageData: vi.fn(),
          clearStorageData: vi.fn(async () => {}),
          clearCache: vi.fn(async () => {}),
        } as unknown as Session,
        origin: () => APP,
        events: { filePath: '/tmp/events.log', record: vi.fn() },
        stopLocalActions,
        clearHandoffState,
        deleteUnsent: vi.fn(async () => {}),
        clearBrowserProfile: vi.fn(async () => {}),
        keepBrowserProfile: () => true,
        disownBrowserProfile: vi.fn(),
        getWindows: () => [win],
      })
      if (trigger === 'menu') {
        void coordinator.signOut()
      } else {
        coordinator.attachWindow(win)
        const windowEventCalls = vi.mocked(win.webContents.on).mock.calls as unknown as Array<
          [string, (...args: unknown[]) => unknown]
        >
        const navigation = windowEventCalls.find(([event]) => event === 'did-navigate-in-page')?.[1]
        if (!navigation) throw new Error('Missing navigation listener')
        navigation({}, `${APP}/login?fromLogout=true`)
      }
      expect(stopLocalActions).toHaveBeenCalledOnce()
      expect(win.webContents.executeJavaScript).toHaveBeenCalledOnce()
      expect(stopLocalActions.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(win.webContents.executeJavaScript).mock.invocationCallOrder[0]
      )
      expect(clearHandoffState).not.toHaveBeenCalled()
      finishRevoke()
      await expect(coordinator.awaitTeardown()).resolves.toBe(true)
      expect(clearHandoffState).toHaveBeenCalledOnce()
    }
  )

  it.each([
    ['the session ends by itself', ['cookie'], 0],
    ['the person signs out from the menu', ['menu'], 1],
    ['the person signs out in the page', ['navigation'], 1],
    ['a page signing out loses its session first', ['cookie', 'navigation'], 1],
    ['a page said it was about to, and goes somewhere else', ['page', 'cookie'], 1],
    ['a page said so long ago, and nothing came of it', ['page', 'an hour', 'cookie'], 0],
  ])(
    'deletes what is unsent and the browser only when signing out: %s',
    async (_what, signals, deletions) => {
      const cookiesOn = vi.fn()
      const win = new BrowserWindow()
      let releaseClear = () => {}
      const deleteUnsent = vi.fn(async () => {})
      const clearBrowserProfile = vi.fn(async () => {})
      const keepBrowserProfile = vi.fn(() => true)
      const disownBrowserProfile = vi.fn()
      const coordinator = createSessionLifecycleCoordinator({
        appSession: {
          cookies: { on: cookiesOn, flushStore: vi.fn(async () => {}) },
          flushStorageData: vi.fn(),
          // Holds teardown open past the browser step, so a sign-out can land after it.
          clearStorageData: vi.fn(
            () =>
              new Promise<void>((resolve) => {
                releaseClear = resolve
              })
          ),
          clearCache: vi.fn(async () => {}),
          fetch: vi.fn(async () => Response.json(null)),
        } as unknown as Session,
        origin: () => APP,
        events: { filePath: '/tmp/events.log', record: vi.fn() },
        stopLocalActions: vi.fn(),
        clearHandoffState: vi.fn(async () => {}),
        deleteUnsent,
        clearBrowserProfile,
        keepBrowserProfile,
        disownBrowserProfile,
        getWindows: () => [win],
      })
      coordinator.attachWindow(win)
      const navigation = vi
        .mocked(win.webContents.on)
        .mock.calls.find(([event]) => String(event) === 'did-navigate-in-page')?.[1] as unknown as (
        event: unknown,
        url: string
      ) => void
      for (const signal of signals) {
        if (signal === 'cookie') {
          cookiesOn.mock.calls[0][1]({}, { name: 'better-auth.session_token' }, 'expired', true)
        } else if (signal === 'page') {
          coordinator.expectSignOut()
          continue
        } else if (signal === 'an hour') {
          const now = performance.now()
          vi.spyOn(performance, 'now').mockImplementation(() => now + 3_600_000)
          continue
        } else if (signal === 'menu') {
          void coordinator.signOut()
        } else {
          navigation({}, `${APP}/login?fromLogout=true`)
        }
        await vi.waitFor(() => expect(coordinator.isTeardownActive()).toBe(true))
      }
      await vi.waitFor(() => {
        releaseClear()
        expect(coordinator.isTeardownActive()).toBe(false)
      })
      expect(deleteUnsent).toHaveBeenCalledTimes(deletions)
      // The profile, with its site sign-ins and saved passwords, waits for its owner.
      expect(clearBrowserProfile).toHaveBeenCalledTimes(deletions)
      expect(disownBrowserProfile.mock.calls.length > 0).toBe(deletions > 0)
      if (deletions === 0) expect(keepBrowserProfile).toHaveBeenCalledOnce()
    }
  )

  it('does not call it a clean sign-out when the browser profile was never marked disowned', async () => {
    const clearBrowserProfile = vi.fn(async () => {})
    const coordinator = createSessionLifecycleCoordinator({
      appSession: {
        cookies: { on: vi.fn(), flushStore: vi.fn(async () => {}) },
        flushStorageData: vi.fn(),
        clearStorageData: vi.fn(async () => {}),
        clearCache: vi.fn(async () => {}),
      } as unknown as Session,
      origin: () => APP,
      events: { filePath: '/tmp/events.log', record: vi.fn() },
      stopLocalActions: vi.fn(),
      clearHandoffState: vi.fn(async () => {}),
      deleteUnsent: vi.fn(async () => {}),
      clearBrowserProfile,
      keepBrowserProfile: () => true,
      disownBrowserProfile: () => {
        throw new Error('settings unwritable')
      },
      getWindows: () => [],
    })
    await expect(coordinator.signOut()).resolves.toBe(false)
    expect(clearBrowserProfile).toHaveBeenCalledOnce()
  })

  it('tells crash recovery to wipe the browser once the person signs out, even mid-expiry', async () => {
    const cookiesOn = vi.fn()
    let releaseClear = () => {}
    const marker = () =>
      JSON.parse(readFileSync(join(recoveryDirectory, 'teardown-required.json'), 'utf8')) as {
        keepsBrowserProfile?: boolean
      }
    const clearStorageData = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseClear = resolve
        })
    )
    const coordinator = createSessionLifecycleCoordinator({
      appSession: {
        cookies: { on: cookiesOn, flushStore: vi.fn(async () => {}) },
        flushStorageData: vi.fn(),
        clearStorageData,
        clearCache: vi.fn(async () => {}),
        fetch: vi.fn(async () => Response.json(null)),
      } as unknown as Session,
      origin: () => APP,
      events: { filePath: '/tmp/events.log', record: vi.fn() },
      stopLocalActions: vi.fn(),
      clearHandoffState: vi.fn(async () => {}),
      deleteUnsent: vi.fn(async () => {}),
      clearBrowserProfile: vi.fn(async () => {}),
      keepBrowserProfile: () => true,
      disownBrowserProfile: vi.fn(),
      getWindows: () => [],
    })
    cookiesOn.mock.calls[0][1]({}, { name: 'better-auth.session_token' }, 'expired', true)
    // Held past the browser step, which kept the profile.
    await vi.waitFor(() => expect(clearStorageData).toHaveBeenCalled())
    expect(marker().keepsBrowserProfile).toBe(true)

    void coordinator.signOut()
    expect(marker().keepsBrowserProfile).toBeUndefined()
    releaseClear()
    await expect(coordinator.awaitTeardown()).resolves.toBe(true)
  })

  it('wipes the browser when a session ends with no owner to keep it for', async () => {
    const cookiesOn = vi.fn()
    const clearBrowserProfile = vi.fn(async () => {})
    const coordinator = createSessionLifecycleCoordinator({
      appSession: {
        cookies: { on: cookiesOn, flushStore: vi.fn(async () => {}) },
        clearStorageData: vi.fn(async () => {}),
        clearCache: vi.fn(async () => {}),
        flushStorageData: vi.fn(),
        fetch: vi.fn(async () => Response.json(null)),
      } as unknown as Session,
      origin: () => APP,
      events: { filePath: '/tmp/events.log', record: vi.fn() },
      stopLocalActions: vi.fn(),
      clearHandoffState: vi.fn(async () => {}),
      deleteUnsent: vi.fn(async () => {}),
      clearBrowserProfile,
      keepBrowserProfile: () => false,
      disownBrowserProfile: vi.fn(),
      getWindows: () => [],
    })
    cookiesOn.mock.calls[0][1]({}, { name: 'better-auth.session_token' }, 'expired', true)
    await vi.waitFor(() => expect(clearBrowserProfile).toHaveBeenCalledOnce())
    await expect(coordinator.awaitTeardown()).resolves.toBe(true)
  })

  it('does not call it a clean sign-out when what was unsent survives it', async () => {
    const cookiesOn = vi.fn()
    let releaseClear = () => {}
    const coordinator = createSessionLifecycleCoordinator({
      appSession: {
        cookies: { on: cookiesOn, flushStore: vi.fn(async () => {}) },
        flushStorageData: vi.fn(),
        clearStorageData: vi.fn(async () => {}),
        clearCache: vi.fn(async () => {}),
        fetch: vi.fn(async () => Response.json(null)),
      } as unknown as Session,
      origin: () => APP,
      events: { filePath: '/tmp/events.log', record: vi.fn() },
      stopLocalActions: vi.fn(),
      clearHandoffState: vi.fn(async () => {}),
      deleteUnsent: vi.fn(async () => {
        throw new Error('disk')
      }),
      clearBrowserProfile: () =>
        new Promise((resolve) => {
          releaseClear = resolve
        }),
      keepBrowserProfile: () => false,
      disownBrowserProfile: vi.fn(),
      getWindows: () => [],
    })
    cookiesOn.mock.calls[0][1]({}, { name: 'better-auth.session_token' }, 'expired', true)
    await vi.waitFor(() => expect(coordinator.isTeardownActive()).toBe(true))
    const signedOut = coordinator.signOut()
    releaseClear()
    await expect(signedOut).resolves.toBe(false)
    await expect(coordinator.awaitTeardown()).resolves.toBe(false)
  })

  it('shares one awaitable teardown and does not open login when clearing fails', async () => {
    let releaseBrowserClear: (() => void) | undefined
    const browserClear = new Promise<void>((resolve) => {
      releaseBrowserClear = resolve
    })
    const win = new BrowserWindow()
    const coordinator = createSessionLifecycleCoordinator({
      appSession: {
        cookies: { on: vi.fn(), flushStore: vi.fn(async () => {}) },
        flushStorageData: vi.fn(),
        clearStorageData: vi.fn(async () => {
          throw new Error('storage locked')
        }),
        clearCache: vi.fn(async () => {}),
      } as unknown as Session,
      origin: () => APP,
      events: { filePath: '/tmp/events.log', record: vi.fn() },
      stopLocalActions: vi.fn(),
      clearHandoffState: vi.fn(async () => {}),
      deleteUnsent: vi.fn(async () => {}),
      clearBrowserProfile: vi.fn(() => browserClear),
      keepBrowserProfile: () => true,
      disownBrowserProfile: vi.fn(),
      getWindows: () => [win],
    })

    const first = coordinator.signOut()
    const second = coordinator.signOut()
    expect(first).toBe(second)
    await expect(coordinator.awaitTeardown(1)).resolves.toBe(false)

    releaseBrowserClear?.()
    await expect(first).resolves.toBe(false)
    expect(win.loadURL).not.toHaveBeenCalled()
  })
})
