'use client'

import { useState } from 'react'
import { ANONYMOUS_USER_ID } from '@sim/auth/principal'
import {
  Avatar,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  OverflowText,
  Spinner,
  Switch,
} from '@sim/emcn'
import { ArrowUpRight, Camera, LogOut, Pencil, Trash } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getBrowserTimezone, getTimezoneOptions } from '@sim/utils/timezone'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { ResourceLoadError } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { useSettingsSubview } from '@/components/settings/use-settings-subview'
import { toastError } from '@/lib/api/client/error-toast'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { signOutAndRedirect } from '@/lib/auth/sign-out'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { SIM_FOR_CHROME_URL } from '@/lib/navigation/browser-extension'
import { generalViewParam } from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { DeleteAccountModal } from '@/app/workspace/[workspaceId]/settings/components/general/components/delete-account-modal'
import { PrivacySettings } from '@/app/workspace/[workspaceId]/settings/components/general/components/privacy-settings'
import { TwoFactorSettings } from '@/app/workspace/[workspaceId]/settings/components/general/components/two-factor-settings'
import {
  getTimezonePickerPresentation,
  timezonePreferenceFromPickerValue,
} from '@/app/workspace/[workspaceId]/settings/components/general/timezone-picker'
import { useProfilePictureUpload } from '@/app/workspace/[workspaceId]/settings/hooks/use-profile-picture-upload'
import { useGeneralSettings, useUpdateGeneralSetting } from '@/hooks/queries/general-settings'
import {
  useResetPassword,
  useUpdateUserProfile,
  useUserProfile,
} from '@/hooks/queries/user-profile'

/** `loading` gives the view its own boundary; the section page has none to suspend into. */
const AuthorizedApps = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/settings/components/authorized-apps/authorized-apps').then(
      (module) => module.AuthorizedApps
    ),
  { loading: () => null }
)

const OrganizationAccounts = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/settings/components/organization-accounts/organization-accounts').then(
      (module) => module.OrganizationAccounts
    ),
  { loading: () => null }
)

const logger = createLogger('General')

/** Human-friendly timezone options for the picker, common zones first. */
const TIMEZONE_OPTIONS = getTimezoneOptions()

const THEME_OPTIONS = [
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
  { label: 'System', value: 'system' },
]

const SNAP_OPTIONS = [
  { label: 'Off', value: '0' },
  { label: '10px', value: '10' },
  { label: '20px', value: '20' },
  { label: '30px', value: '30' },
  { label: '40px', value: '40' },
  { label: '50px', value: '50' },
]

/** The shown label of a picker's value, so its trigger's accessible name carries the selection. */
function optionLabel(options: readonly { label: string; value: string }[], value?: string) {
  return options.find((option) => option.value === value)?.label ?? 'None'
}

export function General() {
  const router = useRouter()
  const { data: session } = useSession()
  const { hosted } = useDeploymentShape()

  const profileQuery = useUserProfile()
  const updateProfile = useUpdateUserProfile()

  const settingsQuery = useGeneralSettings()
  const updateSetting = useUpdateGeneralSetting()

  const profileBlocked = isBlockingQueryError(profileQuery)
  const settingsBlocked = isBlockingQueryError(settingsQuery)
  const profile = profileBlocked ? undefined : profileQuery.data
  const settings = settingsBlocked ? undefined : settingsQuery.data
  const isLoading = profileQuery.isLoading || settingsQuery.isLoading

  const isAuthDisabled = session?.user?.id === ANONYMOUS_USER_ID

  const [showNameModal, setShowNameModal] = useState(false)

  const subview = useSettingsSubview({ idParam: generalViewParam.key })
  const [showResetPasswordModal, setShowResetPasswordModal] = useState(false)
  const resetPassword = useResetPassword()

  const [showDeleteAccountModal, setShowDeleteAccountModal] = useState(false)

  const [uploadError, setUploadError] = useState<string | null>(null)

  const snapToGridValue = settings?.snapToGridSize ?? 0

  const {
    previewUrl: profilePictureUrl,
    fileInputRef: profilePictureInputRef,
    handleThumbnailClick: handleProfilePictureClick,
    handleFileChange: handleProfilePictureChange,
    isUploading: isUploadingProfilePicture,
  } = useProfilePictureUpload({
    currentImage: profile?.image || null,
    onUpload: (url: string | null) => {
      updateProfile
        .mutateAsync({ image: url })
        .then(() => {
          setUploadError(null)
        })
        .catch(() => {
          setUploadError(
            url
              ? "Couldn't update profile picture. Try again"
              : "Couldn't remove profile picture. Try again"
          )
        })
    },
    onError: (error: string) => {
      setUploadError(error)
      setTimeout(() => setUploadError(null), 5000)
    },
  })

  const handleResetPasswordConfirm = () => {
    if (!profile?.email) return

    resetPassword.mutate(
      {
        email: profile.email,
        redirectTo: `${getBaseUrl()}/reset-password`,
      },
      {
        onSuccess: () => {
          setTimeout(() => {
            setShowResetPasswordModal(false)
            resetPassword.reset()
          }, 1500)
        },
        onError: (error) => {
          logger.error('Error resetting password:', error)
          setTimeout(() => resetPassword.reset(), 5000)
        },
      }
    )
  }

  const handleThemeChange = (value: string) => {
    updateSetting.mutate(
      { key: 'theme', value: value as 'system' | 'light' | 'dark' },
      { onError: (error) => toastError("Couldn't save your theme", error) }
    )
  }

  const handleTimezoneChange = (value: string) => {
    const timezone = timezonePreferenceFromPickerValue(value)
    if (timezone === undefined) return
    updateSetting.mutate(
      { key: 'timezone', value: timezone },
      { onError: (error) => toastError("Couldn't save your time zone", error) }
    )
  }

  const handleAutoConnectChange = (checked: boolean) => {
    if (checked === settings?.autoConnect || updateSetting.isPending) return
    updateSetting.mutate(
      { key: 'autoConnect', value: checked },
      { onError: (error) => toastError("Couldn't save auto-connect", error) }
    )
  }

  const handleSnapToGridChange = (value: string) => {
    const newValue = Number.parseInt(value, 10)
    if (newValue === settings?.snapToGridSize || updateSetting.isPending) return
    updateSetting.mutate(
      { key: 'snapToGridSize', value: newValue },
      { onError: (error) => toastError("Couldn't save snap to grid", error) }
    )
  }

  const imageUrl = profilePictureUrl || profile?.image

  if (subview.id === 'authorized-apps' && !isAuthDisabled) {
    return <AuthorizedApps onBack={subview.close} />
  }

  if (subview.id === 'organization-accounts' && !isAuthDisabled) {
    return <OrganizationAccounts onBack={subview.close} />
  }

  // Settings routes are signed in, so Sign out paints with the header instead of after the session.
  const actions: SettingsAction[] = !isAuthDisabled
    ? [
        {
          id: 'sign-out',
          label: 'Sign out',
          icon: LogOut,
          onSelect: () => signOutAndRedirect(router.push),
        },
      ]
    : []

  const loadError = profileQuery.error ?? settingsQuery.error
  const loadNotice = loadError ? (
    <ResourceLoadError
      message={getUserFacingErrorMessage(loadError, "Couldn't load preferences")}
      isRetrying={profileQuery.isFetching || settingsQuery.isFetching}
      onRetry={() => {
        if (profileQuery.error) void profileQuery.refetch()
        if (settingsQuery.error) void settingsQuery.refetch()
      }}
    />
  ) : null

  if (isLoading || profileBlocked || settingsBlocked) {
    return <SettingsPanel actions={actions}>{loadNotice}</SettingsPanel>
  }

  const browserTimezone = getBrowserTimezone()
  const savedTimezone = settings?.timezone ?? null
  const timezonePicker = getTimezonePickerPresentation(
    savedTimezone,
    browserTimezone,
    TIMEZONE_OPTIONS
  )

  return (
    <>
      <SettingsPanel actions={actions}>
        {loadNotice}
        <SettingsSection label='Profile'>
          <SettingsRow
            label='Picture'
            description={
              uploadError ? (
                <span className='text-[var(--text-error)]'>{uploadError}</span>
              ) : undefined
            }
          >
            <button
              type='button'
              aria-label='Change profile picture'
              className='group relative flex size-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full'
              onClick={handleProfilePictureClick}
            >
              <Avatar
                size='md'
                name={profile?.name || profile?.email || ''}
                src={imageUrl}
                aria-hidden
              />
              <div
                className={cn(
                  'absolute inset-0 flex items-center justify-center rounded-full bg-black/50 transition-opacity',
                  isUploadingProfilePicture ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                )}
              >
                {isUploadingProfilePicture ? (
                  <Spinner className='text-white' />
                ) : (
                  <Camera className='size-3.5 text-white' />
                )}
              </div>
            </button>
            <input
              type='file'
              accept='image/png,image/jpeg,image/jpg'
              className='hidden'
              ref={profilePictureInputRef}
              onChange={handleProfilePictureChange}
              disabled={isUploadingProfilePicture}
            />
          </SettingsRow>

          <SettingsRow label='Name'>
            <Chip
              variant='border-shadow'
              rightIcon={Pencil}
              aria-label={`Edit name: ${profile?.name ?? ''}`}
              onClick={() => setShowNameModal(true)}
            >
              {profile?.name ? (
                <span className='block max-w-60 truncate'>{profile.name}</span>
              ) : (
                <span className='text-[var(--text-muted)]'>Add name</span>
              )}
            </Chip>
          </SettingsRow>

          <SettingsRow label='Email'>
            <OverflowText
              label={profile?.email || ''}
              className='block max-w-[min(28rem,100cqw)] text-sm text-[var(--text-primary)]'
            />
          </SettingsRow>
        </SettingsSection>

        <SettingsSection label='Appearance'>
          <SettingsRow label='Theme'>
            <div className='w-45'>
              <ChipDropdown
                aria-label={`Theme: ${optionLabel(THEME_OPTIONS, settings?.theme)}`}
                align='start'
                fullWidth
                value={settings?.theme}
                onChange={handleThemeChange}
                placeholder='Select theme'
                options={THEME_OPTIONS}
              />
            </div>
          </SettingsRow>

          <SettingsRow label='Time zone'>
            {/* As wide as its menu: an `Auto: UTC (GMT+00:00)` label clips in the 180px select. */}
            <div className='w-60'>
              <ChipDropdown
                aria-label={`Timezone: ${optionLabel(timezonePicker.options, timezonePicker.value)}`}
                align='start'
                fullWidth
                searchable
                searchPlaceholder='Search timezones…'
                value={timezonePicker.value}
                onChange={handleTimezoneChange}
                placeholder='Select timezone'
                options={timezonePicker.options}
              />
            </div>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection label='Canvas'>
          <SettingsRow
            label='Auto-connect on drop'
            htmlFor='auto-connect'
            description='Connect a block to the nearest one when you drop it'
          >
            <Switch
              id='auto-connect'
              checked={settings?.autoConnect ?? true}
              onCheckedChange={handleAutoConnectChange}
            />
          </SettingsRow>

          <SettingsRow label='Snap to grid'>
            <div className='w-45'>
              <ChipDropdown
                aria-label={`Snap to grid: ${optionLabel(SNAP_OPTIONS, String(snapToGridValue))}`}
                align='start'
                fullWidth
                value={String(snapToGridValue)}
                onChange={handleSnapToGridChange}
                placeholder='Select size'
                options={SNAP_OPTIONS}
              />
            </div>
          </SettingsRow>
        </SettingsSection>

        {hosted && (
          <SettingsSection label='Chrome'>
            <SettingsRow label='Sim for Chrome'>
              <ChipLink
                variant='border-shadow'
                href={SIM_FOR_CHROME_URL}
                target='_blank'
                rel='noopener noreferrer'
                leftIcon={ArrowUpRight}
              >
                Chrome Web Store
              </ChipLink>
            </SettingsRow>
          </SettingsSection>
        )}

        <PrivacySettings />

        {!isAuthDisabled && (
          <SettingsSection label='Account'>
            <SettingsRow label='Password'>
              <Chip
                variant='border-shadow'
                disabled={!profile?.email}
                disabledReason={profile?.email ? undefined : "Your email hasn't loaded"}
                onClick={() => setShowResetPasswordModal(true)}
              >
                Reset
              </Chip>
            </SettingsRow>
            <TwoFactorSettings />
            <SettingsRow label='Authorized apps'>
              <Chip variant='border-shadow' onClick={() => subview.open('authorized-apps')}>
                Manage
              </Chip>
            </SettingsRow>
            <SettingsRow
              label='Organization accounts'
              description='Disconnect accounts you connected for an organization'
            >
              <Chip variant='border-shadow' onClick={() => subview.open('organization-accounts')}>
                Manage
              </Chip>
            </SettingsRow>
            <SettingsRow
              label='Delete account'
              description='Permanently delete your account and its data'
            >
              <Chip
                variant='border-shadow'
                destructiveHover
                leftIcon={Trash}
                onClick={() => setShowDeleteAccountModal(true)}
              >
                Delete
              </Chip>
            </SettingsRow>
          </SettingsSection>
        )}
      </SettingsPanel>

      <ChipConfirmModal
        open={showResetPasswordModal}
        onOpenChange={setShowResetPasswordModal}
        title='Reset password'
        text={[
          'A password reset link is sent to ',
          { text: profile?.email ?? 'your email', bold: true },
        ]}
        defaultAction='confirm'
        confirm={{
          label: resetPassword.isSuccess ? 'Sent' : 'Send reset email',
          variant: 'primary',
          onClick: handleResetPasswordConfirm,
          pending: resetPassword.isPending,
          pendingLabel: 'Sending…',
          disabled: resetPassword.isSuccess,
        }}
      >
        <ChipModalError>
          {resetPassword.error &&
            getUserFacingErrorMessage(
              resetPassword.error,
              "Couldn't send the reset email. Try again"
            )}
        </ChipModalError>
      </ChipConfirmModal>

      <EditNameModal
        open={showNameModal}
        onOpenChange={setShowNameModal}
        initialName={profile?.name ?? ''}
      />

      <DeleteAccountModal
        open={showDeleteAccountModal}
        onOpenChange={setShowDeleteAccountModal}
        email={profile?.email || ''}
      />
    </>
  )
}

interface EditNameModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialName: string
}

/** Edits the signed-in person's display name; a failed save keeps the dialog open with the error. */
function EditNameModal({ open, onOpenChange, initialName }: EditNameModalProps) {
  const updateProfile = useUpdateUserProfile()
  const [name, setName] = useState(initialName)
  const [error, setError] = useState<string | null>(null)
  // Seed on each open: the modal stays mounted between opens.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) {
      setName(initialName)
      setError(null)
    }
  }

  const trimmed = name.trim()
  const close = () => onOpenChange(false)

  const handleSave = () => {
    if (!trimmed || updateProfile.isPending) return
    if (trimmed === initialName) {
      close()
      return
    }
    setError(null)
    updateProfile.mutate(
      { name: trimmed },
      {
        onSuccess: close,
        onError: (err) => setError(getUserFacingErrorMessage(err, "Couldn't save your name")),
      }
    )
  }

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Edit name'>
      <ChipModalHeader onClose={close}>Edit name</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          value={name}
          onChange={setName}
          maxLength={100}
          autoComplete='off'
          disabled={updateProfile.isPending}
          required
        />
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        cancelDisabled={updateProfile.isPending}
        primaryAction={{
          label: updateProfile.isPending ? 'Saving…' : 'Save',
          onClick: handleSave,
          disabled: !trimmed || updateProfile.isPending,
        }}
      />
    </ChipModal>
  )
}
