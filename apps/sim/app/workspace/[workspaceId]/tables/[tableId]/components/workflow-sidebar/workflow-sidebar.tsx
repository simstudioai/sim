'use client'

import { cn } from '@sim/emcn'
import { Loader } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import type { ColumnDefinition, WorkflowGroup } from '@/lib/table'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'

/**
 * Distinguishes a user-built workflow column (`manual`) from one spawned off a
 * shared enrichment template (`enrichment`). Enrichment groups hide the
 * launch-workflow and add-inputs affordances and surface a back button to the
 * enrichments list.
 */
export type WorkflowSidebarKind = 'manual' | 'enrichment'

/**
 * Discriminates the three flows the workflow sidebar handles:
 * - `create`: brand-new workflow group. From the "+ New column" dropdown's "Workflow" item
 *   (`kind: 'manual'`) or from an enrichment card (`kind: 'enrichment'`, with the template's
 *   workflow pre-seeded).
 * - `edit-group`: opened from the workflow-group meta header. Lets the user edit the whole group
 *   (workflow id, deps, output set, group name).
 * - `edit-output`: opened from a single workflow-output column header. Focuses on this column's
 *   `(blockId, path)` mapping + column rename. Other group-wide controls remain visible but
 *   secondary.
 */
export type WorkflowConfig =
  | {
      mode: 'create'
      kind: WorkflowSidebarKind
      proposedName: string
      /** Pre-selected (and locked) workflow id for enrichment-create. */
      workflowId?: string
      /** Title shown for enrichment-create (the enrichment card's name). */
      enrichmentName?: string
    }
  | { mode: 'edit-group'; groupId: string }
  | { mode: 'edit-output'; columnName: string }

export interface WorkflowSidebarProps {
  config: WorkflowConfig | null
  onClose: () => void
  /** All scalar + workflow-output columns on the table. Drives the deps picker
   *  options and the "missing inputs" prompt. */
  allColumns: ColumnDefinition[]
  workflowGroups: WorkflowGroup[]
  workflows: WorkflowMetadata[] | undefined
  workspaceId: string
  tableId: string
  /** Notify parent of a per-output-column rename so it can rewrite local
   *  `columnOrder` / `columnWidths` keys. */
  onColumnRename?: (oldName: string, newName: string) => void
  /** When set and the active config is an enrichment, renders a back button
   *  that returns to the enrichments list. */
  onBack?: () => void
}

const loadWorkflowSidebarBody = () =>
  import(
    '@/app/workspace/[workspaceId]/tables/[tableId]/components/workflow-sidebar/workflow-sidebar-body'
  )

const WorkflowSidebarBody = dynamic(
  () => loadWorkflowSidebarBody().then((m) => m.WorkflowSidebarBody),
  {
    loading: () => (
      <div className='flex h-full items-center justify-center'>
        <Loader className='size-5 animate-spin text-[var(--text-tertiary)]' />
      </div>
    ),
  }
)

/**
 * Starts loading the sidebar body before it opens: called on hover or focus of the
 * controls that open it, so the panel slides in already rendered.
 */
export function prefetchWorkflowSidebarBody(): void {
  loadWorkflowSidebarBody().catch(() => {})
}

/**
 * Right-edge sidebar for workflow group configuration. Three flows:
 * - create a new group (workflow + outputs + deps),
 * - edit an existing group (same fields, plus rename output-column option),
 * - edit a single output column's mapping (swap which `(blockId, path)` it
 *   reads from, rename the column).
 *
 * All form state lives in `<WorkflowSidebarBody>`, which the outer shell
 * mounts with `key={configKey(config)}` so opening a different group/column
 * remounts and re-seeds state from props (no `useEffect` mirror). The body is
 * loaded on demand: it renders the deployed workflow's canvas preview and maps
 * every tool's outputs, neither of which the table needs until it opens.
 */
export function WorkflowSidebar(props: WorkflowSidebarProps) {
  const open = props.config !== null
  return (
    <aside
      role='dialog'
      aria-label='Configure workflow'
      className={cn(
        'absolute top-0 right-0 bottom-0 z-[var(--z-modal)] flex w-full flex-col overflow-hidden border-[var(--border)] border-l bg-[var(--bg)] transition-transform duration-200 ease-out motion-reduce:transition-none md:w-[400px]',
        open ? 'translate-x-0 shadow-overlay' : 'translate-x-full'
      )}
    >
      {props.config && (
        <WorkflowSidebarBody key={configKey(props.config)} {...props} config={props.config} />
      )}
    </aside>
  )
}

function configKey(config: WorkflowConfig): string {
  switch (config.mode) {
    case 'create':
      return `create:${config.kind}:${config.workflowId ?? ''}:${config.proposedName}`
    case 'edit-group':
      return `edit-group:${config.groupId}`
    case 'edit-output':
      return `edit-output:${config.columnName}`
  }
}
