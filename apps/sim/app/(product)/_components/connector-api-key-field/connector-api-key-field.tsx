'use client'

import { SecretField } from '@sim/emcn/field/value-fields'
import { SecretPicker } from '@/app/(product)/_components/secret-picker/secret-picker'

interface ConnectorApiKeyFieldProps {
  /** The workspace whose secrets are offered beside the viewer's; an organization's source has none. */
  workspaceId?: string
  label: string
  placeholder: string
  value: string
  onChange: (value: string) => void
  optional?: boolean
  required?: boolean
  disabled?: boolean
}

/**
 * A connector's API key, which may be a `{{SECRET}}` reference: focusing the empty field or typing
 * `{{` offers the secret names at the caret (the workspace's and the viewer's, or the viewer's own
 * for an organization's Search source), and choosing one writes the reference in place.
 */
export function ConnectorApiKeyField({
  workspaceId,
  label,
  placeholder,
  value,
  onChange,
  optional,
  required,
  disabled,
}: ConnectorApiKeyFieldProps) {
  return (
    <SecretPicker value={value} onPick={onChange} workspaceId={workspaceId} openOnFocus>
      <SecretField
        label={label}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
        optional={optional}
        required={required}
        autoComplete='new-password'
        disabled={disabled}
      />
    </SecretPicker>
  )
}
