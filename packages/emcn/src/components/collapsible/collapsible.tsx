import type { ReactNode } from 'react'
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible'
import styles from '#emcn/components/collapsible/collapsible.module.css'
import { Icon } from '#emcn/components/icon/icon'

type CollapsibleProps = {
  label: string
  initiallyOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
} & (
  | {
      variant?: 'section'
      actions?: ReactNode
      introduction?: never
      /** Keeps the chevron shown, for a trigger that reads as plain text without it. */
      chevron?: boolean
    }
  | { variant: 'activity'; introduction?: ReactNode; actions?: never; chevron?: never }
)

export function Collapsible({
  label,
  initiallyOpen,
  open,
  onOpenChange,
  variant = 'section',
  actions,
  introduction,
  chevron,
  children,
}: CollapsibleProps) {
  const title = (
    <>
      {label}
      <span className={styles.collapsed}>
        <Icon name='I090' />
      </span>
      <span className={styles.expanded}>
        <Icon name='I051' />
      </span>
    </>
  )
  if (variant === 'activity')
    return (
      <BaseCollapsible.Root
        className={styles.activity}
        defaultOpen={initiallyOpen}
        open={open}
        onOpenChange={onOpenChange}
      >
        <BaseCollapsible.Trigger className={styles.summary}>{title}</BaseCollapsible.Trigger>
        {introduction}
        <BaseCollapsible.Panel>{children}</BaseCollapsible.Panel>
      </BaseCollapsible.Root>
    )
  const disclosure = (
    <details
      className={styles.disclosure}
      data-chevron={chevron || undefined}
      open={open ?? initiallyOpen}
    >
      <summary
        className={styles.summary}
        onClick={
          onOpenChange &&
          ((event) => {
            event.preventDefault()
            onOpenChange(!open)
          })
        }
      >
        {title}
      </summary>
      {children}
    </details>
  )
  if (!actions) return disclosure
  return (
    <section className={styles.collection} aria-label={label}>
      {disclosure}
      {actions && <div className={styles.collectionActions}>{actions}</div>}
    </section>
  )
}
