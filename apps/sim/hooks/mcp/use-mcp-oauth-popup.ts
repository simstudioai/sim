'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useQueryClient } from '@tanstack/react-query'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { McpOauthCallbackMessage, McpOauthCallbackReason } from '@/lib/mcp/oauth'
import { useStartMcpOauth } from '@/hooks/queries/mcp'
import { mcpKeys } from '@/hooks/queries/utils/mcp-keys'

const logger = createLogger('useMcpOauthPopup')

function reasonToMessage(reason: McpOauthCallbackReason | undefined): string {
  switch (reason) {
    case 'provider_denied':
      return 'Access was denied. If you didn’t cancel, ask an admin to allow it'
    case 'provider_error':
      return 'The authorization server returned an error'
    case 'invalid_state':
      return 'Authorization expired'
    case 'user_mismatch':
      return 'Finish authorizing with the Sim account you started with'
    case 'server_gone':
      return 'This MCP server no longer exists'
    case 'insecure_url':
      return 'The server URL must use HTTPS'
    case 'token_exchange_failed':
      return 'The authorization server refused the token exchange'
    case 'sign_in_refused':
      return 'Sim couldn’t confirm which service this sign-in came from. Try again, or check the server URL'
    case 'unauthenticated':
      return 'Sign in and try again'
    case 'missing_params':
      return 'The authorization callback was missing required parameters'
    default:
      return ''
  }
}

interface UseMcpOauthPopupProps {
  workspaceId: string
}

/**
 * Bounds how long a row shows "Connecting…" without a result. Matches the server-side OAuth
 * start TTL: once it lapses the authorization state has expired and the flow can no longer
 * complete, so a still-pending flow is safe to drop.
 */
const OAUTH_FLOW_TIMEOUT_MS = 10 * 60 * 1000

export function useMcpOauthPopup({ workspaceId }: UseMcpOauthPopupProps) {
  const queryClient = useQueryClient()
  const { mutateAsync: startOauth } = useStartMcpOauth()

  // Per-server count of live authorization attempts; a row shows "Connecting…" / "Reopen
  // authorization" while its count > 0. Reference counting (not a boolean set) keeps the label
  // deterministic across concurrent attempts: a reopen retires the superseded flow and starts
  // its own count within one batched update (no flicker), and every attempt clears exactly
  // once (never stuck).
  const [connectingCounts, setConnectingCounts] = useState<Map<string, number>>(() => new Map())
  // OAuth `state` nonce -> { serverId, safety timeout }. `state` keys the BroadcastChannel
  // correlation: the callback echoes it on every result (even failures that resolve no serverId),
  // so the tab that started this exact flow matches it while other same-origin tabs — and
  // unrelated flows in this tab — ignore the broadcast.
  const pendingFlowsRef = useRef<Map<
    string,
    { serverId: string; timeout: number; poll?: number; labelCleared?: boolean }
  > | null>(null)
  const pendingFlows = (pendingFlowsRef.current ??= new Map())
  // serverIds with an in-flight `/oauth/start` request — guards a fast double-click from opening
  // two popups. Cleared once the request settles, so a later click (to reopen an abandoned
  // popup) still starts a fresh flow.
  const startingRef = useRef<Set<string> | null>(null)

  const incConnecting = useCallback((serverId: string) => {
    setConnectingCounts((prev) => {
      const next = new Map(prev)
      next.set(serverId, (next.get(serverId) ?? 0) + 1)
      return next
    })
  }, [])

  const decConnecting = useCallback((serverId: string) => {
    setConnectingCounts((prev) => {
      const current = prev.get(serverId)
      if (current === undefined) return prev
      const next = new Map(prev)
      if (current <= 1) next.delete(serverId)
      else next.set(serverId, current - 1)
      return next
    })
  }, [])

  const invalidateServer = useCallback(
    (serverId: string) => {
      queryClient.invalidateQueries({ queryKey: mcpKeys.serversList(workspaceId) })
      queryClient.invalidateQueries({ queryKey: mcpKeys.managedCatalogList(workspaceId) })
      queryClient.invalidateQueries({ queryKey: mcpKeys.serverToolsList(workspaceId, serverId) })
      queryClient.invalidateQueries({ queryKey: mcpKeys.storedToolsList(workspaceId) })
    },
    [queryClient, workspaceId]
  )

  /** End one flow by its `state` nonce, decrementing its server's connecting count exactly once. */
  const settleFlow = useCallback(
    (state: string) => {
      const flow = pendingFlows.get(state)
      if (!flow) return
      window.clearTimeout(flow.timeout)
      if (flow.poll !== undefined) window.clearInterval(flow.poll)
      pendingFlows.delete(state)
      // The popup-closed poll may have already cleared this flow's label share.
      if (!flow.labelCleared) decConnecting(flow.serverId)
    },
    [decConnecting]
  )

  /** Retire every prior flow for a server, superseded by a fresh attempt (each decrements once). */
  const retireFlows = useCallback(
    (serverId: string) => {
      const states: string[] = []
      for (const [state, flow] of pendingFlows) {
        if (flow.serverId === serverId) states.push(state)
      }
      for (const state of states) settleFlow(state)
    },
    [settleFlow]
  )

  useEffect(() => {
    return () => {
      for (const { timeout, poll } of pendingFlows.values()) {
        window.clearTimeout(timeout)
        if (poll !== undefined) window.clearInterval(poll)
      }
      pendingFlows.clear()
    }
  }, [])

  useEffect(() => {
    // The callback signals over a same-origin BroadcastChannel (see the OAuth callback route): a
    // provider whose authorize page sets COOP `same-origin` severs `window.opener`, so a popup
    // `postMessage` can be lost and leave the row stuck on "Connecting…". A BroadcastChannel is
    // origin-scoped, so it needs no origin check.
    const channel = new BroadcastChannel('mcp-oauth')
    channel.onmessage = (event) => {
      const data = event.data as Partial<McpOauthCallbackMessage> | null
      if (data?.type !== 'mcp-oauth') return
      if (!data.state) return
      const flow = pendingFlows.get(data.state)
      if (!flow) return
      const { serverId } = flow
      settleFlow(data.state)
      if (data.ok) {
        invalidateServer(serverId)
        toast.success('Server authorized')
      } else {
        toast.error("Couldn't authorize server", {
          description: reasonToMessage(data.reason) || undefined,
        })
      }
    }
    return () => channel.close()
  }, [settleFlow, invalidateServer])

  const startOauthForServer = useCallback(
    async (serverId: string) => {
      const starting = (startingRef.current ??= new Set())
      if (starting.has(serverId)) return
      starting.add(serverId)
      // Popup-first: open (or, via the shared window name, reuse+focus) the popup
      // SYNCHRONOUSLY inside the user's click so the browser's activation gate sees
      // it. Opening after the /oauth/start await loses the activation and gets
      // silently popup-blocked — the "pressed Connect and nothing happened" bug.
      const popup = window.open(
        'about:blank',
        `mcp-oauth-${serverId}`,
        'width=560,height=720,resizable=yes,scrollbars=yes'
      )
      if (!popup) {
        starting.delete(serverId)
        toast.error("Couldn't open authorization", { description: 'Allow pop-ups for this site' })
        return
      }
      popup.focus?.()
      // Opening the shared named window just navigated ANY prior authorization window to
      // about:blank, so prior flows for this server are moot regardless of how this attempt
      // ends — retire them now (a failed start must not leave a windowless flow "connecting"
      // for the 10-minute safety timeout).
      retireFlows(serverId)
      incConnecting(serverId) // this attempt begins
      try {
        const result = await startOauth({ serverId, workspaceId })
        if (result.status === 'already_authorized') {
          try {
            popup.close()
          } catch {}
          invalidateServer(serverId)
          decConnecting(serverId) // this attempt ends
          return
        }
        const { authorizationUrl, state } = result
        let navigated = true
        try {
          popup.location.replace(authorizationUrl)
        } catch {
          // A COOP-severed reused window can refuse scripted navigation; reopen by name.
          // This runs after the await, so it can itself be popup-blocked — check it.
          navigated = window.open(authorizationUrl, `mcp-oauth-${serverId}`) !== null
        }
        if (!navigated) {
          try {
            popup.close()
          } catch {}
          decConnecting(serverId)
          toast.error("Couldn't open authorization", { description: 'Allow pop-ups for this site' })
          return
        }
        // Track the in-flight flow by its `state` nonce for the BroadcastChannel gate, bounded by
        // a safety timeout in case no result ever arrives (popup abandoned, or a callback the
        // client can't otherwise observe under COOP).
        const flow: { serverId: string; timeout: number; poll?: number; labelCleared?: boolean } = {
          serverId,
          timeout: window.setTimeout(() => settleFlow(state), OAUTH_FLOW_TIMEOUT_MS),
        }
        pendingFlows.set(state, flow)
        // Best-effort label clear when the user closes the popup: under COOP `closed` can
        // misreport true, so this only clears the "Waiting for authorization…" share of
        // the count — the flow entry stays registered, and a completion that still arrives
        // over the BroadcastChannel is honored (settleFlow skips the double-decrement).
        flow.poll = window.setInterval(() => {
          let closed = false
          try {
            closed = popup.closed
          } catch {
            closed = true
          }
          if (!closed) return
          if (flow.poll !== undefined) window.clearInterval(flow.poll)
          flow.poll = undefined
          if (!flow.labelCleared && pendingFlows.get(state) === flow) {
            flow.labelCleared = true
            decConnecting(serverId)
          }
        }, 1000)
      } catch (e) {
        try {
          popup.close()
        } catch {}
        decConnecting(serverId) // this attempt ends; any prior flow keeps its own count
        logger.error('Failed to start MCP OAuth', e)
        toast.error("Couldn't start authorization", {
          description: getUserFacingErrorMessage(e, ''),
        })
      } finally {
        starting.delete(serverId)
      }
    },
    [
      startOauth,
      workspaceId,
      settleFlow,
      retireFlows,
      incConnecting,
      decConnecting,
      invalidateServer,
    ]
  )

  const connectingServers = useMemo(() => {
    const set = new Set<string>()
    for (const [serverId, count] of connectingCounts) {
      if (count > 0) set.add(serverId)
    }
    return set
  }, [connectingCounts])

  return { connectingServers, startOauthForServer }
}
