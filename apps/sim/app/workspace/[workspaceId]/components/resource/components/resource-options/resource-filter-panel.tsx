'use client'

import type { ReactNode } from 'react'
import { Tooltip } from '@sim/emcn'
import { FILTER_SECTION_LABEL_CLASS } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options/resource-options'

interface ResourceFilterPanelProps {
  children: ReactNode
}

/** The filter content frame shared by resource lists and document chunks. */
export function ResourceFilterPanel({ children }: ResourceFilterPanelProps) {
  return <div className='flex w-[240px] flex-col gap-3 p-3'>{children}</div>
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
