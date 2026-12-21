import { escapeRegExp } from '@sim/utils/string'
import { type WebContents, webContents, type WebFrameMain } from 'electron'
import { LRUCache } from 'lru-cache'
import { normalizeOrigin } from '@/main/browser-credentials/origin'

const MAX_SECRETS = 100
/** Most passwords one page keeps from the user; the oldest goes first. */
const MAX_USER_SECRETS_PER_PAGE = 16
/**
 * Longest typed password that is kept in every encoded form; a longer one is matched only as
 * typed, so a long paste rebuilt on every keystroke stays cheap. Filled passwords have no limit.
 */
const MAX_ENCODED_TYPED_LENGTH = 512
/** Pages whose own set of passwords to strike is kept between changes. */
const MAX_SCOPED_SOURCES = 64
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
/** Shorter passwords are not struck from reads, where they match ordinary words. */
const MIN_READ_LENGTH = 4
/** URLs decode at most this many times, which unwraps a double-encoded value. */
const MAX_DECODES = 2
/** How many popups deep a chain opened from a page holding a password is still watched. */
const MAX_OPENER_DEPTH = 8
/** A world of its own, so a page cannot replace the history methods it calls. */
const ADDRESS_CLEANUP_WORLD_ID = 1_002

interface Matcher {
  form: string
  /** For a short password, the form only as a whole URL value; null when matched anywhere. */
  whole: RegExp | null
  /** For a short password, the form only as a word of its own; null when matched anywhere. */
  word: RegExp | null
  /** Whether reads are struck of it. */
  read: boolean
  /** Whether requests carrying it are refused. */
  refuse: boolean
}

interface Entry {
  /**
   * The forms the password takes as entered, collapsed, escaped and encoded, longest first; a long
   * typed one only as entered and collapsed.
   */
  matchers: Matcher[]
  /** The password raw and JSON-escaped, whose heads are struck where a page read cut a value short. */
  cuts: string[]
  origin: string
  contents: WebContents
  /** Whether requests from its page are checked now. */
  guardsRequests: () => boolean
  /** Whether the user typed it, so it never refuses a request. */
  typed: boolean
  /** Whether it was typed and its tab's address has carried it, which going back can bring back. */
  inAddress: boolean
}

interface RememberOptions {
  /**
   * Marks a saved password the user filled: its page's requests are checked only while this says
   * the agent can reach that page, so a tab of a chat that never asked the agent for the browser
   * keeps a plain browser.
   */
  agentReaches?: () => boolean
  /**
   * Marks a password the user is typing, by the field it is in: each value replaces the field's
   * last, so a half-typed one does not stay behind. It is struck from reads but never refuses a
   * request, since what the user types can be any text their own page also puts in an address.
   */
  field?: string
}

const ALWAYS = () => true
const NEVER = () => false

function fieldKey(contents: WebContents, field: string): string {
  return `${contents.id}:field:${field}`
}

/** The passwords one read or request is checked against, longest form first. */
interface Strikes {
  matchers: Matcher[]
  cuts: string[]
}

function strikesOf(entries: Entry[]): Strikes {
  return {
    // Longest first across every password, so striking one never leaves part of another.
    matchers: entries
      .flatMap((entry) => entry.matchers)
      .sort((left, right) => right.form.length - left.form.length),
    cuts: entries.flatMap((entry) => entry.cuts),
  }
}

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
 * everything the agent reads, including a tab the agent reaches only later. A
 * filled one is also kept out of every request a page the agent can reach
 * makes; a typed one never stops a request.
 * A password the agent filled is struck everywhere. One the user entered is
 * struck only from what comes from its own tab, another page on its origin, or
 * a popup that tab opened, since the page could have chosen what was in the
 * field, and so cannot strike chosen words from every other site.
 * Each one lives as long as the page it was entered in stays on that origin,
 * which is as long as the field can hold it; a typed one its tab's address has
 * carried lives as long as the tab. Clearing the field, or newer passwords
 * taking its place, ends it sooner.
 */
export class AgentSecrets {
  /** What every check reads, rebuilt only when either list changes. */
  private derived: {
    pages: Map<WebContents, Array<() => boolean>>
    /** The agent's own fills, which apply everywhere. */
    agent: Strikes
    /** Each source page's strikes, its user entries added. */
    scoped: LRUCache<string, Strikes>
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
    { agentReaches, field }: RememberOptions = {}
  ): void {
    const typed = field !== undefined
    const values = [...new Set([secret, secret.replace(/\s+/g, ' ').trim()])].filter(Boolean)
    const encoded = !typed || secret.length <= MAX_ENCODED_TYPED_LENGTH
    const forms = new Set<string>()
    const cuts = new Set<string>()
    for (const value of values) {
      const escaped = JSON.stringify(value).slice(1, -1)
      for (const form of encoded
        ? [
            value,
            escaped,
            encodeURIComponent(value),
            encodeURI(value),
            new URLSearchParams([['', value]]).toString().slice(1),
            Buffer.from(value).toString('base64'),
            Buffer.from(value).toString('base64url'),
          ]
        : [value]) {
        forms.add(form)
        forms.add(form.replace(/%[0-9A-F]{2}/g, (hex) => hex.toLowerCase()))
      }
      if (secret.length >= MIN_FREE_MATCH_LENGTH) {
        cuts.add(value)
        if (encoded) cuts.add(escaped)
      }
    }
    const byUser = typed || agentReaches !== undefined
    const list = byUser ? this.userEntries : this.entries
    const entryKey = typed ? fieldKey(contents, field) : `${contents.id}:${secret}`
    if (byUser && !list.has(entryKey)) {
      const onPage = [...list.rkeys()].filter((oldest) => list.peek(oldest)?.contents === contents)
      if (onPage.length >= MAX_USER_SECRETS_PER_PAGE) list.delete(onPage[0])
    }
    const entry: Entry = {
      // The password itself is always matched; derived forms only when long enough to be its own.
      matchers: [...forms]
        .filter((form) => form.length >= MIN_FORM_LENGTH || values.includes(form))
        .sort((left, right) => right.length - left.length)
        .map((form) => {
          const read = secret.trim().length >= MIN_READ_LENGTH
          const refuse = !typed
          if (secret.length >= MIN_FREE_MATCH_LENGTH)
            return { form, whole: null, word: null, read, refuse }
          const pattern = escapeRegExp(form)
          return {
            form,
            whole: new RegExp(`(^|["'=?&#])${pattern}(?=$|["'&#;])`, 'g'),
            word: new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'gu'),
            read,
            refuse,
          }
        }),
      cuts: [...cuts],
      origin,
      contents,
      guardsRequests: typed ? NEVER : (agentReaches ?? ALWAYS),
      typed,
      inAddress: false,
    }
    list.set(entryKey, entry)
    this.noteAddress([entry], contents.getURL())
    this.derived = null
    this.watch(contents)
  }

  /**
   * A page that leaves for another origin takes its passwords out of the list, except typed ones
   * its address has carried; one that closes takes them all.
   */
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
      this.noteAddress(this.enteredIn(contents), url)
      const origin = normalizeOrigin(url)
      forgetUnless((entry) => entry.inAddress || entry.origin === origin)
    })
    // A navigation carrying a password is stopped before it commits, so not even an error page
    // holds its address; every other request carrying one is refused where all requests are.
    const refuse = (event: { url: string; preventDefault(): void }) => {
      if (this.watches(contents) && this.contains(event.url, contents)) event.preventDefault()
    }
    contents.on('will-frame-navigate', refuse)
    contents.on('will-redirect', refuse)
    // A script that puts a password in the address without loading a page
    // (`history.pushState`, a hash) has it taken back out before the address
    // reaches history or a restored tab.
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      this.noteAddress(this.enteredIn(contents), url)
      if (!this.watches(contents) || !this.contains(url, contents)) return
      const clean = new URL(url)
      clean.search = ''
      clean.hash = ''
      const safe = this.contains(clean.href, contents) ? clean.origin : clean.href
      if (this.contains(safe, contents)) return
      const code = `if (location.href === ${JSON.stringify(url)}) history.replaceState(history.state, '', ${JSON.stringify(safe)})`
      void contents
        .executeJavaScriptInIsolatedWorld(ADDRESS_CLEANUP_WORLD_ID, [{ code }])
        .catch(() => {})
    })
  }

  private enteredIn(contents: WebContents): Entry[] {
    return [...this.userEntries.values()].filter((entry) => entry.contents === contents)
  }

  /** Marks the typed passwords among `entries` that their tab's address `url` carries. */
  private noteAddress(entries: Entry[], url: string): void {
    const typed = entries.filter((entry) => entry.typed)
    if (!typed.length) return
    const addresses = [url, ...decodings(url)]
    for (const entry of typed)
      entry.inAddress ||= addresses.some((address) => this.readMatches(address, entry))
  }

  /** Forgets what the user typed into a field they cleared. */
  forget(contents: WebContents, field: string): void {
    this.userEntries.delete(fieldKey(contents, field))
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
      const pages = new Map<WebContents, Array<() => boolean>>()
      for (const { contents, guardsRequests } of [
        ...this.entries.values(),
        ...this.userEntries.values(),
      ]) {
        pages.set(contents, [...(pages.get(contents) ?? []), guardsRequests])
      }
      this.derived = {
        pages,
        agent: strikesOf([...this.entries.values()]),
        scoped: new LRUCache({ max: MAX_SCOPED_SOURCES }),
      }
    }
    return this.derived
  }

  /**
   * What a read or request from `source` is checked against: the agent's own fills, and what the
   * user entered in `source`, another page on its origin, or a page that opened it, which can
   * hand a popup the password through `window.opener` or a message. With no source (a service
   * worker), the agent's own fills alone.
   */
  private strikesFor(source: WebContents | undefined): Strikes {
    const { agent, scoped } = this.lists()
    if (!source || !this.userEntries.size) return agent
    const origin = source.isDestroyed() ? null : normalizeOrigin(source.getURL())
    const chain = openerChain(source)
    const cacheKey = `${chain.map((page) => page.id).join(',')}:${origin}`
    let strikes = scoped.get(cacheKey)
    if (!strikes) {
      const own = [...this.userEntries.values()].filter(
        (entry) => chain.includes(entry.contents) || (origin !== null && entry.origin === origin)
      )
      strikes = own.length ? strikesOf([...this.entries.values(), ...own]) : agent
      scoped.set(cacheKey, strikes)
    }
    return strikes
  }

  /** Whether requests from `contents` itself are checked now. */
  private guards(contents: WebContents): boolean {
    return (
      this.lists()
        .pages.get(contents)
        ?.some((guardsRequests) => guardsRequests()) ?? false
    )
  }

  private matches(text: string, { matchers }: Strikes): boolean {
    for (const { form, whole, refuse } of matchers) {
      if (refuse && text.includes(form) && (!whole || text.search(whole) !== -1)) return true
    }
    return false
  }

  /** Whether a read of `text` would strike a password: as its own word when the password is short. */
  private readMatches(text: string, { matchers }: Strikes): boolean {
    for (const { form, word, read } of matchers) {
      if (read && text.includes(form) && (!word || text.search(word) !== -1)) return true
    }
    return false
  }

  /** Whether `text`, or a URL it decodes to, holds a password a request from `source` must not carry. */
  contains(text: string, source?: WebContents): boolean {
    if (this.empty) return false
    const strikes = this.strikesFor(source)
    if (this.matches(text, strikes)) return true
    return /[%+]/.test(text) && decodings(text).some((decoded) => this.matches(decoded, strikes))
  }

  /**
   * Whether a request from `contents` is checked at all: only while a filled
   * password is live in a page the agent can reach, and only from that page (its
   * frames and workers included), a popup that page opened, or a service
   * worker, which has no page and is checked for the agent's own fills alone.
   * Whether the agent can reach a page is asked live, so a tab the user
   * filled a password in is watched from the moment the agent can reach it.
   */
  watches(contents: WebContents | null | undefined): boolean {
    if (this.empty) return false
    if (!contents) return this.entries.size > 0
    // A popup the page opened, or one opened from that popup, is watched with it: it can read
    // the page through `window.opener` and be sent to the password's address.
    return openerChain(contents).some((page) => this.guards(page))
  }

  /**
   * `text` read from `source` with every password of four or more characters
   * that applies there struck out: in any form it takes, in a URL a script
   * built by any encoding, and wholly where a page read cut a value off partway
   * through a password.
   */
  redact(text: string, source?: WebContents): string {
    if (this.empty) return text
    const strikes = this.strikesFor(source)
    // Line by line, so decoding rewrites only a line that holds a copy; a password, even one
    // with spaces in it, stays on one line.
    return this.strike(text, strikes)
      .split('\n')
      .map((line) => (/[%+]/.test(line) ? this.strikeDecodedLine(line, strikes) : line))
      .join('\n')
  }

  /**
   * Decodes only the whitespace-separated tokens that hold an encoded copy, so `+` and `%xx`
   * elsewhere on the line survive; the whole line is decoded only when a copy spans tokens.
   */
  private strikeDecodedLine(line: string, strikes: Strikes): string {
    const struck = line
      .split(/(\s+)/)
      .map((token) => (/[%+]/.test(token) ? this.strikeDecoded(token, strikes) : token))
      .join('')
    const spans =
      this.readMatches(struck, strikes) ||
      decodings(struck).some((decoded) => this.readMatches(decoded, strikes))
    return spans ? this.strikeDecoded(struck, strikes) : struck
  }

  /**
   * A URL a script assembled can encode the password in ways no fixed form covers; such a match
   * comes back decoded, with the password struck, until no decoding holds another copy.
   */
  private strikeDecoded(token: string, strikes: Strikes): string {
    let redacted = token
    for (let round = 0; round <= MAX_DECODES && /[%+]/.test(redacted); round++) {
      const decoded = decodings(redacted).find((candidate) => this.readMatches(candidate, strikes))
      if (decoded === undefined) break
      redacted = this.strike(decoded, strikes)
    }
    return redacted
  }

  private strike(text: string, { matchers, cuts }: Strikes): string {
    let redacted = text
    for (const { form, word, read } of matchers) {
      if (!read || !redacted.includes(form)) continue
      redacted = word
        ? redacted.replace(word, '[redacted]')
        : redacted.split(form).join('[redacted]')
    }
    for (const cut of cuts) redacted = strikeCutHeads(redacted, cut)
    return redacted
  }
}

/** `contents` and the pages that opened it, nearest first, as far as a popup chain is watched. */
function openerChain(contents: WebContents): WebContents[] {
  const chain: WebContents[] = []
  let current: WebContents | undefined = contents
  for (let depth = 0; current && depth <= MAX_OPENER_DEPTH; depth++) {
    chain.push(current)
    const opener: WebFrameMain | null | undefined = current.opener?.top
    current = opener ? webContents.fromFrame(opener) : undefined
  }
  return chain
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
