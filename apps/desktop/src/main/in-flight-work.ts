import { createLogger } from '@sim/logger'
import { describeRunningCommand } from '@sim/terminal-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import type { WebContents } from 'electron'
import type { RunningTerminalCommand } from '@/main/terminal'

const logger = createLogger('DesktopInFlightWork')

/** A renderer that cannot answer this quickly is treated as hung, holding edits it cannot report. */
const UNSAVED_CHANGES_PROBE_TIMEOUT_MS = 1_000
const MAX_NAMED_TERMINAL_COMMANDS = 2

/**
 * Asks the page's own `beforeunload` guards whether they would hold it open, without unloading it,
 * so every editor's live dirty state counts and no renderer needs to know about the shell.
 */
const UNSAVED_CHANGES_PROBE = `(() => {
  let event
  try {
    event = document.createEvent('BeforeUnloadEvent')
    event.initEvent('beforeunload', false, true)
  } catch {
    event = new Event('beforeunload', { cancelable: true })
  }
  window.dispatchEvent(event)
  return event.defaultPrevented || (typeof event.returnValue === 'string' && event.returnValue !== '')
})()`

type UnloadAnswer = 'clean' | 'unsaved' | 'unresponsive'

async function askAboutUnsavedChanges(contents: WebContents): Promise<UnloadAnswer> {
  if (contents.isDestroyed() || contents.isCrashed()) return 'clean'
  try {
    const answer = await Promise.race([
      contents.executeJavaScript(UNSAVED_CHANGES_PROBE),
      sleep(UNSAVED_CHANGES_PROBE_TIMEOUT_MS).then(() => 'unresponsive' as const),
    ])
    if (answer === 'unresponsive') return answer
    return answer === true ? 'unsaved' : 'clean'
  } catch (error) {
    logger.warn('Could not ask a window about unsaved changes', {
      message: getErrorMessage(error, 'unknown'),
    })
    return 'unresponsive'
  }
}

/**
 * Counts the windows whose pages would ask before leaving, and those too hung
 * to answer, which may be holding edits just the same.
 */
export async function countWindowsWithUnsavedChanges(
  windows: readonly WebContents[]
): Promise<Pick<InFlightWork, 'unsavedWindowCount' | 'unresponsiveWindowCount'>> {
  const answers = await Promise.all(windows.map(askAboutUnsavedChanges))
  return {
    unsavedWindowCount: answers.filter((answer) => answer === 'unsaved').length,
    unresponsiveWindowCount: answers.filter((answer) => answer === 'unresponsive').length,
  }
}

export interface InFlightWork {
  /** The command holding each busy terminal's foreground. */
  terminalCommands: readonly RunningTerminalCommand[]
  /** Terminals whose foreground could not be read, which may be running a command. */
  uncheckedTerminalCount: number
  /** The app a computer-use action is driving, `''` when it has no name, or null when idle. */
  computerUseApp: string | null
  /** Whether an agent has a browser action queued or running. */
  browserToolRunning: boolean
  /** Whether a chat has desktop work claimed on this machine. */
  agentWorkRunning: boolean
  /** Whether a meeting is being recorded, or is paused. */
  meetingRecording: boolean
  /** Agent-browser and app-window downloads still in progress. */
  downloadCount: number
  unsavedWindowCount: number
  unresponsiveWindowCount: number
}

/**
 * One sentence for the busy terminals. Commands are named while at most two are running and
 * at most one is unannounced; past that, two "a command"s would say nothing, so they are counted.
 */
function describeTerminalCommands(commands: readonly RunningTerminalCommand[]): string | null {
  if (commands.length === 0) return null
  const named = commands
    .filter(({ command }) => command.trim())
    .map(({ command, shell }) => describeRunningCommand(command, shell))
  const unnamed = commands.length - named.length
  if (unnamed > 1 || commands.length > MAX_NAMED_TERMINAL_COMMANDS) {
    return `${commands.length} terminal commands are still running.`
  }
  const labels = unnamed === 1 ? [...named, describeRunningCommand('')] : named
  const sentence =
    labels.length > 1
      ? `${labels.join(' and ')} are still running in terminals.`
      : `${labels[0]} is still running in a terminal.`
  // Program names keep their own case; only the generic "a command" label is capitalized.
  return named.length === 0 ? sentence.charAt(0).toUpperCase() + sentence.slice(1) : sentence
}

/**
 * Names the work a restart would interrupt, one sentence per kind, so a
 * restart prompt says exactly what is at stake. Empty when nothing is.
 */
export function describeInFlightWork(work: InFlightWork): string[] {
  const sentences: string[] = []
  if (work.meetingRecording) sentences.push('A meeting is being recorded.')
  const terminalSentence = describeTerminalCommands(work.terminalCommands)
  if (terminalSentence) sentences.push(terminalSentence)
  if (work.uncheckedTerminalCount === 1) {
    sentences.push("A terminal couldn't be checked and may still be running a command.")
  } else if (work.uncheckedTerminalCount > 1) {
    sentences.push(
      `${work.uncheckedTerminalCount} terminals couldn't be checked and may still be running commands.`
    )
  }

  if (work.computerUseApp !== null) {
    sentences.push(
      work.computerUseApp
        ? `An agent is using ${work.computerUseApp}.`
        : 'An agent is using an app on this computer.'
    )
  }
  if (work.browserToolRunning) {
    sentences.push('An agent is using the browser.')
  }
  if (work.agentWorkRunning && work.computerUseApp === null && !work.browserToolRunning) {
    sentences.push('An agent is still working on this computer.')
  }

  if (work.downloadCount === 1) {
    sentences.push('A download is still in progress.')
  } else if (work.downloadCount > 1) {
    sentences.push(`${work.downloadCount} downloads are still in progress.`)
  }

  if (work.unsavedWindowCount === 1) {
    sentences.push('A window has unsaved changes.')
  } else if (work.unsavedWindowCount > 1) {
    sentences.push(`${work.unsavedWindowCount} windows have unsaved changes.`)
  }
  if (work.unresponsiveWindowCount === 1) {
    sentences.push("A window isn't responding and may have unsaved changes.")
  } else if (work.unresponsiveWindowCount > 1) {
    sentences.push(
      `${work.unresponsiveWindowCount} windows aren't responding and may have unsaved changes.`
    )
  }
  return sentences
}

export interface QuitGuardDeps {
  /** Sentences naming the work quitting would interrupt; empty when there is none. */
  describeWork: () => Promise<string[]>
  /** Asks whether to quit anyway; true to quit. */
  confirm: (work: readonly string[]) => Promise<boolean>
  /** Starts the quit again once it may go through. */
  quit: () => void
  onCancel?: () => void
}

export interface QuitGuard {
  /**
   * Called from every `before-quit`: true when this quit must wait while the guard checks for
   * work, false when it was cleared to go through. A cleared quit is let through once. `bypass`
   * lets through a quit the guard must not hold (a committed relaunch); it still uses up a
   * clearance, so none carries over to a later quit.
   */
  holdQuit: (options?: { bypass?: boolean }) => boolean
  /** Whether the user chose to quit despite work in progress, so unload guards need not ask again. */
  isInterruptionConfirmed: () => boolean
  /** Forgets a cleared quit after something else cancelled it. */
  reset: () => void
}

/**
 * Holds a quit until it is known not to interrupt anything, asking once when it would. A prompt
 * that cannot be shown lets the quit through: the user asked to quit, and must always be able to.
 */
export function createQuitGuard(deps: QuitGuardDeps): QuitGuard {
  let checking = false
  let cleared = false
  let interruptionConfirmed = false

  const check = async () => {
    let work: string[]
    try {
      work = await deps.describeWork()
    } catch (error) {
      logger.warn('Could not check for work quitting would interrupt', {
        message: getErrorMessage(error, 'unknown'),
      })
      work = ["Sim couldn't check whether quitting would interrupt any work."]
    }
    let proceed = work.length === 0
    if (!proceed) {
      try {
        proceed = await deps.confirm(work)
        interruptionConfirmed = proceed
      } catch (error) {
        // Unanswered, so each window's own unsaved-changes prompt still asks.
        logger.warn('Could not ask before quitting with work in progress', {
          message: getErrorMessage(error, 'unknown'),
        })
        proceed = true
      }
    }
    checking = false
    if (proceed) {
      cleared = true
      deps.quit()
    } else {
      deps.onCancel?.()
    }
  }

  return {
    holdQuit({ bypass = false } = {}) {
      if (cleared || bypass) {
        cleared = false
        return false
      }
      if (!checking) {
        checking = true
        // A new quit asks afresh; an earlier Quit Anyway answered a quit that did not happen.
        interruptionConfirmed = false
        void check()
      }
      return true
    },
    isInterruptionConfirmed: () => interruptionConfirmed,
    reset() {
      cleared = false
      interruptionConfirmed = false
    },
  }
}
