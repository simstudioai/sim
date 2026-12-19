import { generateId } from '@sim/utils/id'
import { ipcRenderer } from 'electron'
import {
  autocompleteTokens,
  collectLoginFields,
  findLoginTarget,
  focusedInput,
  isFillable,
  isPasswordInput,
  type LoginCaptureFields,
  type LoginTarget,
  loginCaptureFieldsFor,
  readLoginCapture,
  sameTarget,
  targetSignature,
} from '@/preload/browser/forms'
import type {
  CredentialFillRequest,
  CredentialFillStatus,
  CredentialFormReport,
  CredentialLoginCapture,
  CredentialPickerKey,
  CredentialPickerState,
} from '@/shared/browser-credentials'

const RESCAN_DELAY_MS = 250
const INITIAL_RESCAN_DELAYS_MS = [250, 750, 1_500, 3_000] as const
const MAX_USERNAME_PREFIX_LENGTH = 256
let target: LoginTarget | null = null
let signature = ''
let targetId: string | null = null
let lastReported = ''
let timer: ReturnType<typeof setTimeout> | null = null
let initialScansScheduled = false
let filling = false
/** A password the user typed, read again when its login is submitted. */
let capture: LoginCaptureFields | null = null
/** The first step of a two-step sign-in the user typed a username into. */
let identifier: HTMLInputElement | null = null
/** The user pressed Enter or a button after typing, so the login may have been sent. */
let attempted = false
/** The user typed into the username field, so its value narrows the account list. */
let typedUsername = false
/** The password the agent filled on this page, watched until the page goes. */
let agentFill: { field: HTMLInputElement; secret: string; guard: MutationObserver } | null = null
/** What a person presses to send a login, as opposed to a link or a toggle. */
const SUBMIT_CONTROL = 'button, input[type=submit], input[type=image], [role=button]'
/** Whether the trusted account list is open for this page, and a row in it highlighted. */
let picker: CredentialPickerState = { open: false, highlighted: false }
const observer = new MutationObserver(scheduleRescan)

function scan(): void {
  const { fields, roots } = collectLoginFields()
  const next = findLoginTarget(fields)
  const nextSignature = targetSignature(next)
  if (!sameTarget(target, next) || signature !== nextSignature) {
    targetId = next ? generateId() : null
  }
  target = next
  signature = nextSignature
  observer.disconnect()
  for (const root of roots) {
    if (root === document && !document.documentElement) continue
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'type',
        'autocomplete',
        'name',
        'id',
        'disabled',
        'readonly',
        'class',
        'style',
        'hidden',
        'inert',
        'aria-hidden',
      ],
    })
  }
}

/**
 * Hands a submitted login to main, which asks the user whether to save it. A
 * username alone is the first step of a two-step sign-in, kept so the password
 * step can be saved under it.
 */
function submitCapture(): void {
  const login = capture ? readLoginCapture(capture) : null
  const username = identifier?.value.trim() ?? ''
  capture = null
  identifier = null
  attempted = false
  if (!login && !username) return
  const submitted: CredentialLoginCapture = {
    origin: location.origin,
    username: login?.username || username,
    password: login?.password ?? '',
  }
  ipcRenderer.send('browser-credentials:login-submitted', submitted)
}

function report(): void {
  scan()
  // A reveal that swaps the field out shows up here, on the mutation that replaced it.
  sweepAgentFill()
  // A login whose fields went away after the user sent it was submitted without
  // navigating, as most fetch and XHR sign-ins are. A disabled field is still there.
  if (
    attempted &&
    ((capture && !capture.passwords.some(isPresent)) || (identifier && !isPresent(identifier)))
  ) {
    submitCapture()
  }
  const focused = focusedInput()
  const rect =
    focused && (focused === target?.username || focused === target?.password)
      ? focused.getBoundingClientRect()
      : null
  const visible =
    rect && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
  // What the user typed keeps narrowing the list after they move on to the password.
  const usernamePrefix =
    typedUsername && target?.username
      ? target.username.value.trim().slice(0, MAX_USERNAME_PREFIX_LENGTH)
      : ''
  const state: CredentialFormReport = {
    origin: location.origin,
    targetId,
    hasLoginForm: target !== null,
    hasPasswordField: target?.password != null,
    bounds: visible ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
    ...(rect ? { focusedInLogin: true } : {}),
    ...(usernamePrefix ? { usernamePrefix } : {}),
  }
  const fingerprint = JSON.stringify(state)
  if (fingerprint === lastReported) return
  lastReported = fingerprint
  ipcRenderer.send('browser-credentials:form-state', state)
}

function isPresent(field: HTMLInputElement): boolean {
  return field.isConnected && (field.disabled || field.readOnly || isFillable(field))
}

function scheduleRescan(): void {
  if (timer !== null || filling) return
  timer = setTimeout(() => {
    timer = null
    report()
  }, RESCAN_DELAY_MS)
}

function initialize(): void {
  report()
  if (initialScansScheduled) return
  initialScansScheduled = true
  for (const delay of INITIAL_RESCAN_DELAYS_MS) setTimeout(report, delay)
}

/**
 * Fills the focused field the way a person would: the value with composed
 * input and change events that reach framework listeners across shadow
 * boundaries, a keystroke for forms that only enable their button on key
 * events, then blur, which is when many forms validate.
 */
function setFieldValue(field: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Input value setter unavailable')
  setter.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  field.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  for (const type of ['keydown', 'keyup']) {
    field.dispatchEvent(
      new KeyboardEvent(type, { bubbles: true, composed: true, key: 'Unidentified' })
    )
  }
  field.blur()
}

/**
 * Declares a filled password as one, so the agent's page reads keep redacting
 * it even if the page's reveal toggle turns it into a text field.
 */
function markSecret(field: HTMLInputElement): void {
  const tokens = autocompleteTokens(field)
  if (tokens.includes('current-password') || tokens.includes('new-password')) return
  field.setAttribute('autocomplete', [...tokens, 'current-password'].join(' ').trim())
}

/**
 * Keeps a password the agent filled out of its screenshots, so the agent can
 * sign in with a login it can never read: the field stays masked, a reveal
 * toggle that turns it into a text field clears it, and so does one that swaps
 * in a new field holding the same value.
 */
function guardAgentFill(field: HTMLInputElement, secret: string): void {
  field.style.setProperty('-webkit-text-security', 'disc', 'important')
  agentFill?.guard.disconnect()
  const guard = new MutationObserver(sweepAgentFill)
  guard.observe(field, { attributes: true, attributeFilter: ['type'] })
  agentFill = { field, secret, guard }
}

/** Clears every copy of the agent's password that has left a masked password field. */
function sweepAgentFill(): void {
  if (!agentFill) return
  const { field, secret } = agentFill
  if (field.isConnected && field.type === 'password') return
  clearField(field)
  for (const input of collectLoginFields().fields) {
    if (input.value === secret) clearField(input)
  }
}

function clearField(field: HTMLInputElement): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '')
  field.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
}

/**
 * Whether a login's form posts somewhere other than the page's own origin,
 * through its action (resolved against any `<base>`) or a button's `formaction`.
 * A formless login is sent by the site's own script, which can read the field
 * anyway, so it is the site's to trust.
 */
function postsElsewhere(field: HTMLInputElement): boolean {
  const form = field.form
  if (!form) return false
  const targets = [
    form.action,
    ...Array.from(form.querySelectorAll<HTMLElement>('[formaction]'), (submitter) =>
      submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement
        ? submitter.formAction
        : ''
    ),
  ]
  return targets.some((target) => {
    try {
      return Boolean(target) && new URL(target).origin !== location.origin
    } catch {
      return true
    }
  })
}

async function fill(payload: CredentialFillRequest): Promise<CredentialFillStatus> {
  if (payload.origin !== location.origin || payload.targetId !== targetId || filling)
    return 'stale-target'
  const intended = target
  scan()
  if (!intended || payload.targetId !== targetId || !sameTarget(intended, target))
    return 'stale-target'
  const intendedSignature = signature
  const writes: Array<[HTMLInputElement, string]> = []
  if (intended.username && payload.username) writes.push([intended.username, payload.username])
  if (intended.password && payload.password) writes.push([intended.password, payload.password])
  if (!writes.length) return 'failed'
  // Agent fills go only to a form that submits to the site the user allowed.
  if (payload.agent && writes.some(([field]) => postsElsewhere(field))) return 'failed'
  const focusedBefore = focusedInput()
  const password = intended.password && payload.password ? intended.password : null
  // Guarded before the page sees any event, so no page reaction can reveal it to the agent first.
  if (payload.agent && password && payload.password) guardAgentFill(password, payload.password)
  let filled = false
  filling = true
  try {
    for (const [field, value] of writes) {
      if (!isFillable(field) || targetSignature(intended) !== intendedSignature)
        return 'stale-target'
      // Focused first, so a page that swaps its form on focus is caught before the value lands.
      field.focus()
      if (!sameTarget(intended, findLoginTarget(collectLoginFields().fields))) return 'stale-target'
      setFieldValue(field, value)
    }
    const resume = focusedBefore?.isConnected ? focusedBefore : writes.at(-1)?.[0]
    resume?.focus()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (!writes.every(([field, value]) => isFillable(field) && field.value === value))
      return 'failed'
    if (password) markSecret(password)
    filled = true
    return 'filled'
  } catch {
    return 'failed'
  } finally {
    // A login that did not take leaves no saved password behind in the page.
    if (!filled && password && password.value === payload.password) clearField(password)
    filling = false
    scheduleRescan()
  }
}

ipcRenderer.on('browser-credentials:fill', (_event, payload: CredentialFillRequest) => {
  void fill(payload).then((status) => {
    ipcRenderer.send('browser-credentials:fill-result', { requestId: payload.requestId, status })
  })
})
// Main asks after a same-document navigation, which leaves a submitted login's
// fields in place, and when the agent needs the form it just focused.
ipcRenderer.on('browser-credentials:picker-state', (_event, state: CredentialPickerState) => {
  picker = { open: state?.open === true, highlighted: state?.highlighted === true }
})
ipcRenderer.on('browser-credentials:rescan', (_event, reason?: 'navigation' | 'agent') => {
  if (reason !== 'agent' && attempted) submitCapture()
  typedUsername = false
  target = null
  targetId = null
  lastReported = ''
  scheduleRescan()
})

// Only typing counts: a value Sim filled is already saved, and a page script
// setting a field never produces a trusted event. Like Chrome, a login's
// `autocomplete=off` is ignored: sites set it to stop password managers, and
// honoring it only pushes people toward weaker, reused passwords.
document.addEventListener(
  'input',
  (event) => {
    if (!event.isTrusted || filling) return
    const field = event.composedPath().find((node) => node instanceof HTMLInputElement)
    if (!(field instanceof HTMLInputElement)) return
    if (isPasswordInput(field)) {
      if (!capture?.passwords.includes(field)) {
        capture = loginCaptureFieldsFor(field, collectLoginFields().fields) ?? capture
      }
      return
    }
    if (field !== target?.username) return
    typedUsername = true
    if (!target?.password) identifier = field
    scheduleRescan()
  },
  true
)
document.addEventListener(
  'submit',
  (event) => {
    const form = event.target
    if (
      capture?.passwords.some((field) => field.form === form) ||
      (identifier && identifier.form === form)
    ) {
      submitCapture()
    }
  },
  true
)
window.addEventListener('pagehide', () => {
  if (attempted) submitCapture()
})
// What a person does to send a login: Enter in a field, or a press on anything but a field.
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.isTrusted || event.key !== 'Enter' || picker.highlighted) return
    const focused = focusedInput()
    if (
      focused &&
      (focused === identifier ||
        focused === capture?.username ||
        capture?.passwords.includes(focused))
    )
      attempted = true
  },
  true
)
document.addEventListener(
  'pointerdown',
  (event) => {
    if (!event.isTrusted || !(capture || identifier)) return
    if (
      event.composedPath().some((node) => node instanceof Element && node.matches(SUBMIT_CONTROL))
    )
      attempted = true
  },
  true
)

document.addEventListener('focusin', () => {
  if (filling) return
  report()
  ipcRenderer.send('browser-credentials:picker', 'open')
})
document.addEventListener(
  'pointerdown',
  (event) => {
    const input = event.composedPath().find((node) => node instanceof HTMLInputElement)
    if (input) {
      setTimeout(() => {
        report()
        ipcRenderer.send('browser-credentials:picker', 'open')
      }, 0)
    } else ipcRenderer.send('browser-credentials:picker', 'dismiss')
  },
  true
)
// The account list never takes focus: the field's own Arrow and Enter keys drive it, as in
// Chrome, and are kept from the page only while they belong to the list.
document.addEventListener(
  'keydown',
  (event) => {
    if (!event.isTrusted) return
    if (event.key === 'Escape') {
      ipcRenderer.send('browser-credentials:picker', 'dismiss')
      return
    }
    const focused = focusedInput()
    if (!focused || (focused !== target?.username && focused !== target?.password)) return
    const key: CredentialPickerKey | null =
      event.key === 'ArrowDown'
        ? 'next'
        : event.key === 'ArrowUp' && picker.open
          ? 'previous'
          : event.key === 'Enter' && picker.highlighted
            ? 'accept'
            : null
    if (!key) return
    if (picker.open) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    ipcRenderer.send('browser-credentials:picker', key)
  },
  true
)
document.addEventListener('focusout', (event) => {
  // Focus moving within the page to anything but the login closes the list; a window losing
  // focus has no related target and is main's to handle.
  const next = event.relatedTarget
  if (filling) return
  if (next instanceof Element && next !== target?.username && next !== target?.password) {
    ipcRenderer.send('browser-credentials:picker', 'dismiss')
  }
})
// Registered before any page script, so it always runs, and reads the outcome once every page
// listener has had the key: Sim opens its find bar (Mod+F) or attaches the page to chat (Mod+E)
// only when the page left the key alone.
window.addEventListener(
  'keydown',
  (event) => {
    const key = event.key.toLowerCase()
    if (!event.isTrusted || (key !== 'f' && key !== 'e') || !(event.metaKey || event.ctrlKey)) {
      return
    }
    setTimeout(() => ipcRenderer.send('browser-agent:page-key', key, event.defaultPrevented), 0)
  },
  true
)
document.addEventListener('scroll', scheduleRescan, true)
window.addEventListener('resize', scheduleRescan)
document.addEventListener('readystatechange', scheduleRescan)
document.addEventListener('DOMContentLoaded', initialize)
window.addEventListener('load', initialize)
window.addEventListener('pageshow', initialize)
scan()
