import { db } from '@sim/db'
import { organization, user } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import type { SelectedFields } from 'drizzle-orm/pg-core'
import type { SelectResultFields } from 'drizzle-orm/query-builders/select.types'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/** The organization's `columns` (its `id` by default), or a 404. */
export async function requireAdminOrganization(organizationId: string): Promise<{ id: string }>
export async function requireAdminOrganization<C extends SelectedFields>(
  organizationId: string,
  columns: C
): Promise<SelectResultFields<C>>
export async function requireAdminOrganization(
  organizationId: string,
  columns: SelectedFields = { id: organization.id }
): Promise<unknown> {
  const [found] = await db
    .select(columns)
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1)
  if (!found) throw new OrchestrationError('not_found', 'Organization not found')
  return found
}

/** The user's `columns` (their `id` by default), or a 404. */
export async function requireAdminUser(userId: string): Promise<{ id: string }>
export async function requireAdminUser<C extends SelectedFields>(
  userId: string,
  columns: C
): Promise<SelectResultFields<C>>
export async function requireAdminUser(
  userId: string,
  columns: SelectedFields = { id: user.id }
): Promise<unknown> {
  const [found] = await db.select(columns).from(user).where(eq(user.id, userId)).limit(1)
  if (!found) throw new OrchestrationError('not_found', 'User not found')
  return found
}
