'use client'

import { type ChangeEventHandler, useRef, useState } from 'react'
import { Avatar } from '@sim/emcn/avatar'
import { Button } from '@sim/emcn/button'
import { ControlRow } from '@sim/emcn/button/control-row'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { Icon } from '@sim/emcn/icon'
import { toast } from '@/lib/toast/sink'
import { useInterfacePreferences } from '@/app/(product)/_components/session/interface-preferences'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'

const NAME_MAX_LENGTH = 100
const MAX_PICTURE_BYTES = 5 * 1024 * 1024
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/svg+xml', 'image/webp']

interface ProfileFormProps {
  name: string
  email: string
  picture?: string | null
  uploading?: boolean
  onPictureChange: ChangeEventHandler<HTMLInputElement>
  onSaveName: (name: string) => void | Promise<void>
}

export function ProfileForm({
  name,
  email,
  picture,
  uploading,
  onPictureChange,
  onSaveName,
}: ProfileFormProps) {
  const picker = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const displayName = name || email
  return (
    <SettingsSection title='Profile'>
      <SettingsRow label='Picture' description='Set your profile picture'>
        <ControlRow
          render={<button type='button' />}
          accessibleLabel={uploading ? 'Uploading profile picture' : 'Change profile picture'}
          onClick={uploading ? undefined : () => picker.current?.click()}
          leading={
            displayName ? (
              <Avatar name={displayName} src={picture ?? undefined} />
            ) : (
              <Icon name='I074' />
            )
          }
        />
        <input
          ref={picker}
          hidden
          type='file'
          aria-label='Set your profile picture'
          accept={PICTURE_TYPES.join(',')}
          disabled={uploading}
          onChange={onPictureChange}
        />
      </SettingsRow>
      <SettingsRow label='Name' description='Set your display name'>
        <Button iconRight='I036' onClick={() => setEditing(true)}>
          {name || 'Set name'}
        </Button>
        <Dialog
          open={editing}
          onOpenChange={setEditing}
          variant='form'
          title='Edit display name'
          confirmLabel='Save'
          onConfirm={async (values) => {
            const value = values.get('name')
            const nextName = typeof value === 'string' ? value.trim() : ''
            if (nextName !== name) await onSaveName(nextName)
          }}
        >
          <TextField
            placeholder='Your name'
            name='name'
            label='Display name'
            defaultValue={name}
            maxLength={NAME_MAX_LENGTH}
            required
            pattern={'.*\\S.*'}
          />
        </Dialog>
      </SettingsRow>
      <SettingsRow label='Email' description='Your account email'>
        <span data-type='T067'>{email || '—'}</span>
      </SettingsRow>
    </SettingsSection>
  )
}

interface ProfileSettingsProps {
  name?: string
  email?: string
  image?: string | null
}

export function ProfileSettings({ name, email, image }: ProfileSettingsProps) {
  const preferences = useInterfacePreferences()
  if (!preferences) throw new Error('Profile needs interface preferences')
  return (
    <ProfileForm
      name={preferences.profileName ?? name ?? ''}
      email={email ?? ''}
      picture={preferences.picture ?? image}
      onSaveName={preferences.setProfileName}
      onPictureChange={({ currentTarget }) => {
        const file = currentTarget.files?.[0]
        if (!file) return
        if (file.size > MAX_PICTURE_BYTES) {
          toast.error(`File "${file.name}" is too large. Maximum size is 5MB.`)
        } else if (!PICTURE_TYPES.includes(file.type)) {
          toast.error(`File "${file.name}" is not a supported image format.`)
        } else {
          preferences.updatePicture(file)
        }
        currentTarget.value = ''
      }}
    />
  )
}
