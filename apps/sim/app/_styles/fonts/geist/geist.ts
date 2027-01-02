import localFont from 'next/font/local'

/**
 * Geist, the app's one sans family, from the copy the emcn package ships (`packages/emcn/src/fonts`,
 * OFL-licensed). One variable file covers weights 100–900.
 *
 * `display: 'block'`, not `swap`: this is the document font, so a swap is not a cosmetic change of
 * typeface — the fallback's glyph advances differ, so paragraphs re-wrap and everything below them
 * moves. `preload` emits a `Link: rel=preload` response header, so the fetch starts before the HTML is
 * parsed and the block period costs nothing in practice; the metric-adjusted Arial covers the >3s tail.
 */
export const geist = localFont({
  src: [
    {
      path: '../../../../../../packages/emcn/src/fonts/geist.woff2',
      weight: '100 900',
      style: 'normal',
    },
  ],
  display: 'block',
  preload: true,
  variable: '--font-geist',
  fallback: ['system-ui', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'Noto Sans'],
  adjustFontFallback: 'Arial',
})

/** Geist Mono, for code, logs and ids. Not preloaded: most pages render no monospace text. */
export const geistMono = localFont({
  src: [
    {
      path: '../../../../../../packages/emcn/src/fonts/geist-mono.woff2',
      weight: '100 900',
      style: 'normal',
    },
  ],
  display: 'swap',
  preload: false,
  variable: '--font-geist-mono',
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
  adjustFontFallback: false,
})
