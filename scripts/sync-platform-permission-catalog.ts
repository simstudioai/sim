import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { projectPermissionGroupCatalog } from '../apps/sim/ee/access-control/lib/editor-catalog-projection'
import { getAccessControlBlockUniverse } from '../apps/sim/ee/access-control/lib/editor-registry'
import { formatGeneratedSource } from './format-generated-source'

/** Generate the static example with the same projection as the live permission-group editor. */
const file = resolve(
  import.meta.dir,
  '../apps/sim/app/(product)/_fixtures/settings/permission-catalog.generated.json'
)
const catalog = projectPermissionGroupCatalog(getAccessControlBlockUniverse())
const output = formatGeneratedSource(JSON.stringify(catalog), file, resolve(import.meta.dir, '..'))
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== output) {
    console.error(
      '✗ apps/sim/app/(product)/_fixtures/settings/permission-catalog.generated.json is stale: run `bun run scripts/sync-platform-permission-catalog.ts`'
    )
    process.exit(1)
  }
  console.log('✓ Platform permission catalog is current')
} else {
  writeFileSync(file, output)
}
