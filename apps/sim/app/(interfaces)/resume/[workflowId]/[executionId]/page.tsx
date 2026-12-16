import type { SessionPrincipal } from '@sim/auth/principal'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { ResumeExecutionUnavailable } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-execution-unavailable'
import { readResumePageAccess } from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-page-access'
import ResumeExecutionPage from '@/app/(interfaces)/resume/[workflowId]/[executionId]/resume-page-client'

export const metadata: Metadata = {
  title: 'Resume Execution',
  robots: { index: false, follow: false },
}

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageParams {
  workflowId: string
  executionId: string
}

export default async function ResumeExecutionPageWrapper({
  params,
  searchParams,
}: {
  params: Promise<PageParams>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const resolvedParams = await params
  const resolvedSearchParams = await searchParams

  const { workflowId, executionId } = resolvedParams
  const initialContextIdParam = resolvedSearchParams?.contextId
  const initialContextId = Array.isArray(initialContextIdParam)
    ? initialContextIdParam[0]
    : initialContextIdParam
  const resumePath = `/resume/${encodeURIComponent(workflowId)}/${encodeURIComponent(executionId)}${
    initialContextId ? `?${new URLSearchParams({ contextId: initialContextId })}` : ''
  }`
  const session = await getSession()
  if (!session?.user?.id) {
    redirect(`/login?callbackUrl=${encodeURIComponent(resumePath)}`)
  }
  if (!session.session?.id) throw new Error('Authenticated session is missing its session ID')

  const principal: SessionPrincipal = {
    kind: 'session',
    userId: session.user.id,
    sessionId: session.session.id,
  }
  const access = await readResumePageAccess(principal, { workflowId, executionId })
  if (!access.canRead) return <ResumeExecutionUnavailable />

  return (
    <ResumeExecutionPage
      key={`${workflowId}:${executionId}:${initialContextId ?? ''}`}
      params={resolvedParams}
      initialContextId={initialContextId}
      resumeRefusal={access.resumeRefusal}
    />
  )
}
