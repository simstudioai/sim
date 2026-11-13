'use client'

import { useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Button } from '@sim/emcn/button'
import { Dialog } from '@sim/emcn/dialog'
import { TextField } from '@sim/emcn/field'
import { SecretField } from '@sim/emcn/field/value-fields'
import { Menu } from '@sim/emcn/menu'
import { getErrorMessage } from '@sim/utils/errors'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type CopilotKey,
  useCopilotKeys,
  useDeleteCopilotKey,
  useGenerateCopilotKey,
} from '@/app/(product)/_lib/data/sim-chat-keys'
import { formatInstantDate } from '@/app/(product)/_lib/shared/time'
import { ExternalLink } from '@/app/(product)/o/[organizationId]/settings/_components/section-parts/external-link'

/** Where the self-hosting guide explains `COPILOT_API_KEY` and `bunx sim-setup`. */
const SELF_HOSTING_DOCS = 'https://docs.sim.ai/platform/self-hosting'

function keyDescription(key: CopilotKey) {
  const lastUsed = key.lastUsed ? formatInstantDate(key.lastUsed) : 'never'
  return `${key.displayKey} · last used ${lastUsed}`
}

interface CreateKeyModalProps {
  onClose: () => void
}

/** Names a new Sim Chat key, then shows it once to copy into `COPILOT_API_KEY`. */
function CreateKeyModal({ onClose }: CreateKeyModalProps) {
  const generate = useGenerateCopilotKey()
  const [name, setName] = useState('')
  const [created, setCreated] = useState<string | null>(null)
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={created ? 'Your Sim Chat key' : 'Create Sim Chat key'}
      description={
        created
          ? 'Set it as COPILOT_API_KEY on your deployment'
          : 'Connect a self-hosted Sim to Sim Chat'
      }
      confirmLabel={created ? undefined : 'Create key'}
      cancelLabel={created ? 'Done' : undefined}
      confirmDisabled={!created && !name.trim()}
      onConfirm={
        created
          ? undefined
          : async () => {
              try {
                const result = await generate.mutateAsync({ name: name.trim() })
                setCreated(result.key.apiKey)
              } catch (error) {
                throw new Error(getErrorMessage(error, 'Couldn’t create the key. Try again.'))
              }
              return false
            }
      }
    >
      {created ? (
        <SecretField
          label='Sim Chat key'
          placeholder='Sim Chat key'
          value={created}
          hint="Copy it now. It won't be shown again."
          readOnly
          copyable
        />
      ) : (
        <TextField
          label='Name'
          placeholder='Production deployment'
          value={name}
          onChange={setName}
          maxLength={255}
          required
        />
      )}
    </Dialog>
  )
}

/**
 * Sim Chat keys (docs/platform-brief.md L43): the keys a self-hosted, open-source Sim uses to reach
 * Sim Chat, minted here on the hosted platform, with the guide for setting one on a deployment.
 */
export default function SimChatSection() {
  const keys = useCopilotKeys()
  const remove = useDeleteCopilotKey()
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<CopilotKey | null>(null)
  return (
    <SectionStack>
      <SettingsPageHeader />
      <SettingsRead query={keys} failureMessage='Couldn’t load Sim Chat keys'>
        {(data) => (
          <>
            <SettingsList
              title='Keys'
              empty={data.length ? undefined : { title: 'No Sim Chat keys yet' }}
            >
              {data.map((key) => (
                <SettingsRow
                  key={key.id}
                  label={key.name ?? 'Unnamed key'}
                  description={keyDescription(key)}
                >
                  <Menu
                    label={`Actions for ${key.name ?? 'this key'}`}
                    icon='I108'
                    align='end'
                    actions={[
                      {
                        id: 'delete',
                        label: 'Delete',
                        destructive: true,
                        onSelect: () => setDeleting(key),
                      },
                    ]}
                  />
                </SettingsRow>
              ))}
            </SettingsList>
            <SettingsSection title='Manage'>
              <SettingsRow
                label='New key'
                description='Mint a key for a self-hosted Sim to use Sim Chat'
              >
                <Button size='sm' iconLeft='I074' onClick={() => setCreating(true)}>
                  Create key
                </Button>
              </SettingsRow>
              <SettingsRow
                label='Set up a deployment'
                description='Set the key as COPILOT_API_KEY, or run bunx sim-setup to connect for you'
              >
                <ExternalLink href={SELF_HOSTING_DOCS} label='Docs' />
              </SettingsRow>
            </SettingsSection>
          </>
        )}
      </SettingsRead>
      {creating && <CreateKeyModal onClose={() => setCreating(false)} />}
      <AlertDialog
        target={deleting}
        onClose={() => setDeleting(null)}
        title={(key) => `Delete ${key.name ?? 'this key'}`}
        description='Deployments using it lose Sim Chat until they get a new key.'
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (key) => {
          await remove.mutateAsync({ keyId: key.id })
        }}
      />
    </SectionStack>
  )
}
