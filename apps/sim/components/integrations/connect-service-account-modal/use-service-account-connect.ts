'use client'

import { type ComponentType, useMemo } from 'react'
import type { ServiceAccountProviderId } from '@/components/integrations/connect-service-account-modal/connect-service-account-modal'
import {
  getServiceAccountConnectNoun,
  getServiceAccountGatingBlockType,
} from '@/lib/credentials/service-account-provider-ids'
import {
  getServiceAccountFamilyIcon,
  getServiceAccountFamilyName,
} from '@/lib/integrations/credential-display'
import { resolveServiceAccountIntegration } from '@/lib/integrations/oauth-service'
import { SLACK_CUSTOM_BOT_PROVIDER_ID } from '@/lib/oauth/types'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { getBlockDisplay } from '@/blocks/display'
import { isHiddenUnder, overlayVisibility } from '@/blocks/visibility/context'

/**
 * Everything a caller needs to render a service-account connect control:
 * whether to show it at all, what to call it, and the props the modal takes.
 */
export interface ServiceAccountConnectTarget {
  serviceAccountProviderId: ServiceAccountProviderId
  /**
   * Name the setup surface is titled with — the vendor ("Atlassian") for a
   * family service account, not the product page you opened it from.
   */
  serviceName: string
  serviceIcon: ComponentType<{ className?: string }>
  /**
   * Vendor-accurate control label — token-paste and client-credential
   * providers use their own noun ("Add API key", "Add server-to-server app");
   * only true service-account providers say "Add service account".
   */
  label: string
  /**
   * True when the provider's setup surface must stay hidden for this viewer.
   * Custom Slack bots follow the released `slack_v2` block's visibility, so a
   * hosted kill switch applies consistently across integrations and chat.
   */
  hidden: boolean
}

interface UseServiceAccountConnectTargetArgs {
  serviceAccountProviderId: ServiceAccountProviderId | undefined
  serviceName: string | undefined
  serviceIcon: ComponentType<{ className?: string }> | undefined
}

/**
 * Whether a service-account provider's setup surface is hidden under the current
 * block visibility. Reads the overlay without subscribing to it, so a component
 * that calls it during render also calls `useCustomBlockOverlayVersion()`.
 */
export function isServiceAccountSetupHidden(providerId: string | undefined): boolean {
  const gatingBlockType = providerId ? getServiceAccountGatingBlockType(providerId) : null
  if (!gatingBlockType) return false
  const gatingBlock = getBlockDisplay(gatingBlockType)
  return !gatingBlock || isHiddenUnder(overlayVisibility(), gatingBlock)
}

/**
 * Whether Integrations offers a service-account setup for a provider: one with no setup, or whose
 * setup is hidden (a kill switch or a custom block overlay), is not offered. Reads the overlay as
 * {@link isServiceAccountSetupHidden} does.
 */
export function isServiceAccountSetupOffered(provider: string): boolean {
  const match = resolveServiceAccountIntegration(provider)
  return match !== null && !isServiceAccountSetupHidden(match.serviceAccountProviderId)
}

/**
 * Derives the connect-control label and block visibility for a service-account
 * provider. Shared by the integrations detail page and the chat's inline
 * connect button so the two can't drift on either the wording or the gate.
 */
export function useServiceAccountConnectTarget({
  serviceAccountProviderId,
  serviceName,
  serviceIcon,
}: UseServiceAccountConnectTargetArgs): ServiceAccountConnectTarget | null {
  useCustomBlockOverlayVersion()

  const isSlackBot = serviceAccountProviderId === SLACK_CUSTOM_BOT_PROVIDER_ID
  const hidden = isServiceAccountSetupHidden(serviceAccountProviderId)

  return useMemo(() => {
    if (!serviceAccountProviderId || !serviceName || !serviceIcon) return null

    const label = isSlackBot
      ? 'Set up a custom bot'
      : `Add ${getServiceAccountConnectNoun(serviceAccountProviderId)}`

    const familyName = getServiceAccountFamilyName(serviceAccountProviderId)
    const familyIcon = getServiceAccountFamilyIcon(serviceAccountProviderId)

    return {
      serviceAccountProviderId,
      serviceName: familyName ?? serviceName,
      serviceIcon: familyIcon ?? serviceIcon,
      label,
      hidden,
    }
  }, [serviceAccountProviderId, serviceName, serviceIcon, isSlackBot, hidden])
}
