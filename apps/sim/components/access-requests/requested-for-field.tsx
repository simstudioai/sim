'use client'

import { ChipModalField, ChipSwitch } from '@sim/emcn'
import type { AccessRequestedFor } from '@/lib/access-requests/requested-for'
import type { AccessRequestDiscoveryEntry } from '@/lib/api/contracts/access-requests'

type AccessRequestChoice = AccessRequestDiscoveryEntry['choices'][number]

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
  if (choices.length < 2)
    return (
      <ChipModalField type='custom' title='For'>
        <p className='text-sm break-words text-[var(--text-primary)]'>
          {requestedForLabel(value, workspaceName)}
        </p>
      </ChipModalField>
    )
  const selected = choices.find((choice) => choice.requestedFor === value)
  return (
    <ChipModalField
      type='custom'
      title='Who needs this'
      hint={
        selected?.requestedFor === 'workspace'
          ? requestedForLabel('workspace', workspaceName)
          : "For Chat and workflows you run yourself. Automated runs can't use it"
      }
    >
      {(aria) => (
        <ChipSwitch
          {...aria}
          value={value}
          onChange={onChange}
          disabled={disabled}
          options={choices.map((choice) => {
            const available = choice.state === 'allowed'
            const status = available
              ? 'Already available'
              : choice.pendingRequestId
                ? 'Requested'
                : null
            return {
              value: choice.requestedFor,
              disabled: available,
              label: (
                <>
                  {choice.requestedFor === 'workspace'
                    ? 'This workspace'
                    : 'Just me, in all my workspaces'}
                  {status && <span className='text-[var(--text-muted)]'>{` · ${status}`}</span>}
                </>
              ),
            }
          })}
        />
      )}
    </ChipModalField>
  )
}
