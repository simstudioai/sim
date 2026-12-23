'use client'

import { useState } from 'react'
import { Button, cn, EmptyLine, OverflowText, RowActionsMenu, Tooltip } from '@sim/emcn'
import { Columns2, FileText, Pencil, RefreshCw, SendToBack } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import { LoadingStatus } from '@/components/ui/loading-status'
import type { WorkflowDeploymentVersionResponse } from '@/lib/workflows/persistence/utils'
import { InlineRenameInput } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { formatVersionLabel } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/general/format-version-label'
import { useUpdateDeploymentVersion } from '@/hooks/queries/deployments'
import { VersionDescriptionModal } from './version-description-modal'

const HEADER_TEXT_CLASS = 'text-[var(--text-muted)] text-caption'
const ROW_TEXT_CLASS = 'text-[var(--text-primary)] text-caption'
const COLUMN_BASE_CLASS = 'shrink-0'

const COLUMN_WIDTHS = {
  VERSION: 'w-[180px]',
  DEPLOYED_BY: 'w-[140px]',
  TIMESTAMP: 'flex-1',
  ACTIONS: 'w-[56px]',
} as const

interface VersionsProps {
  workflowId: string | null
  versions: WorkflowDeploymentVersionResponse[]
  versionsLoading: boolean
  isPromotingVersion: boolean
  selectedVersion: number | null
  onSelectVersion: (version: number | null) => void
  onPromoteToLive: (version: number) => void
  onLoadDeployment: (version: number) => void
  onCompare: (version: number) => void
}

/**
 * Displays a list of workflow deployment versions with actions
 * for viewing, promoting to live, renaming, and loading deployments.
 */
export function Versions({
  workflowId,
  versions,
  versionsLoading,
  isPromotingVersion,
  selectedVersion,
  onSelectVersion,
  onPromoteToLive,
  onLoadDeployment,
  onCompare,
}: VersionsProps) {
  const [editingVersion, setEditingVersion] = useState<number | null>(null)
  const [editValue, setEditValue] = useState('')
  const [descriptionModalVersion, setDescriptionModalVersion] = useState<number | null>(null)

  const renameMutation = useUpdateDeploymentVersion()

  const handleStartRename = (version: number, currentName: string | null | undefined) => {
    setEditingVersion(version)
    setEditValue(currentName || `v${version}`)
  }

  const handleSaveRename = (version: number) => {
    if (renameMutation.isPending) return
    // Clearing the name is a no-op — the version number is always the canonical reference.
    if (!workflowId || !editValue.trim()) {
      setEditingVersion(null)
      return
    }

    const currentVersion = versions.find((v) => v.version === version)
    // Compare against the `v{n}` fallback so re-submitting the displayed token saves no redundant name.
    const currentName = currentVersion?.name || `v${version}`

    if (editValue.trim() === currentName) {
      setEditingVersion(null)
      return
    }

    renameMutation.mutate(
      {
        workflowId,
        version,
        name: editValue.trim(),
      },
      {
        onSuccess: () => {
          setEditingVersion(null)
        },
      }
    )
  }

  const handleCancelRename = () => {
    setEditingVersion(null)
    setEditValue('')
  }

  const handleRowClick = (version: number) => {
    if (editingVersion === version) return
    onSelectVersion(selectedVersion === version ? null : version)
  }

  const handlePromote = (version: number) => {
    if (isPromotingVersion) return
    onPromoteToLive(version)
  }

  const descriptionModalVersionData =
    descriptionModalVersion !== null
      ? versions.find((v) => v.version === descriptionModalVersion)
      : null

  if (versionsLoading && versions.length === 0) {
    return <LoadingStatus>Loading versions…</LoadingStatus>
  }

  if (versions.length === 0) {
    return <EmptyLine>No deployments yet</EmptyLine>
  }

  return (
    <div className='overflow-hidden rounded-sm border border-[var(--border)]'>
      <div className='flex h-7.5 items-center bg-[var(--surface-1)] px-4'>
        <div className={cn(COLUMN_WIDTHS.VERSION, COLUMN_BASE_CLASS)}>
          <span className={HEADER_TEXT_CLASS}>Version</span>
        </div>
        <div className={cn(COLUMN_WIDTHS.DEPLOYED_BY, COLUMN_BASE_CLASS)}>
          <span className={HEADER_TEXT_CLASS}>Deployed by</span>
        </div>
        <div className={cn(COLUMN_WIDTHS.TIMESTAMP, 'min-w-0')}>
          <span className={HEADER_TEXT_CLASS}>Timestamp</span>
        </div>
        <div className={cn(COLUMN_WIDTHS.ACTIONS, COLUMN_BASE_CLASS)} />
      </div>

      <div className='bg-[var(--surface-2)]'>
        {versions.map((v) => {
          const isSelected = selectedVersion === v.version
          const operationStatus =
            !v.isActive && v.latestOperationStatus !== 'active' ? v.latestOperationStatus : null
          const isOperationPending =
            operationStatus === 'preparing' || operationStatus === 'activating'
          /** Exactly one parenthetical per row; selection already highlights the row. */
          const rowLabel = v.isActive
            ? 'live'
            : isOperationPending
              ? 'pending'
              : operationStatus === 'failed'
                ? 'failed'
                : isSelected
                  ? 'selected'
                  : null

          return (
            <div
              key={v.id}
              role='button'
              tabIndex={0}
              className={cn(
                'flex h-[36px] cursor-pointer items-center px-4 transition-colors duration-100',
                isSelected
                  ? 'bg-[color-mix(in_srgb,var(--brand-blue)_10%,transparent)] hover-hover:bg-[color-mix(in_srgb,var(--brand-blue)_15%,transparent)]'
                  : 'hover-hover:bg-[var(--surface-hover)]'
              )}
              onClick={() => handleRowClick(v.version)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  handleRowClick(v.version)
                }
              }}
            >
              <div className={cn(COLUMN_WIDTHS.VERSION, COLUMN_BASE_CLASS, 'min-w-0 pr-2')}>
                <div className='flex items-center gap-4'>
                  <div
                    aria-hidden
                    className={cn(
                      'size-[6px] shrink-0 rounded-xs',
                      v.isActive
                        ? 'bg-[var(--indicator-active)]'
                        : isOperationPending
                          ? 'bg-[var(--warning)]'
                          : operationStatus === 'failed'
                            ? 'bg-[var(--text-error)]'
                            : 'bg-[var(--indicator-inactive)]'
                    )}
                  />
                  {editingVersion === v.version ? (
                    <InlineRenameInput
                      value={editValue}
                      onChange={setEditValue}
                      onSubmit={() => handleSaveRename(v.version)}
                      onCancel={handleCancelRename}
                      disabled={renameMutation.isPending}
                    />
                  ) : (
                    <span className={cn('flex min-w-0 items-center gap-1.5', ROW_TEXT_CLASS)}>
                      <span className='shrink-0 text-[var(--text-muted)] tabular-nums'>
                        v{v.version}
                      </span>
                      {v.name && <OverflowText label={v.name} />}
                      {rowLabel && (
                        <span className='shrink-0 text-[var(--text-muted)]'>({rowLabel})</span>
                      )}
                    </span>
                  )}
                </div>
              </div>

              <div className={cn(COLUMN_WIDTHS.DEPLOYED_BY, COLUMN_BASE_CLASS, 'min-w-0')}>
                <span className={cn('block truncate text-[var(--text-muted)]', ROW_TEXT_CLASS)}>
                  {v.deployedBy || 'Unknown'}
                </span>
              </div>

              <div className={cn(COLUMN_WIDTHS.TIMESTAMP, 'min-w-0')}>
                <span className={cn('block truncate text-[var(--text-muted)]', ROW_TEXT_CLASS)}>
                  {formatRelativeTime(v.createdAt)}
                </span>
              </div>

              {/* Clicks in the menu's portal bubble through React, so they stop here, not at the row. */}
              <div
                className={cn(
                  COLUMN_WIDTHS.ACTIONS,
                  COLUMN_BASE_CLASS,
                  'flex items-center justify-end gap-0.5'
                )}
                role='presentation'
                onClick={(e) => e.stopPropagation()}
              >
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <Button
                      aria-label={v.description ? 'Edit description' : 'Add description'}
                      variant='ghost'
                      size='icon-sm'
                      className={cn(
                        !v.description &&
                          'text-[var(--text-icon)] hover-hover:text-[var(--text-muted)]'
                      )}
                      onClick={() => setDescriptionModalVersion(v.version)}
                    >
                      <FileText className='size-3.5' />
                    </Button>
                  </Tooltip.Trigger>
                  <Tooltip.Content side='top' className='max-w-[240px]'>
                    {v.description ? (
                      <p className='line-clamp-3 text-caption'>{v.description}</p>
                    ) : (
                      <p className='text-caption'>Add description</p>
                    )}
                  </Tooltip.Content>
                </Tooltip.Root>
                <RowActionsMenu
                  label={`Actions for ${formatVersionLabel(v.version, v.name)}`}
                  actions={() => [
                    { label: 'Compare', icon: Columns2, onSelect: () => onCompare(v.version) },
                    {
                      label: 'Rename',
                      icon: Pencil,
                      onSelect: () => handleStartRename(v.version, v.name),
                    },
                    {
                      label: v.description ? 'Edit description' : 'Add description',
                      icon: FileText,
                      onSelect: () => setDescriptionModalVersion(v.version),
                    },
                    !v.isActive && {
                      label: 'Promote to live',
                      icon: RefreshCw,
                      disabled: isPromotingVersion,
                      onSelect: () => handlePromote(v.version),
                    },
                    {
                      label: 'Load deployment',
                      icon: SendToBack,
                      onSelect: () => onLoadDeployment(v.version),
                    },
                  ]}
                />
              </div>
            </div>
          )
        })}
      </div>

      {workflowId && descriptionModalVersionData && (
        <VersionDescriptionModal
          key={descriptionModalVersionData.version}
          open={descriptionModalVersion !== null}
          onOpenChange={(open) => !open && setDescriptionModalVersion(null)}
          workflowId={workflowId}
          version={descriptionModalVersionData.version}
          versionName={formatVersionLabel(
            descriptionModalVersionData.version,
            descriptionModalVersionData.name
          )}
          currentDescription={descriptionModalVersionData.description}
        />
      )}
    </div>
  )
}
