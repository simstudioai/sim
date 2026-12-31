/**
 * Builds the recorder host: the desktop app's own meeting recorder, as a program Node can run.
 * Only what hears the meeting and what is Electron's are stood in for.
 *
 *   bun e2e/recorder-host/build.ts <outfile>
 */
import { join } from 'node:path'
import { build } from 'esbuild'

const [outfile] = process.argv.slice(2)
if (!outfile) throw new Error('Say where to write the recorder host')

const HERE = import.meta.dirname

await build({
  entryPoints: [join(HERE, 'host.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  tsconfig: join(HERE, '..', '..', 'tsconfig.json'),
  logLevel: 'error',
  plugins: [
    {
      name: 'stand-ins',
      setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({ path: join(HERE, 'electron.cjs') }))
        builder.onResolve({ filter: /^@\/main\/meetings\/capture-window$/ }, () => ({
          path: join(HERE, 'capture-window.ts'),
        }))
      },
    },
  ],
})
