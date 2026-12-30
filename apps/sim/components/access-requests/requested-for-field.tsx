'use client'

import { useId } from 'react'
import { ChipModalField, cn } from '@sim/emcn'
import type { AccessRequestedFor } from '@/lib/access-requests/requested-for'
import type { AccessRequestDiscoveryEntry } from '@/lib/api/contracts/access-requests'

export type AccessRequestChoice = AccessRequestDiscoveryEntry['choices'][number]

/** Whom a request is for, as its requester reads it. */
export function requestedForLabel(
  requestedFor: AccessRequestedFor,
  workspaceName: string | undefined
): string {
  if (requestedFor === 'workspace')
    return `Everyone in ${workspaceName ?? 'this workspace'} and its automated runs`
  return requestedFor === 'requester_everywhere' ? 'Just you, in all your workspaces' : 'Just you'
}

interface RequestedForFieldProps {
  choices: readonly AccessRequestChoice[]
  value: AccessRequestedFor
  onChange: (value: AccessRequestedFor) => void
  workspaceName: string | undefined
  disabled: boolean
}

/** Asks whom an item is for when there is a choice, and otherwise says whom. */
export function RequestedForField({
  choices,
  value,
  onChange,
  workspaceName,
  disabled,
}: RequestedForFieldProps) {
  const name = useId()
  if (choices.length < 2)
    return (
      <ChipModalField type='custom' title='For'>
        <p className='text-sm break-words text-[var(--text-body)]'>
          {requestedForLabel(value, workspaceName)}
        </p>
      </ChipModalField>
    )
  return (
    <ChipModalField type='custom' title='Who needs this?'>
      {(aria) => (
        <div
          {...aria}
          role='radiogroup'
          aria-label='Who needs this?'
          className='flex flex-col gap-2'
        >
          {choices.map((choice) => {
            const available = choice.state === 'allowed'
            const forWorkspace = choice.requestedFor === 'workspace'
            return (
              <label
                key={choice.requestedFor}
                className={cn(
                  'flex flex-col gap-0.5 rounded-lg border border-[var(--border-1)] px-3 py-2 has-focus-visible:border-[var(--text-muted)]',
                  available ? 'cursor-default' : 'cursor-pointer',
                  value === choice.requestedFor && 'bg-[var(--surface-active)]'
                )}
              >
                <input
                  type='radio'
                  className='sr-only'
                  name={name}
                  value={choice.requestedFor}
                  checked={value === choice.requestedFor}
                  onChange={() => onChange(choice.requestedFor)}
                  disabled={disabled || available}
                />
                <span className='flex items-center justify-between gap-2 text-sm text-[var(--text-body)]'>
                  {forWorkspace ? 'This workspace' : 'Just me, in all my workspaces'}
                  {(available || choice.pendingRequestId) && (
                    <span className='text-caption text-[var(--text-muted)]'>
                      {available ? 'Already available' : 'Requested'}
                    </span>
                  )}
                </span>
                <span className='text-caption text-[var(--text-muted)]'>
                  {forWorkspace
                    ? `${requestedForLabel('workspace', workspaceName)}.`
                    : 'For Chat and workflows you run yourself. Automated runs can’t use it.'}
                </span>
              </label>
            )
          })}
        </div>
      )}
    </ChipModalField>
  )
}
