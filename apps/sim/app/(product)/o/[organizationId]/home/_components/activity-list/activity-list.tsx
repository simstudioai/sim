import { ActivityRow } from '@sim/emcn/activity-row'
import { Avatar } from '@sim/emcn/avatar'
import { EmptyState } from '@sim/emcn/empty-state'
import { ScrollArea } from '@sim/emcn/scroll-area'
import type { EmailItem } from '@/app/(product)/_lib/data/models/home'
import styles from '@/app/(product)/o/[organizationId]/home/_components/activity-list/activity-list.module.css'

interface EmailListProps {
  items: readonly EmailItem[]
  onOpen: (mail: EmailItem) => void
}

/** Selectable email rows with nothing on their right (docs/platform-brief.md L347–351). */
export function EmailList({ items, onOpen }: EmailListProps) {
  if (!items.length) return <EmptyState title='No email yet' />
  return (
    <div className={styles.viewport}>
      <ScrollArea label='Email messages'>
        <ul className={styles.entries}>
          {items.map((mail) => (
            <ActivityRow
              key={mail.id}
              leading={<Avatar size='inline' name={mail.sender} />}
              title={mail.sender}
              count={mail.count}
              detailLead={mail.subject}
              detail={mail.excerpt}
              onOpen={() => onOpen(mail)}
            />
          ))}
        </ul>
      </ScrollArea>
    </div>
  )
}
