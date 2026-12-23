import type { Server } from 'node:http'
import { createServer } from 'node:http'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import type { BrowserWindow } from 'electron'
import { APP_ENTRY_ROUTE } from '@/main/app-routes'
import { showShellDialog } from '@/main/dialogs'
import type { LoginHandoffIntent } from '@/main/navigation'
import type { EventRecorder } from '@/main/observability'
import { bringWindowToFront } from '@/main/shell-window'

const logger = createLogger('DesktopHandoff')

const TOKEN_PATTERN = /^[A-Za-z0-9_.-]{8,512}$/
const STATE_PATTERN = /^[A-Za-z0-9_-]{16,256}$/
const STATE_LENGTH = 32
const REDEEM_PATH = '/api/auth/one-time-token/verify'
const CALLBACK_PATH = '/auth/callback'
const CONNECT_CALLBACK_PATH = '/connect/callback'
/** OAuth providerIds are kebab-case service slugs (e.g. "google-email"). */
const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/
/** OAuth error codes forwarded by the connect complete page. */
const ERROR_SLUG_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
// Measured from begin() (when the browser opens) so it comfortably covers a
// full interactive login — email/OTP round-trips or OAuth consent — not just
// the redirect back. Bounds how long the loopback listener and the CSRF state
// stay valid.
const HANDOFF_TTL_MS = 30 * 60 * 1000

/**
 * Where the browser lands once the loopback has taken the callback. Redirecting
 * to a real app page — rather than serving HTML from here — keeps the closing
 * screen on Sim's design system instead of a page hand-rolled in the main
 * process. Purely informational: the handoff has already completed by then.
 */
const DONE_PATH = '/desktop/done'

type HandoffKind = 'login' | 'connect'

export interface HandoffCallback {
  token: string
  state: string
}

interface ConnectHandoffCallback {
  state: string
  error?: string
  credentialId?: string
}

export interface HandoffCallbacks {
  onLogin: (callback: HandoffCallback) => void
  onConnect: (callback: ConnectHandoffCallback) => void
}

export interface HandoffManagerDeps {
  origin: () => string
  openExternal: (url: string) => Promise<boolean>
  events: EventRecorder
  /**
   * The account the app is signed in as, used to pin an OAuth connect to it.
   * See {@link HandoffManager.beginConnect}.
   */
  currentUserId: () => Promise<string | null>
  now?: () => number
}

/** Optional scope a chip-initiated connect carries into /desktop/connect. */
interface ConnectScope {
  sourceRequestId?: string
  workspaceId?: string
  credentialId?: string
  draftId?: string
  chatAttemptId?: string
}

/** The validated sign-in intent a consumed login handoff hands back. */
interface LoginScope {
  returnPath?: string
}

export interface HandoffManager {
  begin(intent?: LoginHandoffIntent): Promise<boolean>
  beginConnect(providerId: string, scope?: ConnectScope): Promise<boolean>
  consumeLogin(state: string): LoginScope | null
  consumeConnect(state: string): ConnectScope | null
  prepareSourceConnect(): string
  cancelSourceConnect(requestId: string): boolean
  clear(): void
}

/**
 * Owns the system-browser handoffs — login and OAuth connect. The only
 * callback channel is a one-shot 127.0.0.1 loopback server (RFC 8252 §7.3) —
 * no OS scheme registration, works identically in dev and packaged builds.
 * Because the app is always running when the browser redirects back (it
 * started the loopback), the pending state lives in memory: single-flight,
 * single-use, constant-time compared, TTL-bounded. Starting a new handoff of
 * either kind supersedes the previous pending one.
 */
export function createHandoffManager(
  deps: HandoffManagerDeps,
  callbacks: HandoffCallbacks
): HandoffManager {
  const now = deps.now ?? Date.now
  let flowRevision = 0
  let preparedSource: { requestId: string; expiresAt: number } | null = null
  let loopbackServer: Server | null = null
  let loopbackTimer: NodeJS.Timeout | undefined
  let pending: {
    state: string
    createdAt: number
    kind: HandoffKind
    connectScope?: ConnectScope
    returnPath?: string
  } | null = null

  const stopLoopback = () => {
    clearTimeout(loopbackTimer)
    loopbackTimer = undefined
    if (loopbackServer) {
      loopbackServer.close()
      loopbackServer = null
    }
  }

  /**
   * The loopback route table: each hand-back kind declares its path, the
   * "return to the app" page, and a parser that validates the query params
   * and returns the callback dispatch (or null → 400). Adding a handoff kind
   * is one new row.
   */
  interface LoopbackRoute {
    kind: HandoffKind
    parse: (url: URL) => { state: string; dispatch: () => void } | null
  }
  const routes: Record<string, LoopbackRoute> = {
    [CALLBACK_PATH]: {
      kind: 'login',
      parse: (url) => {
        const token = url.searchParams.get('token') ?? ''
        const state = url.searchParams.get('state') ?? ''
        if (!TOKEN_PATTERN.test(token) || !STATE_PATTERN.test(state)) {
          return null
        }
        return { state, dispatch: () => callbacks.onLogin({ token, state }) }
      },
    },
    [CONNECT_CALLBACK_PATH]: {
      kind: 'connect',
      parse: (url) => {
        const state = url.searchParams.get('state') ?? ''
        const error = url.searchParams.get('error')
        const credentialId = url.searchParams.get('credentialId')
        if (
          !STATE_PATTERN.test(state) ||
          (error !== null && !ERROR_SLUG_PATTERN.test(error)) ||
          (credentialId !== null && !/^[A-Za-z0-9_-]{1,128}$/.test(credentialId))
        ) {
          return null
        }
        return {
          state,
          dispatch: () =>
            callbacks.onConnect({
              state,
              ...(error !== null ? { error } : {}),
              ...(credentialId ? { credentialId } : {}),
            }),
        }
      },
    },
  }

  /**
   * Non-consuming state check, so a caller that does not know the state cannot
   * shut the loopback down. The authoritative single-use consume still happens
   * in the callback.
   */
  const matchesPending = (state: string): boolean =>
    pending !== null &&
    now() - pending.createdAt <= HANDOFF_TTL_MS &&
    safeCompare(pending.state, state)

  /**
   * The listener is reachable by any local process, and by any web page the
   * user has open via a no-CORS GET. Requiring a loopback Host blocks the
   * DNS-rebinding shape, where an attacker's hostname resolves to 127.0.0.1.
   */
  const isLoopbackHost = (host: string | undefined): boolean => {
    const hostname = (host ?? '').replace(/:\d+$/, '')
    return hostname === '127.0.0.1' || hostname === 'localhost'
  }

  const startLoopback = async (): Promise<number | undefined> => {
    stopLoopback()
    const server = createServer((request, response) => {
      if (!isLoopbackHost(request.headers.host)) {
        response.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden')
        return
      }
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const route = request.method === 'GET' ? routes[url.pathname] : undefined
      if (!route) {
        response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found')
        return
      }
      const callback = route.parse(url)
      if (!callback) {
        response.writeHead(400, { 'Content-Type': 'text/plain' }).end('Invalid request')
        return
      }
      // Check the state BEFORE tearing anything down. Previously any request
      // with a well-formed state killed this one-shot server, so a local
      // process — or any page the user had open — could cancel a sign-in it
      // could not otherwise touch. A superseded or expired tab gets the
      // "start again from the app" page instead of a bare error.
      const done = new URL(DONE_PATH, deps.origin())
      if (!matchesPending(callback.state)) {
        done.searchParams.set('kind', 'stale')
        response.writeHead(302, { Location: done.toString() }).end()
        return
      }
      done.searchParams.set('kind', route.kind === 'login' ? 'auth' : 'connect')
      response.writeHead(302, { Location: done.toString() }).end()
      stopLoopback()
      callback.dispatch()
    })
    loopbackServer = server
    try {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        server.once('error', rejectPromise)
        server.listen(0, '127.0.0.1', () => resolvePromise())
      })
    } catch (error) {
      logger.error('Could not start the loopback server', { error })
      if (loopbackServer === server) loopbackServer = null
      return undefined
    }
    if (loopbackServer !== server) {
      server.close()
      return undefined
    }
    loopbackTimer = setTimeout(stopLoopback, HANDOFF_TTL_MS)
    const address = server.address()
    return typeof address === 'object' && address ? address.port : undefined
  }

  const clear = () => {
    flowRevision++
    preparedSource = null
    stopLoopback()
    pending = null
  }

  const consumePending = (state: string, kind: HandoffKind): NonNullable<typeof pending> | null => {
    if (!pending || pending.kind !== kind) return null
    if (now() - pending.createdAt > HANDOFF_TTL_MS) {
      clear()
      return null
    }
    if (!safeCompare(pending.state, state)) return null
    const consumed = pending
    clear()
    return consumed
  }

  const beginFlow = async (
    kind: HandoffKind,
    landingPath: string,
    params: Record<string, string>,
    scope: { connectScope?: ConnectScope; returnPath?: string } = {}
  ): Promise<boolean> => {
    const { connectScope, returnPath } = scope
    if (pending?.connectScope?.sourceRequestId)
      callbacks.onConnect({ state: pending.state, error: 'superseded' })
    const revision = ++flowRevision
    const state = generateShortId(STATE_LENGTH)
    // startLoopback() already tore down any prior server; if this bind fails,
    // clear the now-orphaned pending so a superseded flow can't linger as a
    // dangling entry pointing at a server that no longer exists.
    const port = await startLoopback()
    if (revision !== flowRevision) return false
    if (!port) {
      clear()
      return false
    }
    preparedSource = null
    pending = {
      state,
      createdAt: now(),
      kind,
      ...(connectScope ? { connectScope: { ...connectScope } } : {}),
      ...(returnPath ? { returnPath } : {}),
    }
    if (connectScope?.sourceRequestId) {
      clearTimeout(loopbackTimer)
      loopbackTimer = setTimeout(() => {
        if (pending?.state !== state) return
        callbacks.onConnect({ state, error: 'expired' })
        clear()
      }, 10 * 60_000)
    }
    const landing = new URL(landingPath, deps.origin())
    for (const [key, value] of Object.entries(params)) {
      landing.searchParams.set(key, value)
    }
    landing.searchParams.set('state', state)
    landing.searchParams.set('port', String(port))
    deps.events.record(kind === 'login' ? 'handoff_started' : 'connect_handoff_started')
    const opened = await deps.openExternal(landing.toString())
    if (!opened && pending?.state === state) {
      clear()
    }
    return opened
  }

  return {
    begin(intent: LoginHandoffIntent = {}) {
      return beginFlow(
        'login',
        '/desktop/auth',
        {
          ...(intent.provider ? { provider: intent.provider } : {}),
          ...(intent.email ? { email: intent.email } : {}),
        },
        intent.returnPath ? { returnPath: intent.returnPath } : {}
      )
    },
    async beginConnect(providerId: string, scope: ConnectScope = {}) {
      if (!PROVIDER_ID_PATTERN.test(providerId)) {
        logger.warn('Rejected connect handoff for invalid providerId')
        return false
      }
      // The whole OAuth flow runs in the browser, under whatever account the
      // browser is signed into — which is no longer guaranteed to be this app's
      // account. Pin the flow to the app's user so a mismatch is refused instead
      // of quietly attaching the credential to the wrong account. Omitted when
      // unknown (offline, signed out): the page then falls back to its normal
      // login redirect rather than blocking a connect on a failed probe.
      if (
        scope.sourceRequestId &&
        (preparedSource?.requestId !== scope.sourceRequestId || preparedSource.expiresAt <= now())
      )
        return false
      const revision = ++flowRevision
      const userId = await deps.currentUserId()
      if (
        revision !== flowRevision ||
        (scope.sourceRequestId && (!userId || preparedSource?.requestId !== scope.sourceRequestId))
      )
        return false
      return beginFlow(
        'connect',
        '/desktop/connect',
        {
          provider: providerId,
          ...(userId ? { user: userId } : {}),
          ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
          ...(scope.credentialId ? { credentialId: scope.credentialId } : {}),
          ...(scope.draftId ? { draftId: scope.draftId } : {}),
          ...(scope.sourceRequestId ? { sourceRequestId: scope.sourceRequestId } : {}),
        },
        { connectScope: scope }
      )
    },
    consumeLogin(state: string) {
      const consumed = consumePending(state, 'login')
      if (!consumed) return null
      return consumed.returnPath ? { returnPath: consumed.returnPath } : {}
    },
    consumeConnect(state: string) {
      const consumed = consumePending(state, 'connect')
      return consumed ? { ...(consumed.connectScope ?? {}) } : null
    },
    prepareSourceConnect() {
      if (pending?.connectScope?.sourceRequestId)
        callbacks.onConnect({ state: pending.state, error: 'superseded' })
      clear()
      const requestId = generateShortId(32)
      preparedSource = { requestId, expiresAt: now() + 10 * 60_000 }
      return requestId
    },
    cancelSourceConnect(requestId: string) {
      if (preparedSource?.requestId === requestId) {
        clear()
        return true
      }
      if (pending?.connectScope?.sourceRequestId !== requestId) return false
      callbacks.onConnect({ state: pending.state, error: 'cancelled' })
      clear()
      return true
    },
    clear,
  }
}

/** Outcome of a token redeem. `status` is the verify endpoint's HTTP status,
 * or 0 for a network/exec error, or -1 when the window was unavailable. */
const REDEEM_OK_STATUS = 200
const REDEEM_NETWORK_ERROR = 0
const REDEEM_WINDOW_UNAVAILABLE = -1

/**
 * Builds the renderer-side script that redeems a one-time token. Running it in
 * the app-origin renderer makes the request genuinely same-origin, so
 * better-auth's trustedOrigins/CSRF checks pass and the Set-Cookie lands in the
 * app partition. Resolves to the HTTP status (or 0 on a network error) so a
 * failure surfaces the real cause — 403 = untrusted origin, 400 = bad/expired
 * token, 0 = unreachable.
 */
function buildRedeemScript(token: string): string {
  const body = JSON.stringify(JSON.stringify({ token }))
  return `(async () => {
  try {
    const response = await fetch('${REDEEM_PATH}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: ${body},
    })
    return response.status
  } catch {
    return ${REDEEM_NETWORK_ERROR}
  }
})()`
}

/**
 * Redeems a one-time token from the app-partition renderer and returns the
 * verify endpoint's HTTP status (200 on success). If the window is currently
 * off-origin (offline page, in-window IdP flow) it first loads the login page
 * so the redeem fetch is same-origin.
 */
async function redeemToken(win: BrowserWindow, origin: string, token: string): Promise<number> {
  if (win.isDestroyed()) {
    return REDEEM_WINDOW_UNAVAILABLE
  }
  const contents = win.webContents
  if (!contents.getURL().startsWith(`${origin}/`)) {
    try {
      await win.loadURL(`${origin}/login`)
    } catch {
      return REDEEM_WINDOW_UNAVAILABLE
    }
  }
  try {
    const status = await contents.executeJavaScript(buildRedeemScript(token), true)
    return typeof status === 'number' ? status : REDEEM_NETWORK_ERROR
  } catch (error) {
    logger.error('Token redeem failed', { error })
    return REDEEM_NETWORK_ERROR
  }
}

export interface AuthFlowDeps {
  handoff: HandoffManager
  origin: () => string
  events: EventRecorder
  ensureMainWindow: () => Promise<BrowserWindow>
}

export interface AuthFlow {
  beginLoginHandoff(intent?: LoginHandoffIntent): Promise<void>
  handleCallback(callback: HandoffCallback): Promise<void>
}

/**
 * Orchestrates the login handoff: opening the system browser, consuming the
 * loopback callback, redeeming the token, and navigating to the app entry. A
 * failed or expired callback never leaves a partial session — the window lands
 * back on /login.
 */
export function createAuthFlow(deps: AuthFlowDeps): AuthFlow {
  /**
   * The main window, or null when one cannot be obtained.
   *
   * Both entry points below are dispatched fire-and-forget from index.ts, and
   * the wired `ensureMainWindow` throws when no window can be created or
   * restored — which is reachable if the user closed the window while signing
   * in through their browser. With no global `unhandledRejection` handler in
   * main, letting that escape turned it into an unhandled rejection raised from
   * the loopback callback. Recorded rather than swallowed: a sign-in that
   * cannot present itself is exactly what the event log is for.
   */
  const resolveWindow = async (reason: string): Promise<BrowserWindow | null> => {
    try {
      return await deps.ensureMainWindow()
    } catch (error) {
      const message = getErrorMessage(error, 'Main window unavailable')
      deps.events.record('handoff_redeem_fail', { reason, error: message })
      logger.error('No window available for the sign-in handoff', { reason, error: message })
      return null
    }
  }

  const failInWindow = async (win: BrowserWindow, reason: string, status?: number) => {
    deps.events.record(
      'handoff_redeem_fail',
      status === undefined ? { reason } : { reason, status }
    )
    void showShellDialog(win, {
      type: 'error',
      message: 'Sign-in failed',
      detail: 'The sign-in could not be completed. Try signing in again.',
    })
    try {
      await win.loadURL(`${deps.origin()}/login`)
    } catch {}
  }

  return {
    async beginLoginHandoff(intent?: LoginHandoffIntent) {
      const opened = await deps.handoff.begin(intent)
      if (!opened) {
        const win = await resolveWindow('begin_window')
        if (!win) return
        void showShellDialog(win, {
          type: 'error',
          message: "Couldn't start sign-in",
          detail: 'Sim could not open your browser to sign in. Try again.',
        })
      }
    },
    async handleCallback(callback: HandoffCallback) {
      const win = await resolveWindow('callback_window')
      if (!win) return
      const login = deps.handoff.consumeLogin(callback.state)
      if (!login) {
        await failInWindow(win, 'state')
        return
      }
      const origin = deps.origin()
      const status = await redeemToken(win, origin, callback.token)
      if (status !== REDEEM_OK_STATUS) {
        await failInWindow(win, 'redeem', status)
        return
      }
      deps.events.record('handoff_redeem_ok')
      try {
        await win.loadURL(`${origin}${login.returnPath ?? APP_ENTRY_ROUTE}`)
      } catch {}
      bringWindowToFront(win)
    },
  }
}

/** Outcome pushed to the renderer when an OAuth connect handoff finishes. */
interface ConnectHandoffResult {
  ok: boolean
  error?: string
  sourceRequestId?: string
  credentialId?: string
  /** Exact Mothership chat attempt, or null for ordinary integration flows. */
  chatAttemptId: string | null
}

export interface ConnectFlowDeps {
  handoff: HandoffManager
  events: EventRecorder
  focusMainWindow: () => void
  notifyRenderer: (result: ConnectHandoffResult) => void
}

export interface ConnectFlow {
  beginConnectHandoff(providerId: string, scope?: ConnectScope): Promise<boolean>
  handleCallback(callback: ConnectHandoffCallback): void
}

/**
 * Orchestrates the OAuth connect handoff: the whole OAuth flow — initiation,
 * consent, callback — runs in the system browser (better-auth binds state to
 * the initiating user agent's cookies, so the flow cannot be split between
 * app and browser). The browser's /desktop/connect/complete page bounces to
 * the loopback; this flow then refocuses the app and notifies the renderer,
 * which refreshes its credential caches and shows the standard connected
 * toast.
 */
export function createConnectFlow(deps: ConnectFlowDeps): ConnectFlow {
  return {
    async beginConnectHandoff(providerId: string, scope?: ConnectScope) {
      const opened = await deps.handoff.beginConnect(providerId, scope)
      if (!opened) {
        deps.events.record('connect_handoff_open_fail')
      }
      return opened
    },
    handleCallback(callback: ConnectHandoffCallback) {
      const scope = deps.handoff.consumeConnect(callback.state)
      if (!scope) {
        deps.events.record('connect_handoff_state_fail')
        return
      }
      if (callback.error === undefined) {
        deps.events.record('connect_handoff_ok')
        deps.focusMainWindow()
        deps.notifyRenderer({
          ok: true,
          chatAttemptId: scope.chatAttemptId ?? null,
          ...(scope.sourceRequestId
            ? {
                sourceRequestId: scope.sourceRequestId,
                ...(callback.credentialId ? { credentialId: callback.credentialId } : {}),
              }
            : {}),
        })
        return
      }
      deps.events.record('connect_handoff_error', { error: callback.error })
      if (!['cancelled', 'superseded', 'expired'].includes(callback.error)) deps.focusMainWindow()
      deps.notifyRenderer({
        ok: false,
        error: callback.error,
        chatAttemptId: scope.chatAttemptId ?? null,
        ...(scope.sourceRequestId ? { sourceRequestId: scope.sourceRequestId } : {}),
      })
    },
  }
}
