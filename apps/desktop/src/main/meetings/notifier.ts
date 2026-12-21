import { Notification } from 'electron'

interface NotifierDeps {
  /** Whether the person allows desktop notifications, and with sound. */
  preferences: () => { notificationsEnabled: boolean; notificationSounds: boolean }
}

interface MeetingNotificationAction {
  label: string
  run: () => void
}

interface MeetingNotification {
  title: string
  body?: string
  /** Its buttons; pressing the notification itself does what the first one does. */
  actions?: MeetingNotificationAction[]
}

/** Shows one notification at a time about a meeting. */
export class MeetingNotifier {
  /** Kept, because macOS forgets the clicks of one that is garbage collected. */
  private shown: Notification | null = null

  constructor(private readonly deps: NotifierDeps) {}

  show({ title, body, actions = [] }: MeetingNotification): void {
    this.close()
    const { notificationsEnabled, notificationSounds } = this.deps.preferences()
    if (!notificationsEnabled || !Notification.isSupported()) return
    const notification = new Notification({
      title,
      ...(body ? { body } : {}),
      silent: !notificationSounds,
      actions: actions.map(({ label }) => ({ type: 'button' as const, text: label })),
    })
    const [primary] = actions
    if (primary) notification.on('click', primary.run)
    notification.on('action', ({ actionIndex }) => actions[actionIndex]?.run())
    this.shown = notification
    notification.show()
  }

  close(): void {
    this.shown?.close()
    this.shown = null
  }
}
