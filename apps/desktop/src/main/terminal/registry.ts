import { statSync } from 'node:fs'
import {
  describeRunningCommand,
  type TerminalCommandEvent,
  type TerminalOperation,
  type TerminalStartOptions,
  type TerminalTabsState,
  type TerminalToolArgs,
  type TerminalToolResponse,
} from '@sim/terminal-protocol'
import type { BrowserWindow, WebContents } from 'electron'
import type { TerminalSessionSnapshot } from '@/main/desktop-chat-session-store'
import { showShellDialog } from '@/main/dialogs'
import type { FocusedResourceShortcut, ReadlineMenuKey } from '@/main/resource-shortcuts'
import {
  MAX_TERMINALS_PER_SCOPE,
  TerminalError,
  TerminalService,
  type TerminalServiceOptions,
  type TerminalSink,
  type TerminalWork,
} from '@/main/terminal'
import type { RunLedger, RunRecord } from '@/main/terminal/run-ledger'
import { recordedRunState, stopRecordedRun } from '@/main/terminal/tmux'

/** How long a recorded run gets to end on Ctrl-C before its pane is closed. */
const RECORDED_RUN_GRACE_MS = 2_000

/** Native PTYs and their headless xterm buffers are process-wide resources. */
const MAX_TERMINALS_PER_PROCESS = 48

/** Live terminal events tagged with the chat scope that owns their service. */
export interface ScopedTerminalSink {
  data(scope: string, terminalId: string, data: string): void
  tabs(scope: string, state: TerminalTabsState): void
  command(scope: string, event: TerminalCommandEvent): void
}

/** Creates the terminal service owned by one chat scope. */
export type TerminalServiceFactory = (
  scope: string,
  options: TerminalServiceOptions
) => TerminalService

export interface TerminalScopePersistence {
  load(scope: string): TerminalSessionSnapshot | undefined
  save(scope: string, snapshot: TerminalSessionSnapshot): boolean
  migrate(from: string, to: string): boolean
  disposeScope(scope: string): void
}

interface TerminalRegistryEntry {
  scope: string
  service: TerminalService
  persisted: TerminalSessionSnapshot | undefined
  restoreApplied: boolean
  restoring: boolean
}

function createTerminalService(_scope: string, options: TerminalServiceOptions): TerminalService {
  return new TerminalService(options)
}

/** Uses the normal shell fallback when a remembered checkout no longer exists. */
function restorableCwd(cwd: string): string | undefined {
  try {
    return statSync(cwd).isDirectory() ? cwd : undefined
  } catch {
    return undefined
  }
}

/**
 * Bounds a saved descriptor while retaining the selected tab when it falls
 * beyond the ordered prefix. The selected tab replaces the final retained
 * entry, preserving relative order for every other survivor.
 */
function boundSnapshot(
  snapshot: TerminalSessionSnapshot | undefined
): TerminalSessionSnapshot | undefined {
  if (!snapshot) return undefined
  if (snapshot.tabs.length <= MAX_TERMINALS_PER_SCOPE) return snapshot
  const activeIndex = Math.min(Math.max(0, snapshot.activeIndex), snapshot.tabs.length - 1)
  const tabs = snapshot.tabs.slice(0, MAX_TERMINALS_PER_SCOPE)
  if (activeIndex >= MAX_TERMINALS_PER_SCOPE) {
    tabs[MAX_TERMINALS_PER_SCOPE - 1] = snapshot.tabs[activeIndex]
  }
  return {
    v: 1,
    tabs,
    activeIndex: activeIndex < MAX_TERMINALS_PER_SCOPE ? activeIndex : MAX_TERMINALS_PER_SCOPE - 1,
  }
}

/**
 * Owns one independent terminal service per chat scope.
 *
 * Terminal ids only need to be unique inside their scope. Keeping the service
 * itself scoped isolates tab order, active selection, shell processes,
 * handoffs, focus, and recently closed state without adding a second identity
 * system inside {@link TerminalService}.
 */
export class TerminalRegistry {
  private readonly entries = new Map<string, TerminalRegistryEntry>()
  /**
   * Process-local tombstones for soft-deleted tasks. A stale renderer in
   * another window may still send start/write calls briefly; only the
   * explicit task activation path is allowed to resume a saved terminal set.
   */
  private readonly suspendedScopes = new Set<string>()
  /** The menu commands each page's terminal views declared they act on. */
  private readonly handledCommands = new WeakMap<WebContents, ReadonlySet<string>>()
  private sink: ScopedTerminalSink | null = null

  constructor(
    private readonly persistence?: TerminalScopePersistence,
    private readonly serviceFactory: TerminalServiceFactory = createTerminalService,
    private readonly runLedger?: RunLedger
  ) {}

  setSink(sink: ScopedTerminalSink | null): void {
    this.sink = sink
    for (const entry of this.entries.values()) {
      this.bindSink(entry)
    }
  }

  getTabs(scope: string): TerminalTabsState {
    if (this.suspendedScopes.has(scope)) return { tabs: [], activeTerminalId: null }
    return this.serviceFor(scope).getTabs()
  }

  /** Reads an already-live group without allocating a service for a visited chat. */
  peekTabs(scope: string): TerminalTabsState {
    return this.entries.get(scope)?.service.getTabs() ?? { tabs: [], activeTerminalId: null }
  }

  /** Resumes a task only when its renderer explicitly opens that task. */
  activateScope(scope: string): TerminalTabsState {
    this.suspendedScopes.delete(scope)
    return this.peekTabs(scope)
  }

  /**
   * Materializes a chat's saved shells so the renderer can list them as tabs,
   * without opening a shell for a chat that had none. Every opened chat is
   * hydrated this way; a fresh shell only comes from the user or the agent.
   */
  restoreScope(scope: string): TerminalTabsState {
    if (this.suspendedScopes.has(scope)) return { tabs: [], activeTerminalId: null }
    const entry = this.entryFor(scope)
    this.ensureRestored(entry)
    return entry.service.getTabs()
  }

  /** Applies a pending saved descriptor before anything else touches the scope's shells. */
  private ensureRestored(entry: TerminalRegistryEntry): void {
    if (entry.persisted?.tabs.length && !entry.restoreApplied) {
      this.restoreOrStart(entry, { cols: 80, rows: 24 })
    }
  }

  getScrollback(scope: string, terminalId: string): string {
    return this.serviceFor(scope).getScrollback(terminalId)
  }

  /** Clears only an existing live scope; a stale renderer must not create one. */
  clearScrollback(scope: string, terminalId: string): boolean {
    if (this.suspendedScopes.has(scope)) return false
    return this.entries.get(scope)?.service.clearScrollback(terminalId) ?? false
  }

  openTerminal(scope: string, cwd?: string): TerminalTabsState {
    if (this.suspendedScopes.has(scope)) return { tabs: [], activeTerminalId: null }
    const entry = this.entryFor(scope)
    this.ensureRestored(entry)
    return entry.service.openTerminal(cwd)
  }

  switchTerminal(
    scope: string,
    terminalId: string,
    options?: { claim?: boolean }
  ): TerminalTabsState {
    return this.serviceFor(scope).switchTerminal(terminalId, options)
  }

  reorderTerminal(scope: string, terminalId: string, targetIndex: number): TerminalTabsState {
    return this.serviceFor(scope).reorderTerminal(terminalId, targetIndex)
  }

  closeTerminal(scope: string, terminalId: string): TerminalTabsState {
    return this.serviceFor(scope).closeTerminal(terminalId)
  }

  /** Closes a tab for a renderer on its scope; IPC checks the scope claim. */
  closeUserTerminal(scope: string, terminalId: string, owner: WebContents): TerminalTabsState {
    if (this.suspendedScopes.has(scope)) return { tabs: [], activeTerminalId: null }
    const service = this.entries.get(scope)?.service
    if (!service?.acceptsUserClose(owner, terminalId)) return this.peekTabs(scope)
    return service.closeTerminal(terminalId)
  }

  write(scope: string, terminalId: string, data: string): void {
    if (this.suspendedScopes.has(scope)) return
    this.serviceFor(scope).write(terminalId, data)
  }

  /** Applies user input only to the visible active tab owned by its renderer. */
  writeUserInput(scope: string, terminalId: string, data: string, owner: WebContents): boolean {
    if (this.suspendedScopes.has(scope)) return false
    const service = this.entries.get(scope)?.service
    if (!service?.acceptsUserInput(owner, terminalId)) return false
    service.write(terminalId, data)
    return true
  }

  resize(scope: string, terminalId: string, cols: number, rows: number): void {
    if (this.suspendedScopes.has(scope)) return
    this.serviceFor(scope).resize(terminalId, cols, rows)
  }

  finishHandoff(scope: string, terminalId: string): void {
    if (this.suspendedScopes.has(scope)) return
    this.serviceFor(scope).finishHandoff(terminalId)
  }

  executeTool(
    scope: string,
    toolCallId: string,
    operation: TerminalOperation,
    args: TerminalToolArgs
  ): Promise<TerminalToolResponse> {
    if (this.suspendedScopes.has(scope)) {
      return Promise.resolve({
        ok: false,
        code: 'SESSION_CLOSED',
        error: 'This task terminal is suspended until the task is reopened.',
      })
    }
    const entry = this.entryFor(scope)
    this.ensureRestored(entry)
    return entry.service.executeTool(toolCallId, operation, args)
  }

  /** Stops one in-flight tool call in a chat's terminals; false when none is running it. */
  cancelTool(scope: string, toolCallId: string): Promise<boolean> {
    return this.entries.get(scope)?.service.cancelTool(toolCallId) ?? Promise.resolve(false)
  }

  /**
   * Moves a provisional chat's live service to its durable chat id.
   *
   * A populated destination cannot be merged safely because both services may
   * own live processes with overlapping terminal ids. In that case neither
   * side is destroyed and the caller gets `false`.
   */
  migrateScope(from: string, to: string): boolean {
    if (from === to) return this.entries.has(from)
    const entry = this.entries.get(from)
    if (this.entries.has(to) || this.suspendedScopes.has(to)) return false
    if (this.persistence && !this.persistence.migrate(from, to)) return false
    if (!entry) {
      return true
    }

    this.entries.delete(from)
    entry.scope = to
    this.entries.set(to, entry)
    return true
  }

  /**
   * Records focus inside one scope and drops a stale claim from the same
   * renderer in any other scope.
   */
  setPanelFocused(
    scope: string,
    focused: boolean,
    owner?: WebContents | null,
    shellFocused = false
  ): void {
    if (this.suspendedScopes.has(scope)) return
    if (focused && owner) {
      for (const entry of this.entries.values()) {
        if (entry.scope !== scope) entry.service.setPanelFocused(false, owner)
      }
    }
    this.serviceFor(scope).setPanelFocused(focused, owner, shellFocused)
  }

  /**
   * Records the menu commands a page's terminal views act on, until that page navigates away.
   * A page that never declares `close` (a web build from before it) gets the shell's own dialog.
   */
  setHandledCommands(owner: WebContents, commands: readonly string[]): void {
    if (owner.isDestroyed()) return
    if (!this.handledCommands.has(owner)) {
      const forget = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (!details.isMainFrame || details.isSameDocument) return
        this.handledCommands.delete(owner)
        owner.removeListener('did-start-navigation', forget)
      }
      owner.on('did-start-navigation', forget)
    }
    this.handledCommands.set(owner, new Set(commands))
  }

  /** Records the visible terminal scope without treating visibility as keyboard focus. */
  setPanelVisible(scope: string, visible: boolean, owner?: WebContents | null): void {
    if (this.suspendedScopes.has(scope)) return
    if (!visible && !this.entries.has(scope)) return
    if (visible && owner) {
      for (const entry of this.entries.values()) {
        if (entry.scope !== scope) entry.service.setPanelVisible(false, owner)
      }
    }
    this.serviceFor(scope).setPanelVisible(visible, owner)
  }

  /** Handles a menu accelerator, which has a window but no renderer chat scope. */
  handleFocusedShortcut(
    ownerWindow: BrowserWindow | null,
    shortcut: FocusedResourceShortcut
  ): boolean {
    const rendererConfirmsClose =
      ownerWindow !== null && this.handledCommands.get(ownerWindow.webContents)?.has('close')
    for (const entry of this.entries.values()) {
      if (
        entry.service.handleFocusedShortcut(
          shortcut,
          ownerWindow,
          (command, terminalId) => {
            if (!ownerWindow || ownerWindow.webContents.isDestroyed()) return
            ownerWindow.webContents.send(
              'terminal:shortcut-command',
              command,
              entry.scope,
              terminalId
            )
          },
          rendererConfirmsClose
            ? undefined
            : async (running, shell) => {
                if (!ownerWindow || ownerWindow.isDestroyed()) return false
                const { response } = await showShellDialog(ownerWindow, {
                  type: 'warning',
                  title: 'Close terminal',
                  message: `${describeRunningCommand(running, shell)} is still running. Closing the terminal stops it`,
                  buttons: ['Close terminal', 'Cancel'],
                  primaryVariant: 'destructive',
                  defaultId: 1,
                  cancelId: 1,
                })
                return response === 0 && !ownerWindow.isDestroyed()
              }
        )
      ) {
        return true
      }
    }
    return false
  }

  /** Whether a shell itself, not the panel's chrome, has the keyboard in `ownerWindow`. */
  hasShellKeyboard(ownerWindow: BrowserWindow | null): boolean {
    for (const entry of this.entries.values()) {
      if (entry.service.hasShellKeyboard(ownerWindow)) return true
    }
    return false
  }

  /** Hands a readline key the Windows menu claimed back to the focused terminal's shell. */
  forwardReadlineKey(ownerWindow: BrowserWindow | null, key: ReadlineMenuKey): boolean {
    for (const entry of this.entries.values()) {
      if (entry.service.forwardReadlineKey(ownerWindow, key)) return true
    }
    return false
  }

  /** Abandons one provisional chat, including its shells and saved descriptor. */
  disposeScope(scope: string): void {
    this.suspendedScopes.delete(scope)
    const entry = this.entries.get(scope)
    if (entry) {
      this.entries.delete(scope)
      entry.service.setSink(null)
      entry.service.dispose()
    }
    this.persistence?.disposeScope(scope)
  }

  /**
   * Persists and stops one durable chat's live PTYs while retaining its saved
   * descriptor. A later start recreates fresh shells in the remembered cwd
   * order; process state and scrollback remain intentionally ephemeral.
   *
   * The persist is best-effort: suspension accompanies chat deletion, and a
   * descriptor that could not be saved must never leave the deleted chat's
   * shells running invisibly. A restore after a failed save falls back to the
   * last successfully saved descriptor, or a fresh shell.
   */
  suspendScope(scope: string): boolean {
    const entry = this.entries.get(scope)
    if (!entry) {
      this.suspendedScopes.add(scope)
      return true
    }
    try {
      this.persistEntry(entry)
    } catch {
      // Best-effort by design; teardown below must still run.
    }

    this.suspendedScopes.add(scope)
    this.entries.delete(scope)
    entry.service.setSink(null)
    entry.service.dispose()
    return true
  }

  /** What every chat's terminals are running. */
  async runningWork(): Promise<TerminalWork> {
    const perService = await Promise.all(
      [...this.entries.values()].map((entry) => entry.service.runningWork())
    )
    return {
      commands: perService.flatMap((work) => work.commands),
      uncheckedCount: perService.reduce((total, work) => total + work.uncheckedCount, 0),
    }
  }

  /**
   * Stops every command the agent started in any chat's terminals; the user's own are untouched.
   * That includes tmux runs no live terminal holds any more: a chat put away, or a previous
   * process that quit or crashed while they ran.
   */
  async stopAgentCommands(): Promise<void> {
    await Promise.allSettled(
      [...this.entries.values()].map((entry) => entry.service.stopAgentCommands())
    )
    await this.stopRecordedRuns()
  }

  /**
   * At launch, for the same user: leaves a previous process's tmux run going only when the model
   * has, or will get, the result that handed it back as still going: Sim acknowledged it
   * (`delivered`), or the executor's journal holds it for recovery to send (`pendingResults`).
   * Every other run is stopped, as is one a stop for everything could not confirm (`stop`).
   */
  stopUncollectableRuns(pendingResults: ReadonlySet<string>): Promise<void> {
    return this.stopRecordedRuns({
      excludeLive: true,
      keep: (run) =>
        run.state === 'delivered' || (run.state === 'started' && pendingResults.has(run.callId)),
    })
  }

  /**
   * Notes that a call's result reached the model, so a tmux run it handed back as still going may
   * be left to the model across a restart.
   */
  markRunDelivered(callId: string): void {
    const runId = this.runLedger?.runOf(callId)
    if (runId) this.runLedger?.advance(runId, 'delivered')
  }

  /**
   * Stops what a call's `run` handed back as still going once Sim is done with the call without
   * its result reaching the model: a plain shell's command, or a tmux run, this process's or a
   * previous one's. A run recorded as handed back is the model's, and is left going.
   */
  async stopUndeliveredRun(callId: string): Promise<void> {
    await Promise.allSettled(
      [...this.entries.values()].map((entry) => entry.service.stopAgentCommand(callId))
    )
    await this.stopRecordedRuns({ callId, keep: (run) => run.state === 'delivered' })
  }

  /**
   * Stops the recorded tmux runs, each only while its pane still carries its tag, and drops the
   * records with nothing left to stop. `excludeLive` skips the runs this process has started;
   * `callId` limits it to the run that call started; `keep` names runs to leave going, such as a
   * previous process's runs whose results the model already has and may come back to.
   */
  async stopRecordedRuns(
    options: {
      excludeLive?: boolean
      callId?: string
      /** Runs to leave going; their records are only dropped once their panes are gone. */
      keep?: (run: RunRecord) => boolean
    } = {}
  ): Promise<void> {
    const ledger = this.runLedger
    if (!ledger) return
    const runs = ledger
      .list({ excludeLive: options.excludeLive })
      .filter((run) => options.callId === undefined || run.callId === options.callId)
    await Promise.allSettled(
      runs.map(async (run) => {
        let keeping = options.keep?.(run) ?? false
        let state = keeping ? await recordedRunState(run, process.env) : 'ours'
        // A kept run whose command already ended leaves only its dead pane (`remain-on-exit`).
        if (state === 'finished') keeping = false
        if (!keeping) state = await stopRecordedRun(run, process.env, RECORDED_RUN_GRACE_MS)
        if (state === 'gone') ledger.forget(run.runId)
        // A run this sweep meant to stop but could not confirm stays meant to stop, so no later
        // sweep keeps it.
        else if (!keeping) ledger.advance(run.runId, 'stop')
      })
    )
  }

  /** Tears down every shell owned by every chat scope. */
  dispose(): void {
    const entries = [...this.entries.values()]
    this.entries.clear()
    this.suspendedScopes.clear()
    for (const entry of entries) {
      this.persistEntry(entry)
      entry.service.setSink(null)
      entry.service.dispose()
    }
  }

  private serviceFor(scope: string): TerminalService {
    return this.entryFor(scope).service
  }

  private entryFor(scope: string): TerminalRegistryEntry {
    if (this.suspendedScopes.has(scope)) {
      throw new Error('This task terminal is suspended until the task is reopened.')
    }
    const existing = this.entries.get(scope)
    if (existing) return existing

    const persisted = boundSnapshot(this.persistence?.load(scope))
    const entry: TerminalRegistryEntry = {
      scope,
      service: this.serviceFactory(scope, {
        loadCwd: () => this.entries.get(scope)?.persisted?.tabs[0]?.cwd,
        canSpawn: () => this.liveTerminalCount() < MAX_TERMINALS_PER_PROCESS,
        runLedger: this.runLedger,
      }),
      persisted,
      restoreApplied: false,
      restoring: false,
    }
    this.entries.set(scope, entry)
    this.bindSink(entry)
    return entry
  }

  /**
   * Recreates persisted tab descriptors as fresh shells. Process state,
   * scrollback, environment variables and foreground programs deliberately do
   * not pretend to survive an app restart.
   */
  private restoreOrStart(
    entry: TerminalRegistryEntry,
    options: TerminalStartOptions
  ): TerminalTabsState {
    const requiredSlots = entry.persisted?.tabs.length ?? 1
    const availableSlots = Math.max(0, MAX_TERMINALS_PER_PROCESS - this.liveTerminalCount())
    if (requiredSlots > availableSlots) {
      throw new TerminalError(
        'RESOURCE_LIMIT',
        `Sim can have at most ${MAX_TERMINALS_PER_PROCESS} live terminals. Close a terminal before opening another.`
      )
    }

    entry.restoreApplied = true
    entry.restoring = true
    let tabs: TerminalTabsState
    try {
      entry.service.start(options)
      const persisted = entry.persisted
      if (persisted) {
        for (const tab of persisted.tabs.slice(1)) {
          entry.service.restoreTerminal(restorableCwd(tab.cwd))
        }
        const restoredState = entry.service.getTabs()
        const active = restoredState.tabs[persisted.activeIndex]
        if (active) entry.service.restoreActiveTerminal(active.terminalId)
      }
      tabs = entry.service.getTabs()
    } catch (error) {
      const owners = entry.service.getPanelOwners()
      entry.service.setSink(null)
      entry.service.dispose()
      let replacement: TerminalService
      try {
        replacement = this.serviceFactory(entry.scope, {
          loadCwd: () => entry.persisted?.tabs[0]?.cwd,
          canSpawn: () => this.liveTerminalCount() < MAX_TERMINALS_PER_PROCESS,
          runLedger: this.runLedger,
        })
      } catch {
        this.entries.delete(entry.scope)
        throw error
      }
      entry.service = replacement
      try {
        entry.restoreApplied = false
        this.bindSink(entry)
        if (owners.visible) entry.service.setPanelVisible(true, owners.visible)
        if (owners.focused) entry.service.setPanelFocused(true, owners.focused)
      } catch {
        entry.service.setSink(null)
        entry.service.dispose()
        this.entries.delete(entry.scope)
      }
      throw error
    } finally {
      entry.restoring = false
    }
    entry.persisted = undefined
    this.publishTabs(entry, tabs)
    return tabs
  }

  /**
   * The wrapper reads `entry.scope` at delivery time so scope migration
   * retags future events without replacing the service or its live shells.
   */
  private bindSink(entry: TerminalRegistryEntry): void {
    if (!this.sink) {
      entry.service.setSink(null)
      return
    }

    const sink: TerminalSink = {
      data: (terminalId, data) => {
        if (!entry.restoring) this.sink?.data(entry.scope, terminalId, data)
      },
      tabs: (state) => this.publishTabs(entry, state),
      command: (event) => {
        if (!entry.restoring) this.sink?.command(entry.scope, event)
      },
    }
    entry.service.setSink(sink)
  }

  private publishTabs(entry: TerminalRegistryEntry, state: TerminalTabsState): void {
    if (entry.restoring) return
    this.persistTabs(entry, state)
    this.sink?.tabs(entry.scope, state)
  }

  private persistEntry(entry: TerminalRegistryEntry): boolean {
    return this.persistTabs(entry, entry.service.getTabs())
  }

  private persistTabs(entry: TerminalRegistryEntry, state: TerminalTabsState): boolean {
    if (entry.restoring || !this.persistence) return true
    const tabs = state.tabs.flatMap((tab) =>
      typeof tab.cwd === 'string' && tab.cwd.length > 0 ? [{ cwd: tab.cwd }] : []
    )
    if (tabs.length === 0) {
      // Shells the user closed must stay closed across a relaunch, so a
      // descriptor that has been applied is emptied rather than kept. One
      // still waiting to be applied is the only copy of those shells.
      const pending = Boolean(entry.persisted?.tabs.length) && !entry.restoreApplied
      if (pending || !entry.persisted?.tabs.length) return true
      return this.save(entry, { v: 1, tabs: [], activeIndex: 0 })
    }
    const activeIndex = Math.max(
      0,
      state.tabs.findIndex((tab) => tab.terminalId === state.activeTerminalId)
    )
    return this.save(entry, { v: 1, tabs, activeIndex })
  }

  private save(entry: TerminalRegistryEntry, snapshot: TerminalSessionSnapshot): boolean {
    if (!this.persistence?.save(entry.scope, snapshot)) return false
    // A descriptor written from live shells describes them, so there is
    // nothing left to apply; only one loaded from disk can still be pending.
    entry.persisted = snapshot
    entry.restoreApplied = true
    return true
  }

  private liveTerminalCount(): number {
    let count = 0
    for (const entry of this.entries.values()) count += entry.service.getTabs().tabs.length
    return count
  }
}
