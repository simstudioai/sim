import type { MenuAction } from '@sim/emcn/menu'
import { toast } from '@/lib/toast/sink'

const absoluteHref = (href: string) => new URL(href, window.location.origin).href

export function openLinkInNewTab(href: string) {
  window.open(absoluteHref(href), '_blank', 'noopener,noreferrer')
}

/** Copies a link; `copiedNote` confirms the copy when the person needs to know who it works for. */
export async function copyLink(href: string, copiedNote?: string) {
  try {
    await navigator.clipboard.writeText(absoluteHref(href))
  } catch {
    toast.error('Failed to copy link')
    return
  }
  if (copiedNote) toast.success('Link copied', { description: copiedNote })
}

export function pinAction(isPinned: boolean, onToggle: () => void): MenuAction {
  return {
    id: 'pin',
    label: isPinned ? 'Unpin' : 'Pin',
    icon: isPinned ? 'unpin' : 'I131',
    onSelect: onToggle,
  }
}

export function openInNewTabAction(href: string): MenuAction {
  return {
    id: 'open-new-tab',
    label: 'Open in new tab',
    icon: 'I030',
    onSelect: () => openLinkInNewTab(href),
  }
}

export function copyLinkAction(href: string): MenuAction {
  return {
    id: 'copy-link',
    label: 'Copy link',
    icon: 'I006',
    onSelect: () => void copyLink(href),
  }
}

export function copyIdAction(id: string, label = 'Copy ID'): MenuAction {
  return {
    id: 'copy-id',
    label,
    icon: 'I006',
    onSelect: () => {
      void navigator.clipboard.writeText(id).catch(() => toast.error('Failed to copy ID'))
    },
  }
}

/** A form dialog's text field, trimmed. */
export function readFormText(values: FormData, name: string): string {
  const value = values.get(name)
  return typeof value === 'string' ? value.trim() : ''
}
