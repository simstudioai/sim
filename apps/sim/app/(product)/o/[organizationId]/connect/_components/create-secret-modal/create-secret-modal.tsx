'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { TextAreaField, TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { useCreateWorkspaceSecret } from '@/app/(product)/_lib/data/create-workspace-secret'

interface CreateSecretModalProps {
  workspaceId: string
  title: string
  confirmLabel: string
  /** The name the dialog starts with, such as an app's `ONEPASSWORD_API_KEY`. */
  defaultName?: string
  /** Whether the dialog asks for a description, which a standalone secret carries. */
  describe?: boolean
  onClose: () => void
}

/**
 * Saves a workspace secret from Connect: an app's API key, or a standalone secret from the
 * Credentials tab. The name is what blocks reference, so a save checks it first; its verdict stays
 * on the field until the name changes, even once the saved secret has taken that name.
 */
export function CreateSecretModal({
  workspaceId,
  title,
  confirmLabel,
  defaultName = '',
  describe = false,
  onClose,
}: CreateSecretModalProps) {
  const secrets = useCreateWorkspaceSecret(workspaceId)
  const [name, setName] = useState(defaultName)
  const [value, setValue] = useState('')
  const [description, setDescription] = useState('')
  const [nameError, setNameError] = useState<string>()

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={title}
      confirmLabel={confirmLabel}
      confirmDisabled={!secrets.ready || !name.trim() || !value.trim()}
      onConfirm={() => {
        const refused = secrets.nameError(name)
        setNameError(refused)
        if (refused) return false
        return secrets.save({ name, value, description })
      }}
    >
      <TextField
        label='Name'
        placeholder='SECRET_NAME'
        value={name}
        onChange={(next) => {
          setName(next)
          setNameError(undefined)
        }}
        autoComplete='off'
        maxLength={255}
        required
        error={nameError}
      />
      <SecretField
        label='Value'
        placeholder='Enter value'
        value={value}
        onChange={setValue}
        name='workspace_secret_value'
        autoComplete='new-password'
        required
      />
      {describe && (
        <TextAreaField
          label='Description'
          placeholder='What will you use this secret for?'
          value={description}
          onChange={setDescription}
          maxLength={500}
          optional
        />
      )}
    </Dialog>
  )
}
