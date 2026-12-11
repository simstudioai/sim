'use client'

import { useId, useState } from 'react'
import { Checkbox, ChipSelect, TagInput } from '@sim/emcn'
import {
  isOAuthAppId,
  OAUTH_APP_IDS,
  OAUTH_APPS,
  type OAuthAppId,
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
  /** Whether members can still connect with a personal API key, which this list doesn't cover. */
  personalApiKeysAllowed: boolean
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
  personalApiKeysAllowed,
  onChange,
  disabled,
}: OAuthAppAllowlistProps) {
  const idPrefix = useId()
  const [error, setError] = useState<string | null>(null)
  const origins = value?.filter((entry) => !isOAuthAppId(entry)) ?? []

  const update = (next: string[]) => {
    if (next.length === 0) {
      setError('Allow at least one app. To block every app, set OAuth App Access to Unavailable.')
      return
    }
    setError(null)
    onChange(next)
  }

  /** Keeps an app and the one it requires together, so neither is saved in a state that can't work. */
  const setApp = (entries: string[], id: OAuthAppId, allowed: boolean) => {
    const linked = OAUTH_APP_IDS.filter((other) =>
      allowed ? OAUTH_APPS[id].requires === other : OAUTH_APPS[other].requires === id
    )
    const changed = new Set<string>([id, ...linked])
    update(
      allowed
        ? [...new Set([...entries, ...changed])]
        : entries.filter((entry) => !changed.has(entry))
    )
  }

  const addOrigins = (inputs: string[]) => {
    const added = inputs.map(toOAuthAppOrigin).filter((origin) => origin !== null)
    if (added.length !== inputs.length) {
      setError('Enter an HTTPS address, such as https://example.com.')
      return false
    }
    update([...new Set([...(value ?? []), ...added])])
    return true
  }

  return (
    <div className='flex flex-col gap-[9px]'>
      <div className='w-[240px]'>
        <ChipSelect
          value={value === null ? 'any' : 'listed'}
          onChange={(mode) => {
            setError(null)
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
          <div className='grid gap-0.5 sm:grid-cols-2'>
            {OAUTH_APP_IDS.map((id) => {
              const { label, description, requires } = OAUTH_APPS[id]
              const note = requires ? `Also needs ${OAUTH_APPS[requires].label}.` : description
              return (
                <label
                  key={id}
                  htmlFor={`${idPrefix}-${id}`}
                  className='flex cursor-pointer items-start gap-2 rounded-md py-[5px] pr-2 pl-2 transition-colors hover-hover:bg-[var(--surface-active)]'
                >
                  <Checkbox
                    id={`${idPrefix}-${id}`}
                    className='mt-0.5'
                    aria-labelledby={`${idPrefix}-${id}-label`}
                    aria-describedby={note ? `${idPrefix}-${id}-note` : undefined}
                    checked={value.includes(id)}
                    disabled={disabled}
                    onCheckedChange={(checked) => setApp(value, id, checked === true)}
                  />
                  <span className='flex min-w-0 flex-col'>
                    <span id={`${idPrefix}-${id}-label`} className='text-sm'>
                      {label}
                    </span>
                    {note && (
                      <span
                        id={`${idPrefix}-${id}-note`}
                        className='text-[var(--text-muted)] text-caption'
                      >
                        {note}
                      </span>
                    )}
                  </span>
                </label>
              )
            })}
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
          {error && !disabled && (
            <p role='alert' className='text-[var(--text-error)] text-caption'>
              {error}
            </p>
          )}
          {personalApiKeysAllowed && (
            <p className='text-[var(--text-muted)] text-caption'>
              Members can still connect other apps with a personal API key. To prevent this, set
              Personal API Keys to Unavailable.
            </p>
          )}
        </>
      )}
    </div>
  )
}
