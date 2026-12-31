import { showShellDialog } from '@/main/dialogs'
import { SPEAKER_NAMES } from '@/main/meetings/wording'

/** How long a recording goes on before the person is asked, so that its start is never held up. */
const ASK_AFTER_MS = 5_000
/** How often, while recording, a call in a supported app is looked for to ask about. */
const LOOK_AGAIN_MS = 15_000

const ALLOW = 0
const NOT_NOW = 1

interface SpeakerNamesAskDeps {
  /** The person's choice; undefined until they make one. */
  choice(): boolean | undefined
  choose(enabled: boolean): void
  /** Whether a call in an app whose speakers can be read is under way. */
  inSupportedCall(): boolean
  /** Whether macOS lets Sim read other apps. */
  isTrusted(): boolean
  /** Has macOS ask the person to let Sim read other apps, unless it already does. */
  requestAccess(): void
}

/**
 * Asks, once, during the first recording of a call in Zoom, Meet or Teams, whether to name its
 * speakers. The person who allows it and then refuses macOS's own prompt, or never answers it,
 * has it turned off once that recording ends, and is not asked again.
 */
export class SpeakerNamesAsk {
  private timer: NodeJS.Timeout | null = null
  private asking: AbortController | null = null
  /** Allowed during this recording, while macOS has yet to allow it. */
  private awaitingAccess = false

  constructor(private readonly deps: SpeakerNamesAskDeps) {}

  recordingChanged(recording: boolean): void {
    if (recording) {
      if (this.deps.choice() === undefined && !this.timer && !this.asking) {
        this.schedule(ASK_AFTER_MS)
      }
      return
    }
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    // Unanswered, it is asked again at the next recording.
    this.asking?.abort()
    if (this.awaitingAccess && !this.deps.isTrusted()) this.deps.choose(false)
    this.awaitingAccess = false
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.asking?.abort()
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.deps.choice() !== undefined) return
      if (!this.deps.inSupportedCall()) {
        this.schedule(LOOK_AGAIN_MS)
        return
      }
      void this.ask()
    }, delayMs)
  }

  private async ask(): Promise<void> {
    const asking = new AbortController()
    this.asking = asking
    try {
      const { response } = await showShellDialog({
        title: SPEAKER_NAMES.title,
        message: this.deps.isTrusted()
          ? SPEAKER_NAMES.message
          : `${SPEAKER_NAMES.message} ${SPEAKER_NAMES.macOSAsks}`,
        buttons: [SPEAKER_NAMES.allow, SPEAKER_NAMES.notNow],
        defaultId: ALLOW,
        cancelId: NOT_NOW,
        floating: true,
        signal: asking.signal,
      })
      if (asking.signal.aborted || this.deps.choice() !== undefined) return
      if (response !== ALLOW) {
        this.deps.choose(false)
        return
      }
      this.deps.choose(true)
      if (this.deps.isTrusted()) return
      this.awaitingAccess = true
      this.deps.requestAccess()
    } finally {
      if (this.asking === asking) this.asking = null
    }
  }
}
