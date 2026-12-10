/** Real PostgreSQL, document storage, parsing, embedding persistence, leases, and ACL observations; only provider APIs are fixtures. */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import { organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, vi } from 'vitest'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import {
  type createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'
import * as memberAccess from '@/lib/knowledge/connectors/member-access'
import type { ExternalDocument, SyncResult } from '@/connectors/types'

interface ListingFixture {
  storageRoot: string
  list: ReturnType<typeof vi.fn>
}

let source: ListingFixture

/** Content every fixture source document carries. */
export const body =
  'Durable source pagination preserves the checkpoint, indexes each document once, and applies access revocation only after an authoritative complete listing.'
/** A plain-text source document with `body` as content and a hash derived from `externalId`. */
export function sourceDoc(externalId: string): ExternalDocument {
  return {
    externalId,
    title: externalId,
    content: body,
    mimeType: 'text/plain',
    contentHash: `hash-${externalId}`,
  }
}
/** A sync result with every counter at zero. */
export function result(): SyncResult {
  return {
    docsAdded: 0,
    docsUpdated: 0,
    docsDeleted: 0,
    docsUnchanged: 0,
    docsSkipped: 0,
    docsFailed: 0,
    processingDispatch: { requested: 0, accepted: 0, failed: 0 },
  }
}

/**
 * Seeds the shared workspace fixture and billing attribution for the suite, stubs outbound fetch
 * and member token minting, and tears it all down afterwards. `fixture` is the `vi.hoisted`
 * object the suite's mocks read.
 */
export function useListingContinuationFixture(
  fixture: ListingFixture,
  ids: ReturnType<typeof createKnowledgeAclFixtureIds>,
  onBilling: (billing: Awaited<ReturnType<typeof resolveBillingAttribution>>) => void
) {
  source = fixture
  beforeAll(async () => {
    fixture.storageRoot = mkdtempSync(path.join(tmpdir(), 'sim-listing-continuation-'))
    vi.stubGlobal('fetch', async () => {
      throw new Error('Unexpected outbound provider request')
    })
    await seedKnowledgeAclFixture(ids)
    onBilling(
      await resolveBillingAttribution({
        actorUserId: ids.aliceId,
        workspaceId: ids.workspaceId,
      })
    )
    vi.spyOn(memberAccess, 'mintKnowledgeConnectorMemberToken').mockImplementation(async () => ({
      accessToken: 'fixture-token',
      refreshed: false,
    }))
  })
  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
    await db.delete(user).where(eq(user.id, ids.aliceId))
    await db.delete(user).where(eq(user.id, ids.bobId))
    await db.delete(organization).where(eq(organization.id, ids.organizationId))
    await rm(fixture.storageRoot, { recursive: true, force: true })
    await db.$client.end()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
}

/**
 * Makes the suite's `list` mock serve 26 pages: `first` on page 0, `last` on page 25, empty pages
 * between.
 */
export function pagedSource() {
  source.list.mockImplementation(async (_token, _source, cursor) => {
    const page = Number(cursor ?? 0)
    return {
      documents: page === 0 ? [sourceDoc('first')] : page === 25 ? [sourceDoc('last')] : [],
      hasMore: page < 25,
      nextCursor: page < 25 ? String(page + 1) : undefined,
    }
  })
}
