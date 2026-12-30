import type {
  OAuthAccessTokenPrincipal,
  PersonalApiKeyPrincipal,
  SessionPrincipal,
  SubjectDelegatedPrincipal,
  WorkflowExecutionDelegatedPrincipal,
  WorkspaceApiKeyPrincipal,
} from '@sim/auth/principal'

type CopilotDelegatedPrincipal = Extract<SubjectDelegatedPrincipal, { serviceId: 'copilot' }>

/**
 * Fixed issue time for delegated principals, so assertions and snapshots stay
 * deterministic. Pair with {@link TEST_PRINCIPAL_EXPIRES_AT}.
 */
export const TEST_PRINCIPAL_ISSUED_AT = new Date('2026-01-01T00:00:00.000Z')

/** Far-future expiry: a delegated principal from these factories never expires mid-test. */
export const TEST_PRINCIPAL_EXPIRES_AT = new Date('2099-01-01T00:00:00.000Z')

/**
 * A browser-session principal. Defaults: `user-1` / `session-1`.
 *
 * @example
 * ```ts
 * await renameWidget({ principal: createSessionPrincipal({ userId: 'admin' }), ... })
 * ```
 */
export function createSessionPrincipal(
  overrides: Partial<SessionPrincipal> = {}
): SessionPrincipal {
  return { kind: 'session', userId: 'user-1', sessionId: 'session-1', ...overrides }
}

/**
 * An OAuth-access-token principal: an outside client acting for a person. Defaults: `user-1` /
 * `client-1` / `token-1`, read and write API scopes, and {@link TEST_PRINCIPAL_EXPIRES_AT}.
 */
export function createOAuthAccessTokenPrincipal(
  overrides: Partial<OAuthAccessTokenPrincipal> = {}
): OAuthAccessTokenPrincipal {
  return {
    kind: 'oauth_access_token',
    userId: 'user-1',
    clientId: 'client-1',
    tokenId: 'token-1',
    scopes: ['api:read', 'api:write'],
    expiresAt: TEST_PRINCIPAL_EXPIRES_AT,
    ...overrides,
  }
}

/**
 * A personal-API-key principal. Defaults: `user-1` / `key-1`, write access, and every scope its access
 * allows, as a key from before scopes holds.
 */
export function createPersonalApiKeyPrincipal(
  overrides: Partial<PersonalApiKeyPrincipal> = {}
): PersonalApiKeyPrincipal {
  return {
    kind: 'personal_api_key',
    userId: 'user-1',
    keyId: 'key-1',
    access: 'write',
    scopes:
      overrides.access === 'read'
        ? ['api:read', 'search:read', 'assistant:use']
        : ['api:read', 'api:write', 'search:read', 'assistant:use'],
    ...overrides,
  }
}

/** A workspace-API-key principal. Defaults: `workspace-1` / `key-1`, write access. */
export function createWorkspaceApiKeyPrincipal(
  overrides: Partial<WorkspaceApiKeyPrincipal> = {}
): WorkspaceApiKeyPrincipal {
  return {
    kind: 'workspace_api_key',
    workspaceId: 'workspace-1',
    keyId: 'key-1',
    access: 'write',
    ...overrides,
  }
}

/**
 * A subject-delegated principal (Sim's Chat agent, or realtime) acting for a
 * user. Defaults: `copilot` for `user-1` in `workspace-1`, delegation
 * `delegation-1`, audience `sim:test`, issued {@link TEST_PRINCIPAL_ISSUED_AT},
 * expiring {@link TEST_PRINCIPAL_EXPIRES_AT}, minted for its subject's own turn (each fixture gets
 * its own `Date` copies, so mutating one cannot leak into another). Pass `audience` whenever the
 * code under test checks it.
 *
 * @example
 * ```ts
 * const principal = createDelegatedPrincipal({ audience: 'sim:tables' })
 * ```
 */
export function createDelegatedPrincipal(
  overrides: Partial<CopilotDelegatedPrincipal> = {}
): CopilotDelegatedPrincipal {
  return {
    kind: 'delegated',
    serviceId: 'copilot',
    subjectUserId: 'user-1',
    userIsActing: true,
    workspaceId: 'workspace-1',
    delegationId: 'delegation-1',
    audience: 'sim:test',
    issuedAt: new Date(TEST_PRINCIPAL_ISSUED_AT),
    expiresAt: new Date(TEST_PRINCIPAL_EXPIRES_AT),
    ...overrides,
  }
}

/**
 * A workflow-executor delegated principal. Same defaults as
 * {@link createDelegatedPrincipal} with `serviceId: 'executor'`; no
 * `delegationContext` unless one is passed.
 *
 * @example
 * ```ts
 * const principal = createExecutorPrincipal({
 *   audience: 'sim:workflows',
 *   delegationContext: { kind: 'workflow_execution', workflowId: 'wf-1' },
 * })
 * ```
 */
export function createExecutorPrincipal(
  overrides: Partial<WorkflowExecutionDelegatedPrincipal> = {}
): WorkflowExecutionDelegatedPrincipal {
  return {
    kind: 'delegated',
    serviceId: 'executor',
    subjectUserId: 'user-1',
    workspaceId: 'workspace-1',
    delegationId: 'delegation-1',
    audience: 'sim:test',
    issuedAt: new Date(TEST_PRINCIPAL_ISSUED_AT),
    expiresAt: new Date(TEST_PRINCIPAL_EXPIRES_AT),
    ...overrides,
  }
}
