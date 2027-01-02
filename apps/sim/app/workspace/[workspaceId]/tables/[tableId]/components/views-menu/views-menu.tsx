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
} from '@sim/emcn'
import { Check, Pin, Plus } from '@sim/emcn/icons'
import type { TableViewWire } from '@/lib/api/contracts/tables'
import {
  deleteAction,
  disabledBy,
  renameAction,
} from '@/app/workspace/[workspaceId]/components/row-actions'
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
  onDelete: (viewId: string) => Promise<void>
  /** Starts a blank view — named first, configured after. */
  onNewView: () => void
  /** Whether the viewer's role can edit: read-only members can switch views but not modify them. */
  canEdit: boolean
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
    className={cn(chipVariants({ edge: 'start', trailing: true }), 'max-w-55')}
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
}: ViewsMenuProps) {
  const [open, setOpen] = useState(false)
  // Kept through the close animation so the title still names the view.
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const { activeView, defaultView } = resolveTableViewSelection(views, activeViewId)
  const hasDefaultView = defaultView !== null
  const label = activeView?.name ?? ALL_ROWS_VIEW_LABEL

  const runAndClose = (action: () => void) => {
    setOpen(false)
    action()
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type='button'
          aria-label='Views'
          className={cn(chipVariants({ edge: 'start', trailing: true }), 'max-w-55')}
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
                      },
                      renameAction(() => runAndClose(() => onRename(view.id))),
                      deleteAction(
                        () =>
                          runAndClose(() => {
                            setDeleteTarget({ id: view.id, name: view.name })
                            setDeleteOpen(true)
                          }),
                        disabledBy(view.isDefault ? 'Default view cannot be deleted' : undefined)
                      ),
                    ]
                  : undefined
              }
            />
          ))}
        </div>
        {canEdit && (
          <>
            <PopoverDivider />
            <PopoverItem onClick={() => runAndClose(onNewView)}>
              <NewViewLabel />
            </PopoverItem>
          </>
        )}
      </PopoverContent>
      <ChipConfirmModal
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${deleteTarget?.name ?? 'view'}`}
        text='This cannot be undone'
        confirm={{
          label: 'Delete',
          pendingLabel: 'Deleting…',
          onClick: () => (deleteTarget ? onDelete(deleteTarget.id) : undefined),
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
 * One row: a full-width select target, with the view's `⋯` at its end for an editor (ArrowRight
 * opens it from the keyboard). The default view's pin holds that slot at rest and gives way to the
 * `⋯` on hover, focus or the keyboard highlight.
 */
function ViewRow({ label, isActive, isDefault = false, onSelect, actions }: ViewRowProps) {
  const pin = isDefault ? (
    <Pin className='size-3.5 fill-current text-[var(--text-icon)]' />
  ) : undefined
  return (
    <div className={cn(rowActionsGroupClass, 'relative flex items-center')}>
      <PopoverItem
        role='menuitemradio'
        aria-checked={isActive}
        onClick={onSelect}
        className='flex-1 pr-8'
      >
        <span className='flex size-3.5 shrink-0 items-center justify-center'>
          {isActive && <Check className='size-3.5 text-[var(--text-icon)]' />}
        </span>
        <OverflowText label={label} className='flex-1 text-left' />
        {isDefault && <span className='sr-only'>(default)</span>}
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
