'use client'

import { useId, useState } from 'react'
import { ChipSelect, TagInput } from '@sim/emcn'
import { classifyOAuthRedirectUri } from '@/lib/permission-groups/oauth-redirects'

const MODES = [
  { value: 'any', label: 'Any web app' },
  { value: 'listed', label: 'Only these web apps' },
] as const

interface OAuthClientOriginsProps {
  value: string[] | null
  onChange: (value: string[] | null) => void
  disabled: boolean
}

/** The origin of a pasted callback URL or bare host, or `null` when it is not a web origin. */
function toOrigin(input: string): string | null {
  const trimmed = input.trim()
  const target = classifyOAuthRedirectUri(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  return target.kind === 'web' ? target.origin : null
}

/**
 * Edits `allowedOAuthClientOrigins`. "Any web app" stores `null`; "Only these
 * web apps" stores the list, where an empty list allows no web app at all.
 */
export function OAuthClientOrigins({ value, onChange, disabled }: OAuthClientOriginsProps) {
  const inputId = useId()
  const [error, setError] = useState<string | null>(null)
  const [lastListed, setLastListed] = useState<string[]>(value ?? [])

  const addOrigins = (inputs: string[]) => {
    const origins = inputs.map(toOrigin).filter((origin) => origin !== null)
    if (origins.length !== inputs.length) {
      setError('Enter an HTTPS address, such as https://claude.ai.')
      return false
    }
    setError(null)
    onChange([...new Set([...(value ?? []), ...origins])])
    return true
  }

  return (
    <div className='flex flex-col gap-[9px]'>
      <div className='w-[240px]'>
        <ChipSelect
          value={value === null ? 'any' : 'listed'}
          onChange={(mode) => {
            if (mode === 'any') {
              if (value !== null) setLastListed(value)
              onChange(null)
            } else if (value === null) {
              onChange(lastListed)
            }
          }}
          options={[...MODES]}
          aria-label='Allowed web apps'
          disabled={disabled}
          align='start'
          fullWidth
          dropdownWidth='trigger'
        />
      </div>
      {value !== null && (
        <>
          <label htmlFor={inputId} className='text-[var(--text-muted)] text-small'>
            Web app addresses
          </label>
          <TagInput
            id={inputId}
            items={value.map((origin) => ({ value: origin, isValid: true }))}
            disabled={disabled}
            placeholder='https://claude.ai'
            placeholderWithTags='Add address...'
            triggerKeys={['Enter', ',']}
            onAdd={(input) => addOrigins([input])}
            onAddMany={addOrigins}
            onRemove={(_, index) => onChange(value.filter((_, i) => i !== index))}
            onInputChange={() => setError(null)}
          />
          {error && (
            <p role='alert' className='text-[var(--text-error)] text-caption'>
              {error}
            </p>
          )}
        </>
      )}
      <p className='text-[var(--text-tertiary)] text-caption'>
        {value === null
          ? 'Members can connect any app that signs in through a web address.'
          : value.length === 0
            ? 'No app that signs in through a web address can connect.'
            : 'Only apps that sign in through these addresses can connect. A pasted callback URL is saved as its address.'}{' '}
        Personal API keys are governed separately.
      </p>
    </div>
  )
}
