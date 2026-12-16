import type { ReactNode } from 'react'
import { Avatar } from '@sim/emcn/avatar'
import { TableLabel } from '@sim/emcn/data-display'
import { OverflowText } from '@sim/emcn/overflow-text'
import { Tooltip } from '@sim/emcn/tooltip'
import styles from '@/app/(product)/_components/people-cells/people-cells.module.css'

interface PersonCellProps {
  name: string
  image?: string
  /** Their email, read beneath the name where the table hides its email column. */
  detail?: string
}

/** A person in a people table: their avatar and name, as every roster on the Platform shows them. */
export function PersonCell({ name, image, detail }: PersonCellProps) {
  return (
    <TableLabel leading={<Avatar name={name} src={image} size='inline' />} compactDetail={detail}>
      {name}
    </TableLabel>
  )
}

interface DetailCellProps {
  text: string
  /** Why the value reads as it does, such as why a role is fixed, shown on hover. */
  reason?: string
}

/** A muted value in a people table, such as an email, a status or a role that cannot change. */
export function DetailCell({ text, reason }: DetailCellProps) {
  const cell = (
    <span className={styles.detail}>
      <OverflowText text={text}>{text}</OverflowText>
    </span>
  )
  return reason ? <Tooltip label={reason}>{cell}</Tooltip> : cell
}

interface RoleCellProps {
  /** The role picker: a `Menu` with `triggerSize='default'`. */
  children: ReactNode
}

/** Holds a role picker so its text sits on the column's text edge and its surface in the inset. */
export function RoleCell({ children }: RoleCellProps) {
  return <span className={styles.role}>{children}</span>
}
