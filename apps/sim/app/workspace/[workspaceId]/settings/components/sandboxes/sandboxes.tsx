'use client'

import { useCallback, useMemo, useState } from 'react'
import { ActivityRow, ChipConfirmModal, EmptyLine, toast } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { CodeIcon } from '@/components/icons'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import type { SandboxDependencyIssue } from '@/lib/api/contracts/sandboxes'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  SandboxEditor,
  SandboxStatus,
} from '@/app/workspace/[workspaceId]/settings/components/sandboxes/components/sandbox-editor'
import { sandboxIdParam } from '@/app/workspace/[workspaceId]/settings/components/sandboxes/search-params'
import {
  canRetrySandboxBuild,
  draftFromSandbox,
  emptyDraft,
  extractIssues,
  SANDBOX_UPGRADE_TITLE,
  sandboxDeleteConfirmText,
  type SandboxDraft,
  toSubmittedLines,
} from '@/app/workspace/[workspaceId]/settings/components/sandboxes/utils'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { SettingsUpgradeNotice } from '@/app/workspace/[workspaceId]/settings/components/settings-upgrade-notice'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  type Sandbox,
  useCreateSandbox,
  useDeleteSandbox,
  useSandboxes,
  useUpdateSandbox,
} from '@/hooks/queries/sandboxes'

/** The draft owner while the create form is open, which has no record id yet. */
const CREATE_DRAFT_OWNER = 'create'

export function Sandboxes() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const subview = useSettingsSubview({ idParam: sandboxIdParam.key, createParam: 'createSandbox' })
  const selectedId = subview.id

  const sandboxesQuery = useSandboxes(workspaceId)
  const { isLoading, isFetching, error, refetch } = sandboxesQuery
  const data = readableData(sandboxesQuery)
  const createSandbox = useCreateSandbox()
  const updateSandbox = useUpdateSandbox()
  const deleteSandbox = useDeleteSandbox()

  const permissions = useUserPermissionsContext()
  const canAdmin = canMutateWorkspaceSettingsSection('sandboxes', permissions)
  const hasAdminRole = canMutateWorkspaceSettingsSection(
    'sandboxes',
    workspaceRoleCapabilities(permissions)
  )
  const { editPausedReason } = permissions

  const [draft, setDraft] = useState<SandboxDraft | null>(null)
  const [dependencyIssues, setDependencyIssues] = useState<SandboxDependencyIssue[]>([])
  const [systemPackageIssues, setSystemPackageIssues] = useState<SandboxDependencyIssue[]>([])
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const isCreating = subview.creating && canAdmin

  // The draft belongs to whatever was open when it was typed. Browser Back
  // changes the sub-view without going through `closeEditor`, so without this the
  // next sandbox opened would render — and save — the previous one's edits.
  const draftOwner = isCreating ? CREATE_DRAFT_OWNER : selectedId
  const [draftOwnerId, setDraftOwnerId] = useState<string | null>(draftOwner)
  if (draftOwnerId !== draftOwner) {
    setDraftOwnerId(draftOwner)
    if (draft) {
      setDraft(null)
      setDependencyIssues([])
      setSystemPackageIssues([])
    }
    // The confirmation belongs to the sandbox that opened it. Browser Back unmounts
    // the modal without closing it, so leaving this set would re-open it against
    // whichever sandbox is selected next — and delete that one instead.
    setShowDeleteConfirm(false)
  }

  const sandboxes = data?.sandboxes ?? []
  const strategy = data?.strategy ?? 'prebuilt'
  const entitled = data?.entitled ?? false

  // Derived, never duplicated into state: a stale id from an old link resolves to
  // nothing and simply falls back to the list.
  const selected = selectedId ? (sandboxes.find((s) => s.id === selectedId) ?? null) : null
  const baseline = isCreating ? null : selected
  const original = useMemo(() => (baseline ? draftFromSandbox(baseline) : emptyDraft()), [baseline])
  const current = draft ?? original
  const isEditing = isCreating || Boolean(selected)
  const isDirty =
    isEditing &&
    (isCreating
      ? current.name.trim().length > 0 ||
        current.language !== original.language ||
        current.dependencies.trim().length > 0 ||
        current.systemPackages.trim().length > 0 ||
        current.cliTools.length > 0
      : current.name !== original.name ||
        current.language !== original.language ||
        current.dependencies !== original.dependencies ||
        current.systemPackages !== original.systemPackages ||
        current.cliTools.join(',') !== original.cliTools.join(','))

  const discardDraft = useCallback(() => {
    setDraft(null)
    setDependencyIssues([])
    setSystemPackageIssues([])
  }, [])

  // Called before every early return — a hook after a gate is skipped on gated renders.
  const guard = useSettingsUnsavedGuard({
    isDirty,
    navigationBlocked:
      createSandbox.isPending || updateSandbox.isPending || deleteSandbox.isPending,
    onDiscard: discardDraft,
  })

  const closeEditor = useCallback(() => {
    discardDraft()
    subview.close()
  }, [discardDraft, subview])

  const handleSave = useCallback(async () => {
    setDependencyIssues([])
    setSystemPackageIssues([])
    const body = {
      name: current.name.trim(),
      language: current.language,
      dependencies: toSubmittedLines(current.dependencies),
      systemPackages: toSubmittedLines(current.systemPackages),
      cliTools: current.cliTools,
    }
    try {
      if (isCreating) {
        // The mutation settles after the list refetch, so the new record resolves on arrival.
        const { sandbox } = await createSandbox.mutateAsync({ workspaceId, ...body })
        discardDraft()
        subview.showCreated(sandbox.id)
      } else if (selected) {
        await updateSandbox.mutateAsync({ workspaceId, sandboxId: selected.id, ...body })
        discardDraft()
      }
    } catch (error) {
      const lineIssues = extractIssues(error)
      if (lineIssues) {
        setDependencyIssues(lineIssues.field === 'dependencies' ? lineIssues.issues : [])
        setSystemPackageIssues(lineIssues.field === 'systemPackages' ? lineIssues.issues : [])
        return
      }
      toastError("Couldn't save sandbox", error)
    }
  }, [
    current,
    isCreating,
    selected,
    workspaceId,
    createSandbox,
    updateSandbox,
    discardDraft,
    subview,
  ])

  const handleDelete = useCallback(
    async (sandbox: Sandbox) => {
      await deleteSandbox.mutateAsync({ workspaceId, sandboxId: sandbox.id })
      if (selectedId === sandbox.id) closeEditor()
    },
    [deleteSandbox, workspaceId, selectedId, closeEditor]
  )

  const handleRetry = useCallback(async () => {
    if (
      !selected ||
      !canRetrySandboxBuild({
        canAdmin,
        isDirty,
        saving: createSandbox.isPending || updateSandbox.isPending,
      })
    ) {
      return
    }
    try {
      await updateSandbox.mutateAsync({
        workspaceId,
        sandboxId: selected.id,
        language: selected.language,
        dependencies: selected.dependencies,
        systemPackages: selected.systemPackages,
        cliTools: selected.cliTools,
      })
      toast.success('Sandbox build queued')
    } catch (error) {
      toastError("Couldn't retry the build", error)
    }
  }, [
    canAdmin,
    createSandbox.isPending,
    isDirty,
    selected,
    updateSandbox,
    updateSandbox.isPending,
    workspaceId,
  ])

  const filtered = useMemo(() => {
    const query = searchTerm.trim().toLowerCase()
    if (!query) return sandboxes
    return sandboxes.filter(
      (sandbox) =>
        sandbox.name.toLowerCase().includes(query) ||
        sandbox.dependencies.some((dependency) => dependency.toLowerCase().includes(query)) ||
        sandbox.systemPackages.some((systemPackage) =>
          systemPackage.toLowerCase().includes(query)
        ) ||
        sandbox.cliTools.some((cliTool) => cliTool.toLowerCase().includes(query))
    )
  }, [sandboxes, searchTerm])

  if (isLoading) {
    return <SettingsPanel />
  }

  const loadError = error && (
    <QueryLoadError query={{ error, isFetching, refetch }} fallback="Couldn't load sandboxes" />
  )

  if (error && data === undefined) {
    return <SettingsPanel>{loadError}</SettingsPanel>
  }

  if (!entitled) {
    return (
      <SettingsPanel>
        {loadError}
        <SettingsSection label='Plan'>
          <SettingsUpgradeNotice title={SANDBOX_UPGRADE_TITLE} canUpgrade={hasAdminRole} />
        </SettingsSection>
      </SettingsPanel>
    )
  }

  if (isEditing) {
    const saving = createSandbox.isPending || updateSandbox.isPending
    const canRetry = canRetrySandboxBuild({ canAdmin, isDirty, saving })
    return (
      <>
        <SettingsPanel
          title={isCreating ? 'New sandbox' : (selected?.name ?? 'Sandbox')}
          back={{ onSelect: () => guard.guardBack(closeEditor) }}
          actions={[
            ...(hasAdminRole
              ? saveDiscardActions({
                  dirty: isDirty,
                  saving,
                  onSave: () => void handleSave(),
                  onDiscard: discardDraft,
                  saveDisabled: current.name.trim().length === 0 || Boolean(editPausedReason),
                  saveTooltip: editPausedReason,
                  creating: isCreating,
                })
              : []),
            ...(selected && hasAdminRole
              ? [
                  deleteAction(() => setShowDeleteConfirm(true), {
                    label: deleteSandbox.isPending ? 'Deleting…' : 'Delete',
                    disabled: deleteSandbox.isPending || Boolean(editPausedReason),
                    disabledReason: editPausedReason,
                  }),
                ]
              : []),
          ]}
        >
          {loadError}
          <SandboxEditor
            draft={current}
            onChange={setDraft}
            dependencyIssues={dependencyIssues}
            systemPackageIssues={systemPackageIssues}
            disabled={!canAdmin || saving}
            status={
              selected ? (
                <SandboxStatus
                  sandbox={selected}
                  strategy={strategy}
                  onRetry={hasAdminRole ? () => void handleRetry() : undefined}
                  retrying={updateSandbox.isPending}
                  retryDisabled={!canRetry}
                />
              ) : undefined
            }
          />
        </SettingsPanel>

        {selected && (
          <ChipConfirmModal
            open={showDeleteConfirm}
            onOpenChange={setShowDeleteConfirm}
            title='Delete sandbox'
            text={sandboxDeleteConfirmText(selected.name)}
            confirm={{
              label: 'Delete',
              onClick: () => handleDelete(selected),
              pendingLabel: 'Deleting…',
            }}
          />
        )}
      </>
    )
  }

  return (
    <SettingsPanel
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search sandboxes…' }}
      actions={
        hasAdminRole
          ? [
              {
                label: 'New sandbox',
                icon: Plus,
                variant: 'primary' as const,
                disabled: Boolean(editPausedReason),
                disabledReason: editPausedReason,
                onSelect: subview.create,
              },
            ]
          : []
      }
    >
      {loadError}
      {filtered.length === 0 && searchTerm.trim() ? (
        <EmptyLine>No matching sandboxes</EmptyLine>
      ) : (
        <SettingsList empty='No sandboxes yet'>
          {filtered.map((sandbox) => (
            <ActivityRow
              key={sandbox.id}
              leading={<CodeIcon />}
              title={sandbox.name}
              detail={`${sandbox.language === 'python' ? 'Python' : 'JavaScript'} · ${sandbox.dependencies.length} ${sandbox.dependencies.length === 1 ? 'dependency' : 'dependencies'} · ${sandbox.systemPackages.length} ${sandbox.systemPackages.length === 1 ? 'system package' : 'system packages'} · ${sandbox.cliTools.length} ${sandbox.cliTools.length === 1 ? 'managed CLI' : 'managed CLIs'}`}
              onOpen={() => subview.open(sandbox.id)}
            />
          ))}
        </SettingsList>
      )}
    </SettingsPanel>
  )
}
