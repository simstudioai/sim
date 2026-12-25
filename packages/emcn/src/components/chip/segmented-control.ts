import { cva } from 'class-variance-authority'
import { cn } from '../../lib/cn'
import { chipVariants } from './chip'
import { chipBorderShadowRing, chipFilledFillTokens, chipGeometryClass } from './chrome'

/** Shared 30px chip geometry for segmented controls, including their inset. */
export const segmentedControlClass = cn(
  chipGeometryClass,
  chipFilledFillTokens,
  'inline-flex w-fit max-w-full [scrollbar-width:none] gap-0 overflow-x-auto p-0.5 max-md:pointer-coarse:min-h-12 [&::-webkit-scrollbar]:hidden'
)

const itemVariants = cva('h-full shrink-0 justify-center rounded-sm whitespace-nowrap', {
  variants: {
    active: {
      true: `bg-[var(--surface-raised)] text-[var(--text-body)] ${chipBorderShadowRing} hover-hover:bg-[var(--surface-raised)]`,
      false:
        'text-[var(--text-muted)] hover-hover:bg-transparent hover-hover:text-[var(--text-body)]',
    },
  },
  defaultVariants: { active: false },
})

/** The selected segment keeps its raised surface through hover and keyboard focus. */
export const segmentedControlItemVariants = ({
  active = false,
  ...props
}: Parameters<typeof itemVariants>[0] = {}) =>
  cn(chipVariants({ active }), itemVariants({ active, ...props }))
