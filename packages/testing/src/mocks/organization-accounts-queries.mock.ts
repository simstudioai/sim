import { vi } from 'vitest'
import { createMutationResultMock, createQueryResultMock } from './react-query.mock'

const queryHook = () => vi.fn((..._args: unknown[]): unknown => createQueryResultMock())
const mutationHook = () => vi.fn((..._args: unknown[]): unknown => createMutationResultMock())

/**
 * Controllable mock functions for `@/hooks/queries/organization-accounts`.
 *
 * Query hooks (`usePersonalOrganizationAccounts`, `useOrganizationAccounts`,
 * `useWorkspaceOrganizationAccounts`, `useOrganizationConnectionRequestPolicy`) return a fresh
 * {@link createQueryResultMock} (not-yet-fetched: `data: undefined`, `isPending: true`). Every
 * mutation hook returns a fresh {@link createMutationResultMock} (`idle`, no-op `mutate`/`reset`,
 * `mutateAsync` resolves `undefined`). Results are fresh per call, so to assert on `mutate` give the
 * hook a stable return:
 * `mockUseUpdateOrganizationAccounts.mockReturnValue({ mutate, isPending: false })`.
 * `organizationAccountsQueryOptions` returns the real detail key with a query function that resolves
 * `undefined`; `invalidateOrganizationAccounts` and `refreshConnectedAccounts` resolve.
 *
 * @example
 * ```ts
 * import { organizationAccountsQueriesMockFns } from '@sim/testing/mocks/organization-accounts-queries.mock'
 *
 * organizationAccountsQueriesMockFns.mockUseOrganizationAccounts.mockReturnValue({ data: inventory, isPending: false })
 * ```
 */
export const organizationAccountsQueriesMockFns = {
  mockUseReconnectPersonalOrganizationAccount: mutationHook(),
  mockUsePersonalOrganizationAccounts: queryHook(),
  mockUseDisconnectPersonalOrganizationAccount: mutationHook(),
  mockOrganizationAccountsQueryOptions: vi.fn((organizationId?: string) => ({
    queryKey: ['organization-accounts', 'detail', organizationId ?? ''],
    queryFn: async (): Promise<unknown> => undefined,
  })),
  mockUseOrganizationAccounts: queryHook(),
  mockUseEnsureOrganizationAccounts: mutationHook(),
  mockUseUpdateOrganizationAccounts: mutationHook(),
  mockInvalidateOrganizationAccounts: vi.fn(
    async (_queryClient: unknown, _organizationId: string): Promise<unknown> => undefined
  ),
  mockRefreshConnectedAccounts: vi.fn(async (_client: unknown): Promise<void> => undefined),
  mockUseConnectOrganizationAccount: mutationHook(),
  mockUseWorkspaceOrganizationAccounts: queryHook(),
  mockUseOrganizationConnectionRequestPolicy: queryHook(),
  mockUseUpdateOrganizationConnectionRequestPolicy: mutationHook(),
}

/**
 * Static mock module for `@/hooks/queries/organization-accounts`. Covers every runtime export; its
 * keys and stale time live in `@/hooks/queries/utils/organization-accounts-keys`, which stays real.
 * The management hooks (workspace access, people, MCP providers, Databricks setup) live in
 * `@/hooks/queries/organization-account-management`.
 *
 * @example
 * ```ts
 * vi.mock('@/hooks/queries/organization-accounts', () => organizationAccountsQueriesMock)
 * ```
 */
export const organizationAccountsQueriesMock = {
  useReconnectPersonalOrganizationAccount:
    organizationAccountsQueriesMockFns.mockUseReconnectPersonalOrganizationAccount,
  usePersonalOrganizationAccounts:
    organizationAccountsQueriesMockFns.mockUsePersonalOrganizationAccounts,
  useDisconnectPersonalOrganizationAccount:
    organizationAccountsQueriesMockFns.mockUseDisconnectPersonalOrganizationAccount,
  organizationAccountsQueryOptions:
    organizationAccountsQueriesMockFns.mockOrganizationAccountsQueryOptions,
  useOrganizationAccounts: organizationAccountsQueriesMockFns.mockUseOrganizationAccounts,
  useEnsureOrganizationAccounts:
    organizationAccountsQueriesMockFns.mockUseEnsureOrganizationAccounts,
  useUpdateOrganizationAccounts:
    organizationAccountsQueriesMockFns.mockUseUpdateOrganizationAccounts,
  invalidateOrganizationAccounts:
    organizationAccountsQueriesMockFns.mockInvalidateOrganizationAccounts,
  refreshConnectedAccounts: organizationAccountsQueriesMockFns.mockRefreshConnectedAccounts,
  useConnectOrganizationAccount:
    organizationAccountsQueriesMockFns.mockUseConnectOrganizationAccount,
  useWorkspaceOrganizationAccounts:
    organizationAccountsQueriesMockFns.mockUseWorkspaceOrganizationAccounts,
  useOrganizationConnectionRequestPolicy:
    organizationAccountsQueriesMockFns.mockUseOrganizationConnectionRequestPolicy,
  useUpdateOrganizationConnectionRequestPolicy:
    organizationAccountsQueriesMockFns.mockUseUpdateOrganizationConnectionRequestPolicy,
}
