import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { sleep } from '@sim/utils/helpers'
import { BrowserWindow, type WebContents } from 'electron'
import { agentSecrets } from '@/main/browser-credentials/agent-secrets'
import { FillCoordinator, type FillCoordinatorDeps } from '@/main/browser-credentials/fill'
import type { CredentialPicker } from '@/main/browser-credentials/picker'
import type { CredentialVault } from '@/main/browser-credentials/vault'
import type { CredentialFormReport } from '@/shared/browser-credentials'

const ORIGIN = 'https://example.com'
const SCOPE = 'chat-a'
const WINDOW = Object.assign(new BrowserWindow(), {
  getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
  isDestroyed: () => false,
  isVisible: () => true,
  isMinimized: () => false,
  isFocused: () => true,
  focus: vi.fn(),
})

const { pickerOptions, pickerFocus, pickerUpdate, pickerClose, pickerNavigate } = vi.hoisted(
  () => ({
    pickerOptions: vi.fn(),
    pickerNavigate: vi.fn(),
    pickerFocus: vi.fn(),
    pickerUpdate: vi.fn(),
    pickerClose: vi.fn(),
  })
)
vi.mock('@/main/browser-credentials/picker', () => ({
  CredentialPicker: class {
    private closed = false
    constructor(private readonly options: ConstructorParameters<typeof CredentialPicker>[0]) {
      pickerOptions(options, this)
    }
    close() {
      if (this.closed) return
      this.closed = true
      pickerClose(this)
      this.options.closed()
    }
    position() {}
    update(configuration: unknown) {
      pickerUpdate(configuration)
    }
    navigate(step: number) {
      pickerNavigate(step)
    }
    focus() {
      pickerFocus()
    }
  },
}))

type PickerOptions = ConstructorParameters<typeof CredentialPicker>[0]

/** The latest picker or prompt, with the handle the user's answer closes. */
function lastPicker(): { options: PickerOptions; close: () => void } {
  const call = pickerOptions.mock.calls.at(-1)
  if (!call) throw new Error('No picker opened')
  const [options, instance] = call as [PickerOptions, { close: () => void }]
  return { options, close: () => instance.close() }
}

function fillAccounts(options: PickerOptions) {
  if (options.configuration.kind !== 'fill') throw new Error('Not a fill picker')
  return options.configuration.accounts
}

function fakeContents(url = `${ORIGIN}/login`) {
  return {
    getURL: vi.fn(() => url),
    isDestroyed: vi.fn(() => false),
    send: vi.fn(),
    focus: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
  }
}

function credential(id: string, username: string, origin = ORIGIN) {
  return { id, origin, username, createdAt: '', updatedAt: '', source: 'chrome' as const }
}

type Credential = ReturnType<typeof credential>

function fakeVault(overrides: Partial<Record<string, unknown>> = {}) {
  const vault = {
    isAvailable: vi.fn(() => true),
    listForOrigin: vi.fn(async (_origin?: string) => [credential('c1', 'ada')]),
    /** Test seam for the same-site half of `matchesFor`. */
    sameSiteMatches: vi.fn(async (): Promise<Credential[]> => []),
    matchesFor: vi.fn(
      async (origin: string): Promise<Record<'exact' | 'sameSite', Credential[]>> => ({
        exact: await vault.listForOrigin(origin),
        sameSite: await vault.sameSiteMatches(),
      })
    ),
    readForFill: vi.fn(async () => ({ username: 'ada', password: 'hunter2' })),
    isNeverSave: vi.fn(async () => false),
    setNeverSave: vi.fn(async () => true),
    loginSaveState: vi.fn(async (): Promise<'new' | 'update' | 'saved'> => 'new'),
    saveLogin: vi.fn(async () => true),
    agentGrantsFor: vi.fn(async (): Promise<Set<string>> => new Set()),
    setAgentSignIn: vi.fn(async () => true),
    ...overrides,
  }
  return vault
}

type Contents = ReturnType<typeof fakeContents>

/** Fill requests the page was sent; the open list's key routing is sent alongside them. */
function fillRequests(contents: Contents): unknown[] {
  return contents.send.mock.calls.filter(([channel]) => channel === 'browser-credentials:fill')
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function setup(
  contents: Contents = fakeContents(),
  vault = fakeVault(),
  pickerHost?: FillCoordinatorDeps['pickerHost'],
  promptHost?: FillCoordinatorDeps['promptHost']
) {
  const onAvailabilityChanged = vi.fn()
  const agent = { acting: false, drives: false }
  let active: Contents | null = contents
  let activeScope = SCOPE
  const contentsScopes = new WeakMap<object, string>()
  contentsScopes.set(contents, SCOPE)
  const coordinator = new FillCoordinator({
    vault: vault as unknown as CredentialVault,
    getActiveContents: (scopeId) =>
      !scopeId || scopeId === activeScope ? (active as unknown as WebContents | null) : null,
    scopeOwnsContents: (scopeId, candidate) => contentsScopes.get(candidate) === scopeId,
    onAvailabilityChanged,
    pickerHost,
    promptHost,
    agentActing: () => agent.acting,
    agentReaches: () => agent.drives,
  })
  return {
    agent,
    coordinator,
    contents,
    vault,
    onAvailabilityChanged,
    setActive: (next: Contents | null, scopeId = SCOPE) => {
      active = next
      activeScope = scopeId
      if (next) contentsScopes.set(next, scopeId)
    },
  }
}

function loginFormState(overrides: Partial<CredentialFormReport> = {}) {
  return {
    origin: ORIGIN,
    targetId: 'target-1',
    bounds: null,
    hasLoginForm: true,
    hasPasswordField: true,
    ...overrides,
  }
}

/** Reports a login form, opens the chooser, and returns its menu template. */
async function openChooser(context: ReturnType<typeof setup>) {
  context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
  await context.coordinator.showChooser(WINDOW, { x: 10, y: 20 })
  const { options } = lastPicker()
  return fillAccounts(options).map((account) => ({
    label: account.username,
    click: () => options.select?.(account.id),
  }))
}

/**
 * Menu clicks are fire-and-forget, so a test has to wait for the fill's
 * promise chain to finish on its own.
 *
 * Several ticks rather than one: the chain awaits the vault and then
 * revalidates, and a single macrotask was enough to make this flaky on a
 * loaded machine — the assertion ran before the chain reached `send`.
 */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 10; tick++) {
    await sleep(0)
  }
}

beforeEach(() => {
  agentSecrets.clear()
  pickerOptions.mockClear()
  pickerFocus.mockClear()
  pickerUpdate.mockClear()
  pickerClose.mockClear()
  pickerNavigate.mockClear()
})

describe('fill availability', () => {
  it('does not publish a stale match after the page navigates', async () => {
    let resolveMatches!: (matches: Awaited<ReturnType<CredentialVault['listForOrigin']>>) => void
    const listForOrigin = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<CredentialVault['listForOrigin']>>>((resolve) => {
          resolveMatches = resolve
        })
    )
    const context = setup(fakeContents(), fakeVault({ listForOrigin }))

    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    context.coordinator.noteNavigation(context.contents as unknown as WebContents)
    await settle()
    resolveMatches([
      {
        id: 'c1',
        origin: ORIGIN,
        username: 'ada',
        createdAt: '',
        updatedAt: '',
        source: 'chrome',
      },
    ])
    await settle()

    expect(context.onAvailabilityChanged.mock.calls).toEqual([[false, context.contents]])
  })

  it('does not publish an old tab after the active tab changes', async () => {
    let resolveMatches!: (matches: Awaited<ReturnType<CredentialVault['listForOrigin']>>) => void
    const listForOrigin = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<CredentialVault['listForOrigin']>>>((resolve) => {
          resolveMatches = resolve
        })
    )
    const context = setup(fakeContents(), fakeVault({ listForOrigin }))
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())

    context.setActive(fakeContents('https://other.example/login'))
    resolveMatches([
      {
        id: 'c1',
        origin: ORIGIN,
        username: 'ada',
        createdAt: '',
        updatedAt: '',
        source: 'chrome',
      },
    ])
    await settle()

    expect(context.onAvailabilityChanged).not.toHaveBeenCalled()
  })
})

describe('credential chooser', () => {
  it.each(['hidden', 'minimized', 'unfocused'])(
    'does not open when the parent becomes %s during a metadata lookup',
    async (state) => {
      const context = setup()
      context.coordinator.noteFormState(
        context.contents as unknown as WebContents,
        loginFormState()
      )
      const matches = await context.vault.listForOrigin()
      const pending = deferred<typeof matches>()
      context.vault.listForOrigin.mockReturnValueOnce(pending.promise)
      let available = true
      const window = Object.assign(new BrowserWindow(), {
        ...WINDOW,
        isVisible: () => state !== 'hidden' || available,
        isMinimized: () => state === 'minimized' && !available,
        isFocused: () => state !== 'unfocused' || available,
      })
      const opened = context.coordinator.showChooser(window, { x: 0, y: 0 })
      available = false
      pending.resolve(matches)
      await expect(opened).resolves.toBe(false)
      expect(pickerOptions).not.toHaveBeenCalled()
    }
  )
})

describe('renderer credential chooser', () => {
  it('lists only matching metadata and never reads a password', async () => {
    const context = setup()
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())

    await expect(context.coordinator.listFillOptions(SCOPE)).resolves.toEqual([
      expect.objectContaining({ id: 'c1', origin: ORIGIN, username: 'ada' }),
    ])
    expect(context.vault.listForOrigin).toHaveBeenCalledWith(ORIGIN)
    expect(context.vault.readForFill).not.toHaveBeenCalled()
  })

  it('refuses to list options for a scope that does not own the active tab', async () => {
    const context = setup()
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await settle()
    context.vault.listForOrigin.mockClear()

    await expect(context.coordinator.listFillOptions('chat-b')).resolves.toEqual([])
    expect(context.vault.listForOrigin).not.toHaveBeenCalled()
  })

  it('fills one selected option and consumes its authorization', async () => {
    const context = setup()
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await context.coordinator.listFillOptions(SCOPE)

    const result = context.coordinator.fillCredential('c1', SCOPE)
    await settle()
    const request = context.contents.send.mock.calls.at(-1)?.[1]
    context.coordinator.noteFillResult(context.contents as unknown as WebContents, {
      requestId: request.requestId,
      status: 'filled',
    })
    await expect(result).resolves.toBe(true)
    expect(context.contents.send).toHaveBeenCalledWith('browser-credentials:fill', {
      requestId: expect.any(String),
      targetId: 'target-1',
      origin: ORIGIN,
      username: 'ada',
      password: 'hunter2',
    })
    await expect(context.coordinator.fillCredential('c1', SCOPE)).resolves.toBe(false)
    expect(context.contents.send).toHaveBeenCalledTimes(1)
  })

  it('strikes a password the user fills into the tab the agent drives from its reads', async () => {
    const context = setup()
    context.agent.drives = true
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await context.coordinator.listFillOptions(SCOPE)

    const result = context.coordinator.fillCredential('c1', SCOPE)
    await settle()
    const request = context.contents.send.mock.calls.at(-1)?.[1]
    context.coordinator.noteFillResult(context.contents as unknown as WebContents, {
      requestId: request.requestId,
      status: 'filled',
    })
    await expect(result).resolves.toBe(true)
    // The page is not guarded for the user's own fill, so their reveal toggle keeps working.
    expect(request).toMatchObject({ password: 'hunter2' })
    expect(request.agent).toBeUndefined()
    expect(
      agentSecrets.redact('Your password: hunter2', context.contents as unknown as WebContents)
    ).toBe('Your password: [redacted]')
  })

  it('strikes what the user types into a password field until they clear it', () => {
    const context = setup()
    const contents = context.contents as unknown as WebContents
    const typed = { origin: ORIGIN, fieldId: 'field-1' }
    context.coordinator.notePasswordTyped(contents, { ...typed, password: 'hunter22' })
    expect(agentSecrets.redact('Your password: hunter22', contents)).toBe(
      'Your password: [redacted]'
    )
    context.coordinator.notePasswordTyped(contents, { ...typed, password: '' })
    expect(agentSecrets.redact('Your password: hunter22', contents)).toBe('Your password: hunter22')
  })

  it('refuses an id that was not in the matching option list', async () => {
    const context = setup()
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await context.coordinator.listFillOptions(SCOPE)

    await expect(context.coordinator.fillCredential('other', SCOPE)).resolves.toBe(false)
    expect(context.vault.readForFill).not.toHaveBeenCalled()
  })
})

describe('performing a fill', () => {
  it('sends the credential to the page the user chose it for', async () => {
    const context = setup()
    const template = await openChooser(context)

    void template[0].click()
    await settle()

    expect(context.contents.send).toHaveBeenCalledWith('browser-credentials:fill', {
      requestId: expect.any(String),
      targetId: 'target-1',
      origin: ORIGIN,
      username: 'ada',
      password: 'hunter2',
    })
  })

  it('fills the email step of a two-step sign-in without sending the password', async () => {
    const context = setup()
    context.coordinator.noteFormState(
      context.contents as unknown as WebContents,
      loginFormState({ hasPasswordField: false })
    )
    await context.coordinator.showChooser(WINDOW, { x: 10, y: 20 })
    void lastPicker().options.select?.('c1')
    await settle()

    // The page has nowhere to put a password, so it does not get one.
    expect(context.contents.send).toHaveBeenCalledWith('browser-credentials:fill', {
      requestId: expect.any(String),
      targetId: 'target-1',
      origin: ORIGIN,
      username: 'ada',
      password: undefined,
    })
  })

  it('refuses after the page navigated between choosing and clicking', async () => {
    const context = setup()
    const template = await openChooser(context)

    context.coordinator.noteNavigation(context.contents as unknown as WebContents)
    void template[0].click()
    await settle()

    expect(context.vault.readForFill).not.toHaveBeenCalled()
    expect(fillRequests(context.contents)).toEqual([])
  })

  it('refuses when the live document is no longer the origin that was reported', async () => {
    // The preload's report is a claim. If the tab is actually somewhere else
    // now, the password must not follow it.
    const context = setup()
    const template = await openChooser(context)
    context.contents.getURL.mockReturnValue('https://evil.test/login')

    void template[0].click()
    await settle()

    expect(context.vault.readForFill).not.toHaveBeenCalled()
    expect(fillRequests(context.contents)).toEqual([])
  })

  it('refuses when the page navigates during the vault read', async () => {
    // Reading the vault is asynchronous, so the document can change inside it.
    // Revalidating only before the read would let the password land on the
    // page that replaced the one the user was looking at.
    let releaseRead: () => void = () => {}
    const pending = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const vault = fakeVault({
      readForFill: vi.fn(async () => {
        await pending
        return { username: 'ada', password: 'hunter2' }
      }),
    })
    const context = setup(fakeContents(), vault)
    const template = await openChooser(context)

    void template[0].click()
    await settle()
    context.coordinator.noteNavigation(context.contents as unknown as WebContents)
    releaseRead()
    await settle()

    expect(context.vault.readForFill).toHaveBeenCalled()
    expect(fillRequests(context.contents)).toEqual([])
  })
})

describe('fill acknowledgements and target freshness', () => {
  async function start() {
    const context = setup()
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await context.coordinator.listFillOptions(SCOPE)
    const result = context.coordinator.fillCredential('c1', SCOPE)
    await settle()
    const request = context.contents.send.mock.calls.at(-1)![1]
    return { ...context, result, request }
  }

  it('does not report success merely because IPC was sent', async () => {
    const context = await start()
    let settled = false
    void context.result.then(() => {
      settled = true
    })
    context.coordinator.noteFillResult(context.contents as unknown as WebContents, {
      requestId: 'wrong-request',
      status: 'filled',
    })
    context.coordinator.noteFillResult(fakeContents() as unknown as WebContents, {
      requestId: context.request.requestId,
      status: 'filled',
    })
    await settle()
    expect(settled).toBe(false)
    context.coordinator.noteFillResult(context.contents as unknown as WebContents, {
      requestId: context.request.requestId,
      status: 'failed',
    })
    await expect(context.result).resolves.toBe(false)
  })

  it('invalidates selection before reading secrets when a form is replaced', async () => {
    const context = setup()
    await openChooser(context)
    context.coordinator.noteFormState(
      context.contents as unknown as WebContents,
      loginFormState({ targetId: 'replacement' })
    )
    await expect(context.coordinator.fillCredential('c1', SCOPE)).resolves.toBe(false)
    expect(context.vault.readForFill).not.toHaveBeenCalled()
  })
})

const FIELD = { x: 10, y: 20, width: 200, height: 32 }
const fieldHost: FillCoordinatorDeps['pickerHost'] = () => ({ window: WINDOW, anchor: FIELD })
const panelHost: FillCoordinatorDeps['promptHost'] = () => ({ window: WINDOW, anchor: FIELD })

/** Resolves pending vault reads and window callbacks under fake timers. */
async function flush(): Promise<void> {
  for (let tick = 0; tick < 20; tick++) await Promise.resolve()
}

describe('account picker', () => {
  it('lists same-site logins apart and reads them only as same-site', async () => {
    const vault = fakeVault({
      listForOrigin: vi.fn(async () => [credential('c1', 'ada')]),
      sameSiteMatches: vi.fn(async () => [
        credential('s1', 'grace', 'https://accounts.example.com'),
      ]),
    })
    const context = setup(fakeContents(), vault)
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await context.coordinator.showChooser(WINDOW, { x: 10, y: 20 })
    const { options } = lastPicker()

    expect(fillAccounts(options)).toEqual([
      { id: 'c1', username: 'ada' },
      { id: 's1', username: 'grace', site: 'accounts.example.com' },
    ])
    void options.select?.('s1')
    await settle()
    expect(vault.readForFill).toHaveBeenCalledWith('s1', ORIGIN, true)
  })

  it("never lets the app fill another subdomain's login on its own", async () => {
    const vault = fakeVault({
      sameSiteMatches: vi.fn(async () => [
        credential('s1', 'grace', 'https://accounts.example.com'),
      ]),
    })
    const context = setup(fakeContents(), vault)
    context.coordinator.noteFormState(context.contents as unknown as WebContents, loginFormState())
    await context.coordinator.showChooser(WINDOW, { x: 10, y: 20 })

    await expect(context.coordinator.fillCredential('s1', SCOPE)).resolves.toBe(false)
    expect(vault.readForFill).not.toHaveBeenCalled()
  })

  it('narrows to the typed username and closes when nothing matches', async () => {
    const vault = fakeVault({
      listForOrigin: vi.fn(async () => [credential('c1', 'ada'), credential('c2', 'grace')]),
    })
    const context = setup(fakeContents(), vault, fieldHost)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteFormState(
      contents,
      loginFormState({ bounds: FIELD, usernamePrefix: 'GR' })
    )
    await context.coordinator.requestPicker(contents, 'open')
    const { options } = lastPicker()
    expect(fillAccounts(options)).toEqual([{ id: 'c2', username: 'grace' }])

    context.coordinator.noteFormState(
      contents,
      loginFormState({ bounds: FIELD, usernamePrefix: 'a' })
    )
    expect(pickerUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ accounts: [{ id: 'c1', username: 'ada' }] })
    )
    context.coordinator.noteFormState(
      contents,
      loginFormState({ bounds: FIELD, usernamePrefix: 'z' })
    )
    expect(pickerClose).toHaveBeenCalled()
  })

  it("moves through and fills from the list with the field's own keys", async () => {
    const vault = fakeVault({
      listForOrigin: vi.fn(async () => [credential('c1', 'ada'), credential('c2', 'grace')]),
    })
    const context = setup(fakeContents(), vault, fieldHost)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteFormState(contents, loginFormState({ bounds: FIELD }))
    await context.coordinator.requestPicker(contents, 'open')
    const { options } = lastPicker()

    // Enter before anything is highlighted belongs to the page.
    await context.coordinator.requestPicker(contents, 'accept')
    expect(vault.readForFill).not.toHaveBeenCalled()
    await context.coordinator.requestPicker(contents, 'next')
    expect(pickerNavigate).toHaveBeenCalledWith(1)
    // Only the trusted list says which row is highlighted.
    options.highlighted?.('c2')
    expect(context.contents.send).toHaveBeenLastCalledWith('browser-credentials:picker-state', {
      open: true,
      highlighted: true,
    })
    void context.coordinator.requestPicker(contents, 'accept')
    await settle()
    expect(vault.readForFill).toHaveBeenCalledWith('c2', ORIGIN, false)
  })

  it('never lets keys the agent presses pick a login from the list', async () => {
    const context = setup(fakeContents(), fakeVault(), fieldHost)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteFormState(contents, loginFormState({ bounds: FIELD }))
    await context.coordinator.requestPicker(contents, 'open')
    lastPicker().options.highlighted?.('c1')

    context.agent.acting = true
    await context.coordinator.requestPicker(contents, 'next')
    await context.coordinator.requestPicker(contents, 'accept')
    expect(pickerNavigate).not.toHaveBeenCalled()
    expect(context.vault.readForFill).not.toHaveBeenCalled()
  })

  it('keeps the list open on a login the page re-renders, bound to the new fields', async () => {
    const context = setup(fakeContents(), fakeVault(), fieldHost)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteFormState(contents, loginFormState({ bounds: FIELD }))
    await context.coordinator.requestPicker(contents, 'open')
    const { options } = lastPicker()

    context.coordinator.noteFormState(
      contents,
      loginFormState({ bounds: FIELD, targetId: 'rerendered' })
    )
    await settle()
    expect(pickerClose).not.toHaveBeenCalled()
    void options.select?.('c1')
    await settle()
    expect(context.contents.send).toHaveBeenCalledWith(
      'browser-credentials:fill',
      expect.objectContaining({ targetId: 'rerendered' })
    )
  })

  it('lets the user pick another account after the page rejects one', async () => {
    const vault = fakeVault({
      listForOrigin: vi.fn(async () => [credential('c1', 'ada'), credential('c2', 'grace')]),
    })
    const context = setup(fakeContents(), vault)
    const contents = context.contents as unknown as WebContents
    const template = await openChooser(context)

    const first = template[0].click()
    await settle()
    const request = context.contents.send.mock.calls.at(-1)?.[1]
    context.coordinator.noteFillResult(contents, { requestId: request.requestId, status: 'failed' })
    await expect(first).resolves.toBe('failed')

    void template[1].click()
    await settle()
    expect(vault.readForFill).toHaveBeenLastCalledWith('c2', ORIGIN, false)
  })

  it('ranks the account a two-step sign-in used first at its password step', async () => {
    const vault = fakeVault({
      listForOrigin: vi.fn(async () => [credential('c1', 'ada'), credential('c2', 'grace')]),
    })
    const context = setup(fakeContents(), vault)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteLoginSubmitted(contents, {
      origin: ORIGIN,
      username: 'grace',
      password: '',
    })
    context.coordinator.noteNavigation(contents)

    await openChooser(context)
    expect(fillAccounts(lastPicker().options).map((account) => account.id)).toEqual(['c2', 'c1'])
  })
})

describe('offering to save a typed login', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function submit(
    context: ReturnType<typeof setup>,
    capture = { origin: ORIGIN, username: 'ada', password: 'typed-secret' }
  ) {
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteLoginSubmitted(contents, capture)
    context.coordinator.noteNavigation(contents)
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
  }

  it('asks once the login leaves the page, and saves only on the answer', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    await submit(context)

    const { options } = lastPicker()
    expect(options.configuration).toEqual({
      kind: 'save',
      origin: ORIGIN,
      username: 'ada',
      update: false,
    })
    expect(context.vault.saveLogin).not.toHaveBeenCalled()
    await expect(options.respond?.({ action: 'save' })).resolves.toBe(true)
    expect(context.vault.saveLogin).toHaveBeenCalledWith(ORIGIN, 'ada', 'typed-secret')
  })

  it('remembers a never-save answer instead of saving', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    await submit(context)
    await lastPicker().options.respond?.({ action: 'never' })
    expect(context.vault.setNeverSave).toHaveBeenCalledWith(ORIGIN, true)
    expect(context.vault.saveLogin).not.toHaveBeenCalled()
  })

  it('does not ask when the password field comes back, as after a failed sign-in', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteLoginSubmitted(contents, {
      origin: ORIGIN,
      username: 'ada',
      password: 'wrong',
    })
    context.coordinator.noteNavigation(contents)
    context.coordinator.noteFormState(contents, loginFormState())
    await vi.advanceTimersByTimeAsync(2_000)
    await flush()
    expect(pickerOptions).not.toHaveBeenCalled()
  })

  it.each([
    ['a site the user excluded', { isNeverSave: vi.fn(async () => true) }],
    ['a login already saved', { loginSaveState: vi.fn(async () => 'saved' as const) }],
  ])('does not ask for %s', async (_case, overrides) => {
    const context = setup(fakeContents(), fakeVault(overrides), undefined, panelHost)
    await submit(context)
    expect(pickerOptions).not.toHaveBeenCalled()
  })

  it('ignores a login claimed for another origin than the live page', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    await submit(context, { origin: 'https://evil.test', username: 'ada', password: 'x' })
    expect(context.vault.loginSaveState).not.toHaveBeenCalled()
    expect(pickerOptions).not.toHaveBeenCalled()
  })

  it('saves a two-step sign-in under the username from its first step', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const contents = context.contents as unknown as WebContents
    context.coordinator.noteLoginSubmitted(contents, {
      origin: ORIGIN,
      username: 'ada',
      password: '',
    })
    context.coordinator.noteNavigation(contents)
    await submit(context, { origin: ORIGIN, username: '', password: 'typed-secret' })
    expect(lastPicker().options.configuration).toMatchObject({ kind: 'save', username: 'ada' })
  })
})

describe('agent sign-in with a saved login', () => {
  /** Answers the coordinator the way the browser preload would. */
  function preloadAnswers(
    context: ReturnType<typeof setup>,
    fill: 'filled' | 'refused' | 'hold' = 'filled',
    focus: 'login' | 'elsewhere' = 'login'
  ) {
    const contents = context.contents as unknown as WebContents
    let rescans = 0
    context.contents.send.mockImplementation((channel: string, payload?: { requestId: string }) => {
      // Each rescan mints a new target, as the preload does.
      if (channel === 'browser-credentials:rescan') {
        const targetId = `agent-target-${++rescans}`
        queueMicrotask(() =>
          context.coordinator.noteFormState(
            contents,
            loginFormState({ targetId, focusedInLogin: focus === 'login' })
          )
        )
      }
      if (channel === 'browser-credentials:fill' && payload && fill !== 'hold') {
        queueMicrotask(() =>
          context.coordinator.noteFillResult(contents, {
            requestId: payload.requestId,
            status: fill,
          })
        )
      }
    })
    return contents
  }

  async function untilPrompt(): Promise<{ options: PickerOptions; close: () => void }> {
    await vi.waitFor(() => expect(pickerOptions).toHaveBeenCalled())
    return lastPicker()
  }

  it('asks the user once per site, then fills without returning the login', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const contents = preloadAnswers(context)

    const signIn = context.coordinator.signInForAgent(contents, SCOPE)
    const prompt = await untilPrompt()
    expect(prompt.options.configuration).toEqual({
      kind: 'agent-sign-in',
      origin: ORIGIN,
      account: { id: 'c1', username: 'ada' },
    })
    await prompt.options.respond?.({ action: 'allow', id: 'c1' })
    prompt.close()

    await expect(signIn).resolves.toEqual({ status: 'filled' })
    expect(context.vault.setAgentSignIn).toHaveBeenCalledWith(
      { origin: ORIGIN, credentialId: 'c1' },
      true
    )
    expect(context.vault.readForFill).toHaveBeenCalledWith('c1', ORIGIN, false)

    pickerOptions.mockClear()
    context.vault.agentGrantsFor.mockResolvedValue(new Set(['c1']))
    await expect(context.coordinator.signInForAgent(contents, SCOPE)).resolves.toEqual({
      status: 'filled',
    })
    expect(pickerOptions).not.toHaveBeenCalled()
  })

  it('reports not_allowed when the user declines, does not answer, or cannot be asked', async () => {
    const declined = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const declinedContents = preloadAnswers(declined)
    const signIn = declined.coordinator.signInForAgent(declinedContents, SCOPE)
    const prompt = await untilPrompt()
    await prompt.options.respond?.({ action: 'deny' })
    prompt.close()
    await expect(signIn).resolves.toEqual({ status: 'not_allowed', reason: 'declined' })
    pickerOptions.mockClear()
    // A refusal holds for the chat: the agent cannot keep asking.
    await expect(declined.coordinator.signInForAgent(declinedContents, SCOPE)).resolves.toEqual({
      status: 'not_allowed',
      reason: 'declined',
    })
    expect(pickerOptions).not.toHaveBeenCalled()

    const unanswered = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const pending = unanswered.coordinator.signInForAgent(preloadAnswers(unanswered), SCOPE)
    ;(await untilPrompt()).close()
    await expect(pending).resolves.toEqual({ status: 'not_allowed', reason: 'no-answer' })

    const hidden = setup(fakeContents(), fakeVault(), undefined, () => null)
    await expect(hidden.coordinator.signInForAgent(preloadAnswers(hidden), SCOPE)).resolves.toEqual(
      { status: 'not_allowed', reason: 'cannot-ask' }
    )
    expect(declined.vault.readForFill).not.toHaveBeenCalled()
    expect(hidden.vault.readForFill).not.toHaveBeenCalled()
  })

  it('holds an unanswered prompt for a named login as a refusal', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const contents = preloadAnswers(context)
    const signIn = context.coordinator.signInForAgent(contents, SCOPE, { usernameHint: 'ada' })
    ;(await untilPrompt()).close()
    // Unanswered reads the same as a name never saved, so a slow answer cannot mark one as saved.
    await expect(signIn).resolves.toEqual({ status: 'not_allowed', reason: 'declined' })
    pickerOptions.mockClear()
    await expect(context.coordinator.signInForAgent(contents, SCOPE)).resolves.toEqual({
      status: 'not_allowed',
      reason: 'declined',
    })
    expect(pickerOptions).not.toHaveBeenCalled()
  })

  it('remembers nothing for a named call stopped while the saved logins were read', async () => {
    const stop = new AbortController()
    const context = setup(
      fakeContents(),
      fakeVault({
        listForOrigin: vi.fn(async () => {
          stop.abort()
          return [credential('c1', 'ada')]
        }),
      }),
      undefined,
      panelHost
    )
    const contents = preloadAnswers(context)
    await expect(
      context.coordinator.signInForAgent(contents, SCOPE, {
        usernameHint: 'grace',
        signal: stop.signal,
      })
    ).resolves.toEqual({ status: 'stale' })
    // No refusal was held, so the next call still asks the user.
    const signIn = context.coordinator.signInForAgent(contents, SCOPE)
    ;(await untilPrompt()).close()
    await expect(signIn).resolves.toEqual({ status: 'not_allowed', reason: 'no-answer' })
  })

  it('uses only this exact site and the named account', async () => {
    const context = setup(fakeContents(), fakeVault(), undefined, panelHost)
    const contents = preloadAnswers(context)
    // A name the user never saved answers as a refusal of a saved one would, so hints cannot probe.
    await expect(
      context.coordinator.signInForAgent(contents, SCOPE, { usernameHint: 'grace' })
    ).resolves.toEqual({ status: 'not_allowed', reason: 'declined' })
    expect(pickerOptions).not.toHaveBeenCalled()
    expect(context.vault.listForOrigin).toHaveBeenCalledWith(ORIGIN)
    expect(context.vault.readForFill).not.toHaveBeenCalled()
    // Held like a refusal, so a second guess cannot tell it from one.
    await expect(
      context.coordinator.signInForAgent(contents, SCOPE, { usernameHint: 'ada' })
    ).resolves.toEqual({ status: 'not_allowed', reason: 'declined' })
    expect(pickerOptions).not.toHaveBeenCalled()
    await expect(context.coordinator.signInForAgent(contents, 'chat-b')).resolves.toEqual({
      status: 'stale',
    })
  })

  it("never opens the user's list for the field the agent focuses", async () => {
    const context = setup(
      fakeContents(),
      fakeVault({ agentGrantsFor: vi.fn(async () => new Set(['c1'])) }),
      fieldHost,
      panelHost
    )
    const contents = preloadAnswers(context)
    context.coordinator.noteFormState(contents, loginFormState({ bounds: FIELD }))
    await expect(
      context.coordinator.signInForAgent(contents, SCOPE, {
        // The page reports the focus the way a person's click would be reported.
        focusField: () => context.coordinator.requestPicker(contents, 'open'),
      })
    ).resolves.toEqual({ status: 'filled' })
    expect(pickerOptions).not.toHaveBeenCalled()
  })

  it("never fills another form than the one around the agent's field", async () => {
    const context = setup(
      fakeContents(),
      fakeVault({ agentGrantsFor: vi.fn(async () => new Set(['c1'])) }),
      undefined,
      panelHost
    )
    // Focus is in, say, a search box; the page's own login is somewhere else.
    const contents = preloadAnswers(context, 'filled', 'elsewhere')
    await expect(context.coordinator.signInForAgent(contents, SCOPE)).resolves.toEqual({
      status: 'stale',
    })
    expect(context.vault.readForFill).not.toHaveBeenCalled()
  })

  it('strikes a password it filled from everything the agent reads afterwards', async () => {
    const context = setup(
      fakeContents(),
      fakeVault({
        agentGrantsFor: vi.fn(async () => new Set(['c1'])),
        readForFill: vi.fn(async () => ({ username: 'ada', password: 'pa ss&word' })),
      }),
      undefined,
      panelHost
    )
    expect(agentSecrets.redact('value="pa ss&word"')).toBe('value="pa ss&word"')
    await context.coordinator.signInForAgent(preloadAnswers(context), SCOPE)

    expect(
      agentSecrets.redact('value="pa ss&word" /login?p=pa%20ss%26word /login?p=pa+ss%26word')
    ).toBe('value="[redacted]" /login?p=[redacted] /login?p=[redacted]')
    context.coordinator.forgetTypedLogins()
    expect(agentSecrets.redact('pa ss&word')).toBe('pa ss&word')
  })

  it('tells the agent a form that would leak the password is not for it', async () => {
    const context = setup(
      fakeContents(),
      fakeVault({ agentGrantsFor: vi.fn(async () => new Set(['c1'])) }),
      undefined,
      panelHost
    )
    const contents = preloadAnswers(context, 'refused')
    await expect(context.coordinator.signInForAgent(contents, SCOPE)).resolves.toEqual({
      status: 'not_allowed',
      reason: 'unsafe-form',
    })
  })

  it('never sends a password for a call stopped before the fill', async () => {
    const context = setup(
      fakeContents(),
      fakeVault({ agentGrantsFor: vi.fn(async () => new Set(['c1'])) }),
      undefined,
      panelHost
    )
    const contents = preloadAnswers(context)
    const stop = new AbortController()
    const signIn = context.coordinator.signInForAgent(contents, SCOPE, { signal: stop.signal })
    stop.abort()
    await expect(signIn).resolves.toEqual({ status: 'stale' })
    expect(context.vault.readForFill).not.toHaveBeenCalled()
  })

  it('finishes a fill in a tab the user is not looking at', async () => {
    const context = setup(
      fakeContents(),
      fakeVault({
        agentGrantsFor: vi.fn(async () => new Set(['c1'])),
      }),
      undefined,
      panelHost
    )
    const contents = preloadAnswers(context, 'hold')
    const signIn = context.coordinator.signInForAgent(contents, SCOPE)
    await vi.waitFor(() =>
      expect(context.contents.send).toHaveBeenCalledWith(
        'browser-credentials:fill',
        expect.anything()
      )
    )
    context.setActive(fakeContents('https://other.example/'))
    await context.coordinator.refreshAvailability()
    const request = context.contents.send.mock.calls.at(-1)?.[1]
    context.coordinator.noteFillResult(contents, { requestId: request.requestId, status: 'filled' })
    await expect(signIn).resolves.toEqual({ status: 'filled' })
  })
})
