import type { IconName } from '@sim/emcn/icon'
import { workspacePath } from '@/lib/navigation/paths'
import { formatCalendarDate, LOCALE } from '@/app/(product)/_lib/shared/time'

type HrefFor = (path: string) => string

/** The Knowledge bases list, opened at a folder or at its root. */
export function knowledgeListHref(workspaceId: string, folderId: string | null, hrefFor: HrefFor) {
  const list = workspacePath(workspaceId, 'knowledge')
  return hrefFor(folderId ? `${list}?${new URLSearchParams({ folderId })}` : list)
}

/** A knowledge base's documents. */
export function knowledgeBaseHref(workspaceId: string, knowledgeBaseId: string, hrefFor: HrefFor) {
  return hrefFor(
    `${workspacePath(workspaceId, 'knowledge')}/${encodeURIComponent(knowledgeBaseId)}`
  )
}

/** A document's chunks, optionally opened at one chunk. */
export function documentHref(
  workspaceId: string,
  knowledgeBaseId: string,
  documentId: string,
  hrefFor: HrefFor,
  chunkId?: string
) {
  const path = `${workspacePath(workspaceId, 'knowledge')}/${encodeURIComponent(knowledgeBaseId)}/${encodeURIComponent(documentId)}`
  return hrefFor(chunkId ? `${path}?${new URLSearchParams({ chunk: chunkId })}` : path)
}

/** Thousands read as `1.2k`. */
export function formatTokens(count: number) {
  return count > 1000 ? `${(count / 1000).toFixed(1)}k` : count.toLocaleString(LOCALE)
}

/** Each tag type's glyph, as a table's column types have theirs. */
const TAG_TYPE_GLYPHS: Record<string, IconName> = {
  text: 'type-text',
  number: 'type-number',
  date: 'calendar',
  boolean: 'type-boolean',
}

export function tagTypeGlyph(fieldType: string): IconName {
  return TAG_TYPE_GLYPHS[fieldType] ?? 'type-text'
}

/** A stored tag value as its type reads: True or False, a calendar date, or the text as it is. */
export function formatTagValue(value: string, fieldType: string) {
  if (fieldType === 'boolean') return value === 'true' ? 'True' : 'False'
  if (fieldType === 'date' && !Number.isNaN(new Date(value).getTime()))
    return formatCalendarDate(value.slice(0, 10), 'full')
  return value
}
