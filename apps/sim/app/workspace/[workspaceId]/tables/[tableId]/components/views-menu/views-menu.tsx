'use client'

import { memo, useEffect, useRef, useState } from 'react'
import {
  Button,
  ChipChevronDown,
  ChipConfirmModal,
  chipContentLabelClass,
  chipVariants,
  cn,
  OverflowText,
  Popover,
  POPOVER_ANIMATION_CLASSES,
  PopoverAnchor,
  PopoverContent,
  PopoverDivider,
  PopoverItem,
  PopoverSection,
  Tooltip,
} from '@sim/emcn'
import { Check, Pencil, Pin, Plus, Trash } from '@sim/emcn/icons'
import type { TableViewWire } from '@/lib/api/contracts/tables'
import { resolveTableViewSelection } from '@/app/workspace/[workspaceId]/tables/[tableId]/view-state'

/** Legacy label for tables that do not yet have a persisted default view. */
const ALL_ROWS_VIEW_LABEL = 'All'

/** Matches the breadcrumb location popover's hover-intent grace period. */
const POPOVER_CLOSE_DELAY_MS = 120

/** Rendered width of one action button (`size='icon-sm'`, 24px) plus its `gap-0.5`.
 *  The row reserves `actionCount` of these, so keep it in step with the button
 *  classes below — the overlay is absolutely positioned and can't size the spacer. */
const VIEW_ACTION_SLOT_PX = 26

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
 * View switcher for the table options bar. Carries the active view's name, or
 * resolves an absent selection to the persisted default while the URL catches up.
 *
 * Opens on hover-intent like the header's breadcrumb location popover, so the
 * list of views is discoverable without a click.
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
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const { activeView, defaultView } = resolveTableViewSelection(views, activeViewId)
  const hasDefaultView = defaultView !== null
  const label = activeView?.name ?? ALL_ROWS_VIEW_LABEL

  const cancelScheduledClose = () => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current)
      closeTimeoutRef.current = null
    }
  }

  const openPopover = () => {
    cancelScheduledClose()
    setOpen(true)
  }

  const scheduleClose = () => {
    cancelScheduledClose()
    closeTimeoutRef.current = setTimeout(() => {
      setOpen(false)
      closeTimeoutRef.current = null
    }, POPOVER_CLOSE_DELAY_MS)
  }

  /** Closes up front so the popover plays its exit animation instead of snapping
   *  away when a selection re-renders the bar. */
  const runAndClose = (action: () => void) => {
    cancelScheduledClose()
    setOpen(false)
    action()
  }

  useEffect(() => {
    return () => {
      if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current)
    }
  }, [])

  return (
    <Popover size='md' open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <button
          type='button'
          aria-label='Views'
          onClick={openPopover}
          onFocus={openPopover}
          onBlur={scheduleClose}
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') openPopover()
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') scheduleClose()
          }}
          className={cn(chipVariants({ edge: 'start' }), 'max-w-55')}
        >
          <OverflowText
            label={label}
            className={cn('flex-1', chipContentLabelClass)}
            focusTarget='nearest-interactive'
          />
          <ChipChevronDown />
        </button>
      </PopoverAnchor>
      <PopoverContent
        side='bottom'
        align='start'
        sideOffset={6}
        minWidth={240}
        maxWidth={320}
        maxHeight={420}
        border
        className={POPOVER_ANIMATION_CLASSES}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') openPopover()
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') scheduleClose()
        }}
        onFocusCapture={cancelScheduledClose}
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
              onSelect={() => runAndClose(() => onSelect(view.id))}
              defaultState={{
                isDefault: view.isDefault,
                disabledReason: editPausedReason,
                onSetDefault:
                  canEdit && !view.isDefault
                    ? () => {
                        cancelScheduledClose()
                        onSetDefault(view.id)
                      }
                    : undefined,
              }}
              actions={
                canEdit
                  ? [
                      {
                        icon: Pencil,
                        label: 'Rename',
                        disabledReason: editPausedReason,
                        onClick: () => runAndClose(() => onRename(view.id)),
                      },
                      {
                        icon: Trash,
                        label: 'Delete',
                        disabledReason:
                          editPausedReason ??
                          (view.isDefault ? 'Default view cannot be deleted' : undefined),
                        onClick: () => runAndClose(() => setDeleteTargetId(view.id)),
                      },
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

interface ViewRowAction {
  icon: React.ElementType
  label: string
  onClick: () => void
  /** Renders the action inert and dimmed, with this text in its hover tooltip. */
  disabledReason?: string
}

interface ViewRowDefaultState {
  isDefault: boolean
  onSetDefault?: () => void
  /** Why setting the default is unavailable right now (editing paused). */
  disabledReason?: string
}

interface ViewRowProps {
  label: string
  isActive: boolean
  onSelect: () => void
  defaultState?: ViewRowDefaultState
  actions?: ViewRowAction[]
}

/**
 * One row: a full-width select target with the per-view actions laid out beside
 * the label rather than over it. The actions occupy real layout width (revealed
 * on hover via opacity, not `display`) so the name never reflows or sits
 * underneath them.
 */
function ViewRow({ label, isActive, onSelect, defaultState, actions }: ViewRowProps) {
  const actionCount = (actions?.length ?? 0) + (defaultState ? 1 : 0)

  return (
    <div className='group/view relative flex items-center'>
      <PopoverItem active={isActive} onClick={onSelect} className='flex-1'>
        <span className='flex size-3.5 shrink-0 items-center justify-center'>
          {isActive && <Check className='size-3.5 text-[var(--text-icon)]' />}
        </span>
        <OverflowText label={label} className='flex-1 text-left' />
        {actionCount > 0 && (
          <span
            aria-hidden
            className='shrink-0'
            style={{ width: actionCount * VIEW_ACTION_SLOT_PX }}
          />
        )}
      </PopoverItem>
      {actionCount > 0 && (
        <div className='pointer-events-none absolute right-1.5 flex items-center gap-0.5'>
          {actions?.map((action) => (
            <Button
              key={action.label}
              variant='quiet'
              size='icon-sm'
              aria-label={action.label}
              disabled={Boolean(action.disabledReason)}
              disabledReason={action.disabledReason}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                action.onClick()
              }}
              className='pointer-events-none opacity-0 transition-[background-color,color,opacity] group-focus-within/view:pointer-events-auto group-focus-within/view:opacity-100 group-hover/view:pointer-events-auto group-hover/view:opacity-100 aria-disabled:opacity-0 group-focus-within/view:aria-disabled:opacity-40 group-hover/view:aria-disabled:opacity-40'
            >
              <action.icon className='size-3.5' />
            </Button>
          ))}
          {defaultState && (
            <Button
              variant='quiet'
              size='icon-sm'
              aria-label={defaultState.isDefault ? 'Current default view' : 'Set as default'}
              disabled={!defaultState.onSetDefault || Boolean(defaultState.disabledReason)}
              disabledReason={
                defaultState.isDefault ? 'Current default view' : defaultState.disabledReason
              }
              // Hit-testable even when disabled, so a click never falls through to the row.
              className='pointer-events-auto disabled:pointer-events-auto'
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                defaultState.onSetDefault?.()
              }}
            >
              <Pin className={cn('size-3.5', defaultState.isDefault && 'fill-current')} />
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
