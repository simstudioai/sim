'use client'

import { Fragment, type ReactNode, useRef } from 'react'
import { Combobox } from '@base-ui/react/combobox'
import { Icon, type IconName } from '#emcn/components/icon/icon'
import popup from '#emcn/components/menu/popup.shared.module.css'
import { PopupCommand, PopupFailure, PopupLoading } from '#emcn/components/menu/popup-status'
import { OverflowText } from '#emcn/components/overflow-text/overflow-text'
import picker from '#emcn/components/picker/picker.module.css'
import { type LoadMoreState, useLoadMore } from '#emcn/components/scroll-area/use-load-more'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'
import { MenuSearchField } from '#emcn/components/search-field/menu-search-field'
import { Tooltip } from '#emcn/components/tooltip/tooltip'
import { registry } from '#emcn/styles/registry'

export type PickerOption =
  | string
  | {
      value: string
      label: string
      leading?: ReactNode
      /** Starts a section, as a menu's rows do: the ways to add one after the ones there are. */
      separatorBefore?: boolean
      disabled?: boolean
      disabledReason?: string
    }

/** Hand searching to the caller: `options` becomes the current server result, unfiltered. */
export interface PickerServerSearch extends LoadMoreState {
  query: string
  /** `reason` tells an edit from the picker restoring its text as it opens or closes. */
  onQueryChange: (query: string, details: { reason: string }) => void
  /** Replaces "No matches", for a list that may hold more than it has loaded. */
  emptyMessage?: string
  /**
   * Also offers what is typed as a value of its own, in a section under the results, once it names
   * none of them: an id or a key the list cannot show.
   */
  typed?: boolean
  /** A command under the list, such as Select all or a way to reach what paging has not. */
  command?: { label: string; icon: IconName; disabled?: boolean; onSelect: () => void }
  /** A line under the list, such as one that says the list is partial. */
  note?: string
}

export const optionKeys = {
  getValue: (option: PickerOption) => (typeof option === 'string' ? option : option.value),
  getLabel: (option: PickerOption) => (typeof option === 'string' ? option : option.label),
}

/**
 * The text a picker offers as a value of its own, or nothing where the list already names it. It
 * joins the picker's items after its options, so the keyboard reaches it as it does them.
 */
export function typedValue(options: readonly PickerOption[], search?: PickerServerSearch) {
  const text = search?.typed ? search.query.trim() : ''
  if (!text) return undefined
  const named = options.some(
    (option) => optionKeys.getValue(option) === text || optionKeys.getLabel(option) === text
  )
  return named ? undefined : text
}

interface SearchPopupProps {
  label: string
  searchLabel: string
  container: HTMLElement
  search?: PickerServerSearch
  /** The picker's `typedValue`, drawn in a section of its own after the options. */
  typed?: string
  /** Whether options stand above `typed`, for the line between them. */
  hasOptions: boolean
  /** Size the popup for its rows instead of matching its trigger's width. */
  detached?: boolean
  children?: ReactNode
}

/** The floating part of a searchable picker. Must sit inside a `Combobox.Root`. */
export function SearchPopup({
  label,
  searchLabel,
  container,
  search,
  typed,
  hasOptions,
  detached,
  children,
}: SearchPopupProps) {
  const input = useRef<HTMLInputElement>(null)
  const sentinel = useLoadMore(search ?? {})
  const retry = search?.onRetry ?? search?.onLoadMore
  const queryEdges = useScrollEdges('horizontal', { viewport: input })
  const scrollRef = useScrollEdges<HTMLDivElement>()
  return (
    <Combobox.Portal container={container}>
      <Combobox.Positioner
        align='start'
        positionMethod='fixed'
        sideOffset={registry.offsetPopup}
        className={detached ? `${popup.positioner} ${picker.detachedPopup}` : popup.anchorWidth}
      >
        <Combobox.Popup
          className={detached ? picker.detachedSurface : popup.popup}
          data-material='floating'
          data-elevation='menu'
          aria-label={label}
          initialFocus={input}
        >
          <MenuSearchField
            input={
              <Combobox.Input ref={queryEdges} aria-label={searchLabel} placeholder={searchLabel} />
            }
          />
          <Combobox.Empty className={picker.empty} data-type='T043'>
            {search?.loading || search?.error ? null : (search?.emptyMessage ?? 'No matches')}
          </Combobox.Empty>
          <Combobox.List ref={scrollRef} aria-label={label} className={popup.list}>
            <Combobox.Collection>
              {(option: PickerOption) => {
                if (option === typed) return null
                const disabled = typeof option === 'string' ? undefined : option.disabled
                const reason = typeof option === 'string' ? undefined : option.disabledReason
                const item = (
                  <Combobox.Item
                    value={optionKeys.getValue(option)}
                    disabled={disabled}
                    className={popup.item}
                    data-type='T043'
                  >
                    {typeof option !== 'string' && option.leading}
                    <span className={popup.label}>
                      <OverflowText text={optionKeys.getLabel(option)} />
                    </span>
                    <Combobox.ItemIndicator className={popup.indicator}>
                      <Icon name='I072' />
                    </Combobox.ItemIndicator>
                  </Combobox.Item>
                )
                return (
                  <Fragment key={optionKeys.getValue(option)}>
                    {typeof option !== 'string' && option.separatorBefore && (
                      <Combobox.Separator className={popup.separator} />
                    )}
                    {disabled && reason ? <Tooltip label={reason}>{item}</Tooltip> : item}
                  </Fragment>
                )
              }}
            </Combobox.Collection>
            <div ref={sentinel} aria-hidden='true' />
            {search?.error ? (
              <PopupFailure
                message={search.error}
                retry={retry && <PopupCommand icon='I065' label='Retry' onSelect={retry} />}
              />
            ) : (
              search?.loading && <PopupLoading />
            )}
            {typed && (
              <>
                {(hasOptions || search?.loading || search?.error) && (
                  <Combobox.Separator className={popup.separator} />
                )}
                <Combobox.Item value={typed} className={popup.item} data-type='T043'>
                  <Icon name='I036' />
                  <span className={popup.label}>
                    <OverflowText text={`Use “${typed}”`} />
                  </span>
                </Combobox.Item>
              </>
            )}
            {search?.note && <div className={popup.heading}>{search.note}</div>}
          </Combobox.List>
          {search?.command && (
            <>
              <Combobox.Separator className={popup.separator} />
              <PopupCommand
                icon={search.command.icon}
                label={search.command.label}
                disabled={search.command.disabled}
                onSelect={search.command.onSelect}
              />
            </>
          )}
          {children}
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  )
}
