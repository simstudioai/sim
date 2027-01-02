'use client'

import { useMemo } from 'react'
import { cn, textLinkClass } from '@sim/emcn'
import { workspaceResourcePath, type WorkspaceResourceType } from '@/lib/resources'
import { ResourceLink } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'
import { ContextMentionIcon } from '@/app/workspace/[workspaceId]/home/components/context-mention-icon'
import type { ChatMessageContext } from '@/app/workspace/[workspaceId]/home/types'
import { useKnowledgeBasesQuery } from '@/hooks/queries/kb/knowledge'
import { useTablesList } from '@/hooks/queries/tables'
import { useWorkflows } from '@/hooks/queries/workflows'
import { useWorkspaceFileLookup } from '@/hooks/queries/workspace-files'

const FALLBACK_LABEL = {
  workflow: 'Workflow',
  table: 'Table',
  knowledgebase: 'Knowledge base',
  file: 'File',
} as const satisfies Partial<Record<WorkspaceResourceType, string>>

/** Sim resource kinds a table cell URL can point to within the current workspace. */
export type SimResourceType = keyof typeof FALLBACK_LABEL

/** Whether a resource a cell URL names is one the cell shows as a tagged chip. */
export function isSimResourceType(type: WorkspaceResourceType): type is SimResourceType {
  return Object.hasOwn(FALLBACK_LABEL, type)
}

interface SimResourceCellProps {
  /** Always the current workspace — the resolver only emits this kind for same-workspace URLs. */
  workspaceId: string
  resourceType: SimResourceType
  resourceId: string
  isEditing: boolean
}

/**
 * Renders a cell whose value is a URL pointing to a sim resource in the current
 * workspace as a tagged-resource chip — the same icon used for @-style resource
 * mentions, plus the resource's name as a link.
 * Only the list matching `resourceType` is fetched; the other queries stay
 * disabled so a sim-resource cell subscribes to a single shared list. A file is
 * looked up by id instead — a column of file cells resolves in one batched request.
 */
export function SimResourceCell({
  workspaceId,
  resourceType,
  resourceId,
  isEditing,
}: SimResourceCellProps) {
  const { data: workflows = [] } = useWorkflows(
    resourceType === 'workflow' ? workspaceId : undefined
  )
  const { data: tables = [] } = useTablesList(resourceType === 'table' ? workspaceId : undefined)
  const { data: knowledgeBases = [] } = useKnowledgeBasesQuery(workspaceId, {
    enabled: resourceType === 'knowledgebase',
  })
  const { data: file } = useWorkspaceFileLookup(workspaceId, 'id', resourceId, {
    enabled: resourceType === 'file',
  })

  const workflow =
    resourceType === 'workflow' ? workflows.find((w) => w.id === resourceId) : undefined

  const name = useMemo(() => {
    switch (resourceType) {
      case 'workflow':
        return workflow?.name
      case 'table':
        return tables.find((t) => t.id === resourceId)?.name
      case 'knowledgebase':
        return knowledgeBases.find((kb) => kb.id === resourceId)?.name
      case 'file':
        return file?.name
    }
  }, [resourceType, resourceId, workflow, tables, knowledgeBases, file])

  const label = name ?? FALLBACK_LABEL[resourceType]

  const context: ChatMessageContext =
    resourceType === 'workflow'
      ? { kind: 'workflow', label, workflowId: resourceId }
      : resourceType === 'table'
        ? { kind: 'table', label, tableId: resourceId }
        : resourceType === 'knowledgebase'
          ? { kind: 'knowledge', label, knowledgeId: resourceId }
          : { kind: 'file', label, fileId: resourceId }

  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', isEditing && 'invisible')}>
      <ContextMentionIcon context={context} className='size-3.5 shrink-0 text-[var(--text-icon)]' />
      <ResourceLink
        prefetch={false}
        href={workspaceResourcePath({ workspaceId, type: resourceType, id: resourceId })}
        className={cn(
          'min-w-0 overflow-clip text-ellipsis',
          textLinkClass,
          isEditing && 'pointer-events-none'
        )}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {label}
      </ResourceLink>
    </span>
  )
}
