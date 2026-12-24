import { TextField } from '@sim/emcn/field'

interface ParameterDescriptionsProps {
  /** The Start block's inputs, each described in its own field. */
  fields: readonly { name: string; type?: string }[]
  value: (name: string) => string
  placeholder: (name: string) => string
  onChange: (name: string, value: string) => void
}

/** A described parameter per Start input, as the API info and the MCP tool both ask for. */
export function ParameterDescriptions({
  fields,
  value,
  placeholder,
  onChange,
}: ParameterDescriptionsProps) {
  return fields.map((field) => (
    <TextField
      key={field.name}
      label={`${field.name} (${field.type || 'string'})`}
      placeholder={placeholder(field.name)}
      value={value(field.name)}
      onChange={(next) => onChange(field.name, next)}
      autoComplete='off'
    />
  ))
}
