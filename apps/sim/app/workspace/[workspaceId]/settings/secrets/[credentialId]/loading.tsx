'use client'

import { ChipLink } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { useParams } from 'next/navigation'
import { CredentialDetailLayout } from '@/app/workspace/[workspaceId]/components/credential-detail'

/**
 * Serves both the route transition into a secret and the in-page Suspense boundary the
 * detail's `useQueryState` needs, so the chrome never flashes between the two.
 */
export default function SecretDetailLoading() {
  const { workspaceId } = useParams<{ workspaceId: string }>()

  return (
    <CredentialDetailLayout
      settings
      back={
        <ChipLink href={`/workspace/${workspaceId}/settings/secrets`} leftIcon={ArrowLeft}>
          Secrets
        </ChipLink>
      }
    >
      {null}
    </CredentialDetailLayout>
  )
}
