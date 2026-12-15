'use client'

import type { ReactNode } from 'react'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { FieldFrame } from '@sim/emcn/field'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { getErrorMessage } from '@sim/utils/errors'
import { ActionRow } from '@/app/(product)/_components/settings-parts/settings-parts'
import type { Credential } from '@/app/(product)/_lib/data/knowledge/connectors'

interface GitHubConnectionFieldProps {
  installations: Credential[]
  credentialId: string | null
  isLoading: boolean
  isFetching: boolean
  error: Error | null
  disabled: boolean
  onRetry: () => void
  onConnect: () => void
  onChange: (credentialId: string) => void
  connecting?: boolean
  connectionError?: string | null
  hint?: string
  onCancel?: () => void
  onCheckConnection: () => void
  isChecking?: boolean
  children?: ReactNode
}

/**
 * An organization's GitHub source: the Sim GitHub App installation it syncs through, chosen from
 * the organizations already connected, or a new one connected in a provider tab.
 */
export function GitHubConnectionField({
  installations,
  credentialId,
  isLoading,
  isFetching,
  error,
  disabled,
  onRetry,
  onConnect,
  onChange,
  connecting = false,
  connectionError,
  hint,
  onCancel,
  onCheckConnection,
  isChecking = false,
  children,
}: GitHubConnectionFieldProps) {
  return (
    <FieldFrame label='GitHub' hint={installations.length > 0 ? undefined : hint}>
      {connecting ? (
        <ActionRow>
          <Button size='sm' disabled={isChecking} onClick={onCheckConnection}>
            {isChecking ? 'Checking GitHub…' : 'Check connection'}
          </Button>
          <Button size='sm' onClick={onCancel}>
            Cancel
          </Button>
        </ActionRow>
      ) : error && installations.length === 0 ? (
        <FailureNotice
          message={getErrorMessage(error, 'Failed to load GitHub connections')}
          retrying={isFetching}
          onRetry={onRetry}
        />
      ) : installations.length > 0 ? (
        <Combobox
          label='GitHub account'
          labelHidden
          searchLabel='Search GitHub connections'
          placeholder='Select GitHub connection'
          options={installations.map((credential) => ({
            value: credential.id,
            label: credential.name || 'GitHub',
          }))}
          value={credentialId}
          onValueChange={(value) => {
            if (value) onChange(value)
          }}
          createLabel='Connect another organization'
          onCreate={onConnect}
          disabled={disabled}
          hint={hint}
        />
      ) : isLoading ? null : (
        <div>
          <Button size='sm' disabled={disabled} onClick={onConnect}>
            Connect GitHub
          </Button>
        </div>
      )}
      {connectionError && <InlineNotice intent='danger' message={connectionError} />}
      {children}
    </FieldFrame>
  )
}
