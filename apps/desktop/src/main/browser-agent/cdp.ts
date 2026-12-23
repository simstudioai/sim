/**
 * CDP instrumentation for agent tabs via `webContents.debugger`: auto-handles
 * the page states that would otherwise wedge automation (JS dialogs),
 * captures screenshots that work even while the view is hidden,
 * and dispatches TRUSTED input (key events, text insertion). Trusted input
 * goes through Blink's real input pipeline — unlike synthetic DOM
 * `KeyboardEvent`s, it triggers default actions (select-all, deletion, caret
 * movement, character insertion) and is honored by code editors. The user
 * sees and drives the real embedded page, so there is no screencast.
 */
import type { BrowserTheme } from '@sim/browser-protocol'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { NativeImage, WebContents, WebFrameMain } from 'electron'
import { withinWindow } from '@/main/input-activity'

const logger = createLogger('BrowserAgentCdp')

const PROTOCOL_VERSION = '1.3'
// Must settle comfortably before the driver's 20s tool watchdog. The CDP
// promise itself is not cancellable, but timing out here lets the caller send
// a release/key-up cleanup before the serialized tool queue is released.
const INPUT_COMMAND_TIMEOUT_MS = 5_000

export interface PageDialog {
  type: string
  message: string
  handled: boolean
  accepted: boolean
}

/** How an agent action asked its JavaScript dialogs to be answered. Electron removes prompt(). */
export interface DialogResponse {
  accept: boolean
}

export interface CdpCallbacks {
  /** A JS dialog was handled; the driver surfaces it to the model. */
  onDialog: (dialog: PageDialog) => void
  /** The running action's requested answer; defaults to declining the dialog. */
  dialogResponse: () => DialogResponse | null
  /** Leaves a visible user-owned alert or confirm to Electron's native dialog. */
  claimUserDialog: () => boolean
  /** The dialog ended through a user answer, a CDP answer, or page teardown. */
  onDialogClosed: () => void
  /** True when the user, not the shell, decides this beforeunload. */
  claimUserLeave: () => boolean
}

/** Per-tab callbacks, so a background tab's events reach ITS driver, not the
 * most-recently-instrumented tab's. */
const callbacksByContents = new WeakMap<WebContents, CdpCallbacks>()
/** Pages whose dialog CDP reported opening and Electron has not yet shown a native sheet for. */
const awaitingSheet = new WeakSet<WebContents>()
/** Pages whose current dialog was answered before Electron opened its native sheet for it. */
const answeredBeforeSheet = new WeakSet<WebContents>()
/** Contents already instrumented (attach survives for the tab's lifetime). */
const instrumented = new WeakSet<WebContents>()
/** Tracks trusted input currently being dispatched by the agent itself. */
const agentInputDepthByContents = new WeakMap<WebContents, number>()
/** Flattened CDP child-target sessions keyed by their protocol frame/target id. */
const childSessionsByContents = new WeakMap<WebContents, Map<string, string>>()
const FRAME_WORLD_NAME = 'sim-browser-agent'
/** Pages the user has pinch-zoomed since the agent last reset their scale. */
const pinchZoomedContents = new WeakSet<WebContents>()

const AUTO_ATTACH_PARAMS = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
}

async function send<T = unknown>(
  contents: WebContents,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string
): Promise<T> {
  return (await (sessionId
    ? contents.debugger.sendCommand(method, params, sessionId)
    : contents.debugger.sendCommand(method, params))) as T
}

/** Told where the agent points and when it types, before the page gets its input or script. */
interface AgentInputObserver {
  pointer: (contents: WebContents, x: number, y: number, press: boolean) => void
  typing: (contents: WebContents) => void
}
let inputObserver: AgentInputObserver | null = null

export function observeAgentInput(observer: AgentInputObserver): void {
  inputObserver = observer
}

/** What the user is shown must never cost the agent its action. */
function tellInputObserver(tell: (observer: AgentInputObserver) => void): void {
  try {
    if (inputObserver) tell(inputObserver)
  } catch (error) {
    logger.warn('Agent input observer failed', { error: getErrorMessage(error) })
  }
}

function notifyInputObserver(
  contents: WebContents,
  method: string,
  { type, x, y }: Record<string, unknown>
): void {
  if (method === 'Input.dispatchKeyEvent' || method === 'Input.insertText')
    notifyAgentTyping(contents)
  else if (type !== 'mouseReleased' && typeof x === 'number' && typeof y === 'number')
    notifyAgentPointer(contents, { x, y }, type === 'mousePressed')
}

/** Tells the observer where the agent acts, for an action it takes by script rather than input. */
export function notifyAgentPointer(
  contents: WebContents,
  { x, y }: ViewportPoint,
  press: boolean
): void {
  tellInputObserver((observer) => observer.pointer(contents, x, y, press))
}

/** Tells the observer the agent enters text, for text it sets by script rather than types. */
export function notifyAgentTyping(contents: WebContents): void {
  tellInputObserver((observer) => observer.typing(contents))
}

async function sendInput(
  contents: WebContents,
  method: string,
  params: Record<string, unknown>
): Promise<void> {
  notifyInputObserver(contents, method, params)
  agentInputDepthByContents.set(contents, (agentInputDepthByContents.get(contents) ?? 0) + 1)
  let timer: NodeJS.Timeout | undefined
  let expired = false
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true
      reject(new Error(`${method} did not acknowledge input within 5 seconds`))
    }, INPUT_COMMAND_TIMEOUT_MS)
  })
  try {
    await Promise.race([
      // Input that outlived its deadline must never reach the page after the failure is reported.
      undoPinchZoom(contents).then(() => (expired ? undefined : send(contents, method, params))),
      timeout,
    ])
  } finally {
    clearTimeout(timer)
    const nextDepth = (agentInputDepthByContents.get(contents) ?? 1) - 1
    if (nextDepth > 0) agentInputDepthByContents.set(contents, nextDepth)
    else agentInputDepthByContents.delete(contents)
  }
}

/**
 * Undoes a user's pinch zoom before the agent looks or acts. The agent measures in
 * layout-viewport coordinates, which a magnified visual viewport would offset from where its
 * clicks land, and its screenshots would show only the magnified part. Only a page pinched since
 * the last reset pays for the command.
 */
async function undoPinchZoom(contents: WebContents): Promise<void> {
  if (!pinchZoomedContents.has(contents)) return
  try {
    await send(contents, 'Emulation.resetPageScaleFactor')
    pinchZoomedContents.delete(contents)
  } catch {}
}

/** Distinguishes user input from CDP input when Electron mirrors it as an event. */
export function isDispatchingAgentInput(contents: WebContents): boolean {
  return (agentInputDepthByContents.get(contents) ?? 0) > 0
}

/** Idempotently instruments a tab's WebContents. */
export async function ensureInstrumented(contents: WebContents, cb: CdpCallbacks): Promise<void> {
  callbacksByContents.set(contents, cb)

  if (!contents.debugger.isAttached()) {
    contents.debugger.attach(PROTOCOL_VERSION)
  }
  if (!instrumented.has(contents)) {
    instrumented.add(contents)
    childSessionsByContents.set(contents, new Map())
    contents.on('input-event', (_event, input) => {
      if (input.type.startsWith('gesturePinch')) pinchZoomedContents.add(contents)
    })
    contents.debugger.on('message', (_event, method, params, sessionId) => {
      handleDebuggerEvent(
        contents,
        method,
        params as Record<string, unknown>,
        typeof sessionId === 'string' ? sessionId : undefined
      )
    })
    // Electron's own `-run-dialog` listener opens the sheet synchronously and was added first.
    const electronEvents: NodeJS.EventEmitter = contents
    electronEvents.on('-run-dialog', () => {
      awaitingSheet.delete(contents)
      if (answeredBeforeSheet.delete(contents)) closeAnsweredNativeDialogs(contents)
    })
  }

  // These commands are idempotent and intentionally retried. If the first
  // setup attempt loses its acknowledgement while the debugger stays
  // attached, treating the installed event listener as proof of successful
  // configuration leaves every later child-frame action permanently blind.
  await Promise.all([
    send(contents, 'Page.enable'),
    send(contents, 'Target.setAutoAttach', AUTO_ATTACH_PARAMS),
  ])
}

/**
 * Mirrors Sim's theme into the page's `prefers-color-scheme` media query.
 * `system` removes the per-tab override so Chromium continues following the OS.
 */
export async function setColorScheme(contents: WebContents, theme: BrowserTheme): Promise<void> {
  await send(contents, 'Emulation.setEmulatedMedia', {
    features: theme === 'system' ? [] : [{ name: 'prefers-color-scheme', value: theme }],
  })
}

/**
 * Whether the top-level page listens for `beforeunload`, read the way DevTools lists
 * listeners: without running any page code or firing the event.
 */
export async function hasBeforeUnloadListener(contents: WebContents): Promise<boolean> {
  const objectGroup = 'sim-before-unload-probe'
  try {
    const { result } = await send<{ result: { objectId?: string } }>(contents, 'Runtime.evaluate', {
      expression: 'window',
      objectGroup,
    })
    if (!result.objectId) return true
    const { listeners } = await send<{ listeners: Array<{ type: string }> }>(
      contents,
      'DOMDebugger.getEventListeners',
      { objectId: result.objectId }
    )
    return listeners.some((listener) => listener.type === 'beforeunload')
  } finally {
    void send(contents, 'Runtime.releaseObjectGroup', { objectGroup }).catch(() => {})
  }
}

/**
 * Whether the top-level page keeps anything in `sessionStorage`, read from an isolated
 * world so page code cannot answer. Anything but a plain `false` counts as yes. Storage
 * held by cross-origin frames or earlier history entries is not asked about.
 */
export async function hasSessionStorage(contents: WebContents): Promise<boolean> {
  const answer = await evaluateInIsolatedFrame(
    contents,
    contents.mainFrame,
    'sessionStorage.length > 0'
  )
  return answer !== false
}

/** Live drag-interception state while a dragPointer call is in flight. */
interface DragInterception {
  intercepted: boolean
  data: Record<string, unknown> | null
}
const dragInterceptionsByContents = new WeakMap<WebContents, DragInterception>()

function handleDebuggerEvent(
  contents: WebContents,
  method: string,
  params: Record<string, unknown>,
  parentSessionId?: string
): void {
  if (method === 'Input.dragIntercepted') {
    const interception = dragInterceptionsByContents.get(contents)
    if (interception) {
      interception.intercepted = true
      const data = params.data
      interception.data =
        data && typeof data === 'object' ? (data as Record<string, unknown>) : null
    }
    return
  }
  if (method === 'Target.attachedToTarget') {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
    const targetInfo = params.targetInfo
    const targetId =
      targetInfo && typeof targetInfo === 'object' && 'targetId' in targetInfo
        ? String(targetInfo.targetId || '')
        : ''
    if (sessionId && targetId) {
      childSessionsByContents.get(contents)?.set(targetId, sessionId)
      // Site isolation can nest out-of-process frames. Auto-attach from the
      // child session as well so every descendant remains eligible.
      void send(contents, 'Target.setAutoAttach', AUTO_ATTACH_PARAMS, sessionId).catch(() => {})
    }
    return
  }
  if (method === 'Target.detachedFromTarget') {
    const targetId = typeof params.targetId === 'string' ? params.targetId : ''
    const detachedSession = typeof params.sessionId === 'string' ? params.sessionId : ''
    const sessions = childSessionsByContents.get(contents)
    if (targetId) sessions?.delete(targetId)
    if (detachedSession && sessions) {
      for (const [id, sessionId] of sessions) {
        if (sessionId === detachedSession) sessions.delete(id)
      }
    }
    return
  }
  const callbacks = callbacksByContents.get(contents)
  if (method === 'Page.javascriptDialogClosed') {
    closeAnsweredNativeDialogs(contents)
    if (awaitingSheet.delete(contents)) answeredBeforeSheet.add(contents)
    callbacks?.onDialogClosed()
    return
  }
  if (method === 'Page.javascriptDialogOpening') {
    answeredBeforeSheet.delete(contents)
    const type = String(params.type ?? 'dialog')
    // Electron shows beforeunload without `-run-dialog`, so only the other dialogs await a sheet.
    if (type === 'beforeunload') awaitingSheet.delete(contents)
    else awaitingSheet.add(contents)
    const rawMessage = String(params.message ?? '')
    const message = truncateAtCodePoint(rawMessage, 500, '')
    const requested = callbacks?.dialogResponse() ?? null
    if (!requested && (type === 'alert' || type === 'confirm') && callbacks?.claimUserDialog()) {
      return
    }
    if (type === 'beforeunload' && callbacks?.claimUserLeave()) {
      // The user's Leave replays the navigation; this unload stays cancelled.
      void answerDialog(contents, { accept: false }, parentSessionId)
      return
    }
    const accept = type === 'beforeunload' || requested?.accept === true
    void answerDialog(contents, { accept }, parentSessionId).then((handled) => {
      if (!handled) logger.warn('Could not handle page dialog', { type })
      else if (!withinWindow(lastDialogLogAt.get(contents) ?? 0, DIALOG_LOG_INTERVAL_MS)) {
        lastDialogLogAt.set(contents, Date.now())
        logger.info('Handled page dialog', { type, accept })
      }
      callbacks?.onDialog({ type, message, handled, accepted: handled && accept })
    })
    return
  }
}

/** A page answering alerts in a loop logs one line a second, not one per alert. */
const DIALOG_LOG_INTERVAL_MS = 1_000
const lastDialogLogAt = new WeakMap<WebContents, number>()

/**
 * Electron shows a native sheet for every alert and confirm, and an answer sent over CDP resolves
 * the page's call without closing it: the sheet stayed on the Sim window, holding its keyboard
 * focus, until the page navigated. This closes it the way Electron does on navigation. Chromium
 * reports the close inside the answer, before the page runs again, so every sheet still open on
 * this page belongs to an answered dialog. Chromium tells CDP about a dialog before Electron opens
 * its sheet, so an answer given right away lands first; `-run-dialog` then closes that sheet.
 */
function closeAnsweredNativeDialogs(contents: WebContents): void {
  if (contents.isDestroyed() || contents.emit('-cancel-dialogs')) return
  logger.warn('Electron no longer handles -cancel-dialogs; answered page dialogs stay on screen')
}

async function answerDialog(
  contents: WebContents,
  answer: { accept: boolean },
  parentSessionId: string | undefined
): Promise<boolean> {
  try {
    await send(contents, 'Page.handleJavaScriptDialog', answer, parentSessionId)
    return true
  } catch {
    // Some Chromium builds surface an OOPIF's tab-modal dialog on its
    // flattened session but accept the answer only on the root target.
    if (!parentSessionId) return false
    try {
      await send(contents, 'Page.handleJavaScriptDialog', answer)
      return true
    } catch {
      return false
    }
  }
}

interface ProtocolFrame {
  id: string
  parentId?: string
  name?: string
  url?: string
  securityOrigin?: string
}

interface ProtocolFrameTree {
  frame: ProtocolFrame
  childFrames?: ProtocolFrameTree[]
}

function frameMatches(candidate: ProtocolFrame, frame: WebFrameMain): boolean {
  if (candidate.url && frame.url) return candidate.url === frame.url
  if (candidate.name && frame.name) return candidate.name === frame.name
  return Boolean(
    candidate.securityOrigin &&
    frame.origin &&
    frame.origin !== 'null' &&
    candidate.securityOrigin === frame.origin
  )
}

function sameWebFrame(left: WebFrameMain, right: WebFrameMain): boolean {
  if (left === right) return true
  if (Number.isSafeInteger(left.frameTreeNodeId) && Number.isSafeInteger(right.frameTreeNodeId)) {
    return left.frameTreeNodeId === right.frameTreeNodeId
  }
  if (
    Number.isSafeInteger(left.processId) &&
    Number.isSafeInteger(right.processId) &&
    Number.isSafeInteger(left.routingId) &&
    Number.isSafeInteger(right.routingId)
  ) {
    return left.processId === right.processId && left.routingId === right.routingId
  }
  return false
}

function locateProtocolFrame(
  root: ProtocolFrameTree,
  target: WebFrameMain,
  ordered = true
): ProtocolFrame | null {
  const path: WebFrameMain[] = []
  for (let current: WebFrameMain | null = target; current?.parent; current = current.parent) {
    path.push(current)
  }
  path.reverse()

  let tree = root
  let electronParent = target.top ?? target
  // `target.top` is the main frame. For mocks/edge cases where it is absent,
  // reconstruct it by walking parents.
  while (electronParent.parent) electronParent = electronParent.parent
  for (const frame of path) {
    const children = tree.childFrames ?? []
    /** A partial tree cannot distinguish an omitted sibling with the same URL. */
    if (children.length !== electronParent.frames.length) return null
    const siblingIndex = electronParent.frames.findIndex((candidate) =>
      sameWebFrame(candidate, frame)
    )
    const indexed = siblingIndex >= 0 ? children[siblingIndex] : undefined
    if (ordered && indexed && frameMatches(indexed.frame, frame)) {
      tree = indexed
    } else {
      const matches = children.filter((candidate) => frameMatches(candidate.frame, frame))
      if (matches.length !== 1) return null
      tree = matches[0]
    }
    electronParent = frame
  }
  return tree.frame
}

async function isolatedFrameContext(
  contents: WebContents,
  frame: WebFrameMain
): Promise<{ contextId: number; sessionId?: string }> {
  const { frameTree } = await send<{ frameTree?: ProtocolFrameTree }>(contents, 'Page.getFrameTree')
  if (!frameTree) throw new Error('Chromium did not return a frame tree')
  let protocolFrame = locateProtocolFrame(frameTree, frame)
  if (!protocolFrame) {
    /** Chromium omits out-of-process frames from the root target's tree. */
    const childSessions = [...(childSessionsByContents.get(contents)?.values() ?? [])]
    const results = await Promise.allSettled(
      childSessions.map(async (sessionId) => {
        const result = await send<{ frameTree?: ProtocolFrameTree }>(
          contents,
          'Page.getFrameTree',
          undefined,
          sessionId
        )
        return result.frameTree
      })
    )
    const trees = results.flatMap((result) =>
      result.status === 'fulfilled' && result.value ? [result.value] : []
    )
    const nodes = new Map<string, ProtocolFrameTree>()
    const visit = (tree: ProtocolFrameTree) => {
      nodes.set(tree.frame.id, tree)
      tree.childFrames?.forEach(visit)
    }
    visit(frameTree)
    for (const tree of trees) if (tree) visit(tree)
    for (const tree of trees) {
      const parent = tree?.frame.parentId ? nodes.get(tree.frame.parentId) : undefined
      if (!tree || !parent) continue
      parent.childFrames ??= []
      if (!parent.childFrames.some((child) => child.frame.id === tree.frame.id))
        parent.childFrames.push(tree)
    }
    /** Target attachment order is not DOM order; ambiguous siblings must not be guessed. */
    protocolFrame = locateProtocolFrame(frameTree, frame, false)
  }
  if (!protocolFrame) throw new Error('Could not map the Electron frame to Chromium')

  const childSession = childSessionsByContents.get(contents)?.get(protocolFrame.id)
  const sessionCandidates = childSession ? [childSession, undefined] : [undefined]
  let contextId: number | undefined
  let selectedSession: string | undefined
  let lastError: unknown
  for (const sessionId of sessionCandidates) {
    try {
      const created = await send<{ executionContextId?: number }>(
        contents,
        'Page.createIsolatedWorld',
        {
          frameId: protocolFrame.id,
          worldName: FRAME_WORLD_NAME,
          grantUniveralAccess: false,
        },
        sessionId
      )
      if (typeof created.executionContextId !== 'number') {
        throw new Error('Chromium did not return an isolated execution context')
      }
      contextId = created.executionContextId
      selectedSession = sessionId
      break
    } catch (error) {
      lastError = error
    }
  }
  if (contextId === undefined) {
    throw lastError instanceof Error ? lastError : new Error('Could not create an isolated world')
  }
  return { contextId, sessionId: selectedSession }
}

/**
 * The message a page-side exception carries to the model. Chromium's description of a thrown
 * `Error` is its stack (`Error: message` then `    at …` frames of Sim's own injected functions),
 * which tells the model nothing it can act on, so only the message is kept.
 */
function pageExceptionMessage(
  details: { text?: string; exception?: { description?: string } },
  fallback: string
): string {
  const description = details.exception?.description
  if (!description) return details.text || fallback
  const [message] = description.split(/\n\s+at /, 1)
  return message.replace(/^Error: /, '').trim() || fallback
}

/**
 * Executes code in a persistent isolated world belonging to one frame.
 * WebFrameMain.executeJavaScript runs in the untrusted page's main world,
 * where the page can replace the ref registry and built-ins between tools.
 */
export async function evaluateInIsolatedFrame(
  contents: WebContents,
  frame: WebFrameMain,
  expression: string,
  userGesture = false
): Promise<unknown> {
  const { contextId, sessionId } = await isolatedFrameContext(contents, frame)
  const evaluation = await send<{
    result?: { type?: string; value?: unknown; unserializableValue?: string }
    exceptionDetails?: { text?: string; exception?: { description?: string } }
  }>(
    contents,
    'Runtime.evaluate',
    {
      expression,
      contextId,
      returnByValue: true,
      awaitPromise: true,
      userGesture,
    },
    sessionId
  )
  if (evaluation.exceptionDetails) {
    throw new Error(pageExceptionMessage(evaluation.exceptionDetails, 'Frame evaluation failed'))
  }
  if (!evaluation.result) throw new Error('Chromium returned no frame evaluation result')
  if ('value' in evaluation.result) return evaluation.result.value
  if (evaluation.result.type === 'undefined') return undefined
  throw new Error(
    `Frame evaluation returned unsupported value ${evaluation.result.unserializableValue || evaluation.result.type || ''}`.trim()
  )
}

/**
 * Longest edge of a captured frame, in pixels. The image is sent to the model
 * as a base64 image block, so its encoded size is charged against the tool
 * result budget — an unbounded capture on a retina display is several hundred
 * kilobytes and buys no legibility the model can use.
 */
const MAX_SCREENSHOT_EDGE = 1024
const SCREENSHOT_QUALITY = 70
const UNSCALED_SCREENSHOT_QUALITY = 90
const SCREENSHOT_CAPTURE_TIMEOUT_MS = 5_000
/** Native surface copies cannot be cancelled; never accumulate them on a stalled tab. */
const pendingScreenshotCaptures = new WeakSet<WebContents>()
const activeScreenshotCaptures = new WeakSet<WebContents>()

class ScreenshotCaptureTimeoutError extends Error {}

interface CdpViewport {
  clientWidth: number
  clientHeight: number
  pageX?: number
  pageY?: number
}

interface ScreenshotViewportMetrics extends ScreenshotSize {
  pageX: number | null
  pageY: number | null
  unit: 'css' | 'device'
}

interface ScreenshotSize {
  width: number
  height: number
}

export interface ScreenshotCapture {
  dataUrl: string
  scale: number
  viewport: ScreenshotSize | null
  imageSize: ScreenshotSize
  clip?: ScreenshotClip
}

export interface ScreenshotClip {
  x: number
  y: number
  width: number
  height: number
}

function screenshotViewportMetrics(
  metrics: {
    cssLayoutViewport?: CdpViewport
    layoutViewport?: CdpViewport
  } | null
): ScreenshotViewportMetrics | null {
  const viewport = metrics?.cssLayoutViewport ?? metrics?.layoutViewport
  const width = viewport?.clientWidth ?? 0
  const height = viewport?.clientHeight ?? 0
  if (width <= 0 || height <= 0) return null
  const pageX = viewport?.pageX
  const pageY = viewport?.pageY
  const hasPagePosition = pageX !== undefined || pageY !== undefined
  if (
    hasPagePosition &&
    (pageX === undefined ||
      pageY === undefined ||
      !Number.isFinite(pageX) ||
      !Number.isFinite(pageY))
  ) {
    return null
  }
  return {
    width,
    height,
    pageX: pageX ?? null,
    pageY: pageY ?? null,
    unit: metrics?.cssLayoutViewport ? 'css' : 'device',
  }
}

function sameScreenshotViewport(
  before: ScreenshotViewportMetrics | null,
  after: ScreenshotViewportMetrics | null
): boolean {
  if (!before || !after) return false
  return (
    before.unit === after.unit &&
    before.width === after.width &&
    before.height === after.height &&
    before.pageX === after.pageX &&
    before.pageY === after.pageY
  )
}

async function captureNativeViewportImage(
  contents: WebContents,
  signal?: AbortSignal
): Promise<NativeImage> {
  signal?.throwIfAborted()
  if (contents.isDestroyed()) throw new Error('The screenshot tab was closed')
  pendingScreenshotCaptures.add(contents)
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort = () => {}
  let onDestroyed = () => {}
  try {
    const interrupted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error('Screenshot capture was cancelled'))
      onDestroyed = () => reject(new Error('The screenshot tab was closed'))
      signal?.addEventListener('abort', onAbort, { once: true })
      contents.once('destroyed', onDestroyed)
      timer = setTimeout(
        () =>
          reject(
            new ScreenshotCaptureTimeoutError('Screenshot pixel capture timed out after 5 seconds')
          ),
        SCREENSHOT_CAPTURE_TIMEOUT_MS
      )
    })
    const capture = (async () => {
      try {
        return await contents.capturePage(undefined, { stayHidden: true })
      } finally {
        pendingScreenshotCaptures.delete(contents)
      }
    })()
    return await Promise.race([capture, interrupted])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    contents.removeListener('destroyed', onDestroyed)
  }
}

/** Observes one complete frame; unlike a native surface copy, this wait can be cancelled. */
async function captureViewportFrame(
  contents: WebContents,
  signal?: AbortSignal
): Promise<NativeImage> {
  signal?.throwIfAborted()
  if (contents.isDestroyed()) throw new Error('The screenshot tab was closed')
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort = () => {}
  let onDestroyed = () => {}
  let subscribed = false
  try {
    return await new Promise<NativeImage>((resolve, reject) => {
      onAbort = () => reject(new Error('Screenshot capture was cancelled'))
      onDestroyed = () => reject(new Error('The screenshot tab was closed'))
      signal?.addEventListener('abort', onAbort, { once: true })
      contents.once('destroyed', onDestroyed)
      timer = setTimeout(
        () => reject(new Error('Screenshot frame capture timed out after 5 seconds')),
        SCREENSHOT_CAPTURE_TIMEOUT_MS
      )
      subscribed = true
      contents.beginFrameSubscription(false, (image) => resolve(image))
      contents.invalidate()
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    contents.removeListener('destroyed', onDestroyed)
    if (subscribed && !contents.isDestroyed()) contents.endFrameSubscription()
  }
}

/** Captures pixels without reloading the page, changing geometry, or exposing a hidden window. */
async function captureViewportImage(
  contents: WebContents,
  signal?: AbortSignal
): Promise<NativeImage> {
  signal?.throwIfAborted()
  if (contents.isDestroyed()) throw new Error('The screenshot tab was closed')
  if (activeScreenshotCaptures.has(contents)) {
    throw new Error('A screenshot capture is already in progress on this tab')
  }
  activeScreenshotCaptures.add(contents)
  try {
    if (!pendingScreenshotCaptures.has(contents)) {
      try {
        return await captureNativeViewportImage(contents, signal)
      } catch (error) {
        if (!(error instanceof ScreenshotCaptureTimeoutError)) throw error
      }
    }
    return await captureViewportFrame(contents, signal)
  } finally {
    activeScreenshotCaptures.delete(contents)
  }
}

/**
 * Native viewport capture, bounded in time and resolution.
 *
 * The capture is deliberately UNCLIPPED. Chromium implements `clip` by applying
 * device-emulation parameters (viewport offset and scale) to the widget and
 * synchronizing visual properties, then restoring them. On a headless target
 * that is invisible; against the live, composited WebContentsView the Sim
 * resource panel shows, it is a real visual-properties round-trip, and the page
 * visibly rescales and snaps back — the screenshot flash. `panel.ts`'s own
 * snapshot capture refuses to scale a visible surface for the same reason.
 *
 * Bounding resolution therefore happens here instead, on the returned image.
 * Optional element crops also happen in memory. The returned clip records the
 * rounded/clamped CSS bounds. Map each image axis using those bounds and the
 * returned imageSize, since resizing can round the two dimensions differently.
 */
export async function captureScreenshot(
  contents: WebContents,
  clip?: ScreenshotClip,
  signal?: AbortSignal
): Promise<ScreenshotCapture> {
  await undoPinchZoom(contents)
  const metrics = await send<{
    cssLayoutViewport?: CdpViewport
    layoutViewport?: CdpViewport
  }>(contents, 'Page.getLayoutMetrics').catch(() => null)

  const captureViewport = screenshotViewportMetrics(metrics)
  const width = captureViewport?.width ?? 0
  const height = captureViewport?.height ?? 0
  const cssWidth = metrics?.cssLayoutViewport?.clientWidth ?? 0
  const cssHeight = metrics?.cssLayoutViewport?.clientHeight ?? 0
  const cssViewport = cssWidth > 0 && cssHeight > 0 ? { width: cssWidth, height: cssHeight } : null
  if (clip && !cssViewport) {
    throw new Error('A CSS viewport is required for element screenshot cropping')
  }
  const scale =
    width > 0 && height > 0 ? Math.min(1, MAX_SCREENSHOT_EDGE / Math.max(width, height)) : 1

  const image = await captureViewportImage(contents, signal)
  const metricsAfterCapture = await send<{
    cssLayoutViewport?: CdpViewport
    layoutViewport?: CdpViewport
  }>(contents, 'Page.getLayoutMetrics').catch(() => null)
  if (!sameScreenshotViewport(captureViewport, screenshotViewportMetrics(metricsAfterCapture))) {
    throw new Error('The page viewport changed or could not be verified during screenshot capture')
  }

  const targetWidth = Math.round(width * scale)
  const targetHeight = Math.round(height * scale)
  const size = image.isEmpty() ? { width: 0, height: 0 } : image.getSize()
  if (size.width === 0 || size.height === 0) {
    throw new Error('Screenshot pixel capture returned an empty image')
  }
  if (clip && cssViewport) {
    const xScale = size.width / cssViewport.width
    const yScale = size.height / cssViewport.height
    const cropX = Math.max(0, Math.floor(clip.x * xScale))
    const cropY = Math.max(0, Math.floor(clip.y * yScale))
    const cropRight = Math.min(size.width, Math.ceil((clip.x + clip.width) * xScale))
    const cropBottom = Math.min(size.height, Math.ceil((clip.y + clip.height) * yScale))
    if (cropRight <= cropX || cropBottom <= cropY) {
      throw new Error('The requested screenshot element is outside the current viewport')
    }
    const cropped = image.crop({
      x: cropX,
      y: cropY,
      width: cropRight - cropX,
      height: cropBottom - cropY,
    })
    const croppedSize = cropped.getSize()
    if (croppedSize.width === 0 || croppedSize.height === 0) {
      throw new Error('The requested screenshot element produced an empty crop')
    }
    const capturedClip = {
      x: cropX / xScale,
      y: cropY / yScale,
      width: croppedSize.width / xScale,
      height: croppedSize.height / yScale,
    }
    const cropScale = Math.min(
      1,
      MAX_SCREENSHOT_EDGE / Math.max(croppedSize.width, croppedSize.height)
    )
    const output =
      cropScale < 1
        ? cropped.resize({
            width: Math.round(croppedSize.width * cropScale),
            height: Math.round(croppedSize.height * cropScale),
            quality: 'good',
          })
        : cropped
    const outputSize = output.getSize()
    return {
      dataUrl: `data:image/jpeg;base64,${output.toJPEG(SCREENSHOT_QUALITY).toString('base64')}`,
      scale: outputSize.width / capturedClip.width,
      viewport: cssViewport,
      imageSize: outputSize,
      clip: capturedClip,
    }
  }
  if (size.width === targetWidth && size.height === targetHeight) {
    return {
      dataUrl: `data:image/jpeg;base64,${image.toJPEG(UNSCALED_SCREENSHOT_QUALITY).toString('base64')}`,
      scale,
      viewport: cssViewport,
      imageSize: size,
    }
  }

  const resized = image.resize({ width: targetWidth, height: targetHeight, quality: 'good' })
  return {
    dataUrl: `data:image/jpeg;base64,${resized.toJPEG(SCREENSHOT_QUALITY).toString('base64')}`,
    scale,
    viewport: cssViewport,
    imageSize: { width: targetWidth, height: targetHeight },
  }
}

/** Opaque isolated-world wrapper retaining one input and its original owner document. */
export interface FileInputHandle {
  readonly objectId: string
  readonly sessionId?: string
  readonly multiple: boolean
  readonly accept?: string
}

interface RemoteObject {
  objectId?: string
  value?: unknown
}

interface RemoteEvaluation {
  result?: RemoteObject
  exceptionDetails?: { text?: string; exception?: { description?: string; objectId?: string } }
}

interface CapturedFileInput {
  input: HTMLInputElement
  document: Document
}

/** Runs in the wrapper's isolated world; owner documents may belong to same-origin child frames. */
function inspectFileInput(
  this: CapturedFileInput,
  mode: 'metadata' | 'input' | 'files',
  fileCount: number
): unknown {
  const { input, document: capturedDocument } = this
  if (mode === 'files') {
    return {
      files: Array.from(input.files ?? [], (file) => ({ name: file.name, size: file.size })),
    }
  }
  if (!input || String(input.tagName).toUpperCase() !== 'INPUT' || input.type !== 'file') {
    throw new Error('The upload target is no longer a file input')
  }
  if (
    !input.isConnected ||
    input.ownerDocument !== capturedDocument ||
    !capturedDocument.defaultView ||
    capturedDocument.defaultView.document !== capturedDocument
  ) {
    throw new Error('The upload input or its document changed. Inspect the page before uploading.')
  }
  if (input.matches(':disabled')) throw new Error('The upload input is disabled')
  if (fileCount > 1 && !input.multiple) {
    throw new Error('The upload input no longer accepts multiple files')
  }
  return mode === 'input' ? input : { multiple: input.multiple, accept: input.accept || undefined }
}

async function releaseRemoteObject(
  contents: WebContents,
  objectId: string | undefined,
  sessionId?: string
): Promise<void> {
  if (objectId) {
    await send(contents, 'Runtime.releaseObject', { objectId }, sessionId).catch(() => {})
  }
}

async function checkedRemoteResult(
  contents: WebContents,
  evaluation: RemoteEvaluation,
  sessionId?: string
): Promise<RemoteObject> {
  if (evaluation.exceptionDetails) {
    const ids = new Set([
      evaluation.result?.objectId,
      evaluation.exceptionDetails.exception?.objectId,
    ])
    await Promise.all([...ids].map((id) => releaseRemoteObject(contents, id, sessionId)))
    throw new Error(
      pageExceptionMessage(evaluation.exceptionDetails, 'File input evaluation failed')
    )
  }
  if (!evaluation.result) throw new Error('Chromium returned no file input evaluation result')
  return evaluation.result
}

async function callFileInput(
  contents: WebContents,
  handle: Pick<FileInputHandle, 'objectId' | 'sessionId'>,
  mode: 'metadata' | 'input' | 'files',
  fileCount = 0
): Promise<RemoteObject> {
  const evaluation = await send<RemoteEvaluation>(
    contents,
    'Runtime.callFunctionOn',
    {
      objectId: handle.objectId,
      functionDeclaration: inspectFileInput.toString(),
      arguments: [{ value: mode }, { value: fileCount }],
      returnByValue: mode !== 'input',
    },
    handle.sessionId
  )
  return checkedRemoteResult(contents, evaluation, handle.sessionId)
}

/** Captures a trusted isolated-world expression's input/document wrapper without exposing a DOM marker. */
export async function resolveFileInput(
  contents: WebContents,
  frame: WebFrameMain,
  expression: string
): Promise<FileInputHandle> {
  const { contextId, sessionId } = await isolatedFrameContext(contents, frame)
  const evaluation = await send<RemoteEvaluation>(
    contents,
    'Runtime.evaluate',
    { expression, contextId, returnByValue: false, awaitPromise: true, userGesture: false },
    sessionId
  )
  const remote = await checkedRemoteResult(contents, evaluation, sessionId)
  if (!remote.objectId) throw new Error('Chromium did not retain the upload input')
  const handle = { objectId: remote.objectId, sessionId }
  try {
    const { value } = await callFileInput(contents, handle, 'metadata')
    if (
      !isRecordLike(value) ||
      typeof value.multiple !== 'boolean' ||
      (value.accept !== undefined && typeof value.accept !== 'string')
    ) {
      throw new Error('Chromium did not return valid upload input metadata')
    }
    return { ...handle, multiple: value.multiple, accept: value.accept }
  } catch (error) {
    await releaseRemoteObject(contents, handle.objectId, sessionId)
    throw error
  }
}

/** Releases the captured input/document wrapper after upload preparation or dispatch finishes. */
export async function releaseFileInput(
  contents: WebContents,
  handle: FileInputHandle
): Promise<void> {
  await releaseRemoteObject(contents, handle.objectId, handle.sessionId)
}

/**
 * Reports assignment dispatch and acknowledgement separately before reading the captured input.
 * Stopping a wait cannot revoke a CDP command, so its outcome becomes uncertain before the send.
 */
export async function setFileInputFiles(
  contents: WebContents,
  handle: FileInputHandle,
  files: readonly string[],
  signal?: AbortSignal,
  onDispatch?: (status: 'pending' | 'acknowledged') => void
): Promise<{ files: Array<{ name: string; size: number }> } | { readbackError: string }> {
  signal?.throwIfAborted()
  const input = await callFileInput(contents, handle, 'input', files.length)
  if (!input.objectId) throw new Error('Chromium did not retain the upload input node')
  try {
    signal?.throwIfAborted()
    onDispatch?.('pending')
    await send(
      contents,
      'DOM.setFileInputFiles',
      { files, objectId: input.objectId },
      handle.sessionId
    )
    onDispatch?.('acknowledged')
    try {
      const { value } = await callFileInput(contents, handle, 'files')
      if (!isRecordLike(value) || !Array.isArray(value.files)) {
        throw new Error('Chromium did not confirm the uploaded files')
      }
      const uploaded = value.files.map((file: unknown) => {
        if (
          !isRecordLike(file) ||
          typeof file.name !== 'string' ||
          typeof file.size !== 'number' ||
          !Number.isFinite(file.size) ||
          file.size < 0
        ) {
          throw new Error('Chromium did not confirm the uploaded files')
        }
        return { name: file.name, size: file.size }
      })
      return { files: uploaded }
    } catch (error) {
      return { readbackError: getErrorMessage(error) }
    }
  } finally {
    await releaseRemoteObject(contents, input.objectId, handle.sessionId)
  }
}

/** One half of a trusted key press (`Input.dispatchKeyEvent` params). */
export interface CdpKeyEvent {
  type: 'keyDown' | 'rawKeyDown' | 'keyUp'
  modifiers: number
  key: string
  code: string
  windowsVirtualKeyCode: number
  text?: string
  /** Blink editing commands to run with the event (macOS shortcut parity). */
  commands?: string[]
}

/** Dispatches one trusted key event through Blink's input pipeline. */
export async function dispatchKeyEvent(contents: WebContents, event: CdpKeyEvent): Promise<void> {
  await sendInput(contents, 'Input.dispatchKeyEvent', event as unknown as Record<string, unknown>)
}

/**
 * Clicks viewport coordinates through Chromium's trusted pointer pipeline.
 * React and other delegated event systems can distinguish these events from
 * page-created MouseEvents via `isTrusted`.
 */
export async function moveMouse(contents: WebContents, x: number, y: number): Promise<void> {
  await sendInput(contents, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
  })
}

/** A point in CSS viewport pixels. */
export interface ViewportPoint {
  x: number
  y: number
}

/** The points a pointer passes through on its way, and how long the whole movement takes. */
export interface PointerPath {
  via: ViewportPoint[]
  /** Total movement time; null keeps the default brisk pace. */
  durationMs: number | null
}

const DIRECT_PATH: PointerPath = { via: [], durationMs: null }

const DEFAULT_PATH_STEPS = 12
const DEFAULT_PATH_STEP_MS = 20
/** One display frame, so a timed movement looks continuous to animation-driven pages. */
const TIMED_PATH_STEP_MS = 16

/**
 * The moves from `from` through `path.via` to `to`, and the pause after each. A direct path
 * keeps the default 12 moves 20 ms apart. A path with via points or a duration moves one frame
 * at a time, shares the steps across segments by length, and lands exactly on every via point.
 */
function pointerPathSteps(
  from: ViewportPoint,
  path: PointerPath,
  to: ViewportPoint
): { points: ViewportPoint[]; stepDelayMs: number } {
  const lerp = (a: ViewportPoint, b: ViewportPoint, t: number): ViewportPoint => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  })
  if (path.via.length === 0 && path.durationMs === null) {
    const points: ViewportPoint[] = []
    for (let step = 1; step <= DEFAULT_PATH_STEPS; step++) {
      points.push(lerp(from, to, step / DEFAULT_PATH_STEPS))
    }
    return { points, stepDelayMs: DEFAULT_PATH_STEP_MS }
  }
  const vertices = [from, ...path.via, to]
  const durationMs = path.durationMs ?? DEFAULT_PATH_STEPS * DEFAULT_PATH_STEP_MS
  const lengths = vertices
    .slice(1)
    .map((vertex, index) => Math.hypot(vertex.x - vertices[index].x, vertex.y - vertices[index].y))
  const totalLength = lengths.reduce((sum, length) => sum + length, 0)
  const totalSteps = Math.max(lengths.length, Math.round(durationMs / TIMED_PATH_STEP_MS))
  const points: ViewportPoint[] = []
  lengths.forEach((length, index) => {
    const share = totalLength > 0 ? length / totalLength : 1 / lengths.length
    const segmentSteps = Math.max(1, Math.round(totalSteps * share))
    for (let step = 1; step <= segmentSteps; step++) {
      points.push(lerp(vertices[index], vertices[index + 1], step / segmentSteps))
    }
  })
  return { points, stepDelayMs: durationMs / points.length }
}

/**
 * Moves the pointer with no button pressed through `path.via` to `to`, starting from the first
 * via point (or `to` itself for a direct move), for hover effects that follow the cursor.
 */
export async function movePointer(
  contents: WebContents,
  path: PointerPath,
  to: ViewportPoint,
  signal?: AbortSignal
): Promise<void> {
  const [start, ...rest] = [...path.via, to]
  signal?.throwIfAborted()
  await moveMouse(contents, start.x, start.y)
  if (rest.length === 0) return
  const { points, stepDelayMs } = pointerPathSteps(
    start,
    { via: rest.slice(0, -1), durationMs: path.durationMs },
    to
  )
  for (const point of points) {
    await interruptibleSleep(stepDelayMs, signal)
    signal?.throwIfAborted()
    await moveMouse(contents, point.x, point.y)
  }
}

/** One trusted click gesture: which button, how many presses, and held modifiers. */
export interface PointerClick {
  button: 'left' | 'right' | 'middle'
  clickCount: 1 | 2 | 3
  /** CDP modifier bitmask (Alt=1, Ctrl=2, Meta=4, Shift=8). */
  modifiers: number
  /** How long the button stays down before release; press-and-hold controls need it. */
  holdMs: number
}

export const PRIMARY_CLICK: PointerClick = {
  button: 'left',
  clickCount: 1,
  modifiers: 0,
  holdMs: 0,
}

const BUTTON_MASKS: Record<PointerClick['button'], number> = { left: 1, right: 2, middle: 4 }
const agentContextClicks = new WeakMap<WebContents, number>()
const AGENT_CONTEXT_CLICK_WINDOW_MS = 1000

/** Consumes the single context menu echo expected from an agent right-click. */
export function consumeAgentContextMenu(contents: WebContents): boolean {
  const at = agentContextClicks.get(contents)
  agentContextClicks.delete(contents)
  if (at === undefined) return false
  const elapsed = Date.now() - at
  return elapsed >= 0 && elapsed < AGENT_CONTEXT_CLICK_WINDOW_MS
}

/** A real user gesture supersedes an agent click whose page prevented its native menu. */
export function clearAgentContextMenu(contents: WebContents): void {
  agentContextClicks.delete(contents)
}

/**
 * The final release of a click was sent to a live tab, and the tab closed as that release was
 * rejected: the release was in flight when the tab closed. Whether it reached the page is
 * unknown, so this proves neither delivery nor failure, only that the click must not be repeated.
 */
export class TabClosedOnReleaseError extends Error {
  constructor() {
    super('The tab closed while the click release was in flight.')
    this.name = 'TabClosedOnReleaseError'
  }
}

/**
 * Whether a tab whose command was just rejected is closing. Chromium detaches the debugger and
 * rejects in-flight commands as a tab closes itself (`window.close()` in a click handler), a few
 * milliseconds before Electron destroys the WebContents, so a detached debugger on a live tab
 * waits for that destruction rather than reading the tab as open.
 */
async function isTabClosing(contents: WebContents, signal?: AbortSignal): Promise<boolean> {
  if (contents.isDestroyed()) return true
  if (contents.debugger.isAttached() || signal?.aborted) return false
  return new Promise<boolean>((resolve) => {
    const settle = (closing: boolean) => {
      clearTimeout(timer)
      contents.removeListener('destroyed', destroyed)
      signal?.removeEventListener('abort', aborted)
      resolve(closing)
    }
    const destroyed = () => settle(true)
    const aborted = () => settle(contents.isDestroyed())
    const timer = setTimeout(() => settle(contents.isDestroyed()), INPUT_COMMAND_TIMEOUT_MS)
    contents.once('destroyed', destroyed)
    signal?.addEventListener('abort', aborted, { once: true })
  })
}

/**
 * Clicks at viewport coordinates. An already-aborted `signal` rejects before any input is sent.
 * During a press-and-hold it ends the hold early: the click rejects with the abort reason and the
 * button is released at once, so a cancelled or timed-out click cannot stay held into the next
 * action. That release can still activate the control under the pointer. While a failed release
 * waits to learn whether its tab is closing, an abort ends that wait with the abort reason too.
 */
export async function clickAt(
  contents: WebContents,
  x: number,
  y: number,
  moveBeforePress = true,
  click: PointerClick = PRIMARY_CLICK,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  if (moveBeforePress) await moveMouse(contents, x, y)
  signal?.throwIfAborted()
  const { button, clickCount, modifiers, holdMs } = click
  const buttons = BUTTON_MASKS[button]
  let pressed = false
  try {
    // Set before awaiting: CDP can deliver the press and then lose/reject the
    // response (navigation/process swap). In that ambiguous case a release is
    // safer than leaving Blink's pointer state stuck down.
    pressed = true
    // A multi-click is a sequence of press/release pairs with an increasing
    // clickCount — Blink synthesizes dblclick from the pair whose count is 2.
    for (let count = 1; count <= clickCount; count++) {
      if (button === 'right') agentContextClicks.set(contents, Date.now())
      await sendInput(contents, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button,
        buttons,
        modifiers,
        clickCount: count,
      })
      if (holdMs > 0) {
        await interruptibleSleep(holdMs, signal)
        // Windows opens the context menu on release, after the hold; renew a marker a
        // press-time menu has not already consumed.
        if (button === 'right' && agentContextClicks.has(contents)) {
          agentContextClicks.set(contents, Date.now())
        }
        signal?.throwIfAborted()
      }
      const finalReleaseToLiveTab = count === clickCount && !contents.isDestroyed()
      try {
        await sendInput(contents, 'Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button,
          buttons: 0,
          modifiers,
          clickCount: count,
        })
      } catch (error) {
        if (finalReleaseToLiveTab && (await isTabClosing(contents, signal)))
          throw new TabClosedOnReleaseError()
        signal?.throwIfAborted()
        throw error
      }
    }
    pressed = false
  } finally {
    if (pressed && !contents.isDestroyed()) {
      // Best-effort cleanup only. The driver deliberately does not retry a
      // synthetic click after a partial native dispatch: pointerdown handlers
      // may already have acted, and a retry can double-submit.
      await sendInput(contents, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button,
        buttons: 0,
        modifiers,
        clickCount: 1,
      }).catch(() => {})
    }
  }
}

/**
 * Drags the pointer from one viewport point to another through the trusted
 * pipeline: press, a threshold-crossing nudge, interpolated moves with the
 * button held, a settle hold over the target, then release or drop.
 *
 * Two drag models are covered by the one call. Pointer-sensor libraries
 * (dnd-kit, react-beautiful-dnd, canvas apps) treat the held-button move
 * sequence exactly like a human drag. Native HTML5 `draggable="true"`
 * sources instead START a Blink drag session on the press+move — with
 * `Input.setInterceptDrags` enabled, Chromium reports it as
 * `Input.dragIntercepted` and the remaining movement is delivered as trusted
 * `Input.dispatchDragEvent` dragEnter/dragOver events ending in a `drop`
 * (the technique Playwright uses). Both paths are trusted input.
 */
export async function dragPointer(
  contents: WebContents,
  from: ViewportPoint,
  to: ViewportPoint,
  path: PointerPath = DIRECT_PATH,
  signal?: AbortSignal
): Promise<{ nativeDragIntercepted: boolean }> {
  signal?.throwIfAborted()
  const { points, stepDelayMs } = pointerPathSteps(from, path, to)
  const interception: DragInterception = { intercepted: false, data: null }
  dragInterceptionsByContents.set(contents, interception)
  let interceptEnabled = false
  try {
    await send(contents, 'Input.setInterceptDrags', { enabled: true })
    interceptEnabled = true
  } catch {
    // Chromium without drag interception: the pointer-only path still works
    // for pointer-sensor drags; native HTML5 sources will report no effect.
  }
  await moveMouse(contents, from.x, from.y)
  let pressed = false
  let dragEnterSent = false
  const dragMove = async (x: number, y: number) => {
    if (interception.intercepted && interception.data) {
      await sendInput(contents, 'Input.dispatchDragEvent', {
        type: dragEnterSent ? 'dragOver' : 'dragEnter',
        x,
        y,
        data: interception.data,
      })
      dragEnterSent = true
    } else {
      await sendInput(contents, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1,
      })
    }
  }
  try {
    pressed = true
    await sendInput(contents, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: from.x,
      y: from.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    // Small first nudge so libraries with a start threshold (commonly 3-8px)
    // register the drag before the pointer sweeps across the page.
    const heading = points[0] ?? to
    await dragMove(from.x + Math.sign(heading.x - from.x || 1) * 4, from.y + 2)
    await interruptibleSleep(stepDelayMs, signal)
    for (const point of points) {
      signal?.throwIfAborted()
      await dragMove(point.x, point.y)
      await interruptibleSleep(stepDelayMs, signal)
    }
    signal?.throwIfAborted()
    // Hold over the target so drop zones running enter/over animations settle
    // before the release lands.
    await interruptibleSleep(120, signal)
    signal?.throwIfAborted()
    if (interception.intercepted && interception.data) {
      await sendInput(contents, 'Input.dispatchDragEvent', {
        type: 'drop',
        x: to.x,
        y: to.y,
        data: interception.data,
      })
      // Blink ended the intercepted drag session itself; a trailing
      // mouseReleased would be a stray click on the drop target.
      pressed = false
    } else {
      await sendInput(contents, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: to.x,
        y: to.y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      })
      pressed = false
    }
    return { nativeDragIntercepted: interception.intercepted }
  } finally {
    if (pressed && !contents.isDestroyed()) {
      if (interception.intercepted && interception.data) {
        await sendInput(contents, 'Input.dispatchDragEvent', {
          type: 'dragCancel',
          x: to.x,
          y: to.y,
          data: interception.data,
        }).catch(() => {})
      } else {
        await sendInput(contents, 'Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: to.x,
          y: to.y,
          button: 'left',
          buttons: 0,
          clickCount: 1,
        }).catch(() => {})
      }
    }
    dragInterceptionsByContents.delete(contents)
    if (interceptEnabled && !contents.isDestroyed()) {
      await send(contents, 'Input.setInterceptDrags', { enabled: false }).catch(() => {})
    }
  }
}

/**
 * Inserts text at the focused element's selection (replacing it) through the
 * native IME path — works in plain fields and code editors alike.
 */
export async function insertText(contents: WebContents, text: string): Promise<void> {
  await sendInput(contents, 'Input.insertText', { text })
}
