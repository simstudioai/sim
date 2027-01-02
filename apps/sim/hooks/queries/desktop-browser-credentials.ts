'use client'

import { useMemo } from 'react'
import type { BrowserAgentSignIn, BrowserCredentialMetadata } from '@sim/desktop-bridge'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getDesktopBridge } from '@/lib/desktop'

const browserCredentialKeys = {
  all: ['desktop-browser-credentials'] as const,
  list: () => [...browserCredentialKeys.all, 'list'] as const,
  agentSignIns: () => [...browserCredentialKeys.all, 'agent-sign-ins'] as const,
  neverSaved: () => [...browserCredentialKeys.all, 'never-saved'] as const,
}

/**
 * Always re-read on mount: the shell's own save and sign-in prompts change these lists outside
 * the settings page, and it answers from memory, so the read is cheap.
 */
const BROWSER_CREDENTIALS_STALE_TIME = 0

async function fetchBrowserCredentials(): Promise<BrowserCredentialMetadata[]> {
  const bridge = getDesktopBridge()?.browserCredentials
  if (!bridge) return []
  return (await bridge.isAvailable()) ? bridge.list() : []
}

/** The passwords the desktop browser saved on this device; empty outside the desktop app. */
export function useBrowserCredentials() {
  return useQuery({
    queryKey: browserCredentialKeys.list(),
    queryFn: fetchBrowserCredentials,
    staleTime: BROWSER_CREDENTIALS_STALE_TIME,
  })
}

/** Logins the browser agent may sign in with; empty when the shell predates the list. */
export function useBrowserAgentSignIns() {
  return useQuery({
    queryKey: browserCredentialKeys.agentSignIns(),
    queryFn: async (): Promise<BrowserAgentSignIn[]> =>
      (await getDesktopBridge()?.browserCredentials?.listAgentSignIns?.()) ?? [],
    staleTime: BROWSER_CREDENTIALS_STALE_TIME,
  })
}

/** Sites never offered a password save; empty when the shell predates the list. */
export function useBrowserNeverSaved() {
  return useQuery({
    queryKey: browserCredentialKeys.neverSaved(),
    queryFn: async (): Promise<string[]> =>
      (await getDesktopBridge()?.browserCredentials?.listNeverSaved?.()) ?? [],
    staleTime: BROWSER_CREDENTIALS_STALE_TIME,
  })
}

/**
 * Writers for the lists above. Every shell call that changes a list answers with the new list, so
 * each writer stores that answer instead of reading again. Forgetting a password also drops its
 * agent sign-ins, and forgetting every password clears the never-saved sites, so a new password
 * list re-reads both.
 */
export function useBrowserCredentialWriters() {
  const queryClient = useQueryClient()
  return useMemo(
    () => ({
      setCredentials: (credentials: BrowserCredentialMetadata[]) => {
        queryClient.setQueryData(browserCredentialKeys.list(), credentials)
        void queryClient.invalidateQueries({ queryKey: browserCredentialKeys.agentSignIns() })
        void queryClient.invalidateQueries({ queryKey: browserCredentialKeys.neverSaved() })
      },
      setAgentSignIns: (signIns: BrowserAgentSignIn[]) => {
        queryClient.setQueryData(browserCredentialKeys.agentSignIns(), signIns)
      },
      setNeverSaved: (origins: string[]) => {
        queryClient.setQueryData(browserCredentialKeys.neverSaved(), origins)
      },
      /** Re-reads every list, such as after an import. */
      refetchAll: () => queryClient.invalidateQueries({ queryKey: browserCredentialKeys.all }),
    }),
    [queryClient]
  )
}
