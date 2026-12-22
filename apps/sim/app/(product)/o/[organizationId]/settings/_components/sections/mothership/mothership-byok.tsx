'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { TextField } from '@sim/emcn/field'
import { InlineNotice } from '@sim/emcn/status'
import { workspacePath } from '@/lib/navigation/paths'
import {
  ActionRow,
  FieldStack,
  Muted,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import { useFixtureSettingsActions } from '@/app/(product)/_lib/data/settings-providers'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'

export function MothershipByok() {
  const preview = useFixtureSettingsActions()?.previewByokWorkspaces
  const hrefFor = usePlatformHref()
  const [target, setTarget] = useState('')
  const [inspected, setInspected] = useState('')
  const workspace = preview?.find((item) => item.id === inspected)
  const id = target.trim()
  return (
    <SettingsSection title='Workspace keys'>
      <FieldStack>
        <Muted>
          Mothership uses the workspace’s Anthropic key, including keys inherited from its
          organization.
        </Muted>
        {preview ? (
          <Combobox
            label='Target workspace'
            searchLabel='Search workspaces'
            placeholder='Choose a workspace'
            options={preview.map(({ id, name }) => ({ value: id, label: name }))}
            value={target}
            onValueChange={(value) => {
              setTarget(value ?? '')
              setInspected('')
            }}
          />
        ) : (
          <TextField
            label='Target workspace'
            placeholder='Workspace ID'
            value={target}
            onChange={setTarget}
          />
        )}
        <ActionRow>
          {preview ? (
            <Button iconLeft='I030' disabled={!id} onClick={() => setInspected(id)}>
              View workspace BYOK keys
            </Button>
          ) : (
            <Button
              iconLeft='I030'
              disabled={!id}
              href={id ? hrefFor(workspacePath(id, 'settings/byok')) : undefined}
            >
              Manage workspace BYOK keys
            </Button>
          )}
        </ActionRow>
        {workspace && (
          <InlineNotice title={workspace.name} message={`Anthropic · ${workspace.keySource}`} />
        )}
      </FieldStack>
    </SettingsSection>
  )
}
