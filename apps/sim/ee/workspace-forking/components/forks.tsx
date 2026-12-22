'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, toast } from '@sim/emcn'
import { ArrowLeft, Plus, TriangleAlert } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import dynamic from 'next/dynamic'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { type SettingsAction, SettingsActionChip } from '@/components/settings/settings-header'
import type { ForkLineageChildApi, ForkLineageNodeApi } from '@/lib/api/contracts/workspace-fork'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  forkIdParam,
  forkIdUrlKeys,
  forkViewParam,
  forkViewUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { ForkActivityPanel } from '@/ee/workspace-forking/components/fork-activity-panel/fork-activity-panel'
import { ForkSyncDefaultToggle } from '@/ee/workspace-forking/components/fork-sync-default-toggle/fork-sync-default-toggle'
import { ForkSyncedWorkflows } from '@/ee/workspace-forking/components/fork-synced-workflows/fork-synced-workflows'
import { ForkWorkspaceModal } from '@/ee/workspace-forking/components/fork-workspace-modal/fork-workspace-modal'
import { useForkingAvailability } from '@/ee/workspace-forking/hooks/use-forking-available'
import {
  useForkLineage,
  useRollbackFork,
  useUnlinkFork,
} from '@/ee/workspace-forking/hooks/workspace-fork'
import { useWorkspaceCreationPolicy, useWorkspacesQuery } from '@/hooks/queries/workspace'
import { useSettingsNavigation } from '@/hooks/use-settings-navigation'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

/**
 * The parent edge's sync page carries the mapping editors, which reach the block and trigger
 * registries. Loaded when opened, so the fork list does not download them; `loading` gives it
 * its own boundary, since the section page has none.
 */
const ForkSyncDetailView = dynamic(
  () =>
    import('@/ee/workspace-forking/components/fork-sync-detail-view/fork-sync-detail-view').then(
      (m) => m.ForkSyncDetailView
    ),
  { loading: () => null }
)

/** Explains a disabled lineage action whose target workspace the viewer cannot open. */
const NO_ACCESS_TOOLTIP = "You don't have access to this workspace"

/** Lineage partner names by id (the parent + this workspace's forks), for the Activity view. */
function lineagePartnerNames(
  parent: ForkLineageNodeApi | null,
  forks: ForkLineageChildApi[]
): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  if (parent) names.set(parent.id, parent.name)
  for (const fork of forks) names.set(fork.id, fork.name)
  return names
}

/**
 * A lineage workspace as a read-only row: its actions (Disconnect, then Edit mappings / Open
 * workspace) are visible chips, most destructive first, each named for the workspace.
 */
function forkListRow(id: string, name: string, actions: SettingsAction[]) {
  return (
    <ActivityRow
      key={id}
      readOnly
      density='comfortable'
      title={name}
      actions={actions.map((action) => (
        <SettingsActionChip
          key={action.text}
          action={action}
          aria-label={`${action.text}, ${name}`}
        />
      ))}
    />
  )
}

interface ForkActivityDetailViewProps {
  workspaceId: string
  /** Lineage partner names by id, for phrasing rows recorded on the other side of an edge. */
  workspaceNames: ReadonlyMap<string, string>
  onBack: () => void
  /** Header actions (e.g. the destructive Rollback chip while the last sync is undoable). */
  actions?: SettingsAction[]
}

/**
 * Workspace-scoped activity: every fork, sync, and rollback involving this workspace
 * (both sides of each edge), reached from the page header's "See activity" action.
 */
function ForkActivityDetailView({
  workspaceId,
  workspaceNames,
  onBack,
  actions,
}: ForkActivityDetailViewProps) {
  return (
    <SettingsPanel
      back={{ text: 'Workspace Forks', icon: ArrowLeft, onSelect: onBack }}
      title='Activity'
      actions={actions}
    >
      <ForkActivityPanel workspaceId={workspaceId} workspaceNames={workspaceNames} />
    </SettingsPanel>
  )
}

/**
 * Forks settings page. The workspace's single parent (if it's a fork) sits in its own
 * "Parent" list, above the "Forks" list of child forks. The parent row's buttons are
 * Disconnect, Edit mappings (the child owns its edge's re-picks), and Open workspace;
 * fork rows offer Disconnect and Open workspace only. Activity is
 * workspace-scoped and lives behind the header's "See activity" action (including
 * Rollback when the last sync into this workspace is undoable). Sync lives on the
 * parent's sync detail page.
 * Forking and sync rewrite workflow state and deployments en masse, so the page is
 * workspace-admin only and gated on the workspace's fork entitlement - every fork route
 * re-checks both; the server remains the boundary.
 */
export function Forks() {
  const params = useParams()
  const router = useRouter()
  const workspaceId = params.workspaceId as string

  const { canAdmin } = useUserPermissionsContext()
  const { billingEnabled } = useDeploymentShape()
  const { available: forkingAvailable, isLoading: availabilityLoading } =
    useForkingAvailability(workspaceId)
  const canUseForking = forkingAvailable && canAdmin

  const { data: workspaces } = useWorkspacesQuery()
  const { data: creationPolicy } = useWorkspaceCreationPolicy()
  const { navigateToSettings } = useSettingsNavigation()
  const requestLeave = useSettingsDirtyStore((state) => state.requestLeave)
  const lineage = useForkLineage(workspaceId, canUseForking)
  const rollback = useRollbackFork()
  const unlink = useUnlinkFork()

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [isForkModalOpen, setIsForkModalOpen] = useState(false)
  const [confirmRollbackOpen, setConfirmRollbackOpen] = useState(false)
  const [confirmUnlink, setConfirmUnlink] = useState<{ id: string; name: string } | null>(null)

  const [selectedForkId, setSelectedForkId] = useQueryState(forkIdParam.key, {
    ...forkIdParam.parser,
    ...forkIdUrlKeys,
  })
  const [forkView, setForkView] = useQueryState(forkViewParam.key, {
    ...forkViewParam.parser,
    ...forkViewUrlKeys,
  })

  const workspaceName = workspaces?.find((workspace) => workspace.id === workspaceId)?.name
  const canFork = creationPolicy?.canCreate ?? true
  const parent = lineage.data?.parent ?? null
  const forks = lineage.data?.children ?? []
  const undoableRun = lineage.data?.undoableRun ?? null

  // Rollback undoes the last sync INTO this workspace, restoring each affected
  // workflow to its prior deployed version.
  const runRollback = async () => {
    if (!undoableRun) return
    try {
      const result = await rollback.mutateAsync({
        workspaceId,
        body: { otherWorkspaceId: undoableRun.otherWorkspaceId },
      })
      if (result.pendingActivations.length > 0) {
        toast.warning(`Undid sync from "${undoableRun.otherName}"`, {
          description: `${result.pendingActivations.length} restored deployment(s) are still activating.`,
        })
      } else {
        toast.success(`Undid sync from "${undoableRun.otherName}"`)
      }
      setConfirmRollbackOpen(false)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Undo failed'))
    }
  }

  const openForkWorkspace = (forkId: string) => {
    requestLeave(() => router.push(`/workspace/${forkId}/w`))
  }

  const openForkMappings = (forkId: string) => {
    void setSelectedForkId(forkId)
  }

  /** Permanently dissolve the edge with the confirmed workspace; both workspaces remain. */
  const runUnlink = async () => {
    if (!confirmUnlink) return
    try {
      await unlink.mutateAsync({
        workspaceId,
        body: { otherWorkspaceId: confirmUnlink.id },
      })
      toast.success(`Disconnected "${confirmUnlink.name}"`)
      setConfirmUnlink(null)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Disconnect failed'))
    }
  }

  if (availabilityLoading) {
    return <SettingsPanel />
  }

  if (!canUseForking) {
    return (
      <SettingsPanel>
        <SettingsEmptyState>
          {canAdmin
            ? 'Forking is not available for this workspace.'
            : 'Only workspace admins can manage forks.'}
        </SettingsEmptyState>
      </SettingsPanel>
    )
  }

  const searchLower = searchTerm.trim().toLowerCase()
  const parentVisible =
    parent !== null && (!searchLower || parent.name.toLowerCase().includes(searchLower))
  const filteredForks = forks.filter((fork) => fork.name.toLowerCase().includes(searchLower))

  // The sync detail exists only for the PARENT edge: sync (and the mapping re-picks it
  // persists) belongs to the child workspace configuring how it maps its parent's
  // resources, so a parent browsing its forks gets no detail for them (a stale fork-id
  // deep link falls back to the list). Fork rows offer Open workspace / Disconnect only.
  const showParentDetail = Boolean(selectedForkId && parent && parent.id === selectedForkId)

  // Open workspace sits left of the detail view's primary Sync chip, which the sync
  // page owns (it carries the gating). Rollback lives on the Activity view only.
  const parentHeaderActions: SettingsAction[] = parent
    ? [
        {
          text: 'Open workspace',
          onSelect: () => openForkWorkspace(parent.id),
          disabled: !parent.viewerAccessible,
          tooltip: parent.viewerAccessible ? undefined : NO_ACCESS_TOOLTIP,
        },
      ]
    : []

  return (
    <>
      {showParentDetail && parent ? (
        <ForkSyncDetailView
          key={parent.id}
          title={parent.name}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          otherWorkspaceId={parent.id}
          otherWorkspaceName={parent.name}
          onBack={() => void setSelectedForkId(null, { history: 'replace' })}
          actions={parentHeaderActions}
        />
      ) : forkView === 'activity' ? (
        <ForkActivityDetailView
          workspaceId={workspaceId}
          workspaceNames={lineagePartnerNames(parent, forks)}
          onBack={() => void setForkView(null, { history: 'replace' })}
          actions={
            undoableRun
              ? [
                  {
                    text: 'Rollback',
                    variant: 'destructive',
                    onSelect: () => setConfirmRollbackOpen(true),
                    disabled: rollback.isPending,
                    tooltip: `The last sync into this workspace (from ${undoableRun.otherName}) can be undone — it restores each workflow's prior deployed version.`,
                  },
                ]
              : undefined
          }
        />
      ) : (
        <SettingsPanel
          search={{
            value: searchTerm,
            onChange: setSearchTerm,
            placeholder: 'Search forks...',
          }}
          actions={[
            { text: 'See activity', onSelect: () => void setForkView('activity') },
            {
              text: 'Create fork',
              icon: Plus,
              variant: 'primary',
              onSelect: () => setIsForkModalOpen(true),
            },
          ]}
        >
          {lineage.isError ? (
            <div className='flex h-full flex-col items-center justify-center gap-2'>
              <p className='text-sm leading-tight text-[var(--text-muted)]'>
                {getErrorMessage(lineage.error, 'Failed to load forks')}
              </p>
            </div>
          ) : lineage.isLoading ? null : (
            <div className='flex flex-col gap-8'>
              {parentVisible && parent !== null && (
                <SettingsList title='Parent' empty='No parent workspace'>
                  {forkListRow(parent.id, parent.name, [
                    // Disconnect stays enabled regardless of access: severing the edge is a
                    // current-workspace operation (admin on the acting side only), and must
                    // remain reachable exactly when the other side is inaccessible.
                    {
                      text: 'Disconnect',
                      variant: 'destructive',
                      onSelect: () => setConfirmUnlink({ id: parent.id, name: parent.name }),
                    },
                    {
                      text: 'Edit mappings',
                      onSelect: () => openForkMappings(parent.id),
                      disabled: !parent.viewerAccessible,
                      tooltip: parent.viewerAccessible ? undefined : NO_ACCESS_TOOLTIP,
                    },
                    {
                      text: 'Open workspace',
                      onSelect: () => openForkWorkspace(parent.id),
                      disabled: !parent.viewerAccessible,
                      tooltip: parent.viewerAccessible ? undefined : NO_ACCESS_TOOLTIP,
                    },
                  ])}
                </SettingsList>
              )}
              {searchTerm.trim() && filteredForks.length === 0 ? (
                <SettingsEmptyState variant='inline'>
                  No forks found matching "{searchTerm}"
                </SettingsEmptyState>
              ) : (
                <SettingsList title='Forks' empty='No forks yet'>
                  {filteredForks.map((fork) =>
                    forkListRow(fork.id, fork.name, [
                      {
                        text: 'Disconnect',
                        variant: 'destructive',
                        onSelect: () => setConfirmUnlink({ id: fork.id, name: fork.name }),
                      },
                      {
                        text: 'Open workspace',
                        onSelect: () => openForkWorkspace(fork.id),
                        disabled: !fork.viewerAccessible,
                        tooltip: fork.viewerAccessible ? undefined : NO_ACCESS_TOOLTIP,
                      },
                    ])
                  )}
                </SettingsList>
              )}
              <SettingsSection label='Synced workflows'>
                <div className='flex flex-col gap-4'>
                  {/* Only this workspace's own value: a placeholder from the previous workspace
                      would show, and on click write, another lineage's policy. */}
                  {lineage.data && !lineage.isPlaceholderData ? (
                    <ForkSyncDefaultToggle
                      workspaceId={workspaceId}
                      excludeNewWorkflows={lineage.data.forkSyncNewWorkflowsExcluded}
                    />
                  ) : null}
                  <ForkSyncedWorkflows workspaceId={workspaceId} />
                </div>
              </SettingsSection>
            </div>
          )}
        </SettingsPanel>
      )}

      <ForkWorkspaceModal
        open={isForkModalOpen}
        onOpenChange={setIsForkModalOpen}
        sourceWorkspaceId={workspaceId}
        sourceWorkspaceName={workspaceName || 'Workspace'}
        canFork={canFork}
        onUpgrade={() => {
          if (billingEnabled) navigateToSettings({ section: 'billing' })
        }}
      />

      <ChipConfirmModal
        open={confirmUnlink !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmUnlink(null)
        }}
        srTitle='Disconnect fork'
        title='Disconnect fork'
        text={[
          'This permanently removes the fork relationship with ',
          { text: confirmUnlink?.name ?? '', bold: true },
          '. Both workspaces are kept, but they can no longer sync.',
        ]}
        confirm={{
          label: 'Disconnect',
          onClick: () => void runUnlink(),
          pending: unlink.isPending,
          pendingLabel: 'Disconnecting...',
        }}
      >
        <div className='flex items-start gap-1.5 px-2 text-caption text-[var(--text-secondary)]'>
          <TriangleAlert className='mt-[1px] size-[14px] shrink-0' />
          <span>Their mappings and sync history will be deleted. This cannot be undone.</span>
        </div>
      </ChipConfirmModal>

      <ChipConfirmModal
        open={confirmRollbackOpen}
        onOpenChange={setConfirmRollbackOpen}
        srTitle='Undo last sync'
        title='Undo last sync'
        text={[
          'This restores each affected workflow to its ',
          { text: 'prior deployed version', bold: true },
          ' and removes workflows the sync created. Continue?',
        ]}
        confirm={{
          label: 'Rollback',
          onClick: () => void runRollback(),
          pending: rollback.isPending,
          pendingLabel: 'Rolling back...',
        }}
      >
        <div className='flex items-start gap-1.5 px-2 text-caption text-[var(--text-secondary)]'>
          <TriangleAlert className='mt-[1px] size-[14px] shrink-0' />
          <span>Copied resources are not removed.</span>
        </div>
      </ChipConfirmModal>
    </>
  )
}
