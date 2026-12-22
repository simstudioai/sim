'use client'

import { lazy, Suspense, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { InlineNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { getErrorMessage } from '@sim/utils/errors'
import { workspaceEntry } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import type { WorkspaceSettingsSectionProps } from '@/app/(product)/_components/workspace/settings/section-registry'
import { ForkActivity } from '@/app/(product)/_components/workspace/settings/sections/forks/fork-activity'
import {
  ForkSyncDefaultRow,
  ForkSyncedWorkflows,
} from '@/app/(product)/_components/workspace/settings/sections/forks/fork-synced-workflows'
import { ForkWorkspaceModal } from '@/app/(product)/_components/workspace/settings/sections/forks/fork-workspace-modal'
import { useWorkspaceNavigation } from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import {
  type ForkLineageChildApi,
  type ForkLineageNodeApi,
  forkIdParam,
  forkViewParam,
  useDeploymentShape,
  useForkLineage,
  useRollbackFork,
  useSettingsSearch,
  useUnlinkFork,
  useWorkspaceCreationPolicy,
  useWorkspacesQuery,
} from '@/app/(product)/_lib/data/forks'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { requestSettingsLeave } from '@/app/(product)/_lib/data/settings-guard'
import { useSettingsSubview } from '@/app/(product)/_lib/data/settings-subview'
import { useWorkspaceSettingsSection } from '@/app/(product)/_lib/data/workspace-settings'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

/** The sync page carries the mapping editors, which reach the block registry: loaded when opened. */
const ForkSyncDetail = lazy(() =>
  import('@/app/(product)/_components/workspace/settings/sections/forks/fork-sync-detail').then(
    (module) => ({ default: module.ForkSyncDetail })
  )
)

/** Explains a disabled action on a workspace the viewer cannot open. */
const NO_ACCESS_REASON = "You don't have access to this workspace"

/** The `fork-view` value that opens the workspace's sync activity. */
const ACTIVITY_VIEW = 'activity'

/** Lineage partner names by id (the parent and this workspace's forks), for Activity. */
function lineagePartnerNames(
  parent: ForkLineageNodeApi | null,
  forks: readonly ForkLineageChildApi[]
): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  if (parent) names.set(parent.id, parent.name)
  for (const fork of forks) names.set(fork.id, fork.name)
  return names
}

/**
 * The workspace's fork lineage: its parent, if it is a fork, above the forks made from it, then
 * which workflows sync. The parent's row opens its sync page (the child owns how it maps its
 * parent's resources), and its menu opens the workspace; a fork's row opens the workspace. Every
 * row's menu disconnects it, and a workspace the viewer cannot open reads No access. Activity,
 * with Rollback while the last sync into this workspace can be undone, is its own view. Forking
 * and sync rewrite workflows and deployments en masse, so the section is for workspace admins
 * where forking is available, and every fork route checks both again.
 */
export default function ForksSection({ workspaceId }: WorkspaceSettingsSectionProps) {
  const { push } = useWorkspaceNavigation()
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { canMutate } = useWorkspaceSettingsSection(workspaceId, 'forks')
  const { billingEnabled } = useDeploymentShape()
  const { data: workspaces } = useWorkspacesQuery()
  const { data: creationPolicy } = useWorkspaceCreationPolicy()
  const lineage = useForkLineage(workspaceId, canMutate)
  const rollback = useRollbackFork()
  const unlink = useUnlinkFork()
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const forkDetail = useSettingsSubview({ idParam: forkIdParam.key })
  const activityView = useSettingsSubview({ idParam: forkViewParam.key })
  const selectedForkId = forkDetail.id
  const [forking, setForking] = useState(false)
  const [confirmingRollback, setConfirmingRollback] = useState(false)
  const [confirmUnlink, setConfirmUnlink] = useState<{ id: string; name: string } | null>(null)

  const workspaceName = workspaces?.find((workspace) => workspace.id === workspaceId)?.name
  const parent = lineage.data?.parent ?? null
  const forks = lineage.data?.children ?? []
  const undoableRun = lineage.data?.undoableRun ?? null

  const openWorkspace = (id: string) =>
    requestSettingsLeave(() => push(hrefFor(workspaceEntry(id))))

  async function runRollback() {
    if (!undoableRun) return
    try {
      const result = await rollback.mutateAsync({
        workspaceId,
        body: { otherWorkspaceId: undoableRun.otherWorkspaceId },
      })
      if (result.pendingActivations.length > 0) {
        toast.warning(`Undid sync from "${undoableRun.otherName}"`, {
          description: `${result.pendingActivations.length} restored deployment(s) are still activating. Undo stays available until they finish, in case a retry is needed.`,
        })
      } else {
        toast.success(`Undid sync from "${undoableRun.otherName}"`)
      }
    } catch (error) {
      toast.error(getErrorMessage(error, 'Undo failed'))
      return false
    }
  }

  /** Permanently dissolves the edge; both workspaces remain as they are. */
  async function runUnlink() {
    if (!confirmUnlink) return
    try {
      await unlink.mutateAsync({ workspaceId, body: { otherWorkspaceId: confirmUnlink.id } })
      toast.success(`Disconnected "${confirmUnlink.name}"`)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Disconnect failed'))
      return false
    }
  }

  // Disconnecting acts on this workspace alone, so it stays available when the other is not.
  const disconnectAction = (node: { id: string; name: string }) => ({
    id: 'disconnect',
    label: 'Disconnect',
    icon: 'I105' as const,
    destructive: true,
    onSelect: () => setConfirmUnlink({ id: node.id, name: node.name }),
  })

  // Only the PARENT edge has a sync page: sync belongs to the child mapping its parent's resources.
  // A deep link waits for the lineage rather than flashing the list; a stale id falls back to it.
  if (selectedForkId !== null && lineage.isPending) return null
  const showParentDetail = Boolean(selectedForkId && parent && parent.id === selectedForkId)

  const query = searchTerm.trim().toLowerCase()
  const parentVisible = parent !== null && (!query || parent.name.toLowerCase().includes(query))
  const filteredForks = forks.filter((fork) => fork.name.toLowerCase().includes(query))

  const createFork = canMutate ? (
    <Button iconLeft='fork' onClick={() => setForking(true)}>
      Create fork
    </Button>
  ) : undefined

  const view =
    showParentDetail && parent ? (
      <Suspense fallback={null}>
        <ForkSyncDetail
          key={parent.id}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          parent={parent}
          onBack={forkDetail.close}
          onOpenWorkspace={() => openWorkspace(parent.id)}
        />
      </Suspense>
    ) : activityView.id === ACTIVITY_VIEW ? (
      <ForkActivity
        workspaceId={workspaceId}
        workspaceNames={lineagePartnerNames(parent, forks)}
        onBack={activityView.close}
        undoable={undoableRun}
        rollingBack={rollback.isPending}
        onRollback={() => setConfirmingRollback(true)}
      />
    ) : (
      <SectionStack>
        <SettingsPageHeader
          actions={
            <>
              <Button iconLeft='I046' onClick={() => activityView.open(ACTIVITY_VIEW)}>
                See activity
              </Button>
              {createFork}
            </>
          }
        />
        <SettingsRead query={lineage} failureMessage='Couldn’t load forks'>
          {() => (
            <>
              {(parent || forks.length > 0) && (
                <ControlBar
                  search={
                    <SearchField
                      variant='quiet'
                      label='Search forks'
                      placeholder='Search forks…'
                      value={searchTerm}
                      onValueChange={setSearchTerm}
                    />
                  }
                />
              )}
              {parentVisible && parent && (
                <SettingsList title='Parent' empty='No parent yet'>
                  <ActivityRow
                    density='comfortable'
                    title={parent.name}
                    textMetadata={parent.viewerAccessible ? undefined : 'No access'}
                    disabled={!parent.viewerAccessible}
                    onOpen={() => forkDetail.open(parent.id)}
                    options={
                      <Menu
                        label='Workspace actions'
                        icon='I108'
                        actions={[
                          {
                            id: 'open',
                            label: 'Open workspace',
                            icon: 'I030' as const,
                            onSelect: () => openWorkspace(parent.id),
                            disabled: !parent.viewerAccessible,
                            disabledReason: parent.viewerAccessible ? undefined : NO_ACCESS_REASON,
                          },
                          disconnectAction(parent),
                        ]}
                      />
                    }
                  />
                </SettingsList>
              )}
              <SettingsList title='Forks' empty={query ? 'No matching forks' : 'No forks yet'}>
                {filteredForks.map((fork) => (
                  <ActivityRow
                    key={fork.id}
                    density='comfortable'
                    title={fork.name}
                    textMetadata={fork.viewerAccessible ? undefined : 'No access'}
                    disabled={!fork.viewerAccessible}
                    onOpen={() => openWorkspace(fork.id)}
                    options={
                      <Menu
                        label='Workspace actions'
                        icon='I108'
                        actions={[disconnectAction(fork)]}
                      />
                    }
                  />
                ))}
              </SettingsList>
              <SettingsSection title='Synced workflows'>
                {/* Only this workspace's own value: a previous workspace's placeholder would write another lineage's policy. */}
                {lineage.data && !lineage.isPlaceholderData && (
                  <ForkSyncDefaultRow
                    workspaceId={workspaceId}
                    excludeNewWorkflows={lineage.data.forkSyncNewWorkflowsExcluded}
                  />
                )}
                <ForkSyncedWorkflows workspaceId={workspaceId} />
              </SettingsSection>
            </>
          )}
        </SettingsRead>
      </SectionStack>
    )

  return (
    <>
      {view}
      {forking && (
        <ForkWorkspaceModal
          sourceWorkspaceId={workspaceId}
          sourceWorkspaceName={workspaceName || 'Workspace'}
          canFork={creationPolicy?.canCreate ?? true}
          onUpgrade={() => {
            if (billingEnabled) push(hrefFor(surfaceHref(scope, '/settings/billing/plans')))
          }}
          onClose={() => setForking(false)}
        />
      )}
      <AlertDialog
        target={confirmUnlink}
        onClose={() => setConfirmUnlink(null)}
        title='Disconnect fork'
        description={({ name }) =>
          `Both workspaces stay as they are, but ${name} leaves this workspace's fork lists and syncing between them stops.`
        }
        confirmLabel='Disconnect'
        pendingLabel='Disconnecting…'
        onConfirm={runUnlink}
      >
        <InlineNotice
          intent='warning'
          message='This action cannot be undone. The saved mappings and sync history for this pair are deleted, and forking again creates a new workspace'
        />
      </AlertDialog>
      <AlertDialog
        target={confirmingRollback}
        onClose={() => setConfirmingRollback(false)}
        title='Undo last sync'
        description='Each affected workflow returns to its prior deployed version, and workflows the sync created are removed.'
        confirmLabel='Undo sync'
        pendingLabel='Undoing…'
        onConfirm={runRollback}
      >
        <InlineNotice
          intent='warning'
          message='Resources copied into this workspace during syncs stay; only workflows are restored'
        />
      </AlertDialog>
    </>
  )
}
