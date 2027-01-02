'use client'

import { useId, useMemo, useState } from 'react'
import { Chip, ChipDropdown, ChipInput, ChipTextarea, EmptyLine } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'
import { SettingsField } from '@/components/settings/settings-field'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import type { SandboxDependencyIssue } from '@/lib/api/contracts/sandboxes'
import { ManagedCliSelect } from '@/app/workspace/[workspaceId]/settings/components/sandboxes/components/managed-cli-select'
import {
  DEPENDENCY_PLACEHOLDERS,
  LANGUAGE_OPTIONS,
  sandboxContentsSummary,
  type SandboxDraft,
  SYSTEM_PACKAGE_PLACEHOLDER,
} from '@/app/workspace/[workspaceId]/settings/components/sandboxes/utils'
import type { Sandbox } from '@/hooks/queries/sandboxes'

interface SandboxEditorProps {
  draft: SandboxDraft
  onChange: (draft: SandboxDraft) => void
  /** Server-reported bad dependency lines, addressed to the row the user typed them on. */
  dependencyIssues: SandboxDependencyIssue[]
  /** Server-reported bad system-package lines, addressed to the row the user typed them on. */
  systemPackageIssues: SandboxDependencyIssue[]
  disabled?: boolean
  /** Build status row. Absent for an unsaved sandbox and under the runtime strategy. */
  status?: React.ReactNode
}

export function SandboxEditor({
  draft,
  onChange,
  dependencyIssues,
  systemPackageIssues,
  disabled = false,
  status,
}: SandboxEditorProps) {
  const nameId = useId()
  const dependencyIssuesByLine = useMemo(() => {
    const byLine = new Map<number, SandboxDependencyIssue>()
    for (const issue of dependencyIssues) {
      if (!byLine.has(issue.line)) byLine.set(issue.line, issue)
    }
    return byLine
  }, [dependencyIssues])

  const systemPackageIssuesByLine = useMemo(() => {
    const byLine = new Map<number, SandboxDependencyIssue>()
    for (const issue of systemPackageIssues) {
      if (!byLine.has(issue.line)) byLine.set(issue.line, issue)
    }
    return byLine
  }, [systemPackageIssues])

  return (
    <>
      <SettingsSection label='Details'>
        <SettingsField label='Name' htmlFor={nameId} required>
          <ChipInput
            id={nameId}
            aria-required
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
            placeholder='bigquery-etl'
            disabled={disabled}
            maxLength={64}
            autoComplete='off'
          />
        </SettingsField>
        <SettingsRow label='Language'>
          <div className='w-45'>
            <ChipDropdown
              aria-label='Language'
              fullWidth
              value={draft.language}
              onChange={(language) => onChange({ ...draft, language })}
              options={LANGUAGE_OPTIONS.map((option) => ({
                label: option.label,
                value: option.value,
              }))}
              disabled={disabled}
            />
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection label='Dependencies'>
        <div className='flex flex-col gap-2'>
          <ChipTextarea
            aria-label='Dependencies'
            value={draft.dependencies}
            onChange={(event) => onChange({ ...draft, dependencies: event.target.value })}
            placeholder={DEPENDENCY_PLACEHOLDERS[draft.language]}
            rows={8}
            disabled={disabled}
            error={dependencyIssues.length > 0}
            spellCheck={false}
            autoComplete='off'
          />
          <p className='text-caption text-[var(--text-muted)]'>
            One per line. Version pins are optional
          </p>
          {dependencyIssues.length > 0 && (
            <ul className='flex flex-col gap-1'>
              {[...dependencyIssuesByLine.values()].map((issue) => (
                <li key={issue.line} className='text-caption text-[var(--text-error)]'>
                  Line {issue.line}: {issue.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SettingsSection>

      <SettingsSection label='Managed CLI tools'>
        <ManagedCliSelect
          value={draft.cliTools}
          onChange={(cliTools) => onChange({ ...draft, cliTools })}
          disabled={disabled}
        />
      </SettingsSection>

      <SettingsSection label='System packages'>
        <div className='flex flex-col gap-2'>
          <ChipTextarea
            aria-label='System packages'
            value={draft.systemPackages}
            onChange={(event) => onChange({ ...draft, systemPackages: event.target.value })}
            placeholder={SYSTEM_PACKAGE_PLACEHOLDER}
            rows={6}
            disabled={disabled}
            error={systemPackageIssues.length > 0}
            spellCheck={false}
            autoComplete='off'
          />
          <p className='text-caption text-[var(--text-muted)]'>
            One Debian/APT package per line. Version pins are optional
          </p>
          {systemPackageIssues.length > 0 && (
            <ul className='flex flex-col gap-1'>
              {[...systemPackageIssuesByLine.values()].map((issue) => (
                <li key={issue.line} className='text-caption text-[var(--text-error)]'>
                  Line {issue.line}: {issue.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SettingsSection>

      {status && <SettingsSection label='Status'>{status}</SettingsSection>}
    </>
  )
}

const STATUS_LABEL: Record<string, string> = {
  ready: 'Ready',
  failed: 'Failed',
  building: 'Building',
  pending: 'Queued',
}

interface SandboxStatusProps {
  sandbox: Sandbox
  /** Runtime-strategy deployments have no build to report. */
  strategy: 'prebuilt' | 'runtime'
  onRetry?: () => void
  retrying?: boolean
  retryDisabled?: boolean
}

export function SandboxStatus({
  sandbox,
  strategy,
  onRetry,
  retrying = false,
  retryDisabled = false,
}: SandboxStatusProps) {
  const [showLog, setShowLog] = useState(false)

  if (strategy === 'runtime') {
    return (
      <p className='text-caption text-[var(--text-muted)]'>
        Anything you add here installs on every run, which slows startup
      </p>
    )
  }

  const summary = sandboxContentsSummary(sandbox)
  if (!summary) {
    return <EmptyLine>No dependencies, system packages, or managed CLI tools yet</EmptyLine>
  }

  const status = sandbox.buildStatus ?? 'pending'

  return (
    <>
      <SettingsRow label={STATUS_LABEL[status]} description={summary}>
        {status === 'failed' && onRetry && (
          <Chip
            leftIcon={RefreshCw}
            variant='border-shadow'
            disabled={retrying || retryDisabled}
            disabledReason={retryDisabled ? 'Save or discard changes before retrying' : undefined}
            onClick={onRetry}
          >
            {retrying ? 'Retrying…' : 'Try again'}
          </Chip>
        )}
      </SettingsRow>

      {status === 'failed' && sandbox.errorMessage && (
        <div className='flex flex-col items-start gap-2'>
          <p className='text-caption text-[var(--text-error)]'>{sandbox.errorMessage}</p>
          {sandbox.errorDetail && (
            <>
              <Chip variant='border-shadow' onClick={() => setShowLog((open) => !open)}>
                {showLog ? 'Hide log' : 'View log'}
              </Chip>
              {showLog && (
                <pre className='max-h-64 w-full overflow-auto font-mono text-caption whitespace-pre-wrap text-[var(--text-muted)]'>
                  {sandbox.errorDetail}
                </pre>
              )}
            </>
          )}
        </div>
      )}
    </>
  )
}
