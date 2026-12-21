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
/** How many popups deep a chain opened from a page holding a password is still followed. */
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
}

interface Entry {
  secret: string
  /**
   * The forms the password takes as entered, collapsed, escaped and encoded, longest first; a long
   * typed one only as entered and collapsed.
   */
  matchers: Matcher[]
  /** The password raw and JSON-escaped, whose heads are struck where a page read cut a value short. */
  cuts: string[]
  origin: string
  contents: WebContents
  /** Whether its tab's address has carried it, so it outlives the page: going back can bring it back. */
  inAddress: boolean
}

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
 * everything the agent reads, including a tab the agent reaches only later.
 *
 * One the agent filled is struck everywhere, and no request from its page may
 * carry it. One the user entered, picked or typed, never stops a request, so
 * their own sign-ins work as in any browser. It is struck only from what comes
 * from its own tab, another page on its origin, or a popup that tab opened: the
 * page could have chosen what was in the field, and so cannot strike chosen
 * words from every other site.
 *
 * Each one lives as long as the page it was entered in stays on that origin,
 * which is as long as the field can hold it. Clearing the field, or newer
 * passwords taking its place, ends it sooner. One the user entered that its
 * tab's address has carried is kept a second time for as long as the tab.
 */
export class AgentSecrets {
  /** What every check reads, rebuilt only when either list changes. */
  private derived: {
    /** The pages the agent filled a password into, whose requests are checked. */
    guarded: Set<WebContents>
    /** The agent's own fills, which apply everywhere. */
    agent: Strikes
    /** Each source page's strikes, its user entries added. */
    scoped: LRUCache<string, Strikes>
  } | null = null
  /** Passwords the agent filled. */
  private readonly agentEntries = this.createList()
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

  /** Remembers a password the agent filled into a page on `origin`. */
  rememberAgentFill(secret: string, contents: WebContents, origin: string): void {
    this.agentEntries.set(`${contents.id}:${secret}`, this.entryFor(secret, contents, origin, true))
    this.entered(contents)
  }

  /**
   * Remembers a password the user picked or typed into a page on `origin`. A typed one names its
   * `field`: each value replaces the field's last, so a half-typed one does not stay behind.
   */
  rememberUserEntry(secret: string, contents: WebContents, origin: string, field?: string): void {
    const key = field === undefined ? `${contents.id}:${secret}` : fieldKey(contents, field)
    const encoded = field === undefined || secret.length <= MAX_ENCODED_TYPED_LENGTH
    const entry = this.entryFor(secret, contents, origin, encoded)
    entry.inAddress = this.carries(contents.getURL(), entry)
    this.addUserEntry(key, entry)
  }

  private addUserEntry(key: string, entry: Entry): void {
    if (!this.userEntries.has(key)) {
      const onPage = [...this.userEntries.rkeys()].filter(
        (oldest) => this.userEntries.peek(oldest)?.contents === entry.contents
      )
      if (onPage.length >= MAX_USER_SECRETS_PER_PAGE) this.userEntries.delete(onPage[0])
    }
    this.userEntries.set(key, entry)
    this.entered(entry.contents)
  }

  /**
   * Keeps every password the user entered in `from` that `url` carries struck in `to` until that
   * tab closes, whatever happens to the field it was entered in. `to` is the tab itself as it
   * navigates, or a tab its page opens.
   */
  carryInAddress(from: WebContents, to: WebContents, url: string): void {
    const entries = [...this.userEntries.values()].filter((entry) => entry.contents === from)
    for (const entry of entries) {
      const key = `${to.id}:address:${entry.secret}`
      if (this.userEntries.has(key) || !this.carries(url, entry)) continue
      this.addUserEntry(key, { ...entry, contents: to, inAddress: true })
    }
  }

  /** Hands everything the user entered in a tab to the view that replaces its page. */
  moveUserEntries(from: WebContents, to: WebContents): void {
    // Oldest first, so the page limit still drops the oldest.
    for (const [key, entry] of [...this.userEntries.entries()].reverse()) {
      if (entry.contents !== from) continue
      this.userEntries.delete(key)
      this.addUserEntry(key.replace(`${from.id}:`, `${to.id}:`), { ...entry, contents: to })
    }
  }

  private carries(url: string, entry: Entry): boolean {
    return [url, ...decodings(url)].some((address) => this.readMatches(address, entry))
  }

  private entered(contents: WebContents): void {
    this.derived = null
    this.watch(contents)
  }

  /** `encoded` false matches the password only as entered. */
  private entryFor(secret: string, contents: WebContents, origin: string, encoded: boolean): Entry {
    const values = [...new Set([secret, secret.replace(/\s+/g, ' ').trim()])].filter(Boolean)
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
    return {
      secret,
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
      inAddress: false,
    }
  }

  /**
   * A page that leaves for another origin takes its passwords out of the list, except those kept
   * for its address; one that closes takes them all.
   */
  private watch(contents: WebContents): void {
    if (this.watched.has(contents)) return
    this.watched.add(contents)
    const forgetUnless = (keep: (entry: Entry) => boolean) => {
      for (const list of [this.agentEntries, this.userEntries]) {
        for (const [key, entry] of list.entries()) {
          if (entry.contents === contents && !keep(entry)) list.delete(key)
        }
      }
    }
    contents.once('destroyed', () => forgetUnless(() => false))
    contents.on('did-navigate', (_event, url) => {
      this.carryInAddress(contents, contents, url)
      const origin = normalizeOrigin(url)
      forgetUnless((entry) => entry.inAddress || entry.origin === origin)
    })
    // A navigation carrying a password the agent filled is stopped before it commits, so not even
    // an error page holds its address; every other request carrying one is refused where all
    // requests are.
    const refuse = (event: { url: string; preventDefault(): void }) => {
      if (this.watches(contents) && this.contains(event.url)) event.preventDefault()
    }
    contents.on('will-frame-navigate', refuse)
    contents.on('will-redirect', refuse)
    // A script that puts one in the address without loading a page
    // (`history.pushState`, a hash) has it taken back out before the address
    // reaches history or a restored tab.
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      this.carryInAddress(contents, contents, url)
      if (!this.watches(contents) || !this.contains(url)) return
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

  /** Forgets what the user typed into a field they cleared. */
  forget(contents: WebContents, field: string): void {
    this.userEntries.delete(fieldKey(contents, field))
  }

  clear(): void {
    this.agentEntries.clear()
    this.userEntries.clear()
  }

  private get empty(): boolean {
    return !this.agentEntries.size && !this.userEntries.size
  }

  private lists(): NonNullable<AgentSecrets['derived']> {
    if (!this.derived) {
      const agentEntries = [...this.agentEntries.values()]
      this.derived = {
        guarded: new Set(agentEntries.map((entry) => entry.contents)),
        agent: strikesOf(agentEntries),
        scoped: new LRUCache({ max: MAX_SCOPED_SOURCES }),
      }
    }
    return this.derived
  }

  /**
   * What a read from `source` is checked against: the agent's own fills, and what the
   * user entered in `source`, another page on its origin, or a page that opened it, which can
   * hand a popup the password through `window.opener` or a message. With no source, the agent's
   * own fills alone.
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
      strikes = own.length ? strikesOf([...this.agentEntries.values(), ...own]) : agent
      scoped.set(cacheKey, strikes)
    }
    return strikes
  }

  private matches(text: string, { matchers }: Strikes): boolean {
    for (const { form, whole } of matchers) {
      if (text.includes(form) && (!whole || text.search(whole) !== -1)) return true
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

  /** Whether `text`, or a URL it decodes to, holds a password the agent filled. */
  contains(text: string): boolean {
    if (!this.agentEntries.size) return false
    const { agent } = this.lists()
    if (this.matches(text, agent)) return true
    return /[%+]/.test(text) && decodings(text).some((decoded) => this.matches(decoded, agent))
  }

  /**
   * Whether a request from `contents` is checked at all: only while a password
   * the agent filled is live, and only from the page it was filled into (its
   * frames and workers included), a popup that page opened, or a service
   * worker, which has no page. While none is live, a request costs one size check.
   */
  watches(contents: WebContents | null | undefined): boolean {
    if (!this.agentEntries.size) return false
    if (!contents) return true
    // A popup the page opened, or one opened from that popup, is watched with it: it can read
    // the page through `window.opener` and be sent to the password's address.
    const { guarded } = this.lists()
    return openerChain(contents).some((page) => guarded.has(page))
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
