import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import type { SearchParams } from 'nuqs/server'
import { ChatFallback, HomeFallback } from '@/components/home'
import { getSession } from '@/lib/auth'
import { getAccessibleCopilotChatAuth } from '@/lib/mothership/chat/lifecycle'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { OrganizationConversation } from '@/app/o/[organizationId]/components/organization-conversation'
import { OrganizationHome } from '@/app/o/[organizationId]/home/home'
import { getOrganizationHomeRedirect } from '@/app/o/[organizationId]/home/home-redirect'
import { showsOtherHomeMode } from '@/app/o/[organizationId]/home/search-params'

export const metadata: Metadata = { title: 'Chat' }

export default async function OrganizationChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string; chatId: string }>
  searchParams: Promise<SearchParams>
}) {
  const { organizationId, chatId } = await params
  const session = await getSession()
  if (!session?.user?.id) notFound()
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context) notFound()
  if (!context.mothershipAvailable || (!context.canBuild && !context.searchAccess.memberScoped)) {
    const unavailableRedirect = getOrganizationHomeRedirect(context, organizationId)
    if (unavailableRedirect) redirect(unavailableRedirect)
  }
  const chat = await getAccessibleCopilotChatAuth(chatId, session.user.id, {
    principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
  })
  if (!chat || chat.type !== 'mothership' || chat.organizationId !== organizationId) notFound()
  if (chat.mode === 'assistant') {
    if (!context.searchAccess.memberScoped) redirect(organizationRoutes(organizationId).root)
    redirect(organizationRoutes(organizationId).searchChat(chatId))
  }
  const homeRedirect = getOrganizationHomeRedirect(context, organizationId)
  if (homeRedirect) redirect(homeRedirect)
  // Home keeps this chat's path while another mode shows, so a reload opens Home with the chat
  // still in the Agent slot and switching back to Agent restores it.
  if (showsOtherHomeMode(await searchParams))
    return (
      <Suspense fallback={<HomeFallback />}>
        <OrganizationHome
          userId={session.user.id}
          userName={session.user.name}
          chat={{ id: chatId, mode: chat.mode }}
        />
      </Suspense>
    )

  return (
    <Suspense fallback={<ChatFallback />}>
      <OrganizationConversation
        userName={session.user.name ?? undefined}
        chatId={chatId}
        requestMode={chat.mode}
      />
    </Suspense>
  )
}
