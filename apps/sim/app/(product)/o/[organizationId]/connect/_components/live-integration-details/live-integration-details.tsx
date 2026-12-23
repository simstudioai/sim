'use client'

import { type ComponentType, type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { Menu } from '@sim/emcn/menu'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { DirectorySubject } from '@/app/(product)/_components/resource-directory/resource-directory'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'
import { CredentialRemoval } from '@/app/(product)/o/[organizationId]/connect/_components/credential-detail/credential-removal'
import { CredentialList } from '@/app/(product)/o/[organizationId]/connect/_components/credential-list/credential-list'

/** One way to add a credential, as the connect menu lists it. */
export interface ConnectMethod {
  id: string
  label: string
  /** An OAuth sign-in, which names the action Connect rather than Create. */
  oauth: boolean
  onSelect: () => void
}

interface LiveIntegrationDetailsProps {
  app: {
    providerId: string
    icon?: ComponentType<{ className?: string }>
    name: string
    description: string
    docsUrl: string
  }
  /** Every credential the viewer holds for this app; absent until they read, and when that fails. */
  credentials: readonly IntegrationCredential[] | undefined
  /** The credential the URL opens. */
  accountId: string | null
  integrationHref: string
  /** A credential's own page, which its row links to. */
  credentialHref: (credential: IntegrationCredential) => string
  methods: readonly ConnectMethod[]
  /**
   * Why nothing can be connected, on a disabled Connect when no method can. Absent, as for an app
   * the organization manages, no Connect shows.
   */
  unavailableReason?: string
  /** Why the viewer cannot connect their own credential, said in place of an empty list. */
  emptyNotice?: string
  pending: boolean
  /** The open credential's page; `disconnect`, where offered, asks before removing it. */
  renderCredential: (
    credential: IntegrationCredential,
    disconnect: (() => void) | undefined
  ) => ReactNode
  /** Absent where nothing here can remove a credential. */
  onDisconnect?: (credential: IntegrationCredential) => Promise<unknown>
  /** Suggested skills and agent templates, below the credentials. */
  capabilities?: ReactNode
}

/**
 * An app's page (docs/platform-brief.md L405–427): the app as a non-selectable activity row, its
 * connected credentials under a header with Docs and Connect, then its skills and agent templates;
 * or one open credential's own page. Only the credentials wait for their read: the rest is the
 * catalog's and paints at once.
 */
export function LiveIntegrationDetails({
  app,
  credentials,
  accountId,
  integrationHref,
  credentialHref,
  methods,
  unavailableReason,
  emptyNotice,
  pending,
  renderCredential,
  onDisconnect,
  capabilities,
}: LiveIntegrationDetailsProps) {
  const [disconnecting, setDisconnecting] = useState<IntegrationCredential | null>(null)

  if (accountId) {
    if (!credentials) return null
    const selected = credentials.find((credential) => credential.id === accountId)
    return (
      <>
        {selected ? (
          renderCredential(selected, onDisconnect ? () => setDisconnecting(selected) : undefined)
        ) : (
          <EmptyState
            title='This account is no longer connected.'
            action={
              <Button iconLeft='I030' width='full' href={integrationHref}>
                View integration
              </Button>
            }
          />
        )}
        {onDisconnect && (
          <CredentialRemoval
            target={disconnecting}
            onClose={() => setDisconnecting(null)}
            onConfirm={onDisconnect}
          />
        )}
      </>
    )
  }

  const [only] = methods
  const connect =
    methods.length === 1 && only ? (
      <Button iconLeft='I070' disabled={pending} onClick={only.onSelect}>
        {only.oauth ? 'Connect' : only.label}
      </Button>
    ) : methods.length > 1 ? (
      <Menu
        label='Connect'
        triggerSize='default'
        triggerVariant='outline'
        icon='I070'
        triggerText='Connect'
        disabled={pending}
        actions={methods.map((method) => ({
          id: method.id,
          label: method.label,
          onSelect: method.onSelect,
        }))}
      />
    ) : (
      <Button
        iconLeft='I070'
        disabled
        disabledReason={unavailableReason ?? emptyNotice ?? 'Nothing here can be connected'}
      >
        Connect
      </Button>
    )

  return (
    <>
      <DirectorySubject
        leading={<BrandMark providerId={app.providerId} icon={app.icon} />}
        title={app.name}
        detail={app.description}
      />
      <CredentialList
        providerId={app.providerId}
        credentials={credentials}
        credentialHref={credentialHref}
        empty={emptyNotice}
        actions={
          <>
            <Button iconLeft='I082' href={app.docsUrl}>
              Docs
            </Button>
            {connect}
          </>
        }
      />
      {capabilities}
    </>
  )
}
