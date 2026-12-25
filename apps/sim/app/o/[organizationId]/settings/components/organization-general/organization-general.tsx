'use client'

import { useRouter } from 'next/navigation'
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
  const router = useRouter()
  const uploadLogo = useUploadOrganizationLogo(organization.id)
  const renameOrganization = useRenameOrganization()

  return (
    <SettingsPanel>
      <SettingsIdentitySection
        noun='organization'
        name={organization.name}
        logoUrl={organization.logo}
        canManage={viewer.isAdmin}
        isUploadingLogo={uploadLogo.isPending}
        onLogoSelect={(file) =>
          uploadLogo.mutate(file, {
            onSuccess: () => router.refresh(),
            onError: (error) => toastError("Couldn't upload logo", error),
          })
        }
        onRename={(name) => renameOrganization.mutateAsync({ orgId: organization.id, name })}
      />
    </SettingsPanel>
  )
}
