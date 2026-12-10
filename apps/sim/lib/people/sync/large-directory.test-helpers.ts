import { db } from '@sim/db'
import { peopleDirectoryEntry as entry, member, organization, user } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { jsonResponse } from '@sim/testing/helpers/http'
import { inputValidationMockFns } from '@sim/testing/mocks/input-validation.mock'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, vi } from 'vitest'
import { configureDirectorySync, disconnectDirectorySync } from '@/lib/people/sync/service'

/** The mocked validated fetch every directory page request goes through; reset after each test. */
export const fetchPage = inputValidationMockFns.mockSecureFetchWithValidation
/** Organization every directory sync runs for. */
export const organizationId = generateId()
/** Owner of `organizationId`, who configures the sync. */
export const ownerId = generateId()
/** Session principal for the owner. */
export const principal = createSessionPrincipal({ userId: ownerId })
/** Okta sync configuration with a placeholder token. */
export const config = {
  source: 'okta',
  domain: 'resume.okta.com',
  token: 'test-token-original',
} as const

/** The organization and owner every directory sync runs for, reset after each test. */
export function registerDirectoryFixture() {
  beforeAll(async () => {
    await db.transaction(async (tx) => {
      await tx.insert(organization).values({
        id: organizationId,
        name: 'Resumable directory',
        slug: organizationId,
        createdAt: new Date(),
      })
      await tx.insert(user).values({
        id: ownerId,
        name: 'Owner',
        email: `${ownerId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      await tx
        .insert(member)
        .values({ id: generateId(), userId: ownerId, organizationId, role: 'owner' })
    })
  })
  afterEach(async () => {
    fetchPage.mockReset()
    await disconnectDirectorySync(organizationId)
    vi.restoreAllMocks()
  })
  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(eq(user.id, ownerId))
    vi.unstubAllEnvs()
  })
}

/**
 * An active Okta user with `id` as login, name, and email local part, optionally reporting to
 * `managerId`.
 */
export function person(id: string, title = 'Engineer', managerId?: string) {
  return {
    id,
    status: 'ACTIVE',
    profile: { email: `${id}@example.test`, firstName: id, title, managerId },
  }
}

/**
 * Configures the sync against a one-person directory and returns the published entry id of its
 * `director`.
 */
export async function publishBaseline() {
  fetchPage.mockResolvedValueOnce(jsonResponse([person('director', 'Founder')]))
  await configureDirectorySync(organizationId, config, ownerId)
  const [director] = await db
    .select({ id: entry.id })
    .from(entry)
    .where(and(eq(entry.organizationId, organizationId), eq(entry.externalId, 'director')))
  return director.id
}
