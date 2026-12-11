import type { MeetingClient } from '@/main/meetings/client'
import { MeetingRequestError } from '@/main/meetings/client'

const RECHECK_MS = 5 * 60_000
/**
 * After Sim said no, which seldom changes soon. A new session or account checks at once; another
 * organization in the same account waits for the next check.
 */
const REFUSED_RECHECK_MS = 60 * 60_000

/** Where this person can record meetings. */
export interface MeetingAccess {
  organizationId: string
}

interface AccessWatchDeps {
  /**
   * The organization the person is in, or null when they are in none; throws when unknown. Given
   * the session's organization when it was just read.
   */
  readOrganizationId(sessionOrganizationId?: string | null): Promise<string | null>
  client: Pick<MeetingClient, 'readConsentReminder'>
  isRecording(): boolean
  onChange(access: MeetingAccess | null): void
}

/**
 * Keeps an eye on whether this person can record meetings at all. Only Sim's own yes shows
 * anything, and only its own no takes it away again, so a lost connection changes nothing. A
 * recording under way can always be stopped, so it is never taken away during one.
 */
export class AccessWatch {
  private access: MeetingAccess | null = null
  private timer: NodeJS.Timeout | null = null
  private checks = 0

  constructor(private readonly deps: AccessWatchDeps) {}

  get current(): MeetingAccess | null {
    return this.access
  }

  /** Asks again now, given the session's organization when the caller has just read it. */
  async check(sessionOrganizationId?: string | null): Promise<void> {
    const check = ++this.checks
    this.checkIn(RECHECK_MS)
    const organizationId = await this.deps
      .readOrganizationId(sessionOrganizationId)
      .catch(() => null)
    if (!organizationId || check !== this.checks) return
    const allowed = await this.ask(organizationId)
    if (check !== this.checks) return
    if (allowed) this.set({ organizationId })
    else if (this.deps.isRecording()) return
    else if (allowed === false) {
      this.set(null)
      this.checkIn(REFUSED_RECHECK_MS)
    } else if (this.access?.organizationId !== organizationId) this.set(null)
  }

  /** The person signed out. */
  clear(): void {
    this.checks += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.set(null)
  }

  private checkIn(delayMs: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.check(), delayMs)
  }

  /** Null when there is no telling. */
  private async ask(organizationId: string): Promise<boolean | null> {
    try {
      await this.deps.client.readConsentReminder(organizationId)
      return true
    } catch (error) {
      return error instanceof MeetingRequestError && !error.transient ? false : null
    }
  }

  private set(access: MeetingAccess | null): void {
    if (access?.organizationId === this.access?.organizationId) return
    this.access = access
    this.deps.onChange(access)
  }
}
