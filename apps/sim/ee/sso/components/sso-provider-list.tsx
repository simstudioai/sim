'use client'

import type { ReactNode } from 'react'
import { ActivityRow, Badge } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { SettingsPanel } from '@/components/settings/settings-panel'
import type { SsoProviderView } from '@/lib/api/contracts/auth'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'

interface SsoProviderListProps {
  providers: SsoProviderView[]
  active: boolean
  /** The page's view tabs, drawn under its title. */
  tabs: ReactNode
  onAdd: () => void
  onOpen: (providerId: string) => void
}

/**
 * The organization's identity providers.
 *
 * The rows read as a routing table: which domain signs in where. A domain with
 * more than one provider marks the one sign-in uses, so an organization moving
 * between identity providers can see which is live.
 */
export function SsoProviderList({ providers, active, onAdd, onOpen, tabs }: SsoProviderListProps) {
  const providerCountByDomain = new Map<string, number>()
  for (const provider of providers) {
    const domainKey = provider.domainKey ?? ''
    providerCountByDomain.set(domainKey, (providerCountByDomain.get(domainKey) ?? 0) + 1)
  }

  return (
    <>
      {active && (
        <SettingsPanel
          tabs={tabs}
          actions={[
            { label: 'Add identity provider', icon: Plus, variant: 'primary', onSelect: onAdd },
          ]}
        />
      )}

      <SettingsList title='Identity providers'>
        {providers.map((provider) => {
          const providerId = provider.providerId ?? ''
          return (
            <ActivityRow
              key={provider.id ?? providerId}
              title={providerId}
              detail={`${(provider.providerType ?? 'oidc').toUpperCase()} · ${provider.domain ?? 'no domain'}`}
              textMetadata={
                provider.isPrimary &&
                (providerCountByDomain.get(provider.domainKey ?? '') ?? 0) > 1 ? (
                  <Badge>Primary</Badge>
                ) : undefined
              }
              onOpen={() => onOpen(providerId)}
            />
          )
        })}
      </SettingsList>
    </>
  )
}
