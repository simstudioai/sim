'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Checkbox } from '@sim/emcn/checkbox'
import styles from '@/app/(product)/_components/workspace/settings/sections/forks/fork-checkbox-tree.module.css'

/** A selectable item, or a group of them when it has `children`. */
export interface CheckboxTreeNode {
  id: string
  label: string
  children?: readonly CheckboxTreeNode[]
}

function leafIds(node: CheckboxTreeNode): string[] {
  return node.children ? node.children.flatMap(leafIds) : [node.id]
}

interface CheckboxTreeProps {
  nodes: readonly CheckboxTreeNode[]
  isSelected: (id: string) => boolean
  /** Toggles every given item at once: one item, or a whole group. */
  onToggle: (ids: string[], checked: boolean) => void
  /** Whether groups open expanded. */
  initiallyExpanded?: boolean
  disabled?: boolean
}

/**
 * Items to choose, nested in groups. Every row is one line: a group's chevron, the checkbox and its
 * label, then a group's chosen count. A group's checkbox chooses its whole subtree and shows mixed
 * while only part of it is chosen. Once any group is present, every row keeps the chevron's column,
 * so checkboxes line up level by level. The fork picker's resource kinds, the sync copy selection,
 * file folders and the synced workflows tree share it.
 */
export function CheckboxTree(props: CheckboxTreeProps) {
  const grouped = props.nodes.some((node) => node.children)
  return <TreeLevel nodes={props.nodes} tree={props} grouped={grouped} />
}

function TreeLevel({
  nodes,
  tree,
  grouped,
}: {
  nodes: readonly CheckboxTreeNode[]
  tree: CheckboxTreeProps
  grouped: boolean
}) {
  return (
    <ul className={styles.level}>
      {nodes.map((node) => (
        <TreeItem key={node.id} node={node} tree={tree} grouped={grouped} />
      ))}
    </ul>
  )
}

function TreeItem({
  node,
  tree,
  grouped,
}: {
  node: CheckboxTreeNode
  tree: CheckboxTreeProps
  grouped: boolean
}) {
  const [expanded, setExpanded] = useState(tree.initiallyExpanded ?? false)
  const { isSelected, onToggle, disabled } = tree
  if (!node.children) {
    return (
      <li className={styles.item}>
        <div className={styles.row}>
          {grouped && <span className={styles.twistie} />}
          <Checkbox
            label={node.label}
            checked={isSelected(node.id)}
            disabled={disabled}
            onCheckedChange={(checked) => onToggle([node.id], checked)}
          />
        </div>
      </li>
    )
  }
  const ids = leafIds(node)
  const selected = ids.filter(isSelected).length
  const all = selected === ids.length
  return (
    <li className={styles.item}>
      <div className={styles.row}>
        <Button
          size='sm'
          iconLeft={expanded ? 'I051' : 'I032'}
          label={`${expanded ? 'Collapse' : 'Expand'} ${node.label}`}
          onClick={() => setExpanded((value) => !value)}
        />
        <Checkbox
          label={node.label}
          checked={all}
          indeterminate={selected > 0 && !all}
          disabled={disabled}
          onCheckedChange={() => onToggle(ids, !all)}
        />
        <span className={styles.count} data-type='T043'>
          {`${selected}/${ids.length}`}
        </span>
      </div>
      {expanded && (
        <div className={styles.children}>
          <TreeLevel nodes={node.children} tree={tree} grouped />
        </div>
      )}
    </li>
  )
}
