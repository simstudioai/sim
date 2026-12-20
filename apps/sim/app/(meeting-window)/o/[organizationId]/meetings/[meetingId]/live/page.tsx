import { Suspense } from 'react'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { SettingsNavigationProvider } from '@/components/settings/settings-navigation-provider'
import { meetingParams } from '@/lib/api/contracts/meetings'
import { getSession } from '@/lib/auth'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { organizationRoutes } from '@/lib/navigation/paths'
import { getOrganizationSurfaceContext } from '@/lib/organizations/surface'
import { buildAuthCrossLink } from '@/app/(auth)/auth-redirect'
import MeetingWindowLoading from '@/app/(meeting-window)/o/[organizationId]/meetings/[meetingId]/live/loading'
import { MeetingWindow } from '@/app/(meeting-window)/o/[organizationId]/meetings/[meetingId]/live/meeting-window'
import { OrganizationProvider } from '@/app/o/[organizationId]/providers/organization-provider'
import { FeatureFlagsProvider } from '@/app/workspace/[workspaceId]/providers/feature-flags-provider'

/** None of what these turn on appears in this window. */
const NO_FLAGS = {
  dashboards: false,
  'workflow-tests': false,
  changelog: false,
  'mothership-model-selector': false,
  'mothership-plan-mode': false,
} as const

export const metadata: Metadata = { title: 'Meeting' }

interface MeetingWindowPageProps {
  params: Promise<{ organizationId: string; meetingId: string }>
}

/**
 * The floating window of a meeting being recorded in Sim Desktop. Outside the organization's own
 * routes because it has none of their surroundings: no sidebar, no navigation.
 */
export default async function MeetingWindowPage({ params }: MeetingWindowPageProps) {
  const { organizationId, meetingId } = await params
  if (!meetingParams.shape.meetingId.safeParse(meetingId).success) notFound()
  const session = await getSession()
  if (!session?.user)
    redirect(
      buildAuthCrossLink('/login', {
        callbackUrl: `${organizationRoutes(organizationId).meeting(meetingId)}/live`,
        isInviteFlow: false,
      })
    )
  const context = await getOrganizationSurfaceContext(organizationId, session.user.id)
  if (!context || !(await isMeetingsEnabled(organizationId))) notFound()
  return (
    <OrganizationProvider context={context}>
      <SettingsNavigationProvider navigationTarget='_blank'>
        <FeatureFlagsProvider flags={NO_FLAGS}>
          <Suspense fallback={<MeetingWindowLoading />}>
            <MeetingWindow organizationId={organizationId} meetingId={meetingId} />
          </Suspense>
        </FeatureFlagsProvider>
      </SettingsNavigationProvider>
    </OrganizationProvider>
  )
}
