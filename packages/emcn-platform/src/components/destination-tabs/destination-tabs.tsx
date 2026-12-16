import { Button } from '@sim/emcn/button'
import { TabRow } from '@sim/emcn/tabs'
import listStyles from '@sim/emcn/tabs/tab-list.shared.module.css'
import styles from '#platform/components/destination-tabs/destination-tabs.module.css'

interface DestinationTabsProps {
  label: string
  destinations: readonly { label: string; href: string }[]
  currentHref: string
}

/**
 * Tabs that are pages (L365): each a default button linking to its destination, drawn in the same
 * `TabRow` as tabs over panels, so both sit on the text edge and overflow the same way.
 */
export function DestinationTabs({ label, destinations, currentHref }: DestinationTabsProps) {
  return (
    <nav aria-label={label} className={styles.destinations}>
      <TabRow label={label}>
        <div className={listStyles.lane}>
          {destinations.map(({ label: text, href }) => (
            <Button key={href} href={href} selected={href === currentHref}>
              {text}
            </Button>
          ))}
        </div>
      </TabRow>
    </nav>
  )
}
