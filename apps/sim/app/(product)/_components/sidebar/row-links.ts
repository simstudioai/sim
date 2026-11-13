import type { MenuAction } from '@sim/emcn/menu/action-menu'
import { copyLinkAction, openInNewTabAction } from '@/app/(product)/_lib/shared/row-links'

export function pinAction(
  item: { id: string; isPinned?: boolean },
  setPinned: (id: string, pinned: boolean) => void
): MenuAction {
  return {
    id: 'pin',
    label: item.isPinned ? 'Unpin' : 'Pin',
    icon: 'I131',
    onSelect: () => setPinned(item.id, !item.isPinned),
  }
}

/** Copy link, then Open in new tab, as every sidebar row menu lists them (docs/platform-brief.md L185–195). */
export function linkMenuActions(href: string): MenuAction[] {
  return [copyLinkAction(href), openInNewTabAction(href)]
}
