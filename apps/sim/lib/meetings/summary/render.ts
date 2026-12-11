import { toWellFormed, truncateAtCodePoint } from '@sim/utils/string'
import { formatOffset } from '@/lib/meetings/offset'
import { SummaryError } from '@/lib/meetings/summary/errors'
import type { SummaryInput } from '@/lib/meetings/summary/prompt'
import type { SummaryAnswer } from '@/lib/meetings/summary/schema'

const GIST_MAX_CHARS = 250
const TEXT_MAX_CHARS = 600
const MAX_TOPICS = 20
const MAX_POINTS = 30
const MAX_DETAILS = 10
const MAX_NEXT_STEPS = 50

/** What would make a line of text a heading, list, quote, rule or table of its own. */
const BLOCK_START = /^(?:[#>|+*=~-]+(?:\s+|$)|\d+[.)]\s+)+/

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
    .replace(BLOCK_START, '')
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
      return [`- ${text}`, ...details.map((detail) => `  - ${detail}`)]
    })
    return title && bullets.length > 0 ? [`### ${title}\n\n${bullets.join('\n')}`] : []
  })
}

function renderNextSteps(steps: SummaryAnswer['nextSteps'], input: SummaryInput): string[] {
  const spoken = new Map(
    input.lines.filter((line) => line.kind === 'speech').map((line) => [line.seq, line.startMs])
  )
  const source = (line: number | null) => {
    if (line === null) return input.notes ? ' (from notes)' : ''
    const startMs = spoken.get(line)
    return startMs === undefined ? '' : ` [${formatOffset(startMs)}](${input.url}?line=${line})`
  }
  const bullets = steps.slice(0, MAX_NEXT_STEPS).flatMap(({ owner, task, line }) => {
    const text = plain(task)
    const name = plain(owner, 100)
    return text ? [`- ${name ? `${name}: ` : ''}${text}${source(line)}`] : []
  })
  return bullets.length > 0 ? [`### Next steps\n\n${bullets.join('\n')}`] : []
}

/** The model's answer as Sim stores it. An answer that says nothing is refused. */
export function renderSummary(
  answer: SummaryAnswer,
  input: SummaryInput
): { gist: string; body: string } {
  const gist = plain(answer.gist, GIST_MAX_CHARS)
  const sections = [...renderTopics(answer.topics), ...renderNextSteps(answer.nextSteps, input)]
  if (!gist || sections.length === 0)
    throw new SummaryError('invalid_output', 'The model wrote an empty summary')
  return { gist, body: sections.join('\n\n') }
}
