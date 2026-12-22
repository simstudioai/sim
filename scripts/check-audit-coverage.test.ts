import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  auditActions,
  auditRoutes,
  auditUseCases,
  constantDrift,
  isWriteOperation,
  parseConstants,
} from './check-audit-coverage'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'audit-coverage-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

/** Writes the modules and returns their paths, keyed by name. */
function modules(sources: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(sources).map(([name, source]) => {
      const file = path.join(directory, `${name}.ts`)
      writeFileSync(file, source)
      return [name, file]
    })
  )
}

function unaudited(sources: Record<string, string>): string[] {
  return auditUseCases([modules(sources).cases]).findings.map(({ key }) => key)
}

const OPERATIONS = `
function writeOperation(id, role = 'write') {
  return defineWorkspaceOperation({ id, minimumRole: role, oauthScope: 'api:write' })
}
function accessOperation(id, access) {
  return defineThing({ id, oauthScope: access === 'read' ? 'api:read' : 'api:write' })
}
export const operations = {
  remove: writeOperation('things.remove'),
  list: accessOperation('things.list', 'read'),
  rename: accessOperation('things.rename', 'write'),
  // audit-exempt: a draft only its author sees
  draft: writeOperation('things.draft'),
  // audit-exempt:
  blank: writeOperation('things.blank'),
}
`

describe('auditUseCases', () => {
  it('reports a write operation read through a factory and an import, and not a read', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        cases: `import { operations } from './operations'
          export const remove = defineAuthorizedWorkspaceUseCase({ operation: operations.remove, execute() {} })
          export const list = defineAuthorizedWorkspaceUseCase({ operation: operations.list, execute() {} })
          export const rename = defineAuthorizedWorkspaceUseCase({ operation: operations.rename, execute() {} })`,
      })
    ).toEqual(['things.remove remove', 'things.rename rename'])
  })

  it('does not take the factory, a sibling, or an incidental entry for a record of the change', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        factory: `import { recordAudit } from '@sim/audit'
          export function defineAuthorizedWorkspaceUseCase(definition) { recordAudit(definition) }`,
        cases: `import { AuditAction, recordAudit } from '@sim/audit'
          import { defineAuthorizedWorkspaceUseCase } from './factory'
          import { operations } from './operations'
          function useCredential() { recordAudit({ action: AuditAction.CREDENTIAL_ACCESSED }) }
          export const audited = defineAuthorizedWorkspaceUseCase({ operation: operations.remove, projectAudit() {} })
          export const remove = defineAuthorizedWorkspaceUseCase({ operation: operations.remove, execute() { useCredential() } })`,
      })
    ).toEqual(['things.remove remove'])
  })

  it('follows a record call through another module', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        store: `import { AuditAction, recordAudit } from '@sim/audit'
          export function removeThing() { recordAudit({ action: AuditAction.FILE_DELETED }) }`,
        cases: `import { operations } from './operations'
          import { removeThing } from './store'
          export const remove = defineAuthorizedWorkspaceUseCase({ operation: operations.remove, execute: () => removeThing() })`,
      })
    ).toEqual([])
  })

  it('follows a record call through a module loaded on demand', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        store: `import { AuditAction, recordAudit } from '@sim/audit'
          export function removeThing() { recordAudit({ action: AuditAction.FILE_DELETED }) }`,
        cases: `import { operations } from './operations'
          export const remove = defineAuthorizedWorkspaceUseCase({
            operation: operations.remove,
            async execute() {
              const { removeThing: deleteThing } = await import('./store')
              deleteThing()
            },
          })`,
      })
    ).toEqual([])
  })

  it('follows neither of two functions that load the same name from different modules', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        audited: `import { AuditAction, recordAudit } from '@sim/audit'
          export function run() { recordAudit({ action: AuditAction.FILE_DELETED }) }`,
        silent: `export function run() {}`,
        cases: `import { operations } from './operations'
          export const remove = defineAuthorizedWorkspaceUseCase({
            operation: operations.remove,
            async execute() {
              const { run } = await import('./audited')
              run()
            },
          })
          export const rename = defineAuthorizedWorkspaceUseCase({
            operation: operations.rename,
            async execute() {
              const { run } = await import('./silent')
              run()
            },
          })`,
      })
    ).toEqual(expect.arrayContaining([expect.stringContaining('things.rename')]))
  })

  it('checks each use case a local wrapper builds', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        cases: `import { operations } from './operations'
          function wrapped(operation, execute) {
            return defineAdminUseCase(operation, async ({ input }) => execute(input))
          }
          export const list = wrapped(operations.list, () => {})
          export const remove = wrapped(operations.remove, () => {})`,
      })
    ).toEqual(['things.remove remove'])
  })

  it('accepts an exemption only with a reason, and only for the operation it sits above', () => {
    expect(
      unaudited({
        operations: OPERATIONS,
        cases: `import { operations } from './operations'
          export const draft = defineAuthorizedWorkspaceUseCase({ operation: operations.draft })
          export const blank = defineAuthorizedWorkspaceUseCase({ operation: operations.blank })
          export const remove = defineAuthorizedWorkspaceUseCase({ operation: operations.remove })`,
      })
    ).toEqual(['things.blank blank', 'things.remove remove'])
  })

  it('reports an operation it cannot read instead of passing it', () => {
    expect(
      unaudited({
        cases: 'export const lost = defineAuthorizedWorkspaceUseCase({ operation: pick() })',
      })
    ).toEqual(['unreadable lost'])
  })
})

describe('auditRoutes', () => {
  it('reports a mutating export that neither records nor enters a use case', () => {
    const files = modules({
      operations: OPERATIONS,
      cases: `import { operations } from './operations'
        export const remove = defineAuthorizedWorkspaceUseCase({ operation: operations.remove })`,
      governed: `import { remove } from './cases'
        export const GET = withRouteHandler(async () => db.select())
        export const DELETE = defineInternalJsonRoute({ useCase: remove })`,
      bare: `async function save() { await db.update() }
        export const PUT = withRouteHandler(async () => save())
        // audit-exempt: marks a notification as read
        export const POST = withRouteHandler(async () => save())`,
    })
    const { findings, mutations } = auditRoutes([files.governed, files.bare])
    expect(mutations).toBe(3)
    expect(findings.map(({ key }) => key.split(' ')[0])).toEqual(['PUT'])
  })
})

describe('isWriteOperation', () => {
  it('lets a declared effect outrank the role and the id', () => {
    expect(isWriteOperation({ id: 'chats.read', mutates: ['true'], minimumRole: ['read'] })).toBe(
      true
    )
    expect(isWriteOperation({ id: 'keys.rotate', access: ['read'], minimumRole: ['admin'] })).toBe(
      false
    )
  })

  it('treats an operation that declares no effect as a write unless its id reads', () => {
    expect(isWriteOperation({ id: 'keys.rotate', minimumRole: ['admin'] })).toBe(true)
    expect(isWriteOperation({ id: 'keys.list', minimumRole: ['admin'] })).toBe(false)
  })
})

describe('action constants', () => {
  it('reports unrecorded, revived, and unknown retired actions', () => {
    const messages = auditActions(['LIVE', 'SILENT', 'GONE'], new Set(['LIVE', 'GONE']), [
      'GONE',
      'TYPO',
    ])
    expect(messages).toHaveLength(3)
    expect(messages[0]).toContain('SILENT is recorded nowhere')
    expect(messages[1]).toContain('GONE is recorded but listed as retired')
    expect(messages[2]).toContain('TYPO')
  })

  it('reports missing, changed, and extra entries of a copy', () => {
    const real = parseConstants(`export const A = { X: 'x', /** y */ Y: 'y' } as const`, 'A')
    const copy = parseConstants(`const A = { Y: 'why', Z: 'z' } as const`, 'A')
    expect(constantDrift(real, copy)).toEqual([
      "X is missing: add `X: 'x'`",
      "Y must be 'y'",
      'Z does not exist',
    ])
  })
})
