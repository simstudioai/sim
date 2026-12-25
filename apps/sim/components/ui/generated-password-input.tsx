'use client'

import { useState } from 'react'
import { Button, ChipInput, CopyButton, Spinner } from '@sim/emcn'
import { Eye, EyeOff, RefreshCw } from '@sim/emcn/icons'
import { generatePassword } from '@/lib/core/security/encryption'

const MASKED_PASSWORD = '••••••••'

interface GeneratedPasswordInputProps {
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  /** Show the Generate (random password) action. Off for consumer-facing entry forms. */
  showGenerate?: boolean
  required?: boolean
  autoComplete?: string
  error?: boolean
  /**
   * Resolves the currently saved password when the Show toggle is clicked.
   * While hidden, an empty field displays `placeholder`, or a masked one when none is given.
   */
  fetchCurrentPassword?: () => Promise<string>
}

/**
 * Password field with reveal / copy / (optional) generate adornments, used by the
 * deploy-as-chat access controls and the file-share modal. Owns its show/copy UI
 * state; the caller owns the value.
 */
export function GeneratedPasswordInput({
  value,
  onChange,
  disabled = false,
  placeholder,
  showGenerate = true,
  required = false,
  autoComplete = 'new-password',
  error = false,
  fetchCurrentPassword,
}: GeneratedPasswordInputProps) {
  const [showPassword, setShowPassword] = useState(false)
  const [currentPassword, setCurrentPassword] = useState<string | null>(null)
  const [isFetchingCurrent, setIsFetchingCurrent] = useState(false)

  const displayValue = currentPassword ?? value
  const displayPlaceholder =
    fetchCurrentPassword && !displayValue ? (placeholder ?? MASKED_PASSWORD) : placeholder

  const handleChange = (nextValue: string) => {
    setCurrentPassword(null)
    onChange(nextValue)
  }

  const handleGeneratePassword = () => {
    handleChange(generatePassword(24))
  }

  const toggleShowPassword = async () => {
    if (showPassword) {
      setShowPassword(false)
      /**
       * Discard the fetched password instead of masking it. Keeping it would
       * leave the plaintext in the input's DOM value and keep Copy armed while
       * the field reads as hidden. A later reveal re-fetches, which also keeps
       * the audit log at one entry per disclosure. An edited value lives in
       * `value` and is deliberately untouched.
       */
      setCurrentPassword(null)
      return
    }

    if (!displayValue && fetchCurrentPassword) {
      setIsFetchingCurrent(true)
      try {
        setCurrentPassword(await fetchCurrentPassword())
      } catch {
        return
      } finally {
        setIsFetchingCurrent(false)
      }
    }

    setShowPassword(true)
  }

  return (
    <ChipInput
      type={showPassword ? 'text' : 'password'}
      placeholder={displayPlaceholder}
      value={displayValue}
      onChange={(e) => handleChange(e.target.value)}
      disabled={disabled}
      required={required}
      autoComplete={autoComplete}
      error={error}
      endAdornment={
        <div className='flex items-center'>
          {showGenerate ? (
            <Button
              type='button'
              variant='quiet'
              size='icon-sm'
              onClick={handleGeneratePassword}
              disabled={disabled}
              aria-label='Generate password'
            >
              <RefreshCw className='size-3.5' />
            </Button>
          ) : null}
          <CopyButton
            value={displayValue}
            label='Copy password'
            disabled={!displayValue || disabled}
          />
          <Button
            type='button'
            variant='quiet'
            size='icon-sm'
            onClick={toggleShowPassword}
            disabled={disabled || isFetchingCurrent}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
          >
            {isFetchingCurrent ? (
              <Spinner />
            ) : showPassword ? (
              <EyeOff className='size-3.5' />
            ) : (
              <Eye className='size-3.5' />
            )}
          </Button>
        </div>
      }
    />
  )
}
