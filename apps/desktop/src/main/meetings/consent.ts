import { clipboard } from 'electron'
import { showShellDialog } from '@/main/dialogs'
import { CONSENT } from '@/main/meetings/wording'

const CONTINUE = 0
const COPY = 1
const CANCEL = 2

/** How the person answered the reminder to tell the others. */
export interface ConsentAnswer {
  continued: boolean
  /** They continued, and asked not to be reminded again. */
  remember: boolean
}

/** Reminds the person to tell the others. */
export async function askConsent(
  signal: AbortSignal,
  organization: string | null
): Promise<ConsentAnswer> {
  const { response, checkboxChecked } = await showShellDialog({
    title: CONSENT.title,
    message: organization
      ? `${CONSENT.reminder}\n\n${CONSENT.organization(organization)}`
      : CONSENT.reminder,
    buttons: ['Continue', 'Copy notice', 'Cancel'],
    checkboxLabel: "Don't remind me again",
    // Over someone's typing, so a key meant for another app must not begin a recording.
    defaultId: CANCEL,
    cancelId: CANCEL,
    floating: true,
    staysOpen: {
      button: COPY,
      pressedLabel: 'Copied',
      onPress: () => clipboard.writeText(CONSENT.notice),
    },
    signal,
  })
  const continued = response === CONTINUE
  return { continued, remember: continued && checkboxChecked }
}
