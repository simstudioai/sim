import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'

interface SettingsEmptyStateProps {
  children: ReactNode
  /**
   * `fill` takes the available height — an empty list, or a not-entitled /
   * loading gate. `inline` sits in normal flow — a search that matched nothing.
   * Both read as one line on the content edge. Defaults to `fill`.
   */
  variant?: 'fill' | 'inline'
}

interface SettingsQueryErrorStateProps {
  error: unknown
  fallback: string
  isRetrying: boolean
  onRetry: () => void
  variant?: 'fill' | 'inline'
}

/**
 * Canonical status message for settings surfaces: empty lists, search
 * "no results", and entitlement/loading gates. Centralizes the text token and
 * spacing so every settings page reads identically.
 */
export function SettingsEmptyState({ children, variant = 'fill' }: SettingsEmptyStateProps) {
  return (
    <div
      className={cn(
        'text-sm text-[var(--text-muted)]',
        variant === 'fill' ? 'h-full' : 'flex min-h-[30px] items-center gap-2'
      )}
    >
      {children}
    </div>
  )
}

export function SettingsQueryErrorState({
  error,
  fallback,
  isRetrying,
  onRetry,
  variant,
}: SettingsQueryErrorStateProps) {
  return (
    <div className={variant === 'inline' ? undefined : 'h-full'}>
      <ResourceLoadError
        message={getErrorMessage(error, fallback)}
        isRetrying={isRetrying}
        onRetry={onRetry}
      />
    </div>
  )
}
