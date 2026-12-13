/**
 * What a workspace file can be previewed and edited as, from its MIME type, name and size.
 * Kept apart from the viewer components so list surfaces can decide how a file opens without
 * downloading the renderers (charts, PDF, Office documents, editors) that show it.
 */
import { MAX_TEXT_PREVIEW_BYTES } from '@/lib/uploads/client/text-content'
import { getFileExtension } from '@/lib/uploads/utils/file'
import { normalizeMimeType } from '@/lib/uploads/utils/mime'
import { resolveFileCategory } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-category'

type PreviewType = 'markdown' | 'html' | 'csv' | 'svg' | 'mermaid' | 'chart' | null

const PREVIEWABLE_MIME_TYPES: Record<string, PreviewType> = {
  // Sim pages store an EXTENSIONLESS name — without this mapping the record
  // type resolves to no preview at all and the viewer renders a blank pane
  // (including the live compile-as-it-streams view).
  'text/x-sim-page': 'html',
  'text/markdown': 'markdown',
  'text/html': 'html',
  'text/csv': 'csv',
  'image/svg+xml': 'svg',
  'text/x-mermaid': 'mermaid',
  'text/x-sim-chart': 'chart',
}

const PREVIEWABLE_EXTENSIONS: Record<string, PreviewType> = {
  md: 'markdown',
  html: 'html',
  htm: 'html',
  csv: 'csv',
  svg: 'svg',
  mmd: 'mermaid',
  chart: 'chart',
}

/** All extensions that have a rich preview renderer. */
export const RICH_PREVIEWABLE_EXTENSIONS = new Set(Object.keys(PREVIEWABLE_EXTENSIONS))

export function resolvePreviewType(mimeType: string | null, filename: string): PreviewType {
  mimeType = normalizeMimeType(mimeType)
  if (mimeType && PREVIEWABLE_MIME_TYPES[mimeType]) return PREVIEWABLE_MIME_TYPES[mimeType]
  const ext = getFileExtension(filename)
  return PREVIEWABLE_EXTENSIONS[ext] ?? null
}

/**
 * CSVs at or below this size load fully into the editor (editable, with an inline preview).
 * Larger CSVs would OOM the browser on `response.text()`, so they render a read-only,
 * server-streamed preview of the first rows instead (`CsvTablePreview`).
 */
const CSV_INLINE_EDIT_MAX_BYTES = 5 * 1024 * 1024

export function isTextEditable(file: {
  type: string
  name: string
  size?: number | null
}): boolean {
  return (
    resolveFileCategory(file.type, file.name) === 'text-editable' &&
    (file.size ?? 0) <= MAX_TEXT_PREVIEW_BYTES
  )
}

export function isPreviewable(file: { type: string; name: string; size?: number | null }): boolean {
  return resolvePreviewType(file.type, file.name) !== null && isTextEditable(file)
}

/**
 * Markdown files render in the inline rich editor (`RichMarkdownEditor`) rather than
 * the raw Monaco editor. Toolbars use this to hide the raw/split/preview mode controls,
 * which don't apply to the single-surface editor.
 */
export function isMarkdownFile(file: { type: string; name: string }): boolean {
  return resolvePreviewType(file.type, file.name) === 'markdown'
}

/**
 * A CSV larger than {@link CSV_INLINE_EDIT_MAX_BYTES} is shown as a streamed, read-only preview —
 * the editor would OOM loading the whole file. The viewer renders `CsvTablePreview` for it,
 * and toolbars use this to hide the edit/split/save controls (there is no editor to switch to).
 */
export function isCsvStreamOnly(file: {
  type: string | null
  name: string
  size?: number | null
}): boolean {
  return (
    resolvePreviewType(file.type, file.name) === 'csv' &&
    (file.size ?? 0) > CSV_INLINE_EDIT_MAX_BYTES
  )
}

export type PreviewMode = 'editor' | 'split' | 'preview'
