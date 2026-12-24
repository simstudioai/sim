'use client'

import { useMemo, useState } from 'react'
import {
  Badge,
  Button,
  ChipCombobox,
  ChipConfirmModal,
  ChipInput,
  ChipModalField,
  ChipTextarea,
  cn,
  type ComboboxOptionGroup,
  EmptyLine,
  Expandable,
  ExpandableContent,
  focusRingClass,
  OverflowText,
  Switch,
  toast,
  UploadPreviewButton,
} from '@sim/emcn'
import { ChevronDown, X } from '@sim/emcn/icons'
import { compareStrings } from '@sim/utils/string'
import { saveDiscardActions } from '@/components/settings/save-discard-actions'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { toastError } from '@/lib/api/client/error-toast'
import {
  type FlattenOutputsBlockInput,
  type FlattenOutputsEdgeInput,
  flattenWorkflowOutputs,
} from '@/lib/workflows/blocks/flatten-outputs'
import type { CustomBlockInputPlaceholder } from '@/lib/workflows/custom-blocks/settings-input'
import { extractInputFieldsFromBlocks } from '@/lib/workflows/input-format'
import { DropZone } from '@/app/workspace/[workspaceId]/components/drop-zone'
import { deleteAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  SettingsField,
  SettingsRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useProfilePictureUpload } from '@/app/workspace/[workspaceId]/settings/hooks/use-profile-picture-upload'
import {
  type CustomBlockInput,
  type CustomBlockOutput,
  isReservedOutputName,
} from '@/blocks/custom/build-config'
import {
  useCustomBlocks,
  useCustomBlockUsageCounts,
  useDeleteCustomBlock,
  usePublishCustomBlock,
  useUpdateCustomBlock,
} from '@/hooks/queries/custom-blocks'
import { useDeployedWorkflowState } from '@/hooks/queries/deployments'
import { useWorkflows } from '@/hooks/queries/workflows'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

const OUTPUT_SEP = '::'
const ICON_ACCEPT = 'image/png,image/jpeg,image/jpg,image/svg+xml,image/webp'

const encodeOutput = (blockId: string, path: string) => `${blockId}${OUTPUT_SEP}${path}`
const decodeOutput = (value: string) => {
  const i = value.indexOf(OUTPUT_SEP)
  return i === -1
    ? { blockId: '', path: value }
    : { blockId: value.slice(0, i), path: value.slice(i + OUTPUT_SEP.length) }
}

/** Derive a unique, friendly output name from a dot-path, avoiding collisions and reserved names. */
function deriveOutputName(path: string, taken: Set<string>): string {
  const base = (path.split('.').pop() || path).replace(/[^a-zA-Z0-9_]/g, '_')
  let name = base
  let n = 2
  while (taken.has(name) || isReservedOutputName(name)) name = `${base}_${n++}`
  taken.add(name)
  return name
}

interface CustomBlockDetailProps {
  blockId: string | null
  workspaceId: string
  onBack: () => void
  /** Opens the block just created in place of the create view. */
  onCreated: (blockId: string) => void
}

interface CustomBlockFormValues {
  name: string
  description: string
  inputs: CustomBlockInput[]
  outputs: CustomBlockOutput[]
  traceChildRuns: boolean
  iconUrl: string | null
}

interface CustomBlockDraft {
  baseline: CustomBlockFormValues
  values: CustomBlockFormValues
}

export function CustomBlockDetail({
  blockId,
  workspaceId,
  onBack,
  onCreated,
}: CustomBlockDetailProps) {
  const isCreate = blockId === null

  const { data: blocks = [] } = useCustomBlocks(workspaceId)
  const existing = blockId ? (blocks.find((b) => b.id === blockId) ?? null) : null

  const publish = usePublishCustomBlock()
  const update = useUpdateCustomBlock()
  const remove = useDeleteCustomBlock()

  // Needed in both modes: the source picker (create) and the manage gate (edit).
  const { data: workspaces = [] } = useWorkspacesQuery()

  // A block is manageable only by an admin of its SOURCE workspace — the same authz
  // the publish/update/delete routes enforce. Everyone else gets a read-only view
  // (no Save/Discard, no Delete, disabled fields). Create is always manageable: the
  // list gates the entry on workspace-admin and the picker only offers admin workspaces.
  const canManageBlock =
    isCreate || workspaces.some((w) => w.id === existing?.workspaceId && w.permissions === 'admin')
  // Custom blocks are org-scoped and the settings list only shows the current org's
  // blocks, so a block published to another org's workspace would silently never
  // appear here. Restrict the picker to workspaces in the current workspace's org.
  const currentOrgId = workspaces.find((w) => w.id === workspaceId)?.organizationId ?? null
  // Only workspaces the user can publish from (admin) — the publish route requires
  // admin on the source workspace, so a member/read workspace can never be a source.
  const orgWorkspaces = currentOrgId
    ? workspaces.filter((w) => w.organizationId === currentOrgId && w.permissions === 'admin')
    : []
  const eligibleDefaultWorkspaceId = orgWorkspaces.some((w) => w.id === workspaceId)
    ? workspaceId
    : (orgWorkspaces[0]?.id ?? workspaceId)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState(workspaceId)
  // Once the eligible list loads, snap an ineligible selection (e.g. the current
  // workspace when the user isn't its admin) to the first workspace they can publish from.
  if (
    isCreate &&
    orgWorkspaces.length > 0 &&
    !orgWorkspaces.some((w) => w.id === selectedWorkspaceId)
  ) {
    setSelectedWorkspaceId(eligibleDefaultWorkspaceId)
  }
  const [selectedWorkflowId, setSelectedWorkflowId] = useState('')
  const { data: workflows = [] } = useWorkflows(isCreate ? selectedWorkspaceId : undefined)

  const workflowId = isCreate ? selectedWorkflowId : (existing?.workflowId ?? '')

  const savedValues: CustomBlockFormValues = {
    name: existing?.name ?? '',
    description: existing?.description ?? '',
    inputs: toCustomBlockInputs(existing?.inputFields),
    outputs: existing?.exposedOutputs ?? [],
    traceChildRuns: existing?.traceChildRuns ?? false,
    iconUrl: existing?.iconUrl ?? null,
  }
  const [draft, setDraft] = useState<CustomBlockDraft | null>(null)
  const values = draft?.values ?? savedValues
  const { name, description, inputs, outputs, traceChildRuns } = values
  const [showDelete, setShowDelete] = useState(false)

  // Type-to-confirm buffer for the delete modal — reset whenever the modal opens.
  const [confirmationText, setConfirmationText] = useState('')
  const [prevShowDelete, setPrevShowDelete] = useState(false)
  if (showDelete !== prevShowDelete) {
    setPrevShowDelete(showDelete)
    if (showDelete) setConfirmationText('')
  }

  // Fetched with the view so the count is warm before the delete modal opens.
  // Server-gated on the same manage authz as delete.
  const usageCountsQuery = useCustomBlockUsageCounts(existing?.id, { enabled: canManageBlock })
  const usageCount = usageCountsQuery.data?.usageCount ?? 0

  const iconUpload = useProfilePictureUpload({
    currentImage: values.iconUrl,
    onUpload: (iconUrl) => updateForm((current) => ({ ...current, iconUrl })),
    onError: (message) => toast.error("Couldn't upload icon", { description: message }),
    context: 'workspace-logos',
    workspaceId,
  })
  const iconUrl = iconUpload.previewUrl

  // The block always runs the source's LATEST DEPLOYMENT, so curate against the
  // deployed state (draft-only blocks/inputs would resolve to nothing at runtime).
  const deployed = useDeployedWorkflowState(workflowId || null)
  const deployedLoaded = Boolean(deployed.data) && !deployed.isLoading
  const notDeployed = Boolean(workflowId) && !deployed.isLoading && deployed.data === null

  const availableFields = useMemo(() => {
    const state = deployed.data as { blocks?: Record<string, unknown> } | null | undefined
    if (!state?.blocks) return []
    return extractInputFieldsFromBlocks(state.blocks)
  }, [deployed.data])

  const fieldById = useMemo(() => {
    const m = new Map<string, (typeof availableFields)[number]>()
    for (const f of availableFields) m.set(f.id ?? f.name, f)
    return m
  }, [availableFields])

  const overrideById = useMemo(() => {
    const m = new Map<string, CustomBlockInput>()
    for (const i of inputs) m.set(i.id, i)
    return m
  }, [inputs])

  // Every deployed Start input is exposed (no selection). Name/type/description are
  // inherited from the field itself (the Start block already defines them); only
  // the placeholder and required flag are authored here.
  const visibleInputs: CustomBlockInput[] = deployedLoaded
    ? availableFields.map((f) => {
        const id = f.id ?? f.name
        return {
          id,
          name: f.name,
          type: f.type,
          description: f.description,
          placeholder: overrideById.get(id)?.placeholder,
          required: overrideById.get(id)?.required,
        }
      })
    : inputs

  const [expandedInputs, setExpandedInputs] = useState<ReadonlySet<string>>(() => new Set())
  const toggleInput = (id: string) =>
    setExpandedInputs((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const { outputGroups, labelByKey } = useMemo(() => {
    const state = deployed.data as
      | { blocks?: Record<string, FlattenOutputsBlockInput>; edges?: FlattenOutputsEdgeInput[] }
      | null
      | undefined
    const labels = new Map<string, string>()
    if (!state?.blocks) return { outputGroups: [] as ComboboxOptionGroup[], labelByKey: labels }
    const flat = flattenWorkflowOutputs(Object.values(state.blocks), state.edges ?? [])
    const byBlock = new Map<
      string,
      { blockName: string; items: { label: string; value: string }[] }
    >()
    for (const f of flat) {
      const key = encodeOutput(f.blockId, f.path)
      labels.set(key, `${f.blockName} › ${f.path}`)
      const group = byBlock.get(f.blockId) ?? { blockName: f.blockName, items: [] }
      group.items.push({ label: f.path, value: key })
      byBlock.set(f.blockId, group)
    }
    return {
      outputGroups: Array.from(byBlock.values()).map((g) => ({
        section: g.blockName,
        items: g.items,
      })),
      labelByKey: labels,
    }
  }, [deployed.data])

  const visibleOutputs = deployedLoaded
    ? outputs.filter((o) => labelByKey.has(encodeOutput(o.blockId, o.path)))
    : outputs
  const selectedOutputKeys = visibleOutputs.map((o) => encodeOutput(o.blockId, o.path))

  const formChanged = Boolean(
    draft && (!sameFormValues(draft.values, draft.baseline) || iconUrl !== draft.baseline.iconUrl)
  )
  const dirty =
    formChanged ||
    (isCreate && Boolean(selectedWorkflowId || selectedWorkspaceId !== eligibleDefaultWorkspaceId))

  if (
    draft &&
    !formChanged &&
    !iconUpload.isUploading &&
    JSON.stringify(draft.values) === JSON.stringify(draft.baseline)
  )
    setDraft(null)

  const saving = publish.isPending || update.isPending || remove.isPending || iconUpload.isUploading
  const guard = useSettingsUnsavedGuard({
    isDirty: dirty,
    navigationBlocked: saving,
    onDiscard: handleDiscard,
  })
  // Outputs are required — there is no "expose the whole result" option.
  const saveDisabled =
    !name.trim() ||
    !workflowId ||
    notDeployed ||
    iconUpload.isUploading ||
    deployed.isLoading ||
    (deployedLoaded && visibleOutputs.length === 0)

  function updateForm(change: (current: CustomBlockFormValues) => CustomBlockFormValues) {
    if (publish.isPending || update.isPending || remove.isPending) return
    setDraft((current) => ({
      baseline: current?.baseline ?? savedValues,
      values: change(current?.values ?? savedValues),
    }))
  }

  function beginIconUpload() {
    setDraft((current) => current ?? { baseline: savedValues, values: savedValues })
  }

  function setInputOverride(
    id: string,
    patch: Partial<Pick<CustomBlockInput, 'placeholder' | 'required'>>
  ) {
    updateForm((current) => {
      const prev = current.inputs
      if (prev.some((i) => i.id === id)) {
        return { ...current, inputs: prev.map((i) => (i.id === id ? { ...i, ...patch } : i)) }
      }
      const f = fieldById.get(id)
      return {
        ...current,
        inputs: [...prev, { id, name: f?.name ?? id, type: f?.type ?? 'string', ...patch }],
      }
    })
  }

  function handleOutputsChange(nextKeys: string[]) {
    const byKey = new Map(outputs.map((o) => [encodeOutput(o.blockId, o.path), o]))
    const taken = new Set(outputs.map((o) => o.name))
    updateForm((current) => ({
      ...current,
      outputs: nextKeys.map((key) => {
        const ex = byKey.get(key)
        if (ex) return ex
        const { blockId, path } = decodeOutput(key)
        return { blockId, path, name: deriveOutputName(path, taken) }
      }),
    }))
  }

  function setOutputName(key: string, value: string) {
    updateForm((current) => ({
      ...current,
      outputs: current.outputs.map((o) =>
        encodeOutput(o.blockId, o.path) === key ? { ...o, name: value } : o
      ),
    }))
  }

  function handleDiscard() {
    if (isCreate) {
      setSelectedWorkspaceId(eligibleDefaultWorkspaceId)
      setSelectedWorkflowId('')
    }
    setDraft(null)
    iconUpload.reset()
  }

  async function handleSave() {
    const exposedOutputs = visibleOutputs.map((o) => ({ ...o, name: o.name.trim() }))
    const reserved = exposedOutputs.find((o) => isReservedOutputName(o.name))
    const invalidReason =
      exposedOutputs.length === 0
        ? 'Pick at least one output to expose'
        : exposedOutputs.some((o) => !o.name)
          ? 'Every exposed output needs a name'
          : new Set(exposedOutputs.map((o) => o.name)).size !== exposedOutputs.length
            ? 'Output names must be unique'
            : reserved
              ? `"${reserved.name}" is a reserved output name (success, error, cost)`
              : null
    if (invalidReason) {
      toast.error(isCreate ? "Couldn't create block" : "Couldn't save block", {
        description: invalidReason,
      })
      return
    }
    const inputPlaceholders = normalizeInputOverrides(visibleInputs)

    try {
      if (existing) {
        const iconChanged =
          (iconUrl || null) !== (draft ? draft.baseline.iconUrl : existing.iconUrl)
        await update.mutateAsync({
          id: existing.id,
          name: name.trim(),
          description: description.trim(),
          inputs: inputPlaceholders,
          exposedOutputs,
          traceChildRuns,
          ...(iconChanged ? { iconUrl: iconUrl || null } : {}),
        })
        // Saving an edit keeps you on the block, like the other settings detail views; the
        // mutation settles after the list refetch, so the saved values are already current.
        setDraft(null)
      } else {
        const { customBlock } = await publish.mutateAsync({
          workspaceId: selectedWorkspaceId,
          workflowId,
          name: name.trim(),
          description: description.trim(),
          inputs: inputPlaceholders,
          exposedOutputs,
          traceChildRuns,
          ...(iconUrl ? { iconUrl } : {}),
        })
        onCreated(customBlock.id)
      }
    } catch (e) {
      toastError(isCreate ? "Couldn't create block" : "Couldn't save block", e)
    }
  }

  async function handleDelete() {
    if (!existing) return
    await remove.mutateAsync(existing.id)
    toast.success('Block deleted')
    onBack()
  }

  return (
    <>
      <SettingsPanel
        back={{ onSelect: () => guard.guardBack(onBack) }}
        title={existing?.name || 'New block'}
        actions={[
          ...(canManageBlock
            ? saveDiscardActions({
                dirty,
                saving,
                onSave: handleSave,
                onDiscard: handleDiscard,
                saveDisabled,
                creating: isCreate,
              })
            : []),
          ...(existing && canManageBlock
            ? [
                deleteAction(
                  () => {
                    setShowDelete(true)
                    // The warning must reflect the org's CURRENT usage, not a
                    // ≤30s-stale cache entry.
                    usageCountsQuery.refetch()
                  },
                  { label: remove.isPending ? 'Deleting…' : 'Delete', disabled: remove.isPending }
                ),
              ]
            : []),
        ]}
      >
        <SettingsSection label='Source'>
          {isCreate && (
            <>
              <SettingsField label='Workspace'>
                <ChipCombobox
                  className='w-full'
                  dropdownWidth='trigger'
                  searchable
                  placeholder='Select a workspace'
                  options={orgWorkspaces.map((w) => ({ value: w.id, label: w.name }))}
                  value={selectedWorkspaceId}
                  onChange={(v: string) => {
                    setSelectedWorkspaceId(v)
                    setSelectedWorkflowId('')
                  }}
                />
              </SettingsField>
              <SettingsField
                label='Workflow'
                error={
                  notDeployed &&
                  "This workflow isn't deployed. Deploy it first, then publish it as a block."
                }
              >
                <ChipCombobox
                  className='w-full'
                  dropdownWidth='trigger'
                  searchable
                  placeholder='Select a workflow'
                  emptyMessage='No workflows in this workspace'
                  options={workflows.map((w) => ({ value: w.id, label: w.name }))}
                  value={selectedWorkflowId}
                  onChange={(v: string) => setSelectedWorkflowId(v)}
                />
              </SettingsField>
            </>
          )}

          {!isCreate && existing && (
            <>
              <SettingsField label='Workspace' htmlFor='custom-block-workspace'>
                <ChipInput
                  id='custom-block-workspace'
                  value={existing.workspaceName ?? '—'}
                  onChange={() => {}}
                  disabled
                />
              </SettingsField>
              <SettingsField
                label='Workflow'
                htmlFor='custom-block-workflow'
                error={
                  notDeployed && "This workflow isn't deployed. Redeploy it so the block can run."
                }
              >
                <ChipInput
                  id='custom-block-workflow'
                  value={existing.workflowName}
                  onChange={() => {}}
                  disabled
                />
              </SettingsField>
            </>
          )}
        </SettingsSection>

        <SettingsSection label='Block'>
          <SettingsField label='Icon (optional)' hint='Square PNG, JPEG, SVG, or WebP image'>
            <div className='flex items-center gap-2'>
              <DropZone
                onDrop={(event) => {
                  event.preventDefault()
                  if (!canManageBlock || saving) return
                  if (event.dataTransfer.files[0]) beginIconUpload()
                  iconUpload.handleFileDrop(event)
                }}
              >
                <UploadPreviewButton
                  aria-label={iconUrl ? 'Change icon' : 'Upload icon'}
                  onClick={iconUpload.handleThumbnailClick}
                  loading={iconUpload.isUploading}
                  disabled={saving || !canManageBlock}
                >
                  {iconUrl ? (
                    <img src={iconUrl} alt='' className='size-full object-contain p-1.5' />
                  ) : null}
                </UploadPreviewButton>
              </DropZone>
              {iconUrl && canManageBlock && (
                <Button
                  type='button'
                  variant='quiet'
                  size='icon-sm'
                  onClick={iconUpload.handleRemove}
                  aria-label='Remove icon'
                  disabled={iconUpload.isUploading}
                >
                  <X className='size-3.5' />
                </Button>
              )}
              <input
                ref={iconUpload.fileInputRef}
                type='file'
                accept={ICON_ACCEPT}
                className='hidden'
                onChange={(event) => {
                  if (!canManageBlock || saving) return
                  if (event.target.files?.[0]) beginIconUpload()
                  iconUpload.handleFileChange(event)
                }}
              />
            </div>
          </SettingsField>

          <SettingsField label='Name' htmlFor='custom-block-name'>
            <ChipInput
              id='custom-block-name'
              value={name}
              onChange={(e) => updateForm((current) => ({ ...current, name: e.target.value }))}
              maxLength={60}
              disabled={saving || !canManageBlock}
            />
          </SettingsField>

          <SettingsField label='Description' htmlFor='custom-block-description'>
            <ChipTextarea
              id='custom-block-description'
              value={description}
              onChange={(e) =>
                updateForm((current) => ({ ...current, description: e.target.value }))
              }
              rows={2}
              maxLength={280}
              disabled={saving || !canManageBlock}
            />
          </SettingsField>

          <SettingsField label='Inputs'>
            {deployed.isLoading ? null : visibleInputs.length === 0 ? (
              <EmptyLine>This workflow's Start block has no inputs</EmptyLine>
            ) : (
              <div className='flex flex-col gap-2'>
                {visibleInputs.map((i) => {
                  const expanded = expandedInputs.has(i.id)
                  return (
                    <div key={i.id}>
                      <button
                        type='button'
                        aria-expanded={expanded}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md py-1 text-left',
                          focusRingClass
                        )}
                        onClick={() => toggleInput(i.id)}
                      >
                        <div className='flex min-w-0 flex-1 items-center gap-2'>
                          <OverflowText
                            label={i.name}
                            className='block text-sm text-[var(--text-primary)]'
                          />
                          <Badge>{i.type}</Badge>
                        </div>
                        <ChevronDown
                          className={cn(
                            'size-4 shrink-0 text-[var(--text-icon)] transition-transform',
                            expanded && 'rotate-180'
                          )}
                        />
                      </button>
                      <Expandable expanded={expanded}>
                        <ExpandableContent>
                          <div className='flex flex-col gap-3 pt-2 pb-1'>
                            {i.description && (
                              <SettingsField label='Description'>{i.description}</SettingsField>
                            )}
                            <SettingsRow label='Required' htmlFor={`input-required-${i.id}`}>
                              <Switch
                                id={`input-required-${i.id}`}
                                checked={i.required ?? false}
                                onCheckedChange={(checked) =>
                                  setInputOverride(i.id, { required: checked })
                                }
                                disabled={saving || !canManageBlock}
                              />
                            </SettingsRow>
                            <SettingsField
                              label='Placeholder'
                              htmlFor={`input-placeholder-${i.id}`}
                            >
                              <ChipInput
                                id={`input-placeholder-${i.id}`}
                                value={i.placeholder ?? ''}
                                onChange={(e) =>
                                  setInputOverride(i.id, { placeholder: e.target.value })
                                }
                                maxLength={200}
                                disabled={saving || !canManageBlock}
                              />
                            </SettingsField>
                          </div>
                        </ExpandableContent>
                      </Expandable>
                    </div>
                  )
                })}
              </div>
            )}
          </SettingsField>

          <SettingsField label='Outputs' hint='Pick at least one'>
            <ChipCombobox
              multiSelect
              searchable
              searchPlaceholder='Search outputs…'
              className='w-full'
              dropdownWidth='trigger'
              maxHeight={280}
              disabled={
                saving || deployed.isLoading || outputGroups.length === 0 || !canManageBlock
              }
              emptyMessage='No outputs'
              options={[]}
              groups={outputGroups}
              multiSelectValues={selectedOutputKeys}
              onMultiSelectChange={handleOutputsChange}
              overlayContent={
                <span className='truncate text-[var(--text-primary)]'>
                  {visibleOutputs.length === 0
                    ? 'Select outputs'
                    : `${visibleOutputs.length} selected`}
                </span>
              }
            />
            {visibleOutputs.length > 0 && (
              <div className='flex flex-col gap-2'>
                {visibleOutputs.map((o) => {
                  const key = encodeOutput(o.blockId, o.path)
                  return (
                    <div key={key} className='flex items-center gap-2'>
                      <OverflowText
                        label={labelByKey.get(key) ?? o.path}
                        className='flex-1 text-caption text-[var(--text-muted)]'
                      />
                      <ChipInput
                        value={o.name}
                        onChange={(e) => setOutputName(key, e.target.value)}
                        placeholder='name'
                        aria-label='Output name'
                        className='w-35'
                        maxLength={60}
                        disabled={saving || !canManageBlock}
                      />
                    </div>
                  )
                })}
              </div>
            )}
          </SettingsField>

          <SettingsRow
            label='Trace runs in consumer logs'
            htmlFor='custom-block-trace-child-runs'
            description="Anyone who can read those logs sees this block's steps, inputs, outputs, and prompts, even without access to this workspace"
          >
            <Switch
              id='custom-block-trace-child-runs'
              checked={traceChildRuns}
              onCheckedChange={(checked) =>
                updateForm((current) => ({ ...current, traceChildRuns: checked }))
              }
              disabled={saving || !canManageBlock}
            />
          </SettingsRow>
        </SettingsSection>
      </SettingsPanel>

      <ChipConfirmModal
        open={showDelete}
        onOpenChange={() => setShowDelete(false)}
        title='Delete custom block'
        defaultAction='none'
        text={['This permanently deletes ', { text: existing?.name ?? 'this block', bold: true }]}
        confirm={{
          label: 'Delete',
          onClick: handleDelete,
          pendingLabel: 'Deleting…',
          disabled: confirmationText !== (existing?.name ?? ''),
        }}
      >
        {usageCountsQuery.data &&
          (usageCount > 0 ? (
            <p className='px-2 text-sm break-words text-[var(--text-error)]'>
              {usageCount} {usageCount === 1 ? 'workflow is' : 'workflows are'} still using this
              block and will fail at run time.
            </p>
          ) : (
            <p className='px-2 text-sm break-words text-[var(--text-muted)]'>
              No workflows use this block
            </p>
          ))}
        <ChipModalField
          type='input'
          title={
            <span>
              Type&nbsp;
              <span className='text-[var(--text-primary)]'>{existing?.name}</span>
              &nbsp;to confirm
            </span>
          }
          value={confirmationText}
          onChange={setConfirmationText}
          placeholder={existing?.name}
        />
      </ChipConfirmModal>
    </>
  )
}

/** Seed the editable inputs buffer from a block's (live-derived) input fields. */
function toCustomBlockInputs(
  fields:
    | ReadonlyArray<{
        id?: string
        name: string
        type: string
        placeholder?: string
        description?: string
        required?: boolean
      }>
    | undefined
): CustomBlockInput[] {
  return (fields ?? []).map((f) => ({
    id: f.id ?? f.name,
    name: f.name,
    type: f.type,
    placeholder: f.placeholder,
    description: f.description,
    required: f.required,
  }))
}

function normalizeInputOverrides(
  items: readonly CustomBlockInput[]
): CustomBlockInputPlaceholder[] {
  return items
    .filter((input) => input.placeholder?.trim() || input.required)
    .map((input) => ({
      id: input.id,
      ...(input.placeholder?.trim() ? { placeholder: input.placeholder.trim() } : {}),
      ...(input.required ? { required: true } : {}),
    }))
    .sort((left, right) => compareStrings(left.id, right.id))
}

function sameFormValues(left: CustomBlockFormValues, right: CustomBlockFormValues) {
  return (
    left.name.trim() === right.name.trim() &&
    left.description.trim() === right.description.trim() &&
    left.iconUrl === right.iconUrl &&
    left.traceChildRuns === right.traceChildRuns &&
    JSON.stringify(left.outputs.map((output) => ({ ...output, name: output.name.trim() }))) ===
      JSON.stringify(right.outputs.map((output) => ({ ...output, name: output.name.trim() }))) &&
    JSON.stringify(normalizeInputOverrides(left.inputs)) ===
      JSON.stringify(normalizeInputOverrides(right.inputs))
  )
}
