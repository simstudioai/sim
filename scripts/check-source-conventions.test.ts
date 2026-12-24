import { describe, expect, it } from 'vitest'
import {
  type Baseline,
  compareToBaseline,
  type CurrentCounts,
  findViolations,
  nextBaseline,
  type Rule,
} from './check-source-conventions'

function hits(file: string, source: string, rule: Rule) {
  return findViolations(file, source)
    .filter((violation) => violation.rule === rule)
    .map(({ detail }) => detail)
}

function lines(file: string, source: string, rule: Rule) {
  return findViolations(file, source)
    .filter((violation) => violation.rule === rule)
    .map(({ line }) => line)
}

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

describe('text-size-literal', () => {
  const FILE = 'apps/sim/app/workspace/page.tsx'

  it('flags a size the text scale names, alone or behind variants and important', () => {
    const source = [
      "const a = <p className='text-[13px] text-[var(--text-muted)]' />",
      "const b = <p className='md:text-[14px] !text-[10px]' />",
      "const c = cn('font-medium', 'text-[12px]')",
      "const d = cn('text-[13.0px]')",
    ].join('\n')
    expect(hits(FILE, source, 'text-size-literal')).toEqual([
      'text-[13px] → text-control',
      'text-[14px] → text-sm',
      'text-[10px] → text-micro',
      'text-[12px] → text-caption',
      'text-[13.0px] → text-control',
    ])
  })

  it('reports the line inside a multi-line template literal', () => {
    const source = ['const classes = `', '  flex', '  text-[16px]', '`'].join('\n')
    expect(lines(FILE, source, 'text-size-literal')).toEqual([3])
  })

  it('skips sizes the scale has no token for, colors, variables and comments', () => {
    const source = [
      "const a = <h1 className='text-[32px] text-[13.5px] text-[#fff] text-[var(--x)] max-text-[13px]' />",
      '// Replace text-[13px] with text-control',
      '/* text-[14px] */',
    ].join('\n')
    expect(hits(FILE, source, 'text-size-literal')).toEqual([])
  })
})

describe('static-inline-style', () => {
  const FILE = 'apps/sim/app/workspace/page.tsx'
  const jsx = (...elements: string[]) => `const view = (\n<>\n${elements.join('\n')}\n</>\n)`

  it('flags a style object whose every value is a static literal, however it is spaced or cast', () => {
    const source = jsx(
      "<div style={{ display: 'none' }} />",
      '<col style={{ width: 140, marginTop: -1 }} />',
      '<div style={{ position: `absolute` }} />',
      "<div style={ { display: 'none' } } />",
      "<div style = {{ display: 'none' } as CSSProperties} />",
      "<div style={{ display: 'none' as const, opacity: 0 satisfies number }} />"
    )
    expect(hits(FILE, source, 'static-inline-style')).toHaveLength(6)
  })

  it('allows dynamic values, CSS variables, custom properties, spreads and computed keys', () => {
    const source = jsx(
      '<div style={{ width }} />',
      '<div style={{ width: size, display: "flex" }} />',
      "<div style={{ width: 'var(--sidebar-width)' }} />",
      "<div style={{ '--cta-size': '12px' }} />",
      '<div style={{ ...base }} />',
      "<div style={{ [key]: 'red' }} />",
      `<div style={{ left: \`\${x}px\` }} />`,
      '<div style={STYLE} />'
    )
    expect(hits(FILE, source, 'static-inline-style')).toEqual([])
  })

  it('does not exempt a file that only mentions a renderer in a comment', () => {
    const source =
      "// rendered like `from 'next/og'`\nconst a = <div style={{ display: 'none' }} />"
    expect(hits(FILE, source, 'static-inline-style')).toHaveLength(1)
  })

  it('skips files rendered without the Tailwind stylesheet', () => {
    const email =
      "import { Text } from '@react-email/components'\nconst a = <Text style={{ margin: 0 }} />"
    const og =
      "import { ImageResponse } from 'next/og'\nconst a = <div style={{ display: 'flex' }} />"
    expect(hits('apps/sim/components/emails/a.tsx', email, 'static-inline-style')).toEqual([])
    expect(hits('apps/sim/app/opengraph-image.tsx', og, 'static-inline-style')).toEqual([])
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

describe('log-message-tag', () => {
  const MODULE = 'apps/sim/lib/feature/service.ts'
  const withLogger = (...body: string[]) =>
    [
      "import { createLogger } from '@sim/logger'",
      "const logger = createLogger('Feature')",
      ...body,
    ].join('\n')

  it('flags a message that opens with an interpolated tag, also after static tags', () => {
    const source = withLogger(
      `logger.info(\`[\${requestId}] Started\`)`,
      `logger.warn(\`[\${documentId}] Retrying\`, { attempt })`,
      `logger.error(\`[Cascade] [\${dispatchId}] Failed\`)`,
      `logger.debug(\`[\${label}/phase] Complete\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 5, 6])
  })

  it('flags a request id interpolated anywhere, through any receiver named like a logger', () => {
    const source = withLogger(
      `logger.error(\`Polling failed (\${requestId}):\`, error)`,
      `this.logger.info(\`Done for \${ctx.requestId}\`)`,
      `routeLogger.warn(\`Slow \${options?.requestId ?? "unknown"}\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 5])
  })

  it('follows the message through concatenation, a ternary, a local const and a prefix const', () => {
    const source = withLogger(
      "logger.info('[' + requestId + '] Started')",
      `logger.info(done ? \`[\${id}] Done\` : \`Pending\`)`,
      `const message = \`[\${requestId}] Could not refresh\``,
      'logger.warn(message)',
      `const logPrefix = requestId ? \`[\${requestId}] \` : ''`,
      `logger.error(\`\${logPrefix}Failed to save\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 6, 8])
  })

  it('checks the message a helper logs for its caller', () => {
    const source = withLogger(
      `logFailureOnce(logger, \`[\${requestId}] Execution failed\`, error)`,
      `logFn.call(logger, \`Run ended (\${requestId})\`, error)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4])
  })

  it('sees optional calls, computed levels, derived loggers and log-named receivers', () => {
    const source = withLogger(
      `logger?.warn(\`[\${requestId}] Skipped\`)`,
      `logger[level](\`[\${requestId}] Done\`)`,
      `logger.withMetadata({ a }).info(\`[\${requestId}] Bound\`)`,
      `childLog.error(\`[\${requestId}] Child\`)`,
      `log2.info(\`Retry for \${reqId}\`)`
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([3, 4, 5, 6, 7])
  })

  it('follows a let prefix but resolves each name in its own function', () => {
    const source = withLogger(
      'function first() {',
      `  let prefix = \`[\${requestId}] \``,
      `  logger.info(\`\${prefix}Saved\`)`,
      '}',
      'function second(message) {',
      '  logger.info(message)',
      '}',
      'function third() {',
      "  const prefix = 'Sync: '",
      `  logger.info(\`\${prefix}done\`)`,
      '}'
    )
    expect(lines(MODULE, source, 'log-message-tag')).toEqual([5])
  })

  it('stops following a let binding that is reassigned before it is logged', () => {
    const source = withLogger(
      `let message = \`[\${requestId}] Failed\``,
      "message = 'Started'",
      'logger.info(message)'
    )
    expect(hits(MODULE, source, 'log-message-tag')).toEqual([])
  })

  it('does not treat other uses of request ids or loggers as a tagged message', () => {
    const source = withLogger(
      `logger.info(\`Kept \${rows.filter((row) => row.requestId).length} rows\`)`,
      `logger.info(\`Approved access request \${accessRequestId}\`)`,
      `withSpan(logger, \`poll:\${requestId}\`, run)`
    )
    expect(hits(MODULE, source, 'log-message-tag')).toEqual([])
  })

  it('allows static messages, static tags, ids in metadata and bracketed lists mid-message', () => {
    const source = withLogger(
      "logger.info('Started', { requestId })",
      "logger.info('[Cascade] dispatch started', { requestId, dispatchId })",
      `logger.info(\`Updated columns [\${columnIds.join(", ")}] in \${tableId}\`)`,
      `logger.warn(\`Retrying \${attempt} of \${max}\`, { requestId })`
    )
    expect(hits(MODULE, source, 'log-message-tag')).toEqual([])
  })

  it('ignores receivers that are not loggers, modules without @sim/logger, and tests', () => {
    expect(
      hits(MODULE, withLogger(`cache.info(\`[\${requestId}] hit\`)`), 'log-message-tag')
    ).toEqual([])
    const electronLog = `import log from 'electron-log'\nlog.info(\`[\${requestId}] Started\`)`
    expect(hits('apps/desktop/src/main/window.ts', electronLog, 'log-message-tag')).toEqual([])
    const tagged = withLogger(`logger.info(\`[\${requestId}] Started\`)`)
    expect(hits('apps/sim/lib/feature/service.test.ts', tagged, 'log-message-tag')).toEqual([])
  })

  it('covers every app and package, while the apps/sim rules stay scoped to apps/sim', () => {
    const tagged = withLogger("import { a } from './a'", `logger.info(\`[\${requestId}] Started\`)`)
    expect(hits('packages/audit/src/log.ts', tagged, 'log-message-tag')).toHaveLength(1)
    expect(hits('apps/realtime/src/handlers/rooms.ts', tagged, 'log-message-tag')).toHaveLength(1)
    expect(hits('packages/audit/src/log.ts', tagged, 'relative-import')).toEqual([])
  })
})

describe('lru-cache-ceiling', () => {
  const MODULE = 'packages/feature/src/cache.ts'

  it('flags a cache whose options set no ceiling of their own', () => {
    const source = [
      'const a = new LRUCache({ ttl: 1000 })',
      'const b = new LRUCache<string, number>({ ...shared, ttl: 1000 })',
      'const c = new LRUCache(options)',
      'const d = new lru.LRUCache({ ttlAutopurge: true, ttl: 1000 })',
    ].join('\n')
    expect(lines(MODULE, source, 'lru-cache-ceiling')).toEqual([1, 2, 3, 4])
  })

  it('allows max or maxSize as a literal key, however the options are cast', () => {
    const source = [
      'const a = new LRUCache({ max: 500, ttl: 1000 })',
      'const b = new LRUCache({ ...shared, maxSize: 1024, sizeCalculation: (v) => v.length })',
      "const c = new LRUCache({ 'max': 10 } as Options)",
    ].join('\n')
    expect(hits(MODULE, source, 'lru-cache-ceiling')).toEqual([])
    expect(
      hits('packages/feature/src/cache.test.ts', 'new LRUCache({})', 'lru-cache-ceiling')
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

describe('workspace-query-fanout', () => {
  const COMPONENT = 'apps/sim/app/o/[organizationId]/home/composer.tsx'

  it('flags useQueries mapped over a workspace list, however it is reached', () => {
    const source = [
      'useQueries({ queries: workspaces.map((ws) => getSkillsQueryOptions(ws.id)) })',
      'useSuspenseQueries({ queries: workspaceIds.map((id) => listOptions(id)) })',
      'useQueries({ queries: data.workspaces.map((ws) => listOptions(ws.id)) })',
      'rq.useQueries({ queries: (orgWorkspaces as Ws[]).filter(isActive).flatMap((ws) => both(ws)) })',
      'useQueries({ queries: (data?.workspaces ?? []).map((ws) => listOptions(ws.id)) })',
      'useQueries({ queries: workspaces?.map((ws) => listOptions(ws.id)) || [] })',
      'useQueries({ queries: enabled ? workspaces.map((ws) => listOptions(ws.id)) : [] })',
      'useQueries({ queries: (off ? [] : workspaceIds).map((id) => listOptions(id)) })',
      'useQueries({ queries: cachedQueries ?? workspaces.map((ws) => listOptions(ws.id)) })',
      'useQueries({ queries: (override ?? workspaces).map((ws) => listOptions(ws.id)) })',
    ].join('\n')
    expect(lines(COMPONENT, source, 'workspace-query-fanout')).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ])
  })

  it('leaves other lists, fixed query arrays, plain renders and tests alone', () => {
    const source = [
      'useQueries({ queries: owners.map((owner) => getWorkflowListQueryOptions(owner)) })',
      'useQueries({ queries: selectedIds.map((id) => detailOptions(id)) })',
      'useQueries({ queries: [usersOptions(), workspacesOptions()] })',
      'const rows = workspaces.map((ws) => <Row key={ws.id} />)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'workspace-query-fanout')).toEqual([])
    const fanout = 'useQueries({ queries: workspaces.map((ws) => listOptions(ws.id)) })'
    expect(
      hits(
        'apps/sim/app/o/[organizationId]/home/composer.test.tsx',
        fanout,
        'workspace-query-fanout'
      )
    ).toEqual([])
  })
})

describe('inline-props', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/row.tsx'

  it('flags components and hooks typed with an inline object, however they are declared', () => {
    const source = [
      'export function Row({ id }: { id: string }) { return null }',
      'const Cell = ({ value }: { value: number }) => null',
      'export const Memo = memo(({ id }: { id: string }) => null)',
      'const Ref = forwardRef(function Ref(props: { id: string }, ref) { return null })',
      'export function useRowState({ id }: { id: string }) { return id }',
      'export default function Page({ params }: { params: Promise<{ id: string }> }) { return null }',
      'export function useRow({ id }: { id?: string } = {}) { return id }',
      'const Typed: React.FC<{ id: string }> = ({ id }) => null',
      'const Nested = memo(forwardRef(({ id }: { id: string }, ref) => null))',
      'const Generic = forwardRef<HTMLDivElement, { id: string }>(({ id }, ref) => null)',
      'const MemoGeneric = React.memo<{ id: string }>(({ id }) => null)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'inline-props')).toEqual([
      'Row',
      'Cell',
      'Memo',
      'Ref',
      'useRowState',
      'Page',
      'useRow',
      'Typed',
      'Nested',
      'Generic',
      'MemoGeneric',
    ])
    expect(
      hits(COMPONENT, 'export default memo(({ id }: { id: string }) => null)', 'inline-props')
    ).toEqual(['Default'])
    // Alone in a file, so no other declaration form can be what admits it.
    expect(hits(COMPONENT, 'let Row = ({ id }: { id: string }) => null', 'inline-props')).toEqual([
      'Row',
    ])
    expect(
      hits(COMPONENT, 'const limit = 1, Row = ({ id }: { id: string }) => null', 'inline-props')
    ).toEqual(['Row'])
  })

  it('leaves named props, helpers, other params, other apps and tests alone', () => {
    const source = [
      'interface RowProps { id: string }',
      'export function Row({ id }: RowProps) { return null }',
      'type CellProps = { value: number }',
      'const Cell = ({ value }: CellProps) => null',
      'function formatRow(row: { id: string }) { return row.id }',
      'export function useRows(workspaceId: string, options?: { limit: number }) { return null }',
      'const handler = (event: { key: string }) => event.key',
      'const Named = forwardRef<HTMLDivElement, NamedProps>(({ id }, ref) => null)',
    ].join('\n')
    expect(hits(COMPONENT, source, 'inline-props')).toEqual([])
    const inline = 'export function Row({ id }: { id: string }) { return null }'
    expect(hits('apps/sim/lib/rows/format.ts', inline, 'inline-props')).toEqual([])
    expect(hits('apps/sim/app/workspace/row.test.tsx', inline, 'inline-props')).toEqual([])
    expect(hits('apps/desktop/src/renderer/row.tsx', inline, 'inline-props')).toEqual([])
  })
})

describe('ascii-ellipsis', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags three dots that trail copy, in strings, templates and JSX text', () => {
    const source = [
      "const label = 'Loading...'",
      `const title = \`Saving \${name}...\``,
      `const clipped = \`...\${tail}\``,
      'const el = <span>Uploading...</span>',
      "const more = count > 20 ? ',...' : ''",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ascii-ellipsis')).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves spread and rest syntax and code-sample placeholders alone', () => {
    const source = [
      "const sample = 'const all = [...items, ...rest]'",
      `const json = '{ "url": "https://...", "key": "..." }'`,
      "const body = 'async function(params) {...}'",
      "const token = 'xoxb-...'",
      "const cert = '-----BEGIN-----\\n...\\n-----END-----'",
      "const done = 'Saved…'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ascii-ellipsis')).toEqual([])
  })

  it('covers UI modules only: not app/api, lib, ee server folders or tests', () => {
    const copy = "const label = 'Loading...'"
    expect(hits('apps/sim/app/api/files/route.ts', copy, 'ascii-ellipsis')).toEqual([])
    expect(hits('apps/sim/lib/files/upload.ts', copy, 'ascii-ellipsis')).toEqual([])
    expect(hits('apps/sim/app/workspace/files.test.tsx', copy, 'ascii-ellipsis')).toEqual([])
    expect(
      hits('apps/sim/ee/data-drains/lib/destinations/bigquery.ts', copy, 'ascii-ellipsis')
    ).toEqual([])
    expect(hits('apps/sim/ee/sim-search/application/search.ts', copy, 'ascii-ellipsis')).toEqual([])
    expect(hits('apps/sim/ee/sso/components/form.tsx', copy, 'ascii-ellipsis')).toHaveLength(1)
    expect(hits('apps/sim/components/ui/field.tsx', copy, 'ascii-ellipsis')).toHaveLength(1)
  })
})

describe('raw-colour', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags raw colours in arbitrary values and stock palette classes, behind variants too', () => {
    const source = [
      "const a = 'flex bg-[#fafafa] p-2'",
      "const b = 'hover:text-[rgb(0,0,0)]'",
      "const c = 'shadow-[inset_0_0_0_1px_#C3C3C3]'",
      "const d = '[&_svg]:fill-[#000] [color:#fff]'",
      "const e = cn('ring-2 ring-blue-500/50', active && 'md:text-gray-500!')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'raw-colour')).toEqual([
      'bg-[#fafafa]',
      'hover:text-[rgb(0,0,0)]',
      'shadow-[inset_0_0_0_1px_#C3C3C3]',
      '[&_svg]:fill-[#000]',
      '[color:#fff]',
      'ring-blue-500/50',
      'md:text-gray-500!',
    ])
  })

  it('leaves tokens, black and white, ids and non-UI modules alone', () => {
    const source = [
      "const a = 'bg-[var(--surface-tint)] text-[var(--text-muted)] bg-black/50 text-white'",
      "const b = 'grid-cols-[1fr_auto] w-[300px]'",
      "const href = '#section-2'",
      "const brand = '#33C482'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'raw-colour')).toEqual([])
    expect(hits('apps/sim/lib/x/colours.ts', "const a = 'bg-[#fff]'", 'raw-colour')).toEqual([])
    expect(
      hits('packages/emcn/src/components/badge/badge.tsx', "const a = 'bg-[#fff]'", 'raw-colour')
    ).toEqual([])
  })
})

describe('size-shorthand', () => {
  const COMPONENT = 'apps/sim/components/ui/thing.tsx'

  it('flags equal height and width under the same variants', () => {
    const source = [
      "const a = 'flex h-4 shrink-0 w-4'",
      "const b = 'h-full min-h-0 w-full'",
      "const c = '[&_[role=slider]]:h-4 [&_[role=slider]]:w-4'",
      "const d = 'h-[30px] w-[30px]'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'size-shorthand')).toEqual([
      'h-4 w-4 → size-4',
      'h-full w-full → size-full',
      '[&_[role=slider]]:h-4 [&_[role=slider]]:w-4 → [&_[role=slider]]:size-4',
      'h-[30px] w-[30px] → size-[30px]',
    ])
  })

  it('leaves different values, different variants, viewport units and min/max sizes alone', () => {
    const source = [
      "const a = 'h-4 w-5'",
      "const b = 'md:h-4 w-4'",
      "const c = 'h-screen w-screen'",
      "const d = 'min-h-full w-full'",
      "const e = 'size-4'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'size-shorthand')).toEqual([])
  })
})

describe('overlay-z-index', () => {
  const COMPONENT = 'apps/sim/components/ui/overlay.tsx'

  it('flags a raw z-index on a fixed layer', () => {
    const source = "const a = 'fixed inset-0 z-50'\nconst b = 'md:fixed z-[60]'"
    expect(hits(COMPONENT, source, 'overlay-z-index')).toEqual(['z-50', 'z-[60]'])
  })

  it('reads every string of one className as one list', () => {
    const source = "const a = <div className={cn('fixed inset-0', open && 'z-50')} />"
    expect(hits(COMPONENT, source, 'overlay-z-index')).toEqual(['z-50'])
    const apart = "const a = <div className='fixed' />\nconst b = <div className='z-10' />"
    expect(hits(COMPONENT, apart, 'overlay-z-index')).toEqual([])
  })

  it('leaves layer tokens and in-flow stacking alone', () => {
    const source = [
      "const a = 'fixed inset-0 z-[var(--z-modal)]'",
      "const b = 'absolute top-0 z-10'",
      "const c = 'relative z-30'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'overlay-z-index')).toEqual([])
  })
})

describe('native-title', () => {
  it('flags title= on a DOM element, in the app and in emcn', () => {
    const source = "const a = <div title={name}>{name}</div>\nconst b = <h2 title='x'>x</h2>"
    expect(hits('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([
      '<div>',
      '<h2>',
    ])
    expect(hits('packages/emcn/src/components/x/x.tsx', source, 'native-title')).toHaveLength(2)
  })

  it('flags title= on the components that hand it to their DOM element', () => {
    const source = [
      "const a = <Chip title='Close'>x</Chip>",
      'const b = <ChipLink href={url} title={url}>{host}</ChipLink>',
      "const c = <Button aria-label='Close' title='Close' />",
      "const d = <Link href='/x' title='Open'>x</Link>",
    ].join('\n')
    expect(hits('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([
      '<Chip>',
      '<ChipLink>',
      '<Button>',
      '<Link>',
    ])
  })

  it('leaves component props and elements whose title is their name alone', () => {
    const source = [
      "const a = <ChipModalHeader title='Delete key' />",
      "const b = <iframe title='Preview' src={src} />",
      "const c = <abbr title='Single sign-on'>SSO</abbr>",
      'const d = <svg><title>Logo</title></svg>',
    ].join('\n')
    expect(hits('apps/sim/components/ui/row.tsx', source, 'native-title')).toEqual([])
  })
})

describe('icon-only-label', () => {
  const COMPONENT = 'apps/sim/components/ui/toolbar.tsx'

  it('flags icon-only buttons and chips with no accessible name', () => {
    const source = [
      "const a = <Button variant='quiet' size='icon'><X /></Button>",
      "const b = <Button size={'icon-sm'}><X /></Button>",
      'const c = <Chip iconOnly leftIcon={X} />',
      "const d = <ChipLink iconOnly href='/x' leftIcon={X} />",
      "const e = <Button size={compact ? 'icon-sm' : 'icon'}><X /></Button>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'icon-only-label')).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves labelled, spread, text-sized and iconOnly={false} controls alone', () => {
    const source = [
      "const a = <Button size='icon' aria-label='Close'><X /></Button>",
      "const b = <Button size='icon' {...props}><X /></Button>",
      "const c = <Button size='sm'>Save</Button>",
      'const d = <Chip iconOnly={false}>Save</Chip>',
      "const e = <Chip iconOnly aria-labelledby='x' leftIcon={X} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'icon-only-label')).toEqual([])
  })
})

describe('toast-error-helper', () => {
  const HOOK = 'apps/sim/hooks/queries/things.ts'

  it("flags a hand-rolled toastError and a caught error's raw message", () => {
    const source = [
      "toast.error(\"Couldn't save\", { description: getUserFacingErrorMessage(error, '') })",
      "toast.error(\"Couldn't save\", { description: getUserFacingErrorMessage(err, '') || undefined })",
      'toast.error("Couldn\'t save", { description: error.message, duration: 5000 })',
      'toast.error("Couldn\'t save", { description: saveError.message })',
    ].join('\n')
    expect(lines(HOOK, source, 'toast-error-helper')).toEqual([1, 2, 3, 4])
  })

  it('leaves a fallback, domain messages, toastError and the helper itself alone', () => {
    const source = [
      "toast.error(\"Couldn't save\", { description: getUserFacingErrorMessage(error, 'Try again') })",
      'toast.error("Couldn\'t paste", { description: validation.message })',
      'toastError("Couldn\'t save", error)',
    ].join('\n')
    expect(hits(HOOK, source, 'toast-error-helper')).toEqual([])
    const helper =
      "toast.error(title, { ...options, description: getUserFacingErrorMessage(error, '') })"
    expect(hits('apps/sim/lib/api/client/error-toast.ts', helper, 'toast-error-helper')).toEqual([])
  })
})

describe('ui-copy', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it("flags error toast titles that do not open Couldn't, in every branch, anywhere in apps/sim", () => {
    const source = [
      "toast.error('Failed to save')",
      "toastError('Something went wrong', error)",
      "toast.error(partial ? \"Couldn't move some items\" : 'Move failed')",
      'toast.error(`Error: ${message}`)',
    ].join('\n')
    expect(lines('apps/sim/hooks/queries/things.ts', source, 'ui-copy')).toEqual([1, 2, 3, 4])
  })

  it('flags failure wording, Enter, article and Choose placeholders, bare Search placeholders, question titles and Copied!', () => {
    const source = [
      "const a = <QueryLoadError fallback='Failed to load keys' />",
      "const b = { label: 'Could not connect' }",
      'const c = <p>Unable to reach the server</p>',
      "const d = <ChipInput placeholder='Enter your name' />",
      "const e = <SearchField placeholder='Search…' />",
      "const f = { placeholder: 'Search tables' }",
      "const g = <ChipConfirmModal title='Delete this key?' />",
      'const h = <span>Copied!</span>',
      "const i = <ChipCombobox placeholder='Select a workflow' />",
      "const j = { placeholder: 'Select an option' }",
      "const k = <ChipDropdown placeholder='Choose a region' />",
      "const l = <ChipModalField placeholder='Select the Slack workspace' />",
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  })

  it('leaves the documented forms, log and error text, and non-UI modules alone', () => {
    const source = [
      'toastError("Couldn\'t rename chat", error)',
      "toast.error(`Couldn't copy ${what}`)",
      'toast.error(failure)',
      "const a = <SearchField placeholder='Search tables…' />",
      "const b = <ChipInput placeholder='you@company.com' />",
      "const d = <ChipCombobox placeholder='Select workflow' />",
      "const e = <ChipDropdown placeholder='Select Slack app' />",
      "logger.error('Failed to load keys', { error })",
      "throw new Error('Could not parse')",
      "const c = <ChipModalHeader title='Delete key' />",
      "const f = <ChipInput placeholder='Search or enter a URL' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
    expect(hits('apps/sim/lib/x/y.ts', "const a = { label: 'Failed to x' }", 'ui-copy')).toEqual([])
  })
})

describe('ui-copy toasts, empty lines and confirm bodies', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/files/files.tsx'

  it('flags a toast title with a trailing period, a Select-a line, No X found, and will be', () => {
    const source = [
      "toast.success('Key created.')",
      'toast.info(`${count} rows copied.`)',
      "toastError(ok ? 'Couldn\\'t save' : 'Couldn\\'t save.', error)",
      'const a = <p>Select a block to edit</p>',
      'const b = <EmptyLine>No workflows found</EmptyLine>',
      "const c = <ChipConfirmModal text={['It ', { text: 'will be', bold: true }, ' removed']} />",
      'const d = <ChipConfirmModal text={`${name} will be deleted`} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('leaves the documented forms and other props alone', () => {
    const source = [
      "toast.success('Key created')",
      "toast.info('Saving…')",
      'toastError("Couldn\'t save key", error)',
      'const a = <EmptyLine>No block selected</EmptyLine>',
      'const b = <EmptyLine>No matching workflows</EmptyLine>',
      "const c = <ChipConfirmModal text='It is removed from every workflow' />",
      "const d = <Banner description='Members will be asked to set it up' />",
      "const e = <FieldError message='Select a workflow' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
  })
})

describe('hover-reveal', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/recents.tsx'

  it('flags a reveal that also needs the hidden element hovered', () => {
    const source = "const a = 'opacity-0 hover-hover:group-hover/recent:opacity-100'"
    expect(hits(COMPONENT, source, 'hover-reveal')).toEqual([
      'hover-hover:group-hover/recent:opacity-100',
    ])
  })

  it('leaves plain group-hover and an element hover inside a group state alone', () => {
    const source = [
      "const a = 'opacity-0 group-hover/recent:opacity-100 hover-hover:bg-[var(--surface-hover)]'",
      "const b = 'hover-hover:group-data-[node-selected]:bg-[var(--surface-2)]'",
    ].join('\n')
    expect(hits(COMPONENT, source, 'hover-reveal')).toEqual([])
  })
})

describe('hover-scale', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/home/card.tsx'

  it('flags scale and blur under every hover variant', () => {
    const source =
      "const a = 'hover:scale-105 group-hover:scale-110 group-hover/card:blur-sm hover-hover:-scale-x-100'"
    expect(hits(COMPONENT, source, 'hover-scale')).toEqual([
      'hover:scale-105',
      'group-hover:scale-110',
      'group-hover/card:blur-sm',
      'hover-hover:-scale-x-100',
    ])
  })

  it('leaves press feedback, unhovered scale and non-UI modules alone', () => {
    const source = "const a = 'active:scale-[0.96] scale-100 hover:bg-[var(--surface-hover)]'"
    expect(hits(COMPONENT, source, 'hover-scale')).toEqual([])
    expect(hits('apps/sim/lib/x/y.ts', "const a = 'hover:scale-105'", 'hover-scale')).toEqual([])
  })
})

describe('arbitrary-radius-shadow', () => {
  const COMPONENT = 'apps/sim/components/ui/panel.tsx'

  it('flags literal radii and shadows, per side and behind variants', () => {
    const source =
      "const a = 'rounded-[5px] rounded-t-[13px] md:rounded-tl-[2px] shadow-[0_2px_0_0_var(--border)]'"
    expect(hits(COMPONENT, source, 'arbitrary-radius-shadow')).toEqual([
      'rounded-[5px]',
      'rounded-t-[13px]',
      'md:rounded-tl-[2px]',
      'shadow-[0_2px_0_0_var(--border)]',
    ])
  })

  it('leaves tokens, one variable and inherit alone', () => {
    const source =
      "const a = 'rounded-lg rounded-card shadow-medium rounded-[var(--auth-control-radius)] rounded-[inherit] shadow-[var(--shadow-kbd)]'"
    expect(hits(COMPONENT, source, 'arbitrary-radius-shadow')).toEqual([])
  })
})

describe('checkbox-row', () => {
  const COMPONENT = 'apps/sim/components/ui/tags.tsx'

  it('flags a label that wraps a Checkbox, however deep', () => {
    const source = [
      "const a = <label htmlFor='x'><Checkbox id='x' />Tag</label>",
      "const b = <label><span><Checkbox id='y' /></span>Tag</label>",
    ].join('\n')
    expect(lines(COMPONENT, source, 'checkbox-row')).toEqual([1, 2])
  })

  it('leaves CheckboxRow, a sibling Label and emcn alone', () => {
    const source = [
      "const a = <CheckboxRow id='x' checked>Tag</CheckboxRow>",
      "const b = <div><Checkbox id='x' /><Label htmlFor='x'>Tag</Label></div>",
      "const c = <label htmlFor='x'>Tag</label>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'checkbox-row')).toEqual([])
    const emcn = "const a = <label htmlFor='x'><Checkbox id='x' />Tag</label>"
    expect(
      hits('packages/emcn/src/components/checkbox-row/checkbox-row.tsx', emcn, 'checkbox-row')
    ).toEqual([])
  })
})

describe('menu-width', () => {
  const COMPONENT = 'apps/sim/components/ui/menu.tsx'

  it('flags an arbitrary width or min-width on DropdownMenuContent', () => {
    const source = [
      "const a = <DropdownMenuContent className='w-[240px]' />",
      "const b = <DropdownMenuContent className={cn('min-w-[12rem]', wide && 'p-1')} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'menu-width')).toEqual(['w-[240px]', 'min-w-[12rem]'])
  })

  it('leaves width=menu, a max width and other elements alone', () => {
    const source = [
      "const a = <DropdownMenuContent width='menu' className='max-w-[calc(100vw-24px)]' />",
      "const b = <PopoverContent className='w-[240px]' />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'menu-width')).toEqual([])
  })
})

describe('info-hint', () => {
  const COMPONENT = 'apps/sim/components/ui/field.tsx'

  it('flags an info icon inside a tooltip trigger', () => {
    const source = [
      'const a = <Tooltip.Trigger asChild><CircleInfo className="size-3.5" /></Tooltip.Trigger>',
      'const b = <TooltipTrigger><span><InfoIcon /></span></TooltipTrigger>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'info-hint')).toEqual([1, 2])
  })

  it('leaves the shared Info and other trigger content alone', () => {
    const source = [
      "const a = <Info label='Scopes'>Events that start a workflow</Info>",
      "const b = <Tooltip.Trigger asChild><Button aria-label='Copy' /></Tooltip.Trigger>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'info-hint')).toEqual([])
  })
})

describe('locale-format', () => {
  const COMPONENT = 'apps/sim/app/workspace/[workspaceId]/logs/row.tsx'

  it('flags locale calls, Intl.DateTimeFormat and date-fns in a UI module', () => {
    const source = [
      "import { format } from 'date-fns'",
      'const a = count.toLocaleString()',
      "const b = new Date(at).toLocaleDateString('en-US')",
      'const c = date?.toLocaleTimeString()',
      "const d = new Intl.DateTimeFormat('en-US', { month: 'short' })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'locale-format')).toEqual([
      'date-fns',
      'toLocaleString',
      'toLocaleDateString',
      'toLocaleTimeString',
      'Intl.DateTimeFormat',
    ])
  })

  it('leaves the shared formatters, number formats and non-UI modules alone', () => {
    const source = [
      "import { formatCount, formatDate } from '@sim/utils/formatting'",
      'const a = formatCount(count)',
      "const b = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })",
    ].join('\n')
    expect(hits(COMPONENT, source, 'locale-format')).toEqual([])
    expect(
      hits(
        'packages/utils/src/formatting.ts',
        "const a = n.toLocaleString('en-US')",
        'locale-format'
      )
    ).toEqual([])
  })
})

describe('clipboard-direct', () => {
  it('flags navigator.clipboard writes in apps/sim', () => {
    const source = [
      'await navigator.clipboard.writeText(id)',
      'void navigator.clipboard.write([item])',
      'await navigator.clipboard?.writeText(id)',
    ].join('\n')
    expect(lines('apps/sim/components/ui/copy.tsx', source, 'clipboard-direct')).toEqual([1, 2, 3])
  })

  it('leaves reads, the emcn helper, scripts and tests alone', () => {
    const write = 'await navigator.clipboard.writeText(id)'
    expect(
      hits(
        'apps/sim/components/ui/paste.tsx',
        'await navigator.clipboard.readText()',
        'clipboard-direct'
      )
    ).toEqual([])
    expect(
      hits('packages/emcn/src/hooks/use-copy-to-clipboard.ts', write, 'clipboard-direct')
    ).toEqual([])
    expect(hits('apps/sim/scripts/test-people-e2e.ts', write, 'clipboard-direct')).toEqual([])
    expect(hits('apps/sim/components/ui/copy.test.tsx', write, 'clipboard-direct')).toEqual([])
  })
})

describe('native-dialog', () => {
  const COMPONENT = 'apps/sim/components/ui/delete.tsx'

  it('flags the browser dialogs, through window or bare', () => {
    const source = [
      "if (window.confirm('Delete?')) remove()",
      "globalThis.alert('Saved')",
      "const name = prompt('Name')",
      "alert('Done')",
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-dialog')).toEqual([
      'window.confirm',
      'globalThis.alert',
      'prompt',
      'alert',
    ])
    expect(hits('apps/sim/hooks/use-delete.ts', "window.confirm('x')", 'native-dialog')).toEqual([
      'window.confirm',
    ])
  })

  it('leaves a local binding named like one, scripts and tests alone', () => {
    const source = [
      'const { mutate: confirm } = useConfirmSetup()',
      'confirm({ id })',
      'function run(prompt: string) { return prompt.trim() }',
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-dialog')).toEqual([])
    expect(hits('apps/sim/scripts/seed.ts', "confirm('Seed?')", 'native-dialog')).toEqual([])
    expect(hits('apps/sim/components/ui/delete.test.tsx', "alert('x')", 'native-dialog')).toEqual(
      []
    )
  })
})

describe('loading-state', () => {
  const COMPONENT = 'apps/sim/components/ui/list.tsx'

  it('flags pulse placeholders, skeleton elements and a bare Loading line', () => {
    const source = [
      "const a = <div className='h-4 w-24 animate-pulse rounded bg-[var(--surface-4)]' />",
      'const b = <TableSkeleton rows={3} />',
      'const c = <div className="text-sm">Loading tables…</div>',
      'const d = <p>Loading</p>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'loading-state')).toEqual([1, 2, 3, 4])
  })

  it('leaves LoadingStatus, sr-only text and other copy alone', () => {
    const source = [
      'const a = <LoadingStatus>Loading tables…</LoadingStatus>',
      "const b = <span className='sr-only'>Loading</span>",
      "const c = <ResourceLoading label='Loading file…' />",
      'const d = <p>Loaded 3 tables</p>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'loading-state')).toEqual([])
  })
})

describe('modal-error', () => {
  const COMPONENT = 'apps/sim/components/ui/remove-dialog.tsx'

  it('flags a hand-built error alert inside a dialog, however deep', () => {
    const source = [
      'const a = <ChipConfirmModal open>',
      "  <p role='alert' className='px-2 text-caption text-[var(--text-error)]'>{error}</p>",
      '</ChipConfirmModal>',
      'const b = <ChipModal open><ChipModalBody><div><span role="alert"',
      '  className={cn("text-[var(--text-error)]", wide && "px-4")}>{error}</span></div>',
      '</ChipModalBody></ChipModal>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'modal-error')).toEqual([2, 4])
  })

  it('leaves ChipModalError, error ink without the alert role, and pages alone', () => {
    const source = [
      'const a = <ChipModal open><ChipModalError>{error}</ChipModalError></ChipModal>',
      "const b = <ChipModal open><span className='text-[var(--text-error)]'>{name}</span></ChipModal>",
      "const c = <p role='alert' className='text-[var(--text-error)]'>{error}</p>",
      "const d = <ChipModal open><p role='alert' className='text-[var(--text-muted)]'>x</p></ChipModal>",
    ].join('\n')
    expect(hits(COMPONENT, source, 'modal-error')).toEqual([])
  })
})

describe('chip-chrome', () => {
  const COMPONENT = 'apps/sim/components/ui/actions.tsx'
  const IMPORT = "import { Chip, ChipLink as Link } from '@sim/emcn'\n"

  it('flags a font weight or an outer margin on a chip, through an alias', () => {
    const source = [
      "const a = <Chip className='font-medium'>Save</Chip>",
      "const b = <Link href='/x' className={cn('mt-2', active && '-ml-2')}>Open</Link>",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'chip-chrome')).toEqual([
      '<Chip> font-medium',
      '<Link> mt-2',
      '<Link> -ml-2',
    ])
  })

  it('leaves auto margins, padding, other components and an unimported Chip alone', () => {
    const source = [
      "const a = <Chip className='ml-auto justify-center'>Save</Chip>",
      "const b = <Badge className='font-medium mt-2'>New</Badge>",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'chip-chrome')).toEqual([])
    expect(hits(COMPONENT, "const a = <Chip className='mt-2' />", 'chip-chrome')).toEqual([])
  })
})

describe('native-control', () => {
  const COMPONENT = 'apps/sim/components/ui/form.tsx'

  it('flags a native select and the input types emcn draws', () => {
    const source = [
      'const a = <select value={v}><option>a</option></select>',
      "const b = <input type='checkbox' checked={on} />",
      'const c = <input type={"date"} />',
      "const d = <input type='range' min={0} />",
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-control')).toEqual([
      '<select>',
      "<input type='checkbox'>",
      "<input type='date'>",
      "<input type='range'>",
    ])
  })

  it('leaves text and file inputs, emcn controls and emcn itself alone', () => {
    const source = [
      "const a = <input type='file' hidden />",
      "const b = <input type='text' />",
      'const c = <Checkbox checked={on} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'native-control')).toEqual([])
    expect(
      hits(
        'packages/emcn/src/components/checkbox/checkbox.tsx',
        "const a = <input type='checkbox' />",
        'native-control'
      )
    ).toEqual([])
  })
})

describe('hover-open', () => {
  const COMPONENT = 'apps/sim/components/ui/menu-trigger.tsx'

  it('flags an inline hover handler that opens something', () => {
    const source = [
      'const a = <div onMouseEnter={() => setMenuOpen(true)} />',
      'const b = <div onPointerEnter={() => { clear(); setOpen(true) }} />',
      'const c = <div onMouseOver={() => props.onOpenChange(true)} />',
    ].join('\n')
    expect(lines(COMPONENT, source, 'hover-open')).toEqual([1, 2, 3])
  })

  it('leaves closing, prefetching, click opens and named handlers alone', () => {
    const source = [
      'const a = <div onMouseEnter={() => prefetch(id)} />',
      'const b = <div onMouseLeave={() => setOpen(true)} />',
      'const c = <div onPointerEnter={() => setMenuOpen(false)} />',
      'const d = <div onClick={() => setOpen(true)} onMouseEnter={handleEnter} />',
    ].join('\n')
    expect(hits(COMPONENT, source, 'hover-open')).toEqual([])
  })
})

describe('action-icon', () => {
  const COMPONENT = 'apps/sim/components/ui/row-menu.tsx'
  const IMPORT = "import { Copy as CopyIcon, Pencil, Trash, X } from '@sim/emcn/icons'\n"

  it('flags a verb with another mark in a menu action, an icon prop and a menu row', () => {
    const source = [
      "const a = [{ label: 'Delete', icon: X, onSelect: remove }]",
      "const b = { label: 'Copy link', icon: CopyIcon, href: url }",
      'const c = <Chip leftIcon={Trash}>Rename</Chip>',
      'const d = <DropdownMenuItem onSelect={go}><Pencil />Download</DropdownMenuItem>',
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([
      "'Delete' with X → Trash",
      "'Copy link' with Copy → Link",
      "'Rename' with Trash → Pencil",
      "'Download' with Pencil → Download",
    ])
  })

  it('leaves the canonical marks, unmapped verbs, icon-only controls and non-commands alone', () => {
    const source = [
      "const a = [{ label: 'Delete', icon: Trash, onSelect: remove }]",
      "const b = { label: 'Remove', icon: X, onSelect: remove }",
      "const c = <ToolbarButton icon={X} label='Delete row' onClick={remove} />",
      "const d = { label: 'Delete', icon: X }",
      "const e = { label: pinned ? 'Unpin' : 'Pin', icon: X, onSelect: pin }",
    ].join('\n')
    expect(hits(COMPONENT, IMPORT + source, 'action-icon')).toEqual([])
  })
})

describe('destructive-item', () => {
  const COMPONENT = 'apps/sim/components/ui/row-menu.tsx'

  it('flags a Delete or Remove row that is not marked destructive', () => {
    const source = [
      'const a = <DropdownMenuItem onSelect={remove}>Delete</DropdownMenuItem>',
      "const b = <DropdownMenuItem variant={x ? 'default' : 'quiet'}>Remove member</DropdownMenuItem>",
      "const c = [{ label: 'Remove', icon: X, onSelect: remove }]",
    ].join('\n')
    expect(lines(COMPONENT, source, 'destructive-item')).toEqual([1, 2, 3])
  })

  it('leaves marked rows, spread objects and other labels alone', () => {
    const source = [
      "const a = <DropdownMenuItem variant='destructive'>Delete</DropdownMenuItem>",
      "const b = [{ label: 'Delete', icon: Trash, destructive: true, onSelect: remove }]",
      "const c = [{ label: 'Remove', variant: 'destructive', icon: X, onSelect: remove }]",
      "const d = { label: 'Delete', onSelect: remove, ...state }",
      "const e = { label: 'Delete', value: 'delete' }",
      'const f = <DropdownMenuItem>Rename</DropdownMenuItem>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'destructive-item')).toEqual([])
  })
})

describe('locale-format in emcn and the shells', () => {
  it("flags a host-locale call with no arguments in emcn, the extension and desktop's windows", () => {
    const source = 'const a = Math.round(value).toLocaleString()'
    for (const file of [
      'packages/emcn/src/components/charts/bar-chart.tsx',
      'apps/extension/src/sidepanel.tsx',
      'apps/desktop/src/renderer/dialog/index.tsx',
    ]) {
      expect(hits(file, source, 'locale-format')).toEqual(['toLocaleString'])
    }
  })

  it('leaves an explicit locale there, and the desktop main process, alone', () => {
    const source = "const a = date.toLocaleDateString('en-US', { timeZone, month: 'short' })"
    expect(
      hits('packages/emcn/src/components/charts/geometry.ts', source, 'locale-format')
    ).toEqual([])
    expect(
      hits('apps/desktop/src/main/updater.ts', 'const a = n.toLocaleString()', 'locale-format')
    ).toEqual([])
    const mixed = "const a = n.toLocaleString()\nconst b = n.toLocaleString('en-US')"
    expect(lines('packages/emcn/src/components/charts/format.ts', mixed, 'locale-format')).toEqual([
      1,
    ])
  })
})

describe('styling rules in the extension and desktop shells', () => {
  it('reads raw colours, raw overlay z-indexes, size pairs and native titles there', () => {
    const source = [
      "const a = <div className='fixed inset-0 z-50 bg-[#fff]' />",
      "const b = <span className='h-4 w-4' title='Close' />",
      "const c = <p className='text-[13px]' />",
      "const d = <div className='hover:scale-105 rounded-[7px]' />",
    ].join('\n')
    for (const file of [
      'apps/extension/src/site-access.tsx',
      'apps/desktop/src/renderer/offline/index.tsx',
    ]) {
      const rules = findViolations(file, source).map(({ rule }) => rule)
      expect(rules.sort()).toEqual(
        [
          'arbitrary-radius-shadow',
          'hover-scale',
          'native-title',
          'overlay-z-index',
          'raw-colour',
          'size-shorthand',
          'text-size-literal',
        ].sort()
      )
    }
  })

  it("does not read the desktop main process or the app's own rules there", () => {
    const source = "const a = <div className='fixed z-50 bg-[#fff]'>Loading</div>"
    expect(findViolations('apps/desktop/src/main/window.tsx', source)).toEqual([])
    expect(
      findViolations('apps/extension/src/sidepanel.tsx', source).map(({ rule }) => rule)
    ).not.toContain('loading-state')
  })
})

describe('subview-key-literal', () => {
  const PAGE = 'apps/sim/ee/sso/components/sso-settings.tsx'

  it('flags a literal id or create key', () => {
    const source = [
      "const a = useSettingsSubview({ idParam: 'provider' })",
      'const b = useSettingsSubview({',
      '  idParam: providerIdParam.key,',
      '  createParam: `create-provider`,',
      '})',
    ].join('\n')
    expect(lines(PAGE, source, 'subview-key-literal')).toEqual([1, 4])
  })

  it('leaves search-params constants and tests alone', () => {
    const source = [
      'const a = useSettingsSubview({ idParam: ssoProviderIdParam.key })',
      'const b = useSettingsSubview({ idParam: GRANT_ID_PARAM, createParam: CREATE_GRANT_PARAM })',
    ].join('\n')
    expect(hits(PAGE, source, 'subview-key-literal')).toEqual([])
    expect(
      hits(
        'apps/sim/components/settings/use-settings-subview.test.tsx',
        "useSettingsSubview({ idParam: 'recordId' })",
        'subview-key-literal'
      )
    ).toEqual([])
  })
})

describe('blob-download', () => {
  const HOOK = 'apps/sim/app/workspace/[workspaceId]/w/hooks/use-export.ts'

  it('flags an anchor or JSX download of an object URL', () => {
    const source = [
      'const url = URL.createObjectURL(blob)',
      "const a = document.createElement('a')",
      'a.href = url',
      'a.download = filename',
      'const link = <a href={url} download={name}>Save</a>',
    ].join('\n')
    expect(lines(`${HOOK}x`, source, 'blob-download')).toEqual([4, 5])
  })

  it('leaves previews, signed-URL downloads, the helper and tests alone', () => {
    const preview = 'const src = URL.createObjectURL(file)\nconst img = <img src={src} />'
    expect(hits(`${HOOK}x`, preview, 'blob-download')).toEqual([])
    const signed =
      "// not a URL.createObjectURL download\nconst a = document.createElement('a')\na.download = name"
    expect(hits(HOOK, signed, 'blob-download')).toEqual([])
    const saved = 'const url = URL.createObjectURL(blob)\nanchor.download = fileName'
    expect(hits('apps/sim/lib/uploads/client/download.ts', saved, 'blob-download')).toEqual([])
    expect(hits('apps/sim/lib/x/export.test.ts', saved, 'blob-download')).toEqual([])
  })
})

describe('legacy-field', () => {
  const source = "import { ChipInput, Combobox, Input, Textarea } from '@sim/emcn'"

  it('flags the legacy fields outside the canvas, in the app and the shells', () => {
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/settings/components/general/general.tsx',
      'apps/sim/ee/sso/components/sso-settings.tsx',
      'apps/extension/src/sidepanel.tsx',
    ]) {
      expect(hits(file, source, 'legacy-field')).toEqual(['Combobox', 'Input', 'Textarea'])
    }
  })

  it('leaves the canvas, its preview, other packages and same-named imports alone', () => {
    for (const file of [
      'apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/variables/variables.tsx',
      'apps/sim/app/workspace/[workspaceId]/w/components/preview/components/preview-editor/preview-editor.tsx',
    ]) {
      expect(hits(file, source, 'legacy-field')).toEqual([])
    }
    expect(
      hits(
        'apps/sim/components/ui/field.tsx',
        "import { Input } from '@/components/ui/input'\nimport { ChipInput } from '@sim/emcn'",
        'legacy-field'
      )
    ).toEqual([])
  })
})

describe('auth-ui-alias', () => {
  it('flags an auth part bound under another name, anywhere', () => {
    const source = "import { AuthButton as Chip, AuthLinkButton, cn } from '@sim/auth-ui'"
    expect(hits('apps/sim/app/unsubscribe/unsubscribe.tsx', source, 'auth-ui-alias')).toEqual([
      'AuthButton as Chip',
    ])
    expect(hits('apps/desktop/src/renderer/offline/index.tsx', source, 'auth-ui-alias')).toEqual([
      'AuthButton as Chip',
    ])
  })

  it('leaves own names, namespaces and other packages alone', () => {
    const source = [
      "import { AuthButton, AuthLabel } from '@sim/auth-ui'",
      "import * as Auth from '@sim/auth-ui'",
      "import { Chip as EmcnChip } from '@sim/emcn'",
    ].join('\n')
    expect(hits('apps/sim/app/unsubscribe/unsubscribe.tsx', source, 'auth-ui-alias')).toEqual([])
  })
})

describe('ui-copy product wording', () => {
  const COMPONENT = 'apps/sim/components/ui/notice.tsx'

  it('flags exclamation marks, successfully, Are you sure, Go back, See and Delete selected', () => {
    const source = [
      "toast.success('Saved!')",
      'toast.success(`Successfully saved ${name}`)',
      "const a = <ChipModal title='Delete selected' />",
      "const b = <Chip aria-label='Go back' />",
      "const c = { label: 'See all', onSelect: open }",
      'const d = <p>Are you sure you want to leave</p>',
      "const e = <Chip label='Welcome!' />",
      'const f = <DropdownMenuItem onSelect={open}>See details</DropdownMenuItem>',
      'const g = <Chip leftIcon={Plus}>Create new table</Chip>',
    ].join('\n')
    expect(lines(COMPONENT, source, 'ui-copy')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('leaves the documented forms, code, and email templates alone', () => {
    const source = [
      "toast.success('Workflow saved')",
      "const a = <ChipModal title='Delete 3 tables' />",
      "const b = <Chip aria-label='Back' />",
      "const c = { label: 'View all', onSelect: open }",
      'const d = <p>{count !== 1 ? "items" : "item"}</p>',
      'const e = <Info>See the setup guide for scopes</Info>',
    ].join('\n')
    expect(hits(COMPONENT, source, 'ui-copy')).toEqual([])
    expect(
      hits(
        'apps/sim/components/emails/welcome.tsx',
        'const a = <Text>Welcome aboard!</Text>',
        'ui-copy'
      )
    ).toEqual([])
  })
})

describe('baseline ratchet', () => {
  const EMPTY: CurrentCounts = {
    'relative-import': {},
    'text-size-literal': {},
    'static-inline-style': {},
    'api-db-import': {},
    'bare-route-handler': {},
    'log-message-tag': {},
    'lru-cache-ceiling': {},
    'v2-raw-response': {},
    'non-barrel-reexport': {},
    'route-audit': {},
    'workspace-query-fanout': {},
    'inline-props': {},
    'ascii-ellipsis': {},
    'raw-colour': {},
    'size-shorthand': {},
    'overlay-z-index': {},
    'native-title': {},
    'icon-only-label': {},
    'toast-error-helper': {},
    'ui-copy': {},
    'clipboard-direct': {},
    'hover-reveal': {},
    'hover-scale': {},
    'arbitrary-radius-shadow': {},
    'checkbox-row': {},
    'menu-width': {},
    'info-hint': {},
    'locale-format': {},
    'native-dialog': {},
    'loading-state': {},
    'modal-error': {},
    'chip-chrome': {},
    'native-control': {},
    'hover-open': {},
    'action-icon': {},
    'destructive-item': {},
    'subview-key-literal': {},
    'blob-download': {},
    'legacy-field': {},
    'auth-ui-alias': {},
  }
  const counts = (partial: Partial<CurrentCounts>): CurrentCounts => ({ ...EMPTY, ...partial })
  const BASELINE: Baseline = { ...EMPTY, 'relative-import': { 'a.ts': 2, 'b.ts': 1 } }

  it('fails a file whose count rises, or that gains its first hit', () => {
    const current = counts({ 'relative-import': { 'a.ts': 3, 'b.ts': 1, 'c.ts': 1 } })
    expect(compareToBaseline(BASELINE, current).raised).toEqual([
      { rule: 'relative-import', file: 'a.ts', count: 3, allowed: 2 },
      { rule: 'relative-import', file: 'c.ts', count: 1, allowed: 0 },
    ])
  })

  it('fails a count that dropped, so the fix is locked in', () => {
    const current = counts({ 'relative-import': { 'a.ts': 1 } })
    expect(compareToBaseline(BASELINE, current)).toEqual({
      raised: [],
      dropped: [
        { rule: 'relative-import', file: 'a.ts', count: 1, allowed: 2 },
        { rule: 'relative-import', file: 'b.ts', count: 0, allowed: 1 },
      ],
    })
  })

  it('passes when counts match the baseline exactly', () => {
    const current = counts({ 'relative-import': { 'a.ts': 2, 'b.ts': 1 } })
    expect(compareToBaseline(BASELINE, current)).toEqual({ raised: [], dropped: [] })
  })

  it('shrinks on update, dropping fixed files', () => {
    const result = nextBaseline(BASELINE, counts({ 'relative-import': { 'a.ts': 1 } }))
    expect(result).toEqual({ baseline: { ...EMPTY, 'relative-import': { 'a.ts': 1 } } })
  })

  it('refuses to raise a count on update, even while another file shrinks', () => {
    const result = nextBaseline(BASELINE, counts({ 'relative-import': { 'a.ts': 1, 'b.ts': 2 } }))
    expect(result).toEqual({
      errors: ['refused to raise relative-import b.ts: 2 (baseline 1); fix it instead'],
    })
  })

  it('admits an untracked rule once with --init-rule, and only that rule', () => {
    const { 'bare-route-handler': _untracked, ...untracked } = BASELINE
    const current = counts({
      'relative-import': { 'a.ts': 3 },
      'bare-route-handler': { 'route.ts': 2 },
    })
    expect(nextBaseline(untracked, current, ['bare-route-handler'])).toEqual({
      errors: ['refused to raise relative-import a.ts: 3 (baseline 2); fix it instead'],
    })
    const clean = counts({
      'relative-import': BASELINE['relative-import'],
      'bare-route-handler': { 'route.ts': 2 },
    })
    expect(nextBaseline(untracked, clean, ['bare-route-handler'])).toEqual({
      baseline: { ...BASELINE, 'bare-route-handler': { 'route.ts': 2 } },
    })
  })

  it('refuses --init-rule for a rule the baseline already tracks, even when its debt is zero', () => {
    const current = counts({ 'bare-route-handler': { 'route.ts': 1 } })
    expect(nextBaseline(BASELINE, current, ['bare-route-handler'])).toEqual({
      errors: [
        '--init-rule bare-route-handler: the baseline already tracks this rule, so its debt can only shrink. Fix the new hits instead.',
      ],
    })
  })

  it('refuses an untracked rule with hits unless --init-rule names it', () => {
    const { 'static-inline-style': _untracked, ...untracked } = BASELINE
    const current = counts({
      'relative-import': BASELINE['relative-import'],
      'static-inline-style': { 'a.tsx': 1 },
    })
    expect(nextBaseline(untracked, current)).toEqual({
      errors: [
        'static-inline-style is not in the baseline. Admit its existing hits once with --update --init-rule static-inline-style.',
      ],
    })
  })

  it('admits several untracked rules at once when --init-rule is repeated', () => {
    const { 'bare-route-handler': _a, 'static-inline-style': _b, ...untracked } = BASELINE
    const current = counts({
      'relative-import': BASELINE['relative-import'],
      'bare-route-handler': { 'route.ts': 2 },
      'static-inline-style': { 'a.tsx': 1 },
    })
    expect(nextBaseline(untracked, current, ['bare-route-handler', 'static-inline-style'])).toEqual(
      {
        baseline: {
          ...BASELINE,
          'bare-route-handler': { 'route.ts': 2 },
          'static-inline-style': { 'a.tsx': 1 },
        },
      }
    )
  })

  it('rejects an --init-rule that names no rule, listing the rules it knows', () => {
    const result = nextBaseline(BASELINE, EMPTY, ['no-such-rule'])
    expect(result).toEqual({
      errors: [expect.stringMatching(/^--init-rule no-such-rule: not a rule in this script \(/)],
    })
    const [error] = 'errors' in result ? result.errors : []
    for (const rule of Object.keys(EMPTY)) expect(error).toContain(rule)
  })
})
