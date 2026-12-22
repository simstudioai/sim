'use client'

import { ActivityRow, ChipTag } from '@sim/emcn'
import type { SsoProviderView } from '@/lib/api/contracts/auth'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'

interface SsoProviderListProps {
  providers: SsoProviderView[]
  active: boolean
  docsLink: string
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
export function SsoProviderList({
  providers,
  active,
  onAdd,
  onOpen,
  docsLink,
}: SsoProviderListProps) {
  const providerCountByDomain = new Map<string, number>()
  for (const provider of providers) {
    const domainKey = provider.domainKey ?? ''
    providerCountByDomain.set(domainKey, (providerCountByDomain.get(domainKey) ?? 0) + 1)
  }

  return (
    <>
      {active && (
        <SettingsPanel
          docsLink={docsLink}
          actions={[{ text: 'Add identity provider', variant: 'primary', onSelect: onAdd }]}
        />
      )}

      <SettingsList title='Identity providers' empty='No identity providers yet'>
        {providers.map((provider) => {
          const providerId = provider.providerId ?? ''
          return (
            <ActivityRow
              key={provider.id ?? providerId}
              density='comfortable'
              title={providerId}
              detail={`${(provider.providerType ?? 'oidc').toUpperCase()} · ${provider.domain ?? 'no domain'}`}
              textMetadata={
                provider.isPrimary &&
                (providerCountByDomain.get(provider.domainKey ?? '') ?? 0) > 1 ? (
                  <ChipTag variant='gray'>Primary</ChipTag>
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
