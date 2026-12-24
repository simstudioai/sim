import { Code, Columns2, Eye, Pencil } from '@sim/emcn/icons'
import type { PreviewMode } from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-capabilities'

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
