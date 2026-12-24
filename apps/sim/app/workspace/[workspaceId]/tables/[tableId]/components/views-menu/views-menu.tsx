'use client'

import { memo, useState } from 'react'
import {
  ChipChevronDown,
  ChipConfirmModal,
  chipContentLabelClass,
  chipVariants,
  cn,
  type MenuAction,
  OverflowText,
  Popover,
  POPOVER_ANIMATION_CLASSES,
  PopoverContent,
  PopoverDivider,
  PopoverItem,
  PopoverSection,
  PopoverTrigger,
  RowActions,
  rowActionsGroupClass,
  RowActionsMenu,
  Tooltip,
} from '@sim/emcn'
import { Check, Pin, Plus } from '@sim/emcn/icons'
import type { TableViewWire } from '@/lib/api/contracts/tables'
import { deleteAction, renameAction } from '@/app/workspace/[workspaceId]/components/row-actions'
import { resolveTableViewSelection } from '@/app/workspace/[workspaceId]/tables/[tableId]/view-state'

/** Legacy label for tables that do not yet have a persisted default view. */
const ALL_ROWS_VIEW_LABEL = 'All'

interface ViewsMenuProps {
  views: TableViewWire[]
  /** `null` selects the legacy "All" state while a table awaits backfill. */
  activeViewId: string | null
  onSelect: (viewId: string | null) => void
  onRename: (viewId: string) => void
  onSetDefault: (viewId: string) => void
  onDelete: (viewId: string) => void
  /** Starts a blank view — named first, configured after. */
  onNewView: () => void
  /** Whether the viewer's role can edit: read-only members can switch views but not modify them. */
  canEdit: boolean
  /** Why editing is paused (the connection is down): the view commands stay, disabled with it. */
  editPausedReason?: string
}

/**
 * The Views chip while the table's views are still being read: disabled, in the same slot and
 * shape, so Filter, Sort and Columns don't shift right when the menu lands.
 */
export const VIEWS_MENU_PLACEHOLDER = (
  <button
    type='button'
    disabled
    aria-label='Views'
    className={cn(chipVariants({ edge: 'start' }), 'max-w-55')}
  >
    <span className={cn('flex-1', chipContentLabelClass)}>{ALL_ROWS_VIEW_LABEL}</span>
    <ChipChevronDown />
  </button>
)

/**
 * View switcher for the table options bar. Carries the active view's name, or resolves an absent
 * selection to the persisted default while the URL catches up. Opens on click like every menu;
 * each view's commands sit in its row's `⋯`, and the default view wears a pin.
 */
export const ViewsMenu = memo(function ViewsMenu({
  views,
  activeViewId,
  onSelect,
  onRename,
  onSetDefault,
  onDelete,
  onNewView,
  canEdit,
  editPausedReason,
}: ViewsMenuProps) {
  const [open, setOpen] = useState(false)
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null)

  const { activeView, defaultView } = resolveTableViewSelection(views, activeViewId)
  const hasDefaultView = defaultView !== null
  const label = activeView?.name ?? ALL_ROWS_VIEW_LABEL

  const runAndClose = (action: () => void) => {
    setOpen(false)
    action()
  }

  const paused = editPausedReason ? { disabled: true, disabledReason: editPausedReason } : undefined

  return (
    <Popover size='md' open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label='Views'
          className={cn(chipVariants({ edge: 'start' }), 'max-w-55')}
        >
          <OverflowText
            label={label}
            className={cn('flex-1', chipContentLabelClass)}
            focusTarget='nearest-interactive'
          />
          <ChipChevronDown />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side='bottom'
        align='start'
        sideOffset={6}
        minWidth={240}
        maxWidth={320}
        maxHeight={420}
        border
        className={POPOVER_ANIMATION_CLASSES}
      >
        <PopoverSection>Views</PopoverSection>
        <div className='flex flex-col gap-0.5'>
          {!hasDefaultView && (
            <ViewRow
              label={ALL_ROWS_VIEW_LABEL}
              isActive={activeViewId === null}
              onSelect={() => runAndClose(() => onSelect(null))}
            />
          )}
          {views.map((view) => (
            <ViewRow
              key={view.id}
              label={view.name}
              isActive={view.id === activeViewId}
              isDefault={view.isDefault}
              onSelect={() => runAndClose(() => onSelect(view.id))}
              actions={
                canEdit
                  ? [
                      !view.isDefault && {
                        id: 'set-default',
                        label: 'Set as default',
                        icon: Pin,
                        onSelect: () => onSetDefault(view.id),
                        ...paused,
                      },
                      renameAction(() => runAndClose(() => onRename(view.id)), paused),
                      deleteAction(() => runAndClose(() => setDeleteTargetId(view.id)), {
                        disabled: Boolean(editPausedReason) || view.isDefault,
                        disabledReason:
                          editPausedReason ??
                          (view.isDefault ? 'Default view cannot be deleted' : undefined),
                      }),
                    ]
                  : undefined
              }
            />
          ))}
        </div>
        {canEdit && (
          <>
            <PopoverDivider />
            {editPausedReason ? (
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <span className='block'>
                    <PopoverItem disabled>
                      <NewViewLabel />
                    </PopoverItem>
                  </span>
                </Tooltip.Trigger>
                <Tooltip.Content>{editPausedReason}</Tooltip.Content>
              </Tooltip.Root>
            ) : (
              <PopoverItem onClick={() => runAndClose(onNewView)}>
                <NewViewLabel />
              </PopoverItem>
            )}
          </>
        )}
      </PopoverContent>
      <ChipConfirmModal
        open={deleteTargetId !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTargetId(null)
        }}
        title='Delete view'
        text={[
          { text: views.find((view) => view.id === deleteTargetId)?.name ?? '', bold: true },
          ' is deleted. This cannot be undone',
        ]}
        confirm={{
          label: 'Delete',
          onClick: () => {
            if (!deleteTargetId) return
            onDelete(deleteTargetId)
            setDeleteTargetId(null)
          },
        }}
      />
    </Popover>
  )
})

function NewViewLabel() {
  return (
    <>
      <span className='flex size-3.5 shrink-0 items-center justify-center'>
        <Plus className='size-3.5 text-[var(--text-icon)]' />
      </span>
      <OverflowText label='New view' className='flex-1 text-left' />
    </>
  )
}

interface ViewRowProps {
  label: string
  isActive: boolean
  isDefault?: boolean
  onSelect: () => void
  actions?: readonly (MenuAction | false)[]
}

/**
 * One row: a full-width select target, with the view's `⋯` at its end for an editor. The default
 * view's pin holds that slot at rest and gives way to the `⋯` on hover or focus.
 */
function ViewRow({ label, isActive, isDefault = false, onSelect, actions }: ViewRowProps) {
  const pin = isDefault ? (
    <Pin className='size-3.5 fill-current text-[var(--text-icon)]' aria-label='Default view' />
  ) : undefined
  return (
    <div className={cn(rowActionsGroupClass, 'relative flex items-center')}>
      <PopoverItem active={isActive} onClick={onSelect} className='flex-1 pr-8'>
        <span className='flex size-3.5 shrink-0 items-center justify-center'>
          {isActive && <Check className='size-3.5 text-[var(--text-icon)]' />}
        </span>
        <OverflowText label={label} className='flex-1 text-left' />
      </PopoverItem>
      {actions ? (
        <RowActions indicator={pin} className='pointer-events-auto absolute right-1'>
          <RowActionsMenu label={`Actions for ${label}`} actions={actions} />
        </RowActions>
      ) : (
        pin && (
          <span className='pointer-events-none absolute right-1 flex size-6 items-center justify-center'>
            {pin}
          </span>
        )
      )}
    </div>
  )
}
