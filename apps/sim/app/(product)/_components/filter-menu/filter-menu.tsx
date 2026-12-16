'use client'

import { useState } from 'react'
import { Menu, type MenuAction } from '@sim/emcn/menu'

interface FilterChoice {
  value: string
  label: string
}

/** One way to narrow a list, such as its status, category or owner. */
interface ListFilter {
  /**
   * The submenu's name. A filter that takes several values names them in the plural, since the
   * trigger counts the picked values in it (2 owners).
   */
  label: string
  choices: readonly FilterChoice[]
  /** The picked values; none lists every row. */
  selected: readonly string[]
  /** Values toggle with the menu left open; otherwise a pick replaces the last and closes it. */
  multiple?: boolean
  /** Lists its values as the menu's own rows beneath All instead of behind a submenu. */
  inline?: boolean
  onChange: (next: string[]) => void
}

/** The one value a list always shows within, such as a workspace: its own submenu, which All keeps. */
export interface FilterScope {
  label: string
  choices: readonly FilterChoice[]
  selected: string
  onChange: (value: string) => void
}

interface FilterMenuProps {
  /** Names the menu for assistive technology, such as Filter runs. */
  label: string
  filters: readonly ListFilter[]
  scope?: FilterScope
}

function submenu(label: string, rows: MenuAction[], separatorBefore = false): MenuAction[] {
  const [first, ...rest] = rows
  return first ? [{ id: label, label, separatorBefore, children: [first, ...rest] }] : []
}

function summary(active: readonly ListFilter[]) {
  const [only] = active
  if (!only) return 'All'
  if (active.length > 1) return `${active.length} filters`
  if (only.selected.length > 1) return `${only.selected.length} ${only.label.toLowerCase()}`
  return only.choices.find((choice) => choice.value === only.selected[0])?.label ?? only.label
}

/**
 * A list's one filter control, left of sort: All, then each filter as a submenu of its values, so
 * a category, status or owner is never a control of its own. The trigger reads All, the one value
 * picked, how many are picked in one filter, or how many filters narrow the list.
 */
export function FilterMenu({ label, filters, scope }: FilterMenuProps) {
  const [open, setOpen] = useState(false)
  const active = filters.filter((filter) => filter.selected.length > 0)

  function rows(filter: ListFilter): MenuAction[] {
    return filter.choices.map((choice) => {
      const checked = filter.selected.includes(choice.value)
      return {
        id: `${filter.label}:${choice.value}`,
        label: choice.label,
        checked,
        onSelect: () => {
          if (filter.multiple) {
            filter.onChange(
              checked
                ? filter.selected.filter((value) => value !== choice.value)
                : [...filter.selected, choice.value]
            )
            return
          }
          filter.onChange(checked ? [] : [choice.value])
          setOpen(false)
        },
      }
    })
  }

  const actions: MenuAction[] = [
    {
      id: 'all',
      label: 'All',
      checked: active.length === 0,
      onSelect: () => {
        for (const filter of active) filter.onChange([])
        setOpen(false)
      },
    },
    ...filters.flatMap((filter) => (filter.inline ? rows(filter) : [])),
    ...filters.flatMap((filter) => (filter.inline ? [] : submenu(filter.label, rows(filter)))),
    ...(scope
      ? submenu(
          scope.label,
          scope.choices.map((choice) => ({
            id: `${scope.label}:${choice.value}`,
            label: choice.label,
            checked: scope.selected === choice.value,
            onSelect: () => {
              scope.onChange(choice.value)
              setOpen(false)
            },
          })),
          true
        )
      : []),
  ]

  return (
    <Menu
      label={label}
      triggerSize='default'
      triggerText={summary(active)}
      align='end'
      open={open}
      onOpenChange={setOpen}
      actions={actions}
    />
  )
}
