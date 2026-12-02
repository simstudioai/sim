import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_SOURCES, type BrowserSource } from '@/main/browser-import/browser-sources'
import type { BrowserProfile } from '@/main/browser-import/types'
import { emptySkipCounts } from '@/main/browser-import/types'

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
  let release: (() => void) | undefined
  vi.mocked(openInBrowserProfile).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  return () => release?.()
}

const ARC = BROWSER_SOURCES.find(({ id }) => id === 'arc') as BrowserSource
const PROFILE: BrowserProfile = {
  id: 'arc:Profile 2',
  directory: 'Profile 2',
  label: 'Work',
  source: ARC,
  cookiesPath: '/arc/Profile 2/Cookies',
  loginDataPaths: [],
  faviconsPath: null,
  historyPath: null,
}
const SIGN_IN_URL =
  'https://signin.aws.amazon.com/oauth?redirect_uri=https%3A%2F%2Fconsole.aws.amazon.com'
const request = (url = SIGN_IN_URL, profileId = PROFILE.id) => ({ profileId, tabId: 'tab-1', url })

function readsCookies(count: number) {
  vi.mocked(readBrowserCookies).mockResolvedValue({
    cookies: Array.from({ length: count }, (_, index) => ({
      url: 'https://console.aws.amazon.com/',
      name: `session-${index}`,
      value: 'value',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax' as const,
    })),
    skipped: emptySkipCounts(),
    rowsSeen: count,
  })
}

beforeEach(() => {
  vi.mocked(listAllBrowserProfiles).mockResolvedValue([PROFILE])
  vi.mocked(openInBrowserProfile).mockResolvedValue()
  readsCookies(2)
  clearSignIns()
})

describe('continueSignIn', () => {
  it('opens the exact page in the chosen profile and remembers it for the chat', async () => {
    await expect(continueSignIn('chat-a', request())).resolves.toEqual({
      pending: { site: 'amazon.com', browserLabel: 'Arc' },
    })
    expect(openInBrowserProfile).toHaveBeenCalledWith(
      'company.thebrowser.Browser',
      'Profile 2',
      SIGN_IN_URL
    )
    expect(getPendingSignIn('chat-a')).toEqual({ site: 'amazon.com', browserLabel: 'Arc' })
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
  it('imports only the handed-off site from that profile, without rescanning profiles', async () => {
    await continueSignIn('chat-a', request())

    await expect(bringSignInBack('chat-a')).resolves.toEqual({
      result: { cookiesImported: 2, cookiesSkipped: 0 },
      handoff: expect.objectContaining({ tabId: 'tab-1', url: SIGN_IN_URL }),
      current: true,
    })
    expect(readBrowserCookies).toHaveBeenCalledWith('/arc/Profile 2/Cookies', expect.any(Buffer), {
      scope: { domain: 'amazon.com', exact: false },
    })
    expect(listAllBrowserProfiles).toHaveBeenCalledOnce()
    expect(getPendingSignIn('chat-a')).toBeNull()
  })

  it('keeps the handoff pending when nothing came back, so the user can retry', async () => {
    vi.useFakeTimers()
    try {
      await continueSignIn('chat-a', request())
      readsCookies(0)

      const broughtBack = bringSignInBack('chat-a')
      await vi.runAllTimersAsync()
      await expect(broughtBack).resolves.toMatchObject({
        result: { cookiesImported: 0, cookiesSkipped: 0 },
      })
      expect(getPendingSignIn('chat-a')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('looks once more after a short wait, since browsers save a new sign-in late', async () => {
    vi.useFakeTimers()
    try {
      await continueSignIn('chat-a', request())
      vi.mocked(readBrowserCookies).mockResolvedValueOnce({
        cookies: [],
        skipped: emptySkipCounts(),
        rowsSeen: 0,
      })

      const broughtBack = bringSignInBack('chat-a')
      await vi.runAllTimersAsync()

      await expect(broughtBack).resolves.toMatchObject({ result: { cookiesImported: 2 } })
      expect(readBrowserCookies).toHaveBeenCalledTimes(2)
      // The second look reuses the key: no second Keychain prompt.
      expect(readSafeStoragePassword).toHaveBeenCalledOnce()
      expect(getPendingSignIn('chat-a')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not look again when the cookies were found but could not be stored', async () => {
    await continueSignIn('chat-a', request())
    vi.mocked(importAgentCookies).mockResolvedValueOnce({ imported: 0, failed: 2 })

    await expect(bringSignInBack('chat-a')).resolves.toMatchObject({
      result: { cookiesImported: 0, cookiesSkipped: 2 },
    })
    expect(readBrowserCookies).toHaveBeenCalledOnce()
  })

  it('does not look again once the handoff is cancelled during the wait', async () => {
    vi.useFakeTimers()
    try {
      await continueSignIn('chat-a', request())
      readsCookies(0)

      const broughtBack = bringSignInBack('chat-a')
      await vi.waitFor(() => expect(readBrowserCookies).toHaveBeenCalledOnce())
      cancelSignIn('chat-a')
      await vi.runAllTimersAsync()

      await expect(broughtBack).resolves.toMatchObject({ current: false })
      expect(readBrowserCookies).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a newer handoff that replaced the one being brought back', async () => {
    await continueSignIn('chat-a', request())
    const signedIn = await vi.mocked(readBrowserCookies).getMockImplementation()?.(
      '',
      Buffer.alloc(0)
    )
    let finishRead: (() => void) | undefined
    vi.mocked(readBrowserCookies).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = () => signedIn && resolve(signedIn)
        })
    )
    const broughtBack = bringSignInBack('chat-a')
    await vi.waitFor(() => expect(finishRead).toBeTypeOf('function'))
    await continueSignIn('chat-a', request('https://accounts.google.com/signin'))
    finishRead?.()
    await expect(broughtBack).resolves.toMatchObject({
      result: { cookiesImported: 2 },
      current: false,
    })

    expect(getPendingSignIn('chat-a')).toEqual({ site: 'google.com', browserLabel: 'Arc' })
  })

  it('answers only to the chat that started the handoff', async () => {
    await continueSignIn('chat-a', request())

    await expect(bringSignInBack('chat-b')).resolves.toEqual({
      result: { cookiesImported: 0, cookiesSkipped: 0, error: 'unknown' },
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
    expect(getPendingSignIn('chat-a')).toEqual({ site: 'google.com', browserLabel: 'Arc' })
  })

  it('follows a provisional chat to its saved id, mid-launch or after', async () => {
    const release = holdLaunch()
    const continuing = continueSignIn('pending:new-chat', request())
    await vi.waitFor(() => expect(openInBrowserProfile).toHaveBeenCalled())
    migrateSignIn('pending:new-chat', 'chat-a')
    release()
    await continuing

    expect(getPendingSignIn('chat-a')).toEqual({ site: 'amazon.com', browserLabel: 'Arc' })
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
