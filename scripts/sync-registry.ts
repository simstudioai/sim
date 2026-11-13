import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { registryMirror } from './registry-mirror'

/** Writes the registry's numeric mirror (`@sim/emcn/registry`) from `system.css`. */
const styles = path.resolve(import.meta.dirname, '../packages/emcn/src/styles')
writeFileSync(
  path.join(styles, 'registry.ts'),
  registryMirror(readFileSync(path.join(styles, 'system.css'), 'utf8'))
)
console.log('Wrote packages/emcn/src/styles/registry.ts')
