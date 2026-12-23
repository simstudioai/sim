'use client'

import { useState } from 'react'
import { ActivityRow, ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { ArrowUpRight, Clock, Plus, Undo, Unlink } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useParams, useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { readableData } from '@/lib/api/client/errors'
import type { ForkLineageChildApi, ForkLineageNodeApi } from '@/lib/api/contracts/workspace-fork'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  forkIdParam,
  forkViewParam,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import {
  type RowAction,
  SettingsRowActions,
} from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { ForkActivityPanel } from '@/ee/workspace-forking/components/fork-activity-panel/fork-activity-panel'
import { ForkSyncDefaultToggle } from '@/ee/workspace-forking/components/fork-sync-default-toggle/fork-sync-default-toggle'
import { ForkSyncedWorkflows } from '@/ee/workspace-forking/components/fork-synced-workflows/fork-synced-workflows'
import { ForkWorkspaceModal } from '@/ee/workspace-forking/components/fork-workspace-modal/fork-workspace-modal'
import {
  useForkLineage,
  useRollbackFork,
  useUnlinkFork,
} from '@/ee/workspace-forking/hooks/workspace-fork'
import { useForkingAvailability } from '@/hooks/queries/fork-availability'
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
 * A lineage workspace row: it opens the workspace (`onOpen`) when the viewer has access, else it
 * is read-only with its actions as buttons. Disconnect sits in its ⋯, named for the workspace.
 */
function forkListRow(id: string, name: string, actions: RowAction[], onOpen?: () => void) {
  const actionsNode = <SettingsRowActions subject={name} actions={actions} />
  return onOpen ? (
    <ActivityRow key={id} title={name} onOpen={onOpen} actions={actionsNode} />
  ) : (
    <ActivityRow key={id} readOnly title={name} actions={actionsNode} />
  )
}

interface ForkActivityDetailViewProps {
  workspaceId: string
  /** Lineage partner names by id, for phrasing rows recorded on the other side of an edge. */
  workspaceNames: ReadonlyMap<string, string>
  onBack: () => void
  /** Header actions (e.g. Undo last sync while the last sync is undoable). */
  actions?: SettingsAction[]
}

/**
 * Workspace-scoped activity: every fork, sync, and rollback involving this workspace
 * (both sides of each edge), reached from the page header's "View activity" action.
 */
function ForkActivityDetailView({
  workspaceId,
  workspaceNames,
  onBack,
  actions,
}: ForkActivityDetailViewProps) {
  return (
    <SettingsPanel back={{ onSelect: onBack }} title='Activity' actions={actions}>
      <ForkActivityPanel workspaceId={workspaceId} workspaceNames={workspaceNames} />
    </SettingsPanel>
  )
}

/**
 * Forks settings page. The workspace's single parent (if it's a fork) sits in its own
 * "Parent" list, above the "Forks" list of child forks. A parent the viewer can open is a
 * selectable row leading to its sync detail (mappings, Sync, Open workspace, Disconnect); one
 * they can't open is a read-only row with Disconnect only. Fork rows offer Disconnect and Open
 * workspace. Activity is workspace-scoped and lives behind the header's "View activity" action
 * (including Undo last sync when the last sync into this workspace is undoable).
 * Forking and sync rewrite workflow state and deployments en masse, so the page is
 * workspace-admin only and gated on the workspace's fork entitlement - every fork route
 * re-checks both; the server remains the boundary.
 */
export function Forks() {
  const params = useParams()
  const router = useRouter()
  const workspaceId = params.workspaceId as string

  const { hasAdminRole: canAdmin, editPausedReason } = useUserPermissionsContext()
  const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
  const { billingEnabled } = useDeploymentShape()
  const { available: forkingAvailable, isLoading: availabilityLoading } =
    useForkingAvailability(workspaceId)
  const canUseForking = forkingAvailable && canAdmin

  const { data: workspaces } = useWorkspacesQuery()
  const { data: creationPolicy } = useWorkspaceCreationPolicy()
  const { navigateToSettings } = useSettingsNavigation()
  const requestLeave = useSettingsDirtyStore((state) => state.requestLeave)
  const lineage = useForkLineage(workspaceId, canUseForking)
  const lineageData = readableData(lineage)
  const rollback = useRollbackFork()
  const unlink = useUnlinkFork()

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const [isForkModalOpen, setIsForkModalOpen] = useState(false)
  const [confirmRollbackOpen, setConfirmRollbackOpen] = useState(false)
  const [confirmUnlink, setConfirmUnlink] = useState<{ id: string; name: string } | null>(null)

  const forkSubview = useSettingsSubview({ idParam: forkIdParam.key })
  const activitySubview = useSettingsSubview({ idParam: forkViewParam.key })

  const workspaceName = workspaces?.find((workspace) => workspace.id === workspaceId)?.name
  const canFork = creationPolicy?.canCreate ?? true
  const parent = lineageData?.parent ?? null
  const forks = lineageData?.children ?? []
  const undoableRun = lineageData?.undoableRun ?? null

  // Rollback undoes the last sync INTO this workspace, restoring each affected
  // workflow to its prior deployed version.
  const runRollback = async () => {
    if (!undoableRun) return
    const result = await rollback.mutateAsync({
      workspaceId,
      body: { otherWorkspaceId: undoableRun.otherWorkspaceId },
    })
    if (result.pendingActivations.length > 0) {
      toast.warning(`Undid the last sync from "${undoableRun.otherName}"`, {
        description: `${result.pendingActivations.length} restored ${result.pendingActivations.length === 1 ? 'deployment is' : 'deployments are'} still activating`,
      })
    } else {
      toast.success(`Undid the last sync from "${undoableRun.otherName}"`)
    }
  }

  const openForkWorkspace = (forkId: string) => {
    requestLeave(() => router.push(`/workspace/${forkId}/w`))
  }

  /** Permanently dissolve the edge with the confirmed workspace; both workspaces remain. */
  const runUnlink = async () => {
    if (!confirmUnlink) return
    await unlink.mutateAsync({
      workspaceId,
      body: { otherWorkspaceId: confirmUnlink.id },
    })
    toast.success(`Disconnected "${confirmUnlink.name}"`)
    // Disconnecting from the parent's detail leaves a dead id in the URL.
    if (forkSubview.id === confirmUnlink.id) forkSubview.close()
  }

  if (availabilityLoading) {
    return <SettingsPanel />
  }

  if (!canUseForking) {
    return (
      <SettingsPanel>
        <EmptyLine>
          {canAdmin
            ? "Forking isn't available for this workspace"
            : 'Only workspace admins can manage forks'}
        </EmptyLine>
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
  const showParentDetail = Boolean(
    forkSubview.id && parent?.viewerAccessible && parent.id === forkSubview.id
  )

  // Open workspace sits left of the detail view's primary Sync chip, which the sync
  // page owns (it carries the gating); Disconnect ranks last. Undo last sync lives on the
  // Activity view only.
  const parentHeaderActions: SettingsAction[] = parent
    ? [
        {
          label: 'Open workspace',
          icon: ArrowUpRight,
          onSelect: () => openForkWorkspace(parent.id),
          disabled: !parent.viewerAccessible,
          disabledReason: parent.viewerAccessible ? undefined : NO_ACCESS_TOOLTIP,
        },
        {
          id: 'delete',
          label: 'Disconnect',
          icon: Unlink,
          onSelect: () => setConfirmUnlink({ id: parent.id, name: parent.name }),
          ...paused,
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
          onBack={forkSubview.close}
          actions={parentHeaderActions}
        />
      ) : activitySubview.id === 'activity' ? (
        <ForkActivityDetailView
          workspaceId={workspaceId}
          workspaceNames={lineagePartnerNames(parent, forks)}
          onBack={activitySubview.close}
          actions={
            undoableRun
              ? [
                  {
                    label: 'Undo last sync',
                    icon: Undo,
                    variant: 'destructive',
                    onSelect: () => setConfirmRollbackOpen(true),
                    disabled: rollback.isPending || paused.disabled,
                    disabledReason: editPausedReason,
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
            placeholder: 'Search forks…',
          }}
          actions={[
            {
              label: 'View activity',
              icon: Clock,
              onSelect: () => activitySubview.open('activity'),
            },
            ...(lineageData
              ? [
                  {
                    label: 'New fork',
                    icon: Plus,
                    variant: 'primary' as const,
                    onSelect: () => setIsForkModalOpen(true),
                    ...paused,
                  },
                ]
              : []),
          ]}
        >
          {lineage.isError && <QueryLoadError query={lineage} fallback="Couldn't load forks" />}
          {!lineageData ? null : (
            <>
              {parentVisible && parent !== null && (
                <SettingsList title='Parent'>
                  {parent.viewerAccessible ? (
                    <ActivityRow title={parent.name} onOpen={() => forkSubview.open(parent.id)} />
                  ) : (
                    // Disconnect stays reachable without access: severing the edge is a
                    // current-workspace operation (admin on the acting side only).
                    forkListRow(parent.id, parent.name, [
                      {
                        label: 'Disconnect',
                        icon: Unlink,
                        destructive: true,
                        onSelect: () => setConfirmUnlink({ id: parent.id, name: parent.name }),
                        ...paused,
                      },
                      {
                        label: 'Open workspace',
                        icon: ArrowUpRight,
                        primary: true,
                        onSelect: () => undefined,
                        disabled: true,
                        disabledReason: NO_ACCESS_TOOLTIP,
                      },
                    ])
                  )}
                </SettingsList>
              )}
              {searchTerm.trim() && filteredForks.length === 0 ? (
                <EmptyLine>No matching forks</EmptyLine>
              ) : (
                <SettingsList title='Forks' empty='No forks yet'>
                  {filteredForks.map((fork) => {
                    const disconnect: RowAction = {
                      label: 'Disconnect',
                      icon: Unlink,
                      destructive: true,
                      onSelect: () => setConfirmUnlink({ id: fork.id, name: fork.name }),
                      ...paused,
                    }
                    return fork.viewerAccessible
                      ? forkListRow(fork.id, fork.name, [disconnect], () =>
                          openForkWorkspace(fork.id)
                        )
                      : forkListRow(fork.id, fork.name, [
                          disconnect,
                          {
                            label: 'Open workspace',
                            icon: ArrowUpRight,
                            primary: true,
                            onSelect: () => undefined,
                            disabled: true,
                            disabledReason: NO_ACCESS_TOOLTIP,
                          },
                        ])
                  })}
                </SettingsList>
              )}
              {/* Only this workspace's own value: a placeholder from the previous workspace
                  would show, and on click write, another lineage's policy. */}
              {lineageData && !lineage.isPlaceholderData && (
                <SettingsSection label='Synced workflows'>
                  <ForkSyncDefaultToggle
                    workspaceId={workspaceId}
                    excludeNewWorkflows={lineageData.forkSyncNewWorkflowsExcluded}
                  />
                  <ForkSyncedWorkflows workspaceId={workspaceId} />
                </SettingsSection>
              )}
            </>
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
        title='Disconnect fork'
        text={[
          'This permanently removes the fork relationship with ',
          { text: confirmUnlink?.name ?? '', bold: true },
          '. Both workspaces are kept, but they can no longer sync and their mappings and sync history are deleted',
        ]}
        confirm={{
          label: 'Disconnect',
          onClick: runUnlink,
          pendingLabel: 'Disconnecting…',
        }}
      />

      <ChipConfirmModal
        open={confirmRollbackOpen}
        onOpenChange={setConfirmRollbackOpen}
        title='Undo last sync'
        text={[
          'This restores each affected workflow to its ',
          { text: 'prior deployed version', bold: true },
          ' and removes workflows the sync created. Copied resources stay',
        ]}
        confirm={{
          label: 'Undo sync',
          onClick: runRollback,
          pendingLabel: 'Undoing…',
        }}
      />
    </>
  )
}
