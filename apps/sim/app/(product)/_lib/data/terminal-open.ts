import { isTerminalAvailable, openTerminal } from '@/lib/terminal/transport'
import { toast } from '@/lib/toast/sink'

/** Whether this window can open a desktop shell: the desktop app with its terminal enabled. */
export const canOpenPanelTerminal = isTerminalAvailable

/**
 * Opens a shell in the chat's desktop terminal group, the panel launcher's Terminal row
 * (docs/platform-brief.md L551). Its tab appears through the chat's terminal resources.
 */
export function openPanelTerminal(scopeId: string) {
  void openTerminal(undefined, scopeId).catch(() => {
    toast.error('Could not open a new terminal. Please try again.')
  })
}
