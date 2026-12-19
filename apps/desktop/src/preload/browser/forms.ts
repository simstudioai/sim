const MAX_NODES = 10_000
const MAX_FIELDS = 256

export interface LoginTarget {
  username: HTMLInputElement | null
  password: HTMLInputElement | null
}

export function autocompleteTokens(field: HTMLInputElement): string[] {
  return (field.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/)
}

function parentElementAcrossRoots(element: Element): Element | null {
  const root = element.getRootNode()
  return element.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
}

export function isFillable(field: HTMLInputElement): boolean {
  if (!field.isConnected || field.matches(':disabled') || field.readOnly) return false
  const rect = field.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  for (let node: Element | null = field; node; node = parentElementAcrossRoots(node)) {
    if (node.hasAttribute('inert') || node.hasAttribute('hidden')) return false
    if (node.getAttribute('aria-hidden') === 'true') return false
    const style = getComputedStyle(node)
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
    if (style.display === 'none' || style.opacity === '0') return false
  }
  return true
}

/** Bounds work on large pages and visits open shadow roots without modifying the page. */
export function collectLoginFields(): { fields: HTMLInputElement[]; roots: ParentNode[] } {
  const fields: HTMLInputElement[] = []
  const roots: ParentNode[] = [document]
  const pending: Element[] = document.documentElement ? [document.documentElement] : []
  let visited = 0
  while (pending.length && visited < MAX_NODES && fields.length < MAX_FIELDS) {
    const node = pending.pop()!
    visited++
    if (node instanceof HTMLInputElement) fields.push(node)
    const appendChildren = (parent: ParentNode) => {
      const remaining = MAX_NODES - visited - pending.length
      for (let index = Math.min(parent.children.length, remaining) - 1; index >= 0; index--) {
        pending.push(parent.children[index])
      }
    }
    appendChildren(node)
    if (node.shadowRoot) {
      roots.push(node.shadowRoot)
      appendChildren(node.shadowRoot)
    }
  }
  return { fields, roots }
}

export function focusedInput(): HTMLInputElement | null {
  let active = document.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return active instanceof HTMLInputElement ? active : null
}

function isCurrentPassword(field: HTMLInputElement): boolean {
  const tokens = autocompleteTokens(field)
  if (tokens.includes('new-password') || tokens.includes('one-time-code')) return false
  return field.type === 'password' || (field.type === 'text' && tokens.includes('current-password'))
}

function isUsernameCandidate(field: HTMLInputElement): boolean {
  const tokens = autocompleteTokens(field)
  return (
    ['text', 'email', 'tel'].includes(field.type) &&
    !tokens.some((token) =>
      ['new-password', 'current-password', 'one-time-code'].includes(token)
    ) &&
    !/(?:one.?time|otp|verification.?code)/i.test(`${field.name} ${field.id}`)
  )
}

function sameForm(left: HTMLInputElement, right: HTMLInputElement): boolean {
  return left.form === right.form && left.getRootNode() === right.getRootNode()
}

function usernameFor(
  password: HTMLInputElement,
  fields: HTMLInputElement[]
): HTMLInputElement | null {
  const passwordIndex = fields.indexOf(password)
  let previousPassword = -1
  for (let index = passwordIndex - 1; index >= 0; index--) {
    if (
      fields[index].type === 'password' ||
      autocompleteTokens(fields[index]).some(
        (token) => token === 'current-password' || token === 'new-password'
      )
    ) {
      previousPassword = index
      break
    }
  }
  const candidates = fields.filter(
    (field, index) =>
      sameForm(field, password) &&
      isUsernameCandidate(field) &&
      (password.form !== null || (index > previousPassword && index < passwordIndex))
  )
  const explicit = candidates.find((field) => autocompleteTokens(field).includes('username'))
  if (explicit) return explicit
  const named = candidates.find((field) =>
    /(?:user.?name|email|login)/i.test(`${field.name} ${field.id}`)
  )
  if (named) return named
  const preceding = candidates.filter(
    (field) => (password.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
  )
  return preceding.at(-1) ?? candidates[0] ?? null
}

const SIGN_IN_TEXT = /\b(sign\s*in|log\s*in|continue|next)\b/i
const SIGN_IN_SCOPE_DEPTH = 3

/** Names, labels, and placeholders that mark a plain text field as an account identifier. */
const IDENTIFIER_HINT = /(?:user.?name|e.?mail|login|identifier|user.?id)/i

function describesIdentifier(field: HTMLInputElement): boolean {
  const labels = Array.from(field.labels ?? [], (label) => label.textContent ?? '')
  return IDENTIFIER_HINT.test(
    [
      field.name,
      field.id,
      field.placeholder,
      field.getAttribute('aria-label') ?? '',
      ...labels,
    ].join(' ')
  )
}

/**
 * The first step of a two-step sign-in. An explicit `username` hint counts on
 * its own; an email field, or a plain text field named like an account
 * identifier, counts when the surrounding form reads like a sign-in.
 */
function isIdentifierStep(field: HTMLInputElement): boolean {
  if (!isUsernameCandidate(field)) return false
  const tokens = autocompleteTokens(field)
  if (tokens.includes('username')) return true
  if (
    field.type !== 'email' &&
    !tokens.includes('email') &&
    !(field.type === 'text' && describesIdentifier(field))
  )
    return false
  // A form is its own scope; a formless step is the nearest few ancestors, far
  // enough to reach a Next button beside the field's wrapper.
  let scope: Element | null = field.form ?? field.parentElement
  let text = scope ? spacedText(scope) : ''
  for (let depth = 1; !field.form && scope && depth < SIGN_IN_SCOPE_DEPTH; depth++) {
    if (SIGN_IN_TEXT.test(text)) break
    scope = scope.parentElement
    text = scope ? spacedText(scope) : ''
  }
  return SIGN_IN_TEXT.test(text) && !/\b(subscribe|newsletter)\b/i.test(text)
}

/** An element's text with its text nodes kept apart, so `Email` and a `Next` button stay words. */
function spacedText(scope: Element): string {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  while (walker.nextNode()) parts.push(walker.currentNode.nodeValue ?? '')
  return parts.join(' ')
}

/** Selects the focused login first and keeps account creation and OTP inputs out of saved fills. */
export function findLoginTarget(fields: HTMLInputElement[]): LoginTarget | null {
  const fillable = fields.filter(isFillable)
  const focused = focusedInput()
  const passwords = fillable.filter(isCurrentPassword)
  const focusedPassword =
    passwords.find((field) => field === focused) ??
    (focused
      ? passwords.find(
          (field) =>
            sameForm(field, focused) &&
            (field.form !== null || usernameFor(field, fillable) === focused)
        )
      : undefined)
  if (focused && !focusedPassword && fillable.includes(focused) && isIdentifierStep(focused)) {
    return { username: focused, password: null }
  }
  const password = focusedPassword ?? passwords[0]
  if (password) return { username: usernameFor(password, fillable), password }
  const identifiers = fillable.filter(isIdentifierStep)
  const username = identifiers.find((field) => field === focused) ?? identifiers[0]
  return username ? { username, password: null } : null
}

/** A login the user is typing into: the fields to read once it is submitted. */
export interface LoginCaptureFields {
  username: HTMLInputElement | null
  passwords: HTMLInputElement[]
}

/** A field holding a password, including a text field the page declares as one. */
export function isPasswordInput(field: HTMLInputElement): boolean {
  const tokens = autocompleteTokens(field)
  if (tokens.includes('one-time-code')) return false
  return (
    field.type === 'password' ||
    (field.type === 'text' &&
      (tokens.includes('current-password') || tokens.includes('new-password')))
  )
}

/**
 * The fields behind a password the user typed into, kept as element references
 * so they can still be read after the page removes the form. Covers sign-up and
 * change-password forms too, whose passwords {@link findLoginTarget} never fills.
 */
export function loginCaptureFieldsFor(
  password: HTMLInputElement,
  fields: HTMLInputElement[]
): LoginCaptureFields | null {
  if (!isPasswordInput(password)) return null
  const fillable = fields.filter(isFillable)
  // Without a form there is no telling which nearby passwords belong together, so only this one.
  const passwords = password.form
    ? fillable.filter((field) => isPasswordInput(field) && sameForm(field, password))
    : [password]
  return {
    username: fillable.includes(password) ? usernameFor(password, fillable) : null,
    passwords: passwords.includes(password) ? passwords : [password],
  }
}

/**
 * The login a submitted form holds, or null when it holds no clear password.
 * With several password fields, the new password is the value typed twice
 * (new and confirm); a form whose values disagree otherwise is ambiguous.
 */
export function readLoginCapture(
  fields: LoginCaptureFields
): { username: string; password: string } | null {
  const values = fields.passwords.map((field) => field.value).filter(Boolean)
  const distinct = new Set(values)
  const repeated = new Set(values.filter((value, index) => values.indexOf(value) !== index))
  const password =
    distinct.size === 1 ? values[0] : repeated.size === 1 ? [...repeated][0] : undefined
  return password ? { username: fields.username?.value.trim() ?? '', password } : null
}

/** Includes field purpose so changing an existing input invalidates its old authorization. */
export function targetSignature(target: LoginTarget | null): string {
  return [target?.username, target?.password]
    .map((field) => (field ? `${field.type}|${field.autocomplete}|${field.name}|${field.id}` : ''))
    .join('\n')
}

export function sameTarget(left: LoginTarget | null, right: LoginTarget | null): boolean {
  return left?.username === right?.username && left?.password === right?.password
}
