'use client'

import type { ReactNode } from 'react'
import { Tooltip } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { FILTER_SECTION_LABEL_CLASS } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options/resource-options'

interface ResourceFilterPanelProps {
  children: ReactNode
}

/** The filter content frame shared by resource lists and document chunks. */
export function ResourceFilterPanel({ children }: ResourceFilterPanelProps) {
  return <div className='flex w-60 flex-col gap-3 p-3'>{children}</div>
}

interface FilterTagOption<T extends string> {
  value: T
  label: string
}

/**
 * An applied multi-value filter's chip text, named by its {@link ResourceFilterSection}'s label:
 * `Section: label` for one value, `Section: N selected` for several.
 */
export function filterTagLabel<T extends string>(
  section: string,
  values: readonly T[],
  options: readonly FilterTagOption<T>[] | ((value: T) => string | undefined)
): string {
  if (values.length !== 1) return `${section}: ${formatCount(values.length)} selected`
  const [value] = values
  const label =
    typeof options === 'function'
      ? options(value)
      : options.find((option) => option.value === value)?.label
  return `${section}: ${label ?? '1 selected'}`
}

interface ResourceFilterSectionProps {
  label: string
  /** Why the section's control is disabled (its options failed to load), shown as its tooltip. */
  unavailableReason?: string
  children: ReactNode
}

export function ResourceFilterSection({
  label,
  unavailableReason,
  children,
}: ResourceFilterSectionProps) {
  return (
    <div className='flex flex-col gap-1.5'>
      <span className={FILTER_SECTION_LABEL_CLASS}>{label}</span>
      {unavailableReason ? (
        <Tooltip.Root>
          <Tooltip.Trigger asChild tabIndex={0}>
            <span className='flex [&>*]:pointer-events-none'>{children}</span>
          </Tooltip.Trigger>
          <Tooltip.Content>{unavailableReason}</Tooltip.Content>
        </Tooltip.Root>
      ) : (
        children
      )}
    </div>
  )
}
