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
      lines(LANDING, `import { MothershipChat } from '${VIEW}.tsx'`, 'eager-mothership-chat')
    ).toEqual([1])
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

describe('eager-search-palette', () => {
  const FOLDER = 'apps/sim/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal'
  const PALETTE = `@/${FOLDER.slice('apps/sim/'.length)}/search-modal`
  const ITEMS = `@/${FOLDER.slice('apps/sim/'.length)}/integration-search-items`
  const SIDEBAR = 'apps/sim/app/workspace/[workspaceId]/w/components/sidebar/sidebar.tsx'

  it('flags a static value import or re-export of the palette or the integration rows', () => {
    const source = [
      `import { SearchModal } from '${PALETTE}'`,
      `import { buildIntegrationSearchItems } from '${ITEMS}'`,
      `export { SearchDialog } from '${PALETTE}'`,
    ].join('\n')
    expect(lines(SIDEBAR, source, 'eager-search-palette')).toEqual([1, 2, 3])
    const explicit = [
      `import { SearchModal } from '${PALETTE}.tsx'`,
      `import { buildIntegrationSearchItems } from '${ITEMS}.ts'`,
    ].join('\n')
    expect(lines(SIDEBAR, explicit, 'eager-search-palette')).toEqual([1, 2])
    expect(
      lines(
        `${FOLDER}/index.ts`,
        "export { SearchModal } from './search-modal'",
        'eager-search-palette'
      )
    ).toEqual([1])
  })

  it('allows the lazy barrel, dynamic and type imports, lazily loaded hosts and tests', () => {
    const source = [
      `import { SearchModal } from '@/${FOLDER.slice('apps/sim/'.length)}'`,
      `const load = () => import('@/${FOLDER.slice('apps/sim/'.length)}/sidebar-search-modal')`,
      `import type { IntegrationSearchItem } from '${ITEMS}'`,
    ].join('\n')
    expect(hits(SIDEBAR, source, 'eager-search-palette')).toEqual([])
    const eager = `import { SearchModal } from '${PALETTE}'`
    expect(hits(`${FOLDER}/sidebar-search-modal.tsx`, eager, 'eager-search-palette')).toEqual([])
    expect(
      hits(
        'apps/sim/app/o/[organizationId]/components/organization-sidebar/organization-search-results.tsx',
        eager,
        'eager-search-palette'
      )
    ).toEqual([])
    expect(hits(`${FOLDER}/search-modal.test.tsx`, eager, 'eager-search-palette')).toEqual([])
  })
})
