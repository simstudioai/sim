'use client'

import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/icon'
import { ScrollArea } from '@sim/emcn/scroll-area'
import styles from '@/app/(product)/_components/workspace/filter-chips/filter-chips.module.css'

export interface FilterChip {
  id: string
  icon: IconName
  label: string
  /** Edits what the chip names: a rule opens its filter, a sort flips its direction. */
  onClick: () => void
  onRemove: () => void
}

interface FilterChipsProps {
  chips: readonly FilterChip[]
}

/**
 * A record's applied filters and sort as chips on its control bar's leading edge, scrolling
 * sideways with the shared edge fade when they outgrow it. Each is a button as tall as the bar's,
 * its × at its end as a chat panel tab's is.
 */
export function FilterChips({ chips }: FilterChipsProps) {
  if (chips.length === 0) return null
  return (
    <ScrollArea label='Applied filters and sort' axis='horizontal' hideScrollbar>
      <div className={styles.chips}>
        {chips.map((chip) => (
          <Button
            key={chip.id}
            width='wrap'
            iconLeft={chip.icon}
            onClick={chip.onClick}
            onRemove={chip.onRemove}
            removeAt='end'
          >
            {chip.label}
          </Button>
        ))}
      </div>
    </ScrollArea>
  )
}
