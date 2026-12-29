'use client'

import { useMemo, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { TriangleAlert } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { QueryLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
import type { GetForkResourcesResponse } from '@/lib/api/contracts/workspace-fork'
import {
  FileKindRow,
  ResourceKindRow,
} from '@/ee/workspace-forking/components/fork-resource-picker/fork-resource-picker'
import { useForkResources, useForkWorkspace } from '@/ee/workspace-forking/hooks/workspace-fork'

interface ForkWorkspaceModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sourceWorkspaceId: string
  sourceWorkspaceName: string
  /** Whether the user is under their workspace cap; creating a fork is gated on this. */
  canFork: boolean
  /** Sends the user to upgrade (billing) when they try to fork at the cap. */
  onUpgrade: () => void
}

type ResourceKey = Exclude<keyof GetForkResourcesResponse, 'deployedWorkflowCount'>
type ResourceSelection = Record<ResourceKey, Set<string>>

const RESOURCE_KINDS: ReadonlyArray<{ key: ResourceKey; label: string }> = [
  { key: 'files', label: 'Files' },
  { key: 'tables', label: 'Tables' },
  { key: 'knowledgeBases', label: 'Knowledge bases' },
  { key: 'customTools', label: 'Custom tools' },
  { key: 'skills', label: 'Skills' },
  { key: 'mcpServers', label: 'MCP servers' },
  { key: 'workflowMcpServers', label: 'Workflow MCP servers' },
]

const emptySelection = (): ResourceSelection => ({
  files: new Set(),
  tables: new Set(),
  knowledgeBases: new Set(),
  customTools: new Set(),
  skills: new Set(),
  mcpServers: new Set(),
  workflowMcpServers: new Set(),
})

const fullSelection = (data: GetForkResourcesResponse): ResourceSelection => {
  const selection = emptySelection()
  for (const kind of RESOURCE_KINDS) {
    selection[kind.key] = new Set((data[kind.key] ?? []).map((item) => item.id))
  }
  return selection
}

/**
 * Names and creates a fork of the current workspace, letting the user pick which
 * resources to copy (whole kinds or a specific subset). Unselected resources leave
 * the corresponding workflow subblocks empty. On success the modal closes - the
 * Forks settings page's Activity log tracks the copy job, and the toast offers a
 * one-click jump into the new fork.
 */
export function ForkWorkspaceModal({
  open,
  onOpenChange,
  sourceWorkspaceId,
  sourceWorkspaceName,
  canFork,
  onUpgrade,
}: ForkWorkspaceModalProps) {
  const router = useRouter()
  const forkWorkspace = useForkWorkspace()
  const resources = useForkResources(sourceWorkspaceId, open)
  const resourceData = readableData(resources)
  const [name, setName] = useState('')
  const [selected, setSelected] = useState<ResourceSelection>(emptySelection)
  const [defaulted, setDefaulted] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Each open starts from the source's name and, once resources load, every resource
  // selected; later refetches leave the user's choices alone.
  const [prevOpen, setPrevOpen] = useState(false)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) {
      setName(`${sourceWorkspaceName} (fork)`)
      setSelected(emptySelection())
      setDefaulted(false)
      setError(null)
    }
  }
  if (open && resourceData && !defaulted) {
    setDefaulted(true)
    setSelected(fullSelection(resourceData))
  }

  const isForking = forkWorkspace.isPending

  const availableKinds = useMemo(
    () => RESOURCE_KINDS.filter((kind) => (resourceData?.[kind.key].length ?? 0) > 0),
    [resourceData]
  )

  const hasDeselection = useMemo(
    () =>
      defaulted &&
      availableKinds.some(
        (kind) => selected[kind.key].size < (resourceData?.[kind.key]?.length ?? 0)
      ),
    [defaulted, availableKinds, selected, resourceData]
  )

  // A fork always produces a usable workspace: deployed workflows are copied, and
  // when the source has none, create-fork seeds a blank starter workflow (plus any
  // selected resources). So forking is never blocked - we just set expectations when
  // there are no deployed workflows to carry over.
  const noDeployedWorkflows =
    Boolean(resourceData) && (resourceData?.deployedWorkflowCount ?? 0) === 0

  const handleSubmit = () => {
    // At a workspace cap, creating a fork is the only gated action - send the user to
    // upgrade rather than blocking the whole modal.
    if (!canFork) {
      onUpgrade()
      return
    }
    const trimmed = name.trim()
    // Block until the resources query resolves: building `copy` from an unloaded `resourceData`
    // would send an empty selection and silently clear every reference in the fork. The Fork
    // action is disabled in this state too; this is the defense-in-depth guard.
    if (!trimmed || isForking || !resourceData) return
    setError(null)
    const copy = Object.fromEntries(
      RESOURCE_KINDS.map((kind) => [kind.key, Array.from(selected[kind.key])])
    )
    forkWorkspace.mutate(
      { workspaceId: sourceWorkspaceId, body: { name: trimmed, copy } },
      {
        onSuccess: (result) => {
          // The copy job's progress lands in the page's Activity log; the toast action
          // preserves the old modal's one-click "Open fork".
          toast.success(`Workspace forked into "${result.workspace.name}"`, {
            action: {
              label: 'Open fork',
              onClick: () => router.push(`/workspace/${result.workspace.id}/w`),
            },
          })
          onOpenChange(false)
        },
        onError: (err) =>
          setError(getUserFacingErrorMessage(err, "Couldn't fork workspace. Try again")),
      }
    )
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Fork workspace'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Fork workspace</ChipModalHeader>
      <ChipModalBody>
        <div className='flex flex-col gap-5'>
          <ChipModalField
            type='input'
            title='Name'
            required
            value={name}
            onChange={setName}
            maxLength={100}
            autoComplete='off'
            disabled={isForking}
          />

          {resources.isError ? (
            <QueryLoadError query={resources} fallback="Couldn't load this workspace's resources" />
          ) : null}

          {availableKinds.length > 0 ? (
            <ChipModalField type='custom' title='Copy resources'>
              <div className='flex flex-col gap-2'>
                {availableKinds.map((kind) =>
                  kind.key === 'files' ? (
                    <FileKindRow
                      key={kind.key}
                      label={kind.label}
                      files={resourceData?.files ?? []}
                      selected={selected.files}
                      onToggleAll={(selectAll) =>
                        setSelected((prev) => ({
                          ...prev,
                          files: selectAll
                            ? new Set((resourceData?.files ?? []).map((item) => item.id))
                            : new Set<string>(),
                        }))
                      }
                      onToggleItem={(id, checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev.files)
                          if (checked) next.add(id)
                          else next.delete(id)
                          return { ...prev, files: next }
                        })
                      }
                      onToggleMany={(ids, checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev.files)
                          for (const id of ids) {
                            if (checked) next.add(id)
                            else next.delete(id)
                          }
                          return { ...prev, files: next }
                        })
                      }
                      disabled={isForking}
                    />
                  ) : (
                    <ResourceKindRow
                      key={kind.key}
                      label={kind.label}
                      items={resourceData?.[kind.key] ?? []}
                      selected={selected[kind.key]}
                      onToggleMany={(ids, checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev[kind.key])
                          for (const id of ids) {
                            if (checked) next.add(id)
                            else next.delete(id)
                          }
                          return { ...prev, [kind.key]: next }
                        })
                      }
                      onToggleItem={(id, checked) =>
                        setSelected((prev) => {
                          const next = new Set(prev[kind.key])
                          if (checked) next.add(id)
                          else next.delete(id)
                          return { ...prev, [kind.key]: next }
                        })
                      }
                      disabled={isForking}
                    />
                  )
                )}
                {hasDeselection ? (
                  <div className='flex items-start gap-1.5 text-caption text-[var(--text-muted)]'>
                    <TriangleAlert className='mt-px size-3.5 shrink-0' />
                    <span>References to unselected resources will be cleared in the fork</span>
                  </div>
                ) : null}
              </div>
            </ChipModalField>
          ) : null}

          {noDeployedWorkflows ? (
            <p className='px-2 text-caption text-[var(--text-muted)]'>
              No deployed workflows to copy. Your fork will start with a blank workflow.
            </p>
          ) : null}
        </div>
        <ChipModalError>{error ?? undefined}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        cancelDisabled={isForking}
        primaryAction={{
          label: isForking ? 'Forking…' : 'Fork',
          onClick: handleSubmit,
          // At the cap the button stays clickable (no name needed) so it can route to
          // upgrade. Otherwise it needs a name AND the resources query loaded - forking
          // before `resourceData` arrives would clear every reference.
          disabled: isForking || (canFork && (!name.trim() || !resourceData)),
          disabledReason: canFork && !resourceData ? "Resources haven't loaded" : undefined,
        }}
      />
    </ChipModal>
  )
}
