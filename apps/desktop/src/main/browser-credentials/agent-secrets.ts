import { escapeRegExp } from '@sim/utils/string'
import { type WebContents, webContents, type WebFrameMain } from 'electron'
import { LRUCache } from 'lru-cache'
import { normalizeOrigin } from '@/main/browser-credentials/origin'

const MAX_SECRETS = 100
/** Shortest head of a password worth matching where a page read cut a value short. */
const MIN_CUT_HEAD = 6
/** Shortest form worth matching: a shorter one would strike ordinary text everywhere. */
const MIN_FORM_LENGTH = 4
/**
 * Passwords shorter than this are often ordinary words ("password", "test"),
 * so they are matched only whole: in a request, as a value between URL
 * delimiters; in what the agent reads, as a word of its own.
 */
const MIN_FREE_MATCH_LENGTH = 9
/** Shorter passwords are refused in requests but not struck from reads, where they match ordinary words. */
const MIN_READ_LENGTH = 4
/** URLs decode at most this many times, which unwraps a double-encoded value. */
const MAX_DECODES = 2
/** How many popups deep a chain opened from a filled page is still watched. */
const MAX_OPENER_DEPTH = 8
/** A world of its own, so a page cannot replace the history methods it calls. */
const ADDRESS_CLEANUP_WORLD_ID = 1_002

interface Matcher {
  form: string
  /** For a short password, the form only as a whole URL value; null when matched anywhere. */
  whole: RegExp | null
  /** For a short password, the form only as a word of its own; null when matched anywhere. */
  word: RegExp | null
  /** Whether reads are struck of it; requests are refused either way. */
  read: boolean
}

interface Entry {
  /** The forms the password takes as typed, collapsed, escaped and encoded, longest first. */
  matchers: Matcher[]
  /** The password raw and JSON-escaped, whose heads are struck where a page read cut a value short. */
  cuts: string[]
  origin: string
  contents: WebContents
  /** Whether requests from its page are checked now. */
  guardsRequests: () => boolean
}

interface RememberOptions {
  /**
   * Marks a password the user entered rather than the agent: its page's requests are checked only
   * while this says the agent can reach that page, so a tab of a chat that never asked the agent
   * for the browser keeps a plain browser.
   */
  agentReaches?: () => boolean
  /**
   * Replaces what was remembered under the same key for this page, such as the value of a field
   * the user is still typing into, so a half-typed password does not stay behind.
   */
  key?: string
}

const ALWAYS = () => true

/**
 * The ways a URL-shaped string decodes: percent escapes alone and with `+` as
 * a space, once and twice. Malformed escapes are left as they are.
 */
function decodings(text: string): string[] {
  const decode = (value: string, plusAsSpace: boolean) =>
    (plusAsSpace ? value.replace(/\+/g, ' ') : value).replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run)
      } catch {
        return run
      }
    })
  const found = new Set<string>()
  let layer = [text]
  for (let decodes = 0; decodes < MAX_DECODES; decodes++) {
    layer = layer.flatMap((value) => [decode(value, false), decode(value, true)])
    for (const value of layer) found.add(value)
  }
  found.delete(text)
  return [...found]
}

/**
 * Every password filled or typed into a page, so it can be struck from
 * everything the agent reads, including a tab the agent reaches only later,
 * and kept out of every request a page the agent can reach makes.
 * Each one lives exactly as long as the page it was filled into stays on that
 * origin: the field can hold it for as long as that lasts.
 */
export class AgentSecrets {
  /** What every check reads, rebuilt only when either list changes. */
  private derived: {
    pages: Map<WebContents, Array<() => boolean>>
    matchers: Matcher[]
    cuts: string[]
  } | null = null
  /** Passwords the agent filled. */
  private readonly entries = this.createList()
  /** Passwords the user entered, kept apart so however many they type never push out one above. */
  private readonly userEntries = this.createList()
  private readonly watched = new WeakSet<WebContents>()

  private createList(): LRUCache<string, Entry> {
    return new LRUCache<string, Entry>({
      max: MAX_SECRETS,
      dispose: () => {
        this.derived = null
      },
    })
  }

  remember(
    secret: string,
    contents: WebContents,
    origin: string,
    { agentReaches, key = secret }: RememberOptions = {}
  ): void {
    const values = [...new Set([secret, secret.replace(/\s+/g, ' ').trim()])].filter(Boolean)
    const forms = new Set<string>()
    const cuts = new Set<string>()
    for (const value of values) {
      const escaped = JSON.stringify(value).slice(1, -1)
      for (const form of [
        value,
        escaped,
        encodeURIComponent(value),
        encodeURI(value),
        new URLSearchParams([['', value]]).toString().slice(1),
        Buffer.from(value).toString('base64'),
        Buffer.from(value).toString('base64url'),
      ]) {
        forms.add(form)
        forms.add(form.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase()))
      }
      if (secret.length >= MIN_FREE_MATCH_LENGTH) {
        cuts.add(value)
        cuts.add(escaped)
      }
    }
    const list = agentReaches ? this.userEntries : this.entries
    list.set(`${contents.id}:${key}`, {
      // The password itself is always matched; derived forms only when long enough to be its own.
      matchers: [...forms]
        .filter((form) => form.length >= MIN_FORM_LENGTH || values.includes(form))
        .sort((left, right) => right.length - left.length)
        .map((form) => {
          const read = secret.trim().length >= MIN_READ_LENGTH
          if (secret.length >= MIN_FREE_MATCH_LENGTH) return { form, whole: null, word: null, read }
          const pattern = escapeRegExp(form)
          return {
            form,
            whole: new RegExp(`(^|["'=?&#])${pattern}(?=$|["'&#;])`, 'g'),
            word: new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'gu'),
            read,
          }
        }),
      cuts: [...cuts],
      origin,
      contents,
      guardsRequests: agentReaches ?? ALWAYS,
    })
    this.derived = null
    this.watch(contents)
  }

  /** A page that leaves for another origin, or closes, takes its passwords out of the list. */
  private watch(contents: WebContents): void {
    if (this.watched.has(contents)) return
    this.watched.add(contents)
    const forgetUnless = (keep: (entry: Entry) => boolean) => {
      for (const list of [this.entries, this.userEntries]) {
        for (const [key, entry] of list.entries()) {
          if (entry.contents === contents && !keep(entry)) list.delete(key)
        }
      }
    }
    contents.once('destroyed', () => forgetUnless(() => false))
    contents.on('did-navigate', (_event, url) => {
      const origin = normalizeOrigin(url)
      forgetUnless((entry) => entry.origin === origin)
    })
    // A navigation carrying a password is stopped before it commits, so not even an error page
    // holds its address; every other request carrying one is refused where all requests are.
    const refuse = (event: { url: string; preventDefault(): void }) => {
      if (this.watches(contents) && this.contains(event.url)) event.preventDefault()
    }
    contents.on('will-frame-navigate', refuse)
    contents.on('will-redirect', refuse)
    // A script that puts a password in the address without loading a page
    // (`history.pushState`, a hash) has it taken back out before the address
    // reaches history or a restored tab.
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame || !this.watches(contents) || !this.contains(url)) return
      const clean = new URL(url)
      clean.search = ''
      clean.hash = ''
      const safe = this.contains(clean.href) ? clean.origin : clean.href
      if (this.contains(safe)) return
      const code = `if (location.href === ${JSON.stringify(url)}) history.replaceState(history.state, '', ${JSON.stringify(safe)})`
      void contents
        .executeJavaScriptInIsolatedWorld(ADDRESS_CLEANUP_WORLD_ID, [{ code }])
        .catch(() => {})
    })
  }

  /** Forgets what the user entered under `key` on this page, such as a field they cleared. */
  forget(contents: WebContents, key: string): void {
    this.userEntries.delete(`${contents.id}:${key}`)
  }

  clear(): void {
    this.entries.clear()
    this.userEntries.clear()
  }

  private get empty(): boolean {
    return !this.entries.size && !this.userEntries.size
  }

  private lists(): NonNullable<AgentSecrets['derived']> {
    if (!this.derived) {
      const all = [...this.entries.values(), ...this.userEntries.values()]
      const pages = new Map<WebContents, Array<() => boolean>>()
      for (const { contents, guardsRequests } of all) {
        pages.set(contents, [...(pages.get(contents) ?? []), guardsRequests])
      }
      this.derived = {
        pages,
        // Longest first across every password, so striking one never leaves part of another.
        matchers: all
          .flatMap((entry) => entry.matchers)
          .sort((left, right) => right.form.length - left.form.length),
        cuts: all.flatMap((entry) => entry.cuts),
      }
    }
    return this.derived
  }

  /** Whether requests from `contents` itself are checked now. */
  private guards(contents: WebContents): boolean {
    return (
      this.lists()
        .pages.get(contents)
        ?.some((guardsRequests) => guardsRequests()) ?? false
    )
  }

  private matches(text: string): boolean {
    for (const { form, whole } of this.lists().matchers) {
      if (text.includes(form) && (!whole || text.search(whole) !== -1)) return true
    }
    return false
  }

  /** Whether a read of `text` would strike a password: as its own word when the password is short. */
  private readMatches(text: string): boolean {
    for (const { form, word, read } of this.lists().matchers) {
      if (read && text.includes(form) && (!word || text.search(word) !== -1)) return true
    }
    return false
  }

  /** Whether `text`, or a URL it decodes to, holds a remembered password. */
  contains(text: string): boolean {
    if (this.empty) return false
    if (this.matches(text)) return true
    return /[%+]/.test(text) && decodings(text).some((decoded) => this.matches(decoded))
  }

  /**
   * Whether a request from `contents` is checked at all: only while a password
   * is live in a page the agent can reach, and only from that page (its
   * frames and workers included), a popup that page opened, or a service
   * worker, which has no page. Whether the agent can reach a page is asked
   * live, so a tab the user entered a password in is watched from the moment
   * the agent can reach it.
   */
  watches(contents: WebContents | null | undefined): boolean {
    if (this.empty) return false
    if (!contents) return [...this.lists().pages.keys()].some((page) => this.guards(page))
    // A popup the page opened, or one opened from that popup, is watched with it: it can read
    // the page through `window.opener` and be sent to the password's address.
    let current: WebContents | undefined = contents
    for (let depth = 0; current && depth <= MAX_OPENER_DEPTH; depth++) {
      if (this.guards(current)) return true
      const opener: WebFrameMain | null | undefined = current.opener?.top
      current = opener ? webContents.fromFrame(opener) : undefined
    }
    return false
  }

  /**
   * `text` with every remembered password of four or more characters struck
   * out: in any form it takes, in a URL a script built by any encoding, and
   * wholly where a page read cut a value off partway through a password.
   */
  redact(text: string): string {
    if (this.empty) return text
    // Line by line, so decoding rewrites only a line that holds a copy; a password, even one
    // with spaces in it, stays on one line.
    return this.strike(text)
      .split('\n')
      .map((line) => (/[%+]/.test(line) ? this.strikeDecodedLine(line) : line))
      .join('\n')
  }

  /**
   * Decodes only the whitespace-separated tokens that hold an encoded copy, so `+` and `%xx`
   * elsewhere on the line survive; the whole line is decoded only when a copy spans tokens.
   */
  private strikeDecodedLine(line: string): string {
    const struck = line
      .split(/(\s+)/)
      .map((token) => (/[%+]/.test(token) ? this.strikeDecoded(token) : token))
      .join('')
    const spans =
      this.readMatches(struck) || decodings(struck).some((decoded) => this.readMatches(decoded))
    return spans ? this.strikeDecoded(struck) : struck
  }

  /**
   * A URL a script assembled can encode the password in ways no fixed form covers; such a match
   * comes back decoded, with the password struck, until no decoding holds another copy.
   */
  private strikeDecoded(token: string): string {
    let redacted = token
    for (let round = 0; round <= MAX_DECODES && /[%+]/.test(redacted); round++) {
      const decoded = decodings(redacted).find((candidate) => this.readMatches(candidate))
      if (decoded === undefined) break
      redacted = this.strike(decoded)
    }
    return redacted
  }

  private strike(text: string): string {
    let redacted = text
    for (const { form, word, read } of this.lists().matchers) {
      if (!read || !redacted.includes(form)) continue
      redacted = word
        ? redacted.replace(word, '[redacted]')
        : redacted.split(form).join('[redacted]')
    }
    for (const cut of this.lists().cuts) redacted = strikeCutHeads(redacted, cut)
    return redacted
  }
}

/**
 * `text` with every head of `cut` struck where it ends a value a page read cut
 * short: at the end of the text, or right before a closing quote. Found by
 * walking the text, so a long password costs no more than a short one.
 */
function strikeCutHeads(text: string, cut: string): string {
  const stem = cut.slice(0, MIN_CUT_HEAD)
  let redacted = text
  for (let at = redacted.indexOf(stem); at !== -1; at = redacted.indexOf(stem, at + 1)) {
    let length = MIN_CUT_HEAD
    while (length < cut.length && redacted[at + length] === cut[length]) length++
    const end = at + length
    const closed = end === redacted.length || redacted[end] === '"' || redacted[end] === "'"
    if (length === cut.length || !closed) continue
    redacted = `${redacted.slice(0, at)}[redacted]${redacted.slice(end)}`
  }
  return redacted
}

/** The one list the fill coordinator adds to and every request and agent read is checked against. */
export const agentSecrets = new AgentSecrets()
