'use client'

import { useState } from 'react'
import { Combobox } from '@sim/emcn/combobox'
import { Dialog } from '@sim/emcn/dialog'
import { TextAreaField, TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { useCreateWorkspaceSecret } from '@/app/(product)/_lib/data/create-workspace-secret'
import { appSecretName } from '@/app/(product)/_lib/integrations/workspace-catalog'

interface LinkableApp {
  id: string
  name: string
}

interface CreateSecretModalProps {
  workspaceId: string
  title: string
  /** The app a key is for, whose logo the title leads with. */
  app?: LinkableApp
  confirmLabel: string
  /** The name the dialog starts with, such as an app's `ONEPASSWORD_API_KEY`. */
  defaultName?: string
  /** Whether the dialog asks for a description, which a standalone secret carries. */
  describe?: boolean
  /**
   * The apps a new credential may be linked to: given, the dialog offers them, and a linked
   * credential is named for its app (`ONEPASSWORD_API_KEY`), which is what ties it to the app.
   */
  apps?: readonly LinkableApp[]
  onClose: () => void
}

/**
 * Saves a workspace secret from Connect: an app's API key, or a credential from the Credentials tab,
 * standalone or linked to an app. The name is what blocks reference, so a save checks it first; its
 * verdict stays on the field until the name changes, even once the saved secret has taken that name.
 */
export function CreateSecretModal({
  workspaceId,
  title,
  app,
  confirmLabel,
  defaultName = '',
  describe = false,
  apps,
  onClose,
}: CreateSecretModalProps) {
  const secrets = useCreateWorkspaceSecret(workspaceId)
  const [name, setName] = useState(defaultName)
  const [value, setValue] = useState('')
  const [description, setDescription] = useState('')
  const [nameError, setNameError] = useState<string>()
  const [appId, setAppId] = useState<string | null>(null)
  const linkedApp = apps?.find((app) => app.id === appId)

  /** Picking an app names the credential for it, unless the viewer has typed a name of their own. */
  const linkApp = (next: string | null) => {
    const untouched = !name.trim() || (appId !== null && name === appSecretName(appId))
    if (untouched) setName(next ? appSecretName(next) : '')
    setNameError(undefined)
    setAppId(next)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={title}
      leading={app && <BrandMark providerId={app.id} />}
      confirmLabel={confirmLabel}
      confirmDisabled={!secrets.ready || !name.trim() || !value.trim()}
      onConfirm={() => {
        const refused = secrets.nameError(name, linkedApp)
        setNameError(refused)
        if (refused) return false
        return secrets.save({ name, value, description })
      }}
    >
      <TextField
        label='Name'
        placeholder='CREDENTIAL_NAME'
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
      {apps && (
        <Combobox
          label='App'
          searchLabel='Search apps'
          placeholder='None'
          value={appId ?? ''}
          selectedLeading={linkedApp && <BrandMark providerId={linkedApp.id} />}
          onValueChange={(next) => linkApp(next || null)}
          options={[
            { value: '', label: 'None' },
            ...apps.map((app) => ({
              value: app.id,
              label: app.name,
              leading: <BrandMark providerId={app.id} />,
            })),
          ]}
        />
      )}
      {describe && (
        <TextAreaField
          label='Description'
          placeholder='What will you use this credential for?'
          value={description}
          onChange={setDescription}
          maxLength={500}
          optional
        />
      )}
    </Dialog>
  )
}
