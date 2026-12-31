/** A stretch of meeting time, in milliseconds from the meeting's start. */
export interface Span {
  startMs: number
  endMs: number
}

/** A line of speech on the other people's track, under the voice speech-to-text told apart. */
export interface VoiceSpeech extends Span {
  label: string
}

/**
 * Someone the meeting app showed speaking (`speaking`), or in a call of two (`roster`): when the
 * app could not tell which of the two was the owner, both are sent, and the owner's name leaves
 * the other.
 */
export interface SpeakerTurn extends Span {
  kind: 'speaking' | 'roster'
  name: string
}

/** A voice speaks this long before it is named at all. */
const MIN_SPEECH_MS = 3_000
/**
 * A name shown speaking was shown over this much of a single line: someone who only interjects
 * while another person's indicator stays lit never takes that person's name.
 */
const MIN_AGREEMENT_IN_LINE_MS = 2_000
/**
 * An indicator can stay lit a few seconds after its speaker stops, over whoever speaks next. So the
 * name must have been shown over this share of the voice's speech, though never more than
 * {@link MAX_REQUIRED_AGREEMENT_MS} is asked for.
 */
const MIN_SHARE_OF_SPEECH = 0.8
/** Longer than one lingering indicator is likely to last. */
const MAX_REQUIRED_AGREEMENT_MS = 5_000
/** Of the speech the app showed someone for, this much went to the one name. */
const MIN_MAJORITY = 0.6
/** Of all its speech, the app showed someone over this much. */
const MIN_COVERAGE = 0.3
/** The name it takes was shown this many times longer than the next one. */
const MIN_LEAD = 2
/**
 * How far the app's indicator may run behind the sound, or ahead of it, as tried. Indicators light
 * once a voice has been heard for a while, and our own capture is late by its buffering.
 */
const LAG_RANGE_MS = { from: -1_500, to: 500, step: 100 }
/** Less agreement than this, at any lag, is too little to tell the lag from. */
const MIN_LAG_EVIDENCE_MS = 60_000
const DEFAULT_LAG_MS = -300
/** Someone shown speaking over this much of the owner's own speech, and more than others', is them. */
const MIN_OWNER_MS = 2_000

/**
 * Display names that name a device, a room or nobody in particular, not a person: what Zoom, Meet
 * and Teams show for someone who joined from a phone or a meeting room, by dialling in, or as a
 * guest. Matched against a name as {@link comparable} spells it.
 */
const NOT_A_PERSON = [
  /(?<!\p{L})(iphone|ipad|android)(?!\p{L})/u,
  /(?<!\p{L})(galaxy|pixel)\s+\S*\d|['’]s (galaxy|pixel)(?!\p{L})/u,
  /(?<!\p{L})((conference|conf|meeting|board|huddle) room|boardroom)(?!\p{L})|^room\s+\S*\d/u,
  /^guest(\s*\d*|\s*\(.*\))$/,
  /^(zoom|call-in) user[\s_]*\d*$/,
  /^\+?[\d\s().*-]{6,}$/,
]

/** What each voice is called, where the app gave evidence either way: null leaves it unnamed. */
type VoiceNames = Map<string, string | null>

/**
 * Names the voices on the other people's track after whoever the meeting app showed speaking while
 * they spoke. A voice is named only when the evidence is clear, and left out of the result when
 * there is none, so a name it already has stands. Several voices may take one name, since
 * speech-to-text splits a person sometimes; a voice never takes two. While more than one person is
 * shown speaking, nobody is credited. Whoever the app showed speaking while the owner spoke, more
 * than while the others did, is the owner, and names no voice. When that is too little to name a
 * voice by, and does not point at anyone else, the only person in the call besides the owner names
 * it instead. A device, a room or a placeholder shown in place of a person leaves it unnamed.
 */
export function nameVoices(input: {
  others: readonly VoiceSpeech[]
  me: readonly Span[]
  turns: readonly SpeakerTurn[]
  /** The owner's own name, which never names a voice from the roster. */
  ownerName: string | null
}): VoiceNames {
  const byLabel = new Map<string, VoiceSpeech[]>()
  for (const line of input.others) {
    const lines = byLabel.get(line.label)
    if (lines) lines.push(line)
    else byLabel.set(line.label, [line])
  }
  const ownTiles = ownerNames(
    input.turns.filter(({ kind }) => kind === 'speaking'),
    input.me,
    input.others
  )
  const speaking = input.turns.filter(
    ({ kind, name }) => kind === 'speaking' && !ownTiles.has(name)
  )
  const lagMs = estimateLag(speaking, [...byLabel.values()])
  const shown = soloSpans(speaking.map((turn) => shift(turn, lagMs)))
  const owner = input.ownerName === null ? null : comparable(input.ownerName)
  const alone = soloSpans(
    input.turns.filter(({ kind, name }) => kind === 'roster' && comparable(name) !== owner)
  )

  const names: VoiceNames = new Map()
  for (const [label, lines] of byLabel) {
    const speechMs = lines.reduce((total, line) => total + length(line), 0)
    const shownCredit = credit(lines, shown)
    const rosterCredit = credit(lines, alone)
    if (shownCredit.coveredMs === 0 && rosterCredit.coveredMs === 0) continue
    const shownName = choose(shownCredit, speechMs)
    if (shownName !== null && isShownThroughALine(shownName, lines, shown)) {
      names.set(label, shownName)
      continue
    }
    // Too little to go on leaves it to the roster, unless it was enough to point at someone else.
    const pointsElsewhere =
      shownCredit.coveredMs >= speechMs * MIN_COVERAGE &&
      [...shownCredit.byName.keys()].some((name) => !rosterCredit.byName.has(name))
    names.set(label, pointsElsewhere ? null : choose(rosterCredit, speechMs))
  }
  return names
}

interface Credit {
  byName: Map<string, number>
  coveredMs: number
}

function choose({ byName, coveredMs }: Credit, speechMs: number): string | null {
  if (speechMs < MIN_SPEECH_MS || coveredMs < speechMs * MIN_COVERAGE) return null
  const [first, second] = [...byName].sort(([, a], [, b]) => b - a)
  if (!first) return null
  const [name, ms] = first
  const requiredMs = Math.min(speechMs * MIN_SHARE_OF_SPEECH, MAX_REQUIRED_AGREEMENT_MS)
  if (ms < requiredMs || ms < coveredMs * MIN_MAJORITY) return null
  if (second && ms < second[1] * MIN_LEAD) return null
  const spelled = comparable(name)
  return NOT_A_PERSON.some((pattern) => pattern.test(spelled)) ? null : name
}

function isShownThroughALine(
  name: string,
  lines: readonly Span[],
  solos: readonly SpeakerTurn[]
): boolean {
  return lines.some(
    (line) => (credit([line], solos).byName.get(name) ?? 0) >= MIN_AGREEMENT_IN_LINE_MS
  )
}

/** How long each name was shown alone over these lines. */
function credit(lines: readonly Span[], solos: readonly SpeakerTurn[]): Credit {
  const byName = new Map<string, number>()
  let coveredMs = 0
  for (const line of lines) {
    for (let i = firstEndingAfter(solos, line.startMs); i < solos.length; i++) {
      const solo = solos[i]
      if (solo.startMs >= line.endMs) break
      const ms = overlap(line, solo)
      if (ms <= 0) continue
      byName.set(solo.name, (byName.get(solo.name) ?? 0) + ms)
      coveredMs += ms
    }
  }
  return { byName, coveredMs }
}

/**
 * The stretches during which exactly one name was shown, in order and apart. One name shown twice
 * at once still counts as one.
 */
function soloSpans(turns: readonly SpeakerTurn[]): SpeakerTurn[] {
  const edges: { atMs: number; name: string; delta: 1 | -1 }[] = []
  for (const { name, startMs, endMs } of turns) {
    if (endMs <= startMs) continue
    edges.push({ atMs: startMs, name, delta: 1 }, { atMs: endMs, name, delta: -1 })
  }
  // Ends before starts at the same moment, so two turns that touch never overlap.
  edges.sort((a, b) => a.atMs - b.atMs || a.delta - b.delta)
  const open = new Map<string, number>()
  const solos: SpeakerTurn[] = []
  let soloName: string | null = null
  let soloSince = 0
  let i = 0
  while (i < edges.length) {
    const atMs = edges[i].atMs
    while (i < edges.length && edges[i].atMs === atMs) {
      const { name, delta } = edges[i]
      const count = (open.get(name) ?? 0) + delta
      if (count > 0) open.set(name, count)
      else open.delete(name)
      i++
    }
    const now = open.size === 1 ? [...open.keys()][0] : null
    if (now === soloName) continue
    if (soloName !== null && atMs > soloSince) {
      solos.push({ kind: 'speaking', name: soloName, startMs: soloSince, endMs: atMs })
    }
    soloName = now
    soloSince = atMs
  }
  return solos
}

/**
 * The lag at which each voice was shown as one person the longest, trying the smallest first so
 * that a tie keeps it.
 */
function estimateLag(
  turns: readonly SpeakerTurn[],
  voices: readonly (readonly VoiceSpeech[])[]
): number {
  const lags: number[] = []
  for (let lag = LAG_RANGE_MS.from; lag <= LAG_RANGE_MS.to; lag += LAG_RANGE_MS.step) lags.push(lag)
  lags.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b)
  let best = { lagMs: DEFAULT_LAG_MS, agreedMs: 0 }
  for (const lagMs of lags) {
    const solos = soloSpans(turns.map((turn) => shift(turn, lagMs)))
    let agreedMs = 0
    for (const lines of voices) {
      const { byName } = credit(lines, solos)
      agreedMs += Math.max(0, ...byName.values())
    }
    if (agreedMs > best.agreedMs) best = { lagMs, agreedMs }
  }
  return best.agreedMs >= MIN_LAG_EVIDENCE_MS ? best.lagMs : DEFAULT_LAG_MS
}

/** The names shown speaking more over the owner's own speech than over everyone else's. */
function ownerNames(
  turns: readonly SpeakerTurn[],
  me: readonly Span[],
  others: readonly Span[]
): Set<string> {
  const mine = union(me)
  const theirs = union(others)
  const byName = new Map<string, SpeakerTurn[]>()
  for (const turn of turns) {
    const own = byName.get(turn.name)
    if (own) own.push(turn)
    else byName.set(turn.name, [turn])
  }
  const owner = new Set<string>()
  for (const [name, own] of byName) {
    const shown = union(own)
    const overMine = overlapOfUnions(shown, mine)
    if (overMine >= MIN_OWNER_MS && overMine > overlapOfUnions(shown, theirs)) owner.add(name)
  }
  return owner
}

/** These spans merged where they overlap or touch, in order. */
function union(spans: readonly Span[]): Span[] {
  const sorted = spans
    .filter(({ startMs, endMs }) => endMs > startMs)
    .map(({ startMs, endMs }) => ({ startMs, endMs }))
    .sort((a, b) => a.startMs - b.startMs)
  const merged: Span[] = []
  for (const span of sorted) {
    const last = merged.at(-1)
    if (last && span.startMs <= last.endMs) last.endMs = Math.max(last.endMs, span.endMs)
    else merged.push(span)
  }
  return merged
}

/** The time two sets of ordered, apart spans share. */
function overlapOfUnions(a: readonly Span[], b: readonly Span[]): number {
  let total = 0
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    total += Math.max(0, overlap(a[i], b[j]))
    if (a[i].endMs < b[j].endMs) i++
    else j++
  }
  return total
}

/** The first of these ordered, apart spans that ends after `atMs`. */
function firstEndingAfter(spans: readonly Span[], atMs: number): number {
  let low = 0
  let high = spans.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (spans[middle].endMs <= atMs) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * A name as two apps, accounts or voices might spell it alike, whatever its case or Latin accents.
 * Only accents on Latin letters go: other scripts' marks, like Japanese voicing or Cyrillic ё,
 * tell names apart.
 */
export function comparable(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('en-US')
}

/** A run of letters, marks and digits: "O'Connor" and "Jean-Luc" are two words each. */
export const NAME_WORD = /[\p{L}\p{M}\p{N}]+/gu

/** The words of a name, as {@link comparable} spells them. */
export function nameWords(name: string): string[] {
  return (name.match(NAME_WORD) ?? []).map(comparable)
}

/** A name as two spellings of it share: its {@link nameWords}, "O’Connor" and "O'Connor" alike. */
export function nameKey(name: string): string {
  return nameWords(name).join(' ')
}

/**
 * Every name a person goes by, as {@link nameKey} spells it: each run of words in their name, so
 * "Jean-Luc Picard" goes by "Jean-Luc", "Luc Picard" and "Picard" as well as the whole of it.
 */
export function namesGoneBy(name: string): Set<string> {
  const words = nameWords(name)
  const names = new Set<string>()
  for (let from = 0; from < words.length; from++)
    for (let to = from + 1; to <= words.length; to++) names.add(words.slice(from, to).join(' '))
  return names
}

function overlap(a: Span, b: Span): number {
  return Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs)
}

function length({ startMs, endMs }: Span): number {
  return Math.max(0, endMs - startMs)
}

function shift<T extends Span>(span: T, byMs: number): T {
  return { ...span, startMs: span.startMs + byMs, endMs: span.endMs + byMs }
}
