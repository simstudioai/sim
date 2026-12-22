'use client'

import { useEffect, useRef, useState } from 'react'
import { ANONYMOUS_USER_ID } from '@sim/auth/principal'
import {
  Button,
  Chip,
  ChipCombobox,
  ChipDropdown,
  ChipLink,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  Input,
  Spinner,
  Switch,
  Tooltip,
} from '@sim/emcn'
import { ArrowUpRight, Camera, Check, CircleInfo, Pencil } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { getBrowserTimezone, getTimezoneOptions } from '@sim/utils/timezone'
import dynamic from 'next/dynamic'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { DESTRUCTIVE_HOVER_CLASS } from '@/components/settings/settings-header'
import { useSession } from '@/lib/auth/client'
import { signOutAndRedirect } from '@/lib/auth/sign-out'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { SIM_FOR_CHROME_URL } from '@/lib/navigation/browser-extension'
import { DeleteAccountModal } from '@/app/workspace/[workspaceId]/settings/components/general/components/delete-account-modal'
import { PrivacySettings } from '@/app/workspace/[workspaceId]/settings/components/general/components/privacy-settings'
import { TwoFactorSettings } from '@/app/workspace/[workspaceId]/settings/components/general/components/two-factor-settings'
import {
  generalViewParam,
  generalViewUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/general/search-params'
import {
  getTimezonePickerPresentation,
  timezonePreferenceFromPickerValue,
} from '@/app/workspace/[workspaceId]/settings/components/general/timezone-picker'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import type { SettingsAction } from '@/app/workspace/[workspaceId]/settings/components/settings-header/settings-header'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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

/**
 * Shared trigger width for the three appearance dropdowns (Theme, Timezone, Snap
 * to grid) so they line up as one column instead of three differently-sized
 * pills. Wide enough for the longest common timezone label.
 */
const DROPDOWN_TRIGGER_CLASS = 'w-[240px]'

interface PreferenceHintProps {
  label: string
  text: string
  src: string
  alt: string
  loop?: boolean
}

/** The info tooltip beside a canvas preference, with a short clip of what it does. */
function PreferenceHint({ label, text, src, alt, loop }: PreferenceHintProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type='button'
          aria-label={label}
          className='inline-flex cursor-default text-[var(--text-muted)]'
        >
          <CircleInfo className='size-[14px]' />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Content side='bottom' align='start'>
        <p>{text}</p>
        <Tooltip.Preview src={src} alt={alt} loop={loop} />
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

/**
 * Extracts initials from a user's name.
 * @param name - The user's full name
 * @returns Up to 2 characters: first letters of first and last name, or just the first letter
 */
function getInitials(name: string | undefined | null): string {
  if (!name?.trim()) return ''
  const parts = name.trim().split(' ')
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
  }
  return parts[0][0].toUpperCase()
}

export function General() {
  const router = useRouter()
  const { data: session } = useSession()
  const { hosted } = useDeploymentShape()

  const { data: profile, isLoading: isProfileLoading } = useUserProfile()
  const updateProfile = useUpdateUserProfile()

  const { data: settings, isLoading: isSettingsLoading } = useGeneralSettings()
  const updateSetting = useUpdateGeneralSetting()

  const isLoading = isProfileLoading || isSettingsLoading

  const isAuthDisabled = session?.user?.id === ANONYMOUS_USER_ID

  const [name, setName] = useState(profile?.name || '')
  const [isEditingName, setIsEditingName] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const prevProfileNameRef = useRef<string | undefined>(profile?.name)

  if (profile?.name && profile.name !== prevProfileNameRef.current) {
    prevProfileNameRef.current = profile.name
    setName(profile.name)
  }

  const [view, setView] = useQueryState(generalViewParam.key, {
    ...generalViewParam.parser,
    ...generalViewUrlKeys,
  })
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
            url ? 'Failed to update profile picture' : 'Failed to remove profile picture'
          )
        })
    },
    onError: (error: string) => {
      setUploadError(error)
      setTimeout(() => setUploadError(null), 5000)
    },
  })

  useEffect(() => {
    if (isEditingName && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditingName])

  const handleUpdateName = async () => {
    const trimmedName = name.trim()

    if (!trimmedName) {
      return
    }

    if (trimmedName === profile?.name) {
      setIsEditingName(false)
      return
    }

    try {
      await updateProfile.mutateAsync({ name: trimmedName })
      setIsEditingName(false)
    } catch (error) {
      logger.error('Error updating name:', error)
      setName(profile?.name || '')
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleUpdateName()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      handleCancelEdit()
    }
  }

  const handleCancelEdit = () => {
    setIsEditingName(false)
    setName(profile?.name || '')
  }

  const handleInputBlur = () => {
    handleUpdateName()
  }

  const handleResetPasswordConfirm = async () => {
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

  const handleThemeChange = async (value: string) => {
    await updateSetting.mutateAsync({ key: 'theme', value: value as 'system' | 'light' | 'dark' })
  }

  const handleTimezoneChange = async (value: string) => {
    const timezone = timezonePreferenceFromPickerValue(value)
    if (timezone === undefined) return
    await updateSetting.mutateAsync({
      key: 'timezone',
      value: timezone,
    })
  }

  const handleAutoConnectChange = async (checked: boolean) => {
    if (checked !== settings?.autoConnect && !updateSetting.isPending) {
      await updateSetting.mutateAsync({ key: 'autoConnect', value: checked })
    }
  }

  const handleAutoFocusOnClickChange = async (checked: boolean) => {
    if (checked !== settings?.autoFocusOnClick && !updateSetting.isPending) {
      await updateSetting.mutateAsync({ key: 'autoFocusOnClick', value: checked })
    }
  }

  const handleSnapToGridChange = async (value: string) => {
    const newValue = Number.parseInt(value, 10)
    if (newValue !== settings?.snapToGridSize && !updateSetting.isPending) {
      await updateSetting.mutateAsync({ key: 'snapToGridSize', value: newValue })
    }
  }

  const handleShowActionBarChange = async (checked: boolean) => {
    if (checked !== settings?.showActionBar && !updateSetting.isPending) {
      await updateSetting.mutateAsync({ key: 'showActionBar', value: checked })
    }
  }

  const handleErrorNotificationsChange = async (checked: boolean) => {
    if (checked !== settings?.errorNotificationsEnabled && !updateSetting.isPending) {
      await updateSetting.mutateAsync({ key: 'errorNotificationsEnabled', value: checked })
    }
  }

  const imageUrl = profilePictureUrl || profile?.image

  if (view === 'authorized-apps' && !isAuthDisabled) {
    return <AuthorizedApps onBack={() => setView(null, { history: 'replace' })} />
  }

  if (view === 'organization-accounts' && !isAuthDisabled) {
    return <OrganizationAccounts onBack={() => setView(null, { history: 'replace' })} />
  }

  const actions: SettingsAction[] = [
    ...(hosted
      ? [
          {
            id: 'home-page',
            text: 'Home page',
            onSelect: () => window.open('/?home', '_blank', 'noopener,noreferrer'),
          },
        ]
      : []),
    ...(session?.user?.id && !isAuthDisabled
      ? [
          { id: 'sign-out', text: 'Sign out', onSelect: () => signOutAndRedirect(router.push) },
          {
            id: 'reset-password',
            text: 'Reset password',
            onSelect: () => setShowResetPasswordModal(true),
            disabled: !profile?.email,
          },
        ]
      : []),
  ]

  if (isLoading) {
    return <SettingsPanel actions={actions} />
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
        <SettingsSection label='Profile'>
          <div className='flex flex-col gap-3'>
            <div className='flex items-center gap-3'>
              <div className='relative'>
                <button
                  type='button'
                  aria-label='Change profile picture'
                  className={cn(
                    'group relative flex size-9 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full transition-colors hover-hover:bg-[var(--bg)]',
                    !imageUrl && 'border border-[var(--border)]'
                  )}
                  onClick={handleProfilePictureClick}
                >
                  {(() => {
                    if (imageUrl) {
                      return (
                        <Image
                          src={imageUrl}
                          alt={profile?.name || 'User'}
                          width={36}
                          height={36}
                          unoptimized
                          className={`size-full object-cover transition-opacity duration-300 ${
                            isUploadingProfilePicture ? 'opacity-50' : 'opacity-100'
                          }`}
                        />
                      )
                    }
                    return (
                      <span className='text-sm text-[var(--text-primary)]'>
                        {getInitials(profile?.name) || ''}
                      </span>
                    )
                  })()}
                  <div
                    className={`absolute inset-0 flex items-center justify-center rounded-full bg-black/50 transition-opacity ${
                      isUploadingProfilePicture
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {isUploadingProfilePicture ? (
                      <Spinner className='text-white' />
                    ) : (
                      <Camera className='size-4 text-white' />
                    )}
                  </div>
                </button>
                <Input
                  type='file'
                  accept='image/png,image/jpeg,image/jpg'
                  className='hidden'
                  ref={profilePictureInputRef}
                  onChange={handleProfilePictureChange}
                  disabled={isUploadingProfilePicture}
                />
              </div>
              <div className='flex flex-1 flex-col justify-center gap-0.5'>
                <div className='flex items-center gap-2'>
                  {isEditingName ? (
                    <>
                      <div className='relative inline-flex'>
                        <span className='invisible text-sm whitespace-pre' aria-hidden='true'>
                          {name || ' '}
                        </span>
                        <input
                          ref={inputRef}
                          aria-label='Your name'
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          onKeyDown={handleKeyDown}
                          onBlur={handleInputBlur}
                          className='absolute top-0 left-0 size-full border-0 bg-transparent p-0 text-sm outline-hidden focus:ring-0 focus:outline-hidden focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-hidden'
                          maxLength={100}
                          disabled={updateProfile.isPending}
                          autoComplete='off'
                          autoCorrect='off'
                          autoCapitalize='off'
                          spellCheck='false'
                        />
                      </div>
                      <Button
                        variant='ghost'
                        className='size-[14px] shrink-0 p-0'
                        onClick={handleUpdateName}
                        disabled={updateProfile.isPending}
                        aria-label='Save name'
                      >
                        <Check className='size-[14px]' />
                      </Button>
                    </>
                  ) : (
                    <>
                      <h3 className='text-sm'>{profile?.name || ''}</h3>
                      <Button
                        variant='ghost'
                        className='size-[14px] shrink-0 p-0'
                        onClick={() => setIsEditingName(true)}
                        aria-label='Edit name'
                      >
                        <Pencil className='size-[14px]' />
                      </Button>
                    </>
                  )}
                </div>
                <p className='text-sm text-[var(--text-tertiary)]'>{profile?.email || ''}</p>
              </div>
            </div>
            {uploadError && <p className='text-sm text-[var(--text-error)]'>{uploadError}</p>}
          </div>
        </SettingsSection>

        <SettingsSection label='Preferences'>
          <div className='flex flex-col gap-4'>
            <SettingsRow label='Theme'>
              <div className={DROPDOWN_TRIGGER_CLASS}>
                <ChipDropdown
                  aria-label='Theme'
                  align='start'
                  fullWidth
                  value={settings?.theme}
                  onChange={handleThemeChange}
                  placeholder='Select theme'
                  options={[
                    { label: 'System', value: 'system' },
                    { label: 'Light', value: 'light' },
                    { label: 'Dark', value: 'dark' },
                  ]}
                />
              </div>
            </SettingsRow>

            <SettingsRow label='Timezone'>
              <div className={DROPDOWN_TRIGGER_CLASS}>
                <ChipCombobox
                  align='start'
                  matchTriggerWidth={false}
                  searchable
                  searchPlaceholder='Search timezones'
                  value={timezonePicker.value}
                  onChange={handleTimezoneChange}
                  placeholder='Select timezone'
                  options={timezonePicker.options}
                />
              </div>
            </SettingsRow>

            <SettingsRow
              label='Auto-connect on drop'
              htmlFor='auto-connect'
              accessory={
                <PreferenceHint
                  label='About auto-connect on drop'
                  text='Automatically connect blocks when dropped near each other'
                  src='/tooltips/auto-connect-on-drop.mp4'
                  alt='Auto-connect on drop example'
                  loop
                />
              }
            >
              <Switch
                id='auto-connect'
                checked={settings?.autoConnect ?? true}
                onCheckedChange={handleAutoConnectChange}
              />
            </SettingsRow>

            <SettingsRow
              label='Auto-focus on click'
              htmlFor='auto-focus-on-click'
              accessory={
                <PreferenceHint
                  label='About auto-focus on click'
                  text='Center the canvas on a block when you click it'
                  src='/tooltips/auto-focus-on-click.mp4'
                  alt='Auto-focus on click example'
                  loop
                />
              }
            >
              <Switch
                id='auto-focus-on-click'
                checked={settings?.autoFocusOnClick ?? true}
                onCheckedChange={handleAutoFocusOnClickChange}
              />
            </SettingsRow>

            <SettingsRow
              label='Canvas error notifications'
              htmlFor='error-notifications'
              accessory={
                <PreferenceHint
                  label='About canvas error notifications'
                  text='Show error popups on blocks when a workflow run fails'
                  src='/tooltips/canvas-error-notification.mp4'
                  alt='Canvas error notification example'
                />
              }
            >
              <Switch
                id='error-notifications'
                checked={settings?.errorNotificationsEnabled ?? true}
                onCheckedChange={handleErrorNotificationsChange}
              />
            </SettingsRow>

            <SettingsRow label='Snap to grid'>
              <div className={DROPDOWN_TRIGGER_CLASS}>
                <ChipDropdown
                  aria-label='Snap to grid'
                  align='start'
                  fullWidth
                  value={String(snapToGridValue)}
                  onChange={handleSnapToGridChange}
                  placeholder='Select size'
                  options={[
                    { label: 'Off', value: '0' },
                    { label: '10px', value: '10' },
                    { label: '20px', value: '20' },
                    { label: '30px', value: '30' },
                    { label: '40px', value: '40' },
                    { label: '50px', value: '50' },
                  ]}
                />
              </div>
            </SettingsRow>

            <SettingsRow label='Show canvas controls' htmlFor='show-action-bar'>
              <Switch
                id='show-action-bar'
                checked={settings?.showActionBar ?? true}
                onCheckedChange={handleShowActionBarChange}
              />
            </SettingsRow>
          </div>
        </SettingsSection>

        {hosted && (
          <SettingsSection label='Chrome'>
            <div className='flex flex-col gap-4'>
              <SettingsRow label='Sim for Chrome'>
                <ChipLink
                  href={SIM_FOR_CHROME_URL}
                  target='_blank'
                  rel='noopener noreferrer'
                  rightIcon={ArrowUpRight}
                >
                  Chrome Web Store
                </ChipLink>
              </SettingsRow>
              <SettingsRow label='Sim Home in new tabs'>
                <ChipLink
                  href='https://docs.sim.ai/browser-extension#open-sim-home-in-new-tabs'
                  target='_blank'
                  rel='noopener noreferrer'
                  rightIcon={ArrowUpRight}
                >
                  Setup guide
                </ChipLink>
              </SettingsRow>
            </div>
          </SettingsSection>
        )}

        <PrivacySettings />

        {!isAuthDisabled && (
          <SettingsSection label='Account'>
            <div className='flex flex-col gap-4'>
              <TwoFactorSettings />
              <SettingsRow label='Authorized apps'>
                <Chip onClick={() => setView('authorized-apps')}>Manage</Chip>
              </SettingsRow>
              <SettingsRow label='Connected organization accounts'>
                <Chip onClick={() => setView('organization-accounts')}>Manage</Chip>
              </SettingsRow>
              <SettingsRow label='Delete account'>
                <Chip
                  className={DESTRUCTIVE_HOVER_CLASS}
                  onClick={() => setShowDeleteAccountModal(true)}
                >
                  Delete
                </Chip>
              </SettingsRow>
            </div>
          </SettingsSection>
        )}
      </SettingsPanel>

      <ChipModal
        open={showResetPasswordModal}
        onOpenChange={setShowResetPasswordModal}
        srTitle='Reset Password'
      >
        <ChipModalHeader onClose={() => setShowResetPasswordModal(false)}>
          Reset Password
        </ChipModalHeader>
        <ChipModalBody>
          <p className='px-2 text-sm text-[var(--text-secondary)]'>
            A password reset link will be sent to{' '}
            <span className='text-[var(--text-primary)]'>{profile?.email}</span>. Click the link in
            the email to create a new password.
          </p>
          <ChipModalError>{resetPassword.error?.message}</ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={() => setShowResetPasswordModal(false)}
          cancelDisabled={resetPassword.isPending || resetPassword.isSuccess}
          primaryAction={{
            label: resetPassword.isPending
              ? 'Sending...'
              : resetPassword.isSuccess
                ? 'Sent'
                : 'Send Reset Email',
            onClick: handleResetPasswordConfirm,
            disabled: resetPassword.isPending || resetPassword.isSuccess,
          }}
        />
      </ChipModal>

      <DeleteAccountModal
        open={showDeleteAccountModal}
        onOpenChange={setShowDeleteAccountModal}
        email={profile?.email || ''}
      />
    </>
  )
}
