import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ChatFallback } from '@/components/home'
import { getSession } from '@/lib/auth'
import { isChatEnabled } from '@/lib/core/config/env-flags'
import { getAccessibleCopilotChatAuth } from '@/lib/mothership/chat/lifecycle'
import { Home } from '@/app/workspace/[workspaceId]/home/home'

export const metadata: Metadata = {
  title: 'Chat',
}

interface ChatPageProps {
  params: Promise<{
    workspaceId: string
    chatId: string
  }>
}

export default async function ChatPage({ params }: ChatPageProps) {
  // The layout 404s too, but pages and layouts resolve concurrently — without this
  // the page still renders on its way out.
  if (!isChatEnabled) {
    notFound()
  }

  const [{ workspaceId, chatId }, session] = await Promise.all([params, getSession()])
  // Signed out is the layout's to answer; a chat deleted, in another workspace, or no longer the
  // viewer's is a 404, as the organization chat is.
  if (session?.user?.id) {
    const chat = await getAccessibleCopilotChatAuth(chatId, session.user.id, {
      principal: { kind: 'session', userId: session.user.id, sessionId: session.session.id },
    })
    if (!chat || chat.type !== 'mothership' || chat.workspaceId !== workspaceId) notFound()
  }
  return (
    <Suspense fallback={<ChatFallback />}>
      <Home
        key={chatId}
        chatId={chatId}
        userName={session?.user?.name}
        userId={session?.user?.id}
      />
    </Suspense>
  )
}
