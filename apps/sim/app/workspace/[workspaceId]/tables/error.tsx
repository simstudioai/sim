'use client'

import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function TablesError({ error, reset }: ErrorBoundaryProps) {
  return (
    <ErrorState error={error} reset={reset} title="Couldn't load tables" loggerName='TablesError' />
  )
}
