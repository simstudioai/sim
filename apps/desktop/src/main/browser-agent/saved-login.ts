import type { AgentSignInResult } from '@/main/browser-credentials/fill'

/**
 * Page function: focuses a login field the agent named, so the browser
 * preload reports the login around it. Never reads or writes a value.
 */
export function focusLoginField(id: number): unknown {
  const resolver = window.__simAgentResolveElement
  const element = resolver ? resolver(id)?.element : (window.__simAgentElements || [])[id]
  if (!element?.isConnected) return { error: 'stale', reason: window.__simAgentStaleReason }
  if (String(element.tagName).toUpperCase() !== 'INPUT') return { error: 'not-login-field' }
  const field = element as HTMLInputElement
  if (!['text', 'email', 'tel', 'password'].includes(String(field.type).toLowerCase()))
    return { error: 'not-login-field' }
  if (field.disabled || field.readOnly) return { error: 'not-login-field' }
  field.focus()
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return { focused: active === field }
}

const NOT_ALLOWED_NOTES: Record<
  Extract<AgentSignInResult, { status: 'not_allowed' }>['reason'],
  string
> = {
  declined:
    'The user did not allow signing in to this site (as that username, if you gave one), or has no saved login by that name. Do not call this again for it; ask the user how to proceed.',
  'cannot-ask':
    'The user has not allowed signing in to this site yet, and the browser panel is not open to ask them. Ask the user to open the browser panel and try again, or to sign in themselves.',
  'no-answer':
    'The user did not answer the request to sign in to this site. Ask the user whether to sign in with their saved login, then try again.',
  'unsafe-form':
    'This sign-in form would send the password somewhere it could be read back, so Sim will not fill it for you. Ask the user to sign in in the visible browser.',
}

/** The agent's whole view of a saved-login fill: a status and what to do next, never a secret. */
export function describeSavedLoginResult(result: AgentSignInResult): {
  status: AgentSignInResult['status']
  note: string
} {
  switch (result.status) {
    case 'filled':
      return {
        status: 'filled',
        note: 'Filled a login the user saved for this site. Submit the form (for example with its sign-in button), then take a fresh browser_snapshot. A two-step sign-in needs this again on the password step.',
      }
    case 'no_saved_login':
      return {
        status: 'no_saved_login',
        note: 'The user has no saved login for this site. Ask the user to sign in in the visible browser, then take a fresh browser_snapshot.',
      }
    case 'not_allowed':
      return {
        status: 'not_allowed',
        note: NOT_ALLOWED_NOTES[result.reason],
      }
    case 'stale':
      return {
        status: 'stale',
        note: 'No sign-in form was found at that element, or the page changed during the fill. Take a fresh browser_snapshot and call this on the current username, email, or password field.',
      }
  }
}
