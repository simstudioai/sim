/** Bounds every saved login and every typed one main accepts. */
export const MAX_CREDENTIAL_ORIGIN_LENGTH = 2_048
export const MAX_LOGIN_NAME_LENGTH = 4_096
export const MAX_SECRET_VALUE_LENGTH = 65_536
/** Longest typed password main remembers: each one is kept in many encoded forms. */
export const MAX_TYPED_PASSWORD_LENGTH = 512

export interface CredentialFieldBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Discovery state for the page's login form. The one input value it carries is
 * `usernamePrefix`, what the user has typed into the username field, so the
 * trusted picker can narrow its accounts; passwords never travel this way.
 */
export interface CredentialFormReport {
  origin: string
  targetId: string | null
  hasLoginForm: boolean
  hasPasswordField: boolean
  bounds: CredentialFieldBounds | null
  usernamePrefix?: string
  /** Focus is in the login's own username or password field. */
  focusedInLogin?: boolean
}

/** `refused` is the page refusing an agent fill: its form would send the password off-site or into the address. */
export type CredentialFillStatus = 'filled' | 'stale-target' | 'failed' | 'refused'

export interface CredentialFillRequest {
  requestId: string
  targetId: string
  origin: string
  username: string
  password?: string
  /** The agent asked; the page must post to its own origin and the password stays hidden. */
  agent?: true
}

export interface CredentialFillResult {
  requestId: string
  status: CredentialFillStatus
}

/**
 * What the user typed into a login, sent by the browser preload to main when
 * the login is submitted. Main holds it only long enough to ask whether to save
 * it; it never reaches the Sim web app or the agent.
 */
export interface CredentialLoginCapture {
  origin: string
  username: string
  password: string
}

/**
 * A password the user typed, sent by the browser preload to main on each
 * keystroke, so main can strike it from everything the agent reads. A later
 * value from the same field replaces it, and an empty one forgets it.
 */
export interface CredentialPasswordTyped {
  origin: string
  fieldId: string
  password: string
}

export interface CredentialPickerAccount {
  id: string
  username: string
  /** The other subdomain a same-site login was saved for; absent for this exact site. */
  site?: string
  /** The site's favicon as a `data:image/` URL, copied at import; never fetched. */
  icon?: string
}

/** Keys the page forwards to the open picker, so focus never leaves the field. */
export type CredentialPickerKey = 'next' | 'previous' | 'accept'

/** What the page needs to know to route its own Arrow and Enter keys. */
export interface CredentialPickerState {
  open: boolean
  /** A row is highlighted, so Enter fills it instead of submitting the form. */
  highlighted: boolean
}

/** What the trusted picker window shows; none of it is secret. */
export type CredentialPickerConfiguration =
  | {
      kind: 'fill'
      origin: string
      accounts: CredentialPickerAccount[]
      /** The registrable domain same-site rows are grouped under. */
      domain?: string
      /** The row an Arrow key opened the list on. */
      highlighted?: string
      /** Present when the picker can open Settings → Passwords. */
      canManage?: boolean
    }
  | { kind: 'save'; origin: string; username: string; update: boolean }
  | { kind: 'agent-sign-in'; origin: string; account: CredentialPickerAccount }

/** The user's answer to a save or agent sign-in prompt. */
export type CredentialPromptResponse =
  | { action: 'save' }
  | { action: 'never' }
  | { action: 'allow'; id: string }
  | { action: 'deny' }
  | { action: 'dismiss' }

/** Only the bundled account picker receives this bridge; it never receives a password. */
export interface CredentialPickerApi {
  configuration(): Promise<CredentialPickerConfiguration>
  /** Replays later narrowing of the fill list, as the user types a username. */
  onConfiguration(callback: (configuration: CredentialPickerConfiguration) => void): void
  /** Arrow keys pressed in the page's field, which keeps focus. */
  onNavigate(callback: (step: 1 | -1) => void): void
  /** Reports the highlighted row, which Enter in the page's field fills. */
  highlight(id: string | null): void
  select(id: string): Promise<CredentialFillStatus>
  respond(response: CredentialPromptResponse): Promise<boolean>
  manage(): void
  dismiss(): void
  resize(height: number): void
}
