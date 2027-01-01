export { principalAuditSource } from '@/lib/core/application/audit-source'
export {
  type AuthorizedWorkspaceUseCaseContext,
  type AuthorizedWorkspaceUseCaseDefinition,
  type AuthorizingUseCase,
  defineAuthorizedWorkspaceUseCase,
  recordProjectedUseCaseAuditEntries,
  type WorkspaceUseCaseAuditEntry,
  type WorkspaceUseCaseAuditRollup,
} from '@/lib/core/application/authorized-workspace-use-case'
export {
  type ForbiddenDetailCode,
  ForbiddenOperationError,
  forbiddenErrorDetails,
} from '@/lib/core/application/forbidden'
export {
  admitsPersonalApiKey,
  credentialApiScopes,
  InsufficientScopeError,
  OAuthAccessTokenExpiredError,
  requireOAuthOperationScope,
} from '@/lib/core/application/oauth-authorization'
export {
  isRefusalError,
  type RefusalReason,
  refusalReason,
} from '@/lib/core/application/refusal-reason'
export {
  type ApplicationOperation,
  assertOperationCapability,
  assertOperationPrincipal,
  defineOperation,
  type OperationUseCase,
} from '@/lib/core/application/operation'
export type {
  WorkspaceAuthorizationContext,
  WorkspaceAuthorizationOptions,
  WorkspaceDelegationPolicy,
} from '@/lib/core/application/workspace-authorization'
export {
  authorizeWorkspaceOperation,
  capabilityGovernedPrincipalSubject,
  capabilityGovernedPrincipalUserId,
  DelegatedServiceAuthorizationError,
  DelegatedWorkspaceAuthorizationError,
  InsufficientWorkspacePermissionsError,
  NoWorkspaceAccessError,
  PersonalApiKeysDisabledError,
  PrincipalKindAuthorizationError,
  requireAllowedWorkspacePrincipal,
  requireCurrentHumanRole,
  requireUserCredentialCapabilities,
  userCredentialRefusalError,
  WorkspaceApiKeyAuthorizationError,
  WorkspaceApiKeyScopeAuthorizationError,
  workspaceCapabilitySubject,
} from '@/lib/core/application/workspace-authorization'
export {
  defineWorkspaceOperation,
  type PrincipalForOperation,
  type WorkspaceOperation,
} from '@/lib/core/application/workspace-operation'
export { PermissionGroupCapabilityError } from '@/lib/permission-groups/capability-error'
export {
  admitContent,
  admitEach,
  admitWrittenContent,
  type ContentDeliveryDeclaration,
  type ContentDeliveryGate,
  ContentDeliveryUnobservedError,
  ContentGateFailure,
  type ContentProvenance,
  type ContentRefusalReason,
  ContentRefusedError,
  type ContentSource,
  type ContentSourceKind,
  type ContentVerdict,
  type ContentView,
  countWithheldContent,
  isCopilotPrincipal,
  mustClassifyContent,
  noteContentDeliveryOperation,
  observeContentDelivery,
  observeContentOutsideModel,
  redactBeforeCutting,
  requireAdmittedContent,
  runDeclaredContentOperation,
  runWorkflowOutsideContentDelivery,
  trackContentDelivery,
  type WithheldContent,
} from './content-delivery'
