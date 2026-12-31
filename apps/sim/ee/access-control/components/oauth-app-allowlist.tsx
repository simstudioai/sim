'use client'

import { useId, useState } from 'react'
import { Checkbox, ChipSelect, cn, TagInput } from '@sim/emcn'
import {
  COMMAND_LINE_APP_IDS,
  isCommandLineAppId,
  isOAuthAppId,
  OAUTH_APP_IDS,
  OAUTH_APPS,
  type OAuthAppId,
  toOAuthAppOrigin,
} from '@/lib/permission-groups/oauth-apps'

/** The apps listed on their own; the command-line apps are listed under `'command-line'`. */
const LISTED_APP_IDS = OAUTH_APP_IDS.filter(
  (id) => id !== 'command-line' && !isCommandLineAppId(id)
)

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
 *
 * Command-line apps are stored as exactly the ids an admin checked. Checking
 * the group itself stores `'command-line'`, which also allows any other app on
 * a member's device. A saved `'command-line'` is kept until an admin changes
 * the group or one of its apps.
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

  const setApp = (entries: string[], id: OAuthAppId, allowed: boolean) =>
    update(allowed ? [...entries, id] : entries.filter((entry) => entry !== id))

  const setCommandLineApps = (entries: string[], allowed: readonly string[] | 'command-line') => {
    const others = entries.filter((entry) => entry !== 'command-line' && !isCommandLineAppId(entry))
    update(
      allowed === 'command-line'
        ? [...others, 'command-line']
        : [...others, ...COMMAND_LINE_APP_IDS.filter((id) => allowed.includes(id))]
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
            else if (value === null) onChange(savedValue ?? [...LISTED_APP_IDS, 'command-line'])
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
            {LISTED_APP_IDS.map((id) => (
              <AppCheckbox
                key={id}
                idPrefix={idPrefix}
                app={id}
                checked={value.includes(id)}
                disabled={disabled}
                onCheckedChange={(checked) => setApp(value, id, checked)}
              />
            ))}
          </div>
          <CommandLineApps
            idPrefix={idPrefix}
            value={value}
            disabled={disabled}
            onChange={(allowed) => setCommandLineApps(value, allowed)}
          />
          <label htmlFor={`${idPrefix}-origins`} className='text-small text-[var(--text-muted)]'>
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
            <p role='alert' className='text-caption text-[var(--text-error)]'>
              {error}
            </p>
          )}
          {personalApiKeysAllowed && (
            <p className='text-caption text-[var(--text-muted)]'>
              Members can still connect other apps with a personal API key. To prevent this, set
              Personal API Keys to Unavailable.
            </p>
          )}
        </>
      )}
    </div>
  )
}

interface AppCheckboxProps {
  idPrefix: string
  app: OAuthAppId
  checked: boolean | 'indeterminate'
  disabled: boolean
  /** Indents the box inside its own column, so an indented grid keeps the columns above. */
  indented?: boolean
  onCheckedChange: (checked: boolean) => void
}

function AppCheckbox({
  idPrefix,
  app,
  checked,
  disabled,
  indented,
  onCheckedChange,
}: AppCheckboxProps) {
  const { label, description } = OAUTH_APPS[app]
  const id = `${idPrefix}-${app}`
  return (
    <label
      htmlFor={id}
      className={cn(
        'flex cursor-pointer items-start gap-2 rounded-md py-[5px] pr-2 transition-colors hover-hover:bg-[var(--surface-active)]',
        indented ? 'pl-8' : 'pl-2'
      )}
    >
      <Checkbox
        id={id}
        className='mt-0.5'
        aria-labelledby={`${id}-label`}
        aria-describedby={description ? `${id}-note` : undefined}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      <span className='flex min-w-0 flex-col'>
        <span id={`${id}-label`} className='text-sm'>
          {label}
        </span>
        {description && (
          <span id={`${id}-note`} className='text-caption text-[var(--text-muted)]'>
            {description}
          </span>
        )}
      </span>
    </label>
  )
}

interface CommandLineAppsProps {
  idPrefix: string
  value: string[]
  disabled: boolean
  /** `'command-line'` when the group itself is checked. */
  onChange: (allowed: string[] | 'command-line') => void
}

/**
 * `'command-line'` as a group over each command-line app: checked only while
 * `'command-line'` itself is listed, partly checked while any app is listed alone.
 */
function CommandLineApps({ idPrefix, value, disabled, onChange }: CommandLineAppsProps) {
  const groupListed = value.includes('command-line')
  const allowed = groupListed
    ? [...COMMAND_LINE_APP_IDS]
    : COMMAND_LINE_APP_IDS.filter((id) => value.includes(id))
  const groupState = groupListed ? true : allowed.length > 0 ? 'indeterminate' : false

  return (
    <div className='flex flex-col gap-0.5'>
      <AppCheckbox
        idPrefix={idPrefix}
        app='command-line'
        checked={groupState}
        disabled={disabled}
        onCheckedChange={(checked) => onChange(checked ? 'command-line' : [])}
      />
      <div className='grid gap-0.5 sm:grid-cols-2'>
        {COMMAND_LINE_APP_IDS.map((id) => (
          <AppCheckbox
            key={id}
            idPrefix={idPrefix}
            app={id}
            indented
            checked={allowed.includes(id)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange(checked ? [...allowed, id] : allowed.filter((other) => other !== id))
            }
          />
        ))}
      </div>
    </div>
  )
}
