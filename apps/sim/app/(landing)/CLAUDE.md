# Landing Page

This route group owns `/` and the public marketing surface: home, platform/solutions pages, pricing, legal, and `/blog`, `/library`, `/models`, `/integrations`, `/demo`, `/partners`, `/changelog`. Positioning and language rules are in `.claude/rules/constitution.md`; SEO/GEO rules in `.claude/rules/landing-seo-geo.md`. Both apply to every file here.

- `/blog` and `/library` share one content engine (`apps/sim/lib/content/`, instantiated by `lib/blog/` and `lib/library/`). A new post or content section reuses it; never hand-roll a divergent registry or page layout. Every new marketing subroute updates `app/sitemap.ts` and `app/robots.ts`.
- `page.tsx` owns each page's metadata; every other SEO/GEO rule is in `landing-seo-geo.md`.
- Platform and solutions routes consume `SolutionsPage` with a single content `config` (see the TSDoc on `components/solutions-page/solutions-page.tsx`). Each section component's TSDoc carries its layout spec: read it before implementing.

## Styling

The landing page looks like the product: light by default, dark via the footer toggle, platform tokens throughout.

- One theme, the platform's. Never add `--landing-*` colour tokens or a separate marketing palette (the retired dark landing used them). Layout variables like `--landing-header-height` are fine.
- `LandingShell` owns the closing CTA and footer; never add page-specific CTA bands or footer instances.
- Tokens flip with the theme on their own. A deliberate literal (the `#F8F8F8` paper band, the composer send button, the pale CTA drawing) carries its `dark:` pair in the same class string; never leave one unpaired.
- Never add to `app/_styles/globals.css`.
- Desktop is the unprefixed baseline; add `max-xl`/`max-lg`/`max-md`/`max-sm` overrides so desktop renders unchanged. Give a new section the `px-20 max-lg:px-8 max-sm:px-5` gutter so the navbar wordmark stays aligned, and check for zero horizontal overflow at 1280 / 1024 / 768 / 390.

## Performance

Target: Lighthouse 95+ on mobile, LCP < 2.0s, CLS < 0.05, minimal hydration.

- Server Components by default; `'use client'` only on the smallest leaf that needs interactivity. The navbar, hero copy, footer, and static sections are server-rendered HTML.
- No animation frameworks (framer-motion etc.), ReactFlow, or chart libs in the initial bundle; a below-fold section that needs one loads it with `next/dynamic` and a dimension-stable placeholder.
- Images via `next/image` with explicit dimensions; `priority` only on the LCP element.
- Prefer CSS over JS for hover, transitions, marquees, and reveals. Decorative motion respects `prefers-reduced-motion`.
- Pages are static with `revalidate`. A `cookies()`/`headers()`/`unstable_noStore()` anywhere in the tree, including root `app/layout.tsx`, silently forces the whole app dynamic; if a page builds as `ƒ`, look upstream. Production images build with a placeholder `NEXT_PUBLIC_APP_URL` and serve every route dynamically regardless, so never put a `loading.tsx` above a `[slug]` page: its Suspense boundary commits a 200 before `notFound()` runs, turning unknown slugs into soft 404s.
- Decorative canvases and product-demo animations are non-interactive: no drag handlers, no `nodesDraggable`/`panOnDrag`/`elementsSelectable` on ReactFlow.
- When the same animated island appears twice on a page, only the first loads eagerly; the rest mount through `hooks/use-lazy-mount.ts` (reference: `components/product-demo/components/product-demo-visual-mount/`, plus the barrel step in `.claude/rules/sim-imports.md`).
- Pass `prefetch={false}` on always-visible CTAs to `/signup` or `/login`; otherwise every pageview downloads that route's bundle. Keep the default on CTAs that enter the viewport on scroll.

## Structure

Mirror `app/workspace/[workspaceId]/<feature>`: each component in its own kebab-case folder with `<name>.tsx` and an `index.ts` barrel, children under that folder's `components/`. Never leave a bare `<name>.tsx` flat inside a `components/` directory.
