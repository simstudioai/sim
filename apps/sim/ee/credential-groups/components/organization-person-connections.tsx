'use client'

import { useRef } from 'react'
import {
  ChipTag,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  useScrollEdges,
} from '@sim/emcn'
import type { CredentialGroupEnrollmentDetail } from '@/lib/api/contracts/credential-groups'
import { getCredentialGroupProviderService } from '@/lib/credential-groups/providers'
import { resolveCredentialDisplay } from '@/lib/integrations/credential-display'

interface OrganizationPersonConnectionsProps {
  person: CredentialGroupEnrollmentDetail
}

export function OrganizationPersonConnections({ person }: OrganizationPersonConnectionsProps) {
  const connectionsRef = useRef<HTMLSpanElement>(null)

  const connections = person.connections
    .filter((connection) => connection.status !== 'revoked')
    .map((connection) => {
      const display =
        connection.provider === 'gitlab'
          ? resolveCredentialDisplay({
              type: 'personal_token',
              providerId: 'gitlab',
              displayName: 'GitLab',
            })
          : undefined
      const service =
        connection.provider !== 'gitlab'
          ? getCredentialGroupProviderService(connection.provider)
          : undefined
      return {
        key: `${connection.provider}:${connection.status}`,
        name: service?.name ?? display?.detailTitle ?? 'GitLab',
        icon: service?.icon ?? display?.icon ?? undefined,
        count: connection.count,
        needsReconnect: connection.status === 'needs_reauth',
      }
    })
  const accounts = [
    ...connections,
    ...person.mcpConnections
      .filter((connection) => connection.status !== 'revoked')
      .map((connection) => ({
        key: `mcp:${connection.mcpServerId}:${connection.status}`,
        name: connection.name,
        count: connection.count,
        icon: undefined,
        needsReconnect: connection.status === 'needs_reauth',
      })),
  ]

  const visible = person.status !== 'revoked' && accounts.length > 0
  const edges = useScrollEdges(connectionsRef, { axis: 'x', enabled: visible })

  if (!visible) return null

  return (
    <span
      ref={connectionsRef}
      role='group'
      aria-label='Connected accounts'
      className={cn(
        scrollFadeXClass,
        'flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
      )}
      {...scrollFadeAttributes(edges)}
    >
      {accounts.map(({ key, name, icon, count, needsReconnect }) => {
        const label = count > 1 ? `${name} (${count})` : name
        return (
          <ChipTag
            key={key}
            variant='gray'
            leftIcon={icon}
            className={cn(
              'max-w-[220px] shrink-0',
              needsReconnect &&
                'border-transparent bg-[var(--badge-amber-bg)] text-[var(--badge-amber-text)]'
            )}
          >
            <OverflowText label={needsReconnect ? `${label}: needs reconnect` : label} />
          </ChipTag>
        )
      })}
    </span>
  )
}
