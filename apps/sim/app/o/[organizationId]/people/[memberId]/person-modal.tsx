'use client'

import { useState } from 'react'
import {
  Chip,
  ChipCombobox,
  ChipDatePicker,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type { Person, PersonBody } from '@/lib/api/contracts/people'
import { memberProfileFieldsSchema, PROFILE_TEXT_MAX_LENGTH } from '@/lib/people/validation'
import { usePeoplePicker } from '@/app/o/[organizationId]/people/[memberId]/use-people-picker'
import { useUpdatePerson } from '@/hooks/queries/people'

type TextField = 'title' | 'department' | 'location'

/** The picker's value for no manager; membership ids are never this. */
const NO_MANAGER = 'no-manager'

const TEXT_FIELDS: readonly { field: TextField; title: string; placeholder: string }[] = [
  { field: 'title', title: 'Title', placeholder: 'Staff Engineer' },
  { field: 'department', title: 'Department', placeholder: 'Engineering' },
  { field: 'location', title: 'Location', placeholder: 'San Francisco' },
]

interface PersonModalProps {
  organizationId: string
  person: Person
  onClose: () => void
}

/** Edits one person's profile; managers are chosen from the organization's people. */
export function PersonModal({ organizationId, person, onClose }: PersonModalProps) {
  const update = useUpdatePerson(organizationId)
  const [draft, setDraft] = useState<PersonBody>({
    title: person.title,
    department: person.department,
    location: person.location,
    startDate: person.startDate,
    managerMemberId: person.managerMemberId,
  })
  const [errors, setErrors] = useState<Partial<Record<keyof PersonBody, string>>>({})
  /**
   * The chosen manager's name, kept with the choice: the search results may no longer include them.
   * Only a stored manager who is suspended has an id and no name.
   */
  const [managerName, setManagerName] = useState(person.manager?.name ?? null)
  const { people, pickerProps } = usePeoplePicker(organizationId, person.memberId)
  const managerLabel = draft.managerMemberId ? (managerName ?? 'Suspended member') : 'No manager'

  const change = <K extends keyof PersonBody>(field: K, value: PersonBody[K]) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
    if (update.isError) update.reset()
  }

  const save = () => {
    const parsed = memberProfileFieldsSchema.safeParse(draft)
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])
        )
      )
      return
    }
    update.mutate({ memberId: person.memberId, body: parsed.data }, { onSuccess: onClose })
  }

  const title = `Edit ${person.name}`
  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      dismissDisabled={update.isPending}
      srTitle={title}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {TEXT_FIELDS.map(({ field, title: label, placeholder }) => (
          <ChipModalField
            key={field}
            type='input'
            disabled={update.isPending}
            title={label}
            placeholder={placeholder}
            maxLength={PROFILE_TEXT_MAX_LENGTH}
            value={draft[field] ?? ''}
            onChange={(value) => change(field, value || null)}
            error={errors[field]}
          />
        ))}
        <ChipModalField type='custom' title='Start date' error={errors.startDate}>
          {() => (
            <div className='flex items-center gap-2'>
              <ChipDatePicker
                value={draft.startDate ?? undefined}
                onChange={(value) => change('startDate', value)}
                disabled={update.isPending}
                fullWidth
              />
              {draft.startDate && (
                <Chip
                  disabled={update.isPending}
                  disabledReason='Saving changes'
                  onClick={() => change('startDate', null)}
                >
                  Clear
                </Chip>
              )}
            </div>
          )}
        </ChipModalField>
        <ChipModalField type='custom' title='Manager' error={errors.managerMemberId}>
          {() => (
            <ChipCombobox
              {...pickerProps}
              aria-label='Manager'
              options={[{ value: NO_MANAGER, label: 'No manager' }, ...pickerProps.options]}
              value={draft.managerMemberId ?? NO_MANAGER}
              onChange={(value) => {
                const manager = people.find((candidate) => candidate.memberId === value)
                setManagerName(manager?.name ?? null)
                change('managerMemberId', manager?.memberId ?? null)
              }}
              overlayContent={managerLabel}
              searchPlaceholder='Search people…'
              emptyMessage='No matching people'
              disabled={update.isPending}
              className='w-full'
            />
          )}
        </ChipModalField>
        <ChipModalError>
          {update.error && getUserFacingErrorMessage(update.error, "Couldn't save person")}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: update.isPending ? 'Saving…' : 'Save',
          disabled: update.isPending,
          onClick: save,
        }}
      />
    </ChipModal>
  )
}
