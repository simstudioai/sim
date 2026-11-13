'use client'

import { useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import type { MenuAction } from '@sim/emcn/menu/action-menu'
import { ConfirmDialog } from '@sim/emcn/modal/confirm-dialog'
import { Section } from '@sim/emcn/section'
import { FailureNotice } from '@sim/emcn/status'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { SidebarSortMenu } from '@/app/(product)/_components/sidebar/collection-order'
import { linkMenuActions, pinAction } from '@/app/(product)/_components/sidebar/row-links'
import styles from '@/app/(product)/_components/sidebar/sidebar.module.css'
import { useSidebarLayout } from '@/app/(product)/_components/sidebar/sidebar-layout'
import type { ShellActions, ShellChat } from '@/app/(product)/_lib/data/models/shell'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import type { ShellQueryStatus } from '@/app/(product)/_lib/shared/shell'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'

const CHAT_TITLE_MAX_LENGTH = 200

/** The options slot shows one state, in the brief's order: loading or unread, then pinned (L197). */
function chatIndicator(chat: ShellChat, isCurrent: boolean) {
  if (chat.isActive) return 'loading'
  if (chat.isUnread && !isCurrent) return 'unread'
  if (chat.isPinned) return 'pinned'
  return undefined
}

interface ChatsSectionProps {
  chats: readonly ShellChat[]
  status?: ShellQueryStatus
  activeChat?: string
  actions: ShellActions['chats']
  navigate: (href: string) => void
}

type ChatEdit = { kind: 'rename' | 'archive'; chat: ShellChat }

/**
 * The sidebar's Chats (docs/platform-brief.md L169, L185–197): every chat as a full-width button
 * with Pin, Rename, Mark unread, Copy link, Open in new tab and Archive behind its options.
 */
export function ChatsSection({ chats, status, activeChat, actions, navigate }: ChatsSectionProps) {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { chatsOpen, setChatsOpen, chatOrder, setChatOrder } = useSidebarLayout()
  const [editing, setEditing] = useState<ChatEdit | null>(null)
  const cancelPrefetch = useRef<(() => void) | null>(null)

  function options(chat: ShellChat, href: string): MenuAction[] {
    const { setPinned, setRead } = actions
    return [
      pinAction(chat, setPinned),
      {
        id: 'rename',
        label: 'Rename',
        icon: 'I036',
        onSelect: () => setEditing({ kind: 'rename', chat }),
      },
      ...(setRead
        ? [
            {
              id: 'read',
              label: chat.isUnread ? 'Mark read' : 'Mark unread',
              icon: chat.isUnread ? 'I072' : 'unread',
              onSelect: () => setRead(chat.id, Boolean(chat.isUnread)),
            } satisfies MenuAction,
          ]
        : []),
      ...linkMenuActions(href),
      {
        id: 'archive',
        destructive: true,
        label: 'Archive',
        icon: 'I061',
        separatorBefore: true,
        onSelect: () => setEditing({ kind: 'archive', chat }),
      },
    ]
  }

  async function archive(chat: ShellChat) {
    const { removedIds, failure } = await actions.remove([chat.id])
    if (chat.id === activeChat && removedIds.includes(chat.id))
      navigate(surfaceHref(scope, chat.mode === 'assistant' ? '/search' : '/home'))
    if (failure) throw new Error(failure)
  }

  return (
    <>
      <Section
        label='Chats'
        collapse={{ open: chatsOpen, onOpenChange: setChatsOpen }}
        empty='No chats yet'
        actions={<SidebarSortMenu section='chats' order={chatOrder} onChange={setChatOrder} />}
      >
        {status === 'error' ? (
          <FailureNotice message='Could not load chats' onRetry={actions.retry} />
        ) : (
          chats.map((item) => {
            const href = hrefFor(item.href ?? surfaceHref(scope, `/chat/${item.id}`))
            const isCurrent = activeChat === item.id
            return (
              <div
                key={item.id}
                className={styles.prefetch}
                onPointerEnter={() => {
                  if (!isCurrent) cancelPrefetch.current = actions.prefetch?.(item) ?? null
                }}
                onPointerLeave={() => cancelPrefetch.current?.()}
              >
                <Button
                  width='full'
                  href={href}
                  selected={isCurrent}
                  indicator={chatIndicator(item, isCurrent)}
                  options={() => options(item, href)}
                >
                  {item.title}
                </Button>
              </div>
            )
          })
        )}
      </Section>
      <RenameDialog
        target={
          editing?.kind === 'rename' ? { id: editing.chat.id, name: editing.chat.title } : null
        }
        noun='chat'
        maxLength={CHAT_TITLE_MAX_LENGTH}
        onClose={() => setEditing(null)}
        onRename={actions.rename}
      />
      <ConfirmDialog
        target={editing?.kind === 'archive' ? editing.chat : null}
        onClose={() => setEditing(null)}
        title={({ title }) => `Archive ${title}`}
        description={actions.archiveDetail ?? 'The chat leaves your list.'}
        confirmLabel='Archive'
        pendingLabel='Archiving…'
        onConfirm={archive}
      />
    </>
  )
}
