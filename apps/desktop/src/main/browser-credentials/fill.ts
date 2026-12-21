import type { BrowserCredentialMetadata } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import type { BrowserWindow, WebContents } from 'electron'
import { LRUCache } from 'lru-cache'
import { agentSecrets } from '@/main/browser-credentials/agent-secrets'
import {
  normalizeOrigin,
  normalizeUsername,
  registrableDomain,
} from '@/main/browser-credentials/origin'
import { CredentialPicker } from '@/main/browser-credentials/picker'
import type { CredentialVault } from '@/main/browser-credentials/vault'
import type {
  CredentialFieldBounds,
  CredentialFillResult,
  CredentialFillStatus,
  CredentialFormReport,
  CredentialLoginCapture,
  CredentialPasswordTyped,
  CredentialPickerAccount,
  CredentialPickerConfiguration,
  CredentialPickerKey,
  CredentialPickerState,
} from '@/shared/browser-credentials'

const logger = createLogger('BrowserCredentialFill')
const FILL_TIMEOUT_MS = 2_000
/** How long a fresh form report may take after the agent focuses a field. */
const FORM_STATE_WAIT_MS = 2_000
/**
 * How long after a submitted login leaves the page to wait before offering to
 * save it. A sign-in that failed usually shows its password field again in
 * that time, and a wrong password is not worth saving.
 */
const SAVE_SETTLE_MS = 2_000
/** A submitted login whose form never goes away did not visibly sign in. */
const SAVE_ABANDON_MS = 30_000
/** How long the agent waits on the user's answer, inside the tool's one-minute watchdog. */
const AGENT_CONSENT_TIMEOUT_MS = 45_000
const MAX_AGENT_DECLINES = 1_000
/** How long after a username step its password step may still be saved under that username. */
const IDENTIFIER_STEP_MS = 5 * 60_000

interface FormState extends CredentialFormReport {
  generation: number
}

interface PickerHost {
  window: BrowserWindow
  anchor: CredentialFieldBounds
}

export interface FillCoordinatorDeps {
  vault: CredentialVault
  getActiveContents: (scopeId?: string) => WebContents | null
  scopeOwnsContents: (scopeId: string, contents: WebContents) => boolean
  onAvailabilityChanged: (available: boolean, contents: WebContents | null) => void
  /** Screen coordinates for the focused field, only while its native page is visible. */
  pickerHost?: (contents: WebContents, bounds: CredentialFieldBounds) => PickerHost | null
  /**
   * The top of the browser panel, for save and agent sign-in prompts, only while it is visible
   * and, when a chat is named, showing that chat.
   */
  promptHost?: (scopeId?: string) => PickerHost | null
  /** Opens Settings → Passwords in the Sim app. */
  openPasswordSettings?: () => void
  /** Whether the agent is acting on a page now, so its keys never drive the user's list. */
  agentActing?: (contents: WebContents) => boolean
  /** Whether the agent can reach `contents`, so its requests are checked for a password the user fills there. */
  agentDrives?: (contents: WebContents) => boolean
}

interface FillTarget {
  pickerVersion?: number
  generation: number
  targetId: string
  /** Agent fills may run in a tab the user is not looking at, so they are bound to a scope instead. */
  agentScopeId?: string
}

interface SelectionAuthorization extends FillTarget {
  credentialIds: ReadonlySet<string>
  /** Offered from the labeled same-site section, so they may fill on another subdomain. */
  sameSiteIds: ReadonlySet<string>
}

interface PendingFill extends FillTarget {
  requestId: string
  complete: (status: CredentialFillStatus) => void
}

interface OpenPicker {
  view: CredentialPicker
  contents: WebContents
  scopeId?: string
  targetId: string
  origin: string
  /** Rebound when a page re-renders the same login, so the list survives it. */
  authorization: SelectionAuthorization
  accounts: CredentialPickerAccount[]
  /** The rows shown now, after narrowing. */
  shown: ReadonlySet<string>
  /** The row the user moved to with the arrow keys, which Enter fills. */
  highlighted: string | null
  /** Opened from the field, so typing a username narrows it. */
  narrows: boolean
}

interface PendingSave {
  origin: string
  username: string
  password: string
  /** The login has left the page, by navigation or by its form going away. */
  gone: boolean
  timer: ReturnType<typeof setTimeout>
}

interface AgentSignInOptions {
  /** Focuses the field the agent named; runs once the user's list is held off. */
  focusField?: () => Promise<void>
  usernameHint?: string
  signal?: AbortSignal
  /** When the tool's own budget runs out; the user's answer is awaited only until then. */
  deadline?: number
}

/**
 * What `browser_fill_saved_login` may tell the agent. Never a password; a
 * filled username is visible in the page like any other field.
 */
export type AgentSignInResult =
  | { status: 'filled' }
  | { status: 'no_saved_login' }
  | {
      status: 'not_allowed'
      /** `unsafe-form`: the form would send the password off-site or into the page address. */
      reason: 'declined' | 'cannot-ask' | 'no-answer' | 'unsafe-form'
    }
  | { status: 'stale' }

/** The site a login belongs to, for deciding whether the tab is still there. */
function siteOf(origin: string): string {
  return registrableDomain(origin) ?? origin
}

/** Keeps authorization in main and binds every user selection to a live document and form. */
export class FillCoordinator {
  private readonly states = new WeakMap<WebContents, FormState>()
  private readonly generations = new WeakMap<WebContents, number>()
  private readonly selectionAuthorizations = new WeakMap<WebContents, SelectionAuthorization>()
  private readonly pendingFills = new Map<WebContents, PendingFill>()
  private readonly availabilityRefreshes = new WeakMap<WebContents, number>()
  private availabilityRefreshWithoutContents = 0
  private readonly lastAvailability = new WeakMap<WebContents, boolean>()
  private lastAvailabilityWithoutContents = false
  /** The username last used on a tab, so a two-step sign-in's password step ranks it first. */
  private rememberedUsernames = new WeakMap<WebContents, { origin: string; username: string }>()
  /** The username step of a two-step sign-in, which the password step after it is saved under. */
  private identifierSteps = new WeakMap<
    WebContents,
    { origin: string; username: string; at: number }
  >()
  private consentContents: WebContents | null = null
  private readonly pendingSaves = new Map<WebContents, PendingSave>()
  private readonly formStateWaiters = new Map<
    WebContents,
    (report?: CredentialFormReport) => void
  >()
  private picker: OpenPicker | null = null
  /** A field-opened list that typing narrowed to nothing, reopened when typing matches again. */
  private narrowedOut: { contents: WebContents; targetId: string } | null = null
  /** The page a field-opened list is being opened for, so focus and click open it once. */
  private opening: WebContents | null = null
  /** Pages the agent is signing in on; the field it focuses is not the user asking for the list. */
  private readonly agentSigningIn = new WeakSet<WebContents>()
  private pickerVersion = 0
  /** Chat and site pairs the user declined this session, so the agent cannot ask again. */
  private readonly agentDeclines = new LRUCache<string, true>({ max: MAX_AGENT_DECLINES })
  private savePrompt: CredentialPicker | null = null
  private savePromptOrigin: string | null = null
  private savePromptContents: WebContents | null = null
  private consentPrompt: CredentialPicker | null = null
  private disposed = false
  /** Bumped at sign-out, so work started for the previous user never saves or grants anything. */
  private session = 0

  constructor(private readonly deps: FillCoordinatorDeps) {}

  private generationFor(contents: WebContents): number {
    return this.generations.get(contents) ?? 0
  }

  noteFormState(contents: WebContents, report: CredentialFormReport): void {
    const previous = this.states.get(contents)
    const origin = normalizeOrigin(report.origin)
    let rebind = false
    if (previous?.targetId !== report.targetId || previous?.origin !== origin) {
      this.selectionAuthorizations.delete(contents)
      this.pendingFills.get(contents)?.complete('stale-target')
      // A framework re-rendering the login under the user keeps the list open on the new fields.
      rebind =
        this.picker?.contents === contents &&
        previous?.origin === origin &&
        report.hasLoginForm &&
        report.bounds !== null
      if (this.picker?.contents === contents && !rebind) this.dismissPicker()
    }
    if (origin === null || !report.targetId || !report.hasLoginForm) {
      this.states.delete(contents)
    } else {
      this.states.set(contents, { ...report, origin, generation: this.generationFor(contents) })
    }
    const pendingSave = this.pendingSaves.get(contents)
    if (pendingSave && !report.hasPasswordField) this.noteLoginGone(contents)
    // A password field back on the same site after the login left means it failed.
    else if (origin !== null && pendingSave?.gone && origin === pendingSave.origin)
      this.cancelPendingSave(contents)
    else if (report.hasPasswordField && origin !== null && this.savePromptOrigin === origin)
      this.savePrompt?.close()
    // A save prompt belongs to its site; it goes quietly once the tab is somewhere else.
    if (
      this.savePromptContents === contents &&
      origin !== null &&
      this.savePromptOrigin !== null &&
      siteOf(origin) !== siteOf(this.savePromptOrigin)
    )
      this.savePrompt?.close()
    if (this.picker?.contents === contents) {
      const host = report.bounds ? this.deps.pickerHost?.(contents, report.bounds) : null
      if (!host) this.dismissPicker()
      else {
        this.picker.view.position(host.anchor)
        if (rebind) void this.rebindPicker(this.picker)
        else if (this.picker.narrows) this.narrowPicker(report.usernamePrefix)
      }
    } else if (
      this.narrowedOut?.contents === contents &&
      this.narrowedOut.targetId === report.targetId
    ) {
      void this.requestPicker(contents, 'open')
    }
    this.formStateWaiters.get(contents)?.(report)
    // Typing and scrolling report the same login again; only a new one can change what fills.
    const sameLogin =
      report.hasLoginForm && previous?.origin === origin && previous.targetId === report.targetId
    if (!sameLogin) void this.refreshAvailability()
  }

  noteNavigation(contents: WebContents, sameDocument = false): void {
    this.generations.set(contents, this.generationFor(contents) + 1)
    this.states.delete(contents)
    this.selectionAuthorizations.delete(contents)
    this.pendingFills.get(contents)?.complete('stale-target')
    this.dismissPickerIn(contents)
    // A sign-in request is for the page it was asked about; a new page withdraws it.
    if (this.consentContents === contents) this.consentPrompt?.close()
    // A save offer stays through a single-page app's route changes, not a new document.
    if (!sameDocument && this.savePromptContents === contents) this.savePrompt?.close()
    if (this.narrowedOut?.contents === contents) this.narrowedOut = null
    this.noteLoginGone(contents)
    if (sameDocument && !contents.isDestroyed())
      contents.send('browser-credentials:rescan', 'navigation')
    void this.refreshAvailability()
  }

  forget(contents: WebContents): void {
    this.cancelPendingSave(contents)
    this.noteNavigation(contents)
    this.generations.delete(contents)
    this.formStateWaiters.get(contents)?.()
  }

  dispose(): void {
    this.disposed = true
    this.dismissAll()
    for (const contents of [...this.pendingSaves.keys()]) this.cancelPendingSave(contents)
    for (const pending of this.pendingFills.values()) pending.complete('stale-target')
  }

  /** Keeps the list and prompts on the panel as it moves or resizes, closing what has nowhere to go. */
  followPanel(): void {
    this.picker?.view.follow()
    this.savePrompt?.follow()
    this.consentPrompt?.follow()
  }

  /** Closes the picker and both prompts. */
  dismissAll(): void {
    this.dismissPicker()
    this.savePrompt?.close()
    this.consentPrompt?.close()
  }

  /** The remembered username first, so a password step offers the account its first step used. */
  private rankRemembered<T extends { username: string }>(
    contents: WebContents,
    origin: string,
    accounts: T[]
  ): T[] {
    const remembered = this.rememberedUsernames.get(contents)
    if (remembered?.origin !== origin) return accounts
    const isRemembered = (account: T) => account.username === remembered.username
    return [
      ...accounts.filter(isRemembered),
      ...accounts.filter((account) => !isRemembered(account)),
    ]
  }

  private async isFillAvailableFor(contents: WebContents | null): Promise<boolean> {
    if (this.disposed || !contents || contents.isDestroyed()) return false
    const state = this.states.get(contents)
    if (!state?.hasLoginForm || !this.deps.vault.isAvailable()) return false
    const { exact, sameSite } = await this.deps.vault.matchesFor(state.origin)
    return exact.length + sameSite.length > 0
  }

  isFillAvailable(): Promise<boolean> {
    return this.isFillAvailableFor(this.deps.getActiveContents())
  }

  /**
   * Password-free options for the active login, authorized for one selection.
   * Same-site logins come back only for the trusted picker, which labels them.
   */
  private async authorizeOptions(
    scopeId: string | undefined,
    pickerVersion: number | undefined,
    includeSameSite: boolean
  ): Promise<{ exact: BrowserCredentialMetadata[]; sameSite: BrowserCredentialMetadata[] }> {
    const none = { exact: [], sameSite: [] }
    const contents = this.deps.getActiveContents(scopeId)
    if (!contents || contents.isDestroyed()) return none
    const state = this.states.get(contents)
    if (!state?.targetId || !this.deps.vault.isAvailable()) return none
    const target: FillTarget = {
      pickerVersion,
      generation: state.generation,
      targetId: state.targetId,
    }
    if (!this.isStillAuthorized(contents, target, scopeId)) return none
    const matches = await this.deps.vault.matchesFor(state.origin)
    const exact = matches.exact
    const sameSite = includeSameSite ? matches.sameSite : []
    if (!this.isStillAuthorized(contents, target, scopeId)) return none
    this.selectionAuthorizations.set(contents, {
      ...target,
      credentialIds: new Set([...exact, ...sameSite].map((credential) => credential.id)),
      sameSiteIds: new Set(sameSite.map((credential) => credential.id)),
    })
    return { exact, sameSite }
  }

  /** Kept for hosted renderers that still use the previous toolbar chooser. */
  async listFillOptions(scopeId?: string): Promise<BrowserCredentialMetadata[]> {
    return (await this.authorizeOptions(scopeId, undefined, false)).exact
  }

  async fillCredential(credentialId: string, scopeId?: string): Promise<boolean> {
    return (await this.fillSelected(credentialId, scopeId)) === 'filled'
  }

  private async fillSelected(
    credentialId: string,
    scopeId?: string,
    expected?: SelectionAuthorization
  ): Promise<CredentialFillStatus> {
    const contents = this.deps.getActiveContents(scopeId)
    if (!contents || contents.isDestroyed()) return 'stale-target'
    const authorization = this.selectionAuthorizations.get(contents)
    this.selectionAuthorizations.delete(contents)
    if (expected && authorization !== expected) return 'stale-target'
    if (!authorization?.credentialIds.has(credentialId)) return 'stale-target'
    // Another subdomain's login fills only when picked from the trusted window's labeled section.
    if (!expected && authorization.sameSiteIds.has(credentialId)) return 'stale-target'
    const status = await this.performFill(
      contents,
      authorization,
      credentialId,
      authorization.sameSiteIds.has(credentialId),
      scopeId
    )
    // A page that rejected one account may still take another from the same list.
    if (
      status === 'failed' &&
      !this.selectionAuthorizations.has(contents) &&
      this.isStillAuthorized(contents, authorization, scopeId)
    ) {
      this.selectionAuthorizations.set(contents, authorization)
    }
    return status
  }

  /** Reads one authorized credential and hands it to the form it was authorized for. */
  private async performFill(
    contents: WebContents,
    target: FillTarget,
    credentialId: string,
    sameSite: boolean,
    scopeId?: string
  ): Promise<CredentialFillStatus> {
    if (!this.isStillAuthorized(contents, target, scopeId)) return 'stale-target'
    const state = this.states.get(contents)
    if (!state) return 'stale-target'
    const credential = await this.deps.vault.readForFill(credentialId, state.origin, sameSite)
    if (!credential) return 'failed'
    if (!this.isStillAuthorized(contents, target, scopeId)) return 'stale-target'
    this.pendingFills.get(contents)?.complete('stale-target')
    const requestId = generateId()
    return new Promise<CredentialFillStatus>((resolve) => {
      const complete = (status: CredentialFillStatus) => {
        if (this.pendingFills.get(contents)?.requestId !== requestId) return
        clearTimeout(timeout)
        this.pendingFills.delete(contents)
        if (status === 'filled') {
          if (credential.username) {
            const step = { origin: state.origin, username: credential.username }
            this.rememberedUsernames.set(contents, step)
            // A filled username step is the account a typed password on the next step belongs to.
            if (!state.hasPasswordField)
              this.identifierSteps.set(contents, { ...step, at: Date.now() })
          }
          logger.info('Filled a saved credential', { agent: target.agentScopeId !== undefined })
        }
        resolve(status)
      }
      const timeout = setTimeout(() => complete('failed'), FILL_TIMEOUT_MS)
      this.pendingFills.set(contents, { requestId, ...target, complete })
      const password = state.hasPasswordField ? credential.password : undefined
      const byAgent = target.agentScopeId !== undefined
      // Every filled password is struck from what the agent reads, so a tab it reaches only later
      // shows it nothing either. The page itself is masked only for the agent's own fills, so the
      // user's reveal toggle and their own form keep working; requests carrying the user's are
      // refused once the agent can reach the tab.
      if (password && byAgent) agentSecrets.remember(password, contents, state.origin)
      else if (password) this.rememberUserSecret(contents, password, state.origin)
      try {
        contents.send('browser-credentials:fill', {
          requestId,
          targetId: target.targetId,
          origin: state.origin,
          username: credential.username,
          password,
          ...(byAgent ? { agent: true } : {}),
        })
      } catch {
        complete('failed')
      }
    })
  }

  noteFillResult(contents: WebContents, result: CredentialFillResult): void {
    const pending = this.pendingFills.get(contents)
    if (!pending || pending.requestId !== result.requestId) return
    const authorized = this.isStillAuthorized(contents, pending)
    pending.complete(authorized ? result.status : 'stale-target')
  }

  async refreshAvailability(force = false): Promise<void> {
    if (this.disposed) return
    const contents = this.deps.getActiveContents()
    if (this.picker && this.picker.contents !== contents) this.dismissPicker()
    // A save prompt belongs to the tab it was offered for; another tab or chat in front closes it.
    if (this.savePromptContents && this.savePromptContents !== contents) this.savePrompt?.close()
    for (const [owner, pending] of this.pendingFills) {
      if (owner !== contents && pending.agentScopeId === undefined) pending.complete('stale-target')
    }
    const refresh = contents
      ? (this.availabilityRefreshes.get(contents) ?? 0) + 1
      : this.availabilityRefreshWithoutContents + 1
    if (contents) this.availabilityRefreshes.set(contents, refresh)
    else this.availabilityRefreshWithoutContents = refresh
    const available = await this.isFillAvailableFor(contents)
    if (this.disposed || this.deps.getActiveContents() !== contents) return
    if (
      (contents
        ? this.availabilityRefreshes.get(contents)
        : this.availabilityRefreshWithoutContents) !== refresh
    )
      return
    const previous = contents
      ? this.lastAvailability.get(contents)
      : this.lastAvailabilityWithoutContents
    if (!available && this.picker?.contents === contents) this.dismissPicker()
    if (!force && available === previous) return
    if (contents) this.lastAvailability.set(contents, available)
    else this.lastAvailabilityWithoutContents = available
    this.deps.onAvailabilityChanged(available, contents)
  }

  /** Real input in the active page opens or focuses the trusted account picker. */
  async requestPicker(
    contents: WebContents,
    action: 'open' | 'dismiss' | CredentialPickerKey
  ): Promise<void> {
    if (this.deps.getActiveContents() !== contents) return
    if (action !== 'dismiss' && this.deps.agentActing?.(contents)) return
    const picker = this.picker?.contents === contents ? this.picker : null
    if (action === 'dismiss') {
      this.narrowedOut = null
      this.dismissPicker()
      return
    }
    if (action === 'accept') {
      // A real Enter in the field, for the row the user moved to in the trusted list.
      const id = picker?.highlighted
      if (!picker || !id || !picker.shown.has(id)) return
      const status = await this.fillSelected(id, picker.scopeId, picker.authorization)
      if (status === 'filled' && this.picker === picker) this.dismissPicker()
      return
    }
    if (picker && action !== 'open') {
      picker.view.navigate(action === 'next' ? 1 : -1)
      return
    }
    if (action === 'previous' || this.opening === contents || this.agentSigningIn.has(contents))
      return
    const state = this.states.get(contents)
    if (!state || picker?.targetId === state.targetId || !this.fieldPickerHost(contents)) return
    this.opening = contents
    try {
      // Arrow Down opens the list on its first row, as in Chrome.
      await this.openPicker(contents, () => this.fieldPickerHost(contents), undefined, true, {
        highlightFirst: action === 'next',
      })
    } finally {
      if (this.opening === contents) this.opening = null
    }
  }

  /** Older hosted clients retain a functional chooser during independent desktop/web rollouts. */
  async showChooser(
    window: BrowserWindow,
    anchor: { x: number; y: number },
    scopeId?: string
  ): Promise<boolean> {
    const contents = this.deps.getActiveContents(scopeId)
    if (!contents) return false
    const useFieldHost = Boolean(this.fieldPickerHost(contents))
    const opened = await this.openPicker(
      contents,
      () => {
        if (useFieldHost) return this.fieldPickerHost(contents)
        if (window.isDestroyed()) return null
        const bounds = window.getContentBounds()
        return {
          window,
          anchor: { x: bounds.x + anchor.x, y: bounds.y + anchor.y, width: 1, height: 1 },
        }
      },
      scopeId,
      false
    )
    if (opened) this.picker?.view.focus()
    return opened
  }

  /** The fill list, narrowed to accounts that start with what the user typed as a username. */
  private fillConfiguration(
    origin: string,
    accounts: CredentialPickerAccount[],
    usernamePrefix?: string
  ): CredentialPickerConfiguration & { kind: 'fill' } {
    const prefix = usernamePrefix?.toLowerCase()
    return {
      kind: 'fill',
      origin,
      accounts: prefix
        ? accounts.filter((account) => account.username.toLowerCase().startsWith(prefix))
        : accounts,
      domain: siteOf(origin).replace(/^https?:\/\//, ''),
      ...(this.deps.openPasswordSettings ? { canManage: true } : {}),
    }
  }

  private narrowPicker(usernamePrefix: string | undefined): void {
    const picker = this.picker
    if (!picker) return
    const configuration = this.fillConfiguration(picker.origin, picker.accounts, usernamePrefix)
    if (configuration.accounts.length === 0) {
      this.dismissPicker()
      this.narrowedOut = { contents: picker.contents, targetId: picker.targetId }
      return
    }
    picker.shown = new Set(configuration.accounts.map((account) => account.id))
    if (picker.highlighted && !picker.shown.has(picker.highlighted)) picker.highlighted = null
    this.sendPickerState(picker.contents)
    picker.view.update(configuration)
  }

  /** Authorizes the re-rendered login and keeps the open list on it, narrowed as before. */
  private async rebindPicker(picker: OpenPicker): Promise<void> {
    const { exact, sameSite } = await this.authorizeOptions(
      picker.scopeId,
      this.pickerVersion,
      true
    )
    if (this.picker !== picker) return
    const state = this.states.get(picker.contents)
    const authorization = this.selectionAuthorizations.get(picker.contents)
    if (!state?.targetId || !authorization) {
      this.dismissPicker()
      return
    }
    picker.authorization = authorization
    picker.targetId = state.targetId
    picker.accounts = this.pickerAccounts(picker.contents, state.origin, exact, sameSite)
    if (picker.narrows) this.narrowPicker(state.usernamePrefix)
    else picker.view.update(this.fillConfiguration(state.origin, picker.accounts))
  }

  private pickerAccounts(
    contents: WebContents,
    origin: string,
    exact: BrowserCredentialMetadata[],
    sameSite: BrowserCredentialMetadata[]
  ): CredentialPickerAccount[] {
    const icon = (value?: string) => (value?.startsWith('data:image/') ? { icon: value } : {})
    return [
      ...this.rankRemembered(contents, origin, exact).map((credential) => ({
        id: credential.id,
        username: credential.username,
        ...icon(credential.icon),
      })),
      ...sameSite.map((credential) => ({
        id: credential.id,
        username: credential.username,
        site: new URL(credential.origin).host,
        ...icon(credential.icon),
      })),
    ]
  }

  /** Tells the page whether its Arrow and Enter keys belong to the list. */
  private sendPickerState(contents: WebContents): void {
    if (contents.isDestroyed()) return
    const picker = this.picker?.contents === contents ? this.picker : null
    const state: CredentialPickerState = {
      open: picker !== null,
      highlighted: Boolean(picker?.highlighted),
    }
    contents.send('browser-credentials:picker-state', state)
  }

  /**
   * Opens the account picker. One opened from the field narrows as the user
   * types a username; the toolbar chooser always lists every account.
   */
  private async openPicker(
    contents: WebContents,
    resolveHost: () => PickerHost | null,
    scopeId?: string,
    narrows = true,
    { highlightFirst = false }: { highlightFirst?: boolean } = {}
  ): Promise<boolean> {
    this.dismissPicker()
    const version = this.pickerVersion
    const { exact, sameSite } = await this.authorizeOptions(scopeId, version, true)
    if (
      version !== this.pickerVersion ||
      this.deps.getActiveContents(scopeId) !== contents ||
      contents.isDestroyed()
    )
      return false
    const state = this.states.get(contents)
    const authorization = this.selectionAuthorizations.get(contents)
    if (
      !state?.targetId ||
      !authorization ||
      !this.isStillAuthorized(contents, authorization, scopeId)
    )
      return false
    const accounts = this.pickerAccounts(contents, state.origin, exact, sameSite)
    const configuration = this.fillConfiguration(
      state.origin,
      accounts,
      narrows ? state.usernamePrefix : undefined
    )
    if (!configuration.accounts.length) {
      // Typing that matches nothing yet can still match later.
      if (narrows && accounts.length) this.narrowedOut = { contents, targetId: state.targetId }
      return false
    }
    // Only a login for this exact site is ever preselected; another subdomain's waits to be chosen.
    const first = configuration.accounts[0]
    const highlighted = highlightFirst && !first.site ? first.id : null
    if (highlighted) configuration.highlighted = highlighted
    const host = resolveHost()
    if (
      !host ||
      host.window.isDestroyed() ||
      !host.window.isVisible() ||
      host.window.isMinimized() ||
      !host.window.isFocused()
    ) {
      this.dismissPicker()
      return false
    }
    const { window, anchor } = host
    const view = new CredentialPicker({
      parent: window,
      anchor,
      configuration,
      select: (id) =>
        this.picker === record
          ? this.fillSelected(id, scopeId, record.authorization)
          : Promise.resolve('stale-target'),
      manage: this.deps.openPasswordSettings,
      highlighted: (id) => {
        if (this.picker !== record) return
        record.highlighted = id
        this.sendPickerState(contents)
      },
      reposition: () => this.fieldPickerHost(contents)?.anchor ?? null,
      restoreFocus: () => {
        if (
          !window.isDestroyed() &&
          window.isVisible() &&
          !window.isMinimized() &&
          this.isStillAuthorized(
            contents,
            { generation: authorization.generation, targetId: authorization.targetId },
            scopeId
          )
        ) {
          window.focus()
          contents.focus()
        }
      },
      closed: () => {
        if (this.picker === record) this.dismissPicker()
        if (this.selectionAuthorizations.get(contents) === record.authorization)
          this.selectionAuthorizations.delete(contents)
      },
    })
    const record: OpenPicker = {
      view,
      contents,
      scopeId,
      targetId: state.targetId,
      origin: state.origin,
      authorization,
      accounts,
      shown: new Set(configuration.accounts.map((account) => account.id)),
      highlighted,
      narrows,
    }
    this.picker = record
    this.narrowedOut = null
    this.sendPickerState(contents)
    return true
  }

  private fieldPickerHost(contents: WebContents): PickerHost | null {
    const bounds = this.states.get(contents)?.bounds
    return bounds ? (this.deps.pickerHost?.(contents, bounds) ?? null) : null
  }

  dismissPicker(): void {
    this.pickerVersion++
    for (const pending of this.pendingFills.values()) {
      if (pending.pickerVersion !== undefined) pending.complete('stale-target')
    }
    const picker = this.picker
    this.picker = null
    if (picker) {
      picker.view.close()
      this.sendPickerState(picker.contents)
    }
  }

  /** Closes the account list if it is open over `contents`. */
  dismissPickerIn(contents: WebContents): void {
    if (this.picker?.contents === contents) this.dismissPicker()
  }

  /**
   * A password the user typed into a page, struck from the agent's reads like a filled one, so
   * the agent never learns it from that tab, however much later it arrives there. An empty value
   * means the user cleared the field, which forgets what they had typed there.
   */
  notePasswordTyped(contents: WebContents, typed: CredentialPasswordTyped): void {
    const origin = normalizeOrigin(typed.origin)
    if (this.disposed || contents.isDestroyed() || origin === null) return
    if (origin !== normalizeOrigin(contents.getURL())) return
    const key = `field:${typed.fieldId}`
    if (!typed.password) agentSecrets.forget(contents, key)
    else this.rememberUserSecret(contents, typed.password, origin, key)
  }

  /** Requests from its page are checked only once the agent can reach that page. */
  private rememberUserSecret(
    contents: WebContents,
    password: string,
    origin: string,
    key?: string
  ): void {
    agentSecrets.remember(password, contents, origin, {
      agentReaches: () => this.deps.agentDrives?.(contents) === true,
      key,
    })
  }

  /**
   * A login the user typed was submitted. Its password is held here, never
   * persisted or passed on, until the login leaves the page and the user
   * answers the save prompt. A username alone is the first step of a two-step
   * sign-in, remembered for the password step.
   */
  noteLoginSubmitted(contents: WebContents, capture: CredentialLoginCapture): void {
    const origin = normalizeOrigin(capture.origin)
    if (this.disposed || contents.isDestroyed() || origin === null) return
    if (origin !== normalizeOrigin(contents.getURL())) return
    const typed = normalizeUsername(capture.username)
    if (typed) this.rememberedUsernames.set(contents, { origin, username: typed })
    if (!capture.password) {
      if (typed) this.identifierSteps.set(contents, { origin, username: typed, at: Date.now() })
      return
    }
    // A password-only step belongs to the username step just before it, and to nothing older;
    // it stays for a retried password until the next username step replaces it.
    const step = this.identifierSteps.get(contents)
    const stepUsername =
      step?.origin === origin && Date.now() - step.at < IDENTIFIER_STEP_MS ? step.username : ''
    this.cancelPendingSave(contents)
    this.pendingSaves.set(contents, {
      origin,
      username: typed || stepUsername,
      password: capture.password,
      gone: false,
      timer: setTimeout(() => this.cancelPendingSave(contents), SAVE_ABANDON_MS),
    })
  }

  private noteLoginGone(contents: WebContents): void {
    const pending = this.pendingSaves.get(contents)
    if (!pending) return
    // Counted from the last sign that the login left, so a slow redirect chain settles first.
    pending.gone = true
    clearTimeout(pending.timer)
    pending.timer = setTimeout(() => void this.offerSave(contents, pending), SAVE_SETTLE_MS)
  }

  private cancelPendingSave(contents: WebContents): void {
    const pending = this.pendingSaves.get(contents)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingSaves.delete(contents)
  }

  private async offerSave(contents: WebContents, pending: PendingSave): Promise<void> {
    if (this.pendingSaves.get(contents) !== pending) return
    const { vault } = this.deps
    if (this.disposed || contents.isDestroyed() || !vault.isAvailable()) {
      this.pendingSaves.delete(contents)
      return
    }
    const { origin, username, password } = pending
    const session = this.session
    const [never, saveState] = await Promise.all([
      vault.isNeverSave(origin),
      vault.loginSaveState(origin, username, password),
    ])
    // Still tracked through the reads, so a password field coming back meanwhile cancels it.
    if (this.pendingSaves.get(contents) !== pending) return
    this.pendingSaves.delete(contents)
    if (never || saveState === 'saved' || this.disposed || contents.isDestroyed()) return
    if (session !== this.session) return
    // Only over the page in front of the user, still on the site they signed in to.
    if (this.deps.getActiveContents() !== contents) return
    const live = normalizeOrigin(contents.getURL())
    if (live === null || siteOf(live) !== siteOf(origin)) return
    const host = this.deps.promptHost?.()
    if (!host) return
    this.savePrompt?.close()
    const view = new CredentialPicker({
      parent: host.window,
      anchor: host.anchor,
      configuration: { kind: 'save', origin, username, update: saveState === 'update' },
      reposition: () => this.deps.promptHost?.()?.anchor ?? null,
      respond: async (response) => {
        if (session !== this.session) return false
        if (response.action === 'never') return vault.setNeverSave(origin, true)
        if (response.action !== 'save') return true
        const saved = await vault.saveLogin(origin, username, password)
        if (saved) void this.refreshAvailability(true)
        return saved
      },
      closed: () => {
        if (this.savePrompt !== view) return
        this.savePrompt = null
        this.savePromptOrigin = null
        this.savePromptContents = null
      },
    })
    this.savePrompt = view
    this.savePromptOrigin = origin
    this.savePromptContents = contents
  }

  /**
   * Fills a saved login into the form the agent just focused, without the
   * agent ever seeing it. The first time on a site, the user picks which login
   * the agent may use there, and that grant lasts until revoked in Settings.
   * Exact origin only: the agent never gets the same-site widening.
   */
  async signInForAgent(
    contents: WebContents,
    scopeId: string,
    {
      focusField,
      usernameHint,
      signal,
      deadline = Date.now() + AGENT_CONSENT_TIMEOUT_MS + FORM_STATE_WAIT_MS + FILL_TIMEOUT_MS,
    }: AgentSignInOptions = {}
  ): Promise<AgentSignInResult> {
    if (this.disposed || contents.isDestroyed() || !this.deps.scopeOwnsContents(scopeId, contents))
      return { status: 'stale' }
    // Marked before the field takes focus, so its focus never opens the user's list.
    this.agentSigningIn.add(contents)
    try {
      await focusField?.()
      return await this.signInFresh(contents, scopeId, usernameHint, signal, deadline)
    } finally {
      this.agentSigningIn.delete(contents)
    }
  }

  private async signInFresh(
    contents: WebContents,
    scopeId: string,
    usernameHint: string | undefined,
    signal: AbortSignal | undefined,
    deadline: number
  ): Promise<AgentSignInResult> {
    const { vault } = this.deps
    const session = this.session
    const state = await this.freshFormState(contents)
    // The login must be the one around the field the agent named, not another form on the page.
    if (
      signal?.aborted ||
      !state?.targetId ||
      !state.focusedInLogin ||
      normalizeOrigin(contents.getURL()) !== state.origin
    )
      return { status: 'stale' }
    if (!vault.isAvailable()) return { status: 'no_saved_login' }
    const hint = usernameHint?.trim().toLowerCase()
    const [saved, granted] = await Promise.all([
      vault.listForOrigin(state.origin),
      vault.agentGrantsFor(state.origin),
    ])
    // Stopped or signed out during the reads: nothing below may be decided or remembered for it.
    if (signal?.aborted || session !== this.session) return { status: 'stale' }
    const candidates = saved.filter(
      (credential) => !hint || credential.username.toLowerCase() === hint
    )
    let credentialId = this.rankRemembered(
      contents,
      state.origin,
      candidates.filter((credential) => granted.has(credential.id))
    )[0]?.id
    if (!credentialId) {
      // Without a grant, what the user has saved is told only to a user who can see the prompt.
      const declineKey = `${scopeId}\u0000${state.origin}`
      if (this.agentDeclines.has(declineKey)) return { status: 'not_allowed', reason: 'declined' }
      const host = this.deps.promptHost?.(scopeId)
      if (!host) return { status: 'not_allowed', reason: 'cannot-ask' }
      if (!candidates.length) {
        if (!hint) return { status: 'no_saved_login' }
        // A username with no saved login is refused exactly as the user's refusal is, and held as
        // one, so hints cannot probe which usernames are saved here.
        this.agentDeclines.set(declineKey, true)
        return { status: 'not_allowed', reason: 'declined' }
      }
      // One account per request, the one this tab last used: the agent names another with a hint.
      const answer = await this.askAgentConsent(
        contents,
        host,
        state.origin,
        this.rankRemembered(contents, state.origin, candidates)[0],
        scopeId,
        Math.min(
          AGENT_CONSENT_TIMEOUT_MS,
          deadline - Date.now() - FORM_STATE_WAIT_MS - FILL_TIMEOUT_MS
        ),
        signal
      )
      // Unanswered, a named login also counts as refused, or a slow answer would show it is saved.
      if (answer === 'deny' || (!answer && hint && !signal?.aborted && session === this.session)) {
        this.agentDeclines.set(declineKey, true)
        return { status: 'not_allowed', reason: 'declined' }
      }
      if (!answer || session !== this.session) return { status: 'not_allowed', reason: 'no-answer' }
      // Granted only while the page is still the one the user was asked about.
      if (this.generationFor(contents) !== state.generation) return { status: 'stale' }
      if (!(await vault.setAgentSignIn({ origin: state.origin, credentialId: answer }, true)))
        return { status: 'not_allowed', reason: 'no-answer' }
      credentialId = answer
    }
    // A stopped call, or one from before a sign-out, never sends a password.
    if (signal?.aborted || session !== this.session) return { status: 'stale' }
    const status = await this.performFill(
      contents,
      { generation: state.generation, targetId: state.targetId, agentScopeId: scopeId },
      credentialId,
      false
    )
    if (status === 'refused') return { status: 'not_allowed', reason: 'unsafe-form' }
    return status === 'filled' ? { status: 'filled' } : { status: 'stale' }
  }

  /** Asks the page for a new report and waits for it, so it reflects the field the agent focused. */
  private freshFormState(contents: WebContents): Promise<FormState | undefined> {
    this.formStateWaiters.get(contents)?.()
    // A rescan always mints a new target, so a report still carrying the old one predates it.
    const before = this.states.get(contents)?.targetId
    return new Promise((resolve) => {
      // Only a report the rescan produced counts; a timeout or a closed tab means no form.
      const finish = (report?: CredentialFormReport) => {
        if (report?.hasLoginForm && report.targetId === before) return
        clearTimeout(timeout)
        if (this.formStateWaiters.get(contents) === finish) this.formStateWaiters.delete(contents)
        resolve(report && !contents.isDestroyed() ? this.states.get(contents) : undefined)
      }
      const timeout = setTimeout(() => finish(), FORM_STATE_WAIT_MS)
      this.formStateWaiters.set(contents, finish)
      contents.send('browser-credentials:rescan', 'agent')
    })
  }

  /** Sign-out: nothing the previous user typed or chose may outlive their session. */
  forgetTypedLogins(): void {
    this.session++
    for (const contents of [...this.pendingSaves.keys()]) this.cancelPendingSave(contents)
    this.rememberedUsernames = new WeakMap()
    this.identifierSteps = new WeakMap()
    this.agentDeclines.clear()
    agentSecrets.clear()
    this.dismissAll()
  }

  private askAgentConsent(
    contents: WebContents,
    host: PickerHost,
    origin: string,
    candidate: BrowserCredentialMetadata,
    scopeId: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<string | 'deny' | null> {
    this.consentPrompt?.close()
    return new Promise((resolve) => {
      let chosen: string | 'deny' | null = null
      const abort = () => view.close()
      const view = new CredentialPicker({
        parent: host.window,
        anchor: host.anchor,
        configuration: {
          kind: 'agent-sign-in',
          origin,
          account: {
            id: candidate.id,
            username: candidate.username,
            ...(candidate.icon?.startsWith('data:image/') ? { icon: candidate.icon } : {}),
          },
        },
        reposition: () => this.deps.promptHost?.(scopeId)?.anchor ?? null,
        respond: async (response) => {
          if (response.action === 'allow') chosen = response.id
          if (response.action === 'deny') chosen = 'deny'
          return true
        },
        closed: () => {
          clearTimeout(timeout)
          signal?.removeEventListener('abort', abort)
          if (this.consentPrompt === view) {
            this.consentPrompt = null
            this.consentContents = null
          }
          resolve(chosen)
        },
      })
      const timeout = setTimeout(abort, Math.max(0, timeoutMs))
      signal?.addEventListener('abort', abort)
      this.consentPrompt = view
      this.consentContents = contents
      if (signal?.aborted) abort()
    })
  }

  private isStillAuthorized(
    contents: WebContents,
    authorization: FillTarget,
    scopeId?: string
  ): boolean {
    if (
      this.disposed ||
      (authorization.pickerVersion !== undefined &&
        authorization.pickerVersion !== this.pickerVersion)
    )
      return false
    if (contents.isDestroyed()) return false
    // The user fills the tab in front of them; the agent fills its own tab, in its own chat.
    if (authorization.agentScopeId !== undefined) {
      if (!this.deps.scopeOwnsContents(authorization.agentScopeId, contents)) return false
    } else if (this.deps.getActiveContents(scopeId) !== contents) return false
    if (scopeId && !this.deps.scopeOwnsContents(scopeId, contents)) return false
    const state = this.states.get(contents)
    return Boolean(
      state?.hasLoginForm &&
      state.targetId === authorization.targetId &&
      this.generationFor(contents) === authorization.generation &&
      state.generation === authorization.generation &&
      normalizeOrigin(contents.getURL()) === state.origin
    )
  }
}
