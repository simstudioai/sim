import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/catalog/icon-geometry'
import { Section } from '@sim/emcn/section'

export interface RecentItem {
  id: string
  label: string
  /** A source without its own mark shows the globe (docs/platform-brief.md L315). */
  icon?: IconName
  /** An external link opens independently of the current workspace. */
  href?: string
}

interface RecentItemsProps {
  label: string
  title?: string
  /** Opens an item in place, such as the chat panel; without it an item follows its `href`. */
  onSelect?: (id: string) => void
  onRemove?: (id: string) => void
  /** With no items, a chip in the items' own style that adds a link takes the empty line's place. */
  onAdd?: () => void
  items: readonly RecentItem[]
}

/**
 * Recents (L311–317): a section whose items scroll horizontally as wrap buttons. Hovering an
 * item's icon turns it into the × that removes it.
 */
export function RecentItems({
  label,
  title = label,
  items,
  onSelect,
  onRemove,
  onAdd,
}: RecentItemsProps) {
  return (
    <Section label={title} layout='row' size='default' empty='No recent links'>
      {items.length === 0 && onAdd && (
        <Button iconLeft='I074' onClick={onAdd}>
          Add link
        </Button>
      )}
      {items.map((item) => (
        <Button
          key={item.id}
          iconLeft={item.icon ?? 'I041'}
          href={onSelect ? undefined : item.href}
          onClick={onSelect ? () => onSelect(item.id) : undefined}
          onRemove={onRemove && (() => onRemove(item.id))}
        >
          {item.label}
        </Button>
      ))}
    </Section>
  )
}
