#!/usr/bin/env bun
/**
 * Keeps the CI planner's audit-only classification sound where the planner cannot look.
 *
 * The planner skips application suites for a change confined to files only audits and the root
 * script tests read (`scripts/audit-inputs.ts`). It checks every reference it can see, but its
 * sparse checkout holds only root files, `scripts/`, `.github/`, and package manifests. An import
 * or spawn of one of those files from `apps/`, `packages/`, or anywhere else would make an
 * application suite depend on it, and the planner would under-run that suite. This audit runs on
 * every pull request whatever the plan, so such a reference fails before it merges.
 *
 * Fix by moving the shared code out of the audit into a module the application owns, or by
 * removing the reference. Run: `bun run check:ci-audit-inputs`
 */
import path from 'node:path'
import { unseenReferences } from './audit-inputs'

const references = unseenReferences(path.resolve(import.meta.dir, '..'))
if (references.length > 0) {
  console.error('Files outside the CI planner’s view reference audit-only inputs:')
  for (const reference of references) console.error(`  ${reference}`)
  process.exit(1)
}
console.log('No file outside the CI planner’s view references an audit-only input.')
