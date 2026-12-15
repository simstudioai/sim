import path from 'node:path'
import { INTEGRATION_DOCS_PATHS } from '@sim/deployment-config/integration-docs'
import { isTruthyEnv } from '@sim/utils/coerce'
import { SIM_DOCS_URL, SIM_SITE_URL } from '@sim/utils/site'
import type { NextConfig } from 'next'
import { env } from './lib/core/config/env'
import { isDev } from './lib/core/config/env-flags'
import {
  FILE_DELIVERY_CSP_PATH_PATTERN,
  getChatEmbedCSPPolicy,
  getMainCSPPolicy,
} from './lib/core/security/csp'

/**
 * The value every bundle inlines as `process.env.SIM_PLATFORM_FIXTURES`: `'1'` makes a fixture build,
 * which renders Platform's example data with no sign-in (`app/(product)/_lib/data/mode.ts`).
 * Always a string, since Next inlines an `env` entry only when it is set and an unset one would
 * leave the reads to the server's own environment. A production image never carries example data.
 */
function platformFixturesBuildValue(): '1' | '' {
  if (process.env.SIM_PLATFORM_FIXTURES !== '1') return ''
  if (isTruthyEnv(env.DOCKER_BUILD)) {
    throw new Error(
      'SIM_PLATFORM_FIXTURES=1 builds example data that renders with no sign-in; a production image cannot carry it'
    )
  }
  return '1'
}

const nextConfig: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  /** Inlined into every bundle at build time; a normal build compiles its fixture branches away. */
  env: { SIM_PLATFORM_FIXTURES: platformFixturesBuildValue() },
  // Safe here since this repo's source is already fully public on GitHub -
  // no additional exposure versus Next's default (disabled to avoid leaking
  // source on the client).
  productionBrowserSourceMaps: !isTruthyEnv(env.NEXT_BUILD_SKIP_SOURCE_MAPS),
  turbopack: {
    root: path.join(import.meta.dirname, '../..'),
  },
  images: {
    formats: ['image/avif', 'image/webp'],
    /** Allowed `quality` values for next/image; 75 is the app-wide default. */
    qualities: [75],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'avatars.githubusercontent.com',
      },
      {
        protocol: 'https',
        hostname: 'api.stability.ai',
      },
      // Azure Blob Storage
      {
        protocol: 'https',
        hostname: '*.blob.core.windows.net',
      },
      // AWS S3
      {
        protocol: 'https',
        hostname: '*.s3.amazonaws.com',
      },
      {
        protocol: 'https',
        hostname: '*.s3.*.amazonaws.com',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
    ],
  },
  typescript: {
    ignoreBuildErrors: isTruthyEnv(env.DOCKER_BUILD) || isTruthyEnv(env.NEXT_BUILD_SKIP_TYPE_CHECK),
  },
  output: isTruthyEnv(env.DOCKER_BUILD) ? 'standalone' : undefined,
  serverExternalPackages: [
    '@1password/sdk',
    'ws',
    'isolated-vm',
    '@e2b/code-interpreter',
    'e2b',
    '@daytona/sdk',
    '@kubernetes/client-node',
    '@earendil-works/pi-ai',
    '@earendil-works/pi-coding-agent',
    /**
     * Keep PDF.js and its native canvas implementation intact. The shared server
     * loader initializes canvas primitives before PDF.js evaluates its module.
     */
    'pdfjs-dist',
    '@napi-rs/canvas',
    // The collab-doc seed converter lazily `require`s jsdom for a headless TipTap editor. Keep it
    // external so webpack doesn't try to bundle jsdom's dynamic internal requires.
    'jsdom',
    // The collab-doc converter runs TipTap + Yjs headlessly server-side. Two reasons these must be
    // external (native Node require), not bundled: (1) the server bundler gives bundled TipTap a
    // `window` that does NOT read `globalThis`, so `elementFromString` throws "no window object" even
    // after the converter installs a jsdom window; (2) bundling would load a SECOND copy of `yjs`, so
    // `@tiptap/y-tiptap`'s `item instanceof Y.XmlElement` checks — against the external `yjs` — would
    // fail on nodes the app created with the bundled `yjs` ("Unexpected case"). One external copy fixes
    // both. Server-only — the client editor bundles its own copies for the browser.
    'yjs',
    'y-protocols',
    'lib0',
    '@tiptap/core',
    '@tiptap/pm',
    '@tiptap/markdown',
    '@tiptap/y-tiptap',
    '@tiptap/starter-kit',
    '@tiptap/extension-code',
    '@tiptap/extension-code-block',
    '@tiptap/extension-image',
    '@tiptap/extension-list',
    '@tiptap/extension-paragraph',
    '@tiptap/extension-table',
    '@tiptap/extension-highlight',
  ],
  outputFileTracingIncludes: {
    // The seed, merge, and persist endpoints all lazily `require('jsdom')` (via the collab-doc
    // converter), which is invisible to the standalone file tracer, so force jsdom (and its transitive
    // deps, followed from its static requires) into the trace — otherwise a Docker/standalone build
    // omits it and the endpoint 500s with MODULE_NOT_FOUND. (The Yjs external stack — yjs/lib0/
    // y-protocols — is copied whole in docker/app.Dockerfile: its glob would resolve against apps/sim
    // but those deps hoist to the monorepo root, so a trace include can't reach them.)
    '/api/internal/file-doc/seed': ['./node_modules/jsdom/**/*'],
    '/api/internal/file-doc/merge': ['./node_modules/jsdom/**/*'],
    '/api/internal/file-doc/persist': ['./node_modules/jsdom/**/*'],
    /**
     * No `sharp`/`@img` entries: these globs resolve against apps/sim while both hoist to the
     * monorepo root, so they matched nothing. docker/app.Dockerfile copies them instead.
     */
    '/*': [
      './lib/execution/sandbox/bundles/*.cjs',
      './dist/xlsx-worker.mjs',
      './node_modules/ws/**/*',
      '../../packages/sim-cli/dist/runtime.js',
    ],
  },
  experimental: {
    /**
     * Turbopack's dev filesystem cache stays ON (this is also the Next default
     * since v16.1). It is what makes a dev-server restart cheap: without it every
     * restart recompiles the route graph from scratch.
     *
     * Measured locally on `/workspace/[workspaceId]/w`, n=3 per cell, restarting
     * the dev server between each run:
     *
     *   cache OFF   31.4s / 30.1s / 31.9s   RSS ~9.0-9.8 GB
     *   cache ON     5.7s /  6.1s /  5.7s   RSS ~4.8-5.1 GB
     *
     * 5.4x faster restarts and ~1.9x less memory. Cold compile with an empty
     * cache is unchanged (~32s either way) — the cache only pays back on restart.
     *
     * The cache is unbounded on disk (an abandoned one reached 78 GB here), so
     * `scripts/prune-turbopack-cache.mts` is chained into every `dev` script to cap it.
     * A *corrupted* cache can abort Turbopack outright ("Cache corruption
     * detected: checksum mismatch") rather than falling back — it depends whether
     * the damaged region is read. `bun run dev:clean` and restart is the fix.
     *
     * If you re-measure any of this: `next dev` compiles routes on demand, so
     * startup time means nothing — time the first request to a route, restart the
     * server between runs, and stop it with SIGINT. A `kill -9` mid-write makes
     * Turbopack discard the partially-written cache and rebuild silently, which
     * reads as "the cache does nothing" and is how this flag stayed wrong.
     */
    turbopackFileSystemCacheForDev: true,
    /**
     * Off, explicitly: Next enables it by default, and a CI build compiles code its cache has
     * never seen, so it only pays for writing the cache back (15-37s) on a disk that is discarded.
     */
    turbopackFileSystemCacheForBuild: false,
    /**
     * TypeScript 7 ships no JavaScript compiler API until 7.1, so Next's default
     * checker cannot load it — this shells out to the project-local `tsc` instead.
     * Pinned because the failure mode is not slower type checking but none at all:
     * 16.2.12 skipped the stage silently in 138ms.
     */
    useTypeScriptCli: true,
    preloadEntriesOnStart: false,
    /** The app has several root layouts, so unmatched URLs render `app/global-not-found.tsx`. */
    globalNotFound: true,
    /**
     * Under Turbopack this is not a no-op: the list feeds
     * `side_effect_free_packages` and is force-appended to `transpiledPackages`,
     * which also removes each entry from the server externals set. Entries here
     * must be real barrel packages that are actually imported - a stale entry
     * costs transform work and overrides that package's own `sideEffects`
     * declaration. Never list a package whose entry module does setup: zod's
     * entry installs its English error messages, and listing it left every
     * default message in a production build as "Invalid input".
     */
    optimizePackageImports: [
      'framer-motion',
      '@xyflow/react',
      '@radix-ui/react-dialog',
      '@radix-ui/react-dropdown-menu',
      '@radix-ui/react-popover',
      '@radix-ui/react-select',
      '@radix-ui/react-checkbox',
      '@radix-ui/react-switch',
      '@radix-ui/react-slider',
      'streamdown',
    ],
  },
  ...(isDev && {
    allowedDevOrigins: [
      ...(env.NEXT_PUBLIC_APP_URL
        ? (() => {
            try {
              return [new URL(env.NEXT_PUBLIC_APP_URL).host]
            } catch {
              return []
            }
          })()
        : []),
      'localhost:3000',
      'localhost:3001',
      '127.0.0.1',
      '127.0.0.1:3011',
      '127.0.0.1:3012',
    ],
  }),
  transpilePackages: [
    '@react-email/components',
    '@react-email/render',
    'sim',
    '@t3-oss/env-nextjs',
    '@t3-oss/env-core',
    '@sim/db',
    '@sim/emcn-legacy',
    '@sim/emcn-auth',
    '@sim/workflow-renderer',
  ],
  async headers() {
    return [
      {
        // `/public`-served assets keep their path across deploys (no content
        // hash), so a shorter TTL + revalidation window bounds how long a
        // changed asset can serve stale.
        source:
          '/((?!api/|_next/static/).*\\.(?:svg|jpg|jpeg|png|gif|ico|webp|avif|woff|woff2|ttf|eot))',
        headers: [
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, stale-while-revalidate=604800',
          },
        ],
      },
      {
        source: '/.well-known/:path*',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Access-Control-Allow-Methods', value: 'GET, OPTIONS' },
          { key: 'Access-Control-Allow-Headers', value: 'Content-Type, Accept' },
        ],
      },
      // /api/* CORS is set at runtime in proxy.ts (resolveApiCorsPolicy).
      {
        source: '/api/workflows/:id/execute',
        headers: [
          { key: 'Cross-Origin-Embedder-Policy', value: 'unsafe-none' },
          { key: 'Cross-Origin-Opener-Policy', value: 'unsafe-none' },
        ],
      },
      {
        source: '/api/v2/workflows/:workflowId/execute',
        headers: [
          { key: 'Cross-Origin-Embedder-Policy', value: 'unsafe-none' },
          { key: 'Cross-Origin-Opener-Policy', value: 'unsafe-none' },
        ],
      },
      {
        // Exclude Vercel internal resources and static assets from strict COOP, and Google Drive
        // Picker to prevent 'refused to connect' / slow-load issues.
        // The pages an OAuth popup can land on are excluded too: `same-origin` would disown the
        // popup from its opener, leaving it not reliably script-closable and reporting `closed`
        // for a live window.
        source:
          '/((?!_next|_vercel|api|favicon.ico|workspace|o/|api/tools/drive|oauth-error|oauth/chat-complete).*)',
        headers: [
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin',
          },
        ],
      },
      {
        // COEP stays on by default - a new route is cross-origin isolated unless
        // it is named here. The exemptions are the app surfaces that embed
        // credentialed third parties (Drive Picker, Vercel resources), the
        // enterprise claim and GitHub knowledge setup pages (which kept the
        // exemption the marketing segments they share gave them), and the root
        // path (the trailing `|$`), which serves the public website's HTML.
        source:
          '/((?!_next|_vercel|api|favicon.ico|workspace/.*|o/.*|api/tools/drive|enterprise|knowledge|$).*)',
        headers: [
          {
            key: 'Cross-Origin-Embedder-Policy',
            value: 'credentialless',
          },
        ],
      },
      {
        // For the app surfaces (workspaces and organizations), Google Drive Picker, the OAuth
        // popup pages, and Vercel resources - use permissive policies. The popup pages match
        // their opener's value so the two stay in one browsing-context group.
        source:
          '/(workspace.*|o/.*|api/tools/drive|oauth-error|oauth/chat-complete|_next/.*|_vercel/.*)',
        headers: [
          {
            key: 'Cross-Origin-Embedder-Policy',
            value: 'unsafe-none',
          },
          {
            key: 'Cross-Origin-Opener-Policy',
            value: 'same-origin-allow-popups',
          },
        ],
      },
      // Keeps sourcemap files out of search indexes. This does NOT block
      // access to them - `productionBrowserSourceMaps` is on and the `.map`
      // files ship publicly in the production image; nothing here restricts
      // who can fetch one. The trailing
      // `$` this rule previously ended with is not a regex anchor in Next's
      // `source` matcher (path-to-regexp syntax, not raw regex) - it matched
      // a literal `$` character, so this rule never actually fired against
      // real `.map` URLs. Next already anchors the compiled pattern at both
      // ends, so no trailing anchor is needed here.
      //
      // Also bounds `.map` files to a short, revalidated TTL rather than
      // Next's built-in 1yr immutable default for `_next/static/*` - maps
      // are content-hashed like their JS, so this isn't about staleness,
      // it's so a future decision to stop shipping `productionBrowserSourceMaps`
      // isn't undermined by browsers/edges holding old maps for a year.
      {
        source: '/(.*)\\.map',
        headers: [
          {
            key: 'x-robots-tag',
            value: 'noindex',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=86400, stale-while-revalidate=604800',
          },
        ],
      },
      // Chat pages - allow iframe embedding from any origin
      {
        source: '/chat/:path*',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          // No X-Frame-Options to allow iframe embedding
          {
            key: 'Content-Security-Policy',
            value: getChatEmbedCSPPolicy(),
          },
          // Permissive CORS for chat requests from embedded chats
          { key: 'Cross-Origin-Embedder-Policy', value: 'unsafe-none' },
          { key: 'Cross-Origin-Opener-Policy', value: 'unsafe-none' },
        ],
      },
      // Apply security headers to routes not handled by middleware runtime CSP
      // Middleware handles /login, /signup and /workspace/*; the root route sets its own headers
      // Exclude chat routes which have their own permissive embed headers
      {
        source: '/((?!workspace|chat|extension(?:/|$)|login|signup|$).*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'SAMEORIGIN',
          },
        ],
      },
      {
        // File routes preserve their representation CSP in withRouteHandler.
        source: `/((?!workspace|chat|extension(?:/|$)|login|signup|${FILE_DELIVERY_CSP_PATH_PATTERN.slice(1)}$|$).*)`,
        headers: [{ key: 'Content-Security-Policy', value: getMainCSPPolicy() }],
      },
    ]
  },
  async redirects() {
    const redirects = []

    // Social link redirects (used in emails to avoid spam filter issues)
    redirects.push(
      {
        source: '/discord',
        destination: 'https://discord.gg/Hr4UWYEcTT',
        permanent: false,
      },
      {
        source: '/slack',
        destination:
          'https://join.slack.com/t/sim-ott9864/shared_invite/zt-43lp8tc5v-0qrrqHGBKUsvQlpoouH~TA',
        permanent: false,
      },
      {
        source: '/x',
        destination: 'https://x.com/simdotai',
        permanent: false,
      },
      {
        source: '/linkedin',
        destination: 'https://www.linkedin.com/company/simdotai/',
        permanent: false,
      },
      {
        source: '/github',
        destination: 'https://github.com/simstudioai/sim',
        permanent: false,
      },
      {
        source: '/team',
        destination: `${SIM_SITE_URL}/demo`,
        permanent: false,
      },
      {
        source: '/security',
        destination: 'https://trust.sim.ai/',
        permanent: false,
      },
      {
        source: '/trust',
        destination: 'https://trust.sim.ai/',
        permanent: false,
      }
    )

    redirects.push(
      {
        source: '/docs',
        destination: 'https://docs.sim.ai/introduction',
        permanent: false,
      },
      {
        source: '/docs/:path*',
        destination: 'https://docs.sim.ai/:path*',
        permanent: false,
      }
    )

    redirects.push({
      source: '/academy/:path*',
      destination: 'https://docs.sim.ai/introduction',
      permanent: true,
    })

    /**
     * Workspace and organization URLs that moved with the product surface. Saved links, emails,
     * and stored content still carry them, so every move is permanent. A move that needs the
     * workspace's organization resolves in a page after authorizing the viewer
     * (`lib/navigation/legacy-redirects.ts`); `task/:chatId` reaches that page through `chat`.
     */
    redirects.push(
      {
        source: '/workspace/:workspaceId/w/:path*',
        destination: '/workspace/:workspaceId/workflows/:path*',
        permanent: true,
      },
      {
        source: '/workspace/:workspaceId/task/:chatId',
        destination: '/workspace/:workspaceId/chat/:chatId',
        permanent: true,
      },
      {
        source: '/workspace/:workspaceId/files/:fileId/view',
        destination: '/workspace/:workspaceId/files/:fileId',
        permanent: true,
      },
      {
        source: '/o/:organizationId/links',
        destination: '/o/:organizationId/settings/links',
        permanent: true,
      },
      {
        source: '/o/:organizationId/skills',
        destination: '/o/:organizationId/connect?tab=skills',
        permanent: true,
      },
      /** The organization's Integrations page is Connect (docs/platform-brief.md L353–355). */
      {
        source: '/o/:organizationId/integrations/:path*',
        destination: '/o/:organizationId/connect/:path*',
        permanent: true,
      },
      /**
       * Sim Search moved into the command palette: a Search conversation is a chat like any other,
       * and the Search page itself leads Home.
       */
      {
        source: '/o/:organizationId/search/chat/:chatId',
        destination: '/o/:organizationId/chat/:chatId',
        permanent: true,
      },
      {
        source: '/o/:organizationId/search',
        destination: '/o/:organizationId/home',
        permanent: true,
      },
      {
        source: '/o/:organizationId/benchmark',
        destination: '/benchmark?organization=:organizationId',
        permanent: true,
      },
      { source: '/org/:path*', destination: '/home', permanent: true }
    )

    /** Bare `/o` names no organization, so it resolves like the app entry. */
    redirects.push({ source: '/o', destination: '/home', permanent: false })

    /**
     * Model pages moved to the docs at the same paths, generated from the
     * catalog by `scripts/generate-model-docs.ts`. Pages that changed on the
     * way get their own rules ahead of the wildcard (first match wins), so
     * every indexed URL lands on its page in one hop: the interactive pricing
     * calculator and token counter became reference pages, and the
     * gpt-5-vs-claude-sonnet-4-5 comparison lands on GPT-5's own page, since
     * both models are retired and their comparisons were dropped.
     */
    redirects.push(
      {
        source: '/models/pricing-calculator',
        destination: `${SIM_DOCS_URL}/models/pricing`,
        permanent: true,
      },
      {
        source: '/models/token-counter',
        destination: `${SIM_DOCS_URL}/models/tokens`,
        permanent: true,
      },
      {
        source: '/models/compare/gpt-5-vs-claude-sonnet-4-5',
        destination: `${SIM_DOCS_URL}/models/openai/gpt-5`,
        permanent: true,
      },
      {
        source: '/models',
        destination: `${SIM_DOCS_URL}/models`,
        permanent: true,
      },
      {
        source: '/models/:path*',
        destination: `${SIM_DOCS_URL}/models/:path*`,
        permanent: true,
      }
    )

    /**
     * The website's integration pages moved to the docs, which document every integration from the
     * same catalog. Each address the website answered, by catalog slug, docs slug or retired slug,
     * lands on its page in one hop; anything else under `/integrations` lands on the docs index.
     */
    redirects.push(
      {
        source: '/integrations',
        destination: `${SIM_DOCS_URL}/integrations`,
        permanent: true,
      },
      ...Array.from(INTEGRATION_DOCS_PATHS, ([slug, docsPath]) => ({
        source: `/integrations/${slug}`,
        destination: `${SIM_DOCS_URL}${docsPath}`,
        permanent: true,
      })),
      {
        source: '/integrations/:path*',
        destination: `${SIM_DOCS_URL}/integrations`,
        permanent: true,
      }
    )

    return redirects
  },
  async rewrites() {
    return {
      afterFiles: [
        {
          source: '/favicon.ico',
          destination: '/icon.svg',
        },
      ],
      /**
       * Runs only once no page, route or file matched. On Sim Cloud the load balancer sends the
       * public website's known paths to the website and everything else here, so a mistyped
       * website address lands on a path the platform has no page for: on a Sim Cloud host
       * (`sim.ai` and its subdomains, as `isHosted` reads them; Next matches the `Host` header,
       * lowercased and without its port, anchored) it gets the website's 404 page from
       * `app/website-not-found/route.ts`. Other hosts keep the platform's not-found page, and so
       * do `/api` (programs expect the platform's answer), `/_next` (stale build assets) and the
       * signed-in app's surfaces (`/home`, `/workspace`, `/o`, as `isAppSurfacePath` lists them).
       * Headers set above and in `proxy.ts` for the original path still apply to the response.
       */
      fallback: [
        {
          source: '/:path((?!(?:api|_next|home|workspace|o)(?:/|$)).*)',
          has: [{ type: 'host', value: '(?:[a-z0-9-]+\\.)*sim\\.ai' }],
          destination: '/website-not-found',
        },
      ],
    }
  },
}

export default nextConfig
