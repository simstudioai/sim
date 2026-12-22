'use client'

import { useRef } from 'react'
import { Button } from '@sim/emcn/button'
import { TextField } from '@sim/emcn/field'
import { InlineNotice } from '@sim/emcn/status'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import { FieldStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import type { AdminConsole, ImportInputs } from '@/app/(product)/_lib/data/admin-model'

interface WorkflowImportProps {
  importer: AdminConsole['importer']
  inputs: ImportInputs
  onChange: (next: ImportInputs) => void
  onImported: () => void
}

export function WorkflowImport({ importer, inputs, onChange, onImported }: WorkflowImportProps) {
  const { workflow, target } = inputs
  const locked = importer.pending || importer.blocked
  /** Import sits in the page header, outside the form, so it submits the form through its checks. */
  const formRef = useRef<HTMLFormElement>(null)
  return (
    <SettingsSection title='Import workflow'>
      <SettingsHeaderActions>
        <Button
          iconLeft='I117'
          disabled={locked || !workflow.trim() || !target.trim()}
          onClick={() => formRef.current?.requestSubmit()}
        >
          Import
        </Button>
      </SettingsHeaderActions>
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault()
          if (locked || !workflow.trim() || !target.trim()) return
          void importer.submit(inputs).then((imported) => {
            if (imported) onImported()
          })
        }}
      >
        <FieldStack>
          <TextField
            label='Source workflow ID'
            placeholder={importer.placeholders.workflow}
            value={workflow}
            disabled={locked}
            onChange={(value) => onChange({ ...inputs, workflow: value })}
            required
          />
          <TextField
            label='Target workspace ID'
            placeholder={importer.placeholders.target}
            value={target}
            disabled={locked}
            onChange={(value) => onChange({ ...inputs, target: value })}
            required
          />
          {importer.notice && (
            <InlineNotice
              intent={importer.notice.failed ? 'danger' : 'success'}
              message={importer.notice.message}
            />
          )}
        </FieldStack>
      </form>
    </SettingsSection>
  )
}
