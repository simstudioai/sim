import { cn } from '../../lib/cn'

interface FieldDividerProps extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * Adds the `subblock-divider` marker class so the workflow editor's CSS
   * (`globals.css` `:has()` rule) can hide the divider when adjacent subblocks
   * render empty content. Default `false` — only the workflow editor needs it.
   */
  subblockMarker?: boolean
}

/**
 * The gap between fields in form-style panels (the workflow editor's subblock
 * list, the table column/workflow sidebars). Fields are separated by space
 * alone, never a drawn line, so the panel chrome stays free of dashed rules.
 *
 * @example
 * ```tsx
 * <Field>...</Field>
 * <FieldDivider />
 * <Field>...</Field>
 * ```
 */
function FieldDivider({ className, subblockMarker = false, ...props }: FieldDividerProps) {
  return (
    <div
      aria-hidden='true'
      className={cn('shrink-0 pt-4 pb-[13px]', subblockMarker && 'subblock-divider', className)}
      {...props}
    />
  )
}

export { FieldDivider }
