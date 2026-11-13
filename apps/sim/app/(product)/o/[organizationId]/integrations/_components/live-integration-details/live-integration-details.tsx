'use client'

import { type ComponentType, type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { EmptyState } from '@sim/emcn/empty-state'
import { ActionMenu } from '@sim/emcn/menu/action-menu'
import { ConfirmDialog } from '@sim/emcn/modal/confirm-dialog'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'
import { CredentialList } from '@/app/(product)/o/[organizationId]/integrations/_components/credential-list/credential-list'
import { IntegrationIdea } from '@/app/(product)/o/[organizationId]/integrations/_components/integration-idea/integration-idea'
import { ProviderHeading } from '@/app/(product)/o/[organizationId]/integrations/_components/provider-heading/provider-heading'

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
    example: string
  }
  /** Every credential the viewer holds for this app; absent until they load. */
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
  /** The open credential's page; `disconnect` asks before removing it. */
  renderCredential: (credential: IntegrationCredential, disconnect: () => void) => ReactNode
  onDisconnect: (credential: IntegrationCredential) => Promise<unknown>
  /** Suggested skills and agent templates, below the credentials. */
  capabilities?: ReactNode
}

/**
 * An app's page on live data, in the anatomy of the example page: the provider heading, an idea,
 * Docs and the ways to connect, the connected credentials and what the app can do, or one open
 * credential's own page.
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
  const hasOAuth = methods.some((method) => method.oauth)
  const connectLabel = hasOAuth ? 'Connect integration' : 'Create credential'

  if (accountId) {
    if (!credentials) return null
    const selected = credentials.find((credential) => credential.id === accountId)
    return (
      <>
        {selected ? (
          renderCredential(selected, () => setDisconnecting(selected))
        ) : (
          <EmptyState
            title='This account is no longer connected.'
            action={
              <Button width='full' href={integrationHref}>
                View integration
              </Button>
            }
          />
        )}
        <ConfirmDialog
          target={disconnecting}
          onClose={() => setDisconnecting(null)}
          title={(credential) => `Disconnect ${credential.displayName}`}
          description='People and workflows using this credential will lose access.'
          confirmLabel='Disconnect'
          pendingLabel='Disconnecting…'
          onConfirm={onDisconnect}
        />
      </>
    )
  }

  return (
    <>
      <ProviderHeading
        name={app.name}
        description={app.description}
        providerId={app.providerId}
        icon={app.icon}
      />
      <IntegrationIdea providerId={app.providerId} name={app.name} example={app.example} />
      <ControlBar>
        <Button size='sm' iconLeft='I082' href={app.docsUrl}>
          Docs
        </Button>
        {methods.length === 1 && hasOAuth ? (
          <Button iconLeft='I074' size='sm' disabled={pending} onClick={methods[0].onSelect}>
            {connectLabel}
          </Button>
        ) : methods.length > 0 ? (
          <ActionMenu
            label={connectLabel}
            triggerSize='sm'
            triggerVariant='outline'
            icon={null}
            disabled={pending}
            actions={methods.map((method) => ({
              id: method.id,
              label: method.label,
              onSelect: method.onSelect,
            }))}
          />
        ) : (
          unavailableReason && (
            <Button size='sm' iconLeft='I074' disabled disabledReason={unavailableReason}>
              Connect integration
            </Button>
          )
        )}
      </ControlBar>
      {credentials &&
        (!credentials.length && emptyNotice ? (
          <EmptyState title='No connected credentials' description={emptyNotice} />
        ) : (
          <CredentialList
            providerId={app.providerId}
            credentials={credentials}
            credentialHref={credentialHref}
          />
        ))}
      {capabilities}
    </>
  )
}
