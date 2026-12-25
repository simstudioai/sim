'use client'

import type { ReactNode } from 'react'
import { ChatThread } from '@/app/(product)/_components/chat/conversation/chat-thread'
import { MessageComposer } from '@/app/(product)/_components/composer/message-composer'
import { promptHistory } from '@/app/(product)/_components/composer/use-prompt-history'
import type { ChatRuntime } from '@/app/(product)/_lib/data/models/chat'
import type { ComposerController } from '@/app/(product)/_lib/data/models/composer'

interface ConversationProps {
  runtime: ChatRuntime
  composer: ComposerController
  placeholders: { first: string; followUp: string; running: string }
  /** Quick asks above the composer, such as a meeting's Catch me up. */
  prompts?: ReactNode
}

export function Conversation({ runtime, composer, placeholders, prompts }: ConversationProps) {
  const { turns, status } = runtime
  const running = status === 'sending' || status === 'reconnecting'
  return (
    <ChatThread
      runtime={runtime}
      prompts={prompts}
      composer={
        <MessageComposer
          composer={composer}
          placeholder={
            running
              ? placeholders.running
              : turns.length
                ? placeholders.followUp
                : placeholders.first
          }
          onSubmit={runtime.send}
          onStop={running ? runtime.stop : undefined}
          history={promptHistory(turns)}
        />
      }
    />
  )
}
