/**
 * The workflow editor's deploy seam. Deploy, redeploy, undeploy, versions, the public API, chat and
 * MCP deployments run the legacy deploy hooks, query hooks and comparison logic unchanged; only the
 * views are Platform's. The Terminal and Variables tabs keep their own subfolders.
 */

export { useIdentifierValidation } from '@/components/workflow-editor/components/panel/components/deploy/components/deploy-modal/components/chat/hooks/use-identifier-validation'
export {
  hasExistingPassword,
  isPasswordRequired,
  isWhitespaceOnlyPassword,
  shouldConfirmPasswordChange,
} from '@/components/workflow-editor/components/panel/components/deploy/components/deploy-modal/components/chat/utils'
export {
  type ComparePair,
  resolveComparePair,
} from '@/components/workflow-editor/components/panel/components/deploy/components/deploy-modal/components/general/compare-pair'
export { formatVersionLabel } from '@/components/workflow-editor/components/panel/components/deploy/components/deploy-modal/components/general/format-version-label'
export {
  type DeployReadiness,
  useDeployReadiness,
} from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-deploy-readiness'
export {
  type DeploymentViewState,
  useDeploymentViewState,
} from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-deployment-view-state'
export { useDraftWorkflowState } from '@/components/workflow-editor/components/panel/components/deploy/hooks/use-draft-workflow-state'
export { diffOrderedRows } from '@/components/workflow-editor/workflow-diff/components/change-list/ordered-row-diff'
export {
  getStructuredValuePresentation,
  mappingPresentation,
  type StructuredValuePresentation,
} from '@/components/workflow-editor/workflow-diff/components/change-list/value-presentation'
export {
  type BlockChangeEntry,
  classifyChange,
  containerFieldLabel,
  findSubBlockConfig,
  formatScalar,
  isBlankValue,
  isSentenceLike,
  listBlockChanges,
  maskSecretsDeep,
  toDiffText,
} from '@/components/workflow-editor/workflow-diff/utils'
export { ApiClientError } from '@/lib/api/client/errors'
export type {
  DeploymentOperationSummary,
  DeploymentVersion,
} from '@/lib/api/contracts/deployments'
export { buildChatDeploymentUrl } from '@/lib/chat-deployments/urls'
export { buildDiffRows, type DiffLine } from '@/lib/diff/lines'
export {
  extractDescriptionOverrides,
  extractInputFormatFromBlocks,
  generateToolInputSchema,
  getMeaningfulWorkflowDescription,
  sanitizeToolName,
} from '@/lib/mcp/workflow-tool-schema'
export { validateAllowlistEntry } from '@/lib/messaging/email/validation'
export {
  buildWorkflowDiffOverlay,
  generateWorkflowDiffSummary,
  omitPresentationChanges,
  type WorkflowDiffSummary,
} from '@/lib/workflows/comparison'
export type { EdgeChange } from '@/lib/workflows/comparison/compare'
export { formatValueForDisplay, resolveFieldLabel } from '@/lib/workflows/comparison/resolve-values'
export { normalizeInputFormatValue } from '@/lib/workflows/input-format'
export { buildInputExample } from '@/lib/workflows/operations/deployment-utils'
export {
  AGENT_STREAM_PROTOCOL_HEADER_LABEL,
  AGENT_STREAM_PROTOCOL_V1,
} from '@/lib/workflows/streaming/agent-stream-protocol'
export { formatInternalOutputSelector } from '@/lib/workflows/streaming/output-selector'
export { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
export type { InputFormatField } from '@/lib/workflows/types'
export {
  type DeployOutcome,
  isStillActive,
  toastDeployWarnings,
  useWorkflowDeploy,
} from '@/app/(product)/_lib/data/workflow-deploy/use-workflow-deploy'
export { apiKeysQueryOptions } from '@/hooks/queries/api-key-list'
export { useApiKeys } from '@/hooks/queries/api-keys'
export {
  type AuthType,
  type ChatFormData,
  useCreateChat,
  useDeleteChat,
  useRevealChatPassword,
  useUpdateChat,
} from '@/hooks/queries/chats'
export {
  type ChatDetail,
  useActivateDeploymentVersion,
  useChatDeploymentInfo,
  useDeploymentInfo,
  useDeploymentVersions,
  useGenerateVersionDescription,
  useUndeployWorkflow,
  useUpdateDeploymentVersion,
  useUpdatePublicApi,
} from '@/hooks/queries/deployments'
export { invalidateDeploymentQueries } from '@/hooks/queries/utils/deployment-keys'
export {
  useAddWorkflowMcpTool,
  useDeleteWorkflowMcpTool,
  useUpdateWorkflowMcpTool,
  useWorkflowMcpServers,
  type WorkflowMcpServer,
  type WorkflowMcpTool,
  workflowMcpServerKeys,
  workflowMcpServersQueryOptions,
  workflowMcpToolsQueryOptions,
} from '@/hooks/queries/workflow-mcp-servers'
export { useDeploymentVersionState, useRevertToVersion } from '@/hooks/queries/workflows'
export { useWorkspaceSettings, workspaceSettingsQueryOptions } from '@/hooks/queries/workspace'
export { useSettingsNavigation } from '@/hooks/use-settings-navigation'
export { EMPTY_SUBBLOCK_VALUES } from '@/stores/workflows/subblock/store'
