'use client'

import { useState } from 'react'
import {
  Chip,
  ChipLink,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuEmpty,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuStatus,
  DropdownMenuTrigger,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { ArrowUpRight, BubbleChatDelay, ChevronDown, Plus } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import type { useMothershipChats } from '@/hooks/queries/mothership-chats'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

interface ExtensionHeaderProps {
  workspaceId?: string
  scopeName: string
  history: Pick<ReturnType<typeof useMothershipChats>, 'data' | 'isPending' | 'error' | 'refetch'>
  chatId?: string
  onSelectChat: (chatId: string | null) => void
  appHref: string
}

export function ExtensionHeader({
  workspaceId,
  scopeName,
  history,
  chatId,
  onSelectChat,
  appHref,
}: ExtensionHeaderProps) {
  const router = useRouter()
  const { data: workspaces } = useWorkspacesQuery()
  const { data: chats, isPending, error, refetch } = history
  const [scopeElement, setScopeElement] = useState<HTMLDivElement | null>(null)
  const scopeEdges = useScrollEdges(scopeElement)
  const [historyElement, setHistoryElement] = useState<HTMLDivElement | null>(null)
  const historyEdges = useScrollEdges(historyElement)
  return (
    <header className='flex h-12 shrink-0 items-center gap-1 border-b border-[var(--border)] px-3'>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Chip rightIcon={ChevronDown} className='mr-auto min-w-0'>
            {scopeName}
          </Chip>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={setScopeElement}
          align='start'
          {...scrollFadeAttributes(scopeEdges)}
          className={scrollFadeClass}
        >
          <DropdownMenuItem
            active={!workspaceId}
            disabled={!workspaceId}
            onSelect={() => router.push('/extension')}
          >
            Organization chat
          </DropdownMenuItem>
          {Boolean(workspaces?.length) && <DropdownMenuSeparator />}
          {workspaces?.map((workspace) => (
            <DropdownMenuItem
              key={workspace.id}
              active={workspace.id === workspaceId}
              disabled={workspace.id === workspaceId}
              onSelect={() => {
                if (workspace.id !== workspaceId)
                  router.push(`/extension/${encodeURIComponent(workspace.id)}`)
              }}
            >
              {workspace.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Chip shape='round' iconOnly leftIcon={BubbleChatDelay} aria-label='Chat history' />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={setHistoryElement}
          align='end'
          width='menu'
          {...scrollFadeAttributes(historyEdges)}
          className={cn('max-h-80 overflow-y-auto', scrollFadeClass)}
        >
          <DropdownMenuStatus
            loading={isPending}
            error={error ? "Couldn't load chats" : null}
            onRetry={() => void refetch()}
          >
            {chats?.length ? (
              chats.slice(0, 50).map((chat) => (
                <DropdownMenuItem
                  key={chat.id}
                  active={chat.id === chatId}
                  onSelect={() => onSelectChat(chat.id)}
                >
                  {chat.name}
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuEmpty>No chats yet</DropdownMenuEmpty>
            )}
          </DropdownMenuStatus>
        </DropdownMenuContent>
      </DropdownMenu>
      <Chip
        shape='round'
        iconOnly
        leftIcon={Plus}
        aria-label='New chat'
        disabled={!chatId}
        disabledReason='Already in a new chat'
        onClick={() => onSelectChat(null)}
      />
      <ChipLink
        shape='round'
        iconOnly
        href={appHref}
        target='_blank'
        rel='noopener noreferrer'
        leftIcon={ArrowUpRight}
        aria-label='Open in Sim'
      />
    </header>
  )
}
