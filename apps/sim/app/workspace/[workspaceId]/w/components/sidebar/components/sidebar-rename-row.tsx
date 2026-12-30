import type { ComponentPropsWithRef } from 'react'
import { chipVariants, cn } from '@sim/emcn'
import { INLINE_RENAME_INPUT_CLASS } from '@/app/workspace/[workspaceId]/components/inline-rename-input'

type SidebarRenameInputProps = Omit<ComponentPropsWithRef<'input'>, 'children' | 'type'>

/**
 * The sidebar's bare rename field. Keys and clicks stay inside it, so typing or clicking never
 * reaches the row or link it sits in.
 */
export function SidebarRenameInput({
  className,
  onKeyDown,
  onClick,
  ...props
}: SidebarRenameInputProps) {
  return (
    <input
      type='text'
      className={cn(INLINE_RENAME_INPUT_CLASS, className)}
      maxLength={100}
      autoComplete='off'
      autoCorrect='off'
      autoCapitalize='off'
      spellCheck={false}
      {...props}
      onKeyDown={(event) => {
        event.stopPropagation()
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

/**
 * A text field drawn as the existing sidebar row instead of a form field, for inline renaming.
 */
export function SidebarRenameRow(props: Omit<SidebarRenameInputProps, 'className'>) {
  return (
    <div className={chipVariants({ active: true, fullWidth: true })}>
      <SidebarRenameInput {...props} />
    </div>
  )
}
