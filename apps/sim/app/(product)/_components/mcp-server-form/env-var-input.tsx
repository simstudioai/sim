'use client'

import { type ReactNode, useRef } from 'react'
import styles from '@/app/(product)/_components/mcp-server-form/mcp-server-form.module.css'
import { SecretPicker } from '@/app/(product)/_components/secret-picker/secret-picker'

const SECRET_REFERENCE = /\{\{[^{}]+\}\}/g

/**
 * The typed text with each `{{NAME}}` that names an existing secret highlighted. A server's URL and
 * headers resolve secrets only, never block references, so nothing else is marked.
 */
function highlightSecretReferences(text: string, availableEnvVars?: Set<string>): ReactNode[] {
  const nodes: ReactNode[] = []
  let lastIndex = 0
  for (const match of text.matchAll(SECRET_REFERENCE)) {
    const index = match.index
    if (index > lastIndex) nodes.push(text.slice(lastIndex, index))
    const name = match[0].slice(2, -2).trim()
    nodes.push(
      !availableEnvVars || availableEnvVars.has(name) ? (
        <span key={index} className={styles.reference}>
          {match[0]}
        </span>
      ) : (
        match[0]
      )
    )
    lastIndex = index + match[0].length
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex))
  return nodes
}

interface EnvVarInputProps {
  id?: string
  /** Names the field for assistive technology; the visible caption belongs to its frame. */
  label: string
  placeholder: string
  value: string
  onChange: (value: string) => void
  workspaceId: string
  /** Secrets that exist; a `{{NAME}}` outside this set stays unhighlighted. */
  availableEnvVars?: Set<string>
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  /** Header names take the bare secret name rather than its `{{NAME}}` reference. */
  stripReferenceBraces?: boolean
  /** A header value is usually a whole secret: focusing the empty field offers the secrets. */
  openOnFocus?: boolean
}

/**
 * A single-line form field outside any block whose `{{` opens the secret picker at the caret (and,
 * with `openOnFocus`, so does focusing it empty), with references highlighted over the typed text.
 */
export function EnvVarInput({
  id,
  label,
  placeholder,
  value,
  onChange,
  workspaceId,
  availableEnvVars,
  disabled,
  invalid,
  describedBy,
  stripReferenceBraces,
  openOnFocus = false,
}: EnvVarInputProps) {
  const overlayRef = useRef<HTMLSpanElement>(null)

  return (
    <SecretPicker
      value={value}
      onPick={onChange}
      rewrite={stripReferenceBraces ? (text) => text.replace(/[{}]/g, '') : undefined}
      workspaceId={workspaceId}
      openOnFocus={openOnFocus}
    >
      <span
        className={styles.envFrame}
        data-disabled={disabled || undefined}
        data-invalid={invalid || undefined}
      >
        <input
          id={id}
          className={styles.envInput}
          data-type='T043'
          type='text'
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          autoComplete='off'
          autoCorrect='off'
          autoCapitalize='off'
          spellCheck={false}
          data-lpignore='true'
          data-form-type='other'
          onChange={(event) => onChange(event.target.value)}
          onScroll={(event) => {
            if (overlayRef.current) overlayRef.current.scrollLeft = event.currentTarget.scrollLeft
          }}
        />
        <span ref={overlayRef} className={styles.envOverlay} data-type='T043' aria-hidden='true'>
          <span className={styles.envOverlayText}>
            {highlightSecretReferences(value, availableEnvVars)}
          </span>
        </span>
      </span>
    </SecretPicker>
  )
}
