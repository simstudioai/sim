import { clipboard } from 'electron'
import { showShellDialog } from '@/main/dialogs'
import { CONSENT } from '@/main/meetings/wording'

const CONTINUE = 0
const COPY = 1
const CANCEL = 2

/** Reminds the person to tell the others; whether they chose to continue. */
export async function askConsent(signal: AbortSignal): Promise<boolean> {
  const { response } = await showShellDialog({
    title: CONSENT.title,
    message: CONSENT.reminder,
    buttons: ['Continue', 'Copy notice', 'Cancel'],
    defaultId: CONTINUE,
    cancelId: CANCEL,
    floating: true,
    staysOpen: {
      button: COPY,
      pressedLabel: 'Copied',
      onPress: () => clipboard.writeText(CONSENT.notice),
    },
    signal,
  })
  return response === CONTINUE
}
