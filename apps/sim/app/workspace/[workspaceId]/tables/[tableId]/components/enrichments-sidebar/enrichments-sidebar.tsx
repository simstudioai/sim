'use client'

import { useState } from 'react'
import { cn, DetailsPanel, EmptyLine, focusRingClass, SearchField } from '@sim/emcn'
import { EmptyState } from '@/components/empty-state/empty-state'
import type { ColumnDefinition, WorkflowGroup } from '@/lib/table'
import { useDetailsPanelResize } from '@/app/workspace/[workspaceId]/components/details-panel/use-details-panel-resize'
import { SidebarHeader } from '@/app/workspace/[workspaceId]/tables/[tableId]/components/sidebar-fields'
import { ALL_ENRICHMENTS } from '@/enrichments'
import { getEnrichment } from '@/enrichments/registry'
import type { EnrichmentConfig as EnrichmentDef } from '@/enrichments/types'
import { EnrichmentConfig } from './enrichment-config'

interface EnrichmentsSidebarProps {
  open: boolean
  onClose: () => void
  allColumns: ColumnDefinition[]
  workspaceId: string
  tableId: string
  /** When set, the sidebar opens straight into this enrichment group's config
   *  in edit mode (skips the catalog list). */
  editGroup?: WorkflowGroup
}

/**
 * Right-edge panel for the enrichments flow. Lists the code-defined enrichment
 * registry and, once one is picked, swaps in its config panel in the *same*
 * sliding panel (input mapping + outputs), which creates an enrichment column.
 */
export function EnrichmentsSidebar({ open, ...rest }: EnrichmentsSidebarProps) {
  const { width, resize } = useDetailsPanelResize()
  return (
    <DetailsPanel
      open={open}
      width={width}
      resize={{ ...resize, label: 'Resize enrichments panel' }}
      role='dialog'
      aria-label='Enrichments'
      className='flex flex-col'
    >
      {open && <EnrichmentsSidebarBody {...rest} />}
    </DetailsPanel>
  )
}

function EnrichmentsSidebarBody({
  onClose,
  allColumns,
  workspaceId,
  tableId,
  editGroup,
}: Omit<EnrichmentsSidebarProps, 'open'>) {
  const [selected, setSelected] = useState<EnrichmentDef | null>(null)
  const [query, setQuery] = useState('')

  // Edit mode: open the picked enrichment's config directly, pre-filled from the
  // existing group. No catalog list / back-to-list step.
  const editEnrichment = editGroup ? getEnrichment(editGroup.enrichmentId) : undefined
  if (editGroup && editEnrichment) {
    return (
      <EnrichmentConfig
        enrichment={editEnrichment}
        existingGroup={editGroup}
        allColumns={allColumns}
        workspaceId={workspaceId}
        tableId={tableId}
        onBack={onClose}
        onClose={onClose}
      />
    )
  }
  // Editing a group whose enrichment was removed from the registry — surface it
  // rather than silently dropping into the "new enrichment" catalog.
  if (editGroup && !editEnrichment) {
    return (
      <div className='flex h-full flex-col'>
        <SidebarHeader title='Enrichment' onClose={onClose} />
        <EmptyState
          inset='panel'
          title='Enrichment not found'
          description='Delete this column and add another enrichment'
        />
      </div>
    )
  }

  if (selected) {
    return (
      <EnrichmentConfig
        enrichment={selected}
        allColumns={allColumns}
        workspaceId={workspaceId}
        tableId={tableId}
        onBack={() => setSelected(null)}
        onClose={onClose}
      />
    )
  }

  const normalized = query.trim().toLowerCase()
  const filtered = normalized
    ? ALL_ENRICHMENTS.filter(
        (e) =>
          e.name.toLowerCase().includes(normalized) ||
          e.description.toLowerCase().includes(normalized)
      )
    : ALL_ENRICHMENTS

  return (
    <div className='flex h-full flex-col'>
      <SidebarHeader title='Enrichments' onClose={onClose} />

      <div className='px-2 pt-3'>
        <SearchField value={query} onChange={setQuery} placeholder='Search enrichments…' />
      </div>

      <div className='flex-1 overflow-x-hidden overflow-y-auto px-2 py-3 [overflow-anchor:none]'>
        {filtered.length === 0 ? (
          <EmptyLine className='px-1 pt-2'>No matching enrichments</EmptyLine>
        ) : (
          <ul className='flex flex-col'>
            {filtered.map((enrichment) => {
              const Icon = enrichment.icon
              return (
                <li key={enrichment.id}>
                  <button
                    type='button'
                    onClick={() => setSelected(enrichment)}
                    className={cn(
                      'flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover-hover:bg-[var(--surface-hover)]',
                      focusRingClass
                    )}
                  >
                    <Icon className='mt-0.5 size-3.5 flex-none text-[var(--text-icon)]' />
                    <span className='flex min-w-0 flex-col gap-0.5'>
                      <span className='truncate text-sm text-[var(--text-primary)]'>
                        {enrichment.name}
                      </span>
                      <span className='text-caption break-words whitespace-normal text-[var(--text-muted)]'>
                        {enrichment.description}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
