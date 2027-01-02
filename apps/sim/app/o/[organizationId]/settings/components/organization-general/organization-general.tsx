'use client'

import { useState } from 'react'
import { SettingsIdentitySection } from '@/components/settings/settings-identity-section'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { toastError } from '@/lib/api/client/error-toast'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { useRenameOrganization } from '@/hooks/queries/organization'
import { useUploadOrganizationLogo } from '@/hooks/queries/organization-logo'

/**
 * The organization's own settings: its logo and name, which its admins change. Members see both
 * read-only.
 */
export function OrganizationGeneral() {
  const { organization, viewer } = useOrganizationContext()
  const uploadLogo = useUploadOrganizationLogo(organization.id)
  const renameOrganization = useRenameOrganization()
  // The name comes from the server layout, not the query cache: keep a saved name until the route
  // refresh reads a different one, so the old name never flashes back.
  const [savedName, setSavedName] = useState<{ name: string; replaced: string } | null>(null)
  const name =
    savedName && savedName.replaced === organization.name ? savedName.name : organization.name

  return (
    <SettingsPanel>
      <SettingsIdentitySection
        noun='organization'
        name={name}
        logoUrl={organization.logo}
        canManage={viewer.isAdmin}
        isUploadingLogo={uploadLogo.isPending}
        onLogoSelect={(file) =>
          uploadLogo.mutate(file, { onError: (error) => toastError("Couldn't upload logo", error) })
        }
        onRename={async (next) => {
          await renameOrganization.mutateAsync({ orgId: organization.id, name: next })
          setSavedName({ name: next, replaced: organization.name })
        }}
      />
    </SettingsPanel>
  )
}
