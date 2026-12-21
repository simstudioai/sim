import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { type WebContents, webContents } from 'electron'
import { AgentSecrets } from '@/main/browser-credentials/agent-secrets'

const SECRET = `P@ss word's"x!`

/** A page that records the listeners the secrets attach, so a test can fire them. */
function page(id = 1, url = 'https://example.com/login') {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const register = (event: string, listener: (...args: unknown[]) => void) => {
    listeners.set(event, listener)
  }
  return {
    contents: {
      id,
      on: register,
      once: register,
      getURL: () => url,
      isDestroyed: () => false,
    } as unknown as WebContents,
    fire: (event: string, ...args: unknown[]) => listeners.get(event)?.(...args),
  }
}

describe('passwords the agent filled', () => {
  it('are struck from reads in every form a page or script can give them', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill(SECRET, page().contents, 'https://example.com')
    const canonical = new URL(`https://example.com/login?p=${SECRET}`).href
    for (const read of [
      `value=${JSON.stringify(SECRET)}`,
      canonical,
      `https://example.com/?p=${encodeURIComponent(encodeURIComponent(SECRET))}`,
      `https://example.com/?p=${new URLSearchParams([['', SECRET]]).toString().slice(1)}`,
      `token=${Buffer.from(SECRET).toString('base64')}`,
      `https://example.com/?t=${encodeURIComponent(Buffer.from(SECRET).toString('base64'))}`,
      `https://example.com/?t=${encodeURI(`a+${SECRET}%`)}`,
    ]) {
      expect(secrets.redact(read)).not.toContain('word')
    }
    // A page read that cut a quoted value inside the password loses the whole value.
    expect(secrets.redact(`label "${JSON.stringify(SECRET).slice(1, 9)}" next`)).toBe(
      'label "[redacted]" next'
    )
    // Every copy goes, however differently each one is written.
    const mixed = secrets.redact(
      `value=${JSON.stringify(SECRET)} href="/x?p=${encodeURIComponent(encodeURIComponent(SECRET))}"`
    )
    expect(mixed).not.toContain('word')
    // So does one cut at its end, quoted or not.
    expect(secrets.redact(`title ${SECRET.slice(0, 8)}`)).toBe('title [redacted]')
  })

  it('are found in an address however it was encoded, so its request is refused', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill('ab+cd%ef', page().contents, 'https://example.com')
    expect(secrets.contains(new URL('https://example.com/?p=ab+cd%ef').href)).toBe(true)
    expect(secrets.contains(`https://example.com/?p=${encodeURI('ab+cd%ef')}`)).toBe(true)
    expect(secrets.contains('https://example.com/dashboard')).toBe(false)
  })

  it("check only requests from the filled page or a service worker, and none while nothing's live", () => {
    const secrets = new AgentSecrets()
    const filled = page()
    const other = page()
    ;(other.contents as { id: number }).id = 2
    expect(secrets.watches(undefined)).toBe(false)
    secrets.rememberAgentFill(SECRET, filled.contents, 'https://example.com')
    expect(secrets.watches(filled.contents)).toBe(true)
    expect(secrets.watches(undefined)).toBe(true)
    expect(secrets.watches(other.contents)).toBe(false)
  })

  it('strike a password that contains another one without leaving part of either', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill('hunter2024', page().contents, 'https://example.com')
    secrets.rememberAgentFill('hunter2024-extended', page().contents, 'https://example.com')
    expect(secrets.redact('value="hunter2024-extended"')).toBe('value="[redacted]"')
  })

  it('handle the longest password the vault accepts without stalling', () => {
    const secrets = new AgentSecrets()
    const long = 'x'.repeat(65_536)
    secrets.rememberAgentFill(long, page().contents, 'https://example.com')
    expect(secrets.redact(`value="${long.slice(0, 4_000)}"`)).toBe('value="[redacted]"')
  })

  it('refuse a request with a short password only where it is a whole URL value', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill('test', page().contents, 'https://example.com')
    expect(secrets.contains('https://test.example/x')).toBe(false)
    expect(secrets.contains('https://example.com/?p=test&next=1')).toBe(true)

    secrets.rememberAgentFill('password', page().contents, 'https://example.com')
    expect(secrets.contains('https://example.com/forgot-password')).toBe(false)
    expect(secrets.contains('https://example.com/?p=pass%77ord')).toBe(true)
  })

  it('strike a short password from a read wherever it stands as a word of its own', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill('hunter22', page().contents, 'https://example.com')
    expect(secrets.redact('Your password: hunter22')).toBe('Your password: [redacted]')
    expect(secrets.redact('mot de passe «hunter22».')).toBe('mot de passe «[redacted]».')
    expect(secrets.redact('value="hunter22"')).toBe('value="[redacted]"')
    // Never inside a longer word, in any script.
    expect(secrets.redact('xhunter22 hunter22é hunter223')).toBe('xhunter22 hunter22é hunter223')

    secrets.rememberAgentFill('test', page().contents, 'https://example.com')
    expect(secrets.redact('Latest test results')).toBe('Latest [redacted] results')
  })

  it('strike a short password a read holds encoded, by the same word rule', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill('p@ss', page().contents, 'https://example.com')
    expect(secrets.redact('code: p%2540ss.')).toBe('code: [redacted].')
    expect(secrets.redact('/u/p%2540ss/x')).toBe('/u/[redacted]/x')

    secrets.rememberAgentFill('a@ b', page().contents, 'https://example.com')
    expect(secrets.redact('x a%40 b y')).toBe('x [redacted] y')
  })

  it('leave reads alone for a password of three characters or fewer, but still refuse requests', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill('ab', page().contents, 'https://example.com')
    expect(secrets.redact('ab cd ab')).toBe('ab cd ab')
    expect(secrets.contains('https://example.com/?p=ab')).toBe(true)

    secrets.rememberAgentFill(' ab ', page().contents, 'https://example.com')
    expect(secrets.redact('ab cd')).toBe('ab cd')
  })

  it('rewrite only the line a password was decoded from, leaving the rest of the text', () => {
    const secrets = new AgentSecrets()
    secrets.rememberAgentFill(SECRET, page().contents, 'https://example.com')
    expect(secrets.redact(`C++\nhttps://example.com/?p=${SECRET.replace(' ', '+')}\na+b`)).toBe(
      'C++\nhttps://example.com/?p=[redacted]\na+b'
    )
    // On the same line, only the token holding the copy is decoded.
    expect(secrets.redact(`C++ https://example.com/?p=${SECRET.replace(' ', '+')} 50%25 a+b`)).toBe(
      'C++ https://example.com/?p=[redacted] 50%25 a+b'
    )
    // A copy with a literal space in it is still found once its escapes decode.
    expect(secrets.redact(`said %50@ss word's"x! today`)).not.toContain('word')
  })

  it('stay listed for a page while another page with the same password leaves', () => {
    const secrets = new AgentSecrets()
    const first = page()
    const second = page()
    ;(second.contents as { id: number }).id = 2
    secrets.rememberAgentFill(SECRET, first.contents, 'https://example.com')
    secrets.rememberAgentFill(SECRET, second.contents, 'https://example.com')
    second.fire('destroyed')
    expect(secrets.contains(SECRET)).toBe(true)
  })

  it('stay struck for as long as the page stays on the site, however long that is', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    secrets.rememberAgentFill(SECRET, contents, 'https://example.com')
    const day = 24 * 60 * 60_000
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + day)
    vi.advanceTimersByTime(day)
    expect(secrets.redact(SECRET)).toBe('[redacted]')
    fire('did-navigate', {}, 'https://other.example/')
    expect(secrets.redact(SECRET)).toBe(SECRET)
    vi.useRealTimers()
  })

  it('are forgotten when the page leaves for another site or closes', () => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    secrets.rememberAgentFill(SECRET, contents, 'https://example.com')
    fire('did-navigate', {}, 'https://example.com/home')
    expect(secrets.contains(SECRET)).toBe(true)
    fire('did-navigate', {}, 'https://other.example/')
    expect(secrets.contains(SECRET)).toBe(false)
  })
})

describe('passwords the user entered', () => {
  it.each([
    ['picked', undefined],
    ['typed', 'field-1'],
  ])('are struck from reads but never refuse a request when %s', (_how, field) => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    secrets.rememberUserEntry('hunter2024', contents, 'https://example.com', field)
    expect(secrets.watches(contents)).toBe(false)

    // The agent's own fill has the page's requests checked, for that password alone.
    secrets.rememberAgentFill(SECRET, contents, 'https://example.com')
    expect(secrets.watches(contents)).toBe(true)
    const url = 'https://example.com/login?password=hunter2024'
    const signIn = { url, preventDefault: vi.fn() }
    fire('will-frame-navigate', signIn)
    expect(signIn.preventDefault).not.toHaveBeenCalled()
    expect(secrets.contains(url)).toBe(false)
    const leak = {
      url: `https://example.com/?p=${encodeURIComponent(SECRET)}`,
      preventDefault: vi.fn(),
    }
    fire('will-frame-navigate', leak)
    expect(leak.preventDefault).toHaveBeenCalled()
    expect(secrets.redact(url, contents)).toBe('https://example.com/login?password=[redacted]')
  })

  it('apply only to their own tab and pages on their origin, never to other sites', () => {
    const secrets = new AgentSecrets()
    const typedIn = page(1, 'https://x.example/login').contents
    const sameSite = page(2, 'https://x.example/account').contents
    const otherSite = page(3, 'https://y.example/').contents
    // A page can put words of its choosing in a field the user types into.
    secrets.rememberUserEntry('Unauthorized', typedIn, 'https://x.example')
    const read = 'Status: Unauthorized'
    expect(secrets.redact(read, typedIn)).toBe('Status: [redacted]')
    expect(secrets.redact(read, sameSite)).toBe('Status: [redacted]')
    expect(secrets.redact(read, otherSite)).toBe(read)
    expect(secrets.redact(read)).toBe(read)

    // The agent's own fill still applies everywhere.
    secrets.rememberAgentFill(SECRET, typedIn, 'https://x.example')
    expect(secrets.redact(SECRET, otherSite)).toBe('[redacted]')
    expect(secrets.redact(SECRET)).toBe('[redacted]')
  })

  it('apply to a popup their page opened, wherever it goes', () => {
    const secrets = new AgentSecrets()
    const loginFrame = {}
    const login = page(1, 'https://x.example/login').contents
    const popup = page(2, 'https://y.example/').contents
    Object.assign(popup, { opener: { top: loginFrame } })
    vi.mocked(webContents.fromFrame).mockImplementation((frame) =>
      frame === loginFrame ? login : undefined
    )
    try {
      secrets.rememberUserEntry(SECRET, login, 'https://x.example')
      expect(secrets.redact(`got ${SECRET}`, popup)).toBe('got [redacted]')
      expect(secrets.redact(SECRET, page(3, 'https://y.example/other').contents)).toBe(SECRET)
    } finally {
      vi.mocked(webContents.fromFrame).mockReset()
    }
  })

  it('stay struck in a tab whose address carried them, whatever site it goes to', () => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    secrets.rememberUserEntry(SECRET, contents, 'https://example.com', '1')
    secrets.rememberUserEntry('never-in-address', contents, 'https://example.com', '2')
    const url = `https://other.example/?p=${encodeURIComponent(SECRET)}`
    fire('did-navigate', {}, url)
    expect(secrets.redact(url, contents)).toBe('https://other.example/?p=[redacted]')
    expect(secrets.redact('never-in-address', contents)).toBe('never-in-address')

    // Going back can bring that address back.
    fire('did-navigate', {}, 'https://third.example/')
    expect(secrets.redact(url, contents)).toBe('https://other.example/?p=[redacted]')
    fire('destroyed')
    expect(secrets.redact(url, contents)).toBe(url)
  })

  it('stay struck when the address already carried them as they were typed', () => {
    const secrets = new AgentSecrets()
    const url = `https://example.com/login?p=${encodeURIComponent(SECRET)}`
    const { contents, fire } = page(1, url)
    secrets.rememberUserEntry(SECRET, contents, 'https://example.com', '1')
    fire('did-navigate', {}, 'https://other.example/')
    expect(secrets.redact(url, contents)).toBe('https://example.com/login?p=[redacted]')
  })

  it.each([
    ['picked again', undefined, SECRET],
    ['retyped', 'field-1', 'another-try'],
    ['cleared', 'field-1', ''],
  ])('stay struck once an address carried them, even when %s', (_how, field, next) => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    const url = `https://example.com/login?p=${encodeURIComponent(SECRET)}`
    secrets.rememberUserEntry(SECRET, contents, 'https://example.com', field)
    fire('did-navigate', {}, url)
    if (next) secrets.rememberUserEntry(next, contents, 'https://example.com', field)
    else secrets.forget(contents, 'field-1')
    fire('did-navigate', {}, 'https://other.example/')
    expect(secrets.redact(url, contents)).toBe('https://example.com/login?p=[redacted]')
  })

  it('leave nothing half-typed struck, though the address held that much of them', () => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page(1, 'https://github.example/login')
    for (const typed of ['github', 'github-2024!']) {
      secrets.rememberUserEntry(typed, contents, 'https://github.example', 'field-1')
    }
    fire('did-navigate', {}, 'https://other.example/')
    expect(secrets.redact('see github.example', contents)).toBe('see github.example')
  })

  it('stay within the page limit when a page writes each one into its address', () => {
    const secrets = new AgentSecrets()
    const quiet = page(1, 'https://quiet.example/')
    const noisy = page(2, 'https://noisy.example/')
    secrets.rememberUserEntry(SECRET, quiet.contents, 'https://quiet.example')
    for (let index = 0; index < 120; index++) {
      const typed = `typed-password-${index}`
      secrets.rememberUserEntry(typed, noisy.contents, 'https://noisy.example', 'field-1')
      noisy.fire('did-navigate-in-page', {}, `https://noisy.example/?p=${typed}`, true)
    }
    expect(secrets.redact(SECRET, quiet.contents)).toBe('[redacted]')
  })

  it('follow an address that carried them into the tab it opens in', () => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    const next = page(2, 'https://other.example/')
    secrets.rememberUserEntry(SECRET, contents, 'https://example.com', '1')
    secrets.rememberUserEntry('never-in-address', contents, 'https://example.com', '2')
    const url = `https://other.example/?p=${encodeURIComponent(SECRET)}`
    secrets.carryInAddress(contents, next.contents, url)
    fire('destroyed')
    next.fire('did-navigate', {}, url)
    expect(secrets.redact(url, next.contents)).toBe('https://other.example/?p=[redacted]')
    expect(secrets.redact('never-in-address', next.contents)).toBe('never-in-address')
    next.fire('destroyed')
    expect(secrets.redact(url, next.contents)).toBe(url)
  })

  it('move with their tab into the view that replaces its page, and last as long there', () => {
    const secrets = new AgentSecrets()
    const { contents, fire } = page()
    const view = page(2, '')
    const url = `https://example.com/?p=${encodeURIComponent(SECRET)}`
    secrets.rememberUserEntry(SECRET, contents, 'https://example.com', '1')
    fire('did-navigate', {}, url)
    secrets.rememberUserEntry('never-in-address', contents, 'https://example.com', '2')
    secrets.moveUserEntries(contents, view.contents)
    fire('destroyed')
    view.fire('did-navigate', {}, 'https://example.com/')
    expect(secrets.redact('Welcome never-in-address', view.contents)).toBe('Welcome [redacted]')
    view.fire('did-navigate', {}, 'https://other.example/')
    expect(secrets.redact('Welcome never-in-address', view.contents)).toBe(
      'Welcome never-in-address'
    )
    expect(secrets.redact(url, view.contents)).toBe('https://example.com/?p=[redacted]')
  })

  it('strike a long pasted password as entered', () => {
    const secrets = new AgentSecrets()
    const { contents } = page()
    const long = Array.from({ length: 600 }, (_, index) =>
      String.fromCharCode(97 + (index % 26))
    ).join('')
    secrets.rememberUserEntry(long, contents, 'https://example.com', '1')
    expect(secrets.redact(`value="${long}"`, contents)).toBe('value="[redacted]"')
  })

  it('strike an encoded copy of a long saved password the user filled', () => {
    const secrets = new AgentSecrets()
    const { contents } = page()
    const long = 'saved-password '.repeat(40).trim()
    secrets.rememberUserEntry(long, contents, 'https://example.com')
    const encoded = Buffer.from(long).toString('base64')
    expect(secrets.redact(`token ${encoded}`, contents)).not.toContain(encoded)
  })

  it('keep only the latest value typed into a field', () => {
    const secrets = new AgentSecrets()
    const { contents } = page()
    secrets.rememberUserEntry('typed-pass', contents, 'https://example.com', '1')
    secrets.rememberUserEntry('typed-password', contents, 'https://example.com', '1')
    expect(secrets.redact('typed-pass typed-password', contents)).toBe('typed-pass [redacted]')
  })

  it('keep at most sixteen per page, dropping the oldest', () => {
    const secrets = new AgentSecrets()
    const { contents } = page()
    for (let index = 0; index < 20; index++) {
      secrets.rememberUserEntry(
        `typed-password-${index}`,
        contents,
        'https://example.com',
        String(index)
      )
    }
    expect(secrets.redact('typed-password-3', contents)).toBe('typed-password-3')
    expect(secrets.redact('typed-password-4', contents)).toBe('[redacted]')
    expect(secrets.redact('typed-password-19', contents)).toBe('[redacted]')
  })

  it('never push a password the agent filled out of the list', () => {
    const secrets = new AgentSecrets()
    const filled = page()
    secrets.rememberAgentFill(SECRET, filled.contents, 'https://example.com')
    for (let index = 0; index < 150; index++) {
      secrets.rememberUserEntry(
        `typed-password-${index}`,
        page(index + 2).contents,
        'https://example.com'
      )
    }
    expect(secrets.redact(SECRET)).toBe('[redacted]')
    expect(secrets.watches(filled.contents)).toBe(true)
  })
})
