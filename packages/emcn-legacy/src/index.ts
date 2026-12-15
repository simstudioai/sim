export * from './components'
/**
 * `Code` exists in BOTH `./components` (the code editor) and `./icons` (a
 * glyph). Same resolution as `Table`: the barrel yields the COMPONENT, and the
 * icon stays available from `@sim/emcn-legacy/icons`.
 */
export { Code } from './components/code/code'
export { PortalContainerProvider } from './components/portal-container/portal-container'
export {
  scrollFadeAttributes,
  scrollFadeClass,
  scrollFadeXClass,
} from './components/scroll-fade/scroll-fade'
/**
 * `Table` exists in BOTH `./components` (data-table element) and `./icons`
 * (glyph). This explicit re-export resolves the ambiguity to the COMPONENT —
 * always import the icon from `@sim/emcn-legacy/icons`. Rendering the
 * component as an icon paints an empty `w-full` table that squeezes its
 * siblings (shipped as the tables-header "T…" flicker).
 */
export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/table/table'
export { type ClipboardContent, useCopyToClipboard } from './hooks/use-copy-to-clipboard'
export { usePrefersReducedMotion } from './hooks/use-prefers-reduced-motion'
export { useScrollEdges } from './hooks/use-scroll-edges'
export * from './icons'
export { cn } from './lib/cn'
export { handleKeyboardActivation } from './lib/keyboard'
