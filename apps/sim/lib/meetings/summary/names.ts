import { z } from 'zod'
import type { SpeakerName } from '@/lib/meetings/speakers'
import { singleLine, type SummaryLine } from '@/lib/meetings/summary/prompt'
import { comparable, namesGoneBy } from '@/lib/meetings/voice-names'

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
const REPLY_MAX_LINES = 3
/** ...and starts within this long of its end. */
const REPLY_MAX_MS = 30_000
/** More words than this is a phrase, not a name. */
const NAME_MAX_WORDS = 3
/** What someone says right before their own name, as {@link comparable} words. */
const INTRO_CUES = [
  ['i', 'm'],
  ['i', 'am'],
  ['my', 'name', 'is'],
  ['call', 'me'],
]

const WORD = /[\p{L}\p{M}\p{N}]+/gu

export interface NamingContext {
  lines: readonly SummaryLine[]
  ownerName: string
  /** Names the owner or the meeting app gave voices, by label, which nothing replaces. */
  givenNames: readonly SpeakerName[]
  /** The people invited, whose spelling of a name is preferred. */
  attendees: readonly { name: string | null }[]
}

type Speech = readonly SummaryLine[]

/** A voice on the other people's track, as {@link speakerOf} tells it from the owner. */
const voiceKey = (label: string) => `others:${label}`

/** Who said a line: the owner, a voice on the other people's track, or null when nobody knows. */
function speakerOf(line: SummaryLine): string | null {
  if (line.track === 'me') return 'me'
  return line.speakerLabel === null ? null : voiceKey(line.speakerLabel)
}

/**
 * Where a line says the name, word for word, as positions among the line's {@link comparable}
 * words. A name in a script with letter case is said capitalized: "dana" in "dana, can you" may be
 * a misheard word, and is not taken.
 */
function mentions(text: string, name: readonly string[]): { words: string[]; at: number[] } {
  const said = text.match(WORD) ?? []
  const words = said.map(comparable)
  const at: number[] = []
  for (let i = 0; i + name.length <= words.length; i++) {
    const first = said[i][0]
    if (first !== first.toLocaleUpperCase()) continue
    if (name.every((word, j) => words[i + j] === word)) at.push(i)
  }
  return { words, at }
}

/** The voice says its own name in the line: "I'm Dana", "my name is Dana", never "I'm Dana's". */
function isIntroduced(claim: NameClaim, name: string[], speech: Speech, index: number): boolean {
  const line = speech[index]
  if (speakerOf(line) !== voiceKey(claim.label)) return false
  const { words, at } = mentions(line.text, name)
  return at.some(
    (i) =>
      words[i + name.length] !== 's' &&
      INTRO_CUES.some((cue) => cue.every((word, j) => words[i - cue.length + j] === word))
  )
}

/**
 * Someone else says the name, and the voice answers within a few lines and seconds. No other voice
 * on the other people's track speaks before whoever said the name speaks again: when two answer,
 * it is unclear which was named, and the first to speak is often not the one.
 */
function isAnswered(
  claim: NameClaim,
  name: string[],
  speech: Speech,
  from: number,
  to: number
): boolean {
  const voice = voiceKey(claim.label)
  const address = speech[from]
  const addresser = speakerOf(address)
  if (addresser === null || addresser === voice || speakerOf(speech[to]) !== voice) return false
  if (to <= from || to - from > REPLY_MAX_LINES) return false
  if (speech[to].startMs - address.endMs > REPLY_MAX_MS) return false
  if (mentions(address.text, name).at.length === 0) return false
  for (let index = from + 1; index <= from + REPLY_MAX_LINES && index < speech.length; index++) {
    const line = speech[index]
    if (line.startMs - address.endMs > REPLY_MAX_MS) break
    const speaker = speakerOf(line)
    if (speaker === addresser) {
      if (index > to) break
    } else if (line.track === 'others' && speaker !== voice) return false
  }
  return true
}

/** The one person invited whose name this is, in full or by its first word, as they spell it. */
function attendeeSpelling(name: string[], attendees: NamingContext['attendees']): string | null {
  const spellings = attendees.flatMap(({ name: theirs }) => {
    if (!theirs?.trim()) return []
    const words = (theirs.match(WORD) ?? []).map(comparable)
    const same =
      words.length === name.length
        ? words.every((word, i) => word === name[i])
        : name.length === 1 && words[0] === name[0]
    return same ? [singleLine(theirs)] : []
  })
  return new Set(spellings.map(comparable)).size === 1 ? spellings[0] : null
}

/**
 * The names the model's claims prove, by label. A claim stands only when the lines it points to
 * show it: someone else saying the name and the voice answering (see {@link isAnswered}), or the
 * voice saying its own name. A voice the owner or the meeting app named keeps that name, and no
 * voice takes the owner's name or another named voice's. A name proven for two voices names
 * neither, and a voice with two names takes none.
 */
export function verifyNames(
  claims: readonly NameClaim[],
  { lines, ownerName, givenNames, attendees }: NamingContext
): SpeakerName[] {
  const speech = lines.filter(({ kind }) => kind === 'speech')
  const indexOf = new Map(speech.map(({ seq }, index) => [seq, index]))
  const lineAt = (seq: number | null) => (seq === null ? undefined : indexOf.get(seq))
  const heard = new Set(speech.map(speakerOf))
  const given = new Set(givenNames.map(({ label }) => label))
  const taken = new Set(
    [ownerName, ...givenNames.map(({ name }) => name)].flatMap((each) => [...namesGoneBy(each)])
  )

  const namesByLabel = new Map<string, Map<string, string>>()
  for (const claim of claims) {
    if (!heard.has(voiceKey(claim.label)) || given.has(claim.label)) continue
    const said = singleLine(claim.name)
    const name = (said.match(WORD) ?? []).map(comparable)
    if (name.length === 0 || name.length > NAME_MAX_WORDS) continue
    const intro = lineAt(claim.introLine)
    const from = lineAt(claim.addressLine)
    const to = lineAt(claim.replyLine)
    const proven =
      (intro !== undefined && isIntroduced(claim, name, speech, intro)) ||
      (from !== undefined && to !== undefined && isAnswered(claim, name, speech, from, to))
    if (!proven) continue
    const spelled = attendeeSpelling(name, attendees) ?? said
    if ([...namesGoneBy(said), ...namesGoneBy(spelled), ...name].some((each) => taken.has(each)))
      continue
    const names = namesByLabel.get(claim.label) ?? new Map<string, string>()
    names.set(comparable(spelled), spelled)
    namesByLabel.set(claim.label, names)
  }

  const labelsByName = new Map<string, number>()
  for (const names of namesByLabel.values())
    for (const key of names.keys()) labelsByName.set(key, (labelsByName.get(key) ?? 0) + 1)
  return [...namesByLabel].flatMap(([label, names]) => {
    const [only, ...more] = names
    return only && more.length === 0 && labelsByName.get(only[0]) === 1
      ? [{ label, name: only[1] }]
      : []
  })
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
