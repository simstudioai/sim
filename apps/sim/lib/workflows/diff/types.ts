/**
 * Type definitions for workflow diff functionality
 */

export type DiffStatus = 'new' | 'edited' | undefined

export interface BlockWithDiff {
  is_diff?: DiffStatus
  field_diffs?: Record<string, { changed_fields: string[]; unchanged_fields: string[] }>
}

/** Where a staged diff came from and when, kept so undo can restore it. */
export interface DiffMetadata {
  source: string
  timestamp: number
}

interface EdgeDiff {
  new_edges: string[]
  deleted_edges: string[]
  unchanged_edges: string[]
}

export interface DiffAnalysis {
  new_blocks: string[]
  edited_blocks: string[]
  deleted_blocks: string[]
  field_diffs?: Record<string, { changed_fields: string[]; unchanged_fields: string[] }>
  edge_diff?: EdgeDiff
}

export function hasDiffStatus(block: any): block is BlockWithDiff {
  return block && typeof block === 'object' && ('is_diff' in block || 'field_diffs' in block)
}
