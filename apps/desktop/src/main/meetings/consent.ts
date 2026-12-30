import { clipboard } from 'electron'
import { showShellDialog } from '@/main/dialogs'
import { CONSENT } from '@/main/meetings/wording'

const CONTINUE = 0
const COPY = 1
const CANCEL = 2

/**
 * Reminds the person to tell the others, saying so when the notice the organization has posted in
 * the call's chat could not be; whether they chose to continue.
 */
export async function askConsent(
  signal: AbortSignal,
  organization: string | null,
  keepsAudio: boolean,
  notPosted: boolean
): Promise<boolean> {
  const reminder = notPosted ? CONSENT.notPosted : CONSENT.reminder
  const { response } = await showShellDialog({
    title: CONSENT.title,
    message: organization ? `${reminder}\n\n${CONSENT.organization(organization)}` : reminder,
    buttons: ['Continue', 'Copy notice', 'Cancel'],
    // Over someone's typing, so a key meant for another app must not begin a recording.
    defaultId: CANCEL,
    cancelId: CANCEL,
    floating: true,
    staysOpen: {
      button: COPY,
      pressedLabel: 'Copied',
      onPress: () => clipboard.writeText(CONSENT.notice(keepsAudio)),
    },
    signal,
  })
  return response === CONTINUE
}
