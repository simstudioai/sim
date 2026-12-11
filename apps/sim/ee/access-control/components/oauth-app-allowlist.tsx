'use client'

import { useId, useState } from 'react'
import { Checkbox, ChipSelect, TagInput } from '@sim/emcn'
import {
  isOAuthAppId,
  OAUTH_APP_IDS,
  OAUTH_APPS,
  toOAuthAppOrigin,
} from '@/lib/permission-groups/oauth-apps'

const MODES = [
  { value: 'any', label: 'Any app' },
  { value: 'listed', label: 'Only these apps' },
] as const

interface OAuthAppAllowlistProps {
  value: string[] | null
  /** The saved list, restored when an admin switches back to "Only these apps". */
  savedValue: string[] | null
  onChange: (value: string[] | null) => void
  disabled: boolean
}

/**
 * Edits `allowedOAuthApps`. "Any app" stores `null`; "Only these apps" stores
 * the named apps and custom HTTPS origins that may connect. Switching to a list
 * starts from every named app, and the last entry can't be removed: withholding
 * every app is what the OAuth App Access switch is for.
 */
export function OAuthAppAllowlist({
  value,
  savedValue,
  onChange,
  disabled,
}: OAuthAppAllowlistProps) {
  const idPrefix = useId()
  const [error, setError] = useState<string | null>(null)
  const origins = value?.filter((entry) => !isOAuthAppId(entry)) ?? []

  const update = (next: string[]) => {
    if (next.length > 0) onChange(next)
  }

  const addOrigins = (inputs: string[]) => {
    const added = inputs.map(toOAuthAppOrigin).filter((origin) => origin !== null)
    if (added.length !== inputs.length) {
      setError(
        'Enter an HTTPS address, such as https://example.com. A pasted callback URL is saved as its address.'
      )
      return false
    }
    setError(null)
    onChange([...new Set([...(value ?? []), ...added])])
    return true
  }

  return (
    <div className='flex flex-col gap-[9px]'>
      <div className='w-[240px]'>
        <ChipSelect
          value={value === null ? 'any' : 'listed'}
          onChange={(mode) => {
            if (mode === 'any') onChange(null)
            else if (value === null) onChange(savedValue ?? [...OAUTH_APP_IDS])
          }}
          options={[...MODES]}
          aria-label='Allowed apps'
          disabled={disabled}
          align='start'
          fullWidth
          dropdownWidth='trigger'
        />
      </div>
      {value !== null && (
        <>
          <div className='flex flex-col gap-0.5'>
            {OAUTH_APP_IDS.map((id) => (
              <label
                key={id}
                htmlFor={`${idPrefix}-${id}`}
                className='flex cursor-pointer items-start gap-2 rounded-md py-[5px] pr-2 pl-2 transition-colors hover-hover:bg-[var(--surface-active)]'
              >
                <Checkbox
                  id={`${idPrefix}-${id}`}
                  className='mt-0.5'
                  checked={value.includes(id)}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    update(
                      checked === true ? [...value, id] : value.filter((entry) => entry !== id)
                    )
                  }
                />
                <span className='flex min-w-0 flex-col'>
                  <span className='text-sm'>{OAUTH_APPS[id].label}</span>
                  <span className='text-[var(--text-muted)] text-caption'>
                    {OAUTH_APPS[id].description}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <label htmlFor={`${idPrefix}-origins`} className='text-[var(--text-muted)] text-small'>
            Other apps by web address
          </label>
          <TagInput
            id={`${idPrefix}-origins`}
            items={origins.map((origin) => ({ value: origin, isValid: true }))}
            disabled={disabled}
            placeholder='https://example.com'
            placeholderWithTags='Add address...'
            triggerKeys={['Enter', ',']}
            onAdd={(input) => addOrigins([input])}
            onAddMany={addOrigins}
            onRemove={(origin) => update(value.filter((entry) => entry !== origin))}
            onInputChange={() => setError(null)}
          />
          {error && (
            <p role='alert' className='text-[var(--text-error)] text-caption'>
              {error}
            </p>
          )}
        </>
      )}
      <p className='text-[var(--text-muted)] text-caption'>
        {value === null
          ? 'Members can connect any app.'
          : 'Members can connect only these apps. Apps that sign in on the member’s device can’t be told apart, so command-line apps are allowed together.'}{' '}
        Personal API keys are governed separately.
      </p>
    </div>
  )
}
