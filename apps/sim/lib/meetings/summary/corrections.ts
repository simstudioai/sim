import { escapeRegExp } from '@sim/utils/string'
import type { TermEvidence } from '@/lib/meetings/summary/evidence'
import type { SummaryAnswer } from '@/lib/meetings/summary/schema'

const CORRECTION_MAX_CHARS = 60
const MIN_LETTERS = 3
const MIN_SIMILARITY = 0.6

/** Words with none of the punctuation that Markdown, a link or a sentence needs. */
const PLAIN_WORDS = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}&'’-]*(?: [\p{L}\p{M}\p{N}&'’-]+)*$/u

/** How speech recognition writes a letter that was said by its name. */
const LETTER_NAMES: Record<string, string> = {
  ay: 'a',
  bee: 'b',
  see: 'c',
  sea: 'c',
  dee: 'd',
  ee: 'e',
  eff: 'f',
  gee: 'g',
  aitch: 'h',
  eye: 'i',
  jay: 'j',
  kay: 'k',
  el: 'l',
  ell: 'l',
  em: 'm',
  en: 'n',
  oh: 'o',
  pee: 'p',
  cue: 'q',
  queue: 'q',
  are: 'r',
  ar: 'r',
  ess: 's',
  tee: 't',
  tea: 't',
  you: 'u',
  vee: 'v',
  ex: 'x',
  why: 'y',
  zee: 'z',
  zed: 'z',
}

/** Soundex's classes: consonants in one class are easily heard as each other. */
const SOUND_CLASSES = ['bfpv', 'cgjkqsxz', 'dt', 'l', 'mn', 'r']
const SILENT = new Set('aeiouhwy')

export interface Correction {
  term: string
  correction: string
}

function letters(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replaceAll('ß', 'ss')
    .replace(/[^\p{L}\p{N}]/gu, '')
}

/** The consonants of some letters, by class, with repeats run together. Digits stand for themselves. */
function sounds(text: string): string {
  let code = ''
  for (const letter of text) {
    if (SILENT.has(letter)) continue
    const group = SOUND_CLASSES.findIndex((group) => group.includes(letter))
    const sound = group < 0 ? letter : SOUND_CLASSES[group][0]
    if (!code.endsWith(sound)) code += sound
  }
  return code
}

/** The share of the longer text left standing by the fewest edits that turn it into the other. */
function similarity(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let i = 1; i <= left.length; i++) {
    const next = [i]
    for (let j = 1; j <= right.length; j++) {
      const changed = left[i - 1] === right[j - 1] ? 0 : 1
      next.push(Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + changed))
    }
    row = next
  }
  return 1 - row[right.length] / Math.max(left.length, right.length)
}

/**
 * Whether two terms could be one thing said once: the same consonants in the same order, and most
 * of the same letters. The consonants keep a word from being added, and the letters keep a short
 * run of consonants from standing for many words. The heard term is read both as it is and with
 * spelled-out letters joined, so that "are vee tie" can be "RVTAI".
 */
function soundsLike(heard: string, correction: string): boolean {
  const spelled = heard
    .toLowerCase()
    .split(/\s+/)
    .map((word) => LETTER_NAMES[word] ?? word)
    .join('')
  const target = letters(correction)
  return [heard, spelled]
    .map(letters)
    .some(
      (reading) =>
        reading.length >= MIN_LETTERS &&
        sounds(reading) === sounds(target) &&
        similarity(reading, target) >= MIN_SIMILARITY
    )
}

/** Text between word boundaries in any script, which `\b` does not know. */
function wholeWords(pattern: string, flags: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${pattern})(?![\\p{L}\\p{M}\\p{N}])`, flags)
}

/**
 * Whether a correction may reach the summary, which may be shared with people who cannot read what
 * was searched. It must be no more than another spelling of the term, and one a result uses.
 */
export function acceptsCorrection(
  { term, correction }: Correction,
  results: TermEvidence['results']
): boolean {
  const written = wholeWords(escapeRegExp(correction), 'u')
  return (
    correction.length <= CORRECTION_MAX_CHARS &&
    PLAIN_WORDS.test(correction) &&
    correction.split(' ').length <= term.trim().split(/\s+/).length &&
    soundsLike(term, correction) &&
    results.some(({ title, snippet }) => written.test(title) || written.test(snippet))
  )
}

/**
 * The answer with each term replaced by its correction, wherever it stands as whole words. Sim
 * writes the links afterwards, so none can be changed.
 */
export function applyCorrections(
  { gist, topics, nextSteps }: SummaryAnswer,
  corrections: Correction[]
): SummaryAnswer {
  if (corrections.length === 0) return { gist, topics, nextSteps }
  const byTerm = new Map(
    corrections.map(({ term, correction }) => [term.toLowerCase(), correction])
  )
  const terms = [...byTerm.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp)
  const pattern = wholeWords(terms.join('|'), 'giu')
  const correct = (text: string) =>
    text.replace(pattern, (found) => byTerm.get(found.toLowerCase()) ?? found)
  return {
    gist: correct(gist),
    topics: topics.map(({ heading, points }) => ({
      heading: correct(heading),
      points: points.map(({ text, details }) => ({
        text: correct(text),
        details: details.map(correct),
      })),
    })),
    nextSteps: nextSteps.map(({ owner, task, line }) => ({
      owner: correct(owner),
      task: correct(task),
      line,
    })),
  }
}
