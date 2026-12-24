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
  loginCaptureFieldsFor,
  type LoginTarget,
  readLoginCapture,
  sameTarget,
  targetSignature,
} from '@/preload/browser/forms'
import {
  type CredentialFillRequest,
  type CredentialFillStatus,
  type CredentialFormReport,
  type CredentialLoginCapture,
  type CredentialPasswordTyped,
  type CredentialPickerKey,
  type CredentialPickerState,
  MAX_SECRET_VALUE_LENGTH,
} from '@/shared/browser-credentials'
import { isPageKey } from '@/shared/page-keys'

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
/** A password the agent filled, with its field and the type that field had. */
interface AgentFill {
  field: HTMLInputElement
  secret: string
  type: string
}
/**
 * Each typed-into field's id, under which main keeps only its latest value. A submitted login's
 * fields get new ids, so clearing one for another try never forgets the password already sent.
 */
const passwordFieldIds = new WeakMap<HTMLInputElement, string>()
/**
 * Every field seen holding a password on this page, so one a reveal toggle turned into a text
 * field stays one after its login is submitted and the capture is gone.
 */
const passwordFields = new WeakSet<HTMLInputElement>()
/** Passwords the agent filled on this page. */
const agentFills: AgentFill[] = []
let agentGuard: MutationObserver | null = null
let agentGuardUntil = 0
/** How long the page stays watched after the last filled field leaves it. */
const AGENT_GUARD_GRACE_MS = 60_000
/** The last submit event of each form, read when the form builds its data. */
const submits = new WeakMap<HTMLFormElement, SubmitEvent>()
/** What a person presses to send a login, as opposed to a link or a toggle. */
const SUBMIT_CONTROL = 'button, input[type=submit], input[type=image], [role=button]'
/** Whether the trusted account list is open for this page, and a row in it highlighted. */
let picker: CredentialPickerState = { open: false, highlighted: false }
const observer = new MutationObserver(scheduleRescan)

function scan(): void {
  const { fields, roots } = collectLoginFields()
  for (const field of fields) if (isPasswordInput(field)) passwordFields.add(field)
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
  for (const field of capture?.passwords ?? []) passwordFieldIds.delete(field)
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

/**
 * Sends a password the user typed to main on each keystroke, read as the trusted keystroke
 * lands, so main strikes it from everything the agent reads with no window in between: the
 * agent may reach this tab only later, after the page has copied the password elsewhere. An
 * emptied field is sent too, so a half-typed value does not stay struck.
 */
function sendTypedPassword(field: HTMLInputElement): void {
  if (!field.value && !passwordFieldIds.has(field)) return
  if (field.value.length > MAX_SECRET_VALUE_LENGTH) return
  let fieldId = passwordFieldIds.get(field)
  if (!fieldId) {
    fieldId = generateId()
    passwordFieldIds.set(field, fieldId)
  }
  const typed: CredentialPasswordTyped = { origin: location.origin, fieldId, password: field.value }
  ipcRenderer.send('browser-credentials:password-typed', typed)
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
 * Keeps a password the agent filled out of its page reads and screenshots, so
 * the agent can sign in with a login it can never read. The field stays
 * masked, and copies of the password are cleared: on any change to the page,
 * in the same microtask, before any later script (the agent's own page reads
 * included) runs; and after every click, keystroke and change, for a copy a
 * page made without changing its structure.
 */
function maskField(field: HTMLInputElement): void {
  field.style.setProperty('-webkit-text-security', 'disc', 'important')
}

function guardAgentFill(field: HTMLInputElement, secret: string): AgentFill {
  maskField(field)
  const fill = { field, secret, type: field.type }
  agentFills.push(fill)
  agentGuardUntil = Number.POSITIVE_INFINITY
  agentGuard ??= new MutationObserver(sweepChanges)
  for (const root of collectLoginFields().roots) observeForCopies(root)
  return fill
}

/** The attributes that can show a password, unmask its field, or reveal a field holding a copy. */
const GUARDED_ATTRIBUTES = [
  'type',
  'style',
  'class',
  'hidden',
  'placeholder',
  'value',
  'autocomplete',
  'slot',
]

function observeForCopies(root: Node): void {
  agentGuard?.observe(root, {
    childList: true,
    subtree: true,
    attributeFilter: GUARDED_ATTRIBUTES,
  })
}

/**
 * Whether the page is still watched. It is while a filled field is on the page,
 * and for a short while after the last one leaves, since a reveal that swaps
 * the field out can copy its value a moment later.
 */
function guarding(): boolean {
  if (!agentGuard) return false
  if (!agentFills.length) {
    agentGuard.disconnect()
    agentGuard = null
    return false
  }
  if (agentFills.some((fill) => fill.field.isConnected)) {
    agentGuardUntil = Number.POSITIVE_INFINITY
    return true
  }
  if (agentGuardUntil === Number.POSITIVE_INFINITY) {
    agentGuardUntil = Date.now() + AGENT_GUARD_GRACE_MS
    // Ends the watch on time even when nothing on the page happens after it.
    setTimeout(guarding, AGENT_GUARD_GRACE_MS + 1)
  }
  if (Date.now() <= agentGuardUntil) return true
  agentGuard.disconnect()
  agentGuard = null
  // Every filled field has left the page; nothing of the passwords stays behind.
  for (const fill of agentFills.splice(0)) {
    if (fill.field.value === fill.secret) clearField(fill.field)
  }
  return false
}

type TextField = HTMLInputElement | HTMLTextAreaElement

/**
 * Clears a password the agent filled from a field it was copied into where it
 * would show, as the value or the placeholder, or from a filled field that
 * changed type or left the page. A copy in a masked or hidden field is left:
 * sites mirror the password into those to submit it, and main strikes the
 * value from anything the agent reads.
 */
function clearCopies(fields: Iterable<TextField>): void {
  for (const fill of agentFills) {
    const moved = !fill.field.isConnected || fill.field.type !== fill.type
    if (moved && fill.field.value === fill.secret) clearField(fill.field)
    // A page that unmasks the field has it masked again before anything can capture it.
    else if (fill.field.style.getPropertyValue('-webkit-text-security') !== 'disc')
      maskField(fill.field)
  }
  const isSecret = (text: string) => agentFills.some((fill) => fill.secret === text)
  for (const field of fields) {
    if (field.type === 'password' || field.type === 'hidden') continue
    if (agentFills.some((fill) => fill.field === field)) continue
    if (isSecret(field.value)) clearField(field)
    if (isSecret(field.placeholder)) field.removeAttribute('placeholder')
  }
}

/** The text fields in and under `node`. */
function textFieldsOf(node: ParentNode): TextField[] {
  return Array.from(node.querySelectorAll<TextField>('input, textarea'))
}

/** The fields a batch of page changes touched, and any shadow root they added, now watched too. */
function sweepChanges(records: MutationRecord[]): void {
  if (!guarding()) return
  const touched = new Set<TextField>()
  // One walk over what was added finds its fields and its open shadow roots, whose fields are
  // out of reach of the walk and of `querySelectorAll` on the host's ancestors.
  const visit = (node: Node) => {
    if (!(node instanceof Element || node instanceof ShadowRoot)) return
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT)
    for (let current: Node | null = node; current; current = walker.nextNode()) {
      if (current instanceof HTMLInputElement || current instanceof HTMLTextAreaElement)
        touched.add(current)
      if (current instanceof Element && current.shadowRoot) {
        observeForCopies(current.shadowRoot)
        visit(current.shadowRoot)
      }
    }
  }
  for (const record of records) {
    const { target } = record
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
      touched.add(target)
    for (const node of record.addedNodes) visit(node)
  }
  clearCopies(touched)
}

/** Every field on the page, for a copy made without a change the observer reports. */
function sweepAgentFill(): void {
  if (!guarding()) return
  const { roots } = collectLoginFields()
  for (const root of roots) observeForCopies(root)
  clearCopies(roots.flatMap(textFieldsOf))
}

function clearField(field: TextField): void {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, '')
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
    formProperty(form, 'action'),
    ...submittersOf(form)
      .filter((submitter) => submitter.hasAttribute('formaction'))
      .map((submitter) => submitter.formAction),
  ]
  return targets.some((target) => {
    try {
      return Boolean(target) && new URL(target).origin !== location.origin
    } catch {
      return true
    }
  })
}

/**
 * Whether a login declares it submits a named password in the page address,
 * where the agent would read it back: an explicit GET form, or a button that
 * overrides the method to GET. A form with no method at all usually has its
 * submit taken over by the site's script; if it is submitted natively anyway,
 * the `formdata` scrub below keeps the password out of the address.
 */
function sendsInAddress(password: HTMLInputElement): boolean {
  const form = password.form
  if (!form || !password.name) return false
  return (
    Element.prototype.getAttribute.call(form, 'method')?.trim().toLowerCase() === 'get' ||
    submittersOf(form).some(
      (submitter) => submitter.hasAttribute('formmethod') && submitter.formMethod === 'get'
    )
  )
}

/**
 * A form's own property, read past any field the page named after it: a form
 * with `<input name="elements">` otherwise answers with that field.
 */
function formProperty<K extends 'elements' | 'action' | 'method'>(
  form: HTMLFormElement,
  key: K
): HTMLFormElement[K] {
  return Reflect.get(HTMLFormElement.prototype, key, form)
}

/** The form's own submit controls, including ones placed outside it with a `form` attribute. */
function submittersOf(form: HTMLFormElement): Array<HTMLButtonElement | HTMLInputElement> {
  return Array.from(formProperty(form, 'elements')).filter(
    (element): element is HTMLButtonElement | HTMLInputElement =>
      (element instanceof HTMLButtonElement && element.type === 'submit') ||
      (element instanceof HTMLInputElement &&
        (element.type === 'submit' || element.type === 'image'))
  )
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
  // Agent fills go only to a form that submits to the site the user allowed, and never to one that
  // would carry the password in the page address the agent can read.
  if (
    payload.agent &&
    (writes.some(([field]) => postsElsewhere(field)) ||
      (intended.password !== null && payload.password && sendsInAddress(intended.password)))
  )
    return 'refused'
  const focusedBefore = focusedInput()
  const password = intended.password && payload.password ? intended.password : null
  // Guarded before the page sees any event, so no page reaction can reveal it to the agent first.
  const guard =
    payload.agent && password && payload.password
      ? guardAgentFill(password, payload.password)
      : null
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
    // A fill that did not take is no longer watched, so it cannot shadow a later one.
    if (!filled && guard) agentFills.splice(agentFills.indexOf(guard), 1)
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
// honoring it only pushes people toward weaker, reused passwords. Armed on window in the capture
// phase before any page script runs, so no page listener comes first to stop it.
window.addEventListener(
  'input',
  (event) => {
    if (!event.isTrusted || filling) return
    const field = event.composedPath().find((node) => node instanceof HTMLInputElement)
    if (!(field instanceof HTMLInputElement)) return
    // A password field the page's reveal toggle turned into a text field is still one; one the page
    // reuses for something else, such as the email step of the same sign-in, is not.
    const revealed =
      field.type === 'text' &&
      passwordFields.has(field) &&
      !autocompleteTokens(field).some((token) => token === 'username' || token === 'email')
    const captured = capture?.passwords.includes(field) === true
    if (revealed || isPasswordInput(field)) {
      passwordFields.add(field)
      if (!captured) capture = loginCaptureFieldsFor(field, collectLoginFields().fields) ?? capture
      sendTypedPassword(field)
      return
    }
    if (captured) capture = null
    if (field !== target?.username) return
    typedUsername = true
    if (!target?.password) identifier = field
    scheduleRescan()
  },
  true
)
// A form submitted as GET would carry the agent's password in the address; take it out of the
// data the form sends, whatever the page changed since the fill.
document.addEventListener(
  'submit',
  (event) => {
    if (event.target instanceof HTMLFormElement && event instanceof SubmitEvent)
      submits.set(event.target, event)
  },
  true
)
document.addEventListener(
  'formdata',
  (event) => {
    const form = event.target
    if (!agentFills.length || !(form instanceof HTMLFormElement)) return
    // Only the browser's own navigation: its data is built once the submit event has finished
    // unprevented. A page's `new FormData(form)` in or after its handler is left alone.
    const submit = submits.get(form)
    if (!submit || submit.eventPhase !== Event.NONE || submit.defaultPrevented) return
    submits.delete(form)
    const submitter = submit.submitter
    const method =
      (submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement) &&
      submitter.hasAttribute('formmethod')
        ? submitter.formMethod
        : formProperty(form, 'method')
    if (method !== 'get') return
    for (const [key, value] of [...event.formData.entries()]) {
      if (agentFills.some((fill) => fill.secret === value)) event.formData.delete(key)
    }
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
// A page can copy a password into a field without changing its structure; look after every
// click, keystroke and change, once the page's own handlers and the work they queued have run.
// Armed on window in the capture phase before any page script runs, so no page listener comes
// first to stop it; run once per task however many events it saw.
let sweepQueued = false
for (const type of ['click', 'input', 'change', 'keyup', 'focusout', 'submit']) {
  window.addEventListener(
    type,
    () => {
      if (sweepQueued || !agentFills.length) return
      sweepQueued = true
      setTimeout(() => {
        sweepQueued = false
        sweepAgentFill()
      }, 0)
    },
    true
  )
}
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
// listener has had the key: Sim acts on a page key (Mod+F, Mod+E, Mod+P, Mod+G) only when the
// page left it alone.
window.addEventListener(
  'keydown',
  (event) => {
    const key = event.key.toLowerCase()
    if (!event.isTrusted || !isPageKey(key) || !(event.metaKey || event.ctrlKey)) {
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
