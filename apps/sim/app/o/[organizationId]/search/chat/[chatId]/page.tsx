import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import type { SearchParams } from 'nuqs/server'
import { ChatFallback } from '@/components/home'
import { getSession } from '@/lib/auth'
import { getAccessibleCopilotChatAuth } from '@/lib/mothership/chat/lifecycle'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { OrganizationHome } from '@/app/o/[organizationId]/home/home'
import { otherModeHomeHref } from '@/app/o/[organizationId]/home/search-params'

export const metadata: Metadata = { title: 'Search' }

export default async function OrganizationSearchChatPage({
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
  const routes = organizationRoutes(organizationId)
  if (!context.searchAccess.memberScoped) redirect(routes.root)
  if (!context.mothershipAvailable) redirect(routes.search)
  const chat = await getAccessibleCopilotChatAuth(chatId, session.user.id, {
    principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
  })
  if (!chat || chat.type !== 'mothership' || chat.organizationId !== organizationId) notFound()
  if (chat.mode !== 'assistant') redirect(routes.chat(chatId))
  const modeHome = await otherModeHomeHref(routes.home, searchParams, 'assistant')
  if (modeHome) redirect(modeHome)
  return (
    <Suspense fallback={<ChatFallback />}>
      <OrganizationHome userId={session.user.id} userName={session.user.name} chatId={chatId} />
    </Suspense>
  )
}
