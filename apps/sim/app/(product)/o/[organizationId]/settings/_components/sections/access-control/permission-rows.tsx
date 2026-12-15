'use client'

import { type ReactNode, useState } from 'react'
import { Collapsible } from '@sim/emcn/collapsible'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice, StatusTag } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { ActionRow } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRow } from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type AccessRequestTarget,
  accessStateOptions,
  bulkAccessOptions,
  type EditorBlock,
  type EditorModel,
  inheritedPermissionResolvers,
  type ModelVendor,
  ORGANIZATION_SCOPED_FEATURE_NOTE,
  type PermissionGroupAccessState,
  type PermissionGroupPlatformFeature,
  type PermissionResolvers,
  type PermissionStatusFilter,
  statusFilterOptions,
  useProviderModels,
} from '@/app/(product)/_lib/data/access-control'
import { compareText } from '@/app/(product)/_lib/shared/time'
import styles from '@/app/(product)/o/[organizationId]/settings/_components/sections/access-control/permission-rows.module.css'

/** Resolves draft policy and inheritance, and stages edits without saving. */
export interface PermissionControls extends PermissionResolvers {
  onSet: (targets: AccessRequestTarget[], state: PermissionGroupAccessState) => void
}

interface ControlsProps {
  controls: PermissionControls
}

interface PermissionBulkSelectProps extends ControlsProps {
  targets: AccessRequestTarget[]
}

/** Edits non-inherited targets, offering requests only when every editable target supports them. */
export function PermissionBulkSelect({ targets, controls }: PermissionBulkSelectProps) {
  const editable = targets.filter((target) => !controls.isInherited(target))
  return (
    <Menu
      label='Set shown to…'
      triggerSize='sm'
      icon={null}
      disabled={!editable.length}
      disabledReason={!editable.length ? 'No editable permissions are shown' : undefined}
      actions={bulkAccessOptions(editable.every(controls.canRequest)).map((option) => ({
        id: option.value,
        label: option.label,
        onSelect: () => controls.onSet(editable, option.value),
      }))}
    />
  )
}

interface StatusFilterProps {
  value: PermissionStatusFilter
  onChange: (value: PermissionStatusFilter) => void
}

/** The toolbar filter every permission tab shares: show all, or only one access state. */
export function StatusFilter({ value, onChange }: StatusFilterProps) {
  const options = statusFilterOptions(value)
  return (
    <Menu
      label='Filter by access'
      value={value}
      options={options}
      onValueChange={(next) => {
        const picked = options.find((option) => option.value === next)
        if (picked) onChange(picked.value)
      }}
    />
  )
}

interface PermissionRowProps extends ControlsProps {
  target: AccessRequestTarget
  label: string
  /** The nested choices' short name, as the disclosure that holds them reads: Models, Tools. */
  detailsLabel?: string
  description?: string
  leading?: ReactNode
  badge?: string
  disabled?: boolean
  children?: ReactNode
}

function PermissionRow({
  target,
  label,
  detailsLabel = 'Options',
  description,
  leading,
  badge,
  disabled,
  children,
  controls,
}: PermissionRowProps) {
  const [expanded, setExpanded] = useState(false)
  const inheritedFrom = controls.getInheritedFrom(target)
  const state = controls.getState(target)
  const rowDisabled = disabled || controls.isInherited(target)
  const options = accessStateOptions(controls.canRequest(target), state, rowDisabled)
  const explanation = [
    description,
    inheritedFrom &&
      `Controlled by ${inheritedFrom}. Set ${inheritedFrom} to Allowed to edit this choice.`,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <div className={styles.permission}>
      <SettingsRow label={label} description={explanation || undefined} leading={leading}>
        <ActionRow>
          {badge && <StatusTag label={badge} />}
          <Menu
            label={label}
            value={state}
            options={options}
            disabled={rowDisabled}
            disabledReason={rowDisabled ? explanation || undefined : undefined}
            onValueChange={(next) => {
              const picked = options.find((option) => option.value === next)
              if (picked) controls.onSet([target], picked.value)
            }}
          />
        </ActionRow>
      </SettingsRow>
      {children && (
        <Collapsible label={detailsLabel} open={expanded} onOpenChange={setExpanded}>
          {expanded && <div className={styles.nested}>{children}</div>}
        </Collapsible>
      )}
    </div>
  )
}

interface PlatformPermissionRowProps extends ControlsProps {
  feature: PermissionGroupPlatformFeature
  inert: boolean
  detailsLabel?: string
  children?: ReactNode
}

/** An inert row is an organization-scoped key on a non-default group: nothing would ever read it. */
export function PlatformPermissionRow({
  feature,
  inert,
  detailsLabel,
  children,
  controls,
}: PlatformPermissionRowProps) {
  return (
    <PermissionRow
      label={feature.label}
      detailsLabel={detailsLabel}
      target={{ kind: 'feature', configKey: feature.configKey }}
      description={inert ? `${feature.hint} ${ORGANIZATION_SCOPED_FEATURE_NOTE}` : feature.hint}
      badge={inert ? 'Organization' : undefined}
      disabled={inert}
      controls={controls}
    >
      {children}
    </PermissionRow>
  )
}

/** One choice in a grid, with the policy target it edits. */
export interface PermissionGridItem {
  id: string
  label: string
  target: AccessRequestTarget
}

function modelItem(id: string): PermissionGridItem {
  return { id, label: id, target: { kind: 'model', id } }
}

interface PermissionGridProps extends ControlsProps {
  items: readonly PermissionGridItem[]
  loading?: boolean
  searchLabel: string
  emptyLabel: string
}

/** Searches items of one target kind and limits bulk edits to the visible, editable rows. */
export function PermissionGrid({
  items,
  loading,
  searchLabel,
  emptyLabel,
  controls,
}: PermissionGridProps) {
  const [search, setSearch] = useState('')
  const scrollRef = useScrollEdges<HTMLDivElement>()
  const query = search.trim().toLowerCase()
  const filtered = items
    .filter(
      (item) => item.label.toLowerCase().includes(query) || item.id.toLowerCase().includes(query)
    )
    .sort((a, b) => compareText(a.label, b.label))
  if (loading) return null
  if (!items.length) return <EmptyState title={emptyLabel} />
  return (
    <>
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label={searchLabel}
            placeholder={searchLabel}
            onValueChange={setSearch}
          />
        }
      >
        <PermissionBulkSelect
          targets={filtered.map((item) => item.target)}
          controls={controls}
        />
      </ControlBar>
      {!filtered.length && <EmptyState title='No matching items' />}
      <div ref={scrollRef} className={styles.grid}>
        {filtered.map((item) => (
          <PermissionRow
            key={item.id}
            target={item.target}
            label={item.label}
            controls={controls}
          />
        ))}
      </div>
    </>
  )
}

function DynamicProviderModels({ provider, controls }: ControlsProps & { provider: string }) {
  const { data, isPending, isError, error, isFetching, refetch } = useProviderModels(
    provider as Parameters<typeof useProviderModels>[0]
  )
  if (isError && !data) {
    return (
      <FailureNotice
        message={getErrorMessage(error, 'Failed to load models')}
        retrying={isFetching}
        onRetry={() => void refetch()}
      />
    )
  }
  return (
    <PermissionGrid
      items={(data?.models ?? []).map(modelItem)}
      loading={isPending}
      searchLabel='Search models…'
      emptyLabel='No models available for this provider'
      controls={controls}
    />
  )
}

interface ProviderRowProps extends ControlsProps {
  providerId: string
  model: EditorModel
}

/** Edits a provider and its inherited model choices. */
export function ProviderRow({ providerId, model, controls }: ProviderRowProps) {
  const name = model.providerName(providerId)
  const childControls = inheritedPermissionResolvers(
    { kind: 'provider', id: providerId },
    name,
    controls
  )
  return (
    <PermissionRow
      target={{ kind: 'provider', id: providerId }}
      label={name}
      detailsLabel='Models'
      controls={controls}
    >
      {model.dynamicProviderIds.includes(providerId) ? (
        <DynamicProviderModels provider={providerId} controls={childControls} />
      ) : (
        <PermissionGrid
          items={model.providerModels(providerId).map(modelItem)}
          searchLabel='Search models…'
          emptyLabel='No models available for this provider'
          controls={childControls}
        />
      )}
    </PermissionRow>
  )
}

/** Edits a vendor of non-chat models, which has no model choices of its own. */
export function ModelVendorRow({ vendor, controls }: ControlsProps & { vendor: ModelVendor }) {
  return (
    <PermissionRow
      target={{ kind: 'provider', id: vendor.id }}
      label={vendor.name}
      description={vendor.description}
      controls={controls}
    />
  )
}

interface BlockToolRowProps extends ControlsProps {
  block: EditorBlock
}

/** Edits a block and its tool operations, preserving child choices while a parent restricts access. */
export function BlockToolRow({ block, controls }: BlockToolRowProps) {
  const childControls = inheritedPermissionResolvers(
    { kind: 'integration', id: block.type },
    block.name,
    controls
  )
  return (
    <PermissionRow
      target={{ kind: 'integration', id: block.type }}
      label={block.name}
      detailsLabel='Tools'
      description={block.description}
      leading={<Icon providerId={block.type} />}
      badge={block.sourceWorkspaceName ?? undefined}
      controls={controls}
    >
      {block.tools.length ? (
        <PermissionGrid
          items={block.tools.map(
            ({ id, label }): PermissionGridItem => ({ id, label, target: { kind: 'tool', id } })
          )}
          searchLabel='Search tools…'
          emptyLabel='This integration exposes no configurable tools'
          controls={childControls}
        />
      ) : null}
    </PermissionRow>
  )
}
