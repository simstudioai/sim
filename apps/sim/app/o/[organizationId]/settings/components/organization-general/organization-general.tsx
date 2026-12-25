'use client'

import { useRef, useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  OverflowText,
  Spinner,
  Tooltip,
} from '@sim/emcn'
import { Camera, Pencil } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { getOrganizationInitial } from '@/lib/organizations/initials'
import { LOGO_ACCEPT_ATTRIBUTE } from '@/lib/uploads/client/logo-file'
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
  const logoInputRef = useRef<HTMLInputElement>(null)
  const [isRenameOpen, setIsRenameOpen] = useState(false)

  const canManage = viewer.isAdmin
  const logo = (
    <IdentityTile
      size='lg'
      initial={getOrganizationInitial(organization.name)}
      logoUrl={organization.logo}
      alt={organization.name}
    />
  )

  return (
    <>
      <SettingsPanel>
        <SettingsSection label='Organization'>
          <SettingsRow label='Logo'>
            {canManage ? (
              <>
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <button
                      type='button'
                      aria-label='Change organization logo'
                      aria-busy={uploadLogo.isPending}
                      disabled={uploadLogo.isPending}
                      className='group relative flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg'
                      onClick={() => logoInputRef.current?.click()}
                    >
                      {logo}
                      <div
                        className={cn(
                          'absolute inset-0 flex items-center justify-center bg-black/50 transition-opacity',
                          uploadLogo.isPending ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        )}
                      >
                        {uploadLogo.isPending ? (
                          <Spinner className='text-white' />
                        ) : (
                          <Camera className='size-3.5 text-white' />
                        )}
                      </div>
                    </button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    {uploadLogo.isPending ? 'Uploading' : 'Change logo'}
                  </Tooltip.Content>
                </Tooltip.Root>
                <input
                  ref={logoInputRef}
                  type='file'
                  accept={LOGO_ACCEPT_ATTRIBUTE}
                  className='hidden'
                  disabled={uploadLogo.isPending}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (!file) return
                    uploadLogo.mutate(file, {
                      onSuccess: () => router.refresh(),
                      onError: (error) => toastError("Couldn't upload logo", error),
                    })
                  }}
                />
              </>
            ) : (
              logo
            )}
          </SettingsRow>

          <SettingsRow label='Name'>
            {canManage ? (
              <Chip
                variant='border-shadow'
                rightIcon={Pencil}
                aria-label={`Rename organization: ${organization.name}`}
                onClick={() => setIsRenameOpen(true)}
              >
                <span className='block max-w-60 truncate'>{organization.name}</span>
              </Chip>
            ) : (
              <OverflowText
                label={organization.name}
                className='block max-w-[min(28rem,100cqw)] text-sm text-[var(--text-primary)]'
              />
            )}
          </SettingsRow>
        </SettingsSection>
      </SettingsPanel>

      {canManage && (
        <RenameOrganizationModal
          open={isRenameOpen}
          onOpenChange={setIsRenameOpen}
          organizationId={organization.id}
          currentName={organization.name}
        />
      )}
    </>
  )
}

interface RenameOrganizationModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: string
  currentName: string
}

/** Renames the organization; a failed save keeps the dialog open with the error. */
function RenameOrganizationModal({
  open,
  onOpenChange,
  organizationId,
  currentName,
}: RenameOrganizationModalProps) {
  const renameOrganization = useRenameOrganization()
  const [name, setName] = useState(currentName)
  // Seed on each open: the modal stays mounted between opens.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setName(currentName)
  }

  const trimmed = name.trim()

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Rename organization'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Rename organization</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          value={name}
          onChange={setName}
          maxLength={100}
          autoComplete='off'
          required
        />
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: 'Save',
          pendingLabel: 'Saving…',
          errorFallback: "Couldn't rename organization",
          disabled: !trimmed,
          onClick: () =>
            trimmed === currentName
              ? onOpenChange(false)
              : renameOrganization.mutateAsync({ orgId: organizationId, name: trimmed }),
        }}
      />
    </ChipModal>
  )
}
