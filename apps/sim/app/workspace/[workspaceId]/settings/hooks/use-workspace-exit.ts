import { usePathname, useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { useSession } from '@/lib/auth/client'
import { useLeaveWorkspace } from '@/hooks/queries/invitations'
import { useDeleteWorkspace, useOrderedWorkspacesQuery } from '@/hooks/queries/workspace'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

/**
 * Deletes or leaves the open workspace, then opens the next one in switcher order at its home.
 * Both reject with the server's refusal, for the confirm to show; a leave that already navigated
 * away also toasts it, since the page holding that confirm is gone.
 */
export function useWorkspaceExit(workspaceId: string) {
  const router = useRouter()
  const pathname = usePathname()
  const { data: session } = useSession()
  const sessionUserId = session?.user?.id
  const switchToWorkspace = useWorkflowRegistry((state) => state.switchToWorkspace)
  const { data: workspaces = [] } = useOrderedWorkspacesQuery()
  const deleteMutation = useDeleteWorkspace()
  const leaveMutation = useLeaveWorkspace()

  const nextWorkspaceId = workspaces.find((w) => w.id !== workspaceId)?.id

  const openWorkspace = (targetWorkspaceId: string) => {
    switchToWorkspace(targetWorkspaceId)
    router.push(`/workspace/${targetWorkspaceId}`)
  }

  const deleteWorkspace = async () => {
    await deleteMutation.mutateAsync({ workspaceId })
    if (nextWorkspaceId) openWorkspace(nextWorkspaceId)
  }

  const leaveWorkspace = async () => {
    if (!sessionUserId) throw new Error('Sign in again to leave this workspace')
    const returnHref = pathname
    const leave = leaveMutation.mutateAsync({ userId: sessionUserId, workspaceId })
    if (nextWorkspaceId) openWorkspace(nextWorkspaceId)
    try {
      await leave
    } catch (error) {
      /**
       * A refused leave returns the user to where they were, unless they have moved on since.
       * This page unmounted with the navigation away, so where they are is read from the browser:
       * still in the left workspace, or on the next one's landing page, means they haven't moved.
       * It pushes the path itself, since the navigation away may still be in flight, and the
       * rollback makes the left workspace active again.
       */
      if (nextWorkspaceId) {
        const here = window.location.pathname
        const inLeft =
          here === `/workspace/${workspaceId}` || here.startsWith(`/workspace/${workspaceId}/`)
        const landed =
          here === `/workspace/${nextWorkspaceId}` || here === `/workspace/${nextWorkspaceId}/home`
        if (inLeft || landed) {
          switchToWorkspace(workspaceId)
          router.push(returnHref)
        }
        toastError("Couldn't leave workspace", error)
      }
      throw error
    }
  }

  return { deleteWorkspace, leaveWorkspace }
}
