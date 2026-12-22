import { ChipLink } from '@sim/emcn'
import { WORKSPACES_PATH } from '@/lib/navigation/paths'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error/error'

export function OrganizationAccessDenied() {
  return (
    <main className='desktop-title-bar-page flex bg-[var(--bg)]'>
      <DesktopTitleBarLane />
      <ErrorShell
        headingLevel='h1'
        title='Organization access denied'
        description='You are not a member of this organization. Ask an organization admin to add you.'
      >
        <ChipLink href={WORKSPACES_PATH} variant='primary'>
          View your workspaces
        </ChipLink>
      </ErrorShell>
    </main>
  )
}
