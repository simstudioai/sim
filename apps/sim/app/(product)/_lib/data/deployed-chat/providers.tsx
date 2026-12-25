'use client'

import type { ReactNode } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { PasteGuard } from '@/components/paste-guard/paste-guard'
import { SessionProvider } from '@/lib/auth/session-provider'
import { getQueryClient } from '@/hooks/queries/utils/get-query-client'

interface DeployedChatProvidersProps {
  children: ReactNode
}

/** What a deployed chat reads from. Its visitor may have no account, so there is no organization. */
export function DeployedChatProviders({ children }: DeployedChatProvidersProps) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <NuqsAdapter>
        <SessionProvider>
          <PasteGuard />
          {children}
        </SessionProvider>
      </NuqsAdapter>
    </QueryClientProvider>
  )
}
