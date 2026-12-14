'use client'

import type { ReactNode } from 'react'
import { type DehydratedState, HydrationBoundary, QueryClientProvider } from '@tanstack/react-query'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { PasteGuard } from '@/components/paste-guard/paste-guard'
import { SessionProvider } from '@/lib/auth/session-provider'
import { FeatureFlagsProvider } from '@/lib/core/config/feature-flags-context'
import { LiveChatEvents } from '@/app/(product)/_lib/data/chat-events'
import { OrganizationProvider } from '@/app/(product)/_lib/data/organization'
import type { PlatformOrganization } from '@/app/(product)/_lib/data/organization-model'
import { type ShellNavigation, useShellData } from '@/app/(product)/_lib/data/shell'
import { LiveShellContext } from '@/app/(product)/_lib/data/shell-context'
import { LiveSourceHistory } from '@/app/(product)/_lib/data/source-links'
import { getQueryClient } from '@/hooks/queries/utils/get-query-client'

function LiveShellProvider({
  navigation,
  children,
}: {
  navigation: ShellNavigation
  children: ReactNode
}) {
  return (
    <LiveShellContext.Provider value={useShellData(navigation)}>
      {children}
    </LiveShellContext.Provider>
  )
}

interface LiveProvidersProps {
  organization: PlatformOrganization
  navigation: ShellNavigation
  dehydratedState: DehydratedState
  children: ReactNode
}

/** Everything a live Platform route reads from. Fixture and fixture-off sessions never mount it. */
export function LiveProviders({
  organization,
  navigation,
  dehydratedState,
  children,
}: LiveProvidersProps) {
  return (
    <QueryClientProvider client={getQueryClient()}>
      <HydrationBoundary state={dehydratedState}>
        <NuqsAdapter>
          <OrganizationProvider organization={organization}>
            <SessionProvider>
              <FeatureFlagsProvider flags={organization.featureFlags}>
                <LiveChatEvents />
                <PasteGuard />
                <LiveSourceHistory>
                  <LiveShellProvider navigation={navigation}>{children}</LiveShellProvider>
                </LiveSourceHistory>
              </FeatureFlagsProvider>
            </SessionProvider>
          </OrganizationProvider>
        </NuqsAdapter>
      </HydrationBoundary>
    </QueryClientProvider>
  )
}
