/**
 * Discards a copilot diff pending on the open workflow, as a surface leaving it must. The
 * diff store reaches the block registry, so it loads here at the moment of use rather than
 * with the workspace shell; the editor that follows loads it anyway.
 */
export async function clearPendingWorkflowDiff(): Promise<void> {
  const { useWorkflowDiffStore } = await import('@/stores/workflow-diff/store')
  useWorkflowDiffStore.getState().clearDiff()
}
