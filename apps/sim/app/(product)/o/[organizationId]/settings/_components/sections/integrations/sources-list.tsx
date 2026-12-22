'use client'

import { type ReactNode, useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'

/** A link to one of the source's pages, or a command. */
export type SourceRowAction =
  | { label: string; icon: IconName; href: string; onSelect?: never; disabled?: never }
  | { label: string; icon: IconName; onSelect: () => void; disabled?: boolean; href?: never }

export interface SourceListRow {
  id: string
  name: string
  leading: ReactNode
  description: string
  /** What the row opens: the source's page or its settings. */
  open?: SourceRowAction
  /** The source's other actions; the list ends them with Remove. */
  more: SourceRowAction[]
  /** What removing it loses, as its confirmation states it. */
  removeConsequence: string
  removeDisabled?: boolean
  onRemove: () => Promise<unknown> | unknown
}

interface SourcesListProps {
  search: string
  onSearchChange: (search: string) => void
  /** Assistant apps, which members connect their own accounts to. */
  assistantApps?: ReactNode
  /** Null while the first read is pending; a failed read passes `failure` instead. */
  rows: SourceListRow[] | null
  failure?: ReactNode
  /** Some source exists to search: the search field shows only then. */
  searchable: boolean
  addDisabled: boolean
  onAdd: () => void
  /** The dialogs the rows and Add source open. */
  children?: ReactNode
}

function menuAction(action: SourceRowAction, index: number): MenuAction {
  return action.href !== undefined
    ? { id: `action-${index}`, label: action.label, icon: action.icon, href: action.href }
    : {
        id: `action-${index}`,
        label: action.label,
        icon: action.icon,
        disabled: action.disabled,
        onSelect: action.onSelect,
      }
}

/**
 * The organization's Sim Search sources, rendered from the rows `LiveSources` builds. A row opens
 * the source, with a menu for the rest ending in Remove, which asks first; a source with nothing to
 * open holds those actions as buttons.
 */
export function SourcesList({
  search,
  onSearchChange,
  assistantApps,
  rows,
  failure,
  searchable,
  addDisabled,
  onAdd,
  children,
}: SourcesListProps) {
  const [removing, setRemoving] = useState<SourceListRow | null>(null)
  const sourceRow = (row: SourceListRow) => {
    const remove = () => setRemoving(row)
    if (!row.open)
      return (
        <ActivityRow
          key={row.id}
          density='comfortable'
          readOnly
          leading={row.leading}
          title={row.name}
          detail={row.description}
          actions={
            <>
              {row.more.map((action) =>
                action.href !== undefined ? (
                  <Button key={action.label} iconLeft={action.icon} href={action.href}>
                    {action.label}
                  </Button>
                ) : (
                  <Button
                    key={action.label}
                    iconLeft={action.icon}
                    disabled={action.disabled}
                    onClick={action.onSelect}
                  >
                    {action.label}
                  </Button>
                )
              )}
              <Button
                iconLeft='I105'
                variant='destructive'
                disabled={row.removeDisabled}
                onClick={remove}
              >
                Remove source
              </Button>
            </>
          }
        />
      )
    const options = (
      <Menu
        label='Source actions'
        icon='I108'
        actions={[
          ...row.more.map(menuAction),
          {
            id: 'remove',
            label: 'Remove source',
            icon: 'I105',
            destructive: true,
            separatorBefore: row.more.length > 0,
            disabled: row.removeDisabled,
            onSelect: remove,
          },
        ]}
      />
    )
    return row.open.href !== undefined ? (
      <ActivityRow
        key={row.id}
        density='comfortable'
        leading={row.leading}
        title={row.name}
        detail={row.description}
        href={row.open.href}
        options={options}
      />
    ) : (
      <ActivityRow
        key={row.id}
        density='comfortable'
        leading={row.leading}
        title={row.name}
        detail={row.description}
        disabled={row.open.disabled}
        onOpen={row.open.onSelect}
        options={options}
      />
    )
  }
  return (
    <SectionStack>
      <SettingsPageHeader
        actions={
          <Button iconLeft='I074' disabled={addDisabled} onClick={onAdd}>
            Add source
          </Button>
        }
      />
      {searchable && (
        <ControlBar
          search={
            <SearchField
              variant='quiet'
              label='Search sources'
              placeholder='Search sources…'
              value={search}
              onValueChange={onSearchChange}
            />
          }
        />
      )}
      {assistantApps}
      {failure ??
        (rows && (
          <SettingsList
            title='Search sources'
            empty={search.trim() ? 'No matching sources' : 'No sources yet'}
          >
            {rows.map(sourceRow)}
          </SettingsList>
        ))}
      {children}
      <AlertDialog
        target={removing}
        onClose={() => setRemoving(null)}
        title={(row) => `Remove ${row.name}`}
        description={(row) => row.removeConsequence}
        confirmLabel='Remove source'
        pendingLabel='Removing…'
        onConfirm={async (row) => {
          await row.onRemove()
        }}
      />
    </SectionStack>
  )
}
