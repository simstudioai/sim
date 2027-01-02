import type { ComponentPropsWithRef } from 'react'
import { chipVariants, cn } from '@sim/emcn'
import {
  INLINE_RENAME_INPUT_CLASS,
  useRenameFocusReturn,
} from '@/app/workspace/[workspaceId]/components/inline-rename-input'

interface SidebarRenameInputProps extends Omit<
  ComponentPropsWithRef<'input'>,
  'children' | 'type' | 'disabled' | 'readOnly'
> {
  /**
   * The rename is being saved: the field turns read-only and busy but keeps focus, so a refused
   * save leaves the person in the field and a finished one hands focus back to the row.
   */
  saving?: boolean
}

/**
 * The sidebar's bare rename field. Keys and clicks stay inside it, so typing or clicking never
 * reaches the row or link it sits in. When Enter or Escape ends the rename, focus goes back to the
 * row carrying the same `data-item-id` as the one the field sat in, as resource rows do.
 */
export function SidebarRenameInput({
  className,
  saving = false,
  onKeyDown,
  onClick,
  ...props
}: SidebarRenameInputProps) {
  const rememberReturnRow = useRenameFocusReturn('data-item-id')

  return (
    <input
      type='text'
      className={cn(INLINE_RENAME_INPUT_CLASS, className)}
      maxLength={100}
      autoComplete='off'
      autoCorrect='off'
      autoCapitalize='off'
      spellCheck={false}
      readOnly={saving}
      aria-busy={saving}
      {...props}
      onKeyDown={(event) => {
        event.stopPropagation()
        rememberReturnRow(event)
        onKeyDown?.(event)
      }}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClick?.(event)
      }}
    />
  )
}

interface SidebarRenameRowProps extends Omit<SidebarRenameInputProps, 'className'> {
  /** The id of the row this field stands in for; the row rendered back in its place takes focus. */
  itemId: string
}

/**
 * A text field drawn as the existing sidebar row instead of a form field, for inline renaming.
 */
export function SidebarRenameRow({ itemId, ...props }: SidebarRenameRowProps) {
  return (
    <div data-item-id={itemId} className={chipVariants({ active: true, fullWidth: true })}>
      <SidebarRenameInput {...props} />
    </div>
  )
}
