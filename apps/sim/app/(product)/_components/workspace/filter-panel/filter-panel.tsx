'use client'

import { type ReactNode, useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { Popover } from '@sim/emcn/popover'
import { Select } from '@sim/emcn/select'
import styles from '@/app/(product)/_components/workspace/filter-panel/filter-panel.module.css'

interface FilterPanelProps {
  /** Names the panel for assistive technology, such as "Filter rows". */
  label: string
  /** The trigger's text: Filter, with how many rules apply once any do. */
  applied: number
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Adds an empty rule; absent where the one rule shown is all the filter has. */
  onAdd?: () => void
  /** Clears every rule; shown while any applies. */
  onClear: () => void
  /** The rules, each a `FilterPanelRule`; with none applied, one empty rule to start from. */
  children: ReactNode
}

/**
 * A workspace page's filter (docs/platform-brief.md L459–469): a quiet Filter button on the control
 * bar's leading edge that opens one panel of rules, "Where" and then each joined by and or or, every
 * rule a row of pickers with its × last, and Add filter and Clear all beneath them. Every rule's
 * pickers share lanes, so each sits under the one above.
 */
export function FilterPanel({
  label,
  applied,
  open,
  onOpenChange,
  onAdd,
  onClear,
  children,
}: FilterPanelProps) {
  const anchor = useRef<HTMLSpanElement>(null)
  return (
    <span ref={anchor} className={styles.anchor}>
      <Popover
        label={label}
        presentation='panel'
        anchor={anchor}
        open={open}
        onOpenChange={onOpenChange}
        trigger={{ label: applied > 0 ? `Filter · ${applied}` : 'Filter', iconLeft: 'filter' }}
      >
        <div className={styles.panel}>
          <ol className={styles.rules}>{children}</ol>
          <div className={styles.footer}>
            {onAdd && (
              <Button iconLeft='I074' onClick={onAdd}>
                Add filter
              </Button>
            )}
            {applied > 0 && (
              <Button iconLeft='I105' onClick={onClear}>
                Clear all
              </Button>
            )}
          </div>
        </div>
      </Popover>
    </span>
  )
}

type FilterJoin = 'and' | 'or'

const JOINS: readonly { value: FilterJoin; label: string }[] = [
  { value: 'and', label: 'and' },
  { value: 'or', label: 'or' },
]

interface FilterPanelRuleProps {
  /**
   * How the rule joins the ones before it: the first reads "Where"; a later one picks and or or,
   * or reads its one join where the filter has no other.
   */
  join: { first: true } | { first: false; value: FilterJoin; onChange?: (join: FilterJoin) => void }
  /** What the rule compares, such as a column or a tag. */
  field: ReactNode
  /** How it compares; nothing until the field is chosen. */
  operator: ReactNode
  /** What it compares with; nothing for an operator that takes no value, such as "is empty". */
  value: ReactNode
  onRemove: () => void
}

/** One rule of a `FilterPanel`: its join, field, operator and value in the panel's lanes, then ×. */
export function FilterPanelRule({ join, field, operator, value, onRemove }: FilterPanelRuleProps) {
  return (
    <li className={styles.rule}>
      <span className={styles.cell}>
        {join.first ? (
          <span className={styles.where} data-type='T043'>
            Where
          </span>
        ) : join.onChange ? (
          <Select label='Join' options={JOINS} value={join.value} onValueChange={join.onChange} />
        ) : (
          <span className={styles.where} data-type='T043'>
            {join.value}
          </span>
        )}
      </span>
      <span className={styles.cell}>{field}</span>
      <span className={styles.cell}>{operator}</span>
      <span className={styles.cell}>{value}</span>
      <Button label='Remove filter' iconLeft='I105' onClick={onRemove} />
    </li>
  )
}
