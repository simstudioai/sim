import { ChipLink } from '@sim/emcn'
import { WORKSPACES_PATH } from '@/lib/navigation/paths'
import { DesktopTitleBarLane } from '@/app/_shell/desktop-title-bar'
import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'

export function WorkspaceAccessDenied() {
  return (
    <main className='desktop-title-bar-page flex bg-[var(--bg)]'>
      <DesktopTitleBarLane />
      <ErrorShell
        headingLevel='h1'
        title='Workspace access denied'
        description='Ask a workspace admin for access, or choose another workspace.'
      >
        <ChipLink href={WORKSPACES_PATH} variant='primary'>
          View your workspaces
        </ChipLink>
      </ErrorShell>
    </main>
  )
}
