'use client'

import { type ErrorBoundaryProps, ErrorState } from '@/app/workspace/[workspaceId]/components/error'

export default function TestsError({ error, reset }: ErrorBoundaryProps) {
  return (
    <ErrorState error={error} reset={reset} title="Couldn't load tests" loggerName='TestsError' />
  )
}
