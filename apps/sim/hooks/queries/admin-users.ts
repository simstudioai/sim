import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isValidUuid } from '@sim/utils/id'
import {
  type InfiniteData,
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import { forgetPasswordContract } from '@/lib/api/contracts'
import { client } from '@/lib/auth/client'
import { getBaseUrl } from '@/lib/core/utils/urls'

const logger = createLogger('AdminUsersQuery')

const ADMIN_USER_LIST_STALE_TIME = 30 * 1000

const adminUserKeys = {
  all: ['adminUsers'] as const,
  lists: () => [...adminUserKeys.all, 'list'] as const,
  list: (limit: number, searchQuery: string) =>
    [...adminUserKeys.lists(), limit, searchQuery] as const,
  byEmails: (emails: string[]) => [...adminUserKeys.lists(), 'byEmails', emails] as const,
}

export interface AdminUser {
  id: string
  name: string
  email: string
  role: string
  banned: boolean
  banReason: string | null
}

interface AddUserInput {
  name: string
  email: string
  /**
   * Omitted when the account is provisioned via a reset email. Better Auth then
   * creates the user with no credential account; completing the emailed reset
   * creates one, so the operator never handles the new user's password.
   */
  password?: string
  emailVerified: boolean
}

interface AdminUserListData {
  users: AdminUser[]
  total: number
}

function mapUser(u: {
  id: string
  name: string
  email: string
  role?: string | null
  banned?: boolean | null
  banReason?: string | null
}): AdminUser {
  return {
    id: u.id,
    name: u.name || '',
    email: u.email,
    role: u.role ?? 'user',
    banned: u.banned ?? false,
    banReason: u.banReason ?? null,
  }
}

interface AddUserResult {
  user: AdminUser
  /**
   * Why the provisioning reset email could not be sent, when the account itself
   * was created. Deliberately not a thrown error: the account exists, so
   * re-submitting the form would only collide on the email. Callers finish the
   * create — surfacing the user so its row, and that row's "Reset password"
   * action, are reachable — and report this alongside.
   */
  resetEmailError?: string
}

async function addUser({
  name,
  email,
  password,
  emailVerified,
}: AddUserInput): Promise<AddUserResult> {
  const normalizedEmail = email.trim().toLowerCase()
  const { data, error } = await client.admin.createUser({
    name: name.trim(),
    email: normalizedEmail,
    role: 'user',
    data: { emailVerified },
    ...(password ? { password } : {}),
  })
  if (error) throw new Error(error.message ?? 'Failed to add user')
  if (!data?.user) throw new Error('Failed to add user')

  const user = mapUser(data.user)
  if (password) return { user }

  try {
    await sendPasswordResetEmail(normalizedEmail)
    return { user }
  } catch (resetError) {
    return { user, resetEmailError: getErrorMessage(resetError, 'unknown error') }
  }
}

/** Sends the standard password reset email, the same one the login page requests. */
async function sendPasswordResetEmail(email: string): Promise<void> {
  await requestJson(forgetPasswordContract, {
    body: { email, redirectTo: `${getBaseUrl()}/reset-password` },
  })
}

async function fetchAdminUsers(
  offset: number,
  limit: number,
  searchQuery: string,
  signal?: AbortSignal
): Promise<AdminUserListData> {
  if (isValidUuid(searchQuery.trim())) {
    const { data, error } = await client.admin.getUser(
      { query: { id: searchQuery.trim() } },
      { signal }
    )
    if (error) throw new Error(error.message ?? 'Failed to fetch user', { cause: error })
    if (!data) return { users: [], total: 0 }
    return { users: [mapUser(data)], total: 1 }
  }

  const { data, error } = await client.admin.listUsers(
    {
      query: {
        limit,
        offset,
        searchField: 'email',
        searchValue: searchQuery,
        searchOperator: 'contains',
      },
    },
    { signal }
  )
  if (error) throw new Error(error.message ?? 'Failed to fetch users', { cause: error })
  return {
    users: (data?.users ?? []).map(mapUser),
    total: data?.total ?? 0,
  }
}

async function fetchAdminUsersByEmails(
  emails: string[],
  signal?: AbortSignal
): Promise<AdminUser[]> {
  const results = await Promise.all(
    emails.map(async (email) => {
      const { data, error } = await client.admin.listUsers(
        {
          query: {
            limit: 1,
            filterField: 'email',
            filterValue: email,
            filterOperator: 'eq',
          },
        },
        { signal }
      )
      if (error) throw new Error(error.message ?? 'Failed to fetch user', { cause: error })
      const user = (data?.users ?? [])[0]
      return user ? mapUser(user) : null
    })
  )
  return results.filter((u): u is AdminUser => u !== null)
}

/** Resolves each email to its exact-match user; unmatched emails are dropped. */
export function useAdminUsersByEmails(emails: string[]) {
  return useQuery({
    queryKey: adminUserKeys.byEmails(emails),
    queryFn: ({ signal }) => fetchAdminUsersByEmails(emails, signal),
    enabled: emails.length > 0,
    staleTime: ADMIN_USER_LIST_STALE_TIME,
  })
}

/** Users matching a search, a page at a time: the next page starts after the rows already loaded. */
export function useAdminUsers(limit: number, searchQuery: string) {
  return useInfiniteQuery({
    queryKey: adminUserKeys.list(limit, searchQuery),
    queryFn: ({ pageParam, signal }) => fetchAdminUsers(pageParam, limit, searchQuery, signal),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((count, page) => count + page.users.length, 0)
      return lastPage.users.length > 0 && loaded < lastPage.total ? loaded : undefined
    },
    enabled: searchQuery.length > 0,
    staleTime: ADMIN_USER_LIST_STALE_TIME,
    placeholderData: keepPreviousData,
  })
}

type AdminUserListCache = InfiniteData<AdminUserListData, number> | AdminUser[]

/**
 * Writes one user's changed fields into every cached list. Invalidating instead would make each
 * infinite search list refetch every page it has loaded, one request per page, after every action.
 */
function patchCachedUser(queryClient: QueryClient, userId: string, patch: Partial<AdminUser>) {
  const patchUser = (user: AdminUser) => (user.id === userId ? { ...user, ...patch } : user)
  queryClient.setQueriesData<AdminUserListCache>({ queryKey: adminUserKeys.lists() }, (data) => {
    if (!data) return data
    if (Array.isArray(data)) return data.map(patchUser)
    return {
      ...data,
      pages: data.pages.map((page) => ({ ...page, users: page.users.map(patchUser) })),
    }
  })
}

/**
 * A new user can land on any page of a search, so each search list keeps only its first page
 * before the refetch: one request per list instead of one per loaded page.
 */
function refetchFirstPages(queryClient: QueryClient) {
  queryClient.setQueriesData<AdminUserListCache>({ queryKey: adminUserKeys.lists() }, (data) =>
    !data || Array.isArray(data)
      ? data
      : { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
  )
  return queryClient.invalidateQueries({ queryKey: adminUserKeys.lists() })
}

export function useAddUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: addUser,
    onSuccess: () => refetchFirstPages(queryClient),
    onError: (error) => {
      logger.error('Failed to add user', error)
    },
  })
}

/**
 * Emails a user a password reset link. Reads nothing back into the cache — the
 * user row is unchanged — so it deliberately skips invalidation.
 */
export function useSendPasswordReset() {
  return useMutation({
    mutationFn: ({ email }: { userId: string; email: string }) => sendPasswordResetEmail(email),
    onError: (err) => {
      logger.error('Failed to send password reset email', err)
    },
  })
}

/**
 * Removes a user's two-factor enrollment and signs them out, for someone who lost both their
 * authenticator and their backup codes. No listed field changes, so the cache is left alone.
 */
export function useResetUserTwoFactor() {
  return useMutation({
    mutationFn: async ({ userId }: { userId: string; email: string }) => {
      const result = await client.admin.resetTwoFactor({ userId })
      if (result.error) throw new Error(result.error.message ?? 'Failed to reset two-factor')
      return result.data
    },
    onError: (err) => {
      logger.error('Failed to reset two-factor authentication', err)
    },
  })
}

export function useSetUserRole() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: 'user' | 'admin' }) => {
      const result = await client.admin.setRole({ userId, role })
      if (result.error) throw new Error(result.error.message ?? 'Failed to change role')
      return result
    },
    onSuccess: (_result, { userId, role }) => patchCachedUser(queryClient, userId, { role }),
    onError: (err) => {
      logger.error('Failed to set user role', err)
    },
  })
}

export function useBanUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ userId, banReason }: { userId: string; banReason?: string }) => {
      const result = await client.admin.banUser({
        userId,
        ...(banReason ? { banReason } : {}),
      })
      if (result.error) throw new Error(result.error.message ?? 'Failed to ban user')
      return result
    },
    onSuccess: (_result, { userId, banReason }) =>
      patchCachedUser(queryClient, userId, { banned: true, banReason: banReason ?? null }),
    onError: (err) => {
      logger.error('Failed to ban user', err)
    },
  })
}

export function useUnbanUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ userId }: { userId: string }) => {
      const result = await client.admin.unbanUser({ userId })
      if (result.error) throw new Error(result.error.message ?? 'Failed to unban user')
      return result
    },
    onSuccess: (_result, { userId }) =>
      patchCachedUser(queryClient, userId, { banned: false, banReason: null }),
    onError: (err) => {
      logger.error('Failed to unban user', err)
    },
  })
}

export function useImpersonateUser() {
  return useMutation({
    mutationFn: async ({ userId }: { userId: string }) => {
      const result = await client.admin.impersonateUser({ userId })
      if (result.error) throw new Error(result.error.message ?? 'Failed to impersonate user')
      return result
    },
    onError: (err) => {
      logger.error('Failed to impersonate user', err)
    },
  })
}

export function useStopImpersonating() {
  return useMutation({
    mutationFn: async () => {
      const result = await client.admin.stopImpersonating()
      return result
    },
    onError: (err) => {
      logger.error('Failed to stop impersonating', err)
    },
  })
}
