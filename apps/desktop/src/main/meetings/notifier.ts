import { Notification } from 'electron'

interface NotifierDeps {
  /** Whether the person allows desktop notifications, and with sound. */
  preferences: () => { notificationsEnabled: boolean; notificationSounds: boolean }
}

interface MeetingNotification {
  title: string
  body?: string
  /** What pressing it does, and the button that says so. */
  action?: { label: string; run: () => void }
}

/** Shows one notification at a time about a meeting. */
export class MeetingNotifier {
  /** Kept, because macOS forgets the clicks of one that is garbage collected. */
  private shown: Notification | null = null

  constructor(private readonly deps: NotifierDeps) {}

  show({ title, body, action }: MeetingNotification): void {
    this.close()
    const { notificationsEnabled, notificationSounds } = this.deps.preferences()
    if (!notificationsEnabled || !Notification.isSupported()) return
    const notification = new Notification({
      title,
      ...(body ? { body } : {}),
      silent: !notificationSounds,
      ...(action ? { actions: [{ type: 'button' as const, text: action.label }] } : {}),
    })
    if (action) {
      notification.on('click', action.run)
      notification.on('action', action.run)
    }
    this.shown = notification
    notification.show()
  }

  close(): void {
    this.shown?.close()
    this.shown = null
  }
}
