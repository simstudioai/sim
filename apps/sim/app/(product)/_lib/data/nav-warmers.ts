'use client'

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { canReadMemberIntegrations } from '@/lib/credential-groups/member-integrations-access'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import {
  organizationDetailQueryOptions,
  organizationRosterQueryOptions,
} from '@/hooks/queries/organization'
import { organizationAccountsQueryOptions } from '@/hooks/queries/organization-accounts'
import { organizationPlanSeatsOptions } from '@/hooks/queries/organization-plan-seats'
import { peopleListQueryOptions } from '@/hooks/queries/people'
import { searchIntegrationsQueryOptions } from '@/hooks/queries/search-integrations'
import {
  dropFailedSpeculativeQuery,
  prefetchQueryOnIntent,
} from '@/hooks/queries/utils/prefetch-query-on-intent'

const NAV_WARM_DWELL_MS = 80

type WarmedSettingsSection = 'general' | 'members'

/**
 * Backs the live shell's `warmDestination` and `warmSettings`: a sidebar destination row schedules
 * on pointer enter and cancels on leave; the organization and account menus warm Settings as they
 * open. Each warm reads a row's page ahead of an intended open, through the options its hooks read,
 * so the keys and payloads are the same ones. Only the cheap database reads: slow provider reads
 * stay on the page.
 */
export function useNavWarmers() {
  const organization = useOrganization()
  const queryClient = useQueryClient()
  const router = useRouter()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const viewer = {
    organizationId: organization.organization.id,
    isAdmin: organization.viewer.isAdmin,
    canReadIntegrations: canReadMemberIntegrations(organization),
    settingsHref: (section: WarmedSettingsSection) =>
      surfaceHref(organization, `/settings/${section}`),
  }
  // The warmers keep one identity for the shell's context; each warm reads the viewer as it fires.
  const latest = useRef(viewer)
  useLayoutEffect(() => {
    latest.current = viewer
  })

  const warmers = useMemo(() => {
    function cancel() {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    }

    function warm(destination: string) {
      const { organizationId, canReadIntegrations, isAdmin } = latest.current
      if (destination === 'connect' && canReadIntegrations) {
        prefetchQueryOnIntent(queryClient, organizationAccountsQueryOptions(organizationId))
        prefetchQueryOnIntent(queryClient, searchIntegrationsQueryOptions(organizationId))
      }
      if (destination === 'people' && isAdmin) {
        const options = peopleListQueryOptions(organizationId, '', '', { scope: 'roots' })
        void queryClient
          .prefetchInfiniteQuery(options)
          .then(() => dropFailedSpeculativeQuery(queryClient, options.queryKey))
      }
    }

    return {
      cancel,
      schedule(destination: string) {
        cancel()
        timer.current = setTimeout(() => warm(destination), NAV_WARM_DWELL_MS)
      },
      /** A menu holding a Settings entry just opened, so its section's route and reads go ahead. */
      warmSettings(section: WarmedSettingsSection) {
        const { organizationId, isAdmin, settingsHref } = latest.current
        router.prefetch(settingsHref(section))
        if (section !== 'members') return
        prefetchQueryOnIntent(queryClient, organizationDetailQueryOptions(organizationId))
        prefetchQueryOnIntent(queryClient, organizationRosterQueryOptions(organizationId))
        if (!isAdmin) return
        prefetchQueryOnIntent(queryClient, organizationPlanSeatsOptions(organizationId))
      },
    }
  }, [queryClient, router])

  useEffect(() => warmers.cancel, [warmers])

  return warmers
}
