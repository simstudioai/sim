'use client'

import { type KeyboardEvent, useState } from 'react'
import { Autocomplete } from '@base-ui/react/autocomplete'
import { Button } from '#emcn/components/button/button'
import styles from '#emcn/components/command-palette/command-palette.module.css'
import type { IconName } from '#emcn/components/icon/icon'
import { Icon } from '#emcn/components/icon/icon'
import popup from '#emcn/components/menu/popup.shared.module.css'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'

interface Command {
  id: string
  label: string
  icon?: IconName
  value: string
}

interface CommandGroup {
  label?: string
  items: readonly Command[]
}

interface CommandResultAction {
  id: string
  label: string
  icon: IconName
  onSelect: () => void
}

/** A link a search returned: it opens on select, and its buttons sit exposed at the row's end. */
interface CommandResult {
  id: string
  label: string
  actions: readonly CommandResultAction[]
}

/**
 * A search the palette runs instead of filtering. Tab switches the field to it and searches the text
 * at once; Enter searches new text, as it does on text the palette's own entries do not match.
 * Typing never searches. The empty area reads Searching… while one runs, and its links then list
 * as rows.
 */
interface CommandSearch {
  /** The field's placeholder while it searches; its accessible name stays the palette's `label`. */
  label: string
  /** The query the results answer; empty before the first search. */
  query: string
  status: 'idle' | 'searching' | 'error' | 'ready'
  results: readonly CommandResult[]
  /** Why a finished search found nothing, when the reason is not the query, such as no sources. */
  emptyLabel?: string
  onSearch: (query: string) => void
  onOpen: (result: CommandResult) => void
}

interface CommandPaletteProps {
  groups: readonly CommandGroup[]
  label: string
  onSelect: (value: string) => void
  search?: CommandSearch
}

type Entry =
  | { kind: 'command'; id: string; label: string; command: Command }
  | { kind: 'result'; id: string; label: string; result: CommandResult }

/** A rendered group, keyed by its place in the caller's list, since two groups may have no label. */
interface EntryGroup {
  key: string
  label?: string
  items: readonly Entry[]
}

export function CommandPalette({ groups, label, onSelect, search }: CommandPaletteProps) {
  const scrollEdges = useScrollEdges<HTMLDivElement>()
  const queryEdges = useScrollEdges<HTMLInputElement>('horizontal')
  const { contains } = Autocomplete.useFilter()
  const [value, setValue] = useState('')
  const [searchMode, setSearchMode] = useState(false)
  const query = value.trim()
  const answered = Boolean(search && query && search.query === query)
  const searching = answered && search?.status === 'searching'
  const commandGroups: EntryGroup[] = searchMode
    ? []
    : groups
        .map((group, index) => ({
          key: String(index),
          label: group.label,
          items: group.items
            .filter((item) => contains(item.label, query))
            .map(
              (item): Entry => ({ kind: 'command', id: item.id, label: item.label, command: item })
            ),
        }))
        .filter((group) => group.items.length > 0)
  const resultGroups: EntryGroup[] =
    searchMode && answered && search?.status === 'ready' && search.results.length > 0
      ? [
          {
            key: 'results',
            label: 'Results',
            items: search.results.map(
              (result): Entry => ({ kind: 'result', id: result.id, label: result.label, result })
            ),
          },
        ]
      : []
  const visible = searchMode ? resultGroups : commandGroups
  const empty = visible.length === 0

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!search) return
    if (event.key === 'Tab') {
      event.preventDefault()
      if (searchMode) return setSearchMode(false)
      setSearchMode(true)
      if (query && !answered) search.onSearch(query)
      return
    }
    if (event.key === 'Enter' && query && empty && !searching) {
      event.preventDefault()
      setSearchMode(true)
      search.onSearch(query)
    }
  }

  const placeholder = searchMode && search ? search.label : label
  return (
    <Autocomplete.Root
      items={visible}
      filter={null}
      value={value}
      onValueChange={setValue}
      inline
      open
      autoHighlight='always'
      itemToStringValue={(item) => item.label}
    >
      <div className={styles.field}>
        <Icon name='I089' />
        <Autocomplete.Input
          ref={queryEdges}
          aria-label={label}
          placeholder={`${placeholder}…`}
          onKeyDown={onKeyDown}
        />
      </div>
      {(!searchMode || answered) && (
        <Autocomplete.Empty className={styles.empty}>
          {searching
            ? 'Searching…'
            : answered && search?.status === 'error'
              ? 'Search couldn’t run'
              : (answered && search?.emptyLabel) || 'No matching results'}
        </Autocomplete.Empty>
      )}
      <Autocomplete.List
        ref={scrollEdges}
        aria-label='Search results'
        aria-busy={searching || undefined}
        className={styles.results}
      >
        {(group: EntryGroup) => (
          <Autocomplete.Group key={group.key} items={group.items} className={styles.group}>
            {group.label && (
              <Autocomplete.GroupLabel className={popup.heading}>
                {group.label}
              </Autocomplete.GroupLabel>
            )}
            <Autocomplete.Collection>
              {(entry: Entry) =>
                entry.kind === 'command' ? (
                  <Autocomplete.Item
                    key={entry.id}
                    value={entry}
                    className={popup.item}
                    onClick={() => onSelect(entry.command.value)}
                  >
                    {entry.command.icon && <Icon name={entry.command.icon} />}
                    <span className={popup.label}>
                      <OverflowText text={entry.label} />
                    </span>
                  </Autocomplete.Item>
                ) : (
                  <Autocomplete.Item
                    key={entry.id}
                    value={entry}
                    className={styles.result}
                    onClick={() => search?.onOpen(entry.result)}
                  >
                    <Icon name='I041' />
                    <span className={popup.label}>
                      <OverflowText text={entry.label} />
                    </span>
                    <span className={styles.resultActions}>
                      {entry.result.actions.map((action) => (
                        <Button
                          key={action.id}
                          size='sm'
                          iconLeft={action.icon}
                          label={action.label}
                          onClick={(event) => {
                            event.stopPropagation()
                            action.onSelect()
                          }}
                        />
                      ))}
                    </span>
                  </Autocomplete.Item>
                )
              }
            </Autocomplete.Collection>
          </Autocomplete.Group>
        )}
      </Autocomplete.List>
      <footer className={styles.footer}>
        <span className={styles.hint}>
          <kbd>↑↓</kbd> Navigate
        </span>
        <span className={styles.hint}>
          <kbd>↵</kbd> {empty && search && query ? 'Search' : 'Select'}
        </span>
        {search && (
          <span className={styles.hint}>
            <kbd>tab</kbd> {searchMode ? 'Go to' : 'Search'}
          </span>
        )}
        <span className={styles.hint}>
          <kbd>esc</kbd> Close
        </span>
      </footer>
    </Autocomplete.Root>
  )
}
