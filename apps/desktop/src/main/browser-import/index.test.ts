import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_SOURCES, type BrowserSource } from '@/main/browser-import/browser-sources'
import type { BrowserProfile } from '@/main/browser-import/types'
import { emptySkipCounts, ImportFailure } from '@/main/browser-import/types'

/**
 * Continuing a sign-in elsewhere and bringing it back, against stand-ins for
 * the only things a test must never touch: the developer's real browser
 * profiles, their Keychain, the browser launcher, and the Electron cookie jar.
 */
vi.mock('electron', () => import('@/test/electron-mock'))
vi.mock('@/main/browser-agent/session', () => ({
  importAgentCookies: vi.fn(async (cookies: unknown[]) => ({
    imported: cookies.length,
    failed: 0,
  })),
}))
vi.mock('@/main/browser-credentials', () => ({
  credentialsAvailable: () => false,
  importCredentials: vi.fn(),
}))
vi.mock('@/main/browser-sites', () => ({ rememberSites: vi.fn(async () => {}) }))
vi.mock('@/main/account-data-generation', () => ({
  captureAccountDataGeneration: () => 0,
  runAccountDataMutation: (_generation: number, operation: () => Promise<unknown>) => operation(),
}))
vi.mock('@/main/browser-import/browser-launch', () => ({
  defaultBrowserBundleId: vi.fn(async () => null),
  openInBrowserProfile: vi.fn(),
}))
vi.mock('@/main/browser-import/chromium-profiles', () => ({ listAllBrowserProfiles: vi.fn() }))
vi.mock('@/main/browser-import/chromium-cookies', () => ({ readBrowserCookies: vi.fn() }))
vi.mock('@/main/browser-import/chromium-crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/main/browser-import/chromium-crypto')>()),
  readSafeStoragePassword: vi.fn(async () => 'safe-storage-password'),
}))

const { openInBrowserProfile } = await import('@/main/browser-import/browser-launch')
const { listAllBrowserProfiles } = await import('@/main/browser-import/chromium-profiles')
const { readBrowserCookies } = await import('@/main/browser-import/chromium-cookies')
const { readSafeStoragePassword } = await import('@/main/browser-import/chromium-crypto')
const { importAgentCookies } = await import('@/main/browser-agent/session')
const {
  bringSignInBack,
  cancelSignIn,
  clearSignIns,
  continueSignIn,
  getPendingSignIn,
  migrateSignIn,
} = await import('@/main/browser-import')

/** The importer is macOS-only; pin the platform so the suite means the same on every runner. */
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
beforeAll(() => Object.defineProperty(process, 'platform', { value: 'darwin' }))
afterAll(() => {
  if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
})

/** Holds the next browser launch open until the test releases it. */
function holdLaunch(): () => void {
  const launch = hold(vi.mocked(openInBrowserProfile))
  return () => launch.release(undefined)
}

const CHROME = BROWSER_SOURCES.find(({ id }) => id === 'chrome') as BrowserSource
const ARC = BROWSER_SOURCES.find(({ id }) => id === 'arc') as BrowserSource

function profile(source: BrowserSource, directory: string): BrowserProfile {
  return {
    id: `${source.id}:${directory}`,
    directory,
    label: '',
    source,
    cookiesPath: `/${source.id}/${directory}/Cookies`,
    loginDataPaths: [],
    faviconsPath: null,
    historyPath: null,
  }
}

const PROFILE = profile(CHROME, 'Profile 2')
const SIGN_IN_URL =
  'https://signin.aws.amazon.com/oauth?redirect_uri=https%3A%2F%2Fconsole.aws.amazon.com'
const request = (url = SIGN_IN_URL, profileId = PROFILE.id) => ({ profileId, tabId: 'tab-1', url })

/** A Unix time in milliseconds as Chromium's microseconds since 1601. */
const chromiumTime = (unixMs: number) => BigInt(unixMs + 11_644_473_600_000) * 1000n

function cookieRead(count: number, changedMs = 0, name = 'session') {
  return {
    cookies: Array.from({ length: count }, (_, index) => ({
      url: 'https://console.aws.amazon.com/',
      name: `${name}-${index}`,
      value: 'value',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax' as const,
    })),
    skipped: emptySkipCounts(),
    rowsSeen: count,
    newestChange: count > 0 ? chromiumTime(Date.now() + changedMs) : 0n,
  }
}

function readsCookies(count: number) {
  vi.mocked(readBrowserCookies).mockResolvedValue(cookieRead(count))
}

/** Holds the next call of `mock` open until the test releases it with a value. */
function hold<T>(mock: { mockImplementationOnce: (fn: () => Promise<T>) => unknown }) {
  let release: ((value: T) => void) | undefined
  mock.mockImplementationOnce(
    () =>
      new Promise<T>((resolve) => {
        release = resolve
      })
  )
  return {
    started: () => release !== undefined,
    release: (value: T) => release?.(value),
  }
}

/** Runs a bring-back to completion, through every wait for the browser to save. */
async function bringBack(scopeId: string) {
  const broughtBack = bringSignInBack(scopeId)
  await vi.runAllTimersAsync()
  return broughtBack
}

beforeEach(() => {
  vi.useRealTimers()
  vi.mocked(listAllBrowserProfiles).mockResolvedValue([PROFILE])
  vi.mocked(openInBrowserProfile).mockResolvedValue()
  readsCookies(2)
  clearSignIns()
})

describe('continueSignIn', () => {
  it('opens the exact page in the chosen profile and remembers it for the chat', async () => {
    await expect(continueSignIn('chat-a', request())).resolves.toEqual({
      pending: { site: 'amazon.com', browserLabel: 'Chrome', broughtBack: false },
    })
    expect(openInBrowserProfile).toHaveBeenCalledWith(CHROME, 'Profile 2', SIGN_IN_URL)
    expect(getPendingSignIn('chat-a')).toEqual({
      site: 'amazon.com',
      browserLabel: 'Chrome',
      broughtBack: false,
    })
    expect(getPendingSignIn('chat-b')).toBeNull()
  })

  it.each([
    ['plain http', 'http://example.com/login'],
    ['a local file', 'file:///etc/passwd'],
    ['script', 'javascript:alert(1)'],
    ['embedded credentials', 'https://user:secret@example.com/'],
    ['garbage', 'not a url'],
  ])('refuses %s without launching anything', async (_label, url) => {
    await expect(continueSignIn('chat-a', request(url))).resolves.toEqual({
      error: 'unsupported-page',
    })
    expect(openInBrowserProfile).not.toHaveBeenCalled()
  })

  it('refuses a profile it cannot bring a sign-in back from', async () => {
    await expect(
      continueSignIn('chat-a', request(SIGN_IN_URL, 'chrome:Profile 9'))
    ).resolves.toEqual({ error: 'chrome-not-found' })
    vi.mocked(listAllBrowserProfiles).mockResolvedValue([{ ...PROFILE, cookiesPath: null }])
    await expect(continueSignIn('chat-a', request())).resolves.toEqual({
      error: 'chrome-not-found',
    })
    expect(openInBrowserProfile).not.toHaveBeenCalled()
  })

  it('remembers nothing when the browser will not launch', async () => {
    vi.mocked(openInBrowserProfile).mockRejectedValue(new Error('Unable to find application'))

    await expect(continueSignIn('chat-a', request())).resolves.toEqual({ error: 'launch-failed' })
    expect(getPendingSignIn('chat-a')).toBeNull()
  })
})

describe('bringSignInBack', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('imports what the profile has for the site at once, and stays pending', async () => {
    await continueSignIn('chat-a', request())

    // No timers run: a profile that already has the site is never waited on.
    await expect(bringSignInBack('chat-a')).resolves.toEqual({
      result: { cookiesImported: 2, cookiesSkipped: 0, retired: false },
      handoff: expect.objectContaining({ tabId: 'tab-1', url: SIGN_IN_URL }),
      scopeId: 'chat-a',
    })
    expect(readBrowserCookies).toHaveBeenCalledOnce()
    expect(readBrowserCookies).toHaveBeenCalledWith(
      '/chrome/Profile 2/Cookies',
      expect.any(Buffer),
      { scope: { domain: 'amazon.com', exact: false } }
    )
    expect(listAllBrowserProfiles).toHaveBeenCalledOnce()
    expect(getPendingSignIn('chat-a')).toEqual({
      site: 'amazon.com',
      browserLabel: 'Chrome',
      broughtBack: true,
    })
    await expect(bringSignInBack('chat-a')).resolves.toMatchObject({
      result: { cookiesImported: 2 },
    })
  })

  it('reads again until the browser saves the sign-in, with one Keychain read', async () => {
    await continueSignIn('chat-a', request())
    vi.mocked(readBrowserCookies)
      .mockResolvedValueOnce(cookieRead(0))
      .mockResolvedValueOnce(cookieRead(0))

    await expect(bringBack('chat-a')).resolves.toMatchObject({
      result: { cookiesImported: 2, retired: false },
    })
    expect(readBrowserCookies).toHaveBeenCalledTimes(3)
    expect(readSafeStoragePassword).toHaveBeenCalledOnce()
  })

  it('gives up after its window when the site never appears', async () => {
    await continueSignIn('chat-a', request())
    readsCookies(0)

    await expect(bringBack('chat-a')).resolves.toMatchObject({
      result: { cookiesImported: 0, cookiesSkipped: 0, retired: false },
      scopeId: 'chat-a',
    })
    // A read at once, then one every 3 s through the 30 s window.
    expect(readBrowserCookies).toHaveBeenCalledTimes(11)
    expect(getPendingSignIn('chat-a')).toMatchObject({ broughtBack: false })
  })

  it('starts the window only once the Keychain prompt is answered', async () => {
    await continueSignIn('chat-a', request())
    readsCookies(0)
    vi.mocked(readSafeStoragePassword).mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve('safe-storage-password'), 60_000))
    )

    await bringBack('chat-a')
    expect(readBrowserCookies).toHaveBeenCalledTimes(11)
  })

  it('writes nothing once the handoff is cancelled during the Keychain prompt', async () => {
    await continueSignIn('chat-a', request())
    const keychain = hold<string | null>(vi.mocked(readSafeStoragePassword))
    const broughtBack = bringSignInBack('chat-a')
    await vi.waitFor(() => expect(keychain.started()).toBe(true))
    cancelSignIn('chat-a')
    keychain.release('safe-storage-password')

    await expect(broughtBack).resolves.toMatchObject({
      result: { cookiesImported: 0, retired: true },
      scopeId: undefined,
    })
    expect(importAgentCookies).not.toHaveBeenCalled()
  })

  it('writes nothing once the handoff is cancelled during the read', async () => {
    await continueSignIn('chat-a', request())
    const read = hold(vi.mocked(readBrowserCookies))
    const broughtBack = bringSignInBack('chat-a')
    await vi.waitFor(() => expect(read.started()).toBe(true))
    cancelSignIn('chat-a')
    read.release(cookieRead(2))

    await expect(broughtBack).resolves.toMatchObject({ result: { retired: true } })
    expect(importAgentCookies).not.toHaveBeenCalled()
  })

  it('stops waiting once the handoff is cancelled', async () => {
    await continueSignIn('chat-a', request())
    readsCookies(0)

    const broughtBack = bringSignInBack('chat-a')
    await vi.waitFor(() => expect(readBrowserCookies).toHaveBeenCalledOnce())
    cancelSignIn('chat-a')
    await vi.runAllTimersAsync()

    await expect(broughtBack).resolves.toMatchObject({ result: { retired: true } })
    expect(readBrowserCookies).toHaveBeenCalledOnce()
  })

  it('follows the chat to its saved id when it migrates mid-import', async () => {
    await continueSignIn('pending:new-chat', request())
    const read = hold(vi.mocked(readBrowserCookies))
    const broughtBack = bringSignInBack('pending:new-chat')
    await vi.waitFor(() => expect(read.started()).toBe(true))
    migrateSignIn('pending:new-chat', 'chat-a')
    read.release(cookieRead(2))

    await expect(broughtBack).resolves.toMatchObject({
      result: { cookiesImported: 2, retired: false },
      scopeId: 'chat-a',
    })
    expect(getPendingSignIn('chat-a')).toMatchObject({ broughtBack: true })
  })

  describe('a browser that opens the page in whichever profile is in front', () => {
    const chosen = profile(ARC, 'Default')
    const front = profile(ARC, 'Profile 3')

    beforeEach(async () => {
      vi.mocked(listAllBrowserProfiles).mockResolvedValue([
        profile(CHROME, 'Default'),
        front,
        chosen,
      ])
      await expect(continueSignIn('chat-a', request(SIGN_IN_URL, chosen.id))).resolves.toEqual({
        pending: { site: 'amazon.com', browserLabel: 'Arc', broughtBack: false },
      })
      expect(openInBrowserProfile).toHaveBeenCalledWith(ARC, 'Default', SIGN_IN_URL)
    })

    it('imports from the profile that changed the site last', async () => {
      vi.mocked(readBrowserCookies).mockImplementation(async (path) =>
        path === front.cookiesPath
          ? cookieRead(1, 1_000, 'signed-in')
          : cookieRead(2, -60_000, 'consent')
      )

      await expect(bringBack('chat-a')).resolves.toMatchObject({
        result: { cookiesImported: 1 },
      })
      expect(
        vi
          .mocked(readBrowserCookies)
          .mock.calls.map(([path]) => path)
          .sort()
      ).toEqual(['/arc/Default/Cookies', '/arc/Profile 3/Cookies'])
      expect(importAgentCookies).toHaveBeenCalledWith([
        expect.objectContaining({ name: 'signed-in-0' }),
      ])
      expect(readSafeStoragePassword).toHaveBeenCalledOnce()
    })

    it('still finds the sign-in when another profile will not read', async () => {
      vi.mocked(readBrowserCookies).mockImplementation(async (path) => {
        if (path === chosen.cookiesPath) throw new ImportFailure('profile-unreadable', 'locked')
        return cookieRead(1, 1_000, 'signed-in')
      })

      await expect(bringBack('chat-a')).resolves.toMatchObject({
        result: { cookiesImported: 1, retired: false },
      })
    })

    it('reports why when no profile will read', async () => {
      vi.mocked(readBrowserCookies).mockRejectedValue(
        new ImportFailure('unsupported-schema', 'unknown table')
      )

      await expect(bringBack('chat-a')).resolves.toMatchObject({
        result: { cookiesImported: 0, error: 'unsupported-schema', retired: false },
      })
      expect(importAgentCookies).not.toHaveBeenCalled()
    })
  })

  it('keeps a newer handoff that replaced the one being brought back', async () => {
    await continueSignIn('chat-a', request())
    const read = hold(vi.mocked(readBrowserCookies))
    const broughtBack = bringSignInBack('chat-a')
    await vi.waitFor(() => expect(read.started()).toBe(true))
    await continueSignIn('chat-a', request('https://accounts.google.com/signin'))
    read.release(cookieRead(2))

    await expect(broughtBack).resolves.toMatchObject({
      result: { cookiesImported: 0, retired: true },
      scopeId: undefined,
    })
    expect(getPendingSignIn('chat-a')).toEqual({
      site: 'google.com',
      browserLabel: 'Chrome',
      broughtBack: false,
    })
  })

  it('answers only to the chat that started the handoff', async () => {
    await continueSignIn('chat-a', request())

    await expect(bringSignInBack('chat-b')).resolves.toEqual({
      result: { cookiesImported: 0, cookiesSkipped: 0, error: 'unknown', retired: false },
    })
    expect(readBrowserCookies).not.toHaveBeenCalled()
  })

  it('has nothing to bring back once the user cancels', async () => {
    await continueSignIn('chat-a', request())
    cancelSignIn('chat-a')

    await expect(bringSignInBack('chat-a')).resolves.toMatchObject({ result: { error: 'unknown' } })
    expect(readBrowserCookies).not.toHaveBeenCalled()
  })
})

describe('a handoff retired or moved while its browser launches', () => {
  it('records nothing once a cancel lands mid-launch', async () => {
    const release = holdLaunch()
    const continuing = continueSignIn('chat-a', request())
    await vi.waitFor(() => expect(openInBrowserProfile).toHaveBeenCalled())
    cancelSignIn('chat-a')
    release()

    await expect(continuing).resolves.toEqual({})
    expect(getPendingSignIn('chat-a')).toBeNull()
  })

  it('lets a newer continue win over an older launch that finishes later', async () => {
    const release = holdLaunch()
    const older = continueSignIn('chat-a', request())
    await vi.waitFor(() => expect(openInBrowserProfile).toHaveBeenCalled())
    await continueSignIn('chat-a', request('https://accounts.google.com/signin'))
    release()

    await expect(older).resolves.toEqual({})
    expect(getPendingSignIn('chat-a')).toEqual({
      site: 'google.com',
      browserLabel: 'Chrome',
      broughtBack: false,
    })
  })

  it('follows a provisional chat to its saved id, mid-launch or after', async () => {
    const release = holdLaunch()
    const continuing = continueSignIn('pending:new-chat', request())
    await vi.waitFor(() => expect(openInBrowserProfile).toHaveBeenCalled())
    migrateSignIn('pending:new-chat', 'chat-a')
    release()
    await continuing

    expect(getPendingSignIn('chat-a')).toMatchObject({ site: 'amazon.com' })
    expect(getPendingSignIn('pending:new-chat')).toBeNull()
    migrateSignIn('chat-a', 'chat-b')
    await expect(bringSignInBack('chat-b')).resolves.toMatchObject({
      result: { cookiesImported: 2 },
    })
  })

  it('forgets every handoff on account teardown, including one still launching', async () => {
    await continueSignIn('chat-a', request())
    const release = holdLaunch()
    const continuing = continueSignIn('chat-b', request())
    await vi.waitFor(() => expect(openInBrowserProfile).toHaveBeenCalledTimes(2))
    clearSignIns()
    release()

    await expect(continuing).resolves.toEqual({})
    expect(getPendingSignIn('chat-a')).toBeNull()
    expect(getPendingSignIn('chat-b')).toBeNull()
  })
})
