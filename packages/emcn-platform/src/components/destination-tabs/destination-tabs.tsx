import { Button } from '@sim/emcn/button'
import { ScrollArea } from '@sim/emcn/scroll-area'
import listStyles from '@sim/emcn/tabs/tab-list.shared.module.css'
import styles from '#platform/components/destination-tabs/destination-tabs.module.css'
import { PageOverflow } from '#platform/components/page-column/page-column'

interface DestinationTabsProps {
  label: string
  destinations: readonly { label: string; href: string }[]
  currentHref: string
}

/**
 * Tabs that are pages (L365): each a default button linking to its destination, its label on the
 * text edge and its surface reaching past it.
 */
export function DestinationTabs({ label, destinations, currentHref }: DestinationTabsProps) {
  return (
    <nav aria-label={label} className={styles.destinations}>
      <PageOverflow>
        <ScrollArea label={label} axis='horizontal' hideScrollbar>
          <div className={listStyles.lane}>
            {destinations.map(({ label: text, href }) => (
              <Button key={href} href={href} selected={href === currentHref}>
                {text}
              </Button>
            ))}
          </div>
        </ScrollArea>
      </PageOverflow>
    </nav>
  )
}
