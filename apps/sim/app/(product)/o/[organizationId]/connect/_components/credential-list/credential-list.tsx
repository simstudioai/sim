'use client'

import type { ReactNode } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { useSavedTokenExpiryLabel } from '@/app/(product)/_lib/data/saved-token-expiry'
import { credentialDescription } from '@/app/(product)/_lib/integrations/credential-display'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'

type CredentialListProps = {
  /**
   * The app whose page lists these credentials. Every row wears its mark, even a shared Google
   * credential first linked to another app.
   */
  providerId: string
  /**
   * Absent until they read, and when that fails: the header and its actions stand, with no rows and
   * no empty line, since nothing is known yet to be missing.
   */
  credentials: readonly IntegrationCredential[] | undefined
  /** Docs and Connect, always both, on the header's right (L423–425). */
  actions: ReactNode
  /** Why nothing is listed, where the viewer cannot connect their own. */
  empty?: string
} & (
  | {
      /** Each row's own address, so a live row is a link. */
      credentialHref: (credential: IntegrationCredential) => string
      onOpen?: never
    }
  | { credentialHref?: never; onOpen: (credential: IntegrationCredential) => void }
)

/** An app's connected credentials (L411): a fixed default-size Section of activity rows, no count. */
export function CredentialList({
  providerId,
  credentials,
  actions,
  empty = 'No connected credentials yet',
  credentialHref,
  onOpen,
}: CredentialListProps) {
  return (
    <PageOverflow>
      <Section
        label='Connected credentials'
        size='default'
        empty={credentials ? empty : ''}
        actions={actions}
      >
        {credentials?.map((credential) => (
          <CredentialRow
            key={credential.id}
            providerId={providerId}
            credential={credential}
            href={credentialHref?.(credential)}
            onOpen={onOpen && (() => onOpen(credential))}
          />
        ))}
      </Section>
    </PageOverflow>
  )
}

interface CredentialRowProps {
  providerId: string
  credential: IntegrationCredential
  href?: string
  onOpen?: () => void
}

/**
 * One credential, captioned with Reconnect needed when its provider revoked it, else with how long
 * its saved token has left when its vendor stated it.
 */
function CredentialRow({ providerId, credential, href, onOpen }: CredentialRowProps) {
  const expiryLabel = useSavedTokenExpiryLabel(credential.expiresAt)
  const caption = credential.status === 'needs_reauth' ? 'Reconnect needed' : expiryLabel
  return href ? (
    <ActivityRow
      leading={<BrandMark providerId={providerId} />}
      title={credential.displayName}
      detail={credentialDescription(credential)}
      textMetadata={caption}
      href={href}
    />
  ) : (
    <ActivityRow
      leading={<BrandMark providerId={providerId} />}
      title={credential.displayName}
      detail={credentialDescription(credential)}
      textMetadata={caption}
      onOpen={() => onOpen?.()}
    />
  )
}
