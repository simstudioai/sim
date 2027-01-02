import { z } from 'zod'
import type { SpeakerName } from '@/lib/meetings/speakers'
import { singleLine, speechAsSaid, type SummaryLine } from '@/lib/meetings/summary/prompt'
import { comparable, NAME_WORD, nameKey, namesGoneBy, nameWords } from '@/lib/meetings/voice-names'

/**
 * What the model answers with: a name for a voice, with the lines that show it. Nothing it says is
 * taken on trust; {@link verifyNames} checks every line it points to.
 */
export const namesSchema = z.object({
  voices: z.array(
    z.object({
      label: z.string().describe('The voice as the transcript labels it, such as "Speaker 2".'),
      name: z.string().describe('The name, spelled exactly as the line that says it has it.'),
      addressLine: z
        .number()
        .nullable()
        .describe('The number of a line where someone else says the name to this voice, or null.'),
      replyLine: z
        .number()
        .nullable()
        .describe("The number of this voice's own line answering that one, or null."),
      introLine: z
        .number()
        .nullable()
        .describe('The number of a line where this voice says its own name, or null.'),
    })
  ),
})

export type NameClaim = z.output<typeof namesSchema>['voices'][number]

/** An answer to someone who named them comes within this many lines of the naming one... */
export const REPLY_MAX_LINES = 3
/** ...and starts within this long of its end. */
const REPLY_MAX_MS = 30_000
/** More words than this is a phrase, not a name. */
const NAME_MAX_WORDS = 4
const NAME_MAX_CHARS = 60
/**
 * What someone says right before their own name, as {@link comparable} words, at the start of what
 * they say: "hi all, I'm Dana", not "call me Tuesday".
 */
const INTRO_CUES = [
  ['i', 'm'],
  ['i', 'am'],
  ['my', 'name', 'is'],
]

/**
 * Words that may come before a name said to someone, at the start of what is said to them: "so
 * Theo, do you know?", "thanks Theo."
 */
const LEAD_INS = new Set([
  'hi',
  'hey',
  'hello',
  'thanks',
  'thank',
  'you',
  'so',
  'and',
  'ok',
  'okay',
  'well',
  'yes',
  'yeah',
  'right',
  'alright',
  'oh',
  'sorry',
  'great',
  'perfect',
  'cool',
  'nice',
  'sure',
  'please',
  'no',
  'morning',
])
/** Words a sentence may start with when a self-introduction follows its comma: "hi all, I'm Dana". */
const GREETINGS = new Set(['hi', 'hey', 'hello', 'good', 'morning', 'afternoon', 'evening'])
/** Titles after which a name is spoken of, not to: "I talked to Mr. Smith, and he agreed". */
const TITLES = new Set(['mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'st'])
/** Words a name between commas is said to, mid-sentence: "the next one is yours, Theo, actually". */
const SECOND_PERSON = new Set(['you', 'yours', 'yourself', 'yourselves'])
/** Words that carry a list on: "Theo, and Dana", and are never part of a name. */
const LIST_JOINERS = new Set(['and', 'or', 'nor'])
/** A name starts with a capital letter, or a letter of a script without letter case. */
const NAME_START = /^[\p{Lu}\p{Lt}\p{Lo}]/u
/** What may join the words of one name: "Jean-Luc", "O'Connor", "Mary Jane". */
const WITHIN_NAME = /^(?:\s+|['’‐-])$/u
const SENTENCE_END = /[.!?…]/u
const CLAUSE_END = /[,;:]/u
const COMMA_ONLY = /^\s*,\s*$/u

export interface NamingContext {
  lines: readonly SummaryLine[]
  ownerName: string
  /** Names the owner or the meeting app gave voices, by label, which nothing replaces. */
  givenNames: readonly SpeakerName[]
  /** The people invited, whose spelling of a name is preferred. */
  attendees: readonly { name: string | null; email: string }[]
  /** The owner's own address among the people invited, whose names are the owner's too. */
  ownAddress: string | null
}

type Speech = readonly SummaryLine[]

/** A voice on the other people's track, as {@link speakerOf} tells it from the owner. */
const voiceKey = (label: string) => `others:${label}`

/** Who said a line: the owner, a voice on the other people's track, or null when nobody knows. */
function speakerOf(line: SummaryLine): string | null {
  if (line.track === 'me') return 'me'
  return line.speakerLabel === null ? null : voiceKey(line.speakerLabel)
}

interface Token {
  raw: string
  /** As {@link comparable} spells it. */
  word: string
  start: number
  end: number
}

interface Mention {
  /** The name exactly as the line writes it. */
  spelled: string
  /**
   * Whether it is said to someone: at the start of a sentence, after at most a lead-in such as
   * "so", followed by a comma or the sentence's end; at the end of a sentence after a comma; or
   * between commas after "you". Never after a title, or among other names in a list.
   */
  isAddress: boolean
  /** Whether its speaker says it is theirs: "I'm Dana", at the start of what they say. */
  isIntro: boolean
}

function tokenize(text: string): Token[] {
  return [...text.matchAll(NAME_WORD)].map((match) => ({
    raw: match[0],
    word: comparable(match[0]),
    start: match.index,
    end: match.index + match[0].length,
  }))
}

/**
 * Where a line says the name, word for word. A name in a script with letter case is said
 * capitalized: "dana" in "dana, can you" may be a misheard word, and is not taken. Nor is a name
 * someone's thing belongs to: "Dana's" or "James'".
 */
function mentions(text: string, name: readonly string[]): Mention[] {
  const tokens = tokenize(text)
  const gap = (index: number) =>
    text.slice(tokens[index - 1]?.end ?? 0, tokens[index]?.start ?? text.length)
  const isCapitalized = (index: number) =>
    tokens[index] !== undefined && NAME_START.test(tokens[index].raw) && tokens[index].word !== 'i'
  /** Where the sentence, or the clause, that `index` is in starts. */
  const startOf = (index: number, clause: boolean) => {
    let from = index
    while (from > 0 && !SENTENCE_END.test(gap(from)) && !(clause && CLAUSE_END.test(gap(from))))
      from--
    return from
  }
  /** Whether everything said from the start of the sentence, or the clause, to `to` is a lead-in. */
  const leadsIn = (to: number, clause = false) =>
    tokens.slice(startOf(to, clause), to).every(({ word }) => LEAD_INS.has(word))
  /** Whether a capitalized run from `index` ends where a list item does: at a comma, "and" or the end. */
  const endsListItem = (index: number) => {
    let end = index
    while (isCapitalized(end + 1) && WITHIN_NAME.test(gap(end + 1))) end++
    const following = tokens[end + 1]
    return (
      following === undefined || /[,.!?…]/u.test(gap(end + 1)) || LIST_JOINERS.has(following.word)
    )
  }
  const found: Mention[] = []
  for (let at = 0; at + name.length <= tokens.length; at++) {
    const last = at + name.length - 1
    if (!NAME_START.test(tokens[at].raw)) continue
    if (!name.every((word, j) => tokens[at + j].word === word)) continue
    if (!name.slice(1).every((_, j) => WITHIN_NAME.test(gap(at + j + 1)))) continue
    const before = gap(at)
    const after = gap(last + 1)
    if (/^['’]/u.test(after)) continue
    const next = tokens[last + 1]
    const previous = tokens[at - 1]
    const commaAfter = after.trimStart().startsWith(',')
    // A line can stop mid-sentence, at a comma.
    const endsSentence = SENTENCE_END.test(after) || (next === undefined && !after.includes(','))
    // Another name before this one, said to someone or listed: "Hi Ana, Theo", "Bo, Ana, Theo".
    const listedAfter =
      before.includes(',') &&
      isCapitalized(at - 1) &&
      !LEAD_INS.has(previous.word) &&
      (gap(at - 1).includes(',') || leadsIn(at - 1))
    const listedBefore =
      (commaAfter && isCapitalized(last + 1) && endsListItem(last + 1)) ||
      (LIST_JOINERS.has(next?.word ?? '') && isCapitalized(last + 2))
    const saidToYou =
      COMMA_ONLY.test(before) &&
      COMMA_ONLY.test(after) &&
      next !== undefined &&
      SECOND_PERSON.has(previous?.word ?? '')
    found.push({
      spelled: text.slice(tokens[at].start, tokens[last].end).replace(/\s+/g, ' '),
      isAddress:
        !TITLES.has(previous?.word ?? '') &&
        !listedAfter &&
        !listedBefore &&
        ((leadsIn(at) && (endsSentence || commaAfter)) ||
          (before.includes(',') && endsSentence) ||
          saidToYou),
      isIntro: INTRO_CUES.some((cue) => {
        const cueAt = at - cue.length
        if (!cue.every((word, j) => tokens[cueAt + j]?.word === word)) return false
        return (
          leadsIn(cueAt) ||
          (leadsIn(cueAt, true) && GREETINGS.has(tokens[startOf(cueAt, false)]?.word ?? ''))
        )
      }),
    })
  }
  return found
}

/**
 * The name as the voice says it in the line, introducing itself: "I'm Dana", "my name is Dana".
 * Null when it does not.
 */
function introduced(claim: NameClaim, name: string[], speech: Speech, index: number) {
  const line = speech[index]
  if (speakerOf(line) !== voiceKey(claim.label)) return null
  return mentions(line.text, name).find(({ isIntro }) => isIntro)?.spelled ?? null
}

/**
 * The name as someone else says it to the voice, which answers within a few lines and seconds, or
 * null when that is not what the lines show. No other voice on the other people's track speaks
 * before whoever said the name speaks again: when two answer, it is unclear which was named, and
 * the first to speak is often not the one.
 */
function answered(
  claim: NameClaim,
  name: string[],
  speech: Speech,
  from: number,
  to: number
): string | null {
  const voice = voiceKey(claim.label)
  const address = speech[from]
  const reply = speech[to]
  const addresser = speakerOf(address)
  if (addresser === null || addresser === voice || speakerOf(reply) !== voice) return null
  if (to <= from || to - from > REPLY_MAX_LINES) return null
  if (reply.startMs <= address.startMs || reply.startMs - address.endMs > REPLY_MAX_MS) return null
  const mention = mentions(address.text, name).find(({ isAddress }) => isAddress)
  if (!mention) return null
  for (let index = from + 1; index <= from + REPLY_MAX_LINES && index < speech.length; index++) {
    const line = speech[index]
    if (line.startMs - address.endMs > REPLY_MAX_MS) break
    const speaker = speakerOf(line)
    if (speaker === addresser) {
      if (index > to) break
    } else if (line.track === 'others' && speaker !== voice) return null
  }
  return mention.spelled
}

/**
 * The name as someone invited by it spells it, word for word: "José" for "Jose". A first name said
 * alone is not given an invitee's surname, since someone not invited may share it.
 */
function attendeeSpelling(name: string[], attendees: NamingContext['attendees']): string | null {
  const key = name.join(' ')
  const theirs = attendees.find((invitee) => invitee.name && nameKey(invitee.name) === key)?.name
  return theirs ? singleLine(theirs) : null
}

/**
 * The names the model's claims prove, by label. A claim stands only when the lines it points to
 * show it: someone else saying the name and the voice answering (see {@link answered}), or the
 * voice saying its own name. It takes the name as the transcript, or someone invited by it, spells
 * it. A voice the owner or the meeting app named keeps that name, and no voice takes a name with
 * any part of the owner's, or of another named voice's, in it. A name proven for two voices names
 * neither, and a voice with two names takes none, unless one is part of the other.
 */
export function verifyNames(
  claims: readonly NameClaim[],
  { lines, ownerName, givenNames, attendees, ownAddress }: NamingContext
): SpeakerName[] {
  const speech = speechAsSaid(lines)
  const indexOf = new Map(speech.map(({ seq }, index) => [seq, index]))
  const lineAt = (seq: number | null) => (seq === null ? undefined : indexOf.get(seq))
  const heard = new Set(speech.map(speakerOf))
  const given = new Set(givenNames.map(({ label }) => label))
  const ownersInvite = attendees.flatMap(({ name, email }) =>
    name && email === ownAddress ? [name] : []
  )
  const taken = new Set(
    [ownerName, ...ownersInvite, ...givenNames.map(({ name }) => name)].flatMap((each) => [
      ...namesGoneBy(each),
    ])
  )

  const namesByLabel = new Map<string, Map<string, string>>()
  for (const claim of claims) {
    if (!heard.has(voiceKey(claim.label)) || given.has(claim.label)) continue
    const name = nameWords(claim.name)
    if (name.length === 0 || name.length > NAME_MAX_WORDS) continue
    // Not a name: "So Theo", "Theo and Dana". A later word may be: "Daniel Oh".
    if (LEAD_INS.has(name[0]) || name.some((word) => LIST_JOINERS.has(word))) continue
    const intro = lineAt(claim.introLine)
    const from = lineAt(claim.addressLine)
    const to = lineAt(claim.replyLine)
    // The name as the transcript spells it: the model's own spelling is never shown.
    const said =
      (intro === undefined ? null : introduced(claim, name, speech, intro)) ??
      (from === undefined || to === undefined ? null : answered(claim, name, speech, from, to))
    if (said === null) continue
    const spelled = attendeeSpelling(name, attendees) ?? said
    if (spelled.length > NAME_MAX_CHARS) continue
    // "So Dana" with Dana reserved is still Dana.
    if ([...namesGoneBy(said)].some((each) => taken.has(each))) continue
    const names = namesByLabel.get(claim.label) ?? new Map<string, string>()
    names.set(nameKey(spelled), spelled)
    namesByLabel.set(claim.label, names)
  }

  const labelsByName = new Map<string, number>()
  for (const names of namesByLabel.values())
    for (const key of names.keys()) labelsByName.set(key, (labelsByName.get(key) ?? 0) + 1)
  const proven = [...namesByLabel].flatMap(([label, names]) => {
    // "Theo" and "Theo Marchetti" proven for one voice are one name; "Theo" and "Dana" are two.
    const [longest, spelled] = [...names].reduce((a, b) =>
      b[0].split(' ').length > a[0].split(' ').length ? b : a
    )
    const runs = namesGoneBy(longest)
    return [...names.keys()].every((key) => runs.has(key) && labelsByName.get(key) === 1)
      ? [{ label, name: spelled, key: longest, runs }]
      : []
  })
  // "Theo" for one voice and "Theo Marchetti" for another may be one person: neither is named.
  return proven.flatMap(({ label, name, key, runs }) =>
    proven.some((other) => other.label !== label && (runs.has(other.key) || other.runs.has(key)))
      ? []
      : [{ label, name }]
  )
}

/** Whether a voice on the other people's track has no name the owner or the meeting app gave. */
export function hasUnnamedVoice(
  lines: readonly SummaryLine[],
  givenNames: readonly SpeakerName[]
): boolean {
  const given = new Set(givenNames.map(({ label }) => label))
  return lines.some(
    ({ kind, track, speakerLabel }) =>
      kind === 'speech' && track === 'others' && speakerLabel !== null && !given.has(speakerLabel)
  )
}

/**
 * The lines with each voice called what it is now: the name it was given, or else the one proven,
 * or else nothing. A name only guessed during the call goes.
 */
export function applyNames(
  lines: readonly SummaryLine[],
  givenNames: readonly SpeakerName[],
  proven: readonly SpeakerName[]
): SummaryLine[] {
  const names = new Map([...proven, ...givenNames].map(({ label, name }) => [label, name]))
  return lines.map((line) =>
    line.track === 'others' && line.speakerLabel !== null
      ? { ...line, speakerName: names.get(line.speakerLabel) ?? null }
      : line
  )
}
