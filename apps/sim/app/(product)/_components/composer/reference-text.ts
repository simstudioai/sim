import { showLinks } from '@/app/(product)/_components/composer/integration-links'
import {
  type ComposerOption,
  prefixFor,
  referenceKey,
  selectedOptions,
} from '@/app/(product)/_components/composer/reference-options'
import type { ComposerDraft } from '@/app/(product)/_lib/data/models/composer'

interface MatchedReference {
  start: number
  end: number
  item: ComposerOption
}

const BOUNDARY = /^[\s.,;:!?(){}[\]"'`/\\<>]$/
/** A `/` starting a token: typed, pasted, or carried in by a draft, all of which can name a skill. */
export const SLASH_TOKEN = /(^|\s)\//

/** `skip` holds ranges already tagged, such as integration links, whose text never names a reference. */
export function matchReferences(
  text: string,
  selected: readonly ComposerOption[],
  options: readonly ComposerOption[],
  skip: readonly { start: number; end: number }[] = []
) {
  const result: MatchedReference[] = []
  for (const match of text.matchAll(/(?:^|(?<=\s))[@/]/g)) {
    const start = match.index
    if (start < (result.at(-1)?.end ?? 0)) continue
    if (skip.some((range) => range.start <= start && start < range.end)) continue
    const prefix = match[0]
    function matches(item: ComposerOption, requireBoundary: boolean) {
      if (prefixFor(item.group) !== prefix) return false
      const end = start + 1 + item.name.length
      return (
        text.slice(start + 1, end).toLowerCase() === item.name.toLowerCase() &&
        (end === text.length ? !requireBoundary : BOUNDARY.test(text[end]))
      )
    }
    const picked = selected.filter((item) => matches(item, false))
    // Only unambiguous, completed names can resolve without an explicit menu selection.
    const candidates = picked.length ? picked : options.filter((item) => matches(item, true))
    const longest = Math.max(0, ...candidates.map((item) => item.name.length))
    const best = candidates.filter((item) => item.name.length === longest)
    if (best.length === 1) result.push({ start, end: start + 1 + longest, item: best[0] })
  }
  return result
}

export function triggerAt(text: string, caret: number, matches: readonly MatchedReference[]) {
  const line = text.slice(0, caret)
  const start = Math.max(line.lastIndexOf('@'), line.lastIndexOf('/'))
  if (
    start < 0 ||
    (start > 0 && !/\s/.test(line[start - 1])) ||
    matches.some((mark) => mark.start === start)
  )
    return null
  const prefix = line[start]
  const query = line.slice(start + 1)
  if (prefix === '@' ? /^\s|[\r\n]/.test(query) : /[\s.,;:!?(){}[\]"'`/\\<>]/.test(query))
    return null
  return { prefix, query, start, end: caret }
}

/**
 * A sent prompt as its message shows it: integration links and inline references as tags, and the
 * attachments that are not already tags in the text.
 */
export function promptTags(prompt: ComposerDraft) {
  const shown = showLinks(prompt.text)
  const selected = selectedOptions(prompt.attachments, [])
  const matches = matchReferences(
    shown.text,
    selected.map(({ item }) => item),
    [],
    shown.marks
  )
  const inline = new Set(matches.map(({ item }) => referenceKey(item)))
  const tagged = new Set(
    selected.filter(({ item }) => inline.has(referenceKey(item))).map((row) => row.attachmentId)
  )
  return {
    text: shown.text,
    marks: [
      ...shown.marks,
      ...matches.map(({ start, end, item }) => ({
        start,
        end,
        icon: item.icon,
        providerId: item.providerId,
      })),
    ].sort((left, right) => left.start - right.start),
    attachments: prompt.attachments.filter((attachment) => !tagged.has(attachment.id)),
  }
}
