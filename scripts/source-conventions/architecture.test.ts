import { describe, expect, it } from 'vitest'
import { hits, lines } from './testing'

describe('relative-import', () => {
  const MODULE = 'apps/sim/lib/feature/service.ts'
  const BARREL = 'apps/sim/lib/feature/index.ts'

  it('flags every import form that names a relative path', () => {
    const source = [
      "import { a } from './a'",
      "import type { B } from '../b'",
      "import './side-effect'",
      "export { c } from './c'",
      "export * from '../d'",
      "const e = await import('./e')",
      "const f = require('../f')",
      "import g = require('./g')",
      "const h = await import(/* webpackChunkName: 'h' */ './h')",
      "type I = import('./i').I",
    ].join('\n')
    expect(hits(MODULE, source, 'relative-import')).toEqual([
      './a',
      '../b',
      './side-effect',
      './c',
      '../d',
      './e',
      '../f',
      './g',
      './h',
      './i',
    ])
  })

  it('lets a barrel pass its own folder through, by either spelling', () => {
    const source = [
      "export { a } from './a'",
      "export * from './nested/b'",
      "import { c } from './c'",
      "import d from './d'",
      "import { e } from './e'",
      'export { c, d as default }',
      'export const renamedE = e',
    ].join('\n')
    expect(hits(BARREL, source, 'relative-import')).toEqual([])
  })

  it('flags a barrel line that leaves the folder or is not a pass-through', () => {
    const source = [
      "export { a } from '../a'",
      "export { b } from './../b'",
      "import './side-effect'",
      "import { kept } from './kept'",
      "import { half, other } from './half'",
      'export const registry = { kept }',
      'export { half }',
      "const lazy = await import('./lazy')",
    ].join('\n')
    expect(hits(BARREL, source, 'relative-import')).toEqual([
      '../a',
      './../b',
      './side-effect',
      './kept',
      './half',
      './lazy',
    ])
  })

  it('ignores a relative path that is only text', () => {
    const source = "const snippet = \"import { a } from './a'\"\nconst code = `from '../b'`"
    expect(hits(MODULE, source, 'relative-import')).toEqual([])
  })

  it('applies to tests too, and nowhere outside apps/sim', () => {
    expect(
      hits('apps/sim/lib/feature/service.test.ts', "import { a } from './a'", 'relative-import')
    ).toHaveLength(1)
    expect(
      hits('packages/utils/src/object.ts', "import { a } from './a'", 'relative-import')
    ).toEqual([])
  })

  it('exempts a Mothership contract copy only where contracts:sync writes it', () => {
    const copy = [
      '// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/src/sim-transport.ts',
      "import { MemoryNotesAccessInput } from './memory-notes-access'",
    ].join('\n')
    expect(
      hits('apps/sim/lib/mothership/generated/sim-transport.ts', copy, 'relative-import')
    ).toEqual([])
    expect(hits('apps/sim/lib/feature/service.ts', copy, 'relative-import')).toEqual([
      './memory-notes-access',
    ])
    expect(
      hits(
        'apps/sim/lib/mothership/generated/handwritten.ts',
        "import { a } from './a'",
        'relative-import'
      )
    ).toEqual(['./a'])
  })
})

describe('api-db-import', () => {
  const ROUTE = 'apps/sim/app/api/things/route.ts'

  it('flags value imports, re-exports and dynamic imports of @sim/db and its subpaths', () => {
    const source = [
      "import { db } from '@sim/db'",
      "import { thing, type Thing } from '@sim/db/schema'",
      "export { db } from '@sim/db'",
      "const mod = await import('@sim/db/schema')",
    ].join('\n')
    expect(hits(ROUTE, source, 'api-db-import')).toEqual([
      '@sim/db',
      '@sim/db/schema',
      '@sim/db',
      '@sim/db/schema',
    ])
  })

  it('allows type-only imports', () => {
    const source = [
      "import type { Thing } from '@sim/db/schema'",
      "import { type Other } from '@sim/db/schema'",
      "export type { Thing } from '@sim/db/schema'",
      "export { type Other } from '@sim/db/schema'",
    ].join('\n')
    expect(hits(ROUTE, source, 'api-db-import')).toEqual([])
  })

  it('covers helpers beside a route, but not tests or code outside app/api', () => {
    const source = "import { db } from '@sim/db'"
    expect(hits('apps/sim/app/api/things/utils.ts', source, 'api-db-import')).toHaveLength(1)
    expect(hits('apps/sim/app/api/things/route.test.ts', source, 'api-db-import')).toEqual([])
    expect(hits('apps/sim/app/api/things/route.integration.ts', source, 'api-db-import')).toEqual(
      []
    )
    expect(hits('apps/sim/lib/things/service.ts', source, 'api-db-import')).toEqual([])
  })
})

describe('bare-route-handler', () => {
  const ROUTE = 'apps/sim/app/api/things/route.ts'

  it('flags a verb exported as a handler body written in the route', () => {
    const source = [
      'export async function GET() { return new Response() }',
      'export function HEAD() { return new Response() }',
      'export const POST = async (request) => handle(request)',
      'export const PUT = (request) => { return handle(request) }',
      'export const PATCH = function (request) { return handle(request) }',
      'export const DELETE = () => new Response()',
      'export const OPTIONS = (request) => respond(request)',
    ].join('\n')
    expect(hits(ROUTE, source, 'bare-route-handler')).toEqual([
      'GET',
      'HEAD',
      'POST',
      'PUT',
      'PATCH',
      'DELETE',
      'OPTIONS',
    ])
  })

  it('follows local aliases and renamed exports to the function behind them', () => {
    const source = [
      'async function handler() { return new Response() }',
      'const alias = handler',
      'const loop = () => other()',
      'const other = () => loop()',
      'const wrapped = withRouteHandler(handler)',
      'const routes = { PATCH: async () => new Response(), HEAD() { return new Response() } }',
      'export const GET = alias',
      'export const PUT = loop',
      'export const PATCH = routes.PATCH',
      'export const HEAD = routes.HEAD',
      'export { handler as POST, wrapped as DELETE }',
    ].join('\n')
    expect(hits(ROUTE, source, 'bare-route-handler')).toEqual([
      'GET',
      'PUT',
      'PATCH',
      'HEAD',
      'POST',
    ])
  })

  it('reads a local object member as the entry that wins at runtime', () => {
    const source = [
      'const handler = defineInternalJsonRoute({ useCase })',
      'const spread = { GET: handler, ...overrides }',
      'const computed = { POST: handler, [verb]: async () => new Response() }',
      'const repeated = { PUT: handler, PUT: async () => new Response() }',
      'const restored = { ...overrides, DELETE: handler }',
      'export const GET = spread.GET',
      'export const POST = computed.POST',
      'export const PUT = repeated.PUT',
      'export const DELETE = restored.DELETE',
    ].join('\n')
    expect(hits(ROUTE, source, 'bare-route-handler')).toEqual(['GET', 'POST', 'PUT'])
  })

  it('allows wrapped results, their aliases and members, imports, and delegates to them', () => {
    const source = [
      "import { sharedHandler } from '@/lib/things/route'",
      'const handler = defineInternalJsonRoute({ useCase })',
      'const handlers = createMcpHandlers()',
      'export const GET = withRouteHandler(async () => new Response())',
      'export const POST = handler',
      'export const PUT = handlers.PUT',
      'export const PATCH = sharedHandler',
      'export const DELETE = (request, context) => withSpan(request, () => handler(request, context))',
      'export const HEAD = (request) => (offHost(request) ? notFound() : handler(request))',
      'export const OPTIONS = flag ? handler : handlers.OPTIONS',
      'export const dynamic = "force-dynamic"',
    ].join('\n')
    const objectMembers = [
      'const handler = defineInternalJsonRoute({ useCase })',
      'const routes = { GET: withRouteHandler(async () => new Response()), PUT: handler }',
      'export const GET = routes.GET',
      'export const PUT = routes.PUT',
    ].join('\n')
    expect(hits(ROUTE, source, 'bare-route-handler')).toEqual([])
    expect(hits(ROUTE, objectMembers, 'bare-route-handler')).toEqual([])
  })

  it('only checks route files', () => {
    expect(
      hits(
        'apps/sim/app/api/things/utils.ts',
        'export async function GET() {}',
        'bare-route-handler'
      )
    ).toEqual([])
  })
})

describe('v2-raw-response', () => {
  const ROUTE = 'apps/sim/app/api/v2/things/route.ts'

  it('flags every hand-built JSON or empty response under app/api/v2', () => {
    const source = [
      'return NextResponse.json({ data })',
      'return Response.json({ error })',
      'return new NextResponse(null, { status: 204 })',
      'return new Response(JSON.stringify({ data }), { status: 200 })',
      "return new Response('gone', { status: 410 })",
      'return new Response(null, { status: 204 })',
    ].join('\n')
    expect(hits(ROUTE, source, 'v2-raw-response')).toEqual([
      'NextResponse.json',
      'Response.json',
      'new NextResponse',
      'new Response',
      'new Response',
      'new Response',
    ])
    expect(hits('apps/sim/app/api/v2/things/helpers.ts', source, 'v2-raw-response')).toHaveLength(6)
  })

  it('exempts the v2 response helpers, streams, tests, and routes outside v2', () => {
    const raw = 'return NextResponse.json({ data })'
    expect(hits('apps/sim/app/api/v2/lib/response.ts', raw, 'v2-raw-response')).toEqual([])
    expect(hits('apps/sim/app/api/v2/things/route.test.ts', raw, 'v2-raw-response')).toEqual([])
    expect(hits('apps/sim/app/api/things/route.ts', raw, 'v2-raw-response')).toEqual([])
    const stream = 'return new Response(stream, { headers })\nreturn v2Data(row)'
    expect(hits(ROUTE, stream, 'v2-raw-response')).toEqual([])
  })
})

describe('non-barrel-reexport', () => {
  const MODULE = 'apps/sim/lib/feature/service.ts'

  it('flags every re-export form in a module that is not a barrel', () => {
    const source = [
      "export { a } from '@/lib/other/a'",
      "export type { B } from '@/lib/other/b'",
      "export * from '@/lib/other/c'",
      "export * as d from '@/lib/other/d'",
    ].join('\n')
    expect(hits(MODULE, source, 'non-barrel-reexport')).toEqual([
      '@/lib/other/a',
      '@/lib/other/b',
      '@/lib/other/c',
      '@/lib/other/d',
    ])
  })

  it('allows barrels, local exports, tests, and code outside apps/sim', () => {
    const reExport = "export { a } from '@/lib/other/a'"
    expect(hits('apps/sim/lib/feature/index.ts', reExport, 'non-barrel-reexport')).toEqual([])
    expect(hits('apps/sim/lib/feature/index.tsx', reExport, 'non-barrel-reexport')).toEqual([])
    expect(hits('apps/sim/lib/feature/service.test.ts', reExport, 'non-barrel-reexport')).toEqual(
      []
    )
    expect(hits('packages/feature/src/service.ts', reExport, 'non-barrel-reexport')).toEqual([])
    const local = "import { a } from '@/lib/other/a'\nexport const b = a + 1\nexport { b as c }"
    expect(hits(MODULE, local, 'non-barrel-reexport')).toEqual([])
  })
})

describe('route-audit', () => {
  const ROUTE = 'apps/sim/app/api/things/route.ts'

  it('flags recordAudit in a route or a helper beside it, bare or through a namespace', () => {
    const source = ['recordAudit({ action })', 'await audit.recordAudit({ action })'].join('\n')
    expect(lines(ROUTE, source, 'route-audit')).toEqual([1, 2])
    expect(lines('apps/sim/app/api/things/utils.ts', source, 'route-audit')).toEqual([1, 2])
  })

  it('leaves application use cases and tests alone', () => {
    const source = 'recordAudit({ action })'
    expect(hits('apps/sim/lib/things/application/create.ts', source, 'route-audit')).toEqual([])
    expect(hits('apps/sim/app/api/things/route.test.ts', source, 'route-audit')).toEqual([])
  })
})

describe('eager-mothership-chat', () => {
  const VIEW = '@/app/workspace/[workspaceId]/home/components/mothership-chat/mothership-chat'
  const FOLDER = 'apps/sim/app/workspace/[workspaceId]/home/components/mothership-chat'
  const LANDING = 'apps/sim/app/o/[organizationId]/components/organization-conversation.tsx'

  it('flags a static value import or re-export of the chat view', () => {
    const source = [
      `import { MothershipChat } from '${VIEW}'`,
      `export { MothershipChat } from '${VIEW}'`,
    ].join('\n')
    expect(lines(LANDING, source, 'eager-mothership-chat')).toEqual([1, 2])
    expect(
      lines(
        `${FOLDER}/index.ts`,
        "export { MothershipChat } from './mothership-chat'",
        'eager-mothership-chat'
      )
    ).toEqual([1])
  })

  it('allows the lazy barrel, dynamic and type imports, transcript-first hosts and tests', () => {
    const source = [
      "import { MothershipChat } from '@/app/workspace/[workspaceId]/home/components/mothership-chat'",
      `const load = () => import('${VIEW}')`,
      `import type { MothershipChatProps } from '${VIEW}'`,
    ].join('\n')
    expect(hits(LANDING, source, 'eager-mothership-chat')).toEqual([])
    const eager = `import { MothershipChat } from '${VIEW}'`
    expect(
      hits('apps/sim/app/extension/[workspaceId]/chat.tsx', eager, 'eager-mothership-chat')
    ).toEqual([])
    expect(hits(`${FOLDER}/mothership-chat.test.tsx`, eager, 'eager-mothership-chat')).toEqual([])
  })
})

describe('panel-navigation', () => {
  const PANEL = 'apps/sim/app/workspace/[workspaceId]/knowledge/[id]/base.tsx'

  it('flags each way a panel module navigates around the pane', () => {
    const source = [
      "import { useParams, useRouter } from 'next/navigation'",
      "import Link from 'next/link'",
      'const a = <a href={`/workspace/w/tables`}>Tables</a>',
      "const b = <a href='/workspace/w/knowledge'>Knowledge</a>",
      "window.open(`/workspace/w/w/wf-1`, '_blank')",
      "window.open(workspaceResourcePath({ workspaceId, type: 'table', id }), '_blank')",
    ].join('\n')
    expect(hits(PANEL, source, 'panel-navigation')).toEqual([
      'useParams',
      'useRouter',
      'next/link',
      '<a href>',
      '<a href>',
      'window.open',
      'window.open',
    ])
  })

  it('flags the indirect forms: a namespace import, a path in a variable or after the origin, a chip link', () => {
    const source = [
      "import * as navigation from 'next/navigation'",
      'const href = `/workspace/w/tables`',
      "window.open(href, '_blank')",
      "window.open(`${window.location.origin}/workspace/w/logs`, '_blank')",
      'const c = <ChipLink href={`/workspace/w/settings`}>Settings</ChipLink>',
      "const d = <ActivityRow href='/workspace/w/tables' title='Tables' />",
    ].join('\n')
    expect(hits(PANEL, source, 'panel-navigation')).toEqual([
      'next/navigation namespace',
      'window.open',
      'window.open',
      '<ChipLink href>',
      '<ActivityRow href>',
    ])
  })

  it('allows a chip link that leaves on purpose or spreads the seam, and a variable that is no workspace path', () => {
    const source = [
      'const a = <ChipLink href={`/workspace/w/tables`} target={linkTarget}>Tables</ChipLink>',
      'const b = <ChipLink {...linkProps}>Set up</ChipLink>',
      "const docs = 'https://docs.sim.ai'",
      "window.open(docs, '_blank')",
    ].join('\n')
    expect(hits(PANEL, source, 'panel-navigation')).toEqual([])
  })

  it('allows the seam, external links, other next/navigation hooks and route files', () => {
    const source = [
      "import { notFound, usePathname } from 'next/navigation'",
      "import type { useRouter } from 'next/navigation'",
      "import { openInNewTab, useResourceRouter } from '@/app/workspace/[workspaceId]/components/resource/resource-navigation'",
      "const a = <a href='https://docs.sim.ai'>Docs</a>",
      "window.open(docsUrl, '_blank', 'noopener,noreferrer')",
      'openInNewTab(href)',
    ].join('\n')
    expect(hits(PANEL, source, 'panel-navigation')).toEqual([])
    const route = "import { useParams } from 'next/navigation'"
    for (const file of ['page.tsx', 'error.tsx', 'layout.tsx']) {
      expect(
        hits(
          `apps/sim/app/workspace/[workspaceId]/knowledge/[id]/${file}`,
          route,
          'panel-navigation'
        )
      ).toEqual([])
    }
  })

  it('applies only to directories the panel renders', () => {
    const source = "import { useRouter } from 'next/navigation'"
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/knowledge/knowledge.tsx',
        source,
        'panel-navigation'
      )
    ).toEqual([])
    expect(
      hits('apps/sim/components/dashboards/dashboard-embed.tsx', source, 'panel-navigation')
    ).toEqual(['useRouter'])
  })
})

describe('panel-url-state', () => {
  const PANEL = 'apps/sim/app/workspace/[workspaceId]/tables/[tableId]/table.tsx'

  it('flags the nuqs hooks in a panel module, not its parsers', () => {
    const source = "import { parseAsString, useQueryState, useQueryStates } from 'nuqs'"
    expect(hits(PANEL, source, 'panel-url-state')).toEqual(['useQueryState', 'useQueryStates'])
  })

  it('allows the scoped hooks and modules outside the panel', () => {
    expect(
      hits(PANEL, "import { useScopedQueryStates } from '@/lib/url-state'", 'panel-url-state')
    ).toEqual([])
    expect(
      hits(
        'apps/sim/app/workspace/[workspaceId]/tables/tables.tsx',
        "import { useQueryStates } from 'nuqs'",
        'panel-url-state'
      )
    ).toEqual([])
  })
})
