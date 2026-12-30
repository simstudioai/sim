'use client'

import { useState } from 'react'
import { AuthButton, AuthSelect } from '@sim/auth-ui'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import type {
  GitHubSearchSetupScope,
  SelectGitHubSearchSetupBody,
} from '@/lib/api/contracts/knowledge/github-setup'
import { resolveGitHubSetupUrl } from '@/lib/knowledge/github-setup-navigation'
import { AuthHeader } from '@/app/(auth)/components'
import { CredentialGroupCompletionHandoff } from '@/app/credential-groups/complete/completion-handoff'
import {
  isGitHubSetupTerminalError,
  useGitHubSearchSetup,
  useSelectGitHubSearchSetup,
} from '@/hooks/queries/github-search-setup'

interface GitHubSetupProps {
  scope: GitHubSearchSetupScope
}

export function GitHubSetup({ scope }: GitHubSetupProps) {
  const query = useGitHubSearchSetup(scope)
  const { mutateAsync: select, isPending } = useSelectGitHubSearchSetup()
  const [error, setError] = useState<string | null>(null)
  const result = query.data

  const choose = async (action: SelectGitHubSearchSetupBody['action']) => {
    setError(null)
    try {
      const response = await select({ ...scope, action })
      window.location.replace(resolveGitHubSetupUrl(response.url, window.location.origin))
    } catch (failure) {
      setError(getUserFacingErrorMessage(failure, "Couldn't connect GitHub. Try again."))
    }
  }

  const failure =
    (isGitHubSetupTerminalError(query.error)
      ? getUserFacingErrorMessage(query.error, "Couldn't connect GitHub. Try again.")
      : null) ??
    (result?.status === 'failed'
      ? result.error
      : result?.status === 'expired'
        ? 'This connection attempt expired. Close this window and connect GitHub again from Sim.'
        : null)

  if (failure)
    return (
      <>
        <CredentialGroupCompletionHandoff completionId={scope.setupId} failure='failed' />
        <AuthHeader title='GitHub not connected' description={failure} />
      </>
    )
  if (result?.status === 'completed') {
    return (
      <>
        <CredentialGroupCompletionHandoff completionId={scope.setupId} />
        <AuthHeader title='GitHub connected' description='You can close this window.' />
      </>
    )
  }
  if (result?.status !== 'choosing') {
    return <AuthHeader title='Connecting GitHub…' />
  }

  return (
    <>
      <AuthHeader title='Choose GitHub account' />
      <div className='au:mt-6 au:flex au:flex-col au:gap-3'>
        <AuthSelect
          aria-label='GitHub account'
          options={result.installations.map((installation) => ({
            value: installation.installationId,
            label: installation.accountLogin,
          }))}
          placeholder={isPending ? 'Connecting GitHub…' : 'Select account'}
          disabled={isPending}
          onChange={(installationId) => void choose({ kind: 'select', installationId })}
        />
        <AuthButton disabled={isPending} onClick={() => void choose({ kind: 'install' })}>
          Connect another organization
        </AuthButton>
        {error && (
          <p role='alert' className='au:text-[var(--auth-error)] au:text-body'>
            {error}
          </p>
        )}
      </div>
    </>
  )
}
