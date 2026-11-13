import type { ReactNode } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Section } from '@sim/emcn/section'
import { PageOverflow } from '@sim/emcn-platform/page-column'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { credentialDescription } from '@/app/(product)/_lib/integrations/credential-display'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'

type CredentialListProps = {
  /**
   * The app whose page lists these credentials. Every row wears its mark, even a shared Google
   * credential first linked to another app.
   */
  providerId: string
  credentials: readonly IntegrationCredential[]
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
      <Section label='Connected credentials' size='default' empty={empty} actions={actions}>
        {credentials.map((credential) =>
          credentialHref ? (
            <ActivityRow
              key={credential.id}
              leading={<BrandMark providerId={providerId} />}
              title={credential.displayName}
              detail={credentialDescription(credential)}
              href={credentialHref(credential)}
            />
          ) : (
            <ActivityRow
              key={credential.id}
              leading={<BrandMark providerId={providerId} />}
              title={credential.displayName}
              detail={credentialDescription(credential)}
              onOpen={() => onOpen(credential)}
            />
          )
        )}
      </Section>
    </PageOverflow>
  )
}
