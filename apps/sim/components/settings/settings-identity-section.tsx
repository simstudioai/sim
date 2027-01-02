'use client'

import { useRef, useState } from 'react'
import {
  avatarInitial,
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  focusRingOutsetClass,
  OverflowText,
  Spinner,
  Tooltip,
} from '@sim/emcn'
import { Camera, Pencil } from '@sim/emcn/icons'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { LOGO_ACCEPT_ATTRIBUTE } from '@/lib/uploads/client/logo-file'
import { getWorkspaceInitial } from '@/lib/workspaces/initials'

interface SettingsIdentitySectionProps {
  /** What is named, lowercase: `workspace` or `organization`. */
  noun: 'workspace' | 'organization'
  name: string
  logoUrl?: string | null
  /** Admins change the logo and name; everyone else sees both read-only. */
  canManage: boolean
  isUploadingLogo: boolean
  onLogoSelect: (file: File) => void
  /** Saves the new name; a rejection keeps the dialog open with the error. */
  onRename: (name: string) => Promise<unknown>
}

/** The logo and name rows a workspace's and an organization's General settings share. */
export function SettingsIdentitySection({
  noun,
  name,
  logoUrl,
  canManage,
  isUploadingLogo,
  onLogoSelect,
  onRename,
}: SettingsIdentitySectionProps) {
  const logoInputRef = useRef<HTMLInputElement>(null)
  const [isRenameOpen, setIsRenameOpen] = useState(false)
  const initial = noun === 'workspace' ? getWorkspaceInitial(name) : avatarInitial(name)
  const logo = <IdentityTile size='lg' initial={initial} logoUrl={logoUrl} alt={name} />

  return (
    <>
      <SettingsSection label={noun === 'workspace' ? 'Workspace' : 'Organization'}>
        <SettingsRow label='Logo'>
          {canManage ? (
            <>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type='button'
                    aria-label={`Change ${noun} logo`}
                    aria-busy={isUploadingLogo}
                    disabled={isUploadingLogo}
                    className={cn(
                      'group relative flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg',
                      focusRingOutsetClass
                    )}
                    onClick={() => logoInputRef.current?.click()}
                  >
                    {logo}
                    <span
                      className={cn(
                        'absolute inset-0 flex items-center justify-center bg-[var(--scrim)] transition-opacity',
                        isUploadingLogo ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      )}
                    >
                      {isUploadingLogo ? (
                        <Spinner className='text-white' />
                      ) : (
                        <Camera className='size-3.5 text-white' />
                      )}
                    </span>
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Content>{isUploadingLogo ? 'Uploading' : 'Change logo'}</Tooltip.Content>
              </Tooltip.Root>
              <input
                ref={logoInputRef}
                type='file'
                accept={LOGO_ACCEPT_ATTRIBUTE}
                className='hidden'
                disabled={isUploadingLogo}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) onLogoSelect(file)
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
              aria-label={`Rename ${noun}: ${name}`}
              onClick={() => setIsRenameOpen(true)}
            >
              <span className='block max-w-60 truncate'>{name}</span>
            </Chip>
          ) : (
            <OverflowText
              label={name}
              className='block max-w-[min(28rem,100cqw)] text-sm text-[var(--text-primary)]'
            />
          )}
        </SettingsRow>
      </SettingsSection>

      {canManage && (
        <RenameModal
          title={`Rename ${noun}`}
          errorFallback={`Couldn't rename ${noun}`}
          open={isRenameOpen}
          onOpenChange={setIsRenameOpen}
          currentName={name}
          onSave={onRename}
        />
      )}
    </>
  )
}

interface RenameModalProps {
  title: string
  /** The error line when a failed save gives no reason of its own. */
  errorFallback: string
  open: boolean
  onOpenChange: (open: boolean) => void
  currentName: string
  onSave: (name: string) => Promise<unknown>
}

/** A name dialog; a failed save keeps it open with the error. */
export function RenameModal({
  title,
  errorFallback,
  open,
  onOpenChange,
  currentName,
  onSave,
}: RenameModalProps) {
  const [name, setName] = useState(currentName)
  // Seed on each open: the modal stays mounted between opens.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setName(currentName)
  }

  const trimmed = name.trim()

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle={title}>
      <ChipModalHeader onClose={() => onOpenChange(false)}>{title}</ChipModalHeader>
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
          errorFallback,
          disabled: !trimmed || trimmed === currentName,
          onClick: () => onSave(trimmed),
        }}
      />
    </ChipModal>
  )
}
