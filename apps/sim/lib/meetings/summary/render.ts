import { formatElapsed } from '@sim/utils/formatting'
import { toWellFormed, truncateAtCodePoint } from '@sim/utils/string'
import { SummaryError } from '@/lib/meetings/summary/errors'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import type { SummaryAnswer } from '@/lib/meetings/summary/schema'

const TITLE_MAX_CHARS = 100
const GIST_MAX_CHARS = 250
const TEXT_MAX_CHARS = 600
const MAX_TOPICS = 20
const MAX_POINTS = 30
const MAX_DETAILS = 10
const MAX_NEXT_STEPS = 50

/**
 * Text as a list item that holds nothing but that text. A list, quote, heading, rule or fence can
 * only begin with one of these characters, or with a number and a mark, so that one is escaped.
 */
function listItem(text: string): string {
  return `- ${text.replace(/^(?=[#>|+*=~_-])|(?<=^\d+)(?=[.)](?:\s|$))/, '\\')}`
}

/**
 * Text as one line that Markdown shows as it is. Brackets become parentheses, tags are broken and
 * web addresses lose what makes them links, so the only links in a summary are Sim's own.
 */
function plain(text: string, maxChars = TEXT_MAX_CHARS): string {
  const safe = toWellFormed(text)
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/[[{]/g, '(')
    .replace(/[\]}]/g, ')')
    .replace(/`/g, "'")
    .replace(/<(?=[a-z/!?])/gi, '< ')
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  return truncateAtCodePoint(safe, maxChars)
}

function renderTopics(topics: SummaryAnswer['topics']): string[] {
  return topics.slice(0, MAX_TOPICS).flatMap(({ heading, points }) => {
    const title = plain(heading, 120)
    const bullets = points.slice(0, MAX_POINTS).flatMap((point) => {
      const text = plain(point.text)
      if (!text) return []
      const details = point.details
        .slice(0, MAX_DETAILS)
        .map((detail) => plain(detail))
        .filter(Boolean)
      return [listItem(text), ...details.map((detail) => `  ${listItem(detail)}`)]
    })
    return title && bullets.length > 0 ? [`### ${title}\n\n${bullets.join('\n')}`] : []
  })
}

/**
 * Who a next step is for, as the model named them. The prompt says a voice the transcript labels
 * ("Speaker 2", "Others") is never a name; an owner that is only such labels is left out.
 */
function ownerName(owner: string): string {
  const name = plain(owner, 100)
  const parts = name.split(/[,&()]|\band\b/i).map((part) => part.trim())
  return parts.every((part) => !part || /^(?:others|speaker ?\d+)$/i.test(part)) ? '' : name
}

function renderNextSteps(
  { nextSteps: steps, nextStepsHeading, fromNotesLabel }: SummaryAnswer,
  input: SummaryInput
): string[] {
  const heading = plain(nextStepsHeading, 60) || 'Next steps'
  const fromNotes = plain(fromNotesLabel, 60) || 'from notes'
  const spoken = new Map(
    input.lines.filter((line) => line.kind === 'speech').map((line) => [line.seq, line.startMs])
  )
  const source = (line: number | null) => {
    if (line === null) return input.notes ? ` (${fromNotes})` : ''
    const startMs = spoken.get(line)
    return startMs === undefined ? '' : ` [${formatElapsed(startMs)}](${input.url}?line=${line})`
  }
  // In the order they were said, then by line; those with no time (only in the notes, or a line not
  // found) come after, in the order the model gave.
  const said = (line: number | null) =>
    (line === null ? undefined : spoken.get(line)) ?? Number.POSITIVE_INFINITY
  const ordered = steps
    .map((step, index) => ({ step, index, atMs: said(step.line) }))
    .sort((a, b) => {
      if (a.atMs !== b.atMs) return a.atMs - b.atMs
      const byLine = Number.isFinite(a.atMs) ? (a.step.line ?? 0) - (b.step.line ?? 0) : 0
      return byLine || a.index - b.index
    })
    .map(({ step }) => step)
  const bullets = ordered.slice(0, MAX_NEXT_STEPS).flatMap(({ owner, task, line }) => {
    const text = plain(task)
    const name = ownerName(owner)
    return text ? [listItem(`${name ? `${name}: ` : ''}${text}`) + source(line)] : []
  })
  return bullets.length > 0 ? [`### ${heading}\n\n${bullets.join('\n')}`] : []
}

/** The model's answer as Sim stores it. An answer that says nothing is refused. */
export function renderSummary(
  answer: SummaryAnswer,
  input: SummaryInput
): { title: string; gist: string; body: string } {
  const gist = plain(answer.gist, GIST_MAX_CHARS)
  const sections = [...renderTopics(answer.topics), ...renderNextSteps(answer, input)]
  if (!gist || sections.length === 0)
    throw new SummaryError('invalid_output', 'The model wrote an empty summary')
  return { title: plain(answer.title, TITLE_MAX_CHARS), gist, body: sections.join('\n\n') }
}
