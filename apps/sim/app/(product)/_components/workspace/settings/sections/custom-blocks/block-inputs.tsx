'use client'

import { SwitchField, TextField } from '@sim/emcn/field'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { FieldStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsSection } from '@/app/(product)/_components/settings-parts/settings-section'
import type { CustomBlockInput } from '@/app/(product)/_lib/data/custom-blocks'

type InputPatch = Partial<Pick<CustomBlockInput, 'placeholder' | 'required'>>

interface BlockInputsProps {
  /** The deployed state is still loading, so the inputs are not known yet. */
  loading: boolean
  inputs: readonly CustomBlockInput[]
  disabled: boolean
  onChange: (inputId: string, patch: InputPatch) => void
}

/**
 * Every deployed Start input, exposed as is: its name, type and description come from the field,
 * and only whether consumers must fill it and the hint its empty field shows are authored here.
 * The inputs are fields, so they keep the settings card; with none, the empty line sits under the
 * title, and while the deployed state loads the title paints alone.
 */
export function BlockInputs({ loading, inputs, disabled, onChange }: BlockInputsProps) {
  if (loading) return <SettingsSection title='Inputs' />
  if (inputs.length === 0)
    return <SettingsList title='Inputs' empty='This workflow’s Start block has no inputs' />
  return (
    <SettingsSection title='Inputs'>
      <FieldStack>
        {inputs.map((input) => (
          <InputOverride
            key={input.id}
            input={input}
            disabled={disabled}
            onChange={(patch) => onChange(input.id, patch)}
          />
        ))}
      </FieldStack>
    </SettingsSection>
  )
}

interface InputOverrideProps {
  input: CustomBlockInput
  disabled: boolean
  onChange: (patch: InputPatch) => void
}

function InputOverride({ input, disabled, onChange }: InputOverrideProps) {
  return (
    <>
      <TextField
        label={`${input.name} (${input.type})`}
        value={input.placeholder ?? ''}
        onChange={(placeholder) => onChange({ placeholder })}
        placeholder={input.description || 'Shown in the empty field'}
        maxLength={200}
        disabled={disabled}
      />
      <SwitchField
        label={`${input.name} required`}
        checked={input.required ?? false}
        onCheckedChange={(required) => onChange({ required })}
        disabled={disabled}
      />
    </>
  )
}
