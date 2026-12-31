import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  auditModules,
  auditSubjectRequirements,
  namedOperations,
} from './check-actorless-executor-operations'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'actorless-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Writes the modules, keyed by their path under the root, and returns their absolute paths. */
function write(sources: Record<string, string>): string[] {
  return Object.entries(sources).map(([name, source]) => {
    const file = path.join(root, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, source)
    return file
  })
}

describe('operation policy reading', () => {
  it.each([
    [
      'an inline policy in a namespace',
      `export const operations = {
        target: defineWorkspaceOperation({ id: 'target', principalKinds: ['delegated'], delegatedServices: SERVICES }),
      } as const`,
    ],
    [
      'a standalone const',
      `export const target = defineOrganizationOperation({
        id: 'target', principalKinds: ['organization_delegated'], delegatedServices: SERVICES,
      })`,
    ],
    [
      'a spread policy',
      `const READER = { principalKinds: ['delegated'], delegatedServices: SERVICES } as const
      export const target = defineWorkspaceOperation({ id: 'target', ...READER })`,
    ],
    [
      'a same-file factory',
      `function toolOperation<const Id extends string>(id: Id) {
        return defineWorkspaceOperation({ id, principalKinds: ['delegated'], delegatedServices: SERVICES })
      }
      export const operations = { target: toolOperation('target') }`,
    ],
    [
      'a definer that takes the services under another name',
      `function defineScopedOperation(operation, options) {
        const organizationOperation = defineOrganizationOperation({
          id: operation.id, delegatedServices: options.organizationDelegatedServices,
        })
        return Object.freeze({ ...operation, organizationOperation })
      }
      export const operations = {
        target: defineScopedOperation(
          defineWorkspaceOperation({ id: 'target', principalKinds: ['session'] }),
          { organizationDelegatedServices: SERVICES }
        ),
      }`,
    ],
    [
      'a nested namespace',
      `export const operations = {
        rows: { target: defineWorkspaceOperation({ id: 'target', capability: 'none', delegatedServices: SERVICES }) },
      }`,
    ],
  ])('reads whether %s admits the executor', (_form, source) => {
    const [admitting, refusing] = write({
      'admitting.ts': source.replace('SERVICES', "['copilot', 'executor']"),
      'refusing.ts': source.replace('SERVICES', "['copilot']"),
    })

    expect(namedOperations(admitting, { references: true })).toEqual([
      { id: 'target', executor: true },
    ])
    expect(namedOperations(refusing, { references: true })).toEqual([
      { id: 'target', executor: false },
    ])
  })
})

describe('module audit', () => {
  const OPERATIONS = `import { EXECUTOR_POLICY } from './policies'
    export const listMine = defineOrganizationOperation({ id: 'things.list_mine', ...EXECUTOR_POLICY })
    export const readMine = defineOrganizationOperation({ id: 'things.read_mine', principalKinds: ['session'] })`
  const POLICIES = `export const EXECUTOR_POLICY = {
    principalKinds: ['organization_delegated'], delegatedServices: ['copilot', 'executor'],
  } as const`
  const useCase = (
    operation: string
  ) => `import { ${operation} } from '../../lib/things/application/chat'
    export const run = defineAuthorizedOrganizationUseCase({
      operation: ${operation},
      async execute({ principal }) {
        return requirePrincipalSubjectUserId(principal)
      },
    })`

  it('reports a use case bound to an operation declared outside operations.ts, in another feature', () => {
    const files = write({
      'lib/things/application/policies.ts': POLICIES,
      'lib/things/application/chat.ts': OPERATIONS,
      'ee/feature/list.ts': useCase('listMine'),
      'ee/feature/read.ts': useCase('readMine'),
    })

    expect(auditModules(files, root).findings).toEqual([
      {
        file: 'ee/feature/list.ts',
        line: 5,
        reason: 'unannotated',
        reachability: 'declared-operation',
        operations: ['things.list_mine'],
      },
    ])
  })

  it.each([
    ['options', "options?.services ?? ['copilot']", "{ services: ['copilot', 'executor'] }"],
    ['services', "services ?? ['copilot']", "['copilot', 'executor']"],
  ])('reads the services a call passes its definer as `%s`', (parameter, services, argument) => {
    const files = write({
      'lib/things/application/operations.ts': `function defineScopedOperation(operation, ${parameter}) {
          const organizationOperation = defineOrganizationOperation({
            id: operation.id,
            capability: 'none',
            delegatedServices: ${services},
          })
          return Object.freeze({ ...operation, organizationOperation })
        }
        const scoped = {
          closed: defineScopedOperation(defineWorkspaceOperation({ id: 'things.closed', capability: 'none' })),
          open: defineScopedOperation(
            defineWorkspaceOperation({ id: 'things.open', capability: 'none' }),
            ${argument}
          ),
        }
        export const closedForm = scoped.closed.organizationOperation
        export const openForm = scoped.open.organizationOperation`,
      'ee/feature/closed.ts': useCase('closedForm').replace('chat', 'operations'),
      'ee/feature/open.ts': useCase('openForm').replace('chat', 'operations'),
    })

    expect(auditModules(files, root).findings).toMatchObject([
      { file: 'ee/feature/open.ts', operations: ['things.open'] },
    ])
  })

  it('keeps the executor when only the first of two forms sharing an id admits it', () => {
    const [file] = write({
      'forms.ts': `export const run = defineWorkspaceOperation({ id: 'things.run', capability: 'none', delegatedServices: ['executor'] })
        export const copilot = defineWorkspaceOperation({ id: 'things.run', capability: 'none', delegatedServices: ['copilot'] })`,
    })

    expect(namedOperations(file, { references: true })).toEqual([
      { id: 'things.run', executor: true },
    ])
  })

  it('does not take an operation named only in a type for one the module runs', () => {
    const files = write({
      'lib/things/application/policies.ts': POLICIES,
      'lib/things/application/chat.ts': OPERATIONS,
      'ee/feature/read.ts': useCase('readMine').replace(
        'import {',
        `import type { Input } from './input'
        import { listMine } from '../../lib/things/application/chat'
        export type Sibling = Input<typeof listMine>
        import {`
      ),
    })

    expect(auditModules(files, root).findings).toEqual([])
  })

  it('reports a use case whose operation it cannot read', () => {
    const files = write({
      'ee/feature/list.ts': `import * as things from '../../lib/things/application/chat'
        ${useCase('listMine')
          .replace(/import .*\n/, '')
          .replace('operation: listMine', 'operation: things.listMine')}`,
    })

    expect(auditModules(files, root).findings).toMatchObject([
      { file: 'ee/feature/list.ts', reason: 'unreadable-operation' },
    ])
  })

  it('reports a helper beside a use case that defines its own operation inline', () => {
    const files = write({
      'lib/things/application/run.ts': `export const run = defineAuthorizedWorkspaceUseCase({
        operation: defineWorkspaceOperation({ id: 'things.run', capability: 'none', delegatedServices: ['executor'] }),
        execute: subject,
      })`,
      'lib/things/subject.ts':
        'export const subject = (principal) => requirePrincipalSubjectUserId(principal)',
    })

    expect(auditModules(files, root).findings).toMatchObject([
      { file: 'lib/things/subject.ts', reachability: 'unproven' },
    ])
  })

  it('reports a helper that names no operation only beside an executor-admitting feature', () => {
    const helper = 'export const subject = (principal) => requirePrincipalSubjectUserId(principal)'
    const files = write({
      'lib/things/application/policies.ts': POLICIES,
      'lib/things/application/chat.ts': OPERATIONS,
      'lib/things/live/subject.ts': helper,
      'lib/others/application/chat.ts': `export const read = defineWorkspaceOperation({ id: 'others.read', principalKinds: ['session'] })`,
      'lib/others/live/subject.ts': helper,
    })

    expect(auditModules(files, root).findings).toMatchObject([
      { file: 'lib/things/live/subject.ts', reachability: 'unproven' },
    ])
  })
})

describe('subject requirement audit', () => {
  const call = '    const userId = requirePrincipalSubjectUserId(principal)'

  it('flags an unannotated call', () => {
    expect(auditSubjectRequirements(`function run() {\n${call}\n}`)).toEqual([
      { line: 2, reason: 'unannotated' },
    ])
  })

  it('accepts an annotated call', () => {
    const source = `function run() {\n    // actorless-unsupported: skills belong to a person\n${call}\n}`

    expect(auditSubjectRequirements(source)).toEqual([])
  })

  it('rejects an annotation with no reason', () => {
    const source = `function run() {\n    // actorless-unsupported:\n${call}\n}`

    expect(auditSubjectRequirements(source)).toEqual([{ line: 3, reason: 'empty-reason' }])
  })

  it('ignores an annotation separated from the call by code', () => {
    const source = [
      'function run() {',
      '    // actorless-unsupported: not attached to the call below',
      '    const workspaceId = context.workspaceId',
      call,
      '}',
    ].join('\n')

    expect(auditSubjectRequirements(source)).toEqual([{ line: 4, reason: 'unannotated' }])
  })
})
