'use client'

import { useState } from 'react'
import { Checkbox } from '@sim/emcn/checkbox'
import { SelectField, TextAreaField } from '@sim/emcn/field'
import { FieldStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  isOAuthAppId,
  OAUTH_APP_IDS,
  OAUTH_APPS,
  type OAuthAppId,
  toOAuthAppOrigin,
} from '@/app/(product)/_lib/data/access-control'

const MODES = [
  { value: 'any', label: 'Any app' },
  { value: 'listed', label: 'Only these apps' },
] as const

const LAST_ENTRY_REASON =
  'Allow at least one app. To block every app, set OAuth App Access to Unavailable'

/** The custom origins in a list, one per line, as the address field shows them. */
function originsText(value: readonly string[] | null): string {
  return (value ?? []).filter((entry) => !isOAuthAppId(entry)).join('\n')
}

export interface OAuthAppAllowlistProps {
  value: string[] | null
  /** The saved list, restored when an admin switches back to Only these apps. */
  savedValue: string[] | null
  /** Whether members can still connect with a personal API key, which this list does not cover. */
  personalApiKeysAllowed: boolean
  /** OAuth app access itself is blocked, so the list governs nothing. */
  blocked: boolean
  onChange: (value: string[] | null) => void
}

/**
 * Edits `allowedOAuthApps`. Any app stores `null`; Only these apps stores the named apps and the
 * custom HTTPS origins that may connect. Switching to a list starts from every named app, and the
 * last entry cannot be removed: blocking every app is what OAuth app access itself is for.
 */
export function OAuthAppAllowlist({
  value,
  savedValue,
  personalApiKeysAllowed,
  blocked,
  onChange,
}: OAuthAppAllowlistProps) {
  const committed = originsText(value)
  // The typed text, until the list changes from outside (Discard, a mode switch, a save).
  const [draft, setDraft] = useState<{ text: string; committed: string; error?: string }>({
    text: committed,
    committed,
  })
  const current = draft.committed === committed ? draft : { text: committed, committed }

  /** Keeps an app and the one it requires together, so neither is saved in a state that cannot work. */
  function setApp(entries: string[], id: OAuthAppId, allowed: boolean) {
    const linked = OAUTH_APP_IDS.filter((other) =>
      allowed ? OAUTH_APPS[id].requires === other : OAUTH_APPS[other].requires === id
    )
    const changed = new Set<string>([id, ...linked])
    onChange(
      allowed
        ? [...new Set([...entries, ...changed])]
        : entries.filter((entry) => !changed.has(entry))
    )
  }

  /**
   * Checks only finished addresses: the one after the last separator is still being typed, so it
   * is saved once it reads as an address and never flagged before then.
   */
  function setOrigins(entries: string[], text: string) {
    const segments = text.split(/[\n,]/).map((line) => line.trim())
    const typing = segments.pop() ?? ''
    const finished = segments.filter(Boolean).map(toOAuthAppOrigin)
    const typed = typing ? toOAuthAppOrigin(typing) : null
    const origins = [...finished, typed].filter((origin) => origin !== null)
    const next = [...new Set([...entries.filter(isOAuthAppId), ...origins])]
    const error = finished.includes(null)
      ? 'Enter HTTPS addresses, such as https://example.com'
      : next.length === 0 && !typing
        ? LAST_ENTRY_REASON
        : undefined
    if (error || next.length === 0) {
      setDraft({ text, committed, error })
      return
    }
    setDraft({ text, committed: originsText(next) })
    onChange(next)
  }

  return (
    <FieldStack>
      <SelectField
        label='Allowed apps'
        options={MODES}
        value={value === null ? 'any' : 'listed'}
        disabled={blocked}
        hint={
          value !== null && personalApiKeysAllowed
            ? 'Members can still connect other apps with a personal API key. To prevent this, set Personal API Keys to Unavailable'
            : undefined
        }
        onValueChange={(mode) => {
          if (mode === 'any') onChange(null)
          else if (value === null) onChange(savedValue ?? [...OAUTH_APP_IDS])
        }}
      />
      {value !== null && (
        <>
          {OAUTH_APP_IDS.map((id) => {
            const { label, description, requires } = OAUTH_APPS[id]
            const checked = value.includes(id)
            // Unchecking an app also drops the apps that require it, so it is the last entry
            // whenever every other entry needs it.
            const last =
              checked &&
              value.every(
                (entry) =>
                  entry === id || (isOAuthAppId(entry) && OAUTH_APPS[entry].requires === id)
              )
            return (
              <Checkbox
                key={id}
                label={label}
                description={requires ? `Also needs ${OAUTH_APPS[requires].label}` : description}
                checked={checked}
                disabled={blocked || last}
                disabledReason={last ? LAST_ENTRY_REASON : undefined}
                onCheckedChange={(next) => setApp(value, id, next)}
              />
            )
          })}
          <TextAreaField
            label='Other apps by web address'
            placeholder='https://example.com, one per line'
            value={current.text}
            disabled={blocked}
            error={current.error}
            onChange={(text) => setOrigins(value, text)}
          />
        </>
      )}
    </FieldStack>
  )
}
