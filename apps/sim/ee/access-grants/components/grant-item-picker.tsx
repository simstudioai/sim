'use client'

import { type ReactNode, useMemo, useState } from 'react'
import {
  Checkbox,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipModalTabs,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { ChevronDown, Search } from '@sim/emcn/icons'
import { accessItemKey } from '@/lib/permission-groups/access-items'
import { PLATFORM_CATEGORY_ORDER, PLATFORM_FEATURES } from '@/lib/permission-groups/features'
import { OAUTH_APP_IDS, OAUTH_APPS } from '@/lib/permission-groups/oauth-apps'
import { SettingsEmptyState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { BlockIcon } from '@/ee/access-control/components/permission-rows'
import {
  CHAT_DEPLOY_AUTH_TYPE_OPTIONS,
  FILE_SHARE_AUTH_TYPE_OPTIONS,
  KNOWLEDGE_CONNECTOR_OPTIONS,
  type useAccessItemCatalog,
} from '@/ee/access-control/hooks/access-catalog'
import { PROVIDER_DEFINITIONS } from '@/providers/models'
import { getToolMetadata } from '@/tools/metadata'

type PickerTab = 'models' | 'blocks' | 'platform'

const TABS = [
  { value: 'models', label: 'Models' },
  { value: 'blocks', label: 'Blocks' },
  { value: 'platform', label: 'Platform' },
] as const satisfies readonly { value: PickerTab; label: string }[]

interface PickerItem {
  key: string
  label: string
  icon?: ReactNode
  children?: PickerItem[]
}

interface PickerSection {
  label: string
  items: PickerItem[]
}

/** The options a platform feature's row expands to, keyed by feature id as the group editor nests them. */
const FEATURE_CHILDREN: Record<string, PickerItem[]> = {
  'hide-deploy-chatbot': CHAT_DEPLOY_AUTH_TYPE_OPTIONS.map(({ value, label }) => ({
    key: accessItemKey({ kind: 'chat_deploy_auth', id: value }),
    label,
  })),
  'disable-public-file-sharing': FILE_SHARE_AUTH_TYPE_OPTIONS.map(({ value, label }) => ({
    key: accessItemKey({ kind: 'file_share_auth', id: value }),
    label,
  })),
  'hide-knowledge-base': KNOWLEDGE_CONNECTOR_OPTIONS.map(({ value, label }) => ({
    key: accessItemKey({ kind: 'knowledge_connector', id: value }),
    label,
  })),
  'disable-oauth-app-access': OAUTH_APP_IDS.map((id) => ({
    key: accessItemKey({ kind: 'oauth_app', id }),
    label: OAUTH_APPS[id].label,
  })),
}

const SEARCH_API: PickerItem = {
  key: accessItemKey({ kind: 'api', id: 'search' }),
  label: 'Search API',
}

/** Narrows a section to rows whose label, or a child's, matches; a matching child shows its row. */
function searchSections(sections: PickerSection[], query: string): PickerSection[] {
  if (!query) return sections
  const matches = (item: PickerItem) => item.label.toLowerCase().includes(query)
  return sections
    .map((section) => ({
      ...section,
      items: section.items.flatMap((item) => {
        if (matches(item)) return [item]
        const children = item.children?.filter(matches) ?? []
        return children.length ? [{ ...item, children }] : []
      }),
    }))
    .filter((section) => section.items.length > 0)
}

/** Keeps the rows on offer; one that is not stays while an option under it can be chosen. */
function offeredSections(
  sections: PickerSection[],
  isOffered: (item: PickerItem) => boolean,
  isChoosable: (item: PickerItem) => boolean
): PickerSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.flatMap((item) => {
        const children = item.children?.filter(isOffered)
        return isOffered(item) || children?.some(isChoosable) ? [{ ...item, children }] : []
      }),
    }))
    .filter((section) => section.items.length > 0)
}

type AccessItemCatalog = ReturnType<typeof useAccessItemCatalog>

/** A copy of `set` with `key` removed when present, added when not. */
function toggled(set: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

interface GrantItemPickerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  access: AccessItemCatalog
  /** Config keys of features this organization is not offered. */
  unavailableFeatures: readonly string[]
  selected: ReadonlySet<string>
  onChange: (selected: Set<string>) => void
  /** Why an item cannot be added to this grant, shown beside its row; null when it can. */
  blockedReason: (key: string) => string | null
  /** Whether every workspace the grant is for already allows the item, so it is not offered. */
  isAlreadyAllowed: (key: string) => boolean
}

/** Chooses the items a grant gives, from the same catalog and grouping as the group editor. */
export function GrantItemPicker({
  open,
  onOpenChange,
  access,
  unavailableFeatures,
  selected,
  onChange,
  blockedReason,
  isAlreadyAllowed,
}: GrantItemPickerProps) {
  const [tab, setTab] = useState<PickerTab>('models')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const scrollEdges = useScrollEdges(scrollElement)
  const query = search.trim().toLowerCase()

  const sectionsByTab = useMemo<Record<PickerTab, PickerSection[]>>(() => {
    const modelsByProvider = new Map<string, PickerItem[]>()
    for (const model of access.catalog.models.values()) {
      if (!model.providerId) continue
      const models = modelsByProvider.get(model.providerId) ?? []
      models.push({ key: accessItemKey({ kind: 'model', id: model.id }), label: model.label })
      modelsByProvider.set(model.providerId, models)
    }
    const providers = access.allProviderIds.map((id): PickerItem => {
      const ProviderIcon = PROVIDER_DEFINITIONS[id]?.icon
      return {
        key: accessItemKey({ kind: 'provider', id }),
        label: PROVIDER_DEFINITIONS[id]?.name ?? id,
        icon: ProviderIcon ? <ProviderIcon className='size-4 shrink-0' /> : undefined,
        children: modelsByProvider.get(id),
      }
    })
    const vendors = access.modelVendors.map(({ id, name }) => ({
      key: accessItemKey({ kind: 'provider', id }),
      label: name,
    }))

    const blockItem = (block: (typeof access.visibleBlocks)[number]): PickerItem => {
      return {
        key: accessItemKey({ kind: 'integration', id: block.type }),
        label: block.name,
        icon: <BlockIcon block={block} />,
        children: (block.tools?.access ?? [])
          .filter((id) => access.catalog.tools.has(id))
          .map((id) => ({
            key: accessItemKey({ kind: 'tool', id }),
            label: getToolMetadata(id)?.name ?? id,
          })),
      }
    }
    const grantable = access.visibleBlocks.filter(
      (block) => !block.type.startsWith('custom_block_')
    )

    const features = PLATFORM_FEATURES.filter(
      (feature) => !unavailableFeatures.includes(feature.configKey)
    )
    const categories = [
      ...new Set([...PLATFORM_CATEGORY_ORDER, ...features.map((feature) => feature.category)]),
    ]

    return {
      models: [{ label: 'Model providers', items: [...providers, ...vendors] }],
      blocks: [
        {
          label: 'Core Blocks',
          items: grantable.filter((block) => block.category === 'blocks').map(blockItem),
        },
        {
          label: 'Integrations and Triggers',
          items: grantable
            .filter((block) => block.category === 'tools' || block.category === 'triggers')
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(blockItem),
        },
      ],
      platform: [
        ...categories.map((category) => ({
          label: category,
          items: features
            .filter((feature) => feature.category === category)
            .map((feature) => ({
              key: accessItemKey({ kind: 'feature', configKey: feature.configKey }),
              label: feature.label,
              children: FEATURE_CHILDREN[feature.id],
            })),
        })),
        { label: 'API', items: [SEARCH_API] },
      ].filter((section) => section.items.length > 0),
    }
  }, [
    access.catalog,
    access.allProviderIds,
    access.modelVendors,
    access.visibleBlocks,
    unavailableFeatures,
  ])

  const found = searchSections(sectionsByTab[tab], query)
  const sections = offeredSections(
    found,
    (item) => selected.has(item.key) || !isAlreadyAllowed(item.key),
    (item) => selected.has(item.key) || blockedReason(item.key) === null
  )

  const toggle = (key: string) => onChange(toggled(selected, key))
  const toggleExpanded = (key: string) => setExpanded((previous) => toggled(previous, key))

  const renderRow = (item: PickerItem, nested: boolean, isExpanded: boolean) => {
    const reason = selected.has(item.key)
      ? null
      : isAlreadyAllowed(item.key)
        ? 'Already allowed'
        : blockedReason(item.key)
    const chosenChildren = item.children?.filter((child) => selected.has(child.key)).length ?? 0
    return (
      <div
        key={item.key}
        className={cn('flex min-h-9 items-center gap-2.5 rounded-lg px-2', nested && 'ml-6')}
      >
        <Checkbox
          checked={selected.has(item.key)}
          disabled={reason !== null}
          onCheckedChange={() => toggle(item.key)}
          aria-label={item.label}
        />
        {item.icon}
        <OverflowText
          label={item.label}
          className={cn('min-w-0 text-sm text-[var(--text-body)]', reason && 'opacity-60')}
        />
        {reason && <span className='shrink-0 text-caption text-[var(--text-muted)]'>{reason}</span>}
        {chosenChildren > 0 && !isExpanded && (
          <span className='shrink-0 text-caption text-[var(--text-muted)] tabular-nums'>
            {chosenChildren} chosen
          </span>
        )}
        {item.children?.length ? (
          <button
            type='button'
            aria-expanded={isExpanded}
            aria-label={`${isExpanded ? 'Hide' : 'Show'} ${item.label} options`}
            onClick={() => toggleExpanded(item.key)}
            className='ml-auto flex size-7 shrink-0 items-center justify-center rounded-md hover-hover:bg-[var(--surface-active)]'
          >
            <ChevronDown
              className={cn(
                'size-[14px] text-[var(--text-icon)] transition-transform motion-reduce:transition-none',
                isExpanded && 'rotate-180'
              )}
            />
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} size='md' srTitle='Choose items'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Choose items</ChipModalHeader>
      <ChipModalBody>
        <ChipModalTabs
          tabs={TABS}
          value={tab}
          onChange={(value) => setTab(value as PickerTab)}
          aria-label='Item kind'
        />
        <ChipModalField type='custom' title='Items' submitOnEnter={false}>
          <div className='flex flex-col gap-3'>
            <ChipInput
              icon={Search}
              aria-label='Search items'
              placeholder='Search items...'
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <div
              ref={setScrollElement}
              role='region'
              aria-label='Items'
              className={cn(
                'flex max-h-[420px] scrollbar-none flex-col gap-4 overflow-y-auto',
                scrollFadeClass
              )}
              {...scrollFadeAttributes(scrollEdges)}
            >
              {sections.length === 0 && (
                <SettingsEmptyState variant='inline'>
                  {found.length > 0
                    ? 'Already allowed in the workspaces you chose'
                    : 'No items found'}
                </SettingsEmptyState>
              )}
              {sections.map((section) => (
                <div key={section.label} className='flex flex-col gap-0.5'>
                  <span className='px-2 pb-1 text-caption text-[var(--text-muted)]'>
                    {section.label}
                  </span>
                  {section.items.map((item) => {
                    const isExpanded =
                      expanded.has(item.key) ||
                      (query !== '' &&
                        !!item.children?.length &&
                        !item.label.toLowerCase().includes(query))
                    return (
                      <div key={item.key} className='flex flex-col gap-0.5'>
                        {renderRow(item, false, isExpanded)}
                        {isExpanded && item.children?.map((child) => renderRow(child, true, false))}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        </ChipModalField>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        hideCancel
        primaryAction={{ label: 'Done', onClick: () => onOpenChange(false) }}
      />
    </ChipModal>
  )
}
