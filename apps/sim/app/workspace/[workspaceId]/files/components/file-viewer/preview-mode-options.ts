import { Code, Columns2, Eye, Pencil } from '@sim/emcn/icons'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import {
  isCsvStreamOnly,
  isMarkdownFile,
  isPreviewable,
  isTextEditable,
  type PreviewMode,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-capabilities'

interface PreviewModeOption {
  value: PreviewMode
  label: string
  icon: typeof Eye
}

/**
 * The view switch over a file's source: Edit (Source for someone who can't edit), Split where the
 * source is text, and Preview. Shared by Files and Tests so both offer the same words.
 */
export function previewModeOptions({
  canEdit,
  split,
}: {
  canEdit: boolean
  split: boolean
}): PreviewModeOption[] {
  return [
    canEdit
      ? { value: 'editor', label: 'Edit', icon: Pencil }
      : { value: 'editor', label: 'Source', icon: Code },
    ...(split ? [{ value: 'split' as const, label: 'Split', icon: Columns2 }] : []),
    { value: 'preview', label: 'Preview', icon: Eye },
  ]
}

/**
 * A file's view switch, or null where it has one view only: a file with no preview, Markdown in its
 * single-surface editor, a large CSV's streamed read-only preview, and a Sim page, locked to its
 * rendered view.
 */
export function fileViewModeOptions(
  file: { type: string; name: string; size?: number | null },
  { canEdit }: { canEdit: boolean }
): PreviewModeOption[] | null {
  if (
    !isPreviewable(file) ||
    isMarkdownFile(file) ||
    isCsvStreamOnly(file) ||
    file.type === SIM_PAGE_CONTENT_TYPE
  )
    return null
  return previewModeOptions({ canEdit, split: isTextEditable(file) })
}
