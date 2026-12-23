'use client'

import { type FormEvent, useId, useState } from 'react'
import { Chip, ChipInput } from '@sim/emcn'

interface PdfPasswordFormProps {
  /** The last password given was refused. */
  isIncorrect: boolean
  onSubmit: (password: string) => void
}

/** Asks for a protected PDF's password. Cancel leaves the file closed until the reader asks again. */
export function PdfPasswordForm({ isIncorrect, onSubmit }: PdfPasswordFormProps) {
  const inputId = useId()
  const errorId = useId()
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<'asked' | 'cancelled' | 'reopened'>('asked')

  if (status === 'cancelled') {
    return (
      <div className='flex flex-col items-center gap-3'>
        <p className='text-sm text-[var(--text-primary)]'>This PDF is password-protected</p>
        <Chip autoFocus variant='border-shadow' onClick={() => setStatus('reopened')}>
          Enter password
        </Chip>
      </div>
    )
  }

  const showsError = isIncorrect && status === 'asked'

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (password) onSubmit(password)
  }

  function handleCancel() {
    setPassword('')
    setStatus('cancelled')
  }

  return (
    <form onSubmit={handleSubmit} className='flex w-[280px] max-w-full flex-col gap-3'>
      <label htmlFor={inputId} className='text-sm text-[var(--text-primary)]'>
        This PDF is password-protected
      </label>
      <ChipInput
        id={inputId}
        type='password'
        autoComplete='off'
        // A file can open beside a chat the reader is typing in, so focus moves only on their action.
        autoFocus={isIncorrect || status === 'reopened'}
        placeholder='Password'
        value={password}
        error={showsError}
        aria-invalid={showsError}
        aria-describedby={showsError ? errorId : undefined}
        onChange={(event) => setPassword(event.target.value)}
      />
      {showsError && (
        <p id={errorId} role='alert' className='text-caption text-[var(--text-error)]'>
          Incorrect password
        </p>
      )}
      <div className='flex justify-end gap-2'>
        <Chip type='button' onClick={handleCancel}>
          Cancel
        </Chip>
        <Chip type='submit' variant='primary' disabled={!password}>
          Open
        </Chip>
      </div>
    </form>
  )
}
