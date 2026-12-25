import { useMutation, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { updateWorkspaceContract } from '@/lib/api/contracts/workspaces'
import { validateLogoFile } from '@/lib/uploads/client/logo-file'
import { uploadInternalFileSession } from '@/lib/uploads/client/session-upload'
import { workspaceKeys } from '@/hooks/queries/workspace'

/** Uploads an image and makes it the workspace's logo. */
export function useUploadWorkspaceLogo(workspaceId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (file: File) => {
      const validationError = validateLogoFile(file)
      if (validationError) throw new Error(validationError)
      const { path } = await uploadInternalFileSession({
        purpose: 'workspace_logo',
        workspaceId,
        file,
      })
      return requestJson(updateWorkspaceContract, {
        params: { id: workspaceId },
        body: { logoUrl: path },
      })
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: workspaceKeys.lists() })
      queryClient.invalidateQueries({ queryKey: workspaceKeys.detail(workspaceId) })
    },
  })
}
