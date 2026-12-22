'use client'

import { useState } from 'react'
import { Button } from '@sim/emcn/button'
import { DataTable } from '@sim/emcn/data-display'
import { EmptyState } from '@sim/emcn/empty-state'
import { TextField } from '@sim/emcn/field'
import { CopyField } from '@sim/emcn/field/value-fields'
import { DatePicker } from '@sim/emcn/picker/date-picker'
import { FailureNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { toast } from '@/lib/toast/sink'
import { SettingsHeaderActions } from '@/app/(product)/_components/settings-parts/settings-page'
import {
  ActionRow,
  FieldStack,
  SectionStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import {
  type LicenseDraft,
  type MothershipEnv,
  useLicenseGenerator,
  useLicenseList,
} from '@/app/(product)/_lib/data/mothership-admin'
import { useSettingsUnsavedGuard } from '@/app/(product)/_lib/data/settings-guard'
import { formatCalendarDate, formatTimestamp } from '@/app/(product)/_lib/shared/time'

const COLUMNS = [
  { key: 'name', label: 'Enterprise', kind: 'text' },
  { key: 'validations', label: 'Validations', kind: 'number' },
  { key: 'expires', label: 'Expiration', kind: 'text' },
  { key: 'created', label: 'Created (UTC)', kind: 'text', dropOrder: 1 },
] as const
const EMPTY_DRAFT: LicenseDraft = { name: '', approvalReference: '', expirationDate: null }

function expirationDate(value: string | null | undefined) {
  if (!value) return 'Never'
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? formatCalendarDate(value, 'full')
    : formatTimestamp(Date.parse(value), 'UTC')
}

interface LicenseFormProps {
  env: MothershipEnv
}

function LicenseForm({ env }: LicenseFormProps) {
  const generator = useLicenseGenerator(env)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const [key, setKey] = useState('')
  const name = draft.name.trim()
  const approval = draft.approvalReference.trim()
  useSettingsUnsavedGuard({
    isDirty: Boolean(name || approval || draft.expirationDate || key),
    navigationBlocked: generator.pending,
    onDiscard: () => {
      setDraft(EMPTY_DRAFT)
      setKey('')
    },
  })
  const generate = async () => {
    try {
      setKey(await generator.generate(draft))
      setDraft(EMPTY_DRAFT)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to generate the license'))
    }
  }
  return (
    <SettingsSection title='Generate license'>
      {key ? (
        <FieldStack>
          <CopyField label='License key' value={key} hint='Copy it now. It won’t be shown again.' />
          <ActionRow>
            <Button iconLeft='I072' onClick={() => setKey('')}>
              Done
            </Button>
          </ActionRow>
        </FieldStack>
      ) : (
        <FieldStack>
          <SettingsHeaderActions>
            <Button
              iconLeft='I137'
              disabled={!name || !approval || generator.pending}
              onClick={() => void generate()}
            >
              {generator.pending ? 'Generating…' : 'Generate license'}
            </Button>
          </SettingsHeaderActions>
          <TextField
            placeholder='Company name'
            label='Enterprise name'
            required
            disabled={generator.pending}
            value={draft.name}
            onChange={(value) => setDraft({ ...draft, name: value })}
          />
          <TextField
            placeholder='Order form or approval reference'
            label='Approval reference'
            required
            disabled={generator.pending}
            value={draft.approvalReference}
            onChange={(value) => setDraft({ ...draft, approvalReference: value })}
          />
          <DatePicker
            label='Expiration'
            optional
            clearable
            disabled={generator.pending}
            value={draft.expirationDate}
            onValueChange={(value) => setDraft({ ...draft, expirationDate: value })}
          />
        </FieldStack>
      )}
    </SettingsSection>
  )
}

interface LicensesProps {
  env: MothershipEnv
}

export function MothershipLicenses({ env }: LicensesProps) {
  const list = useLicenseList(env)
  return (
    <SectionStack>
      <LicenseForm env={env} />
      {list.data ? (
        list.data.licenses.length ? (
          <DataTable
            title='All licenses'
            columns={COLUMNS}
            rows={list.data.licenses.map((lic) => ({
              id: lic.id,
              values: {
                name: lic.name,
                validations: lic.count,
                expires: expirationDate(lic.expiration_date),
                created: formatTimestamp(Date.parse(lic.created_at), 'UTC'),
              },
            }))}
          />
        ) : (
          <EmptyState title='No licenses in this environment' />
        )
      ) : list.status === 'error' ? (
        <FailureNotice message='Failed to load licenses' onRetry={list.retry} />
      ) : null}
    </SectionStack>
  )
}
