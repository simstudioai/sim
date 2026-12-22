'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Checkbox,
  ChipButtonGroup,
  ChipButtonGroupItem,
  ChipConfirmModal,
  ChipModalError,
  ChipTag,
} from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { formatDate } from '@sim/utils/formatting'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isApiClientError } from '@/lib/api/client/errors'
import {
  MAX_RETIRED_ITEMS_PER_MOVE,
  MOVABLE_RETIRED_ITEM_KINDS,
  RETIRED_WORKSPACE_REPORT_KINDS,
  type RetiredWorkspaceCounts,
  type RetiredWorkspaceItem,
  type RetiredWorkspaceReportKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatFileSize } from '@/lib/uploads/utils/file'
import { deletionText } from '@/app/o/[organizationId]/settings/workspaces/format'
import {
  MoveItemsModal,
  type SelectedItem,
} from '@/app/o/[organizationId]/settings/workspaces/move-items-modal'
import { TransferWorkspaceModal } from '@/app/o/[organizationId]/settings/workspaces/transfer-workspace-modal'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import {
  useDeleteRetiredWorkspace,
  useRetiredWorkspaceItems,
  useRetiredWorkspaceReport,
} from '@/hooks/queries/organization-workspaces'
import { useLoadMoreSentinel } from '@/hooks/use-load-more-sentinel'

const KIND_LABELS: Record<RetiredWorkspaceReportKind, string> = {
  workflow: 'Workflows',
  schedule: 'Schedules',
  deployment: 'Deployments',
  knowledge_base: 'Knowledge bases',
  table: 'Tables',
  file: 'Files',
}

const DEPLOYMENT_LABELS = {
  api: 'API',
  chat: 'Chat',
  webhook: 'Webhook trigger',
  mcp_server: 'MCP server',
} as const

const STATUS_LABELS = { moved: 'Moved', deleted: 'Deleted' } as const

const SCHEDULE_STATUS_LABELS = { disabled: 'Disabled', completed: 'Completed' } as const

function total(counts: RetiredWorkspaceCounts[RetiredWorkspaceReportKind]): number {
  return counts.pending + counts.moved + counts.deleted
}

function usageText(item: RetiredWorkspaceItem): string {
  if (item.lastUsedAt) return `Last used ${formatDate(new Date(item.lastUsedAt))}`
  return item.usage === 'never_used' ? 'No runs recorded' : 'No usage recorded'
}

/** What a row says about one item beside its name. */
function itemDescription(item: RetiredWorkspaceItem): string {
  const parts: (string | null)[] = (() => {
    switch (item.kind) {
      case 'workflow':
        return [
          item.isDeployed ? 'Deployed' : 'Not deployed',
          countLabel(item.runCount, 'run'),
          usageText(item),
        ]
      case 'schedule':
        return [
          item.cronExpression,
          item.scheduleStatus === 'active' ? null : SCHEDULE_STATUS_LABELS[item.scheduleStatus],
          usageText(item),
        ]
      case 'deployment':
        return [
          DEPLOYMENT_LABELS[item.deploymentType],
          item.identifier,
          item.isActive ? null : 'Off',
          item.isPublic ? 'Public' : null,
          usageText(item),
        ]
      case 'knowledge_base':
        return [countLabel(item.documentCount, 'document'), usageText(item)]
      case 'table':
        return [countLabel(item.rowCount, 'row'), usageText(item)]
      case 'file':
        return [item.sizeBytes === null ? null : formatFileSize(item.sizeBytes), usageText(item)]
    }
  })()
  return [item.movedTo ? `Moved to ${item.movedTo.name}` : null, ...parts]
    .filter(Boolean)
    .join(' · ')
}

interface RetiredWorkspaceReportProps {
  organizationId: string
  workspaceId: string
  kind: RetiredWorkspaceReportKind
  onKindChange: (kind: RetiredWorkspaceReportKind) => void
  onClose: () => void
}

/**
 * What a departed member's retired workspace holds, one kind at a time, with whether each item was
 * used and what became of it, so an administrator can decide what to keep before it is deleted.
 * Items are moved out, and the workspace is transferred or deleted, from here; once deleted, only
 * its record is left.
 */
export function RetiredWorkspaceReport({
  organizationId,
  workspaceId,
  kind,
  onKindChange,
  onClose,
}: RetiredWorkspaceReportProps) {
  const report = useRetiredWorkspaceReport(organizationId, workspaceId)
  const {
    data,
    error,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    isPending,
    fetchNextPage,
    refetch,
  } = useRetiredWorkspaceItems(organizationId, workspaceId, kind)
  const rows = data?.pages.flatMap((page) => page.items) ?? []
  const loadMoreRef = useLoadMoreSentinel({
    onLoadMore: fetchNextPage,
    enabled: hasNextPage && !isFetchingNextPage && !isFetchNextPageError,
  })
  const [action, setAction] = useState<'move' | 'transfer' | 'delete' | null>(null)
  /** Kept across kinds, so items that need each other can move together. */
  const [selected, setSelected] = useState<SelectedItem[]>([])
  const deleteWorkspace = useDeleteRetiredWorkspace()

  const notFound = isApiClientError(report.error) && report.error.status === 404
  /** A cached report outlives a workspace since transferred or restored. */
  const workspace = notFound ? undefined : report.data?.workspace
  /** The workspace while it can still be transferred or deleted; another admin may have done it. */
  const actionable = workspace?.deletedAt ? undefined : workspace
  const counts = report.data?.counts
  const movableKind = MOVABLE_RETIRED_ITEM_KINDS.find((option) => option === kind)
  const toggle = (item: SelectedItem, checked: boolean) =>
    setSelected((current) => [
      ...current.filter((other) => other.kind !== item.kind || other.id !== item.id),
      ...(checked ? [item] : []),
    ])
  /** Deleted with nothing recorded, which zeros would state as having held nothing. */
  const unrecorded =
    Boolean(workspace?.deletedAt) &&
    counts !== undefined &&
    RETIRED_WORKSPACE_REPORT_KINDS.every((option) => total(counts[option]) === 0)

  return (
    <>
      <SettingsPanel
        back={{ text: 'Workspaces', icon: ArrowLeft, onSelect: onClose }}
        title={workspace?.name ?? 'Retired workspace'}
        description={
          workspace
            ? [
                workspace.member?.name,
                workspace.deletedAt || !workspace.deletesAt
                  ? deletionText(workspace)
                  : `${deletionText(workspace)} unless you transfer it or the member rejoins`,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        actions={
          actionable
            ? [
                {
                  id: 'move',
                  text: selected.length > 0 ? `Move ${selected.length}` : 'Move',
                  disabled: selected.length === 0 || selected.length > MAX_RETIRED_ITEMS_PER_MOVE,
                  tooltip:
                    selected.length === 0
                      ? 'Select files, knowledge bases or tables'
                      : selected.length > MAX_RETIRED_ITEMS_PER_MOVE
                        ? `Move up to ${MAX_RETIRED_ITEMS_PER_MOVE} items at a time`
                        : undefined,
                  onSelect: () => setAction('move'),
                },
                { text: 'Transfer', onSelect: () => setAction('transfer') },
                { id: 'delete', text: 'Delete', onSelect: () => setAction('delete') },
              ]
            : []
        }
      >
        {report.error && report.data && !notFound && (
          <SettingsQueryErrorState
            error={report.error}
            fallback='Failed to refresh the workspace'
            isRetrying={report.isFetching}
            onRetry={() => void report.refetch()}
            variant='inline'
          />
        )}
        {notFound ? (
          <SettingsEmptyState variant='inline'>
            This report is no longer available. The workspace may have been transferred, restored or
            moved out of the organization.
          </SettingsEmptyState>
        ) : report.error && !report.data ? (
          <SettingsQueryErrorState
            error={report.error}
            fallback='Failed to load the workspace'
            isRetrying={report.isFetching}
            onRetry={() => void report.refetch()}
          />
        ) : unrecorded ? (
          <SettingsEmptyState variant='fill'>
            There’s no record of what this workspace held.
          </SettingsEmptyState>
        ) : (
          <>
            <ChipButtonGroup
              value={kind}
              onValueChange={(value) => {
                const next = RETIRED_WORKSPACE_REPORT_KINDS.find((option) => option === value)
                if (next) onKindChange(next)
              }}
              aria-label='Kind of item'
            >
              {RETIRED_WORKSPACE_REPORT_KINDS.map((option) => (
                <ChipButtonGroupItem key={option} value={option}>
                  {counts
                    ? `${KIND_LABELS[option]} ${total(counts[option]).toLocaleString()}`
                    : KIND_LABELS[option]}
                </ChipButtonGroupItem>
              ))}
            </ChipButtonGroup>
            {error && !data ? (
              <SettingsQueryErrorState
                error={error}
                fallback='Failed to load items'
                isRetrying={isFetching}
                onRetry={() => void refetch()}
              />
            ) : isPending ? (
              <SettingsEmptyState variant='inline'>
                <span role='status'>Loading items...</span>
              </SettingsEmptyState>
            ) : (
              <>
                {error && !isFetchNextPageError && (
                  <SettingsQueryErrorState
                    error={error}
                    fallback='Failed to refresh items'
                    isRetrying={isFetching}
                    onRetry={() => void refetch()}
                    variant='inline'
                  />
                )}
                <SettingsList
                  title={KIND_LABELS[kind]}
                  empty={`No ${KIND_LABELS[kind].toLowerCase()}`}
                >
                  {rows.map((item) => (
                    <ActivityRow
                      key={item.id}
                      readOnly
                      density='comfortable'
                      leading={
                        actionable && movableKind ? (
                          item.status === 'pending' ? (
                            <Checkbox
                              size='sm'
                              aria-label={`Select ${item.name}`}
                              checked={selected.some(
                                (other) => other.kind === movableKind && other.id === item.id
                              )}
                              onCheckedChange={(checked) =>
                                toggle(
                                  {
                                    kind: movableKind,
                                    id: item.id,
                                    name: item.name,
                                    startsWorkflows: item.kind === 'table' && item.startsWorkflows,
                                  },
                                  checked === true
                                )
                              }
                            />
                          ) : (
                            <span className='size-[14px] shrink-0' />
                          )
                        ) : undefined
                      }
                      title={item.name}
                      detail={itemDescription(item)}
                      textMetadata={
                        item.status === 'pending' ? undefined : (
                          <ChipTag variant='gray'>{STATUS_LABELS[item.status]}</ChipTag>
                        )
                      }
                    />
                  ))}
                </SettingsList>
                {isFetchNextPageError ? (
                  <SettingsQueryErrorState
                    error={error}
                    fallback='Failed to load more items'
                    isRetrying={isFetchingNextPage}
                    onRetry={() => void fetchNextPage()}
                    variant='inline'
                  />
                ) : (
                  <div ref={loadMoreRef} aria-hidden />
                )}
              </>
            )}
          </>
        )}
      </SettingsPanel>

      {action === 'move' && actionable && (
        <MoveItemsModal
          organizationId={organizationId}
          workspaceId={workspaceId}
          items={selected}
          onClose={(gone) => {
            setSelected((current) =>
              current.filter(
                (item) => !gone.some((other) => other.kind === item.kind && other.id === item.id)
              )
            )
            setAction(null)
          }}
          onMoved={() => {
            setSelected([])
            setAction(null)
          }}
        />
      )}
      {action === 'transfer' && actionable && (
        <TransferWorkspaceModal
          organizationId={organizationId}
          workspace={actionable}
          onClose={() => setAction(null)}
          onTransferred={onClose}
        />
      )}
      <ChipConfirmModal
        open={action === 'delete' && Boolean(actionable)}
        onOpenChange={(open) => {
          if (open || deleteWorkspace.isPending) return
          setAction(null)
          deleteWorkspace.reset()
        }}
        title='Delete workspace'
        text={
          actionable
            ? [
                'Delete ',
                { text: actionable.name, bold: true },
                `${actionable.deletesAt ? ` now instead of on ${formatDate(new Date(actionable.deletesAt))}` : ''}? Its workflows, files and history are deleted with it.`,
              ]
            : undefined
        }
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting...',
          pending: deleteWorkspace.isPending,
          disabled: deleteWorkspace.isPending,
          onClick: () =>
            deleteWorkspace.mutate({ organizationId, workspaceId }, { onSuccess: onClose }),
        }}
      >
        <ChipModalError>{deleteWorkspace.error?.message}</ChipModalError>
      </ChipConfirmModal>
    </>
  )
}
