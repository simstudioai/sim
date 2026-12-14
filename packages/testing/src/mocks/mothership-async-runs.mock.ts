import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/mothership/async-runs/repository`.
 *
 * Every repository call is a bare `vi.fn()` except:
 * - `mockWithRunAdmissionLock` runs its `action` with an empty transaction object `{}` and returns
 *   its result (the advisory lock itself is not modelled).
 * - `mockGetRunSecretAuthority` resolves the no-secrets authority.
 * - `mockGetClaimedWorkflowExecutionId` is a faithful port (strips the real `'workflow:'` claim prefix).
 * - `mockStopLiveRunsTx`, `mockFindWorkspacesWithLiveRunsTx`, `mockGetUnsettledStreamSandboxProcesses`, `mockGetUnsettledClientWorkflowExecutions`,
 *   `mockGetDetachedWorkflowExecutions` and `mockGetAsyncToolCalls` resolve `[]`.
 *
 * @example
 * ```ts
 * import { mothershipAsyncRunsMockFns } from '@sim/testing/mocks/mothership-async-runs.mock'
 *
 * mothershipAsyncRunsMockFns.mockGetLatestRunForStream.mockResolvedValue({ chatId: 'chat-1', status: 'active' })
 * ```
 */
export const mothershipAsyncRunsMockFns = {
  mockWithRunAdmissionLock: vi.fn(
    async (_userId: string, _streamId: string, action: (tx: unknown) => unknown) => action({})
  ),
  mockRequestRunStop: vi.fn(),
  mockStopLiveRunsTx: vi.fn(async () => []),
  mockFindWorkspacesWithLiveRunsTx: vi.fn(async () => []),
  mockIsRunStopRequested: vi.fn(),
  mockCreateRunSegment: vi.fn(),
  mockInsertRunSegment: vi.fn(),
  mockUpdateRunStatus: vi.fn(),
  mockRecordRunBillingAdmission: vi.fn(),
  mockGetLatestRunForStream: vi.fn(),
  mockGetRunSecretAuthority: vi.fn(async (..._args: unknown[]) => ({
    secretMountPolicy: { secretScope: 'selected' as const, mountedSecrets: [] as string[] },
    secretActorUserId: null as string | null,
  })),
  mockGetRunSegment: vi.fn(),
  mockUpsertAsyncToolCall: vi.fn(),
  mockGetAsyncToolCall: vi.fn(),
  mockMarkAsyncToolRunning: vi.fn(),
  mockClaimToolExecution: vi.fn(),
  mockClaimDesktopToolCall: vi.fn(),
  mockRenewSimToolExecutionLease: vi.fn(),
  /** No chat-view lease by default: a pending call keeps its plain wait budget. */
  mockGetChatViewDesktopLeaseRemainingMs: vi.fn(
    async (_toolCallId: string): Promise<number | null> => null
  ),
  mockRevokeExpiredSimToolExecutions: vi.fn(),
  /** No Sim tool still running by default, so a takeover may proceed. */
  mockHasLiveSimToolExecution: vi.fn(async (_runId: string): Promise<boolean> => false),
  mockRevokeExhaustedSimToolExecutions: vi.fn(async (_runId: string): Promise<unknown[]> => []),
  mockSettleSimToolExecution: vi.fn(),
  mockSettleClientWorkflowToolExecution: vi.fn(),
  mockRecordSimSandboxProcess: vi.fn(),
  mockSettleSimSandboxProcess: vi.fn(),
  mockGetUnsettledStreamSandboxProcesses: vi.fn(
    async (..._args: unknown[]): Promise<unknown[]> => []
  ),
  mockIsActiveSandboxResourceOwner: vi.fn(),
  mockPrepareWorkbenchAccess: vi.fn(),
  mockHasOtherLiveWorkbenchExecution: vi.fn(),
  mockCloseStreamToolAdmission: vi.fn(),
  mockAreStreamToolExecutionsSettled: vi.fn(),
  mockGetUnsettledClientWorkflowExecutions: vi.fn(
    async (..._args: unknown[]): Promise<unknown[]> => []
  ),
  mockGetDetachedWorkflowExecutions: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
  mockGetClaimedWorkflowExecutionId: vi.fn(
    (claimedBy: string | null | undefined): string | undefined => {
      if (!claimedBy?.startsWith('workflow:')) return undefined
      const executionId = claimedBy.slice('workflow:'.length)
      return executionId.length > 0 ? executionId : undefined
    }
  ),
  mockClaimWorkflowToolExecution: vi.fn(),
  mockReleaseWorkflowToolExecutionClaim: vi.fn(),
  mockClaimBrowserDownloadSave: vi.fn(),
  mockCompleteAsyncToolCall: vi.fn(),
  mockCompleteOwnedSimToolCall: vi.fn(),
  mockCompleteOwnedDesktopToolCall: vi.fn(),
  mockCompletePendingAsyncToolCall: vi.fn(),
  mockCompleteClaimedAsyncToolCall: vi.fn(),
  mockDetachAsyncToolCall: vi.fn(),
  mockReplaceTerminalAsyncToolCallResult: vi.fn(),
  mockRecordToolPermissionDecision: vi.fn(),
  mockGetAsyncToolCalls: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
  mockClaimCompletedAsyncToolCall: vi.fn(),
}

/**
 * Static mock module for `@/lib/mothership/async-runs/repository`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)
 * ```
 */
export const mothershipAsyncRunsMock = {
  TERMINAL_RUN_STATUSES: ['complete', 'error', 'cancelled'],
  withRunAdmissionLock: mothershipAsyncRunsMockFns.mockWithRunAdmissionLock,
  requestRunStop: mothershipAsyncRunsMockFns.mockRequestRunStop,
  stopLiveRunsTx: mothershipAsyncRunsMockFns.mockStopLiveRunsTx,
  findWorkspacesWithLiveRunsTx: mothershipAsyncRunsMockFns.mockFindWorkspacesWithLiveRunsTx,
  isRunStopRequested: mothershipAsyncRunsMockFns.mockIsRunStopRequested,
  createRunSegment: mothershipAsyncRunsMockFns.mockCreateRunSegment,
  insertRunSegment: mothershipAsyncRunsMockFns.mockInsertRunSegment,
  updateRunStatus: mothershipAsyncRunsMockFns.mockUpdateRunStatus,
  recordRunBillingAdmission: mothershipAsyncRunsMockFns.mockRecordRunBillingAdmission,
  getLatestRunForStream: mothershipAsyncRunsMockFns.mockGetLatestRunForStream,
  getRunSecretAuthority: mothershipAsyncRunsMockFns.mockGetRunSecretAuthority,
  getRunSegment: mothershipAsyncRunsMockFns.mockGetRunSegment,
  upsertAsyncToolCall: mothershipAsyncRunsMockFns.mockUpsertAsyncToolCall,
  getAsyncToolCall: mothershipAsyncRunsMockFns.mockGetAsyncToolCall,
  markAsyncToolRunning: mothershipAsyncRunsMockFns.mockMarkAsyncToolRunning,
  claimToolExecution: mothershipAsyncRunsMockFns.mockClaimToolExecution,
  claimDesktopToolCall: mothershipAsyncRunsMockFns.mockClaimDesktopToolCall,
  renewSimToolExecutionLease: mothershipAsyncRunsMockFns.mockRenewSimToolExecutionLease,
  getChatViewDesktopLeaseRemainingMs:
    mothershipAsyncRunsMockFns.mockGetChatViewDesktopLeaseRemainingMs,
  revokeExpiredSimToolExecutions: mothershipAsyncRunsMockFns.mockRevokeExpiredSimToolExecutions,
  hasLiveSimToolExecution: mothershipAsyncRunsMockFns.mockHasLiveSimToolExecution,
  revokeExhaustedSimToolExecutions: mothershipAsyncRunsMockFns.mockRevokeExhaustedSimToolExecutions,
  settleSimToolExecution: mothershipAsyncRunsMockFns.mockSettleSimToolExecution,
  settleClientWorkflowToolExecution:
    mothershipAsyncRunsMockFns.mockSettleClientWorkflowToolExecution,
  recordSimSandboxProcess: mothershipAsyncRunsMockFns.mockRecordSimSandboxProcess,
  settleSimSandboxProcess: mothershipAsyncRunsMockFns.mockSettleSimSandboxProcess,
  getUnsettledStreamSandboxProcesses:
    mothershipAsyncRunsMockFns.mockGetUnsettledStreamSandboxProcesses,
  isActiveSandboxResourceOwner: mothershipAsyncRunsMockFns.mockIsActiveSandboxResourceOwner,
  prepareWorkbenchAccess: mothershipAsyncRunsMockFns.mockPrepareWorkbenchAccess,
  hasOtherLiveWorkbenchExecution: mothershipAsyncRunsMockFns.mockHasOtherLiveWorkbenchExecution,
  closeStreamToolAdmission: mothershipAsyncRunsMockFns.mockCloseStreamToolAdmission,
  areStreamToolExecutionsSettled: mothershipAsyncRunsMockFns.mockAreStreamToolExecutionsSettled,
  getUnsettledClientWorkflowExecutions:
    mothershipAsyncRunsMockFns.mockGetUnsettledClientWorkflowExecutions,
  getDetachedWorkflowExecutions: mothershipAsyncRunsMockFns.mockGetDetachedWorkflowExecutions,
  getClaimedWorkflowExecutionId: mothershipAsyncRunsMockFns.mockGetClaimedWorkflowExecutionId,
  claimWorkflowToolExecution: mothershipAsyncRunsMockFns.mockClaimWorkflowToolExecution,
  releaseWorkflowToolExecutionClaim:
    mothershipAsyncRunsMockFns.mockReleaseWorkflowToolExecutionClaim,
  claimBrowserDownloadSave: mothershipAsyncRunsMockFns.mockClaimBrowserDownloadSave,
  completeAsyncToolCall: mothershipAsyncRunsMockFns.mockCompleteAsyncToolCall,
  completeOwnedSimToolCall: mothershipAsyncRunsMockFns.mockCompleteOwnedSimToolCall,
  completeOwnedDesktopToolCall: mothershipAsyncRunsMockFns.mockCompleteOwnedDesktopToolCall,
  completePendingAsyncToolCall: mothershipAsyncRunsMockFns.mockCompletePendingAsyncToolCall,
  completeClaimedAsyncToolCall: mothershipAsyncRunsMockFns.mockCompleteClaimedAsyncToolCall,
  detachAsyncToolCall: mothershipAsyncRunsMockFns.mockDetachAsyncToolCall,
  replaceTerminalAsyncToolCallResult:
    mothershipAsyncRunsMockFns.mockReplaceTerminalAsyncToolCallResult,
  recordToolPermissionDecision: mothershipAsyncRunsMockFns.mockRecordToolPermissionDecision,
  getAsyncToolCalls: mothershipAsyncRunsMockFns.mockGetAsyncToolCalls,
  claimCompletedAsyncToolCall: mothershipAsyncRunsMockFns.mockClaimCompletedAsyncToolCall,
}
