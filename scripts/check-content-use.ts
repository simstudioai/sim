#!/usr/bin/env bun
/**
 * Keeps `last_used_at` on knowledge base documents and workspace files honest as tools are added.
 * A knowledge or file tool that returns their content must record it (`recordContentUse` in
 * `apps/sim/lib/content-use/record.ts`), and one that does not must say so, so every such tool
 * declares `contentUse: 'records' | 'none'` (`apps/sim/lib/content-use/declaration.ts`). This audit
 * fails when a registered `knowledge_*` or `file_*` tool declares neither.
 *
 * Other tools need no declaration: a tool that reads a stored workspace file or knowledge base
 * original records it implicitly through `downloadFileFromStorage` and the presigned-URL helpers.
 *
 * Usage: bun run check:content-use
 */
import { compareStrings } from '@sim/utils/string'
import type { ExecutableToolConfig } from '../apps/sim/tools/types'

/** Tool ids that name a knowledge base or workspace file tool. */
const CONTENT_TOOL_ID = /^(knowledge|file)_/

/** Every registered knowledge or file tool that does not declare whether it records use. */
export function findUndeclaredContentUse(tools: Record<string, ExecutableToolConfig>): string[] {
  return Object.entries(tools)
    .filter(([toolId, tool]) => CONTENT_TOOL_ID.test(toolId) && tool.contentUse === undefined)
    .map(([toolId]) => toolId)
    .sort(compareStrings)
}

async function main() {
  const { tools } = await import('../apps/sim/tools/registry')
  const undeclared = findUndeclaredContentUse(tools)
  if (undeclared.length === 0) {
    console.log('✓ check-content-use: every knowledge and file tool declares content use')
    return
  }

  console.error('✗ check-content-use\n')
  for (const toolId of undeclared) console.error(`    ${toolId} — declares no contentUse`)
  console.error(
    "\n  Declare contentUse: 'records' when the tool returns document or file content, and record\n" +
      "  it with recordContentUse (apps/sim/lib/content-use/record.ts); 'none' when it returns only\n" +
      '  listings, metadata or names, or writes.\n'
  )
  process.exit(1)
}

if (import.meta.main) await main()
