import { readFile } from 'node:fs/promises'
import type { AdminPrincipal } from '@sim/auth/principal'
import { resolvePrincipalAuditAttribution, resolvePrincipalSubject } from '@sim/auth/principal'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import { drizzle } from 'drizzle-orm/postgres-js'
import { NextRequest, NextResponse } from 'next/server'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { adminApiAuth } from '@/lib/api/server/admin'
import { requireAllowedWorkspacePrincipal } from '@/lib/core/application/workspace-authorization'
import { env } from '@/lib/core/config/env'
import { fileOperations } from '@/lib/workspace-files/application/operations'
import { authenticateAdminRequest } from '@/app/api/v1/admin/auth'
import { DELETE } from '@/app/api/v1/admin/dashboard/service-credentials/[credentialId]/route'
import { GET, POST } from '@/app/api/v1/admin/dashboard/service-credentials/route'
import { GET as READ_MOVE } from '@/app/api/v1/admin/dashboard/workspaces/[id]/move-operations/[operationId]/route'
import { GET as EXPORT_FOLDER } from '@/app/api/v1/admin/folders/[id]/export/route'
import { withAdminAuth, withAdminAuthParams } from '@/app/api/v1/admin/middleware'
import { GET as LIST_OUTBOX } from '@/app/api/v1/admin/outbox/route'
import { GET as LIST_CAMPAIGNS } from '@/app/api/v1/admin/referral-campaigns/route'
import { GET as CURRENT } from '@/app/api/v1/admin/service-credentials/current/route'
import { GET as EXPORT_WORKFLOW } from '@/app/api/v1/admin/workflows/[id]/export/route'
import { GET as EXPORT_WORKSPACE } from '@/app/api/v1/admin/workspaces/[id]/export/route'

const databaseUrl = readTestDatabaseUrl()
const schemaName = `admin_credentials_${generateId().replaceAll('-', '')}`
const connection = postgres(databaseUrl, {
  max: 2,
  prepare: false,
  connection: { search_path: schemaName },
  onnotice: () => undefined,
})
const testDb = drizzle(connection)
vi.mock('@sim/db', async () => ({
  ...(await import('@sim/db/schema')),
  dbFor: () => new Proxy({}, { get: (_, key) => Reflect.get(testDb, key) }),
  db: new Proxy({}, { get: (_, key) => Reflect.get(testDb, key) }),
}))
vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  return {
    ...actual,
    env: {
      ...actual.env,
      NEXT_PUBLIC_APP_URL: 'https://credentials-test.sim.invalid',
      ADMIN_API_KEY: 'local-integration-root-key-not-a-real-secret',
    },
    getEnv: (name: string) =>
      name === 'NEXT_PUBLIC_APP_URL' ? 'https://credentials-test.sim.invalid' : actual.getEnv(name),
  }
})

import {
  issueAdminCredential,
  listAdminCredentials,
  revokeAdminCredential,
} from '@/lib/admin/credentials/application'
import { authenticateAdminCredential } from '@/lib/admin/credentials/authentication'

/** Requests one Admin identity may make per minute across the Admin API. */
const ADMIN_REQUESTS_PER_MINUTE = 120

const root: AdminPrincipal = {
  kind: 'admin',
  credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
  access: 'write',
}
const issue = () =>
  issueAdminCredential.execute({
    principal: root,
    input: { name: 'Integration agent', access: 'read', expiresInDays: 1 },
  })

beforeAll(async () => {
  await connection.unsafe(`CREATE SCHEMA "${schemaName}"`)
  const migration = await readFile(
    new URL(
      '../../../../../packages/db/migrations/0491_admin_service_credentials.sql',
      import.meta.url
    ),
    'utf8'
  )
  await connection.unsafe(`CREATE TABLE audit_log (
    id text PRIMARY KEY, workspace_id text, actor_id text, action text NOT NULL,
    resource_type text NOT NULL, resource_id text, actor_name text, actor_email text,
    resource_name text, description text, metadata jsonb DEFAULT '{}',
    ip_address text, user_agent text, surface text, created_at timestamp DEFAULT now()
  )`)
  await connection.unsafe(
    migration.replaceAll('--> statement-breakpoint', '').replaceAll('"public".', `"${schemaName}".`)
  )
})
afterAll(async () => {
  await connection.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
  await connection.end()
})

describe('Admin service credential security boundary', () => {
  it('exposes access-controlled management through the real route pipeline and redacts list responses', async () => {
    const url = 'https://credentials-test.sim.invalid/api/v1/admin/dashboard/service-credentials'
    const response = await POST(
      new NextRequest(url, {
        method: 'POST',
        headers: {
          'x-admin-key': 'local-integration-root-key-not-a-real-secret',
          'x-admin-email': 'operator@sim.test',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'HTTP agent', access: 'read', expiresInDays: 1 }),
      })
    )
    expect(response.status).toBe(201)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const issued = await response.json()
    const bearer = { authorization: `Bearer ${issued.secret}` }
    const denied = await GET(new NextRequest(url, { headers: bearer }))
    expect(denied.status).toBe(403)
    const current = await CURRENT(new NextRequest(`${url}/current`, { headers: bearer }))
    expect(current.status).toBe(200)
    // RFC 7235: the scheme is case-insensitive and may be followed by more than one space.
    const looseScheme = await CURRENT(
      new NextRequest(`${url}/current`, { headers: { authorization: `bearer  ${issued.secret}` } })
    )
    expect(looseScheme.status).toBe(200)
    const listed = await GET(
      new NextRequest(url, {
        headers: {
          'x-admin-key': 'local-integration-root-key-not-a-real-secret',
          'x-admin-email': 'operator@sim.test',
        },
      })
    )
    expect(listed.status).toBe(200)
    const body = await listed.text()
    expect(body).toContain(issued.credential.id)
    expect(body).not.toContain(issued.secret)
    expect(body).not.toContain('tokenHash')
    const principal = await authenticateAdminCredential(issued.secret)
    expect(() => requireAllowedWorkspacePrincipal(principal, fileOperations.list)).toThrow()
  })

  it('shares service authentication with existing Admin routes', async () => {
    const issued = await issue()
    const request = new NextRequest(
      'https://credentials-test.sim.invalid/api/v1/admin/service-credentials/current',
      { headers: { authorization: `Bearer ${issued.secret}` } }
    )
    const principal = await adminApiAuth.authenticate(request)
    expect(principal.credential).toEqual({ kind: 'service', credentialId: issued.credential.id })
    expect((await authenticateAdminRequest(request)).authenticated).toBe(true)
    const asLegacy = new NextRequest(request.url, { headers: { 'x-admin-key': issued.secret } })
    expect((await authenticateAdminRequest(asLegacy)).authenticated).toBe(false)
    const root = new NextRequest(request.url, {
      headers: { 'x-admin-key': 'local-integration-root-key-not-a-real-secret' },
    })
    expect((await authenticateAdminRequest(root)).authenticated).toBe(true)
    expect((await adminApiAuth.authenticate(root)).credential).toEqual({ kind: 'environment' })
    const rejectedHeaders: HeadersInit[] = [
      { 'x-admin-key': 'wrong-key', authorization: `Bearer ${issued.secret}` },
      { 'x-api-key': issued.secret },
      { authorization: 'Bearer sim_personal_key' },
    ]
    for (const headers of rejectedHeaders) {
      await expect(
        adminApiAuth.authenticate(new NextRequest(request.url, { headers }))
      ).rejects.toThrow()
    }
  })

  it('keeps accepting the deployment key beside a proxy Authorization header', async () => {
    const request = new NextRequest('https://credentials-test.sim.invalid/api/v1/admin/users', {
      headers: {
        'x-admin-key': 'local-integration-root-key-not-a-real-secret',
        authorization: 'Basic fixture',
      },
    })
    expect((await authenticateAdminRequest(request)).authenticated).toBe(true)
  })

  it('refuses a service credential past its budget on every Admin route, without running the handler', async () => {
    const issued = await issue()
    const bearer = { authorization: `Bearer ${issued.secret}` }
    let handled = 0
    const route = withAdminAuth(async () => {
      handled++
      return NextResponse.json({ data: null })
    })
    const request = () =>
      new NextRequest('https://credentials-test.sim.invalid/api/v1/admin/users', {
        headers: bearer,
      })
    for (let sent = 0; sent < ADMIN_REQUESTS_PER_MINUTE; sent++) {
      expect((await route(request())).status).toBe(200)
    }

    const refused = await route(request())

    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await refused.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })
    expect(handled).toBe(ADMIN_REQUESTS_PER_MINUTE)
    const current = await CURRENT(
      new NextRequest(
        'https://credentials-test.sim.invalid/api/v1/admin/service-credentials/current',
        { headers: bearer }
      )
    )
    expect(current.status).toBe(429)
  })

  it('gives each dashboard admin on the deployment key a budget of their own', async () => {
    const route = withAdminAuth(async () => NextResponse.json({ data: null }))
    const asAdmin = (email?: string) =>
      route(
        new NextRequest('https://credentials-test.sim.invalid/api/v1/admin/users', {
          headers: {
            'x-admin-key': 'local-integration-root-key-not-a-real-secret',
            ...(email ? { 'x-admin-email': email } : {}),
          },
        })
      )
    for (let sent = 0; sent < ADMIN_REQUESTS_PER_MINUTE; sent++) {
      expect((await asAdmin('busy-admin@sim.test')).status).toBe(200)
    }

    expect((await asAdmin('busy-admin@sim.test')).status).toBe(429)
    expect((await asAdmin('BUSY-ADMIN@sim.test')).status).toBe(429)
    expect((await asAdmin('other-admin@sim.test')).status).toBe(200)
    expect((await asAdmin()).status).toBe(200)
  })

  it('refuses issued credentials once the deployment key is unset', async () => {
    const issued = await issue()
    const headers = { authorization: `Bearer ${issued.secret}` }
    const url = 'https://credentials-test.sim.invalid/api/v1/admin/service-credentials/current'
    const rootKey = env.ADMIN_API_KEY
    Object.assign(env, { ADMIN_API_KEY: undefined })
    try {
      expect(await authenticateAdminRequest(new NextRequest(url, { headers }))).toMatchObject({
        authenticated: false,
        notConfigured: true,
      })
      expect((await CURRENT(new NextRequest(url, { headers }))).status).toBe(401)
    } finally {
      Object.assign(env, { ADMIN_API_KEY: rootKey })
    }
  })

  it('refuses a read-only credential on GETs that return secrets or write', async () => {
    const { secret } = await issue()
    const read = (path: string) =>
      new NextRequest(`https://credentials-test.sim.invalid/api/v1/admin/${path}`, {
        headers: { authorization: `Bearer ${secret}` },
      })
    const context = { params: Promise.resolve({ id: generateId(), operationId: generateId() }) }
    const responses = await Promise.all([
      LIST_OUTBOX(read('outbox'), context),
      EXPORT_WORKFLOW(read('workflows/id/export'), context),
      EXPORT_FOLDER(read('folders/id/export'), context),
      EXPORT_WORKSPACE(read('workspaces/id/export'), context),
      LIST_CAMPAIGNS(read('referral-campaigns'), context),
      READ_MOVE(read('dashboard/workspaces/id/move-operations/id'), context),
    ])
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403, 403])
  })

  it('issues a digest-only, actorless credential limited to its granted access', async () => {
    const issued = await issue()
    const principal = await authenticateAdminCredential(issued.secret)
    expect(principal.credential).toEqual({ kind: 'service', credentialId: issued.credential.id })
    expect(resolvePrincipalSubject(principal)).toBeNull()
    expect(resolvePrincipalAuditAttribution(principal).actorId).toBeNull()
    expect(principal.access).toBe('read')
    const [stored] =
      await connection`SELECT token_hash FROM admin_service_credential WHERE id = ${issued.credential.id}`
    expect(stored.token_hash).toMatch(/^[a-f0-9]{64}$/)
    expect(stored.token_hash).not.toEqual(issued.secret)
  })

  it('revokes once under concurrent requests and refuses subsequent authentication', async () => {
    const issued = await issue()
    await expect(authenticateAdminCredential(issued.secret)).resolves.toBeDefined()
    await Promise.all(
      [1, 2].map(() =>
        revokeAdminCredential.execute({
          principal: root,
          input: { credentialId: issued.credential.id },
        })
      )
    )
    await expect(authenticateAdminCredential(issued.secret)).rejects.toThrow(
      'Invalid Admin credential'
    )
    const [audit] =
      await connection`SELECT count(*)::int AS count FROM audit_log WHERE resource_id = ${issued.credential.id} AND action = 'api_key.revoked'`
    expect(audit.count).toBe(1)
  })

  it('refuses expired, wrong audience, malformed and altered secrets', async () => {
    const issued = await issue()
    const altered = `${issued.secret.slice(0, -1)}${issued.secret.endsWith('A') ? 'B' : 'A'}`
    await expect(authenticateAdminCredential(altered)).rejects.toThrow('Invalid Admin credential')
    await expect(authenticateAdminCredential('sim_workspace_key')).rejects.toThrow(
      'Invalid Admin credential'
    )
    await connection`UPDATE admin_service_credential SET audience = 'https://other.sim.invalid' WHERE id = ${issued.credential.id}`
    await expect(authenticateAdminCredential(issued.secret)).rejects.toThrow(
      'Invalid Admin credential'
    )
    await connection`UPDATE admin_service_credential SET audience = 'https://credentials-test.sim.invalid', expires_at = now() - interval '1 second', created_at = now() - interval '2 days' WHERE id = ${issued.credential.id}`
    await expect(authenticateAdminCredential(issued.secret)).rejects.toThrow(
      'Invalid Admin credential'
    )
  })

  it('refuses full-access key management while preserving operational access', async () => {
    const full = await issueAdminCredential.execute({
      principal: root,
      input: { name: 'Full agent', access: 'write', expiresInDays: 1 },
    })
    const child = await issueAdminCredential.execute({
      principal: root,
      input: { name: 'Child', access: 'read', expiresInDays: 1 },
    })
    const handler = vi.fn(async () => NextResponse.json({ ok: true }))
    const plain = withAdminAuth(handler)
    const params = withAdminAuthParams(handler)
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      for (const [secret, expected] of [
        [full.secret, 200],
        [child.secret, method === 'GET' ? 200 : 403],
      ] as const) {
        const request = new NextRequest('https://credentials-test.sim.invalid/api/v1/admin/users', {
          method,
          headers: { authorization: `Bearer ${secret}` },
        })
        expect((await plain(request)).status).toBe(expected)
        expect((await params(request, { params: Promise.resolve({}) })).status).toBe(expected)
      }
    }
    const denied = await POST(
      new NextRequest(
        'https://credentials-test.sim.invalid/api/v1/admin/dashboard/service-credentials',
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${full.secret}`,
            'x-admin-email': 'spoofed@sim.test',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ name: 'Denied', access: 'write', expiresInDays: 1 }),
        }
      )
    )
    expect(denied.status).toBe(403)
    const deniedRevoke = await DELETE(
      new NextRequest(
        `https://credentials-test.sim.invalid/api/v1/admin/dashboard/service-credentials/${child.credential.id}`,
        {
          method: 'DELETE',
          headers: { authorization: `Bearer ${full.secret}`, 'x-admin-email': 'spoofed@sim.test' },
        }
      ),
      { params: Promise.resolve({ credentialId: child.credential.id }) }
    )
    expect(deniedRevoke.status).toBe(403)
    await expect(authenticateAdminCredential(child.secret)).resolves.toBeDefined()

    await expect(
      issueAdminCredential.execute({
        principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
        input: { name: 'Bare key', access: 'write', expiresInDays: 1 },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    await revokeAdminCredential.execute({
      principal: root,
      input: { credentialId: child.credential.id },
    })
    const [audit] =
      await connection`SELECT actor_email FROM audit_log WHERE resource_id = ${child.credential.id} AND action = 'api_key.revoked'`
    expect(audit.actor_email).toBe('operator@sim.test')
  })

  it('rolls credential issuance back when the shared audit insert fails', async () => {
    await connection`ALTER TABLE audit_log ADD CONSTRAINT reject_fixture CHECK (resource_name IS DISTINCT FROM 'Audit failure')`
    try {
      await expect(
        issueAdminCredential.execute({
          principal: root,
          input: { name: 'Audit failure', access: 'read', expiresInDays: 1 },
        })
      ).rejects.toThrow()
      const rows =
        await connection`SELECT id FROM admin_service_credential WHERE name = 'Audit failure'`
      expect(rows).toHaveLength(0)
    } finally {
      await connection`ALTER TABLE audit_log DROP CONSTRAINT reject_fixture`
    }
  })

  it('rejects ordinary user and workspace keys before protected management reads', async () => {
    for (const principal of [
      { kind: 'session', userId: 'user', sessionId: 'session' } as const,
      {
        kind: 'workspace_api_key',
        workspaceId: 'workspace',
        keyId: 'key',
        access: 'write',
      } as const,
    ]) {
      await expect(
        listAdminCredentials.execute({ principal, input: { limit: 10 } })
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
  })
})
