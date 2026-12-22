import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createLogger } from '@sim/logger'
import { build, type BuildOptions } from 'esbuild'
import postcss from 'postcss'
import loadPostcssConfig from 'postcss-load-config'
import { identityForOrigin } from './channels'

const logger = createLogger('DesktopBuild')

const watch = process.argv.includes('--watch')

// Optional build-time default server origin (pre-release shares pointed at a
// non-prod environment): SIM_DESKTOP_DEFAULT_ORIGIN=https://www.dev.sim.ai.
// Baked into the bundle so it applies to fresh installs with no settings —
// unlike the SIM_DESKTOP_ORIGIN env var, which only affects terminal-launched
// processes. Official builds leave it unset (default https://www.sim.ai).
const bakedDefaultOrigin = process.env.SIM_DESKTOP_DEFAULT_ORIGIN ?? ''
if (
  bakedDefaultOrigin &&
  !/^https:\/\/[^\s/]+$/.test(bakedDefaultOrigin) &&
  !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(bakedDefaultOrigin)
) {
  logger.error('SIM_DESKTOP_DEFAULT_ORIGIN must be a bare https origin or http://localhost', {
    origin: bakedDefaultOrigin,
  })
  process.exit(1)
}
if (bakedDefaultOrigin) {
  logger.info('Baking default server origin', { origin: bakedDefaultOrigin })
}

const identity = identityForOrigin(bakedDefaultOrigin)
const generatedIcon = 'build/generated-icon.icon'
rmSync(generatedIcon, { force: true, recursive: true })
cpSync(identity.icon, generatedIcon, { recursive: true })
cpSync(identity.windowsIcon, 'build/generated-icon.ico')
logger.info('Selecting desktop icon', { icon: identity.icon, windowsIcon: identity.windowsIcon })

const common = {
  bundle: true,
  platform: 'node' as const,
  format: 'cjs' as const,
  target: 'node22',
  sourcemap: true,
  // node-pty resolves a prebuilt .node binary at runtime, so it must stay
  // external and be loaded from node_modules rather than inlined here.
  external: ['electron', '@lydell/node-pty'],
  tsconfig: 'tsconfig.json',
  logLevel: 'info' as const,
  define: {
    'process.env.SIM_DESKTOP_DEFAULT_ORIGIN': JSON.stringify(bakedDefaultOrigin),
  },
}

/** The preloads of the small windows beside the main one. */
const windowPreloads: BuildOptions = {
  ...common,
  entryPoints: {
    'recorder-preload': 'src/preload/recorder.ts',
    'agent-cursor-preload': 'src/preload/agent-cursor.ts',
    'meeting-pill-preload': 'src/preload/meeting-pill.ts',
    'meeting-window-preload': 'src/preload/meeting-window.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
}

/** Bundles the shared EMCN components and app tokens for offline shell use. */
const renderer: BuildOptions = {
  entryPoints: {
    server: 'src/renderer/server/index.tsx',
    offline: 'src/renderer/offline/index.tsx',
    dialog: 'src/renderer/dialog/index.tsx',
    'credential-picker': 'src/renderer/credential-picker/index.tsx',
    'meeting-pill': 'src/renderer/meeting-pill/index.tsx',
    recorder: 'src/renderer/recorder/index.ts',
    'recorder-worklet': 'src/renderer/recorder/worklet.ts',
  },
  outdir: 'dist/renderer',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'chrome146',
  minify: true,
  tsconfig: 'tsconfig.json',
  external: ['*.woff2'],
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  loader: { '.module.css': 'local-css' },
  plugins: [
    {
      name: 'desktop-tailwind',
      setup(builder) {
        builder.onLoad({ filter: /(?:shell|utilities|styles\.module)\.css$/ }, async ({ path }) => {
          const config = await loadPostcssConfig({}, resolve('../sim'))
          const result = await postcss(config.plugins).process(readFileSync(path, 'utf8'), {
            from: path,
          })
          return {
            contents: result.css.replace(
              /url\(["']?\.\/assets\/(geist[^)"']+)["']?\)/g,
              'url(./$1)'
            ),
            loader: path.endsWith('.module.css') ? 'local-css' : 'css',
            resolveDir: dirname(path),
            watchFiles: result.messages.flatMap((message) =>
              message.type === 'dependency' ? [message.file as string] : []
            ),
          }
        })
      },
    },
  ],
}

async function run(): Promise<void> {
  execFileSync(process.execPath, ['run', 'scripts/build-native.ts', '--computer-use'], {
    stdio: 'inherit',
  })
  mkdirSync('dist/renderer', { recursive: true })
  // One Geist build app-wide: the emcn copy, served under the names the auth-ui CSS references.
  for (const [source, served] of [
    ['geist.woff2', 'geist-variable.woff2'],
    ['geist-mono.woff2', 'geist-mono-variable.woff2'],
  ]) {
    cpSync(resolve('../../packages/emcn/src/fonts', source), join('dist/renderer', served))
  }
  if (watch) {
    const { context } = await import('esbuild')
    const rendererCtx = await context(renderer)
    const shellPreloadCtx = await context({
      ...common,
      entryPoints: ['src/preload/shell.ts'],
      outfile: 'dist/shell-preload.cjs',
    })
    const credentialPickerPreloadCtx = await context({
      ...common,
      entryPoints: ['src/preload/credential-picker.ts'],
      outfile: 'dist/credential-picker-preload.cjs',
    })
    const windowPreloadsCtx = await context(windowPreloads)
    const mainCtx = await context({
      ...common,
      entryPoints: ['src/main/index.ts'],
      outfile: 'dist/main.cjs',
    })
    const preloadCtx = await context({
      ...common,
      entryPoints: ['src/preload/index.ts'],
      outfile: 'dist/preload.cjs',
    })
    // Separate from the main-window preload: this one is injected into
    // untrusted pages in the built-in browser and must stay minimal.
    const browserPreloadCtx = await context({
      ...common,
      entryPoints: ['src/preload/browser/index.ts'],
      outfile: 'dist/browser-preload.cjs',
    })
    await Promise.all([
      mainCtx.watch(),
      preloadCtx.watch(),
      browserPreloadCtx.watch(),
      rendererCtx.watch(),
      shellPreloadCtx.watch(),
      credentialPickerPreloadCtx.watch(),
      windowPreloadsCtx.watch(),
    ])
    return
  }
  await Promise.all([
    build(renderer),
    build({
      ...common,
      entryPoints: ['src/preload/credential-picker.ts'],
      outfile: 'dist/credential-picker-preload.cjs',
    }),
    build(windowPreloads),
    build({ ...common, entryPoints: ['src/preload/shell.ts'], outfile: 'dist/shell-preload.cjs' }),
    build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs' }),
    build({ ...common, entryPoints: ['src/preload/index.ts'], outfile: 'dist/preload.cjs' }),
    build({
      ...common,
      entryPoints: ['src/preload/browser/index.ts'],
      outfile: 'dist/browser-preload.cjs',
    }),
  ])
}

run().catch((error) => {
  logger.error('Desktop build failed', { error })
  process.exit(1)
})
